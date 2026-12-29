import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { computeAssetHash } from '../context/AssetStorePort.ts';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import { writeFileAtomic } from '../server/dataDir.ts';
import { assertLicenseAllowed, checkModelLicense } from './licensePolicy.ts';
import {
  assertSafeSelfDevId,
  assertVerificationProofComplete,
  validateLogicalArtifactUri,
} from './modelRegistry.ts';
import type {
  ArtifactFormat,
  LicenseMetadata,
  ModelModality,
  PortableBundleFileEntry,
  PortableModelBundleManifest,
  TrainingMethod,
  VerificationProof,
} from './types.ts';

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;
const ALLOWED_ROLES = new Set<PortableBundleFileEntry['role']>([
  'weights',
  'tokenizer',
  'chat_template',
  'config',
  'eval_report',
  'license_notice',
  'repro_lock',
]);

const FORBIDDEN_SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'private-key', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { label: 'google-api-key', regex: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { label: 'openai-style-key', regex: /\bsk-[0-9A-Za-z_-]{20,}\b/ },
  { label: 'hf-token', regex: /\bhf_[0-9A-Za-z]{20,}\b/ },
  { label: 'github-token', regex: /\b(?:ghp|gho|ghs|github_pat)_[0-9A-Za-z_]{20,}\b/ },
  { label: 'aws-access-key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
];

const FORBIDDEN_BUNDLE_FILENAMES = new Set(['.env', '.env.local', '.env.production', 'credentials.json', 'id_rsa']);

export interface ArtifactObjectMeta {
  logicalUri: string;
  sizeBytes: number;
  sha256: string;
  updatedAt: number;
}

export interface PresignedTransferTicket {
  method: 'PUT' | 'GET';
  url: string;
  logicalUri: string;
  expiresAt: number;
  headers?: Record<string, string>;
}

/**
 * Storage-agnostic persistent artifact port for model weights, checkpoints,
 * and portable `droe-model-bundle` archives.
 * Multi-GB transfers MUST use presigned URLs directly between GPU workers and
 * external storage so files never pass through DROE Node.js server RAM.
 */
export interface ArtifactStorePort {
  readonly storeId: string;
  /** True only for verified durable external object/hub storage (S3/R2/HF Hub). */
  readonly durableExternal: boolean;
  putBytes(logicalUri: string, content: Buffer): Promise<ArtifactObjectMeta>;
  getBytes(logicalUri: string): Promise<Buffer | null>;
  head(logicalUri: string): Promise<ArtifactObjectMeta | null>;
  delete(logicalUri: string): Promise<boolean>;
  verifyReadBack(
    logicalUri: string,
    expectedSha256: string,
    expectedSizeBytes?: number
  ): Promise<{ ok: boolean; actualSha256?: string; actualSizeBytes?: number; reasonAr?: string }>;
  createPresignedUpload(
    logicalUri: string,
    options?: { contentType?: string; expiresInSeconds?: number }
  ): Promise<PresignedTransferTicket>;
  createPresignedDownload(
    logicalUri: string,
    options?: { expiresInSeconds?: number }
  ): Promise<PresignedTransferTicket>;
}

export function assertSafeBundleRelativePath(relPath: string): string {
  const clean = relPath.trim().replace(/\\/g, '/');
  if (
    !clean ||
    clean.startsWith('/') ||
    clean.includes('..') ||
    clean.includes('\0') ||
    /^[a-zA-Z]+:\/\//.test(clean)
  ) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: `مسار نسبي غير صالح داخل حزمة النموذج: ${relPath}`,
      messageEn: `Invalid relative path inside model bundle: ${relPath}`,
      retryable: false,
    });
  }

  const lower = clean.toLowerCase();
  const baseName = path.posix.basename(lower);
  if (
    FORBIDDEN_BUNDLE_FILENAMES.has(baseName) ||
    baseName.startsWith('.env.') ||
    lower.endsWith('.pem') ||
    lower.endsWith('.key')
  ) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: `مرفوض أمنياً: لا يُسمح بتضمين ملفات أسرار أو مفاتيح (${clean}) داخل حزمة النموذج.`,
      messageEn: `Forbidden secret/config filename in bundle: ${clean}`,
      retryable: false,
    });
  }

  if (
    lower.endsWith('.pt') ||
    lower.endsWith('.pth') ||
    lower.endsWith('.bin') ||
    lower.endsWith('.pkl') ||
    lower.endsWith('.pickle')
  ) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: `صيغة أوزان غير آمنة مرفوضة داخل الحزمة (${clean}). استخدم safetensors أو gguf أو awq فقط.`,
      messageEn: `Unsafe weight file format in bundle: ${clean}`,
      retryable: false,
    });
  }

  return clean;
}

