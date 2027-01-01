import { triggerDownload } from '../workspace/fsAdapter';

export interface CommandCardData {
  id: string;
  bash: string;
  powershell: string;
}

const BASH_LANGS = new Set(['bash', 'sh', 'shell', 'zsh']);
const PS_LANGS = new Set(['powershell', 'ps1', 'pwsh', 'cmd', 'bat']);

function toPowerShellHint(bash: string): string {
  return bash
    .replace(/\bpython3\b/g, 'python')
    .replace(/\s*&&\s*/g, '; ')
    .replace(/\bexport\s+([A-Za-z_][A-Za-z0-9_]*)=/g, '$$env:$1=')
    .trim();
}

function toBashHint(ps: string): string {
  return ps
    .replace(/\$env:([A-Za-z_][A-Za-z0-9_]*)=/g, 'export $1=')
    .replace(/\s*;\s*/g, ' && ')
    .trim();
}

/**
 * Extract terminal/install command blocks from AI markdown output and pair
 * Bash + PowerShell variants with safe .sh / .bat script builders.
 */
export function extractCommandCards(markdown: string): CommandCardData[] {
  const regex = /```([a-zA-Z0-9_-]+)\s*\n([\s\S]*?)```/g;
  const rawBlocks: Array<{ kind: 'bash' | 'ps'; code: string }> = [];

  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdown)) !== null) {
    const lang = match[1].toLowerCase();
    const code = match[2].trim();
    if (!code) continue;
    if (BASH_LANGS.has(lang)) {
      rawBlocks.push({ kind: 'bash', code });
    } else if (PS_LANGS.has(lang)) {
      rawBlocks.push({ kind: 'ps', code });
    }
  }

  const cards: CommandCardData[] = [];
  for (let i = 0; i < rawBlocks.length; i++) {
    const current = rawBlocks[i];
    const next = rawBlocks[i + 1];
    if (current.kind === 'bash' && next?.kind === 'ps') {
      cards.push({ id: `cmd-${cards.length + 1}`, bash: current.code, powershell: next.code });
      i++;
    } else if (current.kind === 'ps' && next?.kind === 'bash') {
      cards.push({ id: `cmd-${cards.length + 1}`, bash: next.code, powershell: current.code });
      i++;
    } else if (current.kind === 'bash') {
      cards.push({
        id: `cmd-${cards.length + 1}`,
        bash: current.code,
        powershell: toPowerShellHint(current.code),
      });
    } else {
      cards.push({
        id: `cmd-${cards.length + 1}`,
        bash: toBashHint(current.code),
        powershell: current.code,
      });
    }
  }

  return cards;
}

export function buildShScript(bashCommands: string): string {
  const body = bashCommands.replace(/\r\n/g, '\n').trim();
  return `#!/usr/bin/env bash\nset -euo pipefail\n\n${body}\n`;
}

export function buildBatScript(powershellOrCmd: string): string {
  const normalized = powershellOrCmd.replace(/\r\n/g, '\n').trim();
  const escaped = normalized.replace(/"/g, '\\"').replace(/\n/g, '; ');
  return `@echo off\r\npowershell -NoProfile -ExecutionPolicy Bypass -Command "${escaped}"\r\npause\r\n`;
}

export async function copyText(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
}

export function renderCommandCard(card: CommandCardData): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'command-card';

  const header = document.createElement('div');
  header.className = 'command-card-header';
  const title = document.createElement('span');
  title.textContent = 'Terminal Commands';
  header.appendChild(title);

  const actions = document.createElement('div');
  actions.className = 'command-card-actions';

  const makeBtn = (label: string, onClick: (btn: HTMLButtonElement) => void) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-xs';
    btn.textContent = label;
    btn.addEventListener('click', () => onClick(btn));
    return btn;
  };

  actions.append(
    makeBtn('Copy PowerShell', async (btn) => {
      await copyText(card.powershell);
      btn.textContent = 'Copied PS!';
      setTimeout(() => (btn.textContent = 'Copy PowerShell'), 1200);
    }),
    makeBtn('Copy Bash', async (btn) => {
      await copyText(card.bash);
      btn.textContent = 'Copied Bash!';
      setTimeout(() => (btn.textContent = 'Copy Bash'), 1200);
    }),
    makeBtn('Download .bat', () => {
      const blob = new Blob([buildBatScript(card.powershell)], { type: 'text/plain;charset=utf-8' });
      triggerDownload(blob, `${card.id}.bat`);
    }),
    makeBtn('Download .sh', () => {
      const blob = new Blob([buildShScript(card.bash)], { type: 'text/x-shellscript;charset=utf-8' });
      triggerDownload(blob, `${card.id}.sh`);
    }),
  );

  header.appendChild(actions);

  const pre = document.createElement('pre');
  pre.className = 'command-card-code';
  pre.textContent = `# Bash\n${card.bash}\n\n# PowerShell\n${card.powershell}`;

  wrapper.append(header, pre);
  return wrapper;
}
