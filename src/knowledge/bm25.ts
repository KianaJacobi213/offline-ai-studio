export type KnowledgeKind = 'always' | 'doc' | 'private';

export interface KnowledgeChunk {
  id: string;
  source: string;
  kind: KnowledgeKind;
  page: number | null;
  startLine: number | null;
  endLine: number | null;
  text: string;
}

export interface KnowledgeIndexFile {
  version: number;
  generatedAt: string;
  totalChunks: number;
  alwaysCount: number;
  docCount: number;
  chunks: KnowledgeChunk[];
}

export interface ScoredChunk {
  chunk: KnowledgeChunk;
  score: number;
}

export interface PromptContextResult {
  alwaysText: string;
  retrievedText: string;
  citations: string[];
  estimatedTokens: number;
  truncated: boolean;
}

export const ALWAYS_CHAR_CAP = 1500;
export const CHARS_PER_TOKEN = 4;
const DEFAULT_CHUNK_SIZE = 1000;
const DEFAULT_CHUNK_OVERLAP = 150;

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her',
  'was', 'one', 'our', 'out', 'has', 'have', 'this', 'that', 'with', 'from',
  'they', 'will', 'would', 'there', 'their', 'what', 'about', 'which', 'when',
  'into', 'your', 'just', 'also', 'more', 'some', 'such', 'than', 'then',
]);

export function tokenize(text: string): string[] {
  // Fold diacritics (e.g., Romanian funcții -> functii, interfețe -> interfete)
  // so queries match accurately with or without accents.
  const folded = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const raw = folded.match(/[a-z0-9_]+/g);
  if (!raw) return [];
  return raw.filter((tok) => tok.length >= 2 && !STOP_WORDS.has(tok));
}

export function formatCitation(chunk: KnowledgeChunk): string {
  if (chunk.page !== null) {
    return `${chunk.source} (p.${chunk.page})`;
  }
  if (chunk.startLine !== null && chunk.endLine !== null) {
    return `${chunk.source} (L${chunk.startLine}-${chunk.endLine})`;
  }
  return chunk.source;
}

export function chunkText(
  text: string,
  source: string,
  kind: KnowledgeKind,
  options?: { chunkSize?: number; overlap?: number; page?: number | null },
): KnowledgeChunk[] {
  const chunkSize = options?.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const overlap = options?.overlap ?? DEFAULT_CHUNK_OVERLAP;
  const page = options?.page ?? null;
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) return [];

  const step = Math.max(1, chunkSize - overlap);
  const chunks: KnowledgeChunk[] = [];
  let start = 0;
  let index = 1;

  while (start < normalized.length) {
    const end = Math.min(normalized.length, start + chunkSize);
    const snippet = normalized.slice(start, end).trim();
    if (snippet) {
      let startLine: number | null = null;
      let endLine: number | null = null;
      if (page === null) {
        startLine = normalized.slice(0, start).split('\n').length;
        endLine = normalized.slice(0, end).split('\n').length;
      }
      chunks.push({
        id: page !== null ? `${source}#p${page}-c${index}` : `${source}#c${index}`,
        source: source.replace(/\\/g, '/'),
        kind,
        page,
        startLine,
        endLine,
        text: snippet,
      });
      index++;
    }
    if (end >= normalized.length) break;
    start += step;
  }

  return chunks;
}

interface IndexedDoc {
  chunk: KnowledgeChunk;
  length: number;
  tf: Map<string, number>;
}

export class BM25Index {
  private docs: IndexedDoc[] = [];
  private docFreq = new Map<string, number>();
  private totalLength = 0;
  private readonly k1: number;
  private readonly b: number;

  constructor(chunks: KnowledgeChunk[] = [], options?: { k1?: number; b?: number }) {
    this.k1 = options?.k1 ?? 1.5;
    this.b = options?.b ?? 0.75;
    if (chunks.length > 0) {
      this.addChunks(chunks);
    }
  }

  addChunks(chunks: KnowledgeChunk[]): void {
    for (const chunk of chunks) {
      const tokens = tokenize(`${chunk.source} ${chunk.text}`);
      const tf = new Map<string, number>();
      for (const tok of tokens) {
        tf.set(tok, (tf.get(tok) ?? 0) + 1);
      }
      for (const term of tf.keys()) {
        this.docFreq.set(term, (this.docFreq.get(term) ?? 0) + 1);
      }
      this.docs.push({ chunk, length: tokens.length, tf });
      this.totalLength += tokens.length;
    }
  }

