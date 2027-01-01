export interface ThinkingSplit {
  thinking: string;
  answer: string;
  thinkingInProgress: boolean;
}

export interface CodeBlock {
  language: string;
  code: string;
}

/**
 * Split model reasoning traces (<think>...</think>, <thought>...</thought>,
 * or Gemma 4 <|channel>thought...<channel|>) cleanly away from the final answer.
 * Handles unclosed tags during live streaming.
 */
export function splitThinkingAndAnswer(raw: string): ThinkingSplit {
  const thoughts: string[] = [];
  let working = raw;
  let thinkingInProgress = false;

  // Gemma 4 channel format: <|channel>thought\n...<channel|>
  const gemmaClosed = /<\|channel>thought\s*([\s\S]*?)<channel\|>/gi;
  working = working.replace(gemmaClosed, (_m, inner: string) => {
    const trimmed = inner.trim();
    if (trimmed) thoughts.push(trimmed);
    return '';
  });

  // Closed <think>...</think> and <thought>...</thought>
  const tagClosed = /<(think|thought)>([\s\S]*?)<\/\1>/gi;
  working = working.replace(tagClosed, (_m, _tag: string, inner: string) => {
    const trimmed = inner.trim();
    if (trimmed) thoughts.push(trimmed);
    return '';
  });

  // Unclosed streaming thinking block at EOF.
  const gemmaOpen = /<\|channel>thought\s*([\s\S]*)$/i;
  const gemmaOpenMatch = gemmaOpen.exec(working);
  if (gemmaOpenMatch) {
    const trimmed = gemmaOpenMatch[1].trim();
    if (trimmed) thoughts.push(trimmed);
    working = working.slice(0, gemmaOpenMatch.index);
    thinkingInProgress = true;
  }

  const tagOpen = /<(think|thought)>([\s\S]*)$/i;
  const tagOpenMatch = tagOpen.exec(working);
  if (tagOpenMatch) {
    const trimmed = tagOpenMatch[2].trim();
    if (trimmed) thoughts.push(trimmed);
    working = working.slice(0, tagOpenMatch.index);
    thinkingInProgress = true;
  }

  return {
    thinking: thoughts.join('\n\n---\n\n').trim(),
    answer: working.trim(),
    thinkingInProgress,
  };
}

