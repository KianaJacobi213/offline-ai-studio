import type {
  HardwareProfile,
  ModelCandidate,
  TierSelection,
  WebLLMModelRecordLike,
} from './types';

export const TIER1_MIN_STORAGE_GB = 2.0;
export const TIER2_MIN_STORAGE_GB = 1.5;
export const MIN_LLM_MEMORY_GB = 4;

export const DEFAULT_WEBLLM_F16_IDS = [
  'gemma-4-E2B-it-q4f16_1-MLC',
  'Qwen3.5-9B-q4f16_1-MLC',
  'Qwen2.5-Coder-7B-Instruct-q4f16_1-MLC',
  'Qwen3.5-4B-q4f16_1-MLC',
  'Qwen2.5-Coder-3B-Instruct-q4f16_1-MLC',
  'Qwen3.5-2B-q4f16_1-MLC',
  'gemma-2-2b-it-q4f16_1-MLC',
  'gemma3-1b-it-q4f16_1-MLC',
  'Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC',
];

export const DEFAULT_WEBLLM_F32_IDS = [
  'gemma-4-E2B-it-q4f32_1-MLC',
  'Qwen2.5-Coder-3B-Instruct-q4f32_1-MLC',
  'gemma-2-2b-it-q4f32_1-MLC',
  'Qwen2.5-Coder-1.5B-Instruct-q4f32_1-MLC',
  'Qwen2.5-Coder-0.5B-Instruct-q4f32_1-MLC',
];

export const WASM_MODELS: ModelCandidate[] = [
  {
    id: 'onnx-community/Qwen2.5-Coder-0.5B-Instruct',
    label: 'Qwen2.5-Coder 0.5B (CPU WASM q4, fastest)',
    engine: 'wasm',
    tier: 2,
    estimatedDownloadMB: 520,
    contextWindowSize: 2048,
  },
  {
    id: 'onnx-community/gemma-3-1b-it-ONNX-GQA',
    label: 'Gemma 3 1B (CPU WASM q4)',
    engine: 'wasm',
    tier: 2,
    estimatedDownloadMB: 880,
    contextWindowSize: 2048,
  },
  {
    id: 'onnx-community/Qwen2.5-Coder-1.5B-Instruct',
    label: 'Qwen2.5-Coder 1.5B (CPU WASM q4, code)',
    engine: 'wasm',
    tier: 2,
    estimatedDownloadMB: 1150,
    contextWindowSize: 2048,
  },
];

// Fallback catalog matching verified @mlc-ai/web-llm prebuiltAppConfig entries
// (used when callers don't pass prebuiltAppConfig directly, e.g., pure unit tests).
export const BUILTIN_WEBLLM_CATALOG: WebLLMModelRecordLike[] = [
  { model_id: 'gemma-4-E2B-it-q4f16_1-MLC', vram_required_MB: 3387, low_resource_required: false, overrides: { context_window_size: 4096 } },
  { model_id: 'gemma-4-E2B-it-q4f32_1-MLC', vram_required_MB: 3863, low_resource_required: false, overrides: { context_window_size: 4096 } },
  { model_id: 'gemma-2-2b-it-q4f16_1-MLC', vram_required_MB: 1895, low_resource_required: false, overrides: { context_window_size: 4096 } },
  { model_id: 'gemma-2-2b-it-q4f32_1-MLC', vram_required_MB: 2509, low_resource_required: false, overrides: { context_window_size: 4096 } },
  { model_id: 'gemma3-1b-it-q4f16_1-MLC', vram_required_MB: 711, low_resource_required: true, overrides: { context_window_size: 4096 } },
  { model_id: 'Qwen3.5-9B-q4f16_1-MLC', vram_required_MB: 6433, low_resource_required: false, overrides: { context_window_size: 4096 } },
  { model_id: 'Qwen2.5-Coder-7B-Instruct-q4f16_1-MLC', vram_required_MB: 5107, low_resource_required: false },
  { model_id: 'Qwen3.5-4B-q4f16_1-MLC', vram_required_MB: 3868, low_resource_required: false },
  { model_id: 'Qwen2.5-Coder-3B-Instruct-q4f16_1-MLC', vram_required_MB: 2505, low_resource_required: true },
  { model_id: 'Qwen3.5-2B-q4f16_1-MLC', vram_required_MB: 2245, low_resource_required: false },
  { model_id: 'Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC', vram_required_MB: 1630, low_resource_required: false },
  { model_id: 'Qwen2.5-Coder-3B-Instruct-q4f32_1-MLC', vram_required_MB: 2894, low_resource_required: true },
  { model_id: 'Qwen2.5-Coder-1.5B-Instruct-q4f32_1-MLC', vram_required_MB: 1889, low_resource_required: false },
  { model_id: 'Qwen2.5-Coder-0.5B-Instruct-q4f32_1-MLC', vram_required_MB: 1060, low_resource_required: true },
];