/**
 * Scans textual/JSON files inside a bundle for accidental secret/credential leakage.
 * Skips binary weights blobs to avoid false positives and RAM overhead.
 */
export function scanContentForSecrets(relativePath: string, content: Buffer): void {
  const lower = relativePath.toLowerCase();
  const isTextLike =
    lower.endsWith('.json') ||
    lower.endsWith('.txt') ||
    lower.endsWith('.md') ||
    lower.endsWith('.yaml') ||
    lower.endsWith('.yml') ||
    lower.endsWith('.toml') ||
    lower.endsWith('.lock') ||
    lower.endsWith('.cfg') ||
    lower.endsWith('.ini') ||
    lower.endsWith('.py') ||
    lower.endsWith('.sh');

  if (!isTextLike) {
    return;
  }

  const text = content.toString('utf8');
  for (const rule of FORBIDDEN_SECRET_PATTERNS) {
    if (rule.regex.test(text)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `تم رفض الحزمة أمنياً لاكتشاف نمط سري (${rule.label}) داخل الملف (${relativePath}).`,
        messageEn: `Bundle rejected: detected potential secret (${rule.label}) in ${relativePath}.`,
        retryable: false,
      });
    }
  }
}

function buildAttributionNoticeText(params: {
  versionId: string;
  baseModelId: string;
  baseModelRevision: string;
  license: LicenseMetadata;
}): string {
  return [
    `DROE Model Bundle Notice`,
    `Version: ${params.versionId}`,
    `Base Model: ${params.baseModelId} @ ${params.baseModelRevision}`,
    `SPDX License: ${params.license.spdxId}`,
    `Source: ${params.license.sourceUrl}`,
    `Commercial Use Allowed: ${params.license.commercialUseAllowed ? 'yes' : 'no'}`,
    `Redistribution Allowed: ${params.license.redistributionAllowed ? 'yes' : 'no'}`,
    `Attribution Required: ${params.license.attributionRequired ? 'yes' : 'no'}`,
    params.license.trainingOutputRestrictions
      ? `Restrictions: ${params.license.trainingOutputRestrictions}`
      : 'Restrictions: none recorded',
  ].join('\n');
}

export interface BundleInputFile {
  relativePath: string;
  role: PortableBundleFileEntry['role'];
  content: Buffer;
}

export interface ExportBundleParams {
  versionId: string;
  projectId: string;
  modality: ModelModality;
  baseModelId: string;
  baseModelRevision: string;
  trainingMethod: TrainingMethod;
  artifactFormat: ArtifactFormat;
  license: LicenseMetadata;
  verificationProof: VerificationProof;
  files: BundleInputFile[];
  bundleId?: string;
}

/**
 * Builds and validates a self-contained `droe-model-bundle` manifest + file set
 * ready for portable export to any storage provider or host.
 */
