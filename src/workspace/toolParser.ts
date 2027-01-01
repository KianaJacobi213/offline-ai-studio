import { tryNormalizePath } from './paths';

export type ToolActionType = 'read_file' | 'write_file' | 'create_file';

export interface ParsedToolAction {
  action: ToolActionType;
  path: string;
  content?: string;
}

export interface ToolParseResult {
  actions: ParsedToolAction[];
  errors: string[];
}

const VALID_ACTIONS = new Set<ToolActionType>(['read_file', 'write_file', 'create_file']);

function repairJsonLike(raw: string): string {
  // Replace smart quotes that small models occasionally emit.
  let cleaned = raw
    .trim()
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'");

  // Remove trailing commas before closing } or ].
  cleaned = cleaned.replace(/,\s*([}\]])/g, '$1');

  // Escape literal newlines/tabs inside JSON double-quoted strings.
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      escaped = inString;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out += ch;
      continue;
    }
    if (inString && ch === '\n') {
      out += '\\n';
      continue;
    }
    if (inString && ch === '\r') {
      continue;
    }
    if (inString && ch === '\t') {
      out += '\\t';
      continue;
    }
    out += ch;
  }

  return out;
}

function tryParseJsonCandidate(candidate: string): unknown | null {
  try {
    return JSON.parse(candidate);
  } catch {
    try {
      return JSON.parse(repairJsonLike(candidate));
    } catch {
      return null;
    }
  }
}

function extractCandidates(text: string): string[] {
  const candidates: string[] = [];

  // 1. Fenced blocks (including unclosed trailing fence from truncated generation).
  const fenceRegex = /```(?:json|tool|action)?\s*\n([\s\S]*?)(?:```|$)/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(text)) !== null) {
    const body = match[1].trim();
    if (body.startsWith('{') || body.startsWith('[')) {
      candidates.push(body);
    }
  }

  // 2. If no fenced JSON candidates matched, scan top-level balanced JSON objects.
  if (candidates.length === 0) {
    let depth = 0;
    let start = -1;
    let inString = false;
    let escaped = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === '{') {
        if (depth === 0) start = i;
        depth++;
      } else if (ch === '}' && depth > 0) {
        depth--;
        if (depth === 0 && start !== -1) {
          candidates.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }

  return candidates;
}

function validateRecord(item: unknown, actions: ParsedToolAction[], errors: string[]): void {
  if (!item || typeof item !== 'object') return;
  const obj = item as Record<string, unknown>;
  const rawAction = typeof obj.action === 'string' ? obj.action.trim() : typeof obj.tool === 'string' ? obj.tool.trim() : '';
  if (!rawAction || !VALID_ACTIONS.has(rawAction as ToolActionType)) {
    return;
  }

  const rawPath = typeof obj.path === 'string' ? obj.path : '';
  const safePath = tryNormalizePath(rawPath);
  if (!safePath) {
    errors.push(`Rejected invalid or unsafe path for ${rawAction}: "${rawPath}"`);
    return;
  }

  const action = rawAction as ToolActionType;
  if (action === 'write_file' || action === 'create_file') {
    if (typeof obj.content !== 'string') {
      errors.push(`Missing string "content" for ${action} on "${safePath}"`);
      return;
    }
    actions.push({ action, path: safePath, content: obj.content });
  } else {
    actions.push({ action, path: safePath });
  }
}

/**
 * Parse structured file-edit tool actions emitted by small local LLMs.
 * Recovers from common formatting issues (fences, trailing commas, unescaped newlines,
 * smart quotes) and normalizes Windows backslashes to safe POSIX paths.
 */
export function parseToolActions(output: string): ToolParseResult {
  const actions: ParsedToolAction[] = [];
  const errors: string[] = [];
  const candidates = extractCandidates(output);

  for (const candidate of candidates) {
    const parsed = tryParseJsonCandidate(candidate);
    if (parsed === null) {
      if (/["\u201C](?:action|tool)["\u201D]\s*:/.test(candidate)) {
        errors.push('Could not parse malformed tool action JSON block.');
      }
      continue;
    }
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        validateRecord(item, actions, errors);
      }
    } else {
      validateRecord(parsed, actions, errors);
    }
  }

  return { actions, errors };
}
