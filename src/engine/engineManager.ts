import { probeCapabilities, requestPersistentStorage } from './capabilities';
import { BUILTIN_WEBLLM_CATALOG, selectTier, WASM_MODELS } from './capabilityLadder';
import type {
  ChatMessage,
  EngineKind,
  EngineProgress,
  EngineStatus,
  HardwareProfile,
  TierSelection,
  WorkerInboundMessage,
  WorkerOutboundMessage,
} from './types';

export interface EngineManagerEvents {
  onStatus?: (status: EngineStatus, detail?: string) => void;
  onProgress?: (progress: EngineProgress) => void;
  onToken?: (token: string) => void;
  onDeviceLost?: (reason: string) => void;
}

const CACHED_MODEL_KEY = 'offline-ai-studio.cached-model';

export class EngineManager {
  private worker: Worker | null = null;
  private activeEngine: EngineKind = 'survival';
  private activeModelId: string | null = null;
  private activeContextWindow = 0;
  private status: EngineStatus = 'idle';
  private profile: HardwareProfile | null = null;
  private selection: TierSelection | null = null;
  private pendingResolve: ((text: string) => void) | null = null;
  private pendingReject: ((err: Error) => void) | null = null;
  private events: EngineManagerEvents;

  constructor(events: EngineManagerEvents = {}) {
    this.events = events;
  }

  getStatus(): EngineStatus {
    return this.status;
  }

  getProfile(): HardwareProfile | null {
    return this.profile;
  }

  getSelection(): TierSelection | null {
    return this.selection;
  }

  getActiveModelId(): string | null {
    return this.activeModelId;
  }

  getActiveEngine(): EngineKind {
    return this.activeEngine;
  }

  getContextWindowSize(): number {
    return this.activeContextWindow;
  }