export function buildPortableModelBundle(params: ExportBundleParams): {
  manifest: PortableModelBundleManifest;
  files: Map<string, Buffer>;
} {
  const versionId = assertSafeSelfDevId(params.versionId, 'versionId');
  const projectId = assertSafeSelfDevId(params.projectId, 'projectId');
  const bundleId = assertSafeSelfDevId(
    params.bundleId ?? `bundle_${versionId}_${crypto.randomBytes(3).toString('hex')}`,
    'bundleId'
  );

  // Enforce mandatory license and VerificationProof before exporting a portable bundle
  assertLicenseAllowed(checkModelLicense(params.license));
  assertVerificationProofComplete(params.verificationProof);

  if (params.files.length === 0) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: 'لا يمكن تصدير حزمة نموذج فارغة دون ملفات.',
      messageEn: 'Cannot export an empty model bundle.',
      retryable: false,
    });
  }

  const fileMap = new Map<string, Buffer>();
  const entries: PortableBundleFileEntry[] = [];
  let hasWeights = false;
  let hasNotice = false;

  for (const file of params.files) {
    if (!ALLOWED_ROLES.has(file.role)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `دور ملف غير صالح داخل الحزمة (${file.role}).`,
        messageEn: `Invalid bundle file role: ${file.role}`,
        retryable: false,
      });
    }
    const relPath = assertSafeBundleRelativePath(file.relativePath);
    if (fileMap.has(relPath)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `مسار مكرر داخل الحزمة: ${relPath}`,
        messageEn: `Duplicate relative path in bundle: ${relPath}`,
        retryable: false,
      });
    }
    scanContentForSecrets(relPath, file.content);
    const sha256 = computeAssetHash(file.content);
    if (file.role === 'weights') hasWeights = true;
    if (file.role === 'license_notice') hasNotice = true;

    fileMap.set(relPath, file.content);
    entries.push({
      relativePath: relPath,
      sha256,
      sizeBytes: file.content.byteLength,
      role: file.role,
    });
  }

  if (!hasWeights) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: 'يجب أن تحتوي حزمة النموذج على ملف أوزان واحد على الأقل (role: weights).',
      messageEn: 'Model bundle must contain at least one weights file.',
      retryable: false,
    });
  }

  if (!hasNotice) {
    const noticeBuf = Buffer.from(
      buildAttributionNoticeText({
        versionId,
        baseModelId: params.baseModelId,
        baseModelRevision: params.baseModelRevision,
        license: params.license,
      }),
      'utf8'
    );
    const noticePath = 'NOTICE.txt';
    fileMap.set(noticePath, noticeBuf);
    entries.push({
      relativePath: noticePath,
      sha256: computeAssetHash(noticeBuf),
      sizeBytes: noticeBuf.byteLength,
      role: 'license_notice',
    });
  }

  const manifest: PortableModelBundleManifest = {
    schemaVersion: 1,
    bundleId,
    versionId,
    projectId,
    modality: params.modality,
    baseModelId: params.baseModelId,
    baseModelRevision: params.baseModelRevision,
    trainingMethod: params.trainingMethod,
    artifactFormat: params.artifactFormat,
    files: entries,
    license: params.license,
    verificationProof: {
      ...params.verificationProof,
      sampleOutputUris: [...params.verificationProof.sampleOutputUris],
    },
    createdAt: Date.now(),
  };

  fileMap.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));
  return { manifest, files: fileMap };
}

/**
 * Verifies a `droe-model-bundle` manifest and every file payload (path safety,
 * checksum, size, secret scan, license, and VerificationProof) before importing.
 */
export function verifyPortableModelBundle(
  manifest: PortableModelBundleManifest,
  files: Map<string, Buffer>
): { ok: true } {
  if (manifest.schemaVersion !== 1) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: 'إصدار manifest.json غير مدعوم.',
      messageEn: 'Unsupported bundle manifest schemaVersion.',
      retryable: false,
    });
  }

  assertSafeSelfDevId(manifest.bundleId, 'bundleId');
  assertSafeSelfDevId(manifest.versionId, 'versionId');
  assertSafeSelfDevId(manifest.projectId, 'projectId');
  assertLicenseAllowed(checkModelLicense(manifest.license));
  assertVerificationProofComplete(manifest.verificationProof);

  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: 'لا يحتوي manifest.json على أي ملفات.',
      messageEn: 'Bundle manifest contains no files.',
      retryable: false,
    });
  }

  for (const entry of manifest.files) {
    const safeRel = assertSafeBundleRelativePath(entry.relativePath);
    if (!SHA256_HEX_REGEX.test(entry.sha256)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `قيمة SHA-256 غير صالحة للملف (${safeRel}).`,
        messageEn: `Invalid SHA-256 digest for ${safeRel}.`,
        retryable: false,
      });
    }
    const content = files.get(safeRel);
    if (!content) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `ملف مفقود من حزمة النموذج: ${safeRel}`,
        messageEn: `Missing bundle file: ${safeRel}`,
        retryable: false,
      });
    }
    scanContentForSecrets(safeRel, content);
    if (content.byteLength !== entry.sizeBytes) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `عدم تطابق حجم الملف (${safeRel}).`,
        messageEn: `Size mismatch for bundle file: ${safeRel}`,
        retryable: false,
      });
    }
    const actualSha = computeAssetHash(content);
    if (actualSha.toLowerCase() !== entry.sha256.toLowerCase()) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `فشل تحقق SHA-256 للملف (${safeRel})؛ قد تكون الحزمة تالفة أو معدّلة.`,
        messageEn: `SHA-256 mismatch for bundle file: ${safeRel}`,
        retryable: false,
      });
    }
  }

  return { ok: true };
}

