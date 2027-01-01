import JSZip from 'jszip';
import { basenamePosix, normalizePath } from './paths';

export type WorkspaceBackend = 'fsa' | 'opfs' | 'memory';

export interface WorkspaceEnv {
  showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>;
  getOpfsRoot?: () => Promise<FileSystemDirectoryHandle>;
}

const OPFS_WORKSPACE_DIR = 'offline-ai-studio-workspace';

function defaultEnv(): WorkspaceEnv {
  const win = typeof window !== 'undefined' ? (window as unknown as { showDirectoryPicker?: WorkspaceEnv['showDirectoryPicker'] }) : undefined;
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  return {
    showDirectoryPicker: typeof win?.showDirectoryPicker === 'function' ? win.showDirectoryPicker.bind(window) : undefined,
    getOpfsRoot:
      typeof nav?.storage?.getDirectory === 'function'
        ? () => nav.storage.getDirectory()
        : undefined,
  };
}

async function ensureNestedDir(
  root: FileSystemDirectoryHandle,
  segments: string[],
  create: boolean,
): Promise<FileSystemDirectoryHandle> {
  let current = root;
  for (const seg of segments) {
    current = await current.getDirectoryHandle(seg, { create });
  }
  return current;
}

async function collectDirectoryFiles(
  dir: FileSystemDirectoryHandle,
  prefix = '',
  out: string[] = [],
): Promise<string[]> {
  // TypeScript's DOM lib omits async iterator on FileSystemDirectoryHandle in some targets.
  const entries = (dir as unknown as { entries: () => AsyncIterable<[string, FileSystemHandle]> }).entries();
  for await (const [name, handle] of entries) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === 'directory') {
      await collectDirectoryFiles(handle as FileSystemDirectoryHandle, rel, out);
    } else {
      out.push(normalizePath(rel));
    }
  }
  return out;
}

export class WorkspaceAdapter {
  private backend: WorkspaceBackend = 'memory';
  private dirHandle: FileSystemDirectoryHandle | null = null;
  private memoryFiles = new Map<string, string>();
  private workspaceName = 'Virtual Workspace';
  private readonly env: WorkspaceEnv;

  constructor(env: WorkspaceEnv = defaultEnv()) {
    this.env = env;
  }

  getBackend(): WorkspaceBackend {
    return this.backend;
  }

  getWorkspaceName(): string {
    return this.workspaceName;
  }

  canOpenLocalFolder(): boolean {
    return typeof this.env.showDirectoryPicker === 'function';
  }

  async initVirtualWorkspace(): Promise<WorkspaceBackend> {
    if (this.env.getOpfsRoot) {
      try {
        const opfsRoot = await this.env.getOpfsRoot();
        this.dirHandle = await opfsRoot.getDirectoryHandle(OPFS_WORKSPACE_DIR, { create: true });
        this.backend = 'opfs';
        this.workspaceName = 'OPFS Virtual Workspace';
        return this.backend;
      } catch {
        // Private browsing or quota-blocked OPFS: degrade gracefully to memory.
      }
    }
    this.dirHandle = null;
    this.backend = 'memory';
    this.workspaceName = 'In-Memory Workspace';
    return this.backend;
  }

  async openLocalDirectory(): Promise<WorkspaceBackend> {
    if (this.env.showDirectoryPicker) {
      const handle = await this.env.showDirectoryPicker();
      this.dirHandle = handle;
      this.backend = 'fsa';
      this.workspaceName = handle.name || 'Local Folder';
      return this.backend;
    }
    return this.initVirtualWorkspace();
  }

  async listFiles(): Promise<string[]> {
    if (this.dirHandle && (this.backend === 'fsa' || this.backend === 'opfs')) {
      const files = await collectDirectoryFiles(this.dirHandle);
      return files.sort((a, b) => a.localeCompare(b));
    }
    return [...this.memoryFiles.keys()].sort((a, b) => a.localeCompare(b));
  }

  async readFile(rawPath: string): Promise<string> {
    const path = normalizePath(rawPath);
    if (this.dirHandle && (this.backend === 'fsa' || this.backend === 'opfs')) {
      const parts = path.split('/');
      const fileName = parts.pop()!;
      const parent = await ensureNestedDir(this.dirHandle, parts, false);
      const handle = await parent.getFileHandle(fileName, { create: false });
      const file = await handle.getFile();
      return file.text();
    }
    if (!this.memoryFiles.has(path)) {
      throw new Error(`File not found: ${path}`);
    }
    return this.memoryFiles.get(path)!;
  }

  async exists(rawPath: string): Promise<boolean> {
    const path = normalizePath(rawPath);
    if (this.dirHandle && (this.backend === 'fsa' || this.backend === 'opfs')) {
      try {
        const parts = path.split('/');
        const fileName = parts.pop()!;
        const parent = await ensureNestedDir(this.dirHandle, parts, false);
        await parent.getFileHandle(fileName, { create: false });
        return true;
      } catch {
        return false;
      }
    }
    return this.memoryFiles.has(path);
  }

  async writeFile(rawPath: string, content: string): Promise<string> {
    const path = normalizePath(rawPath);
    if (this.dirHandle && (this.backend === 'fsa' || this.backend === 'opfs')) {
      const parts = path.split('/');
      const fileName = parts.pop()!;
      const parent = await ensureNestedDir(this.dirHandle, parts, true);
      const handle = await parent.getFileHandle(fileName, { create: true });
      const writable = await handle.createWritable();
      await writable.write(content);
      await writable.close();
      return path;
    }
    this.memoryFiles.set(path, content);
    return path;
  }

  async createFile(rawPath: string, content = ''): Promise<string> {
    return this.writeFile(rawPath, content);
  }

  async deleteFile(rawPath: string): Promise<void> {
    const path = normalizePath(rawPath);
    if (this.dirHandle && (this.backend === 'fsa' || this.backend === 'opfs')) {
      const parts = path.split('/');
      const fileName = parts.pop()!;
      const parent = await ensureNestedDir(this.dirHandle, parts, false);
      await parent.removeEntry(fileName);
      return;
    }
    this.memoryFiles.delete(path);
  }

  async importFiles(files: Array<{ name: string; webkitRelativePath?: string; text: () => Promise<string> }>): Promise<string[]> {
    if (this.backend === 'memory' && !this.dirHandle) {
      await this.initVirtualWorkspace();
    }
    const imported: string[] = [];
    for (const file of files) {
      const candidate = file.webkitRelativePath && file.webkitRelativePath.trim() ? file.webkitRelativePath : file.name;
      const safePath = normalizePath(candidate);
      const text = await file.text();
      await this.writeFile(safePath, text);
      imported.push(safePath);
    }
    return imported;
  }

  async buildZipBlob(): Promise<Blob> {
    const zip = new JSZip();
    const files = await this.listFiles();
    for (const path of files) {
      const content = await this.readFile(path);
      zip.file(path, content);
    }
    return zip.generateAsync({ type: 'blob' });
  }

  async exportZip(filename = 'offline-ai-project.zip'): Promise<void> {
    const blob = await this.buildZipBlob();
    triggerDownload(blob, filename);
  }

  async exportFile(rawPath: string): Promise<void> {
    const path = normalizePath(rawPath);
    const content = await this.readFile(path);
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    triggerDownload(blob, basenamePosix(path));
  }
}

export function triggerDownload(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
