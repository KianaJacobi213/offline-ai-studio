/// <reference lib="webworker" />

import {
  CreateMLCEngine,
  prebuiltAppConfig,
  type AppConfig,
  type MLCEngineInterface,
} from '@mlc-ai/web-llm';
import type { WorkerInboundMessage, WorkerOutboundMessage } from './types';

let engine: MLCEngineInterface | null = null;
let aborted = false;

function post(msg: WorkerOutboundMessage): void {
  self.postMessage(msg);
}

function isDeviceLostError(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return /device[\s_-]?lost|webgpu.*lost|context lost/i.test(text);
}

function buildAppConfig(modelId: string, contextWindowSize: number): AppConfig {
  const modelList = prebuiltAppConfig.model_list.map((record) => {
    if (record.model_id !== modelId) return record;
    return {
      ...record,
      overrides: {
        ...record.overrides,
        context_window_size: contextWindowSize,
      },
    };
  });
  return {
    ...prebuiltAppConfig,
    model_list: modelList,
  };
}

self.onmessage = async (event: MessageEvent<WorkerInboundMessage>) => {
  const msg = event.data;

  if (msg.type === 'abort') {
    aborted = true;
    try {
      engine?.interruptGenerate();
    } catch {
      // Ignore interrupt errors when idle.
    }
    return;
  }

  if (msg.type === 'unload') {
    try {
      await engine?.unload();
    } catch {
      // Ignore unload errors.
    }
    engine = null;
    return;
  }

  if (msg.type === 'init') {
    try {
      if (engine) {
        await engine.unload();
        engine = null;
      }
      const appConfig = buildAppConfig(msg.modelId, msg.contextWindowSize);
      engine = await CreateMLCEngine(msg.modelId, {
        appConfig,
        initProgressCallback: (report) => {
          post({
            type: 'progress',
            progress: Math.max(0, Math.min(1, report.progress ?? 0)),
            text: report.text || 'Loading WebGPU model...',
          });
        },
      });
      post({
        type: 'ready',
        modelId: msg.modelId,
        contextWindowSize: msg.contextWindowSize,
      });
    } catch (err) {
      if (isDeviceLostError(err)) {
        engine = null;
        post({ type: 'device-lost', reason: err instanceof Error ? err.message : String(err) });
      } else {
        post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
      }
    }
    return;
  }

  if (msg.type === 'generate') {
    if (!engine) {
      post({ type: 'error', requestId: msg.requestId, message: 'WebLLM engine is not initialized.' });
      return;
    }

    aborted = false;
    let fullText = '';

    try {
      const stream = await engine.chat.completions.create({
        messages: msg.messages,
        max_tokens: msg.maxTokens,
        temperature: msg.temperature,
        stream: true,
      });

      for await (const chunk of stream) {
        if (aborted) break;
        const delta = chunk.choices[0]?.delta?.content ?? '';
        if (delta) {
          fullText += delta;
          post({ type: 'delta', requestId: msg.requestId, text: delta });
        }
      }

      post({ type: 'done', requestId: msg.requestId, fullText, aborted });
    } catch (err) {
      if (isDeviceLostError(err)) {
        engine = null;
        post({ type: 'device-lost', reason: err instanceof Error ? err.message : String(err) });
      } else if (aborted) {
        post({ type: 'done', requestId: msg.requestId, fullText, aborted: true });
      } else {
        post({
          type: 'error',
          requestId: msg.requestId,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
};
