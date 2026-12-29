import { DroeEngineError } from '../core/ErrorHandler.ts';
import { assertLicenseAllowed, checkModelLicense } from './licensePolicy.ts';
import { VRAM_SAFETY_RATIO } from './resourceScheduler.ts';
import type {
  LicenseMetadata,
  ModelCatalogEntry,
  ModelModality,
  TrainingMethod,
} from './types.ts';

/**
 * Default curated open-weight candidates across all 4 modalities.
 * IMPORTANT: Because exact revisions and license files have NOT been fetched
 * online in this offline build, every seed entry starts honestly as
 * `licenseStatus: 'review_required'` with `revision: 'unpinned'`.
 * None of them will be returned as runnable until explicitly verified.
 */
export const DEFAULT_OPEN_WEIGHT_CANDIDATES: ReadonlyArray<ModelCatalogEntry> = [
  // TEXT
  {
    baseModelId: 'Qwen/Qwen2.5-1.5B-Instruct',
    revision: 'unpinned',
    displayName: 'Qwen2.5-1.5B-Instruct',
    modality: 'text',
    parameterCountB: 1.5,
    approxVramGb: 10,
    arabicSupport: 'strong',
    supportedMethods: ['qlora', 'lora', 'bundle_export'],
    sourceUrl: 'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct',
    license: {
      spdxId: 'Apache-2.0',
      sourceUrl: 'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct/blob/main/LICENSE',
      commercialUseAllowed: true,
      redistributionAllowed: true,
      attributionRequired: true,
      licenseStatus: 'review_required',
      notes: 'بانتظار تثبيت رقم المراجعة (commit hash) والتحقق الفعلي من الترخيص قبل التشغيل.',
    },
  },
  {
    baseModelId: 'HuggingFaceTB/SmolLM2-1.7B-Instruct',
    revision: 'unpinned',
    displayName: 'SmolLM2-1.7B-Instruct',
    modality: 'text',
    parameterCountB: 1.7,
    approxVramGb: 10,
    arabicSupport: 'limited',
    supportedMethods: ['qlora', 'lora', 'bundle_export'],
    sourceUrl: 'https://huggingface.co/HuggingFaceTB/SmolLM2-1.7B-Instruct',
    license: {
      spdxId: 'Apache-2.0',
      sourceUrl: 'https://huggingface.co/HuggingFaceTB/SmolLM2-1.7B-Instruct',
      commercialUseAllowed: true,
      redistributionAllowed: true,
      attributionRequired: true,
      licenseStatus: 'review_required',
      notes: 'بانتظار التحقق المباشر من المراجعة والترخيص.',
    },
  },
  {
    baseModelId: 'Qwen/Qwen2.5-3B-Instruct',
    revision: 'unpinned',
    displayName: 'Qwen2.5-3B-Instruct',
    modality: 'text',
    parameterCountB: 3.0,
    approxVramGb: 14,
    arabicSupport: 'strong',
    supportedMethods: ['qlora', 'lora', 'bundle_export'],
    sourceUrl: 'https://huggingface.co/Qwen/Qwen2.5-3B-Instruct',
    license: {
      spdxId: 'CUSTOM',
      sourceUrl: 'https://huggingface.co/Qwen/Qwen2.5-3B-Instruct/blob/main/LICENSE',
      commercialUseAllowed: false,
      redistributionAllowed: false,
      attributionRequired: true,
      trainingOutputRestrictions: 'يختلف ترخيص نسخة 3B عن 1.5B؛ يجب التحقق يدوياً من شروط الاستخدام قبل أي تدريب.',
      licenseStatus: 'review_required',
    },
  },

  // IMAGE
  {
    baseModelId: 'stabilityai/stable-diffusion-xl-base-1.0',
    revision: 'unpinned',
    displayName: 'SDXL Base 1.0',
    modality: 'image',
    parameterCountB: 3.5,
    approxVramGb: 16,
    arabicSupport: 'limited',
    supportedMethods: ['lora', 'bundle_export'],
    sourceUrl: 'https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0',
    license: {
      spdxId: 'CUSTOM',
      sourceUrl: 'https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/blob/main/LICENSE.md',
      commercialUseAllowed: false,
      redistributionAllowed: false,
      attributionRequired: true,
      trainingOutputRestrictions: 'OpenRAIL++ — يجب مراجعة القيود قبل الاستخدام التجاري.',
      licenseStatus: 'review_required',
    },
  },
  {
    baseModelId: 'black-forest-labs/FLUX.1-schnell',
    revision: 'unpinned',
    displayName: 'FLUX.1 Schnell',
    modality: 'image',
    parameterCountB: 12.0,
    approxVramGb: 24,
    arabicSupport: 'limited',
    supportedMethods: ['lora', 'bundle_export'],
    sourceUrl: 'https://huggingface.co/black-forest-labs/FLUX.1-schnell',
    license: {
      spdxId: 'Apache-2.0',
      sourceUrl: 'https://huggingface.co/black-forest-labs/FLUX.1-schnell/blob/main/LICENSE.md',
      commercialUseAllowed: true,
      redistributionAllowed: true,
      attributionRequired: true,
      licenseStatus: 'review_required',
    },
  },

  // AUDIO
  {
    baseModelId: 'openai/whisper-small',
    revision: 'unpinned',
    displayName: 'Whisper Small (STT)',
    modality: 'audio',
    parameterCountB: 0.24,
    approxVramGb: 8,
    arabicSupport: 'moderate',
    supportedMethods: ['whisper_lora', 'lora', 'bundle_export'],
    sourceUrl: 'https://huggingface.co/openai/whisper-small',
    license: {
      spdxId: 'MIT',
      sourceUrl: 'https://huggingface.co/openai/whisper-small',
      commercialUseAllowed: true,
      redistributionAllowed: true,
      attributionRequired: true,
      licenseStatus: 'review_required',
    },
  },
  {
    baseModelId: 'coqui/XTTS-v2',
    revision: 'unpinned',
    displayName: 'XTTS-v2 (TTS)',
    modality: 'audio',
    parameterCountB: 0.5,
    approxVramGb: 10,
    arabicSupport: 'moderate',
    supportedMethods: ['tts_adapt', 'bundle_export'],
    sourceUrl: 'https://huggingface.co/coqui/XTTS-v2',
    license: {
      spdxId: 'NON_COMMERCIAL',
      sourceUrl: 'https://coqui.ai/cpml',
      commercialUseAllowed: false,
      redistributionAllowed: false,
      attributionRequired: true,
      trainingOutputRestrictions: 'CPML غير تجاري — محظور دمجه في مسارات تجارية.',
      licenseStatus: 'review_required',
    },
  },

  // VIDEO
  {
    baseModelId: 'Lightricks/LTX-Video',
    revision: 'unpinned',
    displayName: 'LTX-Video',
    modality: 'video',
    parameterCountB: 2.0,
    approxVramGb: 24,
    arabicSupport: 'unknown',
    supportedMethods: ['lora', 'bundle_export'],
    sourceUrl: 'https://huggingface.co/Lightricks/LTX-Video',
    license: {
      spdxId: 'CUSTOM',
      sourceUrl: 'https://huggingface.co/Lightricks/LTX-Video',
      commercialUseAllowed: false,
      redistributionAllowed: false,
      attributionRequired: true,
      trainingOutputRestrictions: 'يتطلب مراجعة الترخيص الفعلي وGPU بذاكرة 24GB+.',
      licenseStatus: 'review_required',
    },
  },
  {
    baseModelId: 'THUDM/CogVideoX-2b',
    revision: 'unpinned',
    displayName: 'CogVideoX-2B',
    modality: 'video',
    parameterCountB: 2.0,
    approxVramGb: 24,
    arabicSupport: 'unknown',
    supportedMethods: ['lora', 'bundle_export'],
    sourceUrl: 'https://huggingface.co/THUDM/CogVideoX-2b',
    license: {
      spdxId: 'Apache-2.0',
      sourceUrl: 'https://huggingface.co/THUDM/CogVideoX-2b/blob/main/LICENSE',
      commercialUseAllowed: true,
      redistributionAllowed: true,
      attributionRequired: true,
      licenseStatus: 'review_required',
    },
  },
];

