# Workspace Rules: Universal Offline AI Coding Studio (PWA)

## Mission
Build a 100% client-side, static-hosted Progressive Web App (PWA) accessible via a normal HTTPS web address (GitHub Pages or Cloudflare Pages) that works completely offline on ANY laptop/OS/browser after one initial online cache visit.

## Hard Architectural Constraints (Never Violate)
1. **Zero External Runtime Dependencies:** Never load Google Fonts, CDNs (unpkg, jsdelivr, cdnjs), or remote scripts in HTML/JS. Every runtime library (`@mlc-ai/web-llm`, `@huggingface/transformers`, `pdfjs-dist`, `jszip`) MUST be bundled locally via Vite into `dist/`.
2. **Subpath-Safe Static Deployment:** Use `base: './'` in `vite.config.js` and strictly relative asset URLs (`./sw.js`, `./manifest.json`, `./knowledge.json`) so the app works identically at `https://user.github.io/repo/`, root domains, and `localhost`.
3. **No Server-Header Lock-In:** Do NOT depend on `SharedArrayBuffer` or custom `COOP/COEP` HTTP headers for core functionality; single-threaded WASM fallback MUST work on plain GitHub Pages.
4. **Strict Feature Detection (Never User-Agent Sniffing):**
   - Detect WebGPU (`'gpu' in navigator` + `requestAdapter()`) and `shader-f16` at runtime.
   - Detect `showDirectoryPicker` at runtime; gracefully fall back to `<input webkitdirectory>`, OPFS virtual workspace, and `.zip` export on Firefox/Safari.
   - Never crash when `navigator.storage.persist()` or `navigator.storage.estimate()` is unsupported.
5. **Web Worker Isolation:** All LLM inference (WebLLM and Transformers.js) and PDF parsing MUST run inside dedicated Web Workers so the main UI thread never freezes.
6. **Clean Service Worker Caching:** `sw.js` MUST precache the app shell (`index.html`, Vite-built JS/CSS/WASM chunks, `manifest.json`, `knowledge.json`) using a build-versioned cache key. `sw.js` MUST bypass/pass-through external model weight downloads so WebLLM and Transformers.js manage their own Cache API / IndexedDB model shards without corruption.
7. **Context Window Discipline:** Explicitly configure WebLLM with `context_window_size: 8192` (or `4096` only on low-memory devices) and keep the system prompt concise. Always budget retrieved RAG chunks so prompts never silently overflow context.
8. **Cross-Platform Path Safety:** Normalize all virtual and imported file paths with POSIX forward slashes (`/`) internally so Windows (`\`) and Linux/macOS (`/`) work identically.

## Engineering & Verification Rules
- Build strictly milestone-by-milestone. Do not skip verification gates.
- After every milestone, run `npm run build` and `npm test` (Vitest) and fix all warnings/errors before moving on.
- Write independent edge-case tests simulating: (a) `navigator.gpu === undefined`, (b) `showDirectoryPicker === undefined`, (c) `navigator.onLine === false`, and (d) Windows backslash paths.
- Use the browser verification tool to confirm zero console errors in `vite preview` before declaring completion.
