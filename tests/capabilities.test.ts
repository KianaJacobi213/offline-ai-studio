import { describe, expect, it } from 'vitest';
import { probeCapabilities } from '../src/engine/capabilities';
import { selectTier } from '../src/engine/capabilityLadder';

describe('capabilities & 3-tier ladder', () => {
  it('(1) selects Tier 1 WebLLM q4f16_1 when WebGPU + shader-f16 + healthy storage', async () => {
    const profile = await probeCapabilities({
      navigator: {
        gpu: {
          requestAdapter: async () => ({
            features: { has: (f: string) => f === 'shader-f16' },
          }),
        },
        deviceMemory: 8,
        onLine: true,
        storage: {
          estimate: async () => ({ quota: 20 * 1024 ** 3, usage: 1 * 1024 ** 3 }),
          persisted: async () => true,
          persist: async () => true,
        },
      },
      window: { showDirectoryPicker: () => {} },
      crossOriginIsolated: false,
    });

    const selection = selectTier(profile);
    expect(profile.hasWebGPU).toBe(true);
    expect(profile.hasShaderF16).toBe(true);
    expect(profile.hasDirectoryPicker).toBe(true);
    expect(selection.tier).toBe(1);
    expect(selection.engine).toBe('webllm');
    expect(selection.modelId).toContain('q4f16_1');
    expect(selection.contextWindowSize).toBe(8192);
  });

  it('(2) selects Tier 1 WebLLM q4f32_1 fallback when WebGPU lacks shader-f16', async () => {
    const profile = await probeCapabilities({
      navigator: {
        gpu: {
          requestAdapter: async () => ({
            features: { has: () => false },
          }),
        },
        deviceMemory: 8,
        onLine: true,
        storage: {
          estimate: async () => ({ quota: 12 * 1024 ** 3, usage: 0 }),
        },
      },
      window: {},
    });

    const selection = selectTier(profile);
    expect(profile.hasWebGPU).toBe(true);
    expect(profile.hasShaderF16).toBe(false);
    expect(selection.tier).toBe(1);
    expect(selection.engine).toBe('webllm');
    expect(selection.modelId).toContain('q4f32_1');
    expect(selection.warnings.some((w) => w.includes('shader-f16'))).toBe(true);
  });

  it('(3) selects Tier 2 Transformers.js WASM when navigator.gpu is undefined', async () => {
    const profile = await probeCapabilities({
      navigator: {
        gpu: undefined,
        deviceMemory: 4,
        onLine: true,
        storage: {
          estimate: async () => ({ quota: 8 * 1024 ** 3, usage: 0 }),
        },
      },
      window: {},
    });

    const selection = selectTier(profile);
    expect(profile.hasWebGPU).toBe(false);
    expect(profile.hasDirectoryPicker).toBe(false);
    expect(selection.tier).toBe(2);
    expect(selection.engine).toBe('wasm');
    expect(selection.modelId).toContain('Qwen2.5-Coder-0.5B-Instruct');
  });

  it('(4) drops to Tier 3 Survival Mode when free storage is < 1.5 GB', async () => {
    const profile = await probeCapabilities({
      navigator: {
        gpu: {
          requestAdapter: async () => ({
            features: { has: () => true },
          }),
        },
        deviceMemory: 8,
        onLine: true,
        storage: {
          estimate: async () => ({ quota: 2 * 1024 ** 3, usage: 1 * 1024 ** 3 }),
        },
      },
      window: {},
    });

    const selection = selectTier(profile);
    expect(profile.storageAvailableGB).toBe(1);
    expect(selection.tier).toBe(3);
    expect(selection.engine).toBe('survival');
    expect(selection.modelId).toBeNull();
    expect(selection.warnings.some((w) => w.includes('Low browser storage'))).toBe(true);
  });

  it('(5) selects Tier 2 when free storage is 1.7 GB (< 2 GB Tier 1 threshold)', async () => {
    const profile = await probeCapabilities({
      navigator: {
        gpu: {
          requestAdapter: async () => ({
            features: { has: () => true },
          }),
        },
        deviceMemory: 8,
        onLine: true,
        storage: {
          estimate: async () => ({ quota: 1.7 * 1024 ** 3, usage: 0 }),
        },
      },
      window: {},
    });

    const selection = selectTier(profile);
    expect(selection.tier).toBe(2);
    expect(selection.engine).toBe('wasm');
    expect(selection.warnings.some((w) => w.includes('Low browser storage'))).toBe(true);
  });

  it('(6) never throws when storage APIs are unsupported and handles offline flag', async () => {
    const profile = await probeCapabilities({
      navigator: {
        onLine: false,
      },
      window: {},
    });

    const selection = selectTier(profile);
    expect(profile.storageEstimateSupported).toBe(false);
    expect(profile.storagePersistSupported).toBe(false);
    expect(profile.online).toBe(false);
    expect(selection.tier).toBe(2);
    expect(selection.warnings.some((w) => w.toLowerCase().includes('offline'))).toBe(true);
  });

  it('(7) selects Tier 3 Survival Mode on very low RAM (2 GB)', async () => {
    const profile = await probeCapabilities({
      navigator: {
        deviceMemory: 2,
        onLine: true,
      },
      window: {},
    });

    const selection = selectTier(profile);
    expect(selection.tier).toBe(3);
    expect(selection.engine).toBe('survival');
  });
});
