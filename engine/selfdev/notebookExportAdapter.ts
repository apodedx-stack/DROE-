import crypto from 'node:crypto';
import path from 'node:path';
import { computeAssetHash } from '../context/AssetStorePort.ts';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import { writeFileAtomic } from '../server/dataDir.ts';
import { scanContentForSecrets } from './artifactStorePort.ts';
import {
  assertLicenseAllowed,
  checkTrainingCompatibility,
  type LicensePolicyOptions,
} from './licensePolicy.ts';
import { assertSafeSelfDevId } from './modelRegistry.ts';
import type {
  DatasetRecord,
  LicenseMetadata,
  ModelModality,
  TrainingJobSpec,
} from './types.ts';

export type NotebookTargetPlatform = 'kaggle' | 'colab' | 'jupyter_generic';

export interface JupyterNotebookCell {
  cell_type: 'markdown' | 'code';
  metadata: Record<string, unknown>;
  source: string[];
  execution_count?: null;
  outputs?: [];
}

export interface JupyterNotebookDocument {
  nbformat: 4;
  nbformat_minor: 5;
  metadata: {
    kernelspec: {
      display_name: string;
      language: string;
      name: string;
    };
    language_info: {
      name: string;
      version: string;
    };
    droe_export: {
      schemaVersion: 1;
      exportId: string;
      executed: false;
      executionStatus: 'exported_only';
      targetPlatform: NotebookTargetPlatform;
      projectId: string;
      jobId: string;
      modality: ModelModality;
      baseModelId: string;
      baseModelRevision: string;
      datasetId: string;
      datasetSha256: string;
      createdAt: number;
    };
  };
  cells: JupyterNotebookCell[];
}

export interface NotebookLibraryPin {
  packageName: string;
  versionPin: string;
  purpose: string;
}

export interface NotebookExportInput {
  spec: TrainingJobSpec;
  baseModelLicense: LicenseMetadata;
  dataset: DatasetRecord;
  targetPlatform?: NotebookTargetPlatform;
  licensePolicy?: LicensePolicyOptions;
  customLibraryPins?: NotebookLibraryPin[];
  experimentNotes?: string;
}

export interface NotebookExportMetadata {
  exportId: string;
  filename: string;
  sha256: string;
  sizeBytes: number;
  executed: false;
  executionStatus: 'exported_only';
  statusNoticeAr: string;
  statusNoticeEn: string;
  targetPlatform: NotebookTargetPlatform;
  libraryPins: NotebookLibraryPin[];
  attributionNotices: string[];
  warningsAr: string[];
  createdAt: number;
}

export interface NotebookExportResult {
  metadata: NotebookExportMetadata;
  notebookObject: JupyterNotebookDocument;
  notebookJson: string;
  executed: false;
}

