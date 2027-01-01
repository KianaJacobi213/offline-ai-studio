import type { WasmEnvConfig } from './types';

/**
 * Resolve subpath-safe local ONNX Runtime WASM paths and enforce single-threaded
 * fallback when COOP/COEP cross-origin isolation is absent (e.g., GitHub Pages).
 */
export function buildWasmEnvConfig(
  ortBaseUrl: string,
  crossOriginIsolated: boolean,
): WasmEnvConfig {
  const normalizedBase = ortBaseUrl.endsWith('/') ? ortBaseUrl : `${ortBaseUrl}/`;
  return {
    wasmPaths: {
      mjs: `${normalizedBase}ort-wasm-simd-threaded.mjs`,
      wasm: `${normalizedBase}ort-wasm-simd-threaded.wasm`,
    },
    // Without COOP/COEP headers (SharedArrayBuffer), ONNX Runtime MUST stay single-threaded.
    numThreads: crossOriginIsolated ? 2 : 1,
    proxy: false,
  };
}
