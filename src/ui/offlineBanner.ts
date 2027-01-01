import type { EngineProgress, HardwareProfile, TierSelection } from '../engine/types';

export interface OfflineBannerState {
  swReady: boolean;
  knowledgeLoaded: boolean;
  modelCached: boolean;
  modelReady: boolean;
  downloading: boolean;
  progress: EngineProgress | null;
  profile: HardwareProfile | null;
  selection: TierSelection | null;
  statusText: string;
}

export class OfflineBanner {
  readonly element: HTMLElement;
  private readonly readyPill: HTMLElement;
  private readonly storagePill: HTMLElement;
  private readonly networkPill: HTMLElement;
  private readonly warningBar: HTMLElement;
  private readonly progressWrap: HTMLElement;
  private readonly progressFill: HTMLElement;
  private readonly progressLabel: HTMLElement;
  private readonly persistBtn: HTMLButtonElement;

  constructor(onRequestPersist: () => Promise<void>) {
    this.element = document.createElement('header');
    this.element.className = 'topbar';

    const brand = document.createElement('div');
    brand.className = 'brand';
    const title = document.createElement('strong');
    title.textContent = 'Offline AI Studio';
    const subtitle = document.createElement('span');
    subtitle.className = 'muted';
    subtitle.textContent = 'Universal PWA';
    brand.append(title, subtitle);

    const pills = document.createElement('div');
    pills.className = 'topbar-pills';

    this.networkPill = document.createElement('span');
    this.networkPill.className = 'pill pill-muted';

    this.storagePill = document.createElement('span');
    this.storagePill.className = 'pill pill-muted';

    this.readyPill = document.createElement('span');
    this.readyPill.className = 'pill pill-amber';
    this.readyPill.textContent = 'Caching…';

    this.persistBtn = document.createElement('button');
    this.persistBtn.type = 'button';
    this.persistBtn.className = 'btn btn-xs';
    this.persistBtn.textContent = 'Keep Offline';
    this.persistBtn.title = 'Request persistent browser storage so cached AI weights are not evicted.';
    this.persistBtn.addEventListener('click', () => {
      void onRequestPersist();
    });

    pills.append(this.networkPill, this.storagePill, this.persistBtn, this.readyPill);

    const topRow = document.createElement('div');
    topRow.className = 'topbar-row';
    topRow.append(brand, pills);

    this.warningBar = document.createElement('div');
    this.warningBar.className = 'warning-bar hidden';

    this.progressWrap = document.createElement('div');
    this.progressWrap.className = 'progress-wrap hidden';
    const track = document.createElement('div');
    track.className = 'progress-track';
    this.progressFill = document.createElement('div');
    this.progressFill.className = 'progress-fill';
    track.appendChild(this.progressFill);
    this.progressLabel = document.createElement('span');
    this.progressLabel.className = 'progress-label';
    this.progressWrap.append(track, this.progressLabel);

    this.element.append(topRow, this.warningBar, this.progressWrap);
  }

  update(state: OfflineBannerState): void {
    const online = state.profile ? state.profile.online : navigator.onLine;
    this.networkPill.textContent = online ? 'Online' : 'Offline';
    this.networkPill.className = online ? 'pill pill-blue' : 'pill pill-amber';

    if (state.profile) {
      if (state.profile.storageAvailableGB !== null) {
        const persisted = state.profile.storagePersisted ? ' • Persisted' : '';
        this.storagePill.textContent = `${state.profile.storageAvailableGB.toFixed(1)} GB free${persisted}`;
      } else {
        this.storagePill.textContent = 'Quota N/A';
      }
      this.persistBtn.classList.toggle(
        'hidden',
        !state.profile.storagePersistSupported || state.profile.storagePersisted,
      );
    } else {
      this.storagePill.textContent = 'Storage…';
    }

    const appShellReady = state.swReady && state.knowledgeLoaded;
    if (appShellReady && (state.modelReady || state.modelCached)) {
      this.readyPill.textContent = 'Ready Offline';
      this.readyPill.className = 'pill pill-green';
    } else if (appShellReady) {
      this.readyPill.textContent = 'Ready Offline (Search + Editor)';
      this.readyPill.className = 'pill pill-green';
    } else {
      this.readyPill.textContent = state.swReady ? 'Indexing…' : 'Caching App…';
      this.readyPill.className = 'pill pill-amber';
    }

    const warnings = state.selection?.warnings ?? [];
    if (warnings.length > 0) {
      this.warningBar.textContent = warnings.join(' • ');
      this.warningBar.classList.remove('hidden');
    } else {
      this.warningBar.classList.add('hidden');
    }

    if (state.downloading && state.progress) {
      const pct = Math.round(state.progress.progress * 100);
      this.progressFill.style.width = `${pct}%`;
      this.progressLabel.textContent = `${pct}% — ${state.progress.text}`;
      this.progressWrap.classList.remove('hidden');
    } else if (state.downloading) {
      this.progressFill.style.width = '5%';
      this.progressLabel.textContent = state.statusText || 'Initializing model…';
      this.progressWrap.classList.remove('hidden');
    } else {
      this.progressWrap.classList.add('hidden');
    }
  }
}
