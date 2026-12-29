import type {
  ModelModality,
  ResourcePlan,
  TrainingHyperparams,
  TrainingJobSpec,
  WorkerCapabilities,
  WorkerCostProfile,
} from './types.ts';

/**
 * Reserve 10% headroom on reported VRAM to reduce OOM crashes and driver spikes.
 */
export const VRAM_SAFETY_RATIO = 0.9;

const COST_PRIORITY_RANK: Record<WorkerCostProfile, number> = {
  free: 0,
  self_hosted: 1,
  metered: 2,
};

const MIN_SEQ_LEN_FLOOR: Record<ModelModality, number> = {
  text: 512,
  image: 256,
  audio: 256,
  video: 128,
};

/**
 * Conservative engineering estimate of peak VRAM (GB) for planning & pre-flight checks.
 * Never claims real hardware discovery or guaranteed training success.
 */
export function estimateTrainingVramGb(
  spec: Pick<TrainingJobSpec, 'modality' | 'method' | 'hyperparams'>,
  baseModelParamsB: number
): number {
  const safeParams = Number.isFinite(baseModelParamsB) && baseModelParamsB > 0
    ? baseModelParamsB
    : 1.5;
  const hp = spec.hyperparams;

  let bytesPerParam = 2; // fp16/bf16 default
  if (hp.precision === 'nf4') {
    bytesPerParam = 0.65;
  }

  let baseWeightsGb = safeParams * bytesPerParam;
  let optimizerFactor = 1.0;

  switch (spec.method) {
    case 'full_finetune':
      baseWeightsGb = safeParams * 2;
      optimizerFactor = 4.0;
      break;
    case 'qlora':
      baseWeightsGb = safeParams * 0.65;
      optimizerFactor = 0.5;
      break;
    case 'lora':
    case 'whisper_lora':
    case 'tts_adapt':
      optimizerFactor = 0.65;
      break;
    case 'bundle_export':
      return 0;
  }

  let modalityOverheadGb = 2.0;
  if (spec.modality === 'image') modalityOverheadGb = 6.0;
  if (spec.modality === 'audio') modalityOverheadGb = 3.0;
  if (spec.modality === 'video') modalityOverheadGb = 16.0;

  const seqScale = Math.max(0.5, (hp.maxSeqLen ?? 1024) / 1024);
  const activationScale = hp.gradientCheckpointing ? 0.45 : 1.0;
  const activationGb =
    Math.max(0.8, safeParams * 0.55) * hp.batchSize * seqScale * activationScale;

  const total = baseWeightsGb + safeParams * optimizerFactor + modalityOverheadGb + activationGb;
  return Number(total.toFixed(2));
}

function buildOomRecoveryPlanAr(spec: TrainingJobSpec): string[] {
  if (spec.method === 'bundle_export') {
    return ['لا يتطلب وضع التصدير (bundle_export) ذاكرة GPU محلية.'];
  }
  return [
    '1. حفظ آخر نقطة استئناف (checkpoint + optimizer_state) تلقائياً قبل إنهاء المهمة.',
    '2. خفض batchSize للنصف ومضاعفة gradientAccumulationSteps للحفاظ على حجم الدفعة الفعال.',
    '3. تفعيل gradientCheckpointing والتحول إلى nf4 عند استخدام QLoRA.',
    '4. خفض maxSeqLen تدريجياً حتى الحد الأدنى الآمن للنمط.',
    '5. إذا استمر OOM بعد إعادة المحاولة، إيقاف المهمة بحالة failed دون التأثير على محرك DROE الأساسي.',
  ];
}

/**
 * Computes the next degraded hyperparameter set after an OOM event.
 * Returns null when the minimum safe configuration floor has been reached.
 */
export function nextOomRetryHyperparams(
  modality: ModelModality,
  current: TrainingHyperparams
): TrainingHyperparams | null {
  if (!current.gradientCheckpointing) {
    return {
      ...current,
      gradientCheckpointing: true,
    };
  }

  if (current.batchSize > 1) {
    const nextBatch = Math.max(1, Math.floor(current.batchSize / 2));
    return {
      ...current,
      batchSize: nextBatch,
      gradientAccumulationSteps: Math.max(1, current.gradientAccumulationSteps * 2),
    };
  }

  const floor = MIN_SEQ_LEN_FLOOR[modality];
  const currentSeq = current.maxSeqLen ?? 1024;
  if (currentSeq > floor) {
    return {
      ...current,
      maxSeqLen: Math.max(floor, Math.floor(currentSeq / 2)),
    };
  }

  return null;
}

