import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const targetDir = join(root, 'public', 'ort');

const candidateDirs = [
  join(root, 'node_modules', 'onnxruntime-web', 'dist'),
  join(root, 'node_modules', '@huggingface', 'transformers', 'node_modules', 'onnxruntime-web', 'dist'),
];

const sourceDir = candidateDirs.find((dir) => existsSync(dir));

if (!sourceDir) {
  console.warn('[copy_ort_wasm] onnxruntime-web/dist not found yet; skipping copy.');
  process.exit(0);
}

rmSync(targetDir, { recursive: true, force: true });
mkdirSync(targetDir, { recursive: true });

// Keep CPU single-thread/SIMD WASM runtime assets needed for offline Tier 2 fallback.
// Skips .jsep (29 MB, exceeds Cloudflare Pages' 25 MiB file limit) and asyncify/jspi variants.
const keep = new Set(['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']);
const files = readdirSync(sourceDir).filter((name) => keep.has(name));

let copied = 0;
for (const name of files) {
  cpSync(join(sourceDir, name), join(targetDir, name));
  copied++;
}

console.log(`[copy_ort_wasm] Copied ${copied} ONNX Runtime assets from ${sourceDir} to public/ort/`);
