/// <reference lib="webworker" />

import {
  env,
  pipeline,
  TextStreamer,
  type TextGenerationPipeline,
} from '@huggingface/transformers';
import { buildWasmEnvConfig } from './wasmConfig';
import type { WorkerInboundMessage, WorkerOutboundMessage } from './types';

let generator: TextGenerationPipeline | null = null;
let aborted = false;

function post(msg: WorkerOutboundMessage): void {
  self.postMessage(msg);
}

self.onmessage = async (event: MessageEvent<WorkerInboundMessage>) => {
  const msg = event.data;

  if (msg.type === 'abort') {
    aborted = true;
    return;
  }

  if (msg.type === 'unload') {
    if (generator) {
      try {
        await generator.dispose();
      } catch {
        // Ignore dispose errors.
      }
    }
    generator = null;
    return;
  }

  if (msg.type === 'init') {
    try {
      const ortBaseUrl = msg.ortBaseUrl ?? new URL('../ort/', self.location.href).href;
      const wasmConfig = buildWasmEnvConfig(ortBaseUrl, Boolean(msg.crossOriginIsolated));

      // Force local WASM binaries so Transformers.js never calls jsDelivr CDN offline.
      if (env.backends.onnx.wasm) {
        env.backends.onnx.wasm.wasmPaths = wasmConfig.wasmPaths;
        env.backends.onnx.wasm.numThreads = wasmConfig.numThreads;
        env.backends.onnx.wasm.proxy = wasmConfig.proxy;
      }
      env.allowLocalModels = false;
      env.allowRemoteModels = true;
      env.useBrowserCache = true;

      if (generator) {
        await generator.dispose();
        generator = null;
      }

      const loaded = await pipeline('text-generation', msg.modelId, {
        device: 'wasm',
        dtype: 'q4',
        progress_callback: (info: { status?: string; progress?: number; file?: string }) => {
          const pct = typeof info.progress === 'number' ? info.progress / 100 : 0;
          const label = info.file ? `${info.status ?? 'loading'} ${info.file}` : info.status ?? 'Loading WASM model...';
          post({ type: 'progress', progress: Math.max(0, Math.min(1, pct)), text: label });
        },
      });
      generator = loaded as TextGenerationPipeline;

      post({
        type: 'ready',
        modelId: msg.modelId,
        contextWindowSize: msg.contextWindowSize,
      });
    } catch (err) {
      post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (msg.type === 'generate') {
    if (!generator) {
      post({ type: 'error', requestId: msg.requestId, message: 'WASM model is not initialized.' });
      return;
    }

    aborted = false;
    let fullText = '';

    try {
      const streamer = new TextStreamer(generator.tokenizer, {
        skip_prompt: true,
        skip_special_tokens: true,
        callback_function: (tokenText: string) => {
          if (aborted) return;
          fullText += tokenText;
          post({ type: 'delta', requestId: msg.requestId, text: tokenText });
        },
      });

      const output = await generator(msg.messages, {
        max_new_tokens: Math.min(msg.maxTokens, 512),
        do_sample: msg.temperature > 0,
        temperature: msg.temperature > 0 ? msg.temperature : undefined,
        streamer,
      });

      if (!fullText && Array.isArray(output) && output.length > 0) {
        const last = output[0] as { generated_text?: Array<{ content?: string }> | string };
        if (Array.isArray(last.generated_text)) {
          fullText = last.generated_text.at(-1)?.content ?? '';
        } else if (typeof last.generated_text === 'string') {
          fullText = last.generated_text;
        }
        if (fullText && !aborted) {
          post({ type: 'delta', requestId: msg.requestId, text: fullText });
        }
      }

      post({ type: 'done', requestId: msg.requestId, fullText, aborted });
    } catch (err) {
      post({
        type: 'error',
        requestId: msg.requestId,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
};