function autoTuneForVram(params: {
  spec: Pick<TrainingJobSpec, 'modality' | 'method' | 'hyperparams'>;
  baseModelParamsB: number;
  safetyCapGb: number;
}): {
  hyperparams: TrainingHyperparams;
  estimatedVramGb: number;
  adjustmentsAr: string[];
} {
  let current: TrainingHyperparams = { ...params.spec.hyperparams };
  const adjustmentsAr: string[] = [];
  let estimate = estimateTrainingVramGb(
    { ...params.spec, hyperparams: current },
    params.baseModelParamsB
  );

  // Step 1: Enable gradient checkpointing if needed
  if (estimate > params.safetyCapGb && !current.gradientCheckpointing) {
    current = { ...current, gradientCheckpointing: true };
    adjustmentsAr.push('تم تفعيل gradientCheckpointing تلقائياً لتقليل استهلاك VRAM.');
    estimate = estimateTrainingVramGb(
      { ...params.spec, hyperparams: current },
      params.baseModelParamsB
    );
  }

  // Step 2: Switch precision to nf4 for QLoRA or compatible LoRA text runs
  if (
    estimate > params.safetyCapGb &&
    current.precision !== 'nf4' &&
    params.spec.method === 'qlora'
  ) {
    current = { ...current, precision: 'nf4' };
    adjustmentsAr.push('تم ضبط الدقة تلقائياً إلى nf4 لتلائم ذاكرة GPU الفعلية.');
    estimate = estimateTrainingVramGb(
      { ...params.spec, hyperparams: current },
      params.baseModelParamsB
    );
  }

  // Step 3: Progressive batch size reduction + gradient accumulation compensation
  while (estimate > params.safetyCapGb && current.batchSize > 1) {
    const prevBatch = current.batchSize;
    const nextBatch = Math.max(1, Math.floor(prevBatch / 2));
    current = {
      ...current,
      batchSize: nextBatch,
      gradientAccumulationSteps: Math.max(1, current.gradientAccumulationSteps * 2),
    };
    adjustmentsAr.push(
      `تم خفض batchSize من ${prevBatch} إلى ${nextBatch} ومضاعفة gradientAccumulationSteps إلى ${current.gradientAccumulationSteps}.`
    );
    estimate = estimateTrainingVramGb(
      { ...params.spec, hyperparams: current },
      params.baseModelParamsB
    );
  }

  // Step 4: Progressive sequence length clamp down to safe modality floor
  const seqFloor = MIN_SEQ_LEN_FLOOR[params.spec.modality];
  while (estimate > params.safetyCapGb && (current.maxSeqLen ?? 1024) > seqFloor) {
    const prevSeq = current.maxSeqLen ?? 1024;
    const nextSeq = Math.max(seqFloor, Math.floor(prevSeq / 2));
    current = { ...current, maxSeqLen: nextSeq };
    adjustmentsAr.push(
      `تم خفض maxSeqLen من ${prevSeq} إلى ${nextSeq} لتفادي نفاد الذاكرة (OOM).`
    );
    estimate = estimateTrainingVramGb(
      { ...params.spec, hyperparams: current },
      params.baseModelParamsB
    );
  }

  return {
    hyperparams: current,
    estimatedVramGb: estimate,
    adjustmentsAr,
  };
}

export interface ResourcePlanInput {
  spec: TrainingJobSpec;
  baseModelParamsB: number;
  workers: WorkerCapabilities[];
  allowMeteredWorkers?: boolean;
  preferredWorkerId?: string;
  defaultIdleTeardownMinutes?: number;
}

/**
 * Selects the best real worker matching actual hardware capabilities,
 * prioritizing free -> self_hosted -> metered (only when explicitly allowed),
 * and applying conservative auto-tuning to stay within 90% of reported VRAM.
 */
