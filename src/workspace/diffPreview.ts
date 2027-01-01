export type DiffLineType = 'context' | 'add' | 'remove';

export interface DiffLine {
  type: DiffLineType;
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface FileDiff {
  path: string;
  isNewFile: boolean;
  added: number;
  removed: number;
  lines: DiffLine[];
  unifiedText: string;
}

function splitLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
}

/**
 * Compute a clean LCS-based unified line diff for the Approve / Reject gate
 * before writing any AI-proposed file edit.
 */
export function buildUnifiedDiff(
  path: string,
  before: string,
  after: string,
  isNewFile = false,
): FileDiff {
  const oldLines = isNewFile ? [] : splitLines(before);
  const newLines = splitLines(after);
  const m = oldLines.length;
  const n = newLines.length;

  let lines: DiffLine[] = [];

  // Guard against huge quadratic DP tables on very large files.
  if (m * n > 250_000) {
    lines = [
      ...oldLines.map((text, idx) => ({ type: 'remove' as const, oldLine: idx + 1, newLine: null, text })),
      ...newLines.map((text, idx) => ({ type: 'add' as const, oldLine: null, newLine: idx + 1, text })),
    ];
  } else {
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (oldLines[i] === newLines[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldLines[i] === newLines[j]) {
        lines.push({ type: 'context', oldLine: i + 1, newLine: j + 1, text: oldLines[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        lines.push({ type: 'remove', oldLine: i + 1, newLine: null, text: oldLines[i] });
        i++;
      } else {
        lines.push({ type: 'add', oldLine: null, newLine: j + 1, text: newLines[j] });
        j++;
      }
    }
    while (i < m) {
      lines.push({ type: 'remove', oldLine: i + 1, newLine: null, text: oldLines[i] });
      i++;
    }
    while (j < n) {
      lines.push({ type: 'add', oldLine: null, newLine: j + 1, text: newLines[j] });
      j++;
    }
  }

  let added = 0;
  let removed = 0;
  const header = [isNewFile ? '--- /dev/null' : `--- a/${path}`, `+++ b/${path}`];
  const body = lines.map((line) => {
    if (line.type === 'add') {
      added++;
      return `+${line.text}`;
    }
    if (line.type === 'remove') {
      removed++;
      return `-${line.text}`;
    }
    return ` ${line.text}`;
  });

  return {
    path,
    isNewFile,
    added,
    removed,
    lines,
    unifiedText: [...header, ...body].join('\n'),
  };
}