const SENSITIVE_LOCAL_PATH_PATTERNS: ReadonlyArray<RegExp> = [
  /\/Users\/[^\s"'`,;)]+/gi,
  /\/home\/[^\s"'`,;)]+/gi,
  /\/root\/[^\s"'`,;)]+/gi,
  /\/app\/applet[^\s"'`,;)]*/gi,
  /[A-Za-z]:\\Users\\[^\s"'`,;)]+/gi,
  /\/etc\/(?:passwd|shadow|ssh)[^\s"'`,;)]*/gi,
];

function assertNoSensitiveLocalPaths(text: string, label: string): void {
  for (const pattern of SENSITIVE_LOCAL_PATH_PATTERNS) {
    if (pattern.test(text)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `تم رفض تصدير Notebook لاحتوائه على مسار محلي حساس داخل (${label}).`,
        messageEn: `Notebook export rejected: sensitive local filesystem path detected in ${label}.`,
        retryable: false,
      });
    }
  }
}

function defaultLibraryPinsForModality(modality: ModelModality): NotebookLibraryPin[] {
  const common: NotebookLibraryPin[] = [
    { packageName: 'torch', versionPin: '2.5.1', purpose: 'PyTorch runtime' },
    { packageName: 'safetensors', versionPin: '0.4.5', purpose: 'Safe weight serialization only' },
    { packageName: 'accelerate', versionPin: '1.1.1', purpose: 'Device placement & checkpointing' },
    { packageName: 'datasets', versionPin: '3.1.0', purpose: 'Dataset loading & streaming' },
  ];

  switch (modality) {
    case 'text':
      return [
        ...common,
        { packageName: 'transformers', versionPin: '4.46.3', purpose: 'Base model & tokenizer' },
        { packageName: 'peft', versionPin: '0.13.2', purpose: 'LoRA / QLoRA adapters' },
        { packageName: 'bitsandbytes', versionPin: '0.44.1', purpose: '4-bit NF4 quantization' },
      ];
    case 'image':
      return [
        ...common,
        { packageName: 'diffusers', versionPin: '0.31.0', purpose: 'Diffusion training pipeline' },
        { packageName: 'transformers', versionPin: '4.46.3', purpose: 'Text encoders' },
        { packageName: 'peft', versionPin: '0.13.2', purpose: 'LoRA adapter training' },
      ];
    case 'audio':
      return [
        ...common,
        { packageName: 'transformers', versionPin: '4.46.3', purpose: 'Speech / audio models' },
        { packageName: 'peft', versionPin: '0.13.2', purpose: 'Whisper LoRA / adaptation' },
        { packageName: 'soundfile', versionPin: '0.12.1', purpose: 'Audio I/O' },
      ];
    case 'video':
      return [
        ...common,
        { packageName: 'diffusers', versionPin: '0.31.0', purpose: 'Video diffusion pipeline' },
        { packageName: 'transformers', versionPin: '4.46.3', purpose: 'Text encoders' },
        { packageName: 'peft', versionPin: '0.13.2', purpose: 'LoRA adapter training' },
      ];
  }
}

function toNotebookSourceLines(text: string): string[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  return lines.map((line, index) => (index < lines.length - 1 ? `${line}\n` : line));
}

function sanitizeOptionalNotes(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  assertNoSensitiveLocalPaths(trimmed, 'experimentNotes');
  scanContentForSecrets('notebook_notes.md', Buffer.from(trimmed, 'utf8'));
  return trimmed;
}

function sanitizePortableReference(ref: string, label: string): string {
  const clean = ref.trim();
  assertNoSensitiveLocalPaths(clean, label);
  scanContentForSecrets(`${label}.txt`, Buffer.from(clean, 'utf8'));
  return clean;
}

/**
 * Exports a DROE training plan into a portable Jupyter Notebook (`.ipynb`) without
 * executing training, without embedding secrets, and without leaking local paths.
 */
export function exportTrainingPlanToNotebook(
  input: NotebookExportInput
): NotebookExportResult {
  const { spec, dataset, baseModelLicense } = input;
  const projectId = assertSafeSelfDevId(spec.projectId, 'projectId');
  const jobId = assertSafeSelfDevId(spec.jobId, 'jobId');
  const datasetId = assertSafeSelfDevId(dataset.datasetId, 'datasetId');
  const targetPlatform: NotebookTargetPlatform = input.targetPlatform ?? 'kaggle';

  // Enforce mandatory license compatibility before exporting any reproducible training artifact
  const licenseCheck = checkTrainingCompatibility({
    modelLicense: baseModelLicense,
    dataset,
    ...(input.licensePolicy ?? {}),
  });
  assertLicenseAllowed(licenseCheck);

  const warningsAr = [...licenseCheck.warningsAr];
  if (!spec.baseModelRevision || spec.baseModelRevision === 'unpinned' || spec.baseModelRevision === 'latest') {
    warningsAr.push(
      'تنبيه قابلية إعادة الإنتاج: مراجعة النموذج الأساسي (baseModelRevision) غير مثبتة بهاش commit دقيق. ثبّتها قبل التشغيل الفعلي.'
    );
  }

  const safeNotes = sanitizeOptionalNotes(input.experimentNotes);
  const safeBaseModelId = sanitizePortableReference(spec.baseModelId, 'baseModelId');
  const safeBaseRevision = sanitizePortableReference(spec.baseModelRevision, 'baseModelRevision');
  const safeDatasetUri = sanitizePortableReference(spec.datasetUri, 'datasetUri');
  const safeDatasetSource = sanitizePortableReference(
    dataset.sourceDescription,
    'datasetSourceDescription'
  );

  // Strip approvalTokenHash & any server-only fields from the exported config block
  const portableSpec = {
    jobId,
    projectId,
    baseModelId: safeBaseModelId,
    baseModelRevision: safeBaseRevision,
    modality: spec.modality,
    method: spec.method,
    resumeMode: spec.resumeMode,
    ...(spec.parentVersionId ? { parentVersionId: assertSafeSelfDevId(spec.parentVersionId, 'parentVersionId') } : {}),
    ...(spec.resumeFromCheckpointUri
      ? { resumeFromCheckpointUri: sanitizePortableReference(spec.resumeFromCheckpointUri, 'resumeFromCheckpointUri') }
      : {}),
    datasetId,
    datasetUri: safeDatasetUri,
    datasetSha256: spec.datasetSha256,
    hyperparams: spec.hyperparams,
    requireSafetensorsOnly: true as const,
  };

  const libraryPins =
    input.customLibraryPins && input.customLibraryPins.length > 0
      ? input.customLibraryPins
      : defaultLibraryPinsForModality(spec.modality);

  const pipInstallList = libraryPins
    .map((pin) => `"${pin.packageName}==${pin.versionPin}"`)
    .join(' ');

  const licenseRows = [
    `| Base Model | ${safeBaseModelId} @ ${safeBaseRevision} | ${baseModelLicense.spdxId} | ${baseModelLicense.commercialUseAllowed ? 'yes' : 'no'} | ${baseModelLicense.redistributionAllowed ? 'yes' : 'no'} |`,
    `| Dataset | ${dataset.name} (${datasetId}) | ${dataset.license.spdxId} | ${dataset.license.commercialUseAllowed ? 'yes' : 'no'} | ${dataset.license.redistributionAllowed ? 'yes' : 'no'} |`,
  ].join('\n');

  const statusNoticeAr =
    'تنبيه مهم: تم تصدير ملف Notebook فقط — هذا لا يعني تنفيذ التدريب أو وجود GPU أو إنتاج أوزان جديدة.';
  const statusNoticeEn =
    'IMPORTANT: This file is an exported training plan only. Exporting this notebook does NOT execute training or verify model weights.';

  const headerMarkdown = [
    `# DROE Self-Development — Portable Training Notebook`,
    ``,
    `> **${statusNoticeEn}**`,
    `> **${statusNoticeAr}**`,
    ``,
    `- **Project:** \`${projectId}\``,
    `- **Job ID:** \`${jobId}\``,
    `- **Target Platform:** \`${targetPlatform}\``,
    `- **Modality / Method:** \`${spec.modality}\` / \`${spec.method}\``,
    `- **Resume Mode:** \`${spec.resumeMode}\``,
    `- **Dataset SHA-256:** \`${spec.datasetSha256}\``,
    `- **Dataset Provenance:** ${safeDatasetSource}`,
    safeNotes ? `- **Notes:** ${safeNotes}` : '',
    ``,
    `## Licenses & Attribution`,
    ``,
    `| Asset | Identifier | SPDX | Commercial | Redistribution |`,
    `| --- | --- | --- | --- | --- |`,
    licenseRows,
    ``,
    licenseCheck.attributionNotices.length > 0
      ? `### Required Attribution Notices\n\n${licenseCheck.attributionNotices.map((n) => `- ${n}`).join('\n')}`
      : '',
  ]
    .filter((line, idx, arr) => line !== '' || arr[idx - 1] !== '')
    .join('\n');

  const envCheckCode = [
    `# Cell 1: Verify GPU runtime and install pinned libraries`,
    `# Secrets must be provided via environment variables / platform Secrets (never hardcode keys).`,
    `import os, platform, sys`,
    `print("Python:", sys.version.split()[0], "| Platform:", platform.platform())`,
    `print("HF token configured:", bool(os.environ.get("HF_TOKEN")))`,
    `# Uncomment on target GPU environment:`,
    `# !pip install -q ${pipInstallList}`,
  ].join('\n');

  const configCode = [
    `# Cell 2: Portable DROE training configuration (no secrets, no local server paths)`,
    `import hashlib, json`,
    `from pathlib import Path`,
    ``,
    `TRAINING_CONFIG = json.loads("""${JSON.stringify(portableSpec, null, 2)}""")`,
    `LIBRARY_PINS = json.loads("""${JSON.stringify(libraryPins, null, 2)}""")`,
    `print("Loaded config for job:", TRAINING_CONFIG["jobId"])`,
    `print("Safetensors-only enforced:", TRAINING_CONFIG["requireSafetensorsOnly"])`,
  ].join('\n');

  const datasetVerifyCode = [
    `# Cell 3: Verify dataset SHA-256 checksum before training`,
    `def sha256_file_stream(file_path: Path, chunk_size: int = 1024 * 1024) -> str:`,
    `    digest = hashlib.sha256()`,
    `    with file_path.open("rb") as fh:`,
    `        for chunk in iter(lambda: fh.read(chunk_size), b""):`,
    `            digest.update(chunk)`,
    `    return digest.hexdigest()`,
    ``,
    `DATASET_LOCAL_PATH = Path(os.environ.get("DROE_DATASET_PATH", "./dataset.jsonl"))`,
    `EXPECTED_SHA256 = TRAINING_CONFIG["datasetSha256"]`,
    `if DATASET_LOCAL_PATH.exists():`,
    `    actual = sha256_file_stream(DATASET_LOCAL_PATH)`,
    `    assert actual.lower() == EXPECTED_SHA256.lower(), f"Dataset SHA-256 mismatch: {actual}"`,
    `    print("Dataset integrity verified:", actual)`,
    `else:`,
    `    print("Dataset file not yet downloaded to:", DATASET_LOCAL_PATH)`,
  ].join('\n');

  const trainingTemplateCode = [
    `# Cell 4: Training execution template (NOT executed during export)`,
    `# TODO: Connect your preferred Trainer / PEFT / Diffusers loop using TRAINING_CONFIG.`,
    `# Requirements before returning weights to DROE:`,
    `#   1. Save model weights strictly in safetensors format (no pickle/pt/bin).`,
    `#   2. Compute SHA-256 for every exported file and write manifest.json.`,
    `#   3. Upload to durable external storage (R2/S3/HF Hub) and verify read-back checksum.`,
    `#   4. Perform a cold reload + real generation check before approval in DROE.`,
    `raise NotImplementedError("Notebook was exported only — run explicitly on a GPU worker.")`,
  ].join('\n');

  const createdAt = Date.now();
  const exportId = assertSafeSelfDevId(
    `nb_${jobId}_${crypto.randomBytes(3).toString('hex')}`,
    'exportId'
  );
  const filename = `${jobId}_${targetPlatform}.ipynb`;

  const notebookObject: JupyterNotebookDocument = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: {
        display_name: 'Python 3',
        language: 'python',
        name: 'python3',
      },
      language_info: {
        name: 'python',
        version: '3.11',
      },
      droe_export: {
        schemaVersion: 1,
        exportId,
        executed: false,
        executionStatus: 'exported_only',
        targetPlatform,
        projectId,
        jobId,
        modality: spec.modality,
        baseModelId: safeBaseModelId,
        baseModelRevision: safeBaseRevision,
        datasetId,
        datasetSha256: spec.datasetSha256,
        createdAt,
      },
    },
    cells: [
      {
        cell_type: 'markdown',
        metadata: {},
        source: toNotebookSourceLines(headerMarkdown),
      },
      {
        cell_type: 'code',
        metadata: {},
        execution_count: null,
        outputs: [],
        source: toNotebookSourceLines(envCheckCode),
      },
      {
        cell_type: 'code',
        metadata: {},
        execution_count: null,
        outputs: [],
        source: toNotebookSourceLines(configCode),
      },
      {
        cell_type: 'code',
        metadata: {},
        execution_count: null,
        outputs: [],
        source: toNotebookSourceLines(datasetVerifyCode),
      },
      {
        cell_type: 'code',
        metadata: {},
        execution_count: null,
        outputs: [],
        source: toNotebookSourceLines(trainingTemplateCode),
      },
    ],
  };

  const notebookJson = JSON.stringify(notebookObject, null, 2);
  const notebookBuffer = Buffer.from(notebookJson, 'utf8');

  // Final defense-in-depth scan on serialized output
  scanContentForSecrets('exported_notebook.ipynb', notebookBuffer);
  // Check raw text of notebook cells specifically for sensitive local paths
  assertNoSensitiveLocalPaths(notebookJson, 'notebookJson');

  const metadata: NotebookExportMetadata = {
    exportId,
    filename,
    sha256: computeAssetHash(notebookBuffer),
    sizeBytes: notebookBuffer.byteLength,
    executed: false,
    executionStatus: 'exported_only',
    statusNoticeAr,
    statusNoticeEn,
    targetPlatform,
    libraryPins,
    attributionNotices: licenseCheck.attributionNotices,
    warningsAr,
    createdAt,
  };

  return {
    metadata,
    notebookObject,
    notebookJson,
    executed: false,
  };
}

/**
 * Persists an exported notebook + metadata atomically inside a confined output directory.
 */
export function writeExportedNotebookToDir(
  result: NotebookExportResult,
  targetDir: string
): { notebookPath: string; metadataPath: string } {
  const safeBaseDir = path.resolve(targetDir);
  const notebookPath = path.resolve(safeBaseDir, path.basename(result.metadata.filename));
  const metadataPath = path.resolve(safeBaseDir, `${result.metadata.exportId}.meta.json`);
  if (
    !notebookPath.startsWith(safeBaseDir + path.sep) ||
    !metadataPath.startsWith(safeBaseDir + path.sep)
  ) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: 'مسار حفظ ملف Notebook تجاوز المجلد المسموح.',
      messageEn: 'Notebook export target path escaped base directory.',
      retryable: false,
    });
  }
  writeFileAtomic(notebookPath, result.notebookJson);
  writeFileAtomic(metadataPath, JSON.stringify(result.metadata, null, 2));
  return { notebookPath, metadataPath };
}
