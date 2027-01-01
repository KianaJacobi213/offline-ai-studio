#!/usr/bin/env python3
"""Compile source_knowledge/ into public/knowledge.json for offline BM25 RAG."""

from __future__ import annotations

import json
import re
import sys
import unicodedata
import zipfile
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parent.parent
ALWAYS_DIR = ROOT / "source_knowledge" / "always"
DOCS_DIR = ROOT / "source_knowledge" / "docs"
OUTPUT_FILE = ROOT / "public" / "knowledge.json"

TEXT_EXTENSIONS = {".py", ".css", ".js", ".ts", ".md", ".txt", ".yml", ".yaml"}
HTML_EXTENSIONS = {".html", ".htm"}
DOCX_EXTENSIONS = {".docx"}
PDF_EXTENSIONS = {".pdf"}
ALL_EXTENSIONS = TEXT_EXTENSIONS | HTML_EXTENSIONS | DOCX_EXTENSIONS | PDF_EXTENSIONS

CHUNK_SIZE = 1000
CHUNK_OVERLAP = 150

WORD_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


class _ReadableHTMLParser(HTMLParser):
    """Strip <script>/<style>/<svg> bloat while preserving readable text and code newlines."""

    _SKIP_TAGS = {"script", "style", "svg", "noscript", "head"}
    _BLOCK_TAGS = {
        "p", "div", "section", "article", "header", "footer", "main", "aside",
        "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "pre", "br", "hr", "blockquote",
    }

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._parts: list[str] = []

    def handle_starttag(self, tag: str, attrs) -> None:
        t = tag.lower()
        if t in self._SKIP_TAGS:
            self._skip_depth += 1
        elif self._skip_depth == 0 and t in self._BLOCK_TAGS:
            self._parts.append("\n")
        elif self._skip_depth == 0 and t in {"td", "th"}:
            self._parts.append(" | ")

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in self._SKIP_TAGS and self._skip_depth > 0:
            self._skip_depth -= 1
        elif self._skip_depth == 0 and t in self._BLOCK_TAGS:
            self._parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0 and data:
            self._parts.append(data)

    def get_text(self) -> str:
        raw = "".join(self._parts)
        raw = raw.replace("\r\n", "\n").replace("\r", "\n")
        lines = [re.sub(r"[ \t]+", " ", line).strip() for line in raw.split("\n")]
        cleaned = "\n".join(line for line in lines if line)
        return re.sub(r"\n{3,}", "\n\n", cleaned).strip()


def extract_html_text(raw_html: str) -> str:
    parser = _ReadableHTMLParser()
    parser.feed(raw_html)
    parser.close()
    return parser.get_text()


def extract_docx_text(path: Path) -> str:
    """Pure-stdlib DOCX text extractor preserving paragraph and table row structure."""
    try:
        with zipfile.ZipFile(path) as zf:
            xml_bytes = zf.read("word/document.xml")
    except Exception as exc:
        print(f"[build_knowledge] WARNING: Failed to read DOCX {path.name}: {exc}", file=sys.stderr)
        return ""

    root = ET.fromstring(xml_bytes)
    lines: list[str] = []

    for elem in root.iter():
        if elem.tag == f"{WORD_NS}p":
            parts: list[str] = []
            for sub in elem.iter():
                if sub.tag == f"{WORD_NS}t" and sub.text:
                    parts.append(sub.text)
                elif sub.tag == f"{WORD_NS}tab":
                    parts.append("    ")
                elif sub.tag == f"{WORD_NS}br":
                    parts.append("\n")
            line = "".join(parts).strip()
            if line:
                lines.append(line)

    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


SECRET_PATTERNS = [
    re.compile(r"\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}"),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}"),
    re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}"),
    re.compile(r"\bAIza[0-9A-Za-z_-]{20,}"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}"),
]


def redact_secrets(text: str) -> str:
    """Scrub accidental API keys / tokens before writing public/knowledge.json."""
    out = text
    for pattern in SECRET_PATTERNS:
        out = pattern.sub("<REDACTED_API_KEY>", out)
    return out


def chunk_text_with_lines(text: str, chunk_size: int = CHUNK_SIZE, overlap: int = CHUNK_OVERLAP):
    """Split text into overlapping chunks preserving approximate start/end line numbers."""
    normalized = redact_secrets(text.replace("\r\n", "\n").replace("\r", "\n")).strip()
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


def normalize_source_path(rel_path: str) -> str:
    # Normalize macOS NFD filenames (e.g., Interfețe -> Interfețe) for consistent cross-OS keys.
    return unicodedata.normalize("NFC", rel_path.replace("\\", "/"))


def scan_directory(base_dir: Path, kind: str) -> list[dict]:
    if not base_dir.exists():
        return []

    chunks: list[dict] = []
    files = sorted(
        p for p in base_dir.rglob("*")
        if p.is_file() and (p.suffix.lower() in ALL_EXTENSIONS or p.name in {"Dockerfile", "Makefile"})
    )
    for file_path in files:
        rel_source = normalize_source_path(file_path.relative_to(ROOT / "source_knowledge").as_posix())
        suffix = file_path.suffix.lower()

        if suffix in PDF_EXTENSIONS:
            chunks.extend(extract_pdf_chunks(file_path, rel_source, kind))
            continue

        if suffix in DOCX_EXTENSIONS:
            content = extract_docx_text(file_path)
            if not content:
                continue
        elif suffix in HTML_EXTENSIONS:
            try:
                raw_html = file_path.read_text(encoding="utf-8", errors="replace")
            except Exception as exc:
                print(f"[build_knowledge] WARNING: Failed to read {rel_source}: {exc}", file=sys.stderr)
                continue
            content = extract_html_text(raw_html)
            if not content:
                continue
        else:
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
