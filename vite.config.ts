import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * Transformers.js v4 imports onnxruntime-web/webgpu, which causes Vite to emit an
 * unused 28.7 MB asyncify WASM asset (exceeding Cloudflare Pages' 25 MiB limit).
 * Our wasm.worker.ts explicitly overrides wasmPaths to the local 15 MB CPU binary
 * in public/ort/ort-wasm-simd-threaded.{mjs,wasm}.
 */
function stripUnusedOrtAsyncifyWasm(): Plugin {
  return {
    name: 'strip-unused-ort-asyncify-wasm',
    generateBundle(_options, bundle) {
      for (const fileName of Object.keys(bundle)) {
        if (/ort-wasm-simd-threaded\.asyncify.*\.wasm$/i.test(fileName)) {
          delete bundle[fileName];
        }
      }
    },
  };
}

export default defineConfig({
  base: './',
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsDir: 'assets',
    chunkSizeWarningLimit: 8000,
  },
  plugins: [
    stripUnusedOrtAsyncifyWasm(),
    VitePWA({
      registerType: 'autoUpdate',
      base: './',
      scope: './',
      manifest: false, // We ship public/manifest.json with strictly relative URLs.
      workbox: {
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        // Keep precache strictly to local app shell & bundled WASM/knowledge assets.
        globPatterns: ['**/*.{js,css,html,svg,png,ico,wasm,mjs,json}'],
        // Sized for bundled WebLLM JS chunk + local 15 MB ONNX CPU WASM binary (stays under 25 MiB CDN limits).
        maximumFileSizeToCacheInBytes: 24 * 1024 * 1024,
        // Do NOT add runtimeCaching for external model weight origins (HuggingFace / MLC),
        // so WebLLM and Transformers.js manage their own Cache API / IndexedDB shards cleanly.
        runtimeCaching: [],
        // Avoid absolute /index.html fallback breaking subpath deploys (/repo/).
        navigateFallback: 'index.html',
      },
    }),
  ],
});
