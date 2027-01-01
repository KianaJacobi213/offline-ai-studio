import { describe, expect, it } from 'vitest';
import { buildBatScript, buildShScript, extractCommandCards } from '../src/ui/commandCards';

describe('commandCards', () => {
  it('pairs consecutive bash and powershell blocks without altering either', () => {
    const md = [
      'Run these steps:',
      '```bash',
      'python3 scripts/build_knowledge.py && npm run build',
      '```',
      '```powershell',
      'python scripts/build_knowledge.py; npm run build',
      '```',
    ].join('\n');

    const cards = extractCommandCards(md);
    expect(cards).toHaveLength(1);
    expect(cards[0].bash).toBe('python3 scripts/build_knowledge.py && npm run build');
    expect(cards[0].powershell).toBe('python scripts/build_knowledge.py; npm run build');
  });

  it('auto-generates PowerShell hint for standalone bash blocks and skips non-shell fences', () => {
    const md = [
      '```python',
      'print("ignore me")',
      '```',
      '```bash',
      'python3 app.py && echo done',
      '```',
    ].join('\n');

    const cards = extractCommandCards(md);
    expect(cards).toHaveLength(1);
    expect(cards[0].powershell).toContain('python app.py; echo done');
  });

  it('generates valid .sh and .bat wrapper scripts', () => {
    const sh = buildShScript('echo hello');
    expect(sh.startsWith('#!/usr/bin/env bash')).toBe(true);
    expect(sh).toContain('set -euo pipefail');

    const bat = buildBatScript('Write-Host "ok"');
    expect(bat).toContain('@echo off');
    expect(bat).toContain('powershell -NoProfile');
    expect(bat).toContain('\r\n');
  });
});