const ARABIC_RANK: Record<ModelCatalogEntry['arabicSupport'], number> = {
  strong: 3,
  moderate: 2,
  limited: 1,
  unknown: 0,
};

export interface CatalogQueryFilter {
  modality?: ModelModality;
  method?: TrainingMethod;
  maxVramGb?: number;
  requireCommercialUse?: boolean;
  requireRedistribution?: boolean;
}

export interface VerifyCatalogEntryInput {
  revision: string;
  license: LicenseMetadata;
  sourceUrl?: string;
  approxVramGb?: number;
}

function isPinnedRevision(revision: string): boolean {
  const clean = revision.trim();
  return clean.length >= 4 && clean.toLowerCase() !== 'unpinned' && clean.toLowerCase() !== 'latest';
}

/**
 * Curated, verification-gated open-weight model catalog.
 * Guarantees NO model is marked runnable until its exact revision and license
 * have been explicitly verified.
 */
export class ModelCatalog {
  private readonly entries = new Map<string, ModelCatalogEntry>();

  constructor(seedEntries: ReadonlyArray<ModelCatalogEntry> = DEFAULT_OPEN_WEIGHT_CANDIDATES) {
    for (const item of seedEntries) {
      this.entries.set(item.baseModelId, {
        ...item,
        supportedMethods: [...item.supportedMethods],
        license: { ...item.license },
      });
    }
  }

