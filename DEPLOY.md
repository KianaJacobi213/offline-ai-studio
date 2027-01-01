# Deploying Universal Offline AI Coding Studio

This PWA is 100% static (`dist/`), uses strictly relative URLs (`base: './'`), and requires **no custom HTTP headers** (`COOP`/`COEP` not needed). Every computer needs **one online visit** to precache the app shell (and optionally download AI weights) before going offline.

---

## Option 1: GitHub Pages (1-Click CI)

1. Push this repo to GitHub (`main` branch).
2. Go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. The included [.github/workflows/deploy.yml](./.github/workflows/deploy.yml) automatically installs `pypdf`, runs `python3 scripts/build_knowledge.py`, runs tests, builds `dist/`, and deploys to `https://<username>.github.io/<repo>/`.

---

## Option 2: Cloudflare Pages

1. Connect your repository in the Cloudflare Pages dashboard.
2. Build settings:
   - **Build command:** `pip install pypdf && python3 scripts/build_knowledge.py && npm ci && npm run build`
   - **Build output directory:** `dist`
3. Deploy. All assets in `dist/` stay below Cloudflare Pages' 25 MiB per-file limit (the unused 28.7 MB ONNX asyncify binary is stripped automatically in `vite.config.ts`).

---

## Updating Your Knowledge Files (Linux Mint — 2 Commands)

- **Public/reusable docs:** Copy `.pdf`, `.py`, `.html`, `.css`, `.js`, `.ts`, `.md`, or `.txt` files into `source_knowledge/docs/` (or short checklists into `source_knowledge/always/`).
- **Private docs you do NOT want hosted:** Never put them in `source_knowledge/`. Drag and drop them into the live app's **Private Dropzone** — they are parsed locally in-browser via `pdfjs-dist` and stored only in that laptop's IndexedDB.

```bash
uv run --with pypdf python3 scripts/build_knowledge.py
git add source_knowledge public/knowledge.json && git commit -m "chore: update knowledge index" && git push
```

*(No `pip` needed with `uv`. Alternatively, create a venv: `python3 -m venv .venv && .venv/bin/pip install pypdf && .venv/bin/python scripts/build_knowledge.py`.)*

---

## Offline Verification Before Going Offline

1. Open your deployed HTTPS URL (or `npm run preview` locally).
2. Wait for the top-right status pill to turn green (**Ready Offline**).
3. Optional: Click **Download for Offline Use** to cache the recommended AI model weights for your hardware (Tier 1 WebGPU or Tier 2 WASM CPU).
4. Open DevTools (`F12`) → **Network** → check **Offline** → reload the page.
5. Verify the full 3-pane IDE boots, BM25 search returns matches from `knowledge.json`, and the Live HTML Sandbox runs cleanly.