export interface LadderOptions {
  webllmModels?: WebLLMModelRecordLike[];
}

function estimateDownloadMBFromVram(vramMB?: number): number {
  if (!vramMB || vramMB <= 0) return 2200;
  // Compressed q4 weights on disk are typically ~65-75% of total runtime VRAM (which includes KV cache).
  return Math.round(vramMB * 0.72);
}

function fitsStorage(availableGB: number | null, neededMB: number): boolean {
  if (availableGB === null) return true;
  // Reserve 0.5 GB safety headroom beyond download size.
  return availableGB >= neededMB / 1024 + 0.5;
}

function chooseContextWindow(profile: HardwareProfile, modelId: string): number {
  // Keep Gemma MLC and 9B Qwen3.5 models at their tested 4096 KV-cache budget to avoid laptop GPU OOM.
  if (/^gemma/i.test(modelId) || modelId.includes('Qwen3.5-9B')) {
    return 4096;
  }
  if (profile.deviceMemoryGB !== null && profile.deviceMemoryGB < 8) {
    return 4096;
  }
  return 8192;
}

function formatWebLLMLabel(modelId: string, hasF16: boolean): string {
  const short = modelId.replace(/-Instruct/g, '').replace(/-MLC$/g, '');
  return `${short} (WebGPU ${hasF16 ? 'f16' : 'f32'})`;
}

/**
 * Pure capability ladder selecting Tier 1 (WebLLM WebGPU), Tier 2 (Transformers.js WASM CPU),
 * or Tier 3 (Instant Survival Mode — zero LLM downloaded, instant BM25 + editor + HTML sandbox).
 */
