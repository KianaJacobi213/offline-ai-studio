import { describe, expect, it } from 'vitest';
import {
  extractCodeBlocks,
  splitThinkingAndAnswer,
  suggestFilenameForLanguage,
} from '../src/ui/markdown';

describe('markdown & thinking block parser', () => {
  it('separates Gemma 4 channel reasoning traces from final answer', () => {
    const raw = '<|channel>thought\nStep 1: check loops.\nStep 2: write HTML.<channel|>Here is the app:\n```html\n<h1>Hi</h1>\n```';
    const parsed = splitThinkingAndAnswer(raw);
    expect(parsed.thinkingInProgress).toBe(false);
    expect(parsed.thinking).toContain('Step 1: check loops.');
    expect(parsed.answer).toContain('Here is the app:');
    expect(parsed.answer).not.toContain('channel');
  });

  it('separates closed and unclosed streaming <think> blocks', () => {
    const closed = splitThinkingAndAnswer('<think>Plan carefully</think>\nDone!');
    expect(closed.thinking).toBe('Plan carefully');
    expect(closed.answer).toBe('Done!');
    expect(closed.thinkingInProgress).toBe(false);

    const streaming = splitThinkingAndAnswer('<think>Still reasoning about Python');
    expect(streaming.thinking).toBe('Still reasoning about Python');
    expect(streaming.answer).toBe('');
    expect(streaming.thinkingInProgress).toBe(true);
  });

  it('extracts code blocks and maps languages to sensible filenames', () => {
    const md = '```python\ndef add(a, b):\n    return a + b\n```\n```html\n<p>ok</p>\n```';
    const blocks = extractCodeBlocks(md);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].language).toBe('python');
    expect(blocks[0].code).toContain('    return a + b');
    expect(suggestFilenameForLanguage('python')).toBe('script.py');
    expect(suggestFilenameForLanguage('html')).toBe('generated.html');
  });
});