/**
 * Verifies and imports a portable `droe-model-bundle` into any `ArtifactStorePort`
 * using backend-neutral logical URIs (`droe://artifacts/<projectId>/<versionId>/...`),
 * followed by a read-back integrity check for every written file.
 */
export async function importPortableModelBundle(params: {
  store: ArtifactStorePort;
  manifest: PortableModelBundleManifest;
  files: Map<string, Buffer>;
  targetProjectId?: string;
  targetVersionId?: string;
}): Promise<{
  importedUris: string[];
  manifestUri: string;
}> {
  verifyPortableModelBundle(params.manifest, params.files);

  const projectId = assertSafeSelfDevId(
    params.targetProjectId ?? params.manifest.projectId,
    'projectId'
  );
  const versionId = assertSafeSelfDevId(
    params.targetVersionId ?? params.manifest.versionId,
    'versionId'
  );

  const importedUris: string[] = [];
  for (const entry of params.manifest.files) {
    const safeRel = assertSafeBundleRelativePath(entry.relativePath);
    const content = params.files.get(safeRel)!;
    const logicalUri = validateLogicalArtifactUri(
      `droe://artifacts/${projectId}/${versionId}/${safeRel}`
    );
    await params.store.putBytes(logicalUri, content);
    const check = await params.store.verifyReadBack(logicalUri, entry.sha256, entry.sizeBytes);
    if (!check.ok) {
      throw new DroeEngineError({
        code: 'INTERNAL_ERROR',
        messageAr: check.reasonAr ?? `فشل تحقق القراءة الخلفية للملف (${safeRel}).`,
        messageEn: `Read-back verification failed for ${safeRel}.`,
        retryable: false,
      });
    }
    importedUris.push(logicalUri);
  }

  const manifestUri = validateLogicalArtifactUri(
    `droe://artifacts/${projectId}/${versionId}/manifest.json`
  );
  const manifestBuf = Buffer.from(JSON.stringify(params.manifest, null, 2), 'utf8');
  await params.store.putBytes(manifestUri, manifestBuf);
  const manifestCheck = await params.store.verifyReadBack(
    manifestUri,
    computeAssetHash(manifestBuf),
    manifestBuf.byteLength
  );
  if (!manifestCheck.ok) {
    throw new DroeEngineError({
      code: 'INTERNAL_ERROR',
      messageAr: 'فشل تحقق القراءة الخلفية لملف manifest.json.',
      messageEn: 'Read-back verification failed for manifest.json.',
      retryable: false,
    });
  }

  return { importedUris, manifestUri };
}

/**
 * Shared read-back helper for ArtifactStorePort adapters.
 */
async function performReadBackCheck(
  store: ArtifactStorePort,
  logicalUri: string,
  expectedSha256: string,
  expectedSizeBytes?: number
): Promise<{ ok: boolean; actualSha256?: string; actualSizeBytes?: number; reasonAr?: string }> {
  const bytes = await store.getBytes(logicalUri);
  if (!bytes) {
    return {
      ok: false,
      reasonAr: `الملف (${logicalUri}) غير موجود في مخزن التخزين عند إعادة القراءة.`,
    };
  }
  const actualSha256 = computeAssetHash(bytes);
  const actualSizeBytes = bytes.byteLength;
  if (
    expectedSizeBytes !== undefined &&
    actualSizeBytes !== expectedSizeBytes
  ) {
    return {
      ok: false,
      actualSha256,
      actualSizeBytes,
      reasonAr: `حجم الملف المقروء (${actualSizeBytes}) لا يطابق الحجم المتوقع (${expectedSizeBytes}).`,
    };
  }
  if (actualSha256.toLowerCase() !== expectedSha256.toLowerCase()) {
    return {
      ok: false,
      actualSha256,
      actualSizeBytes,
      reasonAr: 'فشل تطابق SHA-256 عند إعادة قراءة الأوزان من مخزن التخزين.',
    };
  }
  return { ok: true, actualSha256, actualSizeBytes };
}

/**
 * In-memory adapter strictly for unit tests (reports `durableExternal: false`).
 */
