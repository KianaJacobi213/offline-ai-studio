export interface PdfTextItemLike {
  str: string;
  hasEOL?: boolean;
  transform?: number[];
  width?: number;
  height?: number;
}

/**
 * Reconstruct readable lines and approximate indentation from PDF.js text items
 * so code instructions in uploaded PDFs keep line breaks and Python-style indentation.
 */
export function extractTextFromPdfItems(items: PdfTextItemLike[]): string {
  if (!items.length) return '';

  const lines: string[] = [];
  let currentLine = '';
  let lastY: number | null = null;
  let lastEndX: number | null = null;
  let minLeftX: number | null = null;
  let lineStartX: number | null = null;

  // Estimate left margin from non-empty positioned items so code indentation stays relative.
  for (const item of items) {
    if (!item.str.trim() || !item.transform || item.transform.length < 6) continue;
    const x = item.transform[4];
    if (minLeftX === null || x < minLeftX) {
      minLeftX = x;
    }
  }

  const flush = () => {
    lines.push(currentLine.replace(/\s+$/, ''));
    currentLine = '';
    lastEndX = null;
    lineStartX = null;
  };

  for (const item of items) {
    const raw = item.str ?? '';
    const hasCoords = Boolean(item.transform && item.transform.length >= 6);
    const x = hasCoords ? item.transform![4] : null;
    const y = hasCoords ? item.transform![5] : null;

    if (lastY !== null && y !== null && Math.abs(y - lastY) > 2.5) {
      flush();
    }

    if (currentLine.length === 0 && raw.trim().length > 0 && x !== null) {
      lineStartX = x;
      if (minLeftX !== null && x - minLeftX > 8) {
        // Approximate ~5pt per space, capped to avoid wild indent from centered headings.
        const spaces = Math.min(16, Math.max(2, Math.round((x - minLeftX) / 6)));
        currentLine += ' '.repeat(spaces);
      }
    } else if (
      currentLine.length > 0 &&
      lastEndX !== null &&
      x !== null &&
      x - lastEndX > 2.5 &&
      !currentLine.endsWith(' ') &&
      !raw.startsWith(' ')
    ) {
      currentLine += ' ';
    }

    currentLine += raw;
    if (x !== null) {
      lastEndX = x + (typeof item.width === 'number' ? item.width : raw.length * 4.5);
    }
    if (y !== null) {
      lastY = y;
    } else if (lineStartX === null) {
      lastY = null;
    }

    if (item.hasEOL) {
      flush();
      lastY = null;
    }
  }

  if (currentLine.length > 0) {
    flush();
  }

  // Collapse runs of 3+ blank lines while preserving single blank lines between blocks.
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
