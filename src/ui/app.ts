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
      body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; padding: 2rem; margin: 0; }
      .card { border: 1px solid #334155; background: #1b2336; border-radius: 12px; padding: 1.5rem; max-width: 420px; }
      h2 { margin: 0 0 0.5rem; font-size: 1.25rem; }
      p { color: #94a3b8; line-height: 1.55; margin: 0 0 1rem; }
      button { background: #22c55e; color: #0f172a; border: 0; border-radius: 8px; padding: 0.55rem 1rem; cursor: pointer; font-weight: 700; }
      button:hover { background: #16a34a; }
      #out { margin-top: 0.85rem; margin-bottom: 0; color: #86efac; font-size: 0.9rem; }
    </style>
  </head>
  <body>
    <div class="card">
      <h2>Live Offline Preview</h2>
      <p>Ask the AI to build any HTML app or edit this code — it runs right here offline.</p>
      <button id="btn">Test Offline JS</button>
      <p id="out"></p>
    </div>
    <script>
      let n = 0;
      document.getElementById('btn').addEventListener('click', () => {
        n++;
        document.getElementById('out').textContent = 'Ran offline #' + n + ' at ' + new Date().toLocaleTimeString();
      });
    </script>
  </body>
</html>
`;

const BASE_SYSTEM_PROMPT = [
  'You are an expert offline coding assistant inside a clean browser studio (PDFs/Files | Chat | Code & Live Preview).',
  'When PDF or reference snippets are provided, follow their code instructions accurately and cite their filenames/pages. When asked to build something new, think carefully and generate complete, runnable, bug-free code on your own.',
  'Always emit complete fenced code blocks (e.g., ```html, ```python, ```js) so the user can apply or preview them in one click. Never use external CDNs, Google Fonts, or remote scripts.',
  'Always use POSIX forward slashes (/) in file paths. To edit a workspace file directly, you may also emit a fenced JSON block with {"action":"write_file"|"create_file"|"read_file","path":"...","content":"..."}.',
].join('\n');

const DEEP_THINK_ADDON =
  'Before writing code, reason step-by-step inside <think>...</think> tags (edge cases, data flow, syntax), then present the clean final explanation and complete code outside the tags.';

const MAX_ACTIVE_FILE_CHARS = 1600;

const ICON_PANEL = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/></svg>`;
const ICON_CODE = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`;
const ICON_UPLOAD = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`;
const ICON_SEND = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>`;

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
  private rightMode: 'split' | 'code' | 'preview' = 'preview';
  private sidebarOpen = false;
  private previewOpen = true;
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
  private gridEl!: HTMLElement;
  private sidebarEl!: HTMLElement;
  private rightPaneEl!: HTMLElement;
  private toggleSidebarBtn!: HTMLButtonElement;
  private togglePreviewBtn!: HTMLButtonElement;
  private tabPdfsBtn!: HTMLButtonElement;
  private tabFilesBtn!: HTMLButtonElement;
  private panelPdfsEl!: HTMLElement;
  private panelFilesEl!: HTMLElement;
  private fileListEl!: HTMLElement;
  private backendBadgeEl!: HTMLElement;
  private knowledgeCountEl!: HTMLElement;
  private privateDocsListEl!: HTMLElement;
  private searchInputEl!: HTMLInputElement;
  private searchResultsEl!: HTMLElement;
  private modelSelectEl!: HTMLSelectElement;
  private downloadBtnEl!: HTMLButtonElement;
  private abortBtnEl!: HTMLButtonElement;
  private deviceLostBarEl!: HTMLElement;
  private messagesEl!: HTMLElement;
  private emptyHeroEl!: HTMLElement;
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
        this.abortBtnEl.classList.toggle('hidden', status !== 'generating');
        this.abortBtnEl.disabled = status !== 'generating';
        this.sendBtnEl.disabled = status === 'generating' || status === 'downloading';
        this.downloadBtnEl.disabled = status === 'downloading' || status === 'generating';
        if (status === 'ready') {
          this.progress = null;
          this.downloadBtnEl.textContent = 'AI Ready';
          this.downloadBtnEl.classList.remove('btn-primary');
          this.downloadBtnEl.classList.add('btn-ready');
          this.deviceLostBarEl.classList.add('hidden');
        } else if (status === 'downloading') {
          this.downloadBtnEl.textContent = 'Downloading…';
        }
        this.syncBanner();
      },
      onProgress: (p) => {
        this.progress = p;
        this.syncBanner();
      },
      onDeviceLost: (reason) => {
        this.deviceLostBarEl.textContent = '';
        const span = document.createElement('span');
        span.textContent = `GPU reset (${reason}). `;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-xs btn-primary';
        btn.textContent = 'Switch to CPU Mode';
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
    // Start calm and focused on chat; the Code/Preview pane opens on demand or on "Run Preview".
    this.previewOpen = false;
    this.renderShell();
    this.bindEvents();
    this.applyLayoutState();
    this.syncBanner();

    await Promise.all([this.initWorkspace(), this.initKnowledge(), this.initCapabilities()]);
    window.addEventListener('online', () => void this.refreshNetworkState());
    window.addEventListener('offline', () => void this.refreshNetworkState());
  }

  private async refreshNetworkState(): Promise<void> {
    const { profile, selection } = await this.engine.detect();
    this.profile = profile;
    this.selection = selection;
    this.syncBanner();
  }

  private renderShell(): void {
    this.root.innerHTML = '';
    const shell = document.createElement('div');
    shell.className = 'app-shell';

    // Top bar controls (calm, single-row layout)
    this.toggleSidebarBtn = document.createElement('button');
    this.toggleSidebarBtn.type = 'button';
    this.toggleSidebarBtn.id = 'btn-toggle-sidebar';
    this.toggleSidebarBtn.className = 'btn btn-ghost';
    this.toggleSidebarBtn.innerHTML = `${ICON_PANEL}<span>PDFs &amp; Files</span>`;
    this.banner.mountLeftControl(this.toggleSidebarBtn);

    this.modelSelectEl = document.createElement('select');
    this.modelSelectEl.id = 'model-select';
    this.modelSelectEl.className = 'select topbar-select';
    this.modelSelectEl.setAttribute('aria-label', 'Select AI Model');
    this.banner.mountRightControl(this.modelSelectEl);

    this.downloadBtnEl = document.createElement('button');
    this.downloadBtnEl.type = 'button';
    this.downloadBtnEl.id = 'btn-download-model';
    this.downloadBtnEl.className = 'btn btn-primary';
    this.downloadBtnEl.textContent = 'Download AI';
    this.banner.mountRightControl(this.downloadBtnEl);

    this.togglePreviewBtn = document.createElement('button');
    this.togglePreviewBtn.type = 'button';
    this.togglePreviewBtn.id = 'btn-toggle-preview';
    this.togglePreviewBtn.className = 'btn btn-ghost';
    this.togglePreviewBtn.innerHTML = `${ICON_CODE}<span>Code</span>`;
    this.banner.mountRightControl(this.togglePreviewBtn);

    shell.appendChild(this.banner.element);

    const grid = document.createElement('main');
    grid.className = 'studio-grid';
    this.gridEl = grid;

    // LEFT DRAWER: Tabbed PDFs & Docs | Files (progressive disclosure)
    const leftPane = document.createElement('aside');
    leftPane.className = 'sidebar';
    leftPane.setAttribute('aria-label', 'PDFs and Workspace Files');
    leftPane.innerHTML = `
      <div class="sidebar-tabs" role="tablist">
        <button type="button" id="tab-pdfs" class="tab active" role="tab" aria-selected="true">PDFs &amp; Docs</button>
        <button type="button" id="tab-files" class="tab" role="tab" aria-selected="false">Files</button>
      </div>
      <div id="panel-pdfs" class="sidebar-panel" role="tabpanel">
        <div id="dropzone" class="dropzone" tabindex="0" role="button" aria-label="Upload private PDF or code files">
          <div class="dropzone-icon">${ICON_UPLOAD}</div>
          <div class="dropzone-title">Drop PDF or code files</div>
          <div class="muted small">Stays private on this device (IndexedDB)</div>
          <input id="input-private-files" type="file" multiple accept=".pdf,.py,.html,.css,.js,.ts,.md,.txt" class="hidden" />
        </div>
        <div id="drop-status" class="status-note"></div>
        <div class="section-meta">
          <span class="muted small">Search knowledge</span>
          <span id="knowledge-count" class="muted small">0 chunks</span>
        </div>
        <input id="search-input" type="search" class="input" placeholder="Search PDFs &amp; notes…" aria-label="Search knowledge" />
        <div id="search-results" class="search-results"></div>
        <ul id="private-docs-list" class="private-list"></ul>
      </div>
      <div id="panel-files" class="sidebar-panel hidden" role="tabpanel">
        <div class="btn-row">
          <button type="button" id="btn-open-folder" class="btn btn-sm">Open Folder</button>
          <button type="button" id="btn-import-folder" class="btn btn-sm">Import</button>
          <button type="button" id="btn-new-file" class="btn btn-sm">+ New</button>
          <button type="button" id="btn-export-zip" class="btn btn-sm">ZIP</button>
        </div>
        <input id="input-webkitdir" type="file" webkitdirectory multiple class="hidden" />
        <div class="section-meta">
          <span class="muted small">Workspace files</span>
          <span id="backend-badge" class="pill pill-muted">OPFS</span>
        </div>
        <ul id="file-list" class="file-list"></ul>
      </div>
    `;

    // CENTER: Clean, spacious chat stage
    const centerPane = document.createElement('section');
    centerPane.className = 'chat-stage';
    centerPane.innerHTML = `
      <div id="device-lost-bar" class="warning-bar stage-warning hidden"></div>
      <div id="chat-scroll" class="chat-scroll">
        <div id="empty-hero" class="empty-hero">
          <h1>What should we build today?</h1>
          <p class="muted">Upload a PDF with code instructions, or ask Gemma to think through and write runnable code offline.</p>
          <div class="starter-grid">
            <button type="button" class="starter-card" data-prompt="Build a complete single-file offline HTML/CSS/JS app for: ">
              <strong>Build an HTML app</strong>
              <span>Live preview in one click</span>
            </button>
            <button type="button" class="starter-card" data-prompt="Follow the uploaded PDF code instructions and generate the complete runnable code.">
              <strong>Follow my PDF</strong>
              <span>Uses your uploaded guides</span>
            </button>
            <button type="button" class="starter-card" data-prompt="Write a clean, well-structured Python script for: ">
              <strong>Write Python code</strong>
              <span>Step-by-step reasoning</span>
            </button>
          </div>
        </div>
        <div id="chat-messages" class="chat-messages"></div>
      </div>
      <div class="composer-wrap">
        <form id="chat-form" class="composer-box">
          <textarea id="prompt-input" rows="2" placeholder="Ask about your PDFs or describe the code you want…"></textarea>
          <div class="composer-footer">
            <div class="composer-toggles">
              <label class="toggle-label" title="Reason step-by-step inside a collapsible box before answering">
                <input type="checkbox" id="toggle-deep-think" checked />
                Deep Think
              </label>
              <label class="toggle-label" title="Include the open editor file in context">
                <input type="checkbox" id="toggle-active-file" checked />
                Active file
              </label>
              <button type="button" id="btn-clear-chat" class="link-btn" title="Start a fresh chat">New chat</button>
            </div>
            <div class="btn-row">
              <button type="button" id="btn-abort" class="btn btn-sm hidden" disabled>Stop</button>
              <button type="submit" id="btn-send" class="btn btn-primary btn-send" aria-label="Send message">
                ${ICON_SEND}
              </button>
            </div>
          </div>
        </form>
      </div>
    `;

    // RIGHT: Clean Code & Live Preview pane
    const rightPane = document.createElement('section');
    rightPane.className = 'preview-pane';
    rightPane.setAttribute('aria-label', 'Code editor and live preview');
    rightPane.innerHTML = `
      <div class="preview-toolbar">
        <span id="active-file-label" class="file-title">index.html</span>
        <div class="segmented" role="group" aria-label="View mode">
          <button type="button" id="btn-mode-preview" class="seg-btn active">Preview</button>
          <button type="button" id="btn-mode-split" class="seg-btn">Split</button>
          <button type="button" id="btn-mode-code" class="seg-btn">Code</button>
        </div>
        <div class="btn-row">
          <button type="button" id="btn-save-file" class="btn btn-sm btn-primary">Save</button>
          <button type="button" id="btn-dl-file" class="btn btn-sm" title="Download active file">Export</button>
        </div>
      </div>
      <div id="right-body" class="right-body mode-preview">
        <textarea id="code-editor" class="code-editor" spellcheck="false" aria-label="Code editor"></textarea>
        <iframe id="html-preview" class="html-preview" sandbox="allow-scripts" title="Offline Live HTML Preview"></iframe>
      </div>
    `;

    this.sidebarEl = leftPane;
    this.rightPaneEl = rightPane;
    grid.append(leftPane, centerPane, rightPane);
    shell.appendChild(grid);
    this.root.appendChild(shell);

    this.tabPdfsBtn = this.q<HTMLButtonElement>('#tab-pdfs');
    this.tabFilesBtn = this.q<HTMLButtonElement>('#tab-files');
    this.panelPdfsEl = this.q('#panel-pdfs');
    this.panelFilesEl = this.q('#panel-files');
    this.fileListEl = this.q('#file-list');
    this.backendBadgeEl = this.q('#backend-badge');
    this.knowledgeCountEl = this.q('#knowledge-count');
    this.privateDocsListEl = this.q('#private-docs-list');
    this.searchInputEl = this.q<HTMLInputElement>('#search-input');
    this.searchResultsEl = this.q('#search-results');
    this.abortBtnEl = this.q<HTMLButtonElement>('#btn-abort');
    this.deviceLostBarEl = this.q('#device-lost-bar');
    this.messagesEl = this.q('#chat-messages');
    this.emptyHeroEl = this.q('#empty-hero');
    this.promptInputEl = this.q<HTMLTextAreaElement>('#prompt-input');
    this.sendBtnEl = this.q<HTMLButtonElement>('#btn-send');
    this.deepThinkEl = this.q<HTMLInputElement>('#toggle-deep-think');
    this.includeActiveFileEl = this.q<HTMLInputElement>('#toggle-active-file');
    this.activeFileLabelEl = this.q('#active-file-label');
    this.editorEl = this.q<HTMLTextAreaElement>('#code-editor');
    this.previewEl = this.q<HTMLIFrameElement>('#html-preview');
    this.rightBodyEl = this.q('#right-body');
    this.dropStatusEl = this.q('#drop-status');
  }

  private q<T extends HTMLElement = HTMLElement>(selector: string): T {
    const el = this.root.querySelector(selector);
    if (!el) throw new Error(`Missing UI element: ${selector}`);
    return el as T;
  }

  private applyLayoutState(): void {
    this.sidebarEl.classList.toggle('hidden', !this.sidebarOpen);
    this.rightPaneEl.classList.toggle('hidden', !this.previewOpen);
    this.toggleSidebarBtn.classList.toggle('btn-active', this.sidebarOpen);
    this.togglePreviewBtn.classList.toggle('btn-active', this.previewOpen);
    this.gridEl.classList.toggle('with-sidebar', this.sidebarOpen);
    this.gridEl.classList.toggle('with-preview', this.previewOpen);
  }

  private setSidebarTab(tab: 'pdfs' | 'files'): void {
    const isPdfs = tab === 'pdfs';
    this.tabPdfsBtn.classList.toggle('active', isPdfs);
    this.tabPdfsBtn.setAttribute('aria-selected', String(isPdfs));
    this.tabFilesBtn.classList.toggle('active', !isPdfs);
    this.tabFilesBtn.setAttribute('aria-selected', String(!isPdfs));
    this.panelPdfsEl.classList.toggle('hidden', !isPdfs);
    this.panelFilesEl.classList.toggle('hidden', isPdfs);
  }

  private bindEvents(): void {
    this.toggleSidebarBtn.addEventListener('click', () => {
      this.sidebarOpen = !this.sidebarOpen;
      this.applyLayoutState();
    });
    this.togglePreviewBtn.addEventListener('click', () => {
      this.previewOpen = !this.previewOpen;
      this.applyLayoutState();
      if (this.previewOpen) this.updatePreviewIfHtml();
    });
    this.tabPdfsBtn.addEventListener('click', () => this.setSidebarTab('pdfs'));
    this.tabFilesBtn.addEventListener('click', () => this.setSidebarTab('files'));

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
      this.emptyHeroEl.classList.remove('hidden');
    });
    for (const card of this.root.querySelectorAll<HTMLButtonElement>('.starter-card[data-prompt]')) {
      card.addEventListener('click', () => {
        this.promptInputEl.value = card.dataset.prompt ?? '';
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
    this.q('#btn-mode-preview').addEventListener('click', () => this.setRightMode('preview'));
    this.q('#btn-mode-split').addEventListener('click', () => this.setRightMode('split'));
    this.q('#btn-mode-code').addEventListener('click', () => this.setRightMode('code'));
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
    this.q('#btn-mode-preview').classList.toggle('active', mode === 'preview');
    this.q('#btn-mode-split').classList.toggle('active', mode === 'split');
    this.q('#btn-mode-code').classList.toggle('active', mode === 'code');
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
    this.backendBadgeEl.textContent = backend === 'fsa' ? 'Local FS' : backend === 'opfs' ? 'OPFS' : 'RAM';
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
      this.appendSystemNote(`Folder open cancelled: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async handleImportFiles(files: File[]): Promise<void> {
    const imported = await this.workspace.importFiles(files);
    this.updateBackendBadge();
    await this.refreshFileList();
    if (imported.length > 0) {
      await this.openFileInEditor(imported[0]);
      this.appendSystemNote(`Imported ${imported.length} file(s).`);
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
      this.previewOpen = true;
      this.setRightMode('code');
      this.applyLayoutState();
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
        this.previewOpen = true;
        this.applyLayoutState();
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
      this.previewEl.srcdoc = `<!doctype html><html><body style="font-family:ui-monospace,monospace;background:#0f172a;color:#f8fafc;padding:1.25rem;white-space:pre-wrap;">${escaped}</body></html>`;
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
        del.textContent = 'Remove';
        del.setAttribute('aria-label', `Remove ${doc.name}`);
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
      this.pdfWorker.onmessage = (
        event: MessageEvent<{
          type: string;
          requestId: string;
          currentPage?: number;
          totalPages?: number;
          chunks?: KnowledgeChunk[];
          message?: string;
        }>,
      ) => {
        const msg = event.data;
        if (msg.type === 'progress') {
          this.dropStatusEl.textContent = `Reading page ${msg.currentPage} of ${msg.totalPages}…`;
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
        this.dropStatusEl.textContent = `Indexing ${file.name}…`;
        const isPdf = file.name.toLowerCase().endsWith('.pdf');
        const source = `private/${normalizePath(file.name)}`;
        const chunks = isPdf
          ? await this.extractPdfViaWorker(file)
          : chunkText(await file.text(), source, 'private');

        if (isPdf && chunks.length === 0) {
          this.dropStatusEl.textContent = `${file.name} has no selectable text (scanned image PDF).`;
          continue;
        }

        await this.localStore.saveDocument({
          source,
          name: file.name,
          size: file.size,
          addedAt: new Date().toISOString(),
          chunks,
        });
        this.dropStatusEl.textContent = `Added ${file.name} (${chunks.length} sections).`;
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
      empty.textContent = 'No matching sections.';
      this.searchResultsEl.appendChild(empty);
      return;
    }

    for (const hit of hits) {
      const item = document.createElement('div');
      item.className = 'search-hit';
      const cite = document.createElement('div');
      cite.className = 'search-cite';
      cite.textContent = formatCitation(hit.chunk);
      const snippet = document.createElement('div');
      snippet.className = 'search-snippet';
      snippet.textContent = hit.chunk.text.slice(0, 160) + (hit.chunk.text.length > 160 ? '…' : '');
      item.append(cite, snippet);
      this.searchResultsEl.appendChild(item);
    }
  }

  private async initCapabilities(): Promise<void> {
    const { profile, selection } = await this.engine.detect();
    this.profile = profile;
    this.selection = selection;
    this.populateModelSelect(selection);
    this.syncBanner();
  }

  private populateModelSelect(selection: TierSelection): void {
    this.modelSelectEl.innerHTML = '';
    const options: Array<{ value: string; label: string }> = [];

    if (selection.modelId && selection.engine !== 'survival') {
      options.push({
        value: `${selection.engine}::${selection.modelId}::${selection.contextWindowSize}`,
        label: selection.label,
      });
    }

    for (const alt of selection.alternatives) {
      options.push({
        value: `${alt.engine}::${alt.id}::${alt.contextWindowSize}`,
        label: alt.label,
      });
    }

    if (options.length === 0) {
      for (const m of WASM_MODELS) {
        options.push({
          value: `wasm::${m.id}::${m.contextWindowSize}`,
          label: m.label,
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
      this.appendSystemNote(`AI ready offline: ${modelId}`);
    } catch (err) {
      this.downloadBtnEl.textContent = 'Retry Download';
      this.appendSystemNote(`Model load failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.syncBanner();
    }
  }

  private async handleFallbackToWasm(): Promise<void> {
    this.deviceLostBarEl.classList.add('hidden');
    try {
      await this.engine.fallbackToWasm();
      this.appendSystemNote('Switched to CPU WASM mode.');
    } catch (err) {
      this.appendSystemNote(`CPU fallback failed: ${err instanceof Error ? err.message : String(err)}`);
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
    this.emptyHeroEl.classList.add('hidden');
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
          'No AI model is downloaded yet. Open **PDFs & Files** to upload notes for instant search, or click **Download AI** at the top right for full coding chat.',
        );
        return;
      }
      const reply = [
        'Instant offline search matches (click **Download AI** above for full AI code generation):',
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

    const bubble = this.appendAssistantMessage('Thinking…', rag.citations);
    const bodyEl = bubble.querySelector('.msg-body') as HTMLElement;
    let streamed = '';
    const isWasm = this.engine.getActiveEngine() === 'wasm';
    const maxTokens = isWasm ? (deepThink ? 768 : 512) : deepThink ? 2048 : 1024;
    const temperature = deepThink ? 0.3 : 0.15;

    const prevOnToken = (this.engine as unknown as { events: { onToken?: (t: string) => void } }).events.onToken;
    (this.engine as unknown as { events: { onToken?: (t: string) => void } }).events.onToken = (tok: string) => {
      streamed += tok;
      renderRichMessage(bodyEl, streamed, { isStreaming: true });
      this.scrollChatToBottom();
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

  private scrollChatToBottom(): void {
    const scroller = this.root.querySelector('#chat-scroll');
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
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
      header.textContent = `Open ${action.path}`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-xs';
      btn.textContent = 'Open';
      btn.addEventListener('click', () => {
        void this.openFileInEditor(action.path);
        this.previewOpen = true;
        this.setRightMode('code');
        this.applyLayoutState();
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
    title.textContent = `${action.path} (+${diff.added} / -${diff.removed})`;

    const btns = document.createElement('div');
    btns.className = 'btn-row';
    const approve = document.createElement('button');
    approve.type = 'button';
    approve.className = 'btn btn-xs btn-primary';
    approve.textContent = 'Apply';
    const reject = document.createElement('button');
    reject.type = 'button';
    reject.className = 'btn btn-xs';
    reject.textContent = 'Dismiss';

    approve.addEventListener('click', () => {
      void this.workspace.writeFile(action.path, after).then(async () => {
        approve.disabled = true;
        reject.disabled = true;
        title.textContent = `Applied → ${action.path}`;
        await this.refreshFileList();
        await this.openFileInEditor(action.path);
        this.previewOpen = true;
        this.applyLayoutState();
      });
    });

    reject.addEventListener('click', () => {
      approve.disabled = true;
      reject.disabled = true;
      title.textContent = `Dismissed → ${action.path}`;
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
    this.scrollChatToBottom();
  }

  private renderRichInto(target: HTMLElement, text: string): void {
    renderRichMessage(target, text, {
      onCopyCode: (code, btn) => {
        void copyText(code).then(() => {
          btn.textContent = 'Copied';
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
          this.previewOpen = true;
          this.setRightMode(language === 'html' || language === 'htm' ? 'split' : 'code');
          this.applyLayoutState();
        });
      },
      onRunPreview: (code) => {
        const targetPath = this.activeFile.endsWith('.html') ? this.activeFile : 'generated.html';
        void this.workspace.writeFile(targetPath, code).then(async (saved) => {
          await this.refreshFileList();
          await this.openFileInEditor(saved);
          this.previewOpen = true;
          this.setRightMode('preview');
          this.applyLayoutState();
          this.previewEl.srcdoc = code;
        });
      },
    });
  }

  private appendUserMessage(text: string): void {
    const el = document.createElement('div');
    el.className = 'msg msg-user';
    el.textContent = text;
    this.messagesEl.appendChild(el);
    this.scrollChatToBottom();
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
    this.scrollChatToBottom();
    return el;
  }

  private appendSystemNote(text: string): void {
    const el = document.createElement('div');
    el.className = 'msg msg-system';
    el.textContent = text;
    this.messagesEl.appendChild(el);
    this.scrollChatToBottom();
  }
}