export class InMemoryArtifactStore implements ArtifactStorePort {
  public readonly storeId = 'in-memory';
  public readonly durableExternal = false;
  private readonly items = new Map<string, { data: Buffer; updatedAt: number }>();

  public async putBytes(logicalUri: string, content: Buffer): Promise<ArtifactObjectMeta> {
    const uri = validateLogicalArtifactUri(logicalUri);
    const copy = Buffer.from(content);
    const updatedAt = Date.now();
    this.items.set(uri, { data: copy, updatedAt });
    return {
      logicalUri: uri,
      sizeBytes: copy.byteLength,
      sha256: computeAssetHash(copy),
      updatedAt,
    };
  }

  public async getBytes(logicalUri: string): Promise<Buffer | null> {
    const uri = validateLogicalArtifactUri(logicalUri);
    const entry = this.items.get(uri);
    return entry ? Buffer.from(entry.data) : null;
  }

  public async head(logicalUri: string): Promise<ArtifactObjectMeta | null> {
    const uri = validateLogicalArtifactUri(logicalUri);
    const entry = this.items.get(uri);
    if (!entry) return null;
    return {
      logicalUri: uri,
      sizeBytes: entry.data.byteLength,
      sha256: computeAssetHash(entry.data),
      updatedAt: entry.updatedAt,
    };
  }

  public async delete(logicalUri: string): Promise<boolean> {
    const uri = validateLogicalArtifactUri(logicalUri);
    return this.items.delete(uri);
  }

  public async verifyReadBack(
    logicalUri: string,
    expectedSha256: string,
    expectedSizeBytes?: number
  ) {
    return performReadBackCheck(this, logicalUri, expectedSha256, expectedSizeBytes);
  }

  public async createPresignedUpload(
    _logicalUri: string,
    _options?: { contentType?: string; expiresInSeconds?: number }
  ): Promise<PresignedTransferTicket> {
    throw new DroeEngineError({
      code: 'MODEL_NOT_CONFIGURED',
      messageAr: 'التخزين بالذاكرة لا يدعم روابط الرفع الموقّعة (Presigned URLs). اربط مخزناً خارجياً (R2/S3/HF Hub).',
      messageEn: 'In-memory artifact store does not support presigned upload URLs.',
      retryable: false,
    });
  }

  public async createPresignedDownload(
    _logicalUri: string,
    _options?: { expiresInSeconds?: number }
  ): Promise<PresignedTransferTicket> {
    throw new DroeEngineError({
      code: 'MODEL_NOT_CONFIGURED',
      messageAr: 'التخزين بالذاكرة لا يدعم روابط التنزيل الموقّعة (Presigned URLs). اربط مخزناً خارجياً (R2/S3/HF Hub).',
      messageEn: 'In-memory artifact store does not support presigned download URLs.',
      retryable: false,
    });
  }
}

/**
 * Local disk adapter under `<dataDir>/selfdev/artifacts/`.
 * Reports `durableExternal: false` honestly because container disks (e.g. Render free)
 * can be ephemeral. Uses SHA-256 keyed filenames to prevent traversal issues.
 */
export class LocalDiskArtifactStore implements ArtifactStorePort {
  public readonly storeId = 'local-disk';
  public readonly durableExternal = false;
  private readonly rootDir: string;

  constructor(dataDir: string) {
    this.rootDir = path.resolve(dataDir, 'selfdev', 'artifacts');
  }