  public listAll(filter: { modality?: ModelModality; method?: TrainingMethod } = {}): ModelCatalogEntry[] {
    return Array.from(this.entries.values())
      .filter((entry) => {
        if (filter.modality && entry.modality !== filter.modality) return false;
        if (filter.method && !entry.supportedMethods.includes(filter.method)) return false;
        return true;
      })
      .map((e) => ({
        ...e,
        supportedMethods: [...e.supportedMethods],
        license: { ...e.license },
      }));
  }

  public getEntry(baseModelId: string): ModelCatalogEntry | null {
    const found = this.entries.get(baseModelId);
    if (!found) return null;
    return {
      ...found,
      supportedMethods: [...found.supportedMethods],
      license: { ...found.license },
    };
  }

  public registerCandidate(entry: ModelCatalogEntry): ModelCatalogEntry {
    if (!entry.baseModelId.trim()) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'معرف النموذج الأساسي مطلوب.',
        messageEn: 'baseModelId is required.',
        retryable: false,
      });
    }
    if (!Number.isFinite(entry.approxVramGb) || entry.approxVramGb <= 0) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'يجب تسجيل متطلب VRAM تقديري موجب للنموذج.',
        messageEn: 'approxVramGb must be a positive finite number.',
        retryable: false,
      });
    }
    const stored: ModelCatalogEntry = {
      ...entry,
      supportedMethods: [...entry.supportedMethods],
      license: { ...entry.license },
    };
    this.entries.set(stored.baseModelId, stored);
    return this.getEntry(stored.baseModelId)!;
  }

  /**
   * Explicitly marks a model entry verified for execution only when its revision
   * is pinned and its license passes `checkModelLicense()`.
   */
  public markEntryVerified(
    baseModelId: string,
    verification: VerifyCatalogEntryInput
  ): ModelCatalogEntry {
    const existing = this.entries.get(baseModelId);
    if (!existing) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `النموذج (${baseModelId}) غير موجود في الكتالوج.`,
        messageEn: `Model "${baseModelId}" not found in catalog.`,
        retryable: false,
      });
    }

    if (!isPinnedRevision(verification.revision)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'يجب تثبيت رقم مراجعة دقيق (commit/tag) بدلاً من unpinned أو latest.',
        messageEn: 'A pinned revision identifier is required.',
        retryable: false,
      });
    }

    assertLicenseAllowed(checkModelLicense(verification.license));

    const updated: ModelCatalogEntry = {
      ...existing,
      revision: verification.revision.trim(),
      sourceUrl: verification.sourceUrl?.trim() || existing.sourceUrl,
      approxVramGb:
        verification.approxVramGb !== undefined && verification.approxVramGb > 0
          ? verification.approxVramGb
          : existing.approxVramGb,
      license: {
        ...verification.license,
      },
    };
    this.entries.set(baseModelId, updated);
    return this.getEntry(baseModelId)!;
  }

  /**
   * Returns ONLY models that are genuinely verified (pinned revision + verified license)
   * and compatible with the requested modality, method, license policy, and VRAM budget.
   */
  public listRunnableModels(filter: CatalogQueryFilter = {}): ModelCatalogEntry[] {
    const safeVramCap =
      filter.maxVramGb !== undefined && Number.isFinite(filter.maxVramGb)
        ? filter.maxVramGb * VRAM_SAFETY_RATIO
        : null;

    return Array.from(this.entries.values())
      .filter((entry) => {
        if (!isPinnedRevision(entry.revision)) return false;
        if (filter.modality && entry.modality !== filter.modality) return false;
        if (filter.method && !entry.supportedMethods.includes(filter.method)) return false;
        if (safeVramCap !== null && entry.approxVramGb > safeVramCap) return false;

        const licenseCheck = checkModelLicense(entry.license, {
          requireCommercialUse: filter.requireCommercialUse,
          requireRedistribution: filter.requireRedistribution,
        });
        return licenseCheck.allowed;
      })
      .sort((a, b) => {
        const arDiff = ARABIC_RANK[b.arabicSupport] - ARABIC_RANK[a.arabicSupport];
        if (arDiff !== 0) return arDiff;
        return a.approxVramGb - b.approxVramGb;
      })
      .map((e) => ({
        ...e,
        supportedMethods: [...e.supportedMethods],
        license: { ...e.license },
      }));
  }

  public recommendModels(filter: CatalogQueryFilter = {}, limit = 5): ModelCatalogEntry[] {
    return this.listRunnableModels(filter).slice(0, Math.max(1, limit));
  }
}
