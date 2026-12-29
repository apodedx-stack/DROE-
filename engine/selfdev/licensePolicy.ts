import { DroeEngineError } from '../core/ErrorHandler.ts';
import type {
  DatasetRecord,
  LicenseCheckResult,
  LicenseMetadata,
} from './types.ts';

export interface LicensePolicyOptions {
  requireCommercialUse?: boolean;
  requireRedistribution?: boolean;
  forbidClosedApiDistillation?: boolean;
}

function isNonEmptyUrl(raw: string): boolean {
  const clean = raw.trim();
  if (!clean) return false;
  try {
    const parsed = new URL(clean);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function evaluateBaseLicense(
  subjectAr: string,
  license: LicenseMetadata,
  options: LicensePolicyOptions
): LicenseCheckResult {
  const blockingReasonsAr: string[] = [];
  const blockingReasonsEn: string[] = [];
  const warningsAr: string[] = [];
  const attributionNotices: string[] = [];

  if (license.licenseStatus === 'blocked') {
    blockingReasonsAr.push(`ترخيص ${subjectAr} محظور وفق السياسة المسجلة (${license.spdxId}).`);
    blockingReasonsEn.push(`${subjectAr} license is explicitly blocked (${license.spdxId}).`);
  }

  if (license.spdxId === 'UNKNOWN') {
    blockingReasonsAr.push(`ترخيص ${subjectAr} غير معروف (UNKNOWN) ولا يُسمح باستخدامه قبل التحقق.`);
    blockingReasonsEn.push(`${subjectAr} license is UNKNOWN and cannot be used before verification.`);
  }

  if (license.licenseStatus === 'review_required') {
    blockingReasonsAr.push(
      `ترخيص ${subjectAr} (${license.spdxId}) بانتظار مراجعة المطور الصريحة قبل الاستخدام.`
    );
    blockingReasonsEn.push(
      `${subjectAr} license (${license.spdxId}) requires explicit developer review before use.`
    );
  }

  if (license.licenseStatus === 'verified' && !license.verifiedAt) {
    blockingReasonsAr.push(
      `ترخيص ${subjectAr} موسوم كموثق دون تاريخ تحقق (verifiedAt).`
    );
    blockingReasonsEn.push(
      `${subjectAr} license is marked verified without a verifiedAt timestamp.`
    );
  }

  if (!isNonEmptyUrl(license.sourceUrl)) {
    warningsAr.push(`رابط مرجع ترخيص ${subjectAr} مفقود أو غير صالح.`);
  }

  if (options.requireCommercialUse && !license.commercialUseAllowed) {
    blockingReasonsAr.push(
      `ترخيص ${subjectAr} (${license.spdxId}) لا يسمح بالاستخدام التجاري المطلوب لهذا المشروع.`
    );
    blockingReasonsEn.push(
      `${subjectAr} license (${license.spdxId}) does not allow commercial use.`
    );
  }

  if (options.requireRedistribution && !license.redistributionAllowed) {
    blockingReasonsAr.push(
      `ترخيص ${subjectAr} (${license.spdxId}) لا يسمح بإعادة التوزيع أو النقل المطلوب.`
    );
    blockingReasonsEn.push(
      `${subjectAr} license (${license.spdxId}) does not allow redistribution.`
    );
  }

  if (license.spdxId === 'NON_COMMERCIAL' && !options.requireCommercialUse) {
    warningsAr.push(
      `${subjectAr} مرخّص للاستخدام غير التجاري فقط (NON_COMMERCIAL)؛ لا يُدمج لاحقاً في نماذج تجارية.`
    );
  }

  if (license.trainingOutputRestrictions?.trim()) {
    warningsAr.push(
      `قيود تدريب على ${subjectAr}: ${license.trainingOutputRestrictions.trim()}`
    );
  }

  if (license.attributionRequired) {
    const sourceRef = license.sourceUrl.trim() || 'missing-source-url';
    attributionNotices.push(
      `${subjectAr} [${license.spdxId}] — Source: ${sourceRef}`
    );
  }

  const allowed = blockingReasonsAr.length === 0;
  const effectiveStatus =
    license.licenseStatus === 'blocked' ||
    license.spdxId === 'UNKNOWN'
      ? 'blocked'
      : allowed
        ? 'verified'
        : 'review_required';

  return {
    allowed,
    status: effectiveStatus,
    blockingReasonsAr,
    blockingReasonsEn,
    warningsAr,
    attributionNotices,
  };
}

/**
 * Validates a base model's license before cataloging, training, or promotion.
 */
export function checkModelLicense(
  license: LicenseMetadata,
  options: LicensePolicyOptions = {}
): LicenseCheckResult {
  return evaluateBaseLicense('النموذج الأساسي', license, options);
}

/**
 * Validates a training dataset's license and provenance before ingestion or training.
 */
export function checkDatasetLicense(
  dataset: Pick<DatasetRecord, 'name' | 'license' | 'containsClosedApiOutputs'>,
  options: LicensePolicyOptions = {}
): LicenseCheckResult {
  const result = evaluateBaseLicense(`مجموعة البيانات (${dataset.name})`, dataset.license, options);
  const forbidDistillation = options.forbidClosedApiDistillation ?? true;

  if (dataset.containsClosedApiOutputs) {
    if (forbidDistillation) {
      result.allowed = false;
      result.status = 'blocked';
      result.blockingReasonsAr.push(
        `مجموعة البيانات (${dataset.name}) تحتوي على مخرجات APIs مغلقة، والتقطير/التدريب عليها محظور افتراضياً للامتثال للشروط.`
      );
      result.blockingReasonsEn.push(
        `Dataset (${dataset.name}) contains closed-API outputs; training on them is blocked by policy.`
      );
    } else {
      result.warningsAr.push(
        `تحذير: مجموعة البيانات (${dataset.name}) تحتوي على مخرجات APIs مغلقة؛ تأكد من عدم مخالفة شروط المزود.`
      );
    }
  }

  return result;
}

/**
 * Verifies combined compatibility between a base model license and a dataset license
 * prior to launching any training run or promoting an output artifact.
 */
export function checkTrainingCompatibility(
  params: {
    modelLicense: LicenseMetadata;
    dataset: Pick<DatasetRecord, 'name' | 'license' | 'containsClosedApiOutputs'>;
  } & LicensePolicyOptions
): LicenseCheckResult {
  const modelCheck = checkModelLicense(params.modelLicense, params);
  const datasetCheck = checkDatasetLicense(params.dataset, params);

  const blockingReasonsAr = [
    ...modelCheck.blockingReasonsAr,
    ...datasetCheck.blockingReasonsAr,
  ];
  const blockingReasonsEn = [
    ...modelCheck.blockingReasonsEn,
    ...datasetCheck.blockingReasonsEn,
  ];
  const warningsAr = [...modelCheck.warningsAr, ...datasetCheck.warningsAr];
  const attributionNotices = Array.from(
    new Set([...modelCheck.attributionNotices, ...datasetCheck.attributionNotices])
  );

  // Explicit mismatch guard: never silently mix NC dataset into a commercial model lineage
  if (
    params.modelLicense.commercialUseAllowed &&
    !params.dataset.license.commercialUseAllowed
  ) {
    if (params.requireCommercialUse) {
      const msgAr =
        'تعارض ترخيص: لا يمكن خلط بيانات غير تجارية مع نموذج مخصص للاستخدام التجاري.';
      if (!blockingReasonsAr.includes(msgAr)) {
        blockingReasonsAr.push(msgAr);
        blockingReasonsEn.push(
          'License conflict: non-commercial dataset cannot be mixed into a commercially licensed model target.'
        );
      }
    } else {
      warningsAr.push(
        'تنبيه امتثال: النموذج الأساسي يسمح بالاستخدام التجاري، لكن البيانات لا تسمح به — يصبح الناتج مقيداً بقيود البيانات.'
      );
    }
  }

  const allowed = blockingReasonsAr.length === 0;
  const status =
    modelCheck.status === 'blocked' || datasetCheck.status === 'blocked'
      ? 'blocked'
      : allowed
        ? 'verified'
        : 'review_required';

  return {
    allowed,
    status,
    blockingReasonsAr,
    blockingReasonsEn,
    warningsAr,
    attributionNotices,
  };
}

/**
 * Throws a DroeEngineError if license verification fails.
 */
export function assertLicenseAllowed(result: LicenseCheckResult): void {
  if (result.allowed) {
    return;
  }
  throw new DroeEngineError({
    code: result.status === 'blocked' ? 'INVALID_INPUT' : 'APPROVAL_REQUIRED',
    messageAr:
      result.blockingReasonsAr.join(' | ') ||
      'تعذر اجتياز فحص التراخيص الإلزامي.',
    messageEn:
      result.blockingReasonsEn.join(' | ') ||
      'Mandatory license policy check failed.',
    retryable: false,
  });
}
