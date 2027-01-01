import { EngineManager } from '../engine/engineManager';
import { WASM_MODELS } from '../engine/capabilityLadder';
import type { ChatMessage, EngineKind, EngineProgress, HardwareProfile, TierSelection } from '../engine/types';
import {
  BM25Index,
  buildPromptContext,
  chunkText,
  formatCitation,
  loadBundledKnowledge,
  type KnowledgeChunk,
} from '../knowledge/bm25';
import { LocalKnowledgeStore } from '../knowledge/localStore';
import { buildUnifiedDiff } from '../workspace/diffPreview';
import { WorkspaceAdapter } from '../workspace/fsAdapter';
import { normalizePath } from '../workspace/paths';
import { parseToolActions, type ParsedToolAction } from '../workspace/toolParser';
import { copyText, extractCommandCards, renderCommandCard } from './commandCards';
import { renderRichMessage, suggestFilenameForLanguage } from './markdown';
import { OfflineBanner } from './offlineBanner';

const STARTER_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Offline Sandbox</title>
    <style>
      body { font-family: system-ui, sans-serif; background: #0d1117; color: #e6edf3; padding: 1.5rem; margin: 0; }
      .card { border: 1px solid #30363d; background: #161b22; border-radius: 10px; padding: 1rem 1.25rem; max-width: 460px; }
      button { background: #238636; color: #fff; border: 0; border-radius: 6px; padding: 0.45rem 0.9rem; cursor: pointer; font-weight: 600; }
      button:hover { background: #2ea043; }
      p { color: #8b949e; line-height: 1.5; }
    </style>
  </head>
  <body>
    <div class="card">
      <h2>Live Offline HTML Sandbox</h2>
      <p>Edit this file in the code pane — changes render immediately inside a sandboxed iframe with zero internet connection.</p>
      <button id="btn">Run Offline JS</button>
      <p id="out"></p>
    </div>
    <script>
      let n = 0;
      document.getElementById('btn').addEventListener('click', () => {
        n++;
        document.getElementById('out').textContent = 'Click #' + n + ' executed offline at ' + new Date().toLocaleTimeString();
      });
    </script>
  </body>
</html>
`;

const BASE_SYSTEM_PROMPT = [
  'You are an expert offline coding assistant inside a 3-pane browser IDE (Files | Chat | Editor & Live HTML Sandbox).',
  'When PDF or reference snippets are provided, follow their code instructions accurately and cite their filenames/pages. When asked to build something new, think carefully and generate complete, runnable, bug-free code on your own.',
  'Always emit complete fenced code blocks (e.g., ```html, ```python, ```js) so the user can apply or preview them in one click. Never use external CDNs, Google Fonts, or remote scripts.',
  'Always use POSIX forward slashes (/) in file paths. To edit a workspace file directly, you may also emit a fenced JSON block with {"action":"write_file"|"create_file"|"read_file","path":"...","content":"..."}.',
].join('\n');

const DEEP_THINK_ADDON =
  'Before writing code, reason step-by-step inside <think>...</think> tags (edge cases, data flow, syntax), then present the clean final explanation and complete code outside the tags.';

const MAX_ACTIVE_FILE_CHARS = 1600;

interface PendingPdfJob {
  resolve: (chunks: KnowledgeChunk[]) => void;
  reject: (err: Error) => void;
}

export class OfflineStudioApp {
  private readonly root: HTMLElement;
  private readonly banner: OfflineBanner;
  private readonly engine: EngineManager;
  private readonly workspace = new WorkspaceAdapter();
  private readonly bm25 = new BM25Index();
  private readonly localStore = new LocalKnowledgeStore();
  private bundledChunks: KnowledgeChunk[] = [];
  private privateChunks: KnowledgeChunk[] = [];
  private chatHistory: ChatMessage[] = [];
  private activeFile = 'index.html';
  private rightMode: 'split' | 'code' | 'preview' = 'split';
  private swReady = false;
  private knowledgeLoaded = false;
  private downloading = false;
  private progress: EngineProgress | null = null;
  private profile: HardwareProfile | null = null;
  private selection: TierSelection | null = null;
  private statusText = 'Initializing…';
  private pdfWorker: Worker | null = null;
  private pdfJobs = new Map<string, PendingPdfJob>();

  // DOM references
  private fileListEl!: HTMLElement;
  private backendBadgeEl!: HTMLElement;
  private knowledgeCountEl!: HTMLElement;
  private privateDocsListEl!: HTMLElement;
  private searchInputEl!: HTMLInputElement;
  private searchResultsEl!: HTMLElement;
  private tierBadgeEl!: HTMLElement;
  private modelSelectEl!: HTMLSelectElement;
  private downloadBtnEl!: HTMLButtonElement;
  private abortBtnEl!: HTMLButtonElement;
  private deviceLostBarEl!: HTMLElement;
  private messagesEl!: HTMLElement;
  private promptInputEl!: HTMLTextAreaElement;
  private sendBtnEl!: HTMLButtonElement;
  private deepThinkEl!: HTMLInputElement;
  private includeActiveFileEl!: HTMLInputElement;
  private activeFileLabelEl!: HTMLElement;
  private editorEl!: HTMLTextAreaElement;
  private previewEl!: HTMLIFrameElement;
  private rightBodyEl!: HTMLElement;
  private dropStatusEl!: HTMLElement;

  constructor(root: HTMLElement) {
    this.root = root;
    this.banner = new OfflineBanner(async () => {
      await this.engine.requestPersist();
      this.profile = this.engine.getProfile();
      this.syncBanner();
    });

    this.engine = new EngineManager({
      onStatus: (status, detail) => {
        this.downloading = status === 'downloading';
        this.statusText = detail ?? status;
        this.abortBtnEl.disabled = status !== 'generating';
        this.sendBtnEl.disabled = status === 'generating' || status === 'downloading';
        this.downloadBtnEl.disabled = status === 'downloading' || status === 'generating';
        if (status === 'ready') {
          this.progress = null;
          this.deviceLostBarEl.classList.add('hidden');
        }
        this.updateTierBadge();
        this.syncBanner();
      },
      onProgress: (p) => {
        this.progress = p;
        this.syncBanner();
      },
      onDeviceLost: (reason) => {
        this.deviceLostBarEl.textContent = '';
        const span = document.createElement('span');
        span.textContent = `WebGPU device lost (${reason}). Switch to Tier 2 WASM CPU fallback? `;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-xs';
        btn.textContent = 'Switch to WASM CPU';
        btn.addEventListener('click', () => {
          void this.handleFallbackToWasm();
        });
        this.deviceLostBarEl.append(span, btn);
        this.deviceLostBarEl.classList.remove('hidden');
        this.syncBanner();
      },
    });
  }

  setServiceWorkerReady(ready: boolean): void {
    this.swReady = ready;
    this.syncBanner();
  }

  async mount(): Promise<void> {
    this.renderShell();
    this.bindEvents();
    this.syncBanner();

    await Promise.all([this.initWorkspace(), this.initKnowledge(), this.initCapabilities()]);
    window.addEventListener('online', () => void this.refreshNetworkState());
    window.addEventListener('offline', () => void this.refreshNetworkState());
  }

  private async refreshNetworkState(): Promise<void> {
    const { profile, selection } = await this.engine.detect();
    this.profile = profile;
    this.selection = selection;
    this.updateTierBadge();
    this.syncBanner();
  }

  private renderShell(): void {
    this.root.innerHTML = '';
    const shell = document.createElement('div');
    shell.className = 'app-shell';
    shell.appendChild(this.banner.element);

    const grid = document.createElement('main');
    grid.className = 'ide-grid';

    // LEFT PANE: Files & Knowledge
    const leftPane = document.createElement('aside');
    leftPane.className = 'pane pane-left';
    leftPane.innerHTML = `
      <section class="panel-section">
        <div class="section-header">
          <h3>Workspace</h3>
          <span id="backend-badge" class="pill pill-muted">…</span>
        </div>
        <div class="btn-row">
          <button type="button" id="btn-open-folder" class="btn btn-xs">Open Folder</button>
          <button type="button" id="btn-import-folder" class="btn btn-xs">Import</button>
          <button type="button" id="btn-new-file" class="btn btn-xs">+ File</button>
          <button type="button" id="btn-export-zip" class="btn btn-xs">ZIP</button>
        </div>
        <input id="input-webkitdir" type="file" webkitdirectory multiple class="hidden" />
        <ul id="file-list" class="file-list"></ul>
      </section>
      <section class="panel-section">
        <div class="section-header">
          <h3>Knowledge</h3>
          <span id="knowledge-count" class="muted small">0 chunks</span>
        </div>
        <div id="dropzone" class="dropzone" tabindex="0">
          Drop private <strong>.pdf, .py, .html, .md, .txt</strong><br/>
          <span class="muted small">Stays locally in IndexedDB — never uploaded.</span>
          <input id="input-private-files" type="file" multiple accept=".pdf,.py,.html,.css,.js,.ts,.md,.txt" class="hidden" />
        </div>
        <div id="drop-status" class="muted small"></div>
        <ul id="private-docs-list" class="private-list"></ul>
        <input id="search-input" type="search" class="input" placeholder="Instant offline BM25 search…" />
        <div id="search-results" class="search-results"></div>
      </section>
    `;

    // CENTER PANE: Chat
    const centerPane = document.createElement('section');
    centerPane.className = 'pane pane-center';
    centerPane.innerHTML = `
      <div class="chat-toolbar">
        <div class="chat-toolbar-left">
          <span id="tier-badge" class="pill pill-muted">Probing…</span>
          <select id="model-select" class="select" aria-label="Select AI Model"></select>
        </div>
        <div class="btn-row">
          <button type="button" id="btn-download-model" class="btn btn-primary btn-xs">Download for Offline Use</button>
          <button type="button" id="btn-abort" class="btn btn-xs" disabled>Stop</button>
          <button type="button" id="btn-clear-chat" class="btn btn-xs" title="Reset conversation context">Clear</button>
        </div>
      </div>
      <div id="device-lost-bar" class="warning-bar hidden"></div>
      <div id="chat-messages" class="chat-messages"></div>
      <div class="composer-extras">
        <div class="prompt-chips">
          <button type="button" class="chip" data-prompt="Build a complete single-file offline HTML/CSS/JS app for: ">Build HTML App</button>
          <button type="button" class="chip" data-prompt="Follow the uploaded PDF code instructions and generate the complete runnable code.">Follow PDF</button>
          <button type="button" class="chip" data-prompt="Review and improve the active file in my editor. Explain any bugs and output the fixed code.">Debug Active File</button>
          <button type="button" class="chip" data-prompt="Write a clean, well-structured Python script for: ">Python Script</button>
        </div>
        <div class="composer-toggles">
          <label class="toggle-label" title="Ask the model to reason step-by-step inside a collapsible Thinking box before answering">
            <input type="checkbox" id="toggle-deep-think" checked />
            Deep Think
          </label>
          <label class="toggle-label" title="Include a snippet of the currently open editor file in your prompt context">
            <input type="checkbox" id="toggle-active-file" checked />
            Active file
          </label>
        </div>
      </div>
      <form id="chat-form" class="chat-composer">
        <textarea id="prompt-input" rows="2" placeholder="Ask about your PDFs/code or request an HTML/JS/Python edit…"></textarea>
        <button type="submit" id="btn-send" class="btn btn-primary">Send</button>
      </form>
    `;

    // RIGHT PANE: Editor & Live HTML Sandbox
    const rightPane = document.createElement('section');
    rightPane.className = 'pane pane-right';
    rightPane.innerHTML = `
      <div class="editor-toolbar">
        <span id="active-file-label" class="file-title">index.html</span>
        <div class="btn-row">
          <button type="button" id="btn-mode-code" class="btn btn-xs">Code</button>
          <button type="button" id="btn-mode-split" class="btn btn-xs btn-active">Split</button>
          <button type="button" id="btn-mode-preview" class="btn btn-xs">Preview</button>
          <button type="button" id="btn-save-file" class="btn btn-xs btn-primary">Save</button>
          <button type="button" id="btn-dl-file" class="btn btn-xs">DL</button>
        </div>
      </div>
      <div id="right-body" class="right-body mode-split">
        <textarea id="code-editor" class="code-editor" spellcheck="false" aria-label="Code editor"></textarea>
        <iframe id="html-preview" class="html-preview" sandbox="allow-scripts" title="Offline Live HTML Preview"></iframe>
      </div>
    `;

    grid.append(leftPane, centerPane, rightPane);
    shell.appendChild(grid);
    this.root.appendChild(shell);

    this.fileListEl = this.q('#file-list');
    this.backendBadgeEl = this.q('#backend-badge');
    this.knowledgeCountEl = this.q('#knowledge-count');
    this.privateDocsListEl = this.q('#private-docs-list');
    this.searchInputEl = this.q<HTMLInputElement>('#search-input');
    this.searchResultsEl = this.q('#search-results');
    this.tierBadgeEl = this.q('#tier-badge');
    this.modelSelectEl = this.q<HTMLSelectElement>('#model-select');
    this.downloadBtnEl = this.q<HTMLButtonElement>('#btn-download-model');
    this.abortBtnEl = this.q<HTMLButtonElement>('#btn-abort');
    this.deviceLostBarEl = this.q('#device-lost-bar');
    this.messagesEl = this.q('#chat-messages');
    this.promptInputEl = this.q<HTMLTextAreaElement>('#prompt-input');
    this.sendBtnEl = this.q<HTMLButtonElement>('#btn-send');
    this.deepThinkEl = this.q<HTMLInputElement>('#toggle-deep-think');
    this.includeActiveFileEl = this.q<HTMLInputElement>('#toggle-active-file');
    this.activeFileLabelEl = this.q('#active-file-label');
    this.editorEl = this.q<HTMLTextAreaElement>('#code-editor');
    this.previewEl = this.q<HTMLIFrameElement>('#html-preview');
    this.rightBodyEl = this.q('#right-body');
    this.dropStatusEl = this.q('#drop-status');

    this.appendAssistantMessage(
      'Welcome to Offline AI Coding Studio. Instant Survival Mode (offline BM25 search, code editor, and live HTML sandbox) is active immediately with zero model download. Click "Download for Offline Use" above to load the recommended local AI model for your hardware.',
    );
  }

  private q<T extends HTMLElement = HTMLElement>(selector: string): T {
    const el = this.root.querySelector(selector);
    if (!el) throw new Error(`Missing UI element: ${selector}`);
    return el as T;
  }

  private bindEvents(): void {
    this.q('#btn-open-folder').addEventListener('click', () => {
      void this.handleOpenFolder();
    });
    const webkitInput = this.q<HTMLInputElement>('#input-webkitdir');
    this.q('#btn-import-folder').addEventListener('click', () => webkitInput.click());
    webkitInput.addEventListener('change', () => {
      if (webkitInput.files && webkitInput.files.length > 0) {
        void this.handleImportFiles(Array.from(webkitInput.files));
        webkitInput.value = '';
      }
    });
    this.q('#btn-new-file').addEventListener('click', () => {
      void this.handleNewFile();
    });
    this.q('#btn-export-zip').addEventListener('click', () => {
      void this.workspace.exportZip();
    });

    // Knowledge private dropzone
    const dropzone = this.q('#dropzone');
    const privateInput = this.q<HTMLInputElement>('#input-private-files');
    dropzone.addEventListener('click', () => privateInput.click());
    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        privateInput.click();
      }
    });
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      if (e.dataTransfer?.files?.length) {
        void this.handlePrivateKnowledgeFiles(Array.from(e.dataTransfer.files));
      }
    });
    privateInput.addEventListener('change', () => {
      if (privateInput.files?.length) {
        void this.handlePrivateKnowledgeFiles(Array.from(privateInput.files));
        privateInput.value = '';
      }
    });

    this.searchInputEl.addEventListener('input', () => this.renderSearchResults());

    // Engine controls
    this.downloadBtnEl.addEventListener('click', () => {
      void this.handleDownloadSelectedModel();
    });
    this.abortBtnEl.addEventListener('click', () => this.engine.abort());
    this.q('#btn-clear-chat').addEventListener('click', () => {
      this.chatHistory = [];
      this.messagesEl.innerHTML = '';
      this.appendSystemNote('Chat context cleared.');
    });
    for (const chip of this.root.querySelectorAll<HTMLButtonElement>('.chip[data-prompt]')) {
      chip.addEventListener('click', () => {
        this.promptInputEl.value = chip.dataset.prompt ?? '';
        this.promptInputEl.focus();
      });
    }

    // Chat form
    this.q('#chat-form').addEventListener('submit', (e) => {
      e.preventDefault();
      void this.handleSendPrompt();
    });
    this.promptInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void this.handleSendPrompt();
      }
    });

    // Right pane controls
    this.q('#btn-mode-code').addEventListener('click', () => this.setRightMode('code'));
    this.q('#btn-mode-split').addEventListener('click', () => this.setRightMode('split'));
    this.q('#btn-mode-preview').addEventListener('click', () => this.setRightMode('preview'));
    this.q('#btn-save-file').addEventListener('click', () => {
      void this.saveCurrentFile();
    });
    this.q('#btn-dl-file').addEventListener('click', () => {
      void this.workspace.exportFile(this.activeFile);
    });
    this.editorEl.addEventListener('input', () => this.updatePreviewIfHtml());
    this.editorEl.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = this.editorEl.selectionStart;
        const end = this.editorEl.selectionEnd;
        this.editorEl.value =
          this.editorEl.value.slice(0, start) + '  ' + this.editorEl.value.slice(end);
        this.editorEl.selectionStart = this.editorEl.selectionEnd = start + 2;
      }
    });
  }

  private setRightMode(mode: 'code' | 'split' | 'preview'): void {
    this.rightMode = mode;
    this.rightBodyEl.className = `right-body mode-${mode}`;
    this.q('#btn-mode-code').classList.toggle('btn-active', mode === 'code');
    this.q('#btn-mode-split').classList.toggle('btn-active', mode === 'split');
    this.q('#btn-mode-preview').classList.toggle('btn-active', mode === 'preview');
    this.updatePreviewIfHtml();
  }

  private async initWorkspace(): Promise<void> {
    await this.workspace.initVirtualWorkspace();
    const files = await this.workspace.listFiles();
    if (files.length === 0) {
      await this.workspace.createFile('index.html', STARTER_HTML);
    }
    this.updateBackendBadge();
    await this.refreshFileList();
    await this.openFileInEditor(files[0] ?? 'index.html');
  }

  private updateBackendBadge(): void {
    const backend = this.workspace.getBackend();
    this.backendBadgeEl.textContent = backend === 'fsa' ? 'Direct FS' : backend === 'opfs' ? 'OPFS' : 'RAM';
    const openBtn = this.q<HTMLButtonElement>('#btn-open-folder');
    openBtn.textContent = this.workspace.canOpenLocalFolder() ? 'Open Folder' : 'Virtual WS';
  }

  private async handleOpenFolder(): Promise<void> {
    try {
      await this.workspace.openLocalDirectory();
      this.updateBackendBadge();
      const files = await this.refreshFileList();
      if (files.length > 0) {
        await this.openFileInEditor(files[0]);
      }
    } catch (err) {
      this.appendSystemNote(`Folder open cancelled or unavailable: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async handleImportFiles(files: File[]): Promise<void> {
    const imported = await this.workspace.importFiles(files);
    this.updateBackendBadge();
    await this.refreshFileList();
    if (imported.length > 0) {
      await this.openFileInEditor(imported[0]);
      this.appendSystemNote(`Imported ${imported.length} file(s) into ${this.workspace.getWorkspaceName()}.`);
    }
  }

  private async handleNewFile(): Promise<void> {
    const raw = window.prompt('New file path (e.g., src/app.js or demo.html):');
    if (!raw) return;
    try {
      const safe = normalizePath(raw);
      await this.workspace.createFile(safe, '');
      await this.refreshFileList();
      await this.openFileInEditor(safe);
    } catch (err) {
      this.appendSystemNote(err instanceof Error ? err.message : String(err));
    }
  }

  private async refreshFileList(): Promise<string[]> {
    const files = await this.workspace.listFiles();
    this.fileListEl.innerHTML = '';
    for (const path of files) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = path === this.activeFile ? 'file-item active' : 'file-item';
      btn.textContent = path;
      btn.addEventListener('click', () => {
        void this.openFileInEditor(path);
      });
      li.appendChild(btn);
      this.fileListEl.appendChild(li);
    }
    return files;
  }

  private async openFileInEditor(path: string): Promise<void> {
    try {
      const content = await this.workspace.readFile(path);
      this.activeFile = path;
      this.activeFileLabelEl.textContent = path;
      this.editorEl.value = content;
      await this.refreshFileList();
      this.updatePreviewIfHtml();
    } catch (err) {
      this.appendSystemNote(`Failed to open ${path}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async saveCurrentFile(): Promise<void> {
    await this.workspace.writeFile(this.activeFile, this.editorEl.value);
    this.updatePreviewIfHtml();
    this.appendSystemNote(`Saved ${this.activeFile}.`);
  }

  private updatePreviewIfHtml(): void {
    const lower = this.activeFile.toLowerCase();
    const content = this.editorEl.value;
    if (lower.endsWith('.html') || lower.endsWith('.htm') || /^\s*<!doctype html|^\s*<html/i.test(content)) {
      this.previewEl.srcdoc = content;
    } else if (this.rightMode !== 'code') {
      const escaped = content.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      this.previewEl.srcdoc = `<!doctype html><html><body style="font-family:ui-monospace,monospace;background:#0d1117;color:#c9d1d9;padding:1rem;white-space:pre-wrap;">${escaped}</body></html>`;
    }
  }

  private async initKnowledge(): Promise<void> {
    try {
      this.bundledChunks = await loadBundledKnowledge('./knowledge.json');
      this.knowledgeLoaded = true;
    } catch (err) {
      this.appendSystemNote(`Could not load ./knowledge.json: ${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      if (this.localStore.isSupported()) {
        this.privateChunks = await this.localStore.getAllChunks();
      }
    } catch {
      this.privateChunks = [];
    }
    this.rebuildBm25();
    await this.renderPrivateDocs();
    this.syncBanner();
  }

  private rebuildBm25(): void {
    this.bm25.replaceAll([...this.bundledChunks, ...this.privateChunks]);
    this.knowledgeCountEl.textContent = `${this.bm25.size()} chunks`;
    this.renderSearchResults();
  }

  private async renderPrivateDocs(): Promise<void> {
    this.privateDocsListEl.innerHTML = '';
    if (!this.localStore.isSupported()) return;
    try {
      const docs = await this.localStore.listDocuments();
      for (const doc of docs) {
        const li = document.createElement('li');
        li.className = 'private-doc-item';
        const label = document.createElement('span');
        label.textContent = `${doc.name} (${doc.chunks.length})`;
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'btn btn-xs';
        del.textContent = '×';
        del.title = `Remove ${doc.name}`;
        del.addEventListener('click', () => {
          void this.localStore.deleteDocument(doc.source).then(async () => {
            this.privateChunks = await this.localStore.getAllChunks();
            this.rebuildBm25();
            await this.renderPrivateDocs();
          });
        });
        li.append(label, del);
        this.privateDocsListEl.appendChild(li);
      }
    } catch {
      // Ignore read errors in restricted contexts.
    }
  }

  private extractPdfViaWorker(file: File): Promise<KnowledgeChunk[]> {
    if (!this.pdfWorker) {
      this.pdfWorker = new Worker(new URL('../knowledge/pdf.worker.ts', import.meta.url), { type: 'module' });
      this.pdfWorker.onmessage = (event: MessageEvent<{ type: string; requestId: string; currentPage?: number; totalPages?: number; chunks?: KnowledgeChunk[]; message?: string }>) => {
        const msg = event.data;
        if (msg.type === 'progress') {
          this.dropStatusEl.textContent = `Parsing PDF page ${msg.currentPage}/${msg.totalPages}…`;
          return;
        }
        const job = this.pdfJobs.get(msg.requestId);
        if (!job) return;
        this.pdfJobs.delete(msg.requestId);
        if (msg.type === 'done') {
          job.resolve(msg.chunks ?? []);
        } else {
          job.reject(new Error(msg.message ?? 'PDF parsing failed.'));
        }
      };
    }

    const requestId = `pdf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    return file.arrayBuffer().then(
      (buffer) =>
        new Promise<KnowledgeChunk[]>((resolve, reject) => {
          this.pdfJobs.set(requestId, { resolve, reject });
          this.pdfWorker!.postMessage({ requestId, fileName: file.name, buffer }, [buffer]);
        }),
    );
  }

  private async handlePrivateKnowledgeFiles(files: File[]): Promise<void> {
    for (const file of files) {
      try {
        this.dropStatusEl.textContent = `Indexing ${file.name} locally…`;
        const isPdf = file.name.toLowerCase().endsWith('.pdf');
        const source = `private/${normalizePath(file.name)}`;
        const chunks = isPdf
          ? await this.extractPdfViaWorker(file)
          : chunkText(await file.text(), source, 'private');

        if (isPdf && chunks.length === 0) {
          this.dropStatusEl.textContent = `${file.name} appears to be scanned/image-only (no selectable text found).`;
          continue;
        }

        await this.localStore.saveDocument({
          source,
          name: file.name,
          size: file.size,
          addedAt: new Date().toISOString(),
          chunks,
        });
        this.dropStatusEl.textContent = `Saved ${file.name} (${chunks.length} chunks) to IndexedDB.`;
      } catch (err) {
        this.dropStatusEl.textContent = `Failed on ${file.name}: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
    this.privateChunks = await this.localStore.getAllChunks();
    this.rebuildBm25();
    await this.renderPrivateDocs();
  }

  private renderSearchResults(): void {
    const query = this.searchInputEl.value.trim();
    this.searchResultsEl.innerHTML = '';
    if (!query) return;

    const hits = this.bm25.search(query, 5);
    if (hits.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'muted small';
      empty.textContent = 'No matching chunks.';
      this.searchResultsEl.appendChild(empty);
      return;
    }

    for (const hit of hits) {
      const item = document.createElement('div');
      item.className = 'search-hit';
      const cite = document.createElement('div');
      cite.className = 'search-cite';
      cite.textContent = `${formatCitation(hit.chunk)} · ${hit.score.toFixed(2)}`;
      const snippet = document.createElement('div');
      snippet.className = 'search-snippet';
      snippet.textContent = hit.chunk.text.slice(0, 180) + (hit.chunk.text.length > 180 ? '…' : '');
      item.append(cite, snippet);
      this.searchResultsEl.appendChild(item);
    }
  }

  private async initCapabilities(): Promise<void> {
    const { profile, selection } = await this.engine.detect();
    this.profile = profile;
    this.selection = selection;
    this.populateModelSelect(selection);
    this.updateTierBadge();
    this.syncBanner();
  }

  private populateModelSelect(selection: TierSelection): void {
    this.modelSelectEl.innerHTML = '';
    const options: Array<{ value: string; label: string }> = [];

    if (selection.modelId && selection.engine !== 'survival') {
      options.push({
        value: `${selection.engine}::${selection.modelId}::${selection.contextWindowSize}`,
        label: `Tier ${selection.tier}: ${selection.label} (~${selection.estimatedDownloadMB} MB)`,
      });
    }

    for (const alt of selection.alternatives) {
      options.push({
        value: `${alt.engine}::${alt.id}::${alt.contextWindowSize}`,
        label: `Tier ${alt.tier}: ${alt.label} (~${alt.estimatedDownloadMB} MB)`,
      });
    }

    if (options.length === 0) {
      for (const m of WASM_MODELS) {
        options.push({
          value: `wasm::${m.id}::${m.contextWindowSize}`,
          label: `Tier 2: ${m.label} (~${m.estimatedDownloadMB} MB)`,
        });
      }
    }

    for (const opt of options) {
      const el = document.createElement('option');
      el.value = opt.value;
      el.textContent = opt.label;
      this.modelSelectEl.appendChild(el);
    }
  }

  private updateTierBadge(): void {
    const activeEngine = this.engine.getActiveEngine();
    if (activeEngine === 'webllm') {
      this.tierBadgeEl.textContent = 'Tier 1 • WebGPU';
      this.tierBadgeEl.className = 'pill pill-green';
    } else if (activeEngine === 'wasm') {
      this.tierBadgeEl.textContent = 'Tier 2 • WASM CPU';
      this.tierBadgeEl.className = 'pill pill-blue';
    } else if (this.selection) {
      this.tierBadgeEl.textContent = `Tier ${this.selection.tier} Ready`;
      this.tierBadgeEl.className = 'pill pill-amber';
    }
  }

  private async handleDownloadSelectedModel(): Promise<void> {
    const raw = this.modelSelectEl.value;
    if (!raw) return;
    const [engineKind, modelId, ctxRaw] = raw.split('::');
    const contextWindowSize = Number(ctxRaw) || 4096;

    try {
      await this.engine.loadModel({
        engine: engineKind as Exclude<EngineKind, 'survival'>,
        modelId,
        contextWindowSize,
      });
      this.appendSystemNote(`Model ready offline: ${modelId} (context ${contextWindowSize}).`);
    } catch (err) {
      this.appendSystemNote(`Model load failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.syncBanner();
    }
  }

  private async handleFallbackToWasm(): Promise<void> {
    this.deviceLostBarEl.classList.add('hidden');
    try {
      await this.engine.fallbackToWasm();
      this.appendSystemNote('Switched to Tier 2 WASM CPU fallback.');
    } catch (err) {
      this.appendSystemNote(`WASM fallback failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private syncBanner(): void {
    this.banner.update({
      swReady: this.swReady,
      knowledgeLoaded: this.knowledgeLoaded,
      modelCached: Boolean(this.engine.getCachedModelId()),
      modelReady: this.engine.getActiveEngine() !== 'survival',
      downloading: this.downloading,
      progress: this.progress,
      profile: this.profile,
      selection: this.selection,
      statusText: this.statusText,
    });
  }

  private async handleSendPrompt(): Promise<void> {
    const prompt = this.promptInputEl.value.trim();
    if (!prompt) return;
    this.promptInputEl.value = '';
    this.appendUserMessage(prompt);

    const hits = this.bm25.search(prompt, 5);
    const ctxWindow = this.engine.getContextWindowSize() || 4096;
    const deepThink = this.deepThinkEl.checked;
    const budgetTokens = Math.max(400, Math.floor(ctxWindow * 0.35));
    const rag = buildPromptContext(this.bm25.getAlwaysChunks(), hits, { maxTokens: budgetTokens });

    // Tier 3 Survival Mode: instant cited offline BM25 answer without waiting on LLM weights.
    if (this.engine.getActiveEngine() === 'survival') {
      if (hits.length === 0) {
        this.appendAssistantMessage(
          'No model is loaded yet (Tier 3 Survival Mode) and no knowledge chunks matched your query. Drop PDFs/docs into the Private Dropzone or click "Download for Offline Use" for AI chat.',
        );
        return;
      }
      const reply = [
        'Instant Survival Mode — top offline knowledge matches:',
        ...hits.map((h) => `\n[${formatCitation(h.chunk)}]\n${h.chunk.text}`),
      ].join('\n');
      this.appendAssistantMessage(reply, rag.citations);
      return;
    }

    const activeFileSnippet =
      this.includeActiveFileEl.checked && this.editorEl.value.trim()
        ? `\nActive editor file (${this.activeFile}):\n\`\`\`\n${this.editorEl.value.slice(0, MAX_ACTIVE_FILE_CHARS)}${this.editorEl.value.length > MAX_ACTIVE_FILE_CHARS ? '\n... (truncated)' : ''}\n\`\`\``
        : '';

    const systemContent = [
      BASE_SYSTEM_PROMPT,
      deepThink ? DEEP_THINK_ADDON : '',
      rag.alwaysText ? `\nWorkspace rules:\n${rag.alwaysText}` : '',
      rag.retrievedText ? `\nRelevant offline PDF/code references:\n${rag.retrievedText}` : '',
      activeFileSnippet,
    ]
      .filter(Boolean)
      .join('\n');

    this.chatHistory.push({ role: 'user', content: prompt });
    const recentHistory = this.chatHistory.slice(-6);
    const messages: ChatMessage[] = [{ role: 'system', content: systemContent }, ...recentHistory];

    const bubble = this.appendAssistantMessage('…', rag.citations);
    const bodyEl = bubble.querySelector('.msg-body') as HTMLElement;
    let streamed = '';
    const isWasm = this.engine.getActiveEngine() === 'wasm';
    const maxTokens = isWasm ? (deepThink ? 768 : 512) : deepThink ? 2048 : 1024;
    const temperature = deepThink ? 0.3 : 0.15;

    // Temporarily stream tokens directly into the active assistant bubble.
    const prevOnToken = (this.engine as unknown as { events: { onToken?: (t: string) => void } }).events.onToken;
    (this.engine as unknown as { events: { onToken?: (t: string) => void } }).events.onToken = (tok: string) => {
      streamed += tok;
      renderRichMessage(bodyEl, streamed, { isStreaming: true });
      this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
    };

    try {
      const fullText = await this.engine.generate(messages, { maxTokens, temperature });
      const finalText = fullText || streamed;
      this.chatHistory.push({ role: 'assistant', content: finalText });
      this.renderRichInto(bodyEl, finalText);
      this.attachRichWidgets(bubble, finalText);
    } catch (err) {
      bodyEl.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      (this.engine as unknown as { events: { onToken?: (t: string) => void } }).events.onToken = prevOnToken;
    }
  }

  private attachRichWidgets(container: HTMLElement, text: string): void {
    const cards = extractCommandCards(text);
    for (const card of cards) {
      container.appendChild(renderCommandCard(card));
    }

    const { actions, errors } = parseToolActions(text);
    for (const err of errors) {
      const errEl = document.createElement('div');
      errEl.className = 'diff-error';
      errEl.textContent = err;
      container.appendChild(errEl);
    }

    for (const action of actions) {
      void this.renderToolActionCard(container, action);
    }
  }

  private async renderToolActionCard(container: HTMLElement, action: ParsedToolAction): Promise<void> {
    const card = document.createElement('div');
    card.className = 'diff-card';

    if (action.action === 'read_file') {
      const header = document.createElement('div');
      header.className = 'diff-header';
      header.textContent = `read_file → ${action.path}`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-xs';
      btn.textContent = 'Open in Editor';
      btn.addEventListener('click', () => {
        void this.openFileInEditor(action.path);
      });
      header.appendChild(btn);
      card.appendChild(header);
      container.appendChild(card);
      return;
    }

    const exists = await this.workspace.exists(action.path);
    const before = exists ? await this.workspace.readFile(action.path) : '';
    const after = action.content ?? '';
    const diff = buildUnifiedDiff(action.path, before, after, !exists);

    const header = document.createElement('div');
    header.className = 'diff-header';
    const title = document.createElement('span');
    title.textContent = `${action.action} → ${action.path} (+${diff.added} / -${diff.removed})`;

    const btns = document.createElement('div');
    btns.className = 'btn-row';
    const approve = document.createElement('button');
    approve.type = 'button';
    approve.className = 'btn btn-xs btn-primary';
    approve.textContent = 'Approve';
    const reject = document.createElement('button');
    reject.type = 'button';
    reject.className = 'btn btn-xs';
    reject.textContent = 'Reject';

    approve.addEventListener('click', () => {
      void this.workspace.writeFile(action.path, after).then(async () => {
        approve.disabled = true;
        reject.disabled = true;
        title.textContent = `Applied → ${action.path}`;
        await this.refreshFileList();
        await this.openFileInEditor(action.path);
      });
    });

    reject.addEventListener('click', () => {
      approve.disabled = true;
      reject.disabled = true;
      title.textContent = `Rejected → ${action.path}`;
    });

    btns.append(approve, reject);
    header.append(title, btns);

    const pre = document.createElement('pre');
    pre.className = 'diff-body';
    for (const line of diff.lines) {
      const span = document.createElement('div');
      span.className = `diff-line diff-${line.type}`;
      span.textContent = `${line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '} ${line.text}`;
      pre.appendChild(span);
    }

    card.append(header, pre);
    container.appendChild(card);
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  private appendUserMessage(text: string): void {
    const el = document.createElement('div');
    el.className = 'msg msg-user';
    el.textContent = text;
    this.messagesEl.appendChild(el);
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  private renderRichInto(target: HTMLElement, text: string): void {
    renderRichMessage(target, text, {
      onCopyCode: (code, btn) => {
        void copyText(code).then(() => {
          btn.textContent = 'Copied!';
          setTimeout(() => (btn.textContent = 'Copy'), 1200);
        });
      },
      onApplyToEditor: (language, code) => {
        const targetPath =
          (language === 'html' || language === 'htm') && this.activeFile.endsWith('.html')
            ? this.activeFile
            : suggestFilenameForLanguage(language);
        void this.workspace.writeFile(targetPath, code).then(async () => {
          await this.refreshFileList();
          await this.openFileInEditor(targetPath);
          this.appendSystemNote(`Loaded generated code into ${targetPath}.`);
        });
      },
      onRunPreview: (code) => {
        void this.workspace.writeFile(this.activeFile.endsWith('.html') ? this.activeFile : 'generated.html', code).then(async (saved) => {
          await this.refreshFileList();
          await this.openFileInEditor(saved);
          if (this.rightMode === 'code') {
            this.setRightMode('split');
          }
          this.previewEl.srcdoc = code;
        });
      },
    });
  }

  private appendAssistantMessage(text: string, citations: string[] = []): HTMLElement {
    const el = document.createElement('div');
    el.className = 'msg msg-assistant';
    const body = document.createElement('div');
    body.className = 'msg-body';
    this.renderRichInto(body, text);
    el.appendChild(body);

    if (citations.length > 0) {
      const cites = document.createElement('div');
      cites.className = 'cite-row';
      for (const cite of citations) {
        const chip = document.createElement('span');
        chip.className = 'pill pill-muted';
        chip.textContent = cite;
        cites.appendChild(chip);
      }
      el.appendChild(cites);
    }

    this.attachRichWidgets(el, text);
    this.messagesEl.appendChild(el);
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
    return el;
  }

  private appendSystemNote(text: string): void {
    const el = document.createElement('div');
    el.className = 'msg msg-system';
    el.textContent = text;
    this.messagesEl.appendChild(el);
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }
}
