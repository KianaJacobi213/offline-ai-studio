import { describe, expect, it } from 'vitest';
import { extractTextFromPdfItems } from '../src/knowledge/pdfText';

describe('extractTextFromPdfItems', () => {
  it('preserves Python line breaks and indentation from PDF coordinates', () => {
    const items = [
      { str: 'def greet(name):', transform: [1, 0, 0, 1, 50, 700], width: 90 },
      { str: 'if name:', transform: [1, 0, 0, 1, 74, 686], width: 45 },
      { str: 'print(name)', transform: [1, 0, 0, 1, 98, 672], width: 65 },
    ];

    const out = extractTextFromPdfItems(items);
    const lines = out.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('def greet(name):');
    expect(lines[1].startsWith('    if name:')).toBe(true);
    expect(lines[2].startsWith('        print(name)')).toBe(true);
  });

  it('inserts spaces between separate horizontal tokens on the same line and honors hasEOL', () => {
    const items = [
      { str: 'const', transform: [1, 0, 0, 1, 40, 500], width: 28 },
      { str: 'x = 1;', transform: [1, 0, 0, 1, 75, 500], width: 32, hasEOL: true },
      { str: 'console.log(x);', transform: [1, 0, 0, 1, 40, 486], width: 80 },
    ];

    const out = extractTextFromPdfItems(items);
    expect(out).toBe('const x = 1;\nconsole.log(x);');
  });

  it('returns empty string for empty or scanned pages', () => {
    expect(extractTextFromPdfItems([])).toBe('');
    expect(extractTextFromPdfItems([{ str: '   ' }])).toBe('');
  });
});