export function extractCodeBlocks(markdown: string): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  const regex = /```([a-zA-Z0-9_+-]*)\s*\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdown)) !== null) {
    const language = (match[1] || 'text').toLowerCase();
    const code = match[2].replace(/\n$/, '');
    if (code.trim()) {
      blocks.push({ language, code });
    }
  }
  return blocks;
}

export function suggestFilenameForLanguage(language: string, index = 1): string {
  const lang = language.toLowerCase();
  if (lang === 'html' || lang === 'htm') return index === 1 ? 'generated.html' : `generated-${index}.html`;
  if (lang === 'css') return 'styles.css';
  if (lang === 'python' || lang === 'py') return 'script.py';
  if (lang === 'javascript' || lang === 'js') return 'app.js';
  if (lang === 'typescript' || lang === 'ts') return 'app.ts';
  if (lang === 'json') return 'data.json';
  if (lang === 'bash' || lang === 'sh') return 'run.sh';
  if (lang === 'powershell' || lang === 'ps1') return 'run.ps1';
  return `snippet-${index}.txt`;
}

export interface RichRenderCallbacks {
  onCopyCode?: (code: string, btn: HTMLButtonElement) => void;
  onApplyToEditor?: (language: string, code: string) => void;
  onRunPreview?: (code: string) => void;
  isStreaming?: boolean;
}

function appendInlineFormatted(target: HTMLElement, text: string): void {
  // Strictly DOM-based (zero innerHTML) so untrusted model output can never inject HTML/JS.
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      target.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      const code = document.createElement('code');
      code.className = 'inline-code';
      code.textContent = token.slice(1, -1);
      target.appendChild(code);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = token.slice(2, -2);
      target.appendChild(strong);
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < text.length) {
    target.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

function appendProseBlock(container: HTMLElement, prose: string): void {
  const lines = prose.replace(/\r\n/g, '\n').split('\n');
  for (const line of lines) {
    if (!line.trim()) {
      continue;
    }
    const headingMatch = /^(#{1,3})\s+(.*)$/.exec(line);
    if (headingMatch) {
      const h = document.createElement('div');
      h.className = `md-h md-h${headingMatch[1].length}`;
      appendInlineFormatted(h, headingMatch[2]);
      container.appendChild(h);
      continue;
    }
    const p = document.createElement('div');
    p.className = 'md-p';
    appendInlineFormatted(p, line);
    container.appendChild(p);
  }
}

export function renderRichMessage(
  container: HTMLElement,
  rawText: string,
  callbacks: RichRenderCallbacks = {},
): void {
  container.innerHTML = '';
  const { thinking, answer, thinkingInProgress } = splitThinkingAndAnswer(rawText);

  if (thinking) {
    const details = document.createElement('details');
    details.className = 'thinking-box';
    if (thinkingInProgress) {
      details.open = true;
    }
    const summary = document.createElement('summary');
    summary.textContent = thinkingInProgress ? 'Thinking…' : 'Reasoning (click to inspect)';
    const body = document.createElement('pre');
    body.className = 'thinking-body';
    body.textContent = thinking;
    details.append(summary, body);
    container.appendChild(details);
  }

  const display = answer || (thinkingInProgress ? '' : rawText);
  if (!display) return;

  // Split around fenced code blocks (including trailing unclosed block during streaming).
  const fenceRegex = /```([a-zA-Z0-9_+-]*)\s*\n([\s\S]*?)(?:```|$)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let codeIndex = 0;

  while ((match = fenceRegex.exec(display)) !== null) {
    if (match.index > lastIndex) {
      appendProseBlock(container, display.slice(lastIndex, match.index));
    }
    const language = (match[1] || 'text').toLowerCase();
    const code = match[2].replace(/\n$/, '');
    codeIndex++;

    const card = document.createElement('div');
    card.className = 'code-block-card';
    const header = document.createElement('div');
    header.className = 'code-block-header';
    const langLabel = document.createElement('span');
    langLabel.className = 'code-block-lang';
    langLabel.textContent = language;

    const actions = document.createElement('div');
    actions.className = 'btn-row';

    if (callbacks.onCopyCode) {
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-xs';
      copyBtn.textContent = 'Copy';
      copyBtn.addEventListener('click', () => callbacks.onCopyCode!(code, copyBtn));
      actions.appendChild(copyBtn);
    }

    const isPreviewableHtml =
      language === 'html' || language === 'htm' || /^\s*<!doctype html|^\s*<html/i.test(code);
    const isToolJson = language === 'json' && /"(?:action|tool)"\s*:/.test(code);

    if (!callbacks.isStreaming && callbacks.onApplyToEditor && !isToolJson) {
      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'btn btn-xs';
      applyBtn.textContent = 'Use in Editor';
      applyBtn.title = `Load as ${suggestFilenameForLanguage(language, codeIndex)} in the editor`;
      applyBtn.addEventListener('click', () => callbacks.onApplyToEditor!(language, code));
      actions.appendChild(applyBtn);
    }

    if (!callbacks.isStreaming && callbacks.onRunPreview && isPreviewableHtml) {
      const runBtn = document.createElement('button');
      runBtn.type = 'button';
      runBtn.className = 'btn btn-xs btn-primary';
      runBtn.textContent = 'Run Preview';
      runBtn.addEventListener('click', () => callbacks.onRunPreview!(code));
      actions.appendChild(runBtn);
    }

    header.append(langLabel, actions);
    const pre = document.createElement('pre');
    pre.className = 'code-block-pre';
    pre.textContent = code;
    card.append(header, pre);
    container.appendChild(card);

    lastIndex = fenceRegex.lastIndex;
  }

  if (lastIndex < display.length) {
    appendProseBlock(container, display.slice(lastIndex));
  }
}
