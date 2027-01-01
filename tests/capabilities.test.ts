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
    expect(selection.modelId).toBe('gemma-4-E2B-it-q4f16_1-MLC');
    expect(selection.contextWindowSize).toBe(4096);
    expect(selection.alternatives.some((m) => m.id === 'Qwen2.5-Coder-7B-Instruct-q4f16_1-MLC')).toBe(true);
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
    expect(selection.modelId).toBe('gemma-4-E2B-it-q4f32_1-MLC');
    expect(selection.warnings.some((w) => w.includes('shader-f16'))).toBe(true);
  });

  it('(2b) selects ultra-light Gemma 3 1B on 4 GB WebGPU laptops', async () => {
    const profile = await probeCapabilities({
      navigator: {
        gpu: {
          requestAdapter: async () => ({
            features: { has: (f: string) => f === 'shader-f16' },
          }),
        },
        deviceMemory: 4,
        onLine: true,
        storage: {
          estimate: async () => ({ quota: 6 * 1024 ** 3, usage: 0 }),
        },
      },
      window: {},
    });

    const selection = selectTier(profile);
    expect(selection.tier).toBe(1);
    expect(selection.modelId).toBe('gemma3-1b-it-q4f16_1-MLC');
    expect(selection.contextWindowSize).toBe(4096);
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

  it('(3b) selects Gemma 3 1B WASM on 8 GB no-WebGPU laptops', async () => {
    const profile = await probeCapabilities({
      navigator: {
        gpu: undefined,
        deviceMemory: 8,
        onLine: true,
        storage: {
          estimate: async () => ({ quota: 8 * 1024 ** 3, usage: 0 }),
        },
      },
      window: {},
    });

    const selection = selectTier(profile);
    expect(selection.tier).toBe(2);
    expect(selection.engine).toBe('wasm');
    expect(selection.modelId).toBe('onnx-community/gemma-3-1b-it-ONNX-GQA');
    expect(selection.alternatives.some((m) => m.id === 'onnx-community/Qwen2.5-Coder-1.5B-Instruct')).toBe(true);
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
