import type { HardwareProfile } from './types';

export interface CapabilityEnv {
  navigator?: {
    gpu?: {
      requestAdapter?: () => Promise<{
        features?: { has?: (name: string) => boolean };
      } | null>;
    };
    deviceMemory?: number;
    onLine?: boolean;
    storage?: {
      estimate?: () => Promise<{ quota?: number; usage?: number }>;
      persisted?: () => Promise<boolean>;
      persist?: () => Promise<boolean>;
    };
  };
  window?: {
    showDirectoryPicker?: unknown;
  };
  crossOriginIsolated?: boolean;
}

const BYTES_PER_GB = 1024 ** 3;

function defaultEnv(): CapabilityEnv {
  return {
    navigator: typeof navigator !== 'undefined' ? (navigator as CapabilityEnv['navigator']) : undefined,
    window: typeof window !== 'undefined' ? (window as CapabilityEnv['window']) : undefined,
    crossOriginIsolated:
      typeof globalThis !== 'undefined' && 'crossOriginIsolated' in globalThis
        ? Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated)
        : false,
  };
}

/**
 * Probe browser hardware & API capabilities using strict feature detection.
 * Never performs user-agent sniffing and never throws when APIs are missing.
 */
export async function probeCapabilities(env: CapabilityEnv = defaultEnv()): Promise<HardwareProfile> {
  const nav = env.navigator;
  const win = env.window;

  let hasWebGPU = false;
  let hasShaderF16 = false;
  if (nav && 'gpu' in nav && nav.gpu && typeof nav.gpu.requestAdapter === 'function') {
    try {
      const adapter = await nav.gpu.requestAdapter();
      if (adapter) {
        hasWebGPU = true;
        hasShaderF16 = Boolean(adapter.features?.has?.('shader-f16'));
      }
    } catch {
      hasWebGPU = false;
      hasShaderF16 = false;
    }
  }

  const deviceMemoryGB =
    typeof nav?.deviceMemory === 'number' && Number.isFinite(nav.deviceMemory) && nav.deviceMemory > 0
      ? nav.deviceMemory
      : null;

  let storageQuotaGB: number | null = null;
  let storageUsageGB: number | null = null;
  let storageAvailableGB: number | null = null;
  const storageEstimateSupported = typeof nav?.storage?.estimate === 'function';

  if (storageEstimateSupported) {
    try {
      const estimate = await nav!.storage!.estimate!();
      if (typeof estimate.quota === 'number' && Number.isFinite(estimate.quota)) {
        storageQuotaGB = Number((estimate.quota / BYTES_PER_GB).toFixed(2));
        const usage = typeof estimate.usage === 'number' && Number.isFinite(estimate.usage) ? estimate.usage : 0;
        storageUsageGB = Number((usage / BYTES_PER_GB).toFixed(2));
        storageAvailableGB = Number((Math.max(0, estimate.quota - usage) / BYTES_PER_GB).toFixed(2));
      }
    } catch {
      storageQuotaGB = null;
      storageUsageGB = null;
      storageAvailableGB = null;
    }
  }

  const storagePersistSupported = typeof nav?.storage?.persist === 'function';
  let storagePersisted = false;
  if (typeof nav?.storage?.persisted === 'function') {
    try {
      storagePersisted = Boolean(await nav.storage.persisted());
    } catch {
      storagePersisted = false;
    }
  }

  const hasDirectoryPicker = Boolean(win && typeof win.showDirectoryPicker === 'function');
  const online = typeof nav?.onLine === 'boolean' ? nav.onLine : true;
  const crossOriginIsolated = Boolean(env.crossOriginIsolated);

  return {
    hasWebGPU,
    hasShaderF16,
    deviceMemoryGB,
    storageQuotaGB,
    storageUsageGB,
    storageAvailableGB,
    storageEstimateSupported,
    storagePersistSupported,
    storagePersisted,
    hasDirectoryPicker,
    online,
    crossOriginIsolated,
  };
}

export async function requestPersistentStorage(env: CapabilityEnv = defaultEnv()): Promise<boolean> {
  if (typeof env.navigator?.storage?.persist !== 'function') {
    return false;
  }
  try {
    return Boolean(await env.navigator.storage.persist());
  } catch {
    return false;
  }
}
