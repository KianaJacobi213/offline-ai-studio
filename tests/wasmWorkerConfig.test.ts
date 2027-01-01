import { describe, expect, it } from 'vitest';
import { buildWasmEnvConfig } from '../src/engine/wasmConfig';

describe('wasm worker config', () => {
  it('uses single-threaded WASM fallback when not cross-origin isolated', () => {
    const cfg = buildWasmEnvConfig('https://user.github.io/offline-ai-studio/ort', false);
    expect(cfg.numThreads).toBe(1);
    expect(cfg.proxy).toBe(false);
    expect(cfg.wasmPaths.mjs).toBe(
      'https://user.github.io/offline-ai-studio/ort/ort-wasm-simd-threaded.mjs',
    );
    expect(cfg.wasmPaths.wasm).toBe(
      'https://user.github.io/offline-ai-studio/ort/ort-wasm-simd-threaded.wasm',
    );
  });

  it('keeps local root URLs intact with trailing slash', () => {
    const cfg = buildWasmEnvConfig('http://localhost:4173/ort/', true);
    expect(cfg.numThreads).toBeGreaterThanOrEqual(1);
    expect(cfg.wasmPaths.wasm.startsWith('http://localhost:4173/ort/')).toBe(true);
    expect(cfg.wasmPaths.wasm).not.toContain('jsdelivr');
  });
});