  private resolveObjectPath(logicalUri: string): string {
    const uri = validateLogicalArtifactUri(logicalUri);
    const key = crypto.createHash('sha256').update(uri).digest('hex');
    const resolved = path.resolve(this.rootDir, `${key}.blob`);
    if (!resolved.startsWith(this.rootDir + path.sep)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'مسار تخزين الأوزان تجاوز المجلد المسموح.',
        messageEn: 'Resolved artifact path escaped storage root.',
        retryable: false,
      });
    }
    return resolved;
  }

  public async putBytes(logicalUri: string, content: Buffer): Promise<ArtifactObjectMeta> {
    const uri = validateLogicalArtifactUri(logicalUri);
    const target = this.resolveObjectPath(uri);
    fs.mkdirSync(this.rootDir, { recursive: true, mode: 0o700 });
    const tmpPath = `${target}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmpPath, content, { mode: 0o600 });
      fs.renameSync(tmpPath, target);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
    const meta: ArtifactObjectMeta = {
      logicalUri: uri,
      sizeBytes: content.byteLength,
      sha256: computeAssetHash(content),
      updatedAt: Date.now(),
    };
    writeFileAtomic(`${target}.meta.json`, JSON.stringify(meta, null, 2));
    return meta;
  }

  public async getBytes(logicalUri: string): Promise<Buffer | null> {
    const target = this.resolveObjectPath(logicalUri);
    if (!fs.existsSync(target)) return null;
    return fs.readFileSync(target);
  }

  public async head(logicalUri: string): Promise<ArtifactObjectMeta | null> {
    const target = this.resolveObjectPath(logicalUri);
    const metaPath = `${target}.meta.json`;
    if (!fs.existsSync(target) || !fs.existsSync(metaPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(metaPath, 'utf8')) as ArtifactObjectMeta;
    } catch {
      return null;
    }
  }

  public async delete(logicalUri: string): Promise<boolean> {
    const target = this.resolveObjectPath(logicalUri);
    const metaPath = `${target}.meta.json`;
    let removed = false;
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
      removed = true;
    }
    if (fs.existsSync(metaPath)) {
      fs.unlinkSync(metaPath);
    }
    return removed;
  }

  public async verifyReadBack(
    logicalUri: string,
    expectedSha256: string,
    expectedSizeBytes?: number
  ) {
    return performReadBackCheck(this, logicalUri, expectedSha256, expectedSizeBytes);
  }

  public async createPresignedUpload(
    _logicalUri: string,
    _options?: { contentType?: string; expiresInSeconds?: number }
  ): Promise<PresignedTransferTicket> {
    throw new DroeEngineError({
      code: 'MODEL_NOT_CONFIGURED',
      messageAr: 'القرص المحلي لا يدعم Presigned URLs. اربط مخزناً خارجياً دائماً (Cloudflare R2 أو S3 أو HF Hub) لنقل الأوزان الكبيرة دون استنزاف ذاكرة الخادم.',
      messageEn: 'Local disk store cannot issue presigned upload URLs; configure external object storage.',
      retryable: false,
    });
  }

  public async createPresignedDownload(
    _logicalUri: string,
    _options?: { expiresInSeconds?: number }
  ): Promise<PresignedTransferTicket> {
    throw new DroeEngineError({
      code: 'MODEL_NOT_CONFIGURED',
      messageAr: 'القرص المحلي لا يدعم Presigned URLs. اربط مخزناً خارجياً دائماً (Cloudflare R2 أو S3 أو HF Hub).',
      messageEn: 'Local disk store cannot issue presigned download URLs; configure external object storage.',
      retryable: false,
    });
  }
}

/**
 * Honest placeholder for external object/hub storage (S3 / Cloudflare R2 / HF Hub)
 * until credentials and endpoints are explicitly configured via server environment vars.
 */
export class UnconfiguredExternalArtifactStore implements ArtifactStorePort {
  public readonly storeId = 'unconfigured-external';
  public readonly durableExternal = false;

  private fail(): never {
    throw new DroeEngineError({
      code: 'MODEL_NOT_CONFIGURED',
      messageAr: 'لم يتم ربط مخزن أوزان خارجي دائم بعد (DROE_SELFDEV_ARTIFACT_STORE).',
      messageEn: 'No external durable artifact store is configured yet.',
      retryable: false,
    });
  }

  public async putBytes(_logicalUri: string, _content: Buffer): Promise<ArtifactObjectMeta> { return this.fail(); }
  public async getBytes(_logicalUri: string): Promise<Buffer | null> { return this.fail(); }
  public async head(_logicalUri: string): Promise<ArtifactObjectMeta | null> { return this.fail(); }
  public async delete(_logicalUri: string): Promise<boolean> { return this.fail(); }
  public async verifyReadBack(
    _logicalUri: string,
    _expectedSha256: string,
    _expectedSizeBytes?: number
  ) {
    return {
      ok: false,
      reasonAr: 'مخزن الأوزان الخارجي الدائم غير مضبوط بعد.',
    };
  }
  public async createPresignedUpload(
    _logicalUri: string,
    _options?: { contentType?: string; expiresInSeconds?: number }
  ): Promise<PresignedTransferTicket> { return this.fail(); }
  public async createPresignedDownload(
    _logicalUri: string,
    _options?: { expiresInSeconds?: number }
  ): Promise<PresignedTransferTicket> { return this.fail(); }
}
