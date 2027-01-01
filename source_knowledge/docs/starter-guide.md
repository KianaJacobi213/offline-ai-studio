# Universal Offline AI Coding Studio — Starter Guide

This knowledge file is compiled into `public/knowledge.json` by `scripts/build_knowledge.py` so BM25 offline search works immediately even with zero LLM downloaded (Tier 3: Instant Survival Mode).

## Adding Knowledge Files

1. **Public / reusable reference files:** Place `.pdf`, `.py`, `.html`, `.css`, `.js`, `.ts`, `.md`, or `.txt` files inside `source_knowledge/docs/`.
2. **Short always-injected checklists:** Place concise rules inside `source_knowledge/always/` (capped at 1,500 characters in prompts).
3. **Rebuild the index:** Run `python3 scripts/build_knowledge.py` and push to update your hosted web address.
4. **Private documents:** Never put private PDFs in `source_knowledge/`. Drag and drop them into the app's **Private Dropzone** — they are parsed in-browser via `pdfjs-dist` and stored locally in IndexedDB.

## Quick Offline HTML Sandbox Example

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Offline Demo</title>
    <style>
      body { font-family: system-ui, sans-serif; background: #0d1117; color: #e6edf3; padding: 1.5rem; }
      button { background: #238636; color: #fff; border: 0; padding: 0.5rem 1rem; border-radius: 6px; cursor: pointer; }
    </style>
  </head>
  <body>
    <h1>Hello Offline World</h1>
    <button onclick="document.getElementById('out').textContent = 'Ran offline at ' + new Date().toLocaleTimeString()">Test JS</button>
    <p id="out"></p>
  </body>
</html>
```

## Cross-Platform Terminal Example

- **Linux/macOS (Bash):** `python3 scripts/build_knowledge.py && npm run build`
- **Windows (PowerShell):** `python scripts/build_knowledge.py; npm run build`

## Python BM25 Snippet Reference

```python
import math
from collections import Counter

def bm25_score(query_tokens, doc_tokens, avg_dl, doc_freqs, total_docs, k1=1.5, b=0.75):
    score = 0.0
    dl = len(doc_tokens)
    counts = Counter(doc_tokens)
    for term in query_tokens:
        tf = counts.get(term, 0)
        if tf == 0:
            continue
        df = doc_freqs.get(term, 0)
        idf = math.log(1 + (total_docs - df + 0.5) / (df + 0.5))
        denom = tf + k1 * (1 - b + b * (dl / max(avg_dl, 1.0)))
        score += idf * (tf * (k1 + 1)) / denom
    return score
```
