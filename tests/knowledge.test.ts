import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import {
  ALWAYS_CHAR_CAP,
  BM25Index,
  buildPromptContext,
  chunkText,
  type KnowledgeChunk,
} from '../src/knowledge/bm25';
import { LocalKnowledgeStore } from '../src/knowledge/localStore';

const sampleChunks: KnowledgeChunk[] = [
  {
    id: 'always/rules.md#c1',
    source: 'always/rules.md',
    kind: 'always',
    page: null,
    startLine: 1,
    endLine: 6,
    text: 'Always normalize Windows paths to POSIX forward slashes.',
  },
  {
    id: 'private/manual.pdf#p4-c1',
    source: 'private/manual.pdf',
    kind: 'private',
    page: 4,
    startLine: null,
    endLine: null,
    text: 'Hydraulic valve calibration requires setting baseline pressure to 42 bar before purging air.',
  },
  {
    id: 'docs/sensor.py#c1',
    source: 'docs/sensor.py',
    kind: 'doc',
    page: null,
    startLine: 1,
    endLine: 12,
    text: 'def read_temperature_celsius(pin):\n    raw = analog_read(pin)\n    return (raw * 3.3 / 4095) * 100.0',
  },
  {
    id: 'docs/dashboard.html#c1',
    source: 'docs/dashboard.html',
    kind: 'doc',
    page: null,
    startLine: 1,
    endLine: 20,
    text: '<canvas id="chart"></canvas><script>renderOfflineSparkline([10, 22, 18]);</script>',
  },
];

describe('BM25 knowledge engine & prompt budgeting', () => {
  it('ranks PDF, Python, and HTML chunks accurately', () => {
    const index = new BM25Index(sampleChunks);

    const pdfHits = index.search('hydraulic valve pressure calibration');
    expect(pdfHits[0]?.chunk.source).toBe('private/manual.pdf');
    expect(pdfHits[0]?.chunk.page).toBe(4);

    const pyHits = index.search('read_temperature_celsius analog_read');
    expect(pyHits[0]?.chunk.source).toBe('docs/sensor.py');

    const htmlHits = index.search('canvas offline sparkline');
    expect(htmlHits[0]?.chunk.source).toBe('docs/dashboard.html');
  });

  it('matches Romanian terms identically with or without diacritics', () => {
    const roIndex = new BM25Index([
      {
        id: 'docs/curs3.docx#c1',
        source: 'docs/Curs 3 - Funcții.docx',
        kind: 'doc',
        page: null,
        startLine: 1,
        endLine: 5,
        text: 'Definirea funcțiilor în Python și gestionarea interfețelor grafice pentru clienți.',
      },
    ]);

    expect(roIndex.search('functii interfete clienti')[0]?.chunk.source).toBe('docs/Curs 3 - Funcții.docx');
    expect(roIndex.search('funcțiilor clienți')[0]?.chunk.source).toBe('docs/Curs 3 - Funcții.docx');
  });

  it('caps always/ rules at 1,500 chars and truncates retrieved chunks within token budget', () => {
    const bigAlways: KnowledgeChunk[] = [
      {
        id: 'always/big.md#c1',
        source: 'always/big.md',
        kind: 'always',
        page: null,
        startLine: 1,
        endLine: 100,
        text: 'A'.repeat(2400),
      },
    ];
    const hugeDoc = {
      chunk: {
        id: 'docs/long.md#c1',
        source: 'docs/long.md',
        kind: 'doc' as const,
        page: null,
        startLine: 1,
        endLine: 100,
        text: 'B'.repeat(2000),
      },
      score: 5,
    };

    const result = buildPromptContext(bigAlways, [hugeDoc], { maxTokens: 450 });
    expect(result.alwaysText.length).toBeLessThanOrEqual(ALWAYS_CHAR_CAP);
    expect(result.estimatedTokens).toBeLessThanOrEqual(450);
    expect(result.truncated).toBe(true);
  });

  it('preserves filename and page/line citations in prompt context', () => {
    const index = new BM25Index(sampleChunks);
    const hits = index.search('hydraulic valve');
    const ctx = buildPromptContext(index.getAlwaysChunks(), hits, { maxTokens: 1200 });
    expect(ctx.citations).toContain('private/manual.pdf (p.4)');
    expect(ctx.retrievedText).toContain('[private/manual.pdf (p.4)]');
  });

  it('chunks large text with overlap and normalizes backslashes', () => {
    const text = 'line\n'.repeat(600);
    const chunks = chunkText(text, 'private\\notes.txt', 'private');
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks[0].source).toBe('private/notes.txt');
    expect(chunks[0].startLine).toBe(1);
    expect(chunks[1].startLine).toBeGreaterThan(1);
  });

  it('persists, lists, and deletes private documents in IndexedDB', async () => {
    const store = new LocalKnowledgeStore(new IDBFactory());
    await store.saveDocument({
      source: 'private\\spec.pdf',
      name: 'spec.pdf',
      size: 2048,
      addedAt: new Date().toISOString(),
      chunks: [sampleChunks[1]],
    });

    const docs = await store.listDocuments();
    expect(docs).toHaveLength(1);
    expect(docs[0].source).toBe('private/spec.pdf');

    const chunks = await store.getAllChunks();
    expect(chunks).toHaveLength(1);
    expect(chunks[0].page).toBe(4);

    await store.deleteDocument('private\\spec.pdf');
    expect(await store.listDocuments()).toHaveLength(0);
  });
});