  replaceAll(chunks: KnowledgeChunk[]): void {
    this.docs = [];
    this.docFreq.clear();
    this.totalLength = 0;
    this.addChunks(chunks);
  }

  getAllChunks(): KnowledgeChunk[] {
    return this.docs.map((d) => d.chunk);
  }

  getAlwaysChunks(): KnowledgeChunk[] {
    return this.docs.filter((d) => d.chunk.kind === 'always').map((d) => d.chunk);
  }

  size(): number {
    return this.docs.length;
  }

  search(query: string, topK = 5, options?: { includeAlways?: boolean }): ScoredChunk[] {
    const queryTokens = tokenize(query);
    if (queryTokens.length === 0 || this.docs.length === 0) return [];

    const includeAlways = options?.includeAlways ?? false;
    const totalDocs = this.docs.length;
    const avgDocLen = Math.max(this.totalLength / totalDocs, 1);
    const results: ScoredChunk[] = [];

    for (const doc of this.docs) {
      if (!includeAlways && doc.chunk.kind === 'always') continue;
      let score = 0;
      for (const term of queryTokens) {
        const tf = doc.tf.get(term);
        if (!tf) continue;
        const df = this.docFreq.get(term) ?? 0;
        const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
        const denom = tf + this.k1 * (1 - this.b + this.b * (doc.length / avgDocLen));
        score += (idf * (tf * (this.k1 + 1))) / denom;
      }
      if (score > 0) {
        results.push({ chunk: doc.chunk, score });
      }
    }

    results.sort((a, b) => b.score - a.score);
    return results.slice(0, topK);
  }
}

export function buildPromptContext(
  alwaysChunks: KnowledgeChunk[],
  retrieved: ScoredChunk[],
  options?: { maxTokens?: number; alwaysCharCap?: number },
): PromptContextResult {
  const alwaysCharCap = Math.min(options?.alwaysCharCap ?? ALWAYS_CHAR_CAP, ALWAYS_CHAR_CAP);
  const maxChars = Math.max(0, (options?.maxTokens ?? 1600) * CHARS_PER_TOKEN);

  let alwaysText = '';
  let truncated = false;

  for (const chunk of alwaysChunks) {
    const next = alwaysText ? `${alwaysText}\n\n${chunk.text}` : chunk.text;
    if (next.length > alwaysCharCap) {
      const remaining = alwaysCharCap - alwaysText.length - (alwaysText ? 2 : 0);
      if (remaining > 0) {
        alwaysText += (alwaysText ? '\n\n' : '') + chunk.text.slice(0, remaining);
      }
      truncated = true;
      break;
    }
    alwaysText = next;
  }

  if (alwaysText.length > maxChars) {
    alwaysText = alwaysText.slice(0, maxChars);
    truncated = true;
  }

  const remainingBudget = Math.max(0, maxChars - alwaysText.length);
  const blocks: string[] = [];
  const citations: string[] = [];
  let usedChars = 0;

  for (const item of retrieved) {
    const cite = formatCitation(item.chunk);
    const block = `[${cite}]\n${item.chunk.text}`;
    const sep = blocks.length > 0 ? 2 : 0;
    if (usedChars + sep + block.length <= remainingBudget) {
      blocks.push(block);
      citations.push(cite);
      usedChars += sep + block.length;
      continue;
    }

    const available = remainingBudget - usedChars - sep;
    const header = `[${cite}]\n`;
    if (available > header.length + 40) {
      blocks.push(header + item.chunk.text.slice(0, available - header.length - 1) + '…');
      citations.push(cite);
      usedChars = remainingBudget;
    }
    truncated = true;
    break;
  }

  const retrievedText = blocks.join('\n\n');
  const estimatedTokens = Math.ceil((alwaysText.length + retrievedText.length) / CHARS_PER_TOKEN);

  return {
    alwaysText,
    retrievedText,
    citations,
    estimatedTokens,
    truncated,
  };
}

export async function loadBundledKnowledge(url = './knowledge.json'): Promise<KnowledgeChunk[]> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to load ${url} (${response.status})`);
  }
  const data = (await response.json()) as Partial<KnowledgeIndexFile>;
  return Array.isArray(data.chunks) ? data.chunks : [];
}
