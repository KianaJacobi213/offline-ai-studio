#!/usr/bin/env python3
"""Compile source_knowledge/ into public/knowledge.json for offline BM25 RAG."""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ALWAYS_DIR = ROOT / "source_knowledge" / "always"
DOCS_DIR = ROOT / "source_knowledge" / "docs"
OUTPUT_FILE = ROOT / "public" / "knowledge.json"

TEXT_EXTENSIONS = {".py", ".html", ".css", ".js", ".ts", ".md", ".txt"}
ALL_EXTENSIONS = TEXT_EXTENSIONS | {".pdf"}

CHUNK_SIZE = 1000
CHUNK_OVERLAP = 150


def chunk_text_with_lines(text: str, chunk_size: int = CHUNK_SIZE, overlap: int = CHUNK_OVERLAP):
    """Split text into overlapping chunks preserving approximate start/end line numbers."""
    normalized = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not normalized:
        return []

    chunks = []
    length = len(normalized)
    start = 0
    step = max(1, chunk_size - overlap)

    while start < length:
        end = min(length, start + chunk_size)
        snippet = normalized[start:end].strip()
        if snippet:
            start_line = normalized.count("\n", 0, start) + 1
            end_line = normalized.count("\n", 0, end) + 1
            chunks.append(
                {
                    "text": snippet,
                    "startLine": start_line,
                    "endLine": end_line,
                }
            )
        if end >= length:
            break
        start += step

    return chunks


def extract_pdf_chunks(path: Path, rel_source: str, kind: str) -> list[dict]:
    try:
        from pypdf import PdfReader  # type: ignore
    except ImportError:
        print(
            f"[build_knowledge] WARNING: 'pypdf' not installed; skipping PDF: {rel_source}",
            file=sys.stderr,
        )
        return []

    chunks: list[dict] = []
    try:
        reader = PdfReader(str(path))
    except Exception as exc:
        print(
            f"[build_knowledge] WARNING: Failed to read PDF {rel_source}: {exc}",
            file=sys.stderr,
        )
        return []

    for page_index, page in enumerate(reader.pages, start=1):
        try:
            page_text = (page.extract_text() or "").strip()
        except Exception:
            page_text = ""
        if not page_text:
            continue
        for sub_index, sub in enumerate(chunk_text_with_lines(page_text), start=1):
            chunks.append(
                {
                    "id": f"{rel_source}#p{page_index}-c{sub_index}",
                    "source": rel_source,
                    "kind": kind,
                    "page": page_index,
                    "startLine": None,
                    "endLine": None,
                    "text": sub["text"],
                }
            )
    return chunks


def scan_directory(base_dir: Path, kind: str) -> list[dict]:
    if not base_dir.exists():
        return []

    chunks: list[dict] = []
    files = sorted(p for p in base_dir.rglob("*") if p.is_file() and p.suffix.lower() in ALL_EXTENSIONS)
    for file_path in files:
        rel_source = file_path.relative_to(ROOT / "source_knowledge").as_posix()
        suffix = file_path.suffix.lower()

        if suffix == ".pdf":
            chunks.extend(extract_pdf_chunks(file_path, rel_source, kind))
            continue

        try:
            content = file_path.read_text(encoding="utf-8", errors="replace")
        except Exception as exc:
            print(f"[build_knowledge] WARNING: Failed to read {rel_source}: {exc}", file=sys.stderr)
            continue

        for idx, sub in enumerate(chunk_text_with_lines(content), start=1):
            chunks.append(
                {
                    "id": f"{rel_source}#c{idx}",
                    "source": rel_source,
                    "kind": kind,
                    "page": None,
                    "startLine": sub["startLine"],
                    "endLine": sub["endLine"],
                    "text": sub["text"],
                }
            )
    return chunks


def main() -> int:
    always_chunks = scan_directory(ALWAYS_DIR, "always")
    doc_chunks = scan_directory(DOCS_DIR, "doc")
    all_chunks = always_chunks + doc_chunks

    payload = {
        "version": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "totalChunks": len(all_chunks),
        "alwaysCount": len(always_chunks),
        "docCount": len(doc_chunks),
        "chunks": all_chunks,
    }

    OUTPUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_FILE.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(
        f"[build_knowledge] Wrote {OUTPUT_FILE.relative_to(ROOT).as_posix()} "
        f"({len(always_chunks)} always, {len(doc_chunks)} doc chunks)."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
