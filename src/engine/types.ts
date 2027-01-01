export type TierId = 1 | 2 | 3;

export type EngineKind = 'webllm' | 'wasm' | 'survival';

export type EngineStatus =
  | 'idle'
  | 'probing'
  | 'downloading'
  | 'ready'
  | 'generating'
  | 'error'
  | 'device-lost';

export interface WebLLMModelRecordLike {
  model_id: string;
  vram_required_MB?: number;
  low_resource_required?: boolean;
  overrides?: {
    context_window_size?: number;
  };
}

export interface HardwareProfile {
  hasWebGPU: boolean;
  hasShaderF16: boolean;
  deviceMemoryGB: number | null;
  storageQuotaGB: number | null;
  storageUsageGB: number | null;
  storageAvailableGB: number | null;
  storageEstimateSupported: boolean;
  storagePersistSupported: boolean;
  storagePersisted: boolean;
  hasDirectoryPicker: boolean;
  online: boolean;
  crossOriginIsolated: boolean;
}

export interface ModelCandidate {
  id: string;
  label: string;
  engine: EngineKind;
  tier: TierId;
  estimatedDownloadMB: number;
  contextWindowSize: number;
}

export interface TierSelection {
  tier: TierId;
  engine: EngineKind;
  modelId: string | null;
  label: string;
  contextWindowSize: number;
  estimatedDownloadMB: number;
  warnings: string[];
  reasons: string[];
  alternatives: ModelCandidate[];
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface EngineProgress {
  progress: number; // 0..1
  text: string;
}

export interface WasmEnvConfig {
  wasmPaths: {
    mjs: string;
    wasm: string;
  };
  numThreads: number;
  proxy: boolean;
}

export type WorkerInboundMessage =
  | {
      type: 'init';
      modelId: string;
      contextWindowSize: number;
      ortBaseUrl?: string;
      crossOriginIsolated?: boolean;
    }
  | {
      type: 'generate';
      requestId: string;
      messages: ChatMessage[];
      maxTokens: number;
      temperature: number;
    }
  | { type: 'abort' }
  | { type: 'unload' };

export type WorkerOutboundMessage =
  | { type: 'progress'; progress: number; text: string }
  | { type: 'ready'; modelId: string; contextWindowSize: number }
  | { type: 'delta'; requestId: string; text: string }
  | { type: 'done'; requestId: string; fullText: string; aborted: boolean }
  | { type: 'error'; requestId?: string; message: string }
  | { type: 'device-lost'; reason: string };