export function selectTier(profile: HardwareProfile, options: LadderOptions = {}): TierSelection {
  const warnings: string[] = [];
  const reasons: string[] = [];
  const catalog = options.webllmModels ?? BUILTIN_WEBLLM_CATALOG;
  const byId = new Map(catalog.map((m) => [m.model_id, m]));

  if (!profile.online) {
    warnings.push('You are offline: only already-cached models can be loaded right now.');
  }
  if (profile.storageAvailableGB !== null && profile.storageAvailableGB < TIER1_MIN_STORAGE_GB) {
    warnings.push(
      `Low browser storage (${profile.storageAvailableGB.toFixed(2)} GB free). Free up space before downloading large AI models.`,
    );
  }
  if (!profile.storageEstimateSupported) {
    warnings.push('Storage quota API unavailable; verify disk space before downloading a model.');
  }

  const survivalSelection = (extraReason: string): TierSelection => ({
    tier: 3,
    engine: 'survival',
    modelId: null,
    label: 'Instant Survival Mode (Search + Editor, No LLM)',
    contextWindowSize: 0,
    estimatedDownloadMB: 0,
    warnings,
    reasons: [...reasons, extraReason],
    alternatives: WASM_MODELS,
  });

  if (profile.deviceMemoryGB !== null && profile.deviceMemoryGB < MIN_LLM_MEMORY_GB) {
    return survivalSelection(
      `Device memory hint is ${profile.deviceMemoryGB} GB (< ${MIN_LLM_MEMORY_GB} GB), selecting Tier 3 Survival Mode.`,
    );
  }

  const highMemory = profile.deviceMemoryGB !== null && profile.deviceMemoryGB >= 8;

  // Tier 1: WebGPU via WebLLM
  if (profile.hasWebGPU) {
    if (profile.storageAvailableGB !== null && profile.storageAvailableGB < TIER1_MIN_STORAGE_GB) {
      reasons.push(
        `WebGPU available, but free storage (${profile.storageAvailableGB.toFixed(2)} GB) is below Tier 1 minimum (${TIER1_MIN_STORAGE_GB} GB).`,
      );
    } else {
      const preferredIds = profile.hasShaderF16
        ? highMemory
          ? DEFAULT_WEBLLM_F16_IDS
          : ['gemma3-1b-it-q4f16_1-MLC', 'gemma-2-2b-it-q4f16_1-MLC', 'Qwen2.5-Coder-3B-Instruct-q4f16_1-MLC', 'Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC']
        : highMemory
          ? DEFAULT_WEBLLM_F32_IDS
          : DEFAULT_WEBLLM_F32_IDS.filter((id) => !id.includes('gemma-4-E2B'));

      if (!profile.hasShaderF16) {
        warnings.push('WebGPU adapter lacks shader-f16; using q4f32_1 fallback model.');
      }

      const validCandidates: ModelCandidate[] = [];
      for (const id of preferredIds) {
        const record = byId.get(id);
        if (!record) continue;
        const estMB = estimateDownloadMBFromVram(record.vram_required_MB);
        if (!fitsStorage(profile.storageAvailableGB, estMB)) continue;
        validCandidates.push({
          id: record.model_id,
          label: formatWebLLMLabel(record.model_id, profile.hasShaderF16),
          engine: 'webllm',
          tier: 1,
          estimatedDownloadMB: estMB,
          contextWindowSize: chooseContextWindow(profile, record.model_id),
        });
      }

      if (validCandidates.length > 0) {
        const chosen = validCandidates[0];
        reasons.push(
          `WebGPU detected (${profile.hasShaderF16 ? 'shader-f16 enabled' : 'no shader-f16; using q4f32_1'}).`,
        );
        return {
          tier: 1,
          engine: 'webllm',
          modelId: chosen.id,
          label: chosen.label,
          contextWindowSize: chosen.contextWindowSize,
          estimatedDownloadMB: chosen.estimatedDownloadMB,
          warnings,
          reasons,
          alternatives: [...validCandidates.slice(1), ...WASM_MODELS],
        };
      }

      reasons.push('WebGPU detected, but no compatible WebLLM model fits available storage.');
    }
  } else {
    reasons.push('WebGPU not available in this browser/hardware; skipping Tier 1.');
  }

  // Tier 2: CPU WASM via Transformers.js v4
  if (profile.storageAvailableGB !== null && profile.storageAvailableGB < TIER2_MIN_STORAGE_GB) {
    return survivalSelection(
      `Free storage (${profile.storageAvailableGB.toFixed(2)} GB) is below Tier 2 minimum (${TIER2_MIN_STORAGE_GB} GB).`,
    );
  }

  const wasmChoice = highMemory && fitsStorage(profile.storageAvailableGB, WASM_MODELS[1].estimatedDownloadMB)
    ? WASM_MODELS[1]
    : WASM_MODELS[0];

  reasons.push('Selecting Tier 2 (Transformers.js v4 single-threaded WASM CPU fallback).');
  return {
    tier: 2,
    engine: 'wasm',
    modelId: wasmChoice.id,
    label: wasmChoice.label,
    contextWindowSize: wasmChoice.contextWindowSize,
    estimatedDownloadMB: wasmChoice.estimatedDownloadMB,
    warnings,
    reasons,
    alternatives: WASM_MODELS.filter((m) => m.id !== wasmChoice.id),
  };
}
