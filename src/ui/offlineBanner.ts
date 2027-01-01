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

const BRAND_ICON_SVG = `<svg width="20" height="20" viewBox="0 0 128 128" fill="none" aria-hidden="true">
  <rect width="128" height="128" rx="26" fill="#1B2336" stroke="#334155" stroke-width="6"/>
  <path d="M46 46L28 64L46 82" stroke="#22C55E" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M82 46L100 64L82 82" stroke="#22C55E" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M72 34L56 94" stroke="#94A3B8" stroke-width="8" stroke-linecap="round"/>
</svg>`;

export class OfflineBanner {
  readonly element: HTMLElement;
  private readonly leftSlot: HTMLElement;
  private readonly rightSlot: HTMLElement;
  private readonly readyPill: HTMLElement;
  private readonly warningBar: HTMLElement;
  private readonly progressWrap: HTMLElement;
  private readonly progressFill: HTMLElement;
  private readonly progressLabel: HTMLElement;

  constructor(_onRequestPersist: () => Promise<void>) {
    this.element = document.createElement('header');
    this.element.className = 'topbar';

    const topRow = document.createElement('div');
    topRow.className = 'topbar-row';

    this.leftSlot = document.createElement('div');
    this.leftSlot.className = 'topbar-left';
    const brand = document.createElement('div');
    brand.className = 'brand';
    brand.innerHTML = `${BRAND_ICON_SVG}<strong>Offline AI Studio</strong>`;
    this.leftSlot.appendChild(brand);

    this.rightSlot = document.createElement('div');
    this.rightSlot.className = 'topbar-right';

    this.readyPill = document.createElement('span');
    this.readyPill.className = 'pill pill-amber';
    this.readyPill.textContent = 'Caching…';
    this.readyPill.setAttribute('role', 'status');
    this.readyPill.setAttribute('aria-live', 'polite');

    this.rightSlot.appendChild(this.readyPill);
    topRow.append(this.leftSlot, this.rightSlot);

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

  mountLeftControl(el: HTMLElement): void {
    this.leftSlot.appendChild(el);
  }

  mountRightControl(el: HTMLElement): void {
    this.rightSlot.insertBefore(el, this.readyPill);
  }

  update(state: OfflineBannerState): void {
    const online = state.profile ? state.profile.online : navigator.onLine;
    const freeGB =
      state.profile?.storageAvailableGB !== null && state.profile?.storageAvailableGB !== undefined
        ? `${state.profile.storageAvailableGB.toFixed(1)} GB free`
        : 'Quota N/A';
    const persisted = state.profile?.storagePersisted ? ' • Persisted' : '';
    const appShellReady = state.swReady && state.knowledgeLoaded;

    if (appShellReady && (state.modelReady || state.modelCached)) {
      this.readyPill.textContent = online ? 'Ready Offline' : 'Offline';
      this.readyPill.className = 'pill pill-green';
    } else if (appShellReady) {
      this.readyPill.textContent = online ? 'Ready Offline' : 'Offline';
      this.readyPill.className = 'pill pill-green';
    } else {
      this.readyPill.textContent = state.swReady ? 'Loading…' : 'Caching…';
      this.readyPill.className = 'pill pill-amber';
    }
    this.readyPill.title = `${online ? 'Online' : 'Offline'} • ${freeGB}${persisted}${state.modelReady ? ' • AI loaded' : ' • Search & editor ready'}`;

    // Only surface high-value warnings (low storage / offline model warning / no shader-f16).
    const warnings = (state.selection?.warnings ?? []).filter(
      (w) => !w.includes('Storage quota API unavailable'),
    );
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
      this.progressLabel.textContent = state.statusText || 'Downloading AI model…';
      this.progressWrap.classList.remove('hidden');
    } else {
      this.progressWrap.classList.add('hidden');
    }
  }
}