  getCachedModelId(): string | null {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem(CACHED_MODEL_KEY) : null;
    } catch {
      return null;
    }
  }

  private setCachedModelId(modelId: string): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(CACHED_MODEL_KEY, modelId);
      }
    } catch {
      // Ignore storage write errors in restricted private browsing.
    }
  }

  private setStatus(status: EngineStatus, detail?: string): void {
    this.status = status;
    this.events.onStatus?.(status, detail);
  }

  async detect(): Promise<{ profile: HardwareProfile; selection: TierSelection }> {
    this.setStatus('probing', 'Probing WebGPU, memory, and storage...');
    const profile = await probeCapabilities();
    const selection = selectTier(profile, { webllmModels: BUILTIN_WEBLLM_CATALOG });
    this.profile = profile;
    this.selection = selection;
    this.activeEngine = 'survival';
    this.setStatus('idle', selection.label);
    return { profile, selection };
  }

  async requestPersist(): Promise<boolean> {
    const granted = await requestPersistentStorage();
    if (this.profile) {
      this.profile = { ...this.profile, storagePersisted: granted };
    }
    return granted;
  }

  private createWorker(kind: 'webllm' | 'wasm'): Worker {
    if (kind === 'webllm') {
      return new Worker(new URL('./webllm.worker.ts', import.meta.url), { type: 'module' });
    }
    return new Worker(new URL('./wasm.worker.ts', import.meta.url), { type: 'module' });
  }

  async loadModel(override?: { engine: 'webllm' | 'wasm'; modelId: string; contextWindowSize?: number }): Promise<void> {
    if (!this.profile || !this.selection) {
      await this.detect();
    }

    const targetEngine = override?.engine ?? (this.selection!.engine === 'survival' ? null : this.selection!.engine);
    const targetModelId = override?.modelId ?? this.selection!.modelId;
    const contextWindow = override?.contextWindowSize ?? this.selection!.contextWindowSize;

    if (!targetEngine || !targetModelId) {
      this.activeEngine = 'survival';
      this.activeModelId = null;
      this.setStatus('idle', 'Staying in Tier 3 Survival Mode (no compatible LLM).');
      return;
    }

    const cached = this.getCachedModelId();
    if (this.profile && !this.profile.online && cached !== targetModelId) {
      throw new Error(
        `Offline and "${targetModelId}" is not cached yet. Connect once to download weights, or use Instant Survival Mode.`,
      );
    }

    await this.requestPersist();
    this.terminateWorker();

    const worker = this.createWorker(targetEngine);
    this.worker = worker;
    this.setStatus('downloading', `Loading ${targetModelId}...`);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      worker.onmessage = (event: MessageEvent<WorkerOutboundMessage>) => {
        const msg = event.data;
        if (msg.type === 'progress') {
          this.events.onProgress?.({ progress: msg.progress, text: msg.text });
        } else if (msg.type === 'ready') {
          this.activeEngine = targetEngine;
          this.activeModelId = msg.modelId;
          this.activeContextWindow = msg.contextWindowSize;
          this.setCachedModelId(msg.modelId);
          this.setStatus('ready', `Ready: ${msg.modelId}`);
          if (!settled) {
            settled = true;
            resolve();
          }
        } else if (msg.type === 'delta') {
          this.events.onToken?.(msg.text);
        } else if (msg.type === 'done') {
          this.setStatus('ready');
          this.pendingResolve?.(msg.fullText);
          this.pendingResolve = null;
          this.pendingReject = null;
        } else if (msg.type === 'device-lost') {
          this.terminateWorker();
          this.activeEngine = 'survival';
          this.activeModelId = null;
          this.setStatus('device-lost', msg.reason);
          this.events.onDeviceLost?.(msg.reason);
          if (!settled) {
            settled = true;
            reject(new Error(`WebGPU device lost: ${msg.reason}`));
          } else {
            this.pendingReject?.(new Error(`WebGPU device lost: ${msg.reason}`));
            this.pendingResolve = null;
            this.pendingReject = null;
          }
        } else if (msg.type === 'error') {
          if (!settled) {
            settled = true;
            this.setStatus('error', msg.message);
            reject(new Error(msg.message));
          } else if (this.pendingReject) {
            this.setStatus('ready', msg.message);
            this.pendingReject(new Error(msg.message));
            this.pendingResolve = null;
            this.pendingReject = null;
          } else {
            this.setStatus('error', msg.message);
          }
        }
      };

      worker.onerror = (err) => {
        const message = err.message || 'Worker crashed unexpectedly.';
        this.setStatus('error', message);
        if (!settled) {
          settled = true;
          reject(new Error(message));
        } else {
          this.pendingReject?.(new Error(message));
          this.pendingResolve = null;
          this.pendingReject = null;
        }
      };

      const ortBaseUrl =
        typeof window !== 'undefined' ? new URL('./ort/', window.location.href).href : './ort/';
      const crossOriginIsolated =
        typeof globalThis !== 'undefined' &&
        Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated);

      const payload: WorkerInboundMessage = {
        type: 'init',
        modelId: targetModelId,
        contextWindowSize: contextWindow,
        ortBaseUrl,
        crossOriginIsolated,
      };
      worker.postMessage(payload);
    });
  }

  async fallbackToWasm(): Promise<void> {
    const model = WASM_MODELS[0];
    await this.loadModel({
      engine: 'wasm',
      modelId: model.id,
      contextWindowSize: model.contextWindowSize,
    });
  }

  async generate(messages: ChatMessage[], options?: { maxTokens?: number; temperature?: number }): Promise<string> {
    if (!this.worker || this.activeEngine === 'survival') {
      throw new Error('No local AI model is loaded yet. Download a model or use Instant Survival Search.');
    }

    const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.setStatus('generating', 'Generating reply...');

    return new Promise<string>((resolve, reject) => {
      this.pendingResolve = resolve;
      this.pendingReject = reject;
      const payload: WorkerInboundMessage = {
        type: 'generate',
        requestId,
        messages,
        maxTokens: options?.maxTokens ?? 1024,
        temperature: options?.temperature ?? 0.2,
      };
      this.worker!.postMessage(payload);
    });
  }

  abort(): void {
    if (!this.worker) return;
    this.worker.postMessage({ type: 'abort' } satisfies WorkerInboundMessage);
  }

  terminateWorker(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pendingResolve = null;
    this.pendingReject = null;
  }
}