export function planResourceAllocation(input: ResourcePlanInput): ResourcePlan {
  const { spec, baseModelParamsB, workers } = input;
  const allowMetered = input.allowMeteredWorkers === true;
  const defaultTeardown = Math.max(1, Math.round(input.defaultIdleTeardownMinutes ?? 15));
  const warningsAr: string[] = [];
  const oomRecoveryPlanAr = buildOomRecoveryPlanAr(spec);

  const rawEstimate = estimateTrainingVramGb(spec, baseModelParamsB);

  const eligible = workers
    .filter((w) => w.modalities.includes(spec.modality))
    .filter((w) => {
      if (spec.method === 'bundle_export') return true;
      // Non-bundle training requires a worker reporting real GPU VRAM
      return w.availableVramGb !== null && w.availableVramGb > 0;
    })
    .filter((w) => {
      if (spec.resumeMode === 'exact_checkpoint' && spec.method !== 'bundle_export') {
        return w.supportsResume;
      }
      return true;
    })
    .sort((a, b) => {
      if (input.preferredWorkerId) {
        const aPref = a.workerId === input.preferredWorkerId;
        const bPref = b.workerId === input.preferredWorkerId;
        if (aPref !== bPref) return aPref ? -1 : 1;
      }
      const rankDiff = COST_PRIORITY_RANK[a.costProfile] - COST_PRIORITY_RANK[b.costProfile];
      if (rankDiff !== 0) return rankDiff;
      return (b.availableVramGb ?? 0) - (a.availableVramGb ?? 0);
    });

  if (eligible.length === 0) {
    warningsAr.push(
      'لا يوجد عامل GPU فعلي متاح حالياً يطابق متطلبات النمط والاستكمال المطلوبة.'
    );
    return {
      selectedWorkerId: null,
      selectedWorkerMode: null,
      selectedCostProfile: null,
      estimatedVramGb: rawEstimate,
      availableVramGb: null,
      safetyCapVramGb: null,
      fitsHardware: false,
      costApprovalRequired: false,
      autoTunedHyperparams: { ...spec.hyperparams },
      appliedAdjustmentsAr: [],
      oomRecoveryPlanAr,
      idleTeardownMinutes: null,
      warningsAr,
    };
  }

  // Evaluate candidates preferring free/self-hosted that actually fit hardware
  let chosenFallback: {
    worker: WorkerCapabilities;
    tuned: ReturnType<typeof autoTuneForVram>;
    safetyCap: number | null;
    fits: boolean;
  } | null = null;

  for (const worker of eligible) {
    if (spec.method === 'bundle_export') {
      return {
        selectedWorkerId: worker.workerId,
        selectedWorkerMode: worker.mode,
        selectedCostProfile: worker.costProfile,
        estimatedVramGb: 0,
        availableVramGb: worker.availableVramGb,
        safetyCapVramGb: null,
        fitsHardware: true,
        costApprovalRequired: false,
        autoTunedHyperparams: { ...spec.hyperparams },
        appliedAdjustmentsAr: [],
        oomRecoveryPlanAr,
        idleTeardownMinutes: null,
        warningsAr,
      };
    }

    const vram = worker.availableVramGb ?? 0;
    const safetyCap = Number((vram * VRAM_SAFETY_RATIO).toFixed(2));
    const tuned = autoTuneForVram({
      spec,
      baseModelParamsB,
      safetyCapGb: safetyCap,
    });
    const fits = tuned.estimatedVramGb <= safetyCap;

    if (!chosenFallback) {
      chosenFallback = { worker, tuned, safetyCap, fits };
    }

    if (fits && (worker.costProfile !== 'metered' || allowMetered)) {
      const idleTeardownMinutes =
        worker.costProfile === 'metered'
          ? worker.autoShutdownIdleMinutes ?? defaultTeardown
          : null;
      if (worker.costProfile === 'metered') {
        warningsAr.push(
          `سيتم استخدام مورد مدفوع (${worker.displayName}) مع إيقاف تلقائي بعد ${idleTeardownMinutes} دقيقة خمول.`
        );
      }
      return {
        selectedWorkerId: worker.workerId,
        selectedWorkerMode: worker.mode,
        selectedCostProfile: worker.costProfile,
        estimatedVramGb: tuned.estimatedVramGb,
        availableVramGb: vram,
        safetyCapVramGb: safetyCap,
        fitsHardware: true,
        costApprovalRequired: worker.costProfile === 'metered',
        autoTunedHyperparams: tuned.hyperparams,
        appliedAdjustmentsAr: tuned.adjustmentsAr,
        oomRecoveryPlanAr,
        idleTeardownMinutes,
        warningsAr,
      };
    }

    if (fits && worker.costProfile === 'metered' && !allowMetered) {
      chosenFallback = { worker, tuned, safetyCap, fits };
    }
  }

  // No candidate both fit and satisfied cost permission
  const fallback = chosenFallback!;
  const isMeteredBlocked = fallback.worker.costProfile === 'metered' && !allowMetered;
  if (isMeteredBlocked) {
    warningsAr.push(
      `يتطلب تشغيل المهمة على (${fallback.worker.displayName}) موافقة صريحة لاستخدام مورد مدفوع.`
    );
  }
  if (!fallback.fits) {
    warningsAr.push(
      `حتى بعد الضبط التلقائي، يتطلب التدريب نحو ${fallback.tuned.estimatedVramGb} GB VRAM بينما السقف الآمن للعامل هو ${fallback.safetyCap ?? 0} GB.`
    );
  }

  return {
    selectedWorkerId: fallback.worker.workerId,
    selectedWorkerMode: fallback.worker.mode,
    selectedCostProfile: fallback.worker.costProfile,
    estimatedVramGb: fallback.tuned.estimatedVramGb,
    availableVramGb: fallback.worker.availableVramGb,
    safetyCapVramGb: fallback.safetyCap,
    fitsHardware: fallback.fits,
    costApprovalRequired: fallback.worker.costProfile === 'metered',
    autoTunedHyperparams: fallback.tuned.hyperparams,
    appliedAdjustmentsAr: fallback.tuned.adjustmentsAr,
    oomRecoveryPlanAr,
    idleTeardownMinutes:
      fallback.worker.costProfile === 'metered'
        ? fallback.worker.autoShutdownIdleMinutes ?? defaultTeardown
        : null,
    warningsAr,
  };
}
