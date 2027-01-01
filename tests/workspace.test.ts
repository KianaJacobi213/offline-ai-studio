import { describe, expect, it } from 'vitest';
import { buildUnifiedDiff } from '../src/workspace/diffPreview';
import { WorkspaceAdapter } from '../src/workspace/fsAdapter';
import { normalizePath } from '../src/workspace/paths';
import { parseToolActions } from '../src/workspace/toolParser';

describe('paths normalization & traversal protection', () => {
  it('normalizes Windows backslashes and redundant slashes', () => {
    expect(normalizePath('src\\ui\\app.ts')).toBe('src/ui/app.ts');
    expect(normalizePath('.\\folder//sub\\file.py')).toBe('folder/sub/file.py');
    expect(normalizePath('/index.html')).toBe('index.html');
  });

  it('rejects traversal and drive-letter paths', () => {
    expect(() => normalizePath('src\\..\\..\\etc\\passwd')).toThrow(/traversal/i);
    expect(() => normalizePath('C:\\Windows\\System32\\cmd.exe')).toThrow(/absolute/i);
    expect(() => normalizePath('')).toThrow(/empty/i);
  });
});

describe('toolParser recovery & safety', () => {
  it('extracts valid actions from fenced JSON and normalizes Windows paths', () => {
    const output = `Here is the update:\n\`\`\`json\n{"action":"write_file","path":"src\\\\demo.html","content":"<h1>Hi</h1>"}\n\`\`\``;
    const res = parseToolActions(output);
    expect(res.errors).toHaveLength(0);
    expect(res.actions).toEqual([
      { action: 'write_file', path: 'src/demo.html', content: '<h1>Hi</h1>' },
    ]);
  });

  it('recovers from trailing commas, smart quotes, and unescaped newlines', () => {
    const output = `\`\`\`json\n{\n  “action”: “create_file”,\n  “path”: “scripts/hello.py”,\n  “content”: “print('hi')\nprint('offline')”,\n}\n\`\`\``;
    const res = parseToolActions(output);
    expect(res.errors).toHaveLength(0);
    expect(res.actions).toHaveLength(1);
    expect(res.actions[0].path).toBe('scripts/hello.py');
    expect(res.actions[0].content).toContain('\n');
  });

  it('extracts raw JSON objects without fences and rejects unsafe traversal paths', () => {
    const output = `First {"action":"read_file","path":"README.md"} and bad {"action":"write_file","path":"../secret.txt","content":"nope"}`;
    const res = parseToolActions(output);
    expect(res.actions).toEqual([{ action: 'read_file', path: 'README.md' }]);
    expect(res.errors).toHaveLength(1);
  });

  it('handles unclosed trailing fence gracefully', () => {
    const output = `\`\`\`json\n{"action":"create_file","path":"note.md","content":"hello"}\n`;
    const res = parseToolActions(output);
    expect(res.actions).toHaveLength(1);
    expect(res.actions[0].path).toBe('note.md');
  });
});

describe('diffPreview', () => {
  it('computes accurate added, removed, and context lines', () => {
    const diff = buildUnifiedDiff('app.js', 'const a = 1;\nconst b = 2;', 'const a = 1;\nconst b = 3;\nconst c = 4;');
    expect(diff.added).toBe(2);
    expect(diff.removed).toBe(1);
    expect(diff.unifiedText).toContain('-const b = 2;');
    expect(diff.unifiedText).toContain('+const b = 3;');
    expect(diff.unifiedText).toContain('+const c = 4;');
  });
});

describe('WorkspaceAdapter fallback when showDirectoryPicker is missing', () => {
  it('falls back to OPFS virtual workspace and normalizes imported Windows paths', async () => {
    const fakeStore = new Map<string, string>();
    const makeDir = (prefix: string): FileSystemDirectoryHandle =>
      ({
        kind: 'directory',
        name: prefix || 'root',
        getDirectoryHandle: async (name: string) => makeDir(prefix ? `${prefix}/${name}` : name),
        getFileHandle: async (name: string) => {
          const key = prefix ? `${prefix}/${name}` : name;
          return {
            kind: 'file',
            name,
            getFile: async () => ({ text: async () => fakeStore.get(key) ?? '' }),
            createWritable: async () => {
              let buf = '';
              return {
                write: async (data: string) => {
                  buf += data;
                },
                close: async () => {
                  fakeStore.set(key, buf);
                },
              };
            },
          };
        },
        removeEntry: async (name: string) => {
          fakeStore.delete(prefix ? `${prefix}/${name}` : name);
        },
        entries: async function* () {
          const p = prefix ? `${prefix}/` : '';
          for (const key of fakeStore.keys()) {
            if (p && !key.startsWith(p)) continue;
            const rest = p ? key.slice(p.length) : key;
            if (!rest.includes('/')) {
              yield [rest, { kind: 'file', name: rest } as FileSystemHandle];
            }
          }
        },
      }) as unknown as FileSystemDirectoryHandle;

    const adapter = new WorkspaceAdapter({
      showDirectoryPicker: undefined,
      getOpfsRoot: async () => makeDir(''),
    });

    expect(adapter.canOpenLocalFolder()).toBe(false);
    const backend = await adapter.openLocalDirectory();
    expect(backend).toBe('opfs');

    await adapter.importFiles([
      {
        name: 'index.html',
        webkitRelativePath: 'demo\\index.html',
        text: async () => '<h1>Offline</h1>',
      },
    ]);
    await adapter.writeFile('demo\\index.html', '<h1>Updated</h1>');
    expect(await adapter.readFile('demo/index.html')).toBe('<h1>Updated</h1>');

    const zip = await adapter.buildZipBlob();
    expect(zip.size).toBeGreaterThan(0);
  });

  it('degrades to in-memory workspace if OPFS throws', async () => {
    const adapter = new WorkspaceAdapter({
      showDirectoryPicker: undefined,
      getOpfsRoot: async () => {
        throw new Error('OPFS disabled');
      },
    });
    const backend = await adapter.initVirtualWorkspace();
    expect(backend).toBe('memory');
    await adapter.createFile('notes\\todo.md', '- ship');
    expect(await adapter.listFiles()).toEqual(['notes/todo.md']);
    expect(await adapter.readFile('notes/todo.md')).toBe('- ship');
  });
});
