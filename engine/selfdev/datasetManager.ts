import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import { writeFileAtomic } from '../server/dataDir.ts';
import {
  assertLicenseAllowed,
  checkDatasetLicense,
  type LicensePolicyOptions,
} from './licensePolicy.ts';
import { assertSafeSelfDevId } from './modelRegistry.ts';
import type { DatasetRecord, LicenseMetadata } from './types.ts';

const FORBIDDEN_DATASET_EXTENSIONS = new Set([
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bat',
  '.cmd',
  '.ps1',
  '.sh',
  '.bash',
  '.zsh',
  '.msi',
  '.elf',
  '.app',
  '.com',
  '.scr',
  '.jar',
  '.pkl',
  '.pickle',
  '.pt',
  '.pth',
  '.bin',
  '.env',
]);

const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB streaming cap
const DEFAULT_ARCHIVE_LIMITS = {
  maxEntries: 1000,
  maxSingleFileBytes: 2 * 1024 * 1024 * 1024, // 2 GB
  maxTotalUncompressedBytes: 5 * 1024 * 1024 * 1024, // 5 GB
  maxCompressionRatio: 100,
};

export interface ArchiveSafetyLimits {
  maxEntries?: number;
  maxSingleFileBytes?: number;
  maxTotalUncompressedBytes?: number;
  maxCompressionRatio?: number;
}

export interface ArchiveEntryDescriptor {
  entryName: string;
  compressedSizeBytes: number;
  uncompressedSizeBytes: number;
  isSymlink?: boolean;
  isDirectory?: boolean;
}

export interface VersionedDatasetRecord extends DatasetRecord {
  version: string;
  parentDatasetId?: string;
  originalFilename: string;
}

interface DatasetRegistrySnapshot {
  schemaVersion: 1;
  datasets: VersionedDatasetRecord[];
  updatedAt: number;
}

export interface ImportDatasetStreamInput {
  datasetId: string;
  projectId: string;
  name: string;
  version: string;
  parentDatasetId?: string;
  sourceFilePath: string;
  languages: string[];
  sourceDescription: string;
  containsClosedApiOutputs: boolean;
  license: LicenseMetadata;
  licensePolicy?: LicensePolicyOptions;
  maxFileSizeBytes?: number;
}

export interface DatasetIntegrityResult {
  ok: boolean;
  datasetId: string;
  expectedSha256: string;
  actualSha256?: string;
  expectedSizeBytes: number;
  actualSizeBytes?: number;
  reasonAr?: string;
}

function isDangerousExtension(filename: string): string | null {
  const base = path.basename(filename).toLowerCase();
  if (base === '.env' || base.startsWith('.env.')) {
    return '.env';
  }
  const ext = path.extname(base);
  if (FORBIDDEN_DATASET_EXTENSIONS.has(ext)) {
    return ext;
  }
  return null;
}

function hasExecutableMagicBytes(header: Buffer): string | null {
  if (header.byteLength >= 4) {
    // ELF executable/shared object
    if (header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46) {
      return 'ELF';
    }
    // Mach-O 32/64 & universal binaries
    const magic = header.readUInt32BE(0);
    if (
      magic === 0xfeedface ||
      magic === 0xfeedfacf ||
      magic === 0xcefaedfe ||
      magic === 0xcffaedfe ||
      magic === 0xcafebabe
    ) {
      return 'Mach-O';
    }
  }
  if (header.byteLength >= 2) {
    // Windows PE / MZ executable
    if (header[0] === 0x4d && header[1] === 0x5a) {
      return 'PE/MZ';
    }
    // Unix script shebang (#!)
    if (header[0] === 0x23 && header[1] === 0x21) {
      return 'shebang-script';
    }
  }
  return null;
}

/**
 * Validates a relative archive entry name against Path Traversal, absolute paths,
 * drive letters, null bytes, URL schemes, and dangerous executable extensions.
 */
export function assertSafeArchiveEntryPath(entryName: string): string {
  const raw = String(entryName ?? '');
  if (!raw || raw.includes('\0') || raw.includes('\\')) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: `مسار ملف غير آمن داخل الأرشيف: ${raw}`,
      messageEn: `Unsafe archive entry path: ${raw}`,
      retryable: false,
    });
  }
  if (
    raw.startsWith('/') ||
    /^[a-zA-Z]:/.test(raw) ||
    /^[a-zA-Z]+:\/\//.test(raw)
  ) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: `تم رفض مسار مطلق داخل الأرشيف (Path Traversal): ${raw}`,
      messageEn: `Absolute path rejected in archive entry: ${raw}`,
      retryable: false,
    });
  }
  const normalized = path.posix.normalize(raw);
  if (
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.includes('/../') ||
    raw.split('/').includes('..')
  ) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: `تم رفض محاولة اجتياز المسار (Path Traversal) داخل الأرشيف: ${raw}`,
      messageEn: `Path traversal rejected in archive entry: ${raw}`,
      retryable: false,
    });
  }
  const badExt = isDangerousExtension(normalized);
  if (badExt) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: `تم رفض ملف خطير أو تنفيذي (${badExt}) داخل الأرشيف: ${raw}`,
      messageEn: `Dangerous file extension (${badExt}) rejected in archive: ${raw}`,
      retryable: false,
    });
  }
  return normalized;
}

/**
 * Validates archive entry metadata against Path Traversal, symlinks, dangerous
 * executables, and Zip Bomb expansion ratios BEFORE extracting any bytes.
 */
export function validateArchiveSafetyEntries(
  entries: ArchiveEntryDescriptor[],
  limits: ArchiveSafetyLimits = {}
): { ok: true; totalUncompressedBytes: number; entryCount: number } {
  const maxEntries = limits.maxEntries ?? DEFAULT_ARCHIVE_LIMITS.maxEntries;
  const maxSingle = limits.maxSingleFileBytes ?? DEFAULT_ARCHIVE_LIMITS.maxSingleFileBytes;
  const maxTotal =
    limits.maxTotalUncompressedBytes ?? DEFAULT_ARCHIVE_LIMITS.maxTotalUncompressedBytes;
  const maxRatio = limits.maxCompressionRatio ?? DEFAULT_ARCHIVE_LIMITS.maxCompressionRatio;

  if (entries.length > maxEntries) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: `تم رفض الأرشيف (حماية Zip Bomb): عدد الملفات (${entries.length}) يتجاوز الحد (${maxEntries}).`,
      messageEn: `Archive rejected: entry count ${entries.length} exceeds limit ${maxEntries}.`,
      retryable: false,
    });
  }

  let totalUncompressedBytes = 0;

  for (const entry of entries) {
    assertSafeArchiveEntryPath(entry.entryName);
    if (entry.isSymlink) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `تم رفض رابط رمزي (Symlink) غير آمن داخل الأرشيف: ${entry.entryName}`,
        messageEn: `Unsafe symlink rejected in archive: ${entry.entryName}`,
        retryable: false,
      });
    }
    if (entry.isDirectory) {
      continue;
    }
    if (
      !Number.isFinite(entry.uncompressedSizeBytes) ||
      entry.uncompressedSizeBytes < 0 ||
      !Number.isFinite(entry.compressedSizeBytes) ||
      entry.compressedSizeBytes < 0
    ) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `بيانات حجم غير صالحة داخل الأرشيف للملف: ${entry.entryName}`,
        messageEn: `Invalid size metadata in archive entry: ${entry.entryName}`,
        retryable: false,
      });
    }
    if (entry.uncompressedSizeBytes > maxSingle) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `تم رفض الأرشيف (حماية Zip Bomb): حجم الملف (${entry.entryName}) بعد الفك يتجاوز الحد المسموح.`,
        messageEn: `Archive rejected: uncompressed file ${entry.entryName} exceeds single-file cap.`,
        retryable: false,
      });
    }

    if (entry.uncompressedSizeBytes > 0) {
      if (entry.compressedSizeBytes === 0) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: `تم رفض الأرشيف (حماية Zip Bomb): نسبة ضغط مريبة للملف (${entry.entryName}).`,
          messageEn: `Archive rejected: zero compressed size for non-empty entry ${entry.entryName}.`,
          retryable: false,
        });
      }
      const ratio = entry.uncompressedSizeBytes / entry.compressedSizeBytes;
      if (ratio > maxRatio) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: `تم رفض الأرشيف (حماية Zip Bomb): نسبة فك الضغط (${ratio.toFixed(1)}x) للملف (${entry.entryName}) تتجاوز الحد (${maxRatio}x).`,
          messageEn: `Archive rejected: compression ratio ${ratio.toFixed(1)}x exceeds limit ${maxRatio}x.`,
          retryable: false,
        });
      }
    }

    totalUncompressedBytes += entry.uncompressedSizeBytes;
    if (totalUncompressedBytes > maxTotal) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `تم رفض الأرشيف (حماية Zip Bomb): إجمالي الحجم بعد الفك يتجاوز الحد الآمن.`,
        messageEn: `Archive rejected: total uncompressed size exceeds safe cap.`,
        retryable: false,
      });
    }
  }

  return { ok: true, totalUncompressedBytes, entryCount: entries.length };
}

/**
 * Pure Node zero-dependency ZIP Central Directory inspector.
 * Reads entry headers, compression ratios, and Unix symlink flags BEFORE any inflation.
 */
export function inspectZipCentralDirectory(
  zipFilePath: string,
  limits: ArchiveSafetyLimits = {}
): { ok: true; entries: ArchiveEntryDescriptor[]; totalUncompressedBytes: number } {
  const stat = fs.lstatSync(zipFilePath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: 'تم رفض ملف ZIP لأنه رابط رمزي أو ليس ملفاً عادياً.',
      messageEn: 'ZIP path rejected: symlink or non-regular file.',
      retryable: false,
    });
  }

  const fileSize = stat.size;
  if (fileSize < 22) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: 'ملف الأرشيف ZIP غير صالح أو تالف.',
      messageEn: 'Invalid or truncated ZIP archive.',
      retryable: false,
    });
  }

  const fd = fs.openSync(zipFilePath, 'r');
  try {
    const tailLen = Math.min(fileSize, 65557);
    const tailOffset = fileSize - tailLen;
    const tailBuf = Buffer.alloc(tailLen);
    fs.readSync(fd, tailBuf, 0, tailLen, tailOffset);

    let eocdPos = -1;
    for (let i = tailLen - 22; i >= 0; i -= 1) {
      if (tailBuf.readUInt32LE(i) === 0x06054b50) {
        eocdPos = i;
        break;
      }
    }
    if (eocdPos === -1) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'تعذر العثور على دليل ZIP المركزي (EOCD).',
        messageEn: 'ZIP End of Central Directory record not found.',
        retryable: false,
      });
    }

    const totalEntries = tailBuf.readUInt16LE(eocdPos + 10);
    const cdSize = tailBuf.readUInt32LE(eocdPos + 12);
    const cdOffset = tailBuf.readUInt32LE(eocdPos + 16);

    const maxEntries = limits.maxEntries ?? DEFAULT_ARCHIVE_LIMITS.maxEntries;
    if (totalEntries > maxEntries) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `تم رفض ملف ZIP (حماية Zip Bomb): عدد الملفات (${totalEntries}) يتجاوز الحد (${maxEntries}).`,
        messageEn: `ZIP rejected: entry count ${totalEntries} exceeds limit ${maxEntries}.`,
        retryable: false,
      });
    }

    if (cdOffset + cdSize > fileSize || cdSize > 16 * 1024 * 1024) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'بنية دليل ZIP المركزي غير صالحة.',
        messageEn: 'Invalid ZIP central directory bounds.',
        retryable: false,
      });
    }

    const cdBuf = Buffer.alloc(cdSize);
    fs.readSync(fd, cdBuf, 0, cdSize, cdOffset);

    const entries: ArchiveEntryDescriptor[] = [];
    let offset = 0;
    for (let idx = 0; idx < totalEntries; idx += 1) {
      if (offset + 46 > cdBuf.byteLength || cdBuf.readUInt32LE(offset) !== 0x02014b50) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'إدخال تالف داخل دليل ZIP المركزي.',
          messageEn: 'Corrupt ZIP central directory entry.',
          retryable: false,
        });
      }
      const compressedSizeBytes = cdBuf.readUInt32LE(offset + 20);
      const uncompressedSizeBytes = cdBuf.readUInt32LE(offset + 24);
      const fileNameLen = cdBuf.readUInt16LE(offset + 28);
      const extraLen = cdBuf.readUInt16LE(offset + 30);
      const commentLen = cdBuf.readUInt16LE(offset + 32);
      const externalAttrs = cdBuf.readUInt32LE(offset + 38);
      const versionMadeBy = cdBuf.readUInt16LE(offset + 4);
      const nameEnd = offset + 46 + fileNameLen;
      if (nameEnd > cdBuf.byteLength) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: 'اسم ملف مبتور داخل دليل ZIP المركزي.',
          messageEn: 'Truncated filename in ZIP central directory.',
          retryable: false,
        });
      }
      const entryName = cdBuf.subarray(offset + 46, nameEnd).toString('utf8');
      const unixMode = (externalAttrs >>> 16) & 0o170000;
      const isUnix = (versionMadeBy >>> 8) === 3;
      const isSymlink = isUnix && unixMode === 0o120000;
      const isDirectory = entryName.endsWith('/') || (isUnix && unixMode === 0o040000);

      entries.push({
        entryName,
        compressedSizeBytes,
        uncompressedSizeBytes,
        isSymlink,
        isDirectory,
      });
      offset = nameEnd + extraLen + commentLen;
    }

    const validation = validateArchiveSafetyEntries(entries, limits);
    return {
      ok: true,
      entries,
      totalUncompressedBytes: validation.totalUncompressedBytes,
    };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Streams a file incrementally to compute SHA-256, byte count, and line count
 * without loading the entire file into Node.js RAM.
 */
async function streamCopyAndHash(
  sourcePath: string,
  destPath: string | null,
  maxBytes: number
): Promise<{ sha256: string; sizeBytes: number; recordCount: number }> {
  const hash = crypto.createHash('sha256');
  let sizeBytes = 0;
  let newlineCount = 0;
  let sawAnyBytes = false;
  let lastByte = 0;
  let firstHeader: Buffer | null = null;

  const reader = fs.createReadStream(sourcePath, { highWaterMark: 64 * 1024 });
  const writer = destPath
    ? fs.createWriteStream(destPath, { mode: 0o600 })
    : null;

  try {
    if (writer) {
      await pipeline(
        reader,
        async function* (source) {
          for await (const rawChunk of source) {
            const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
            if (!firstHeader) {
              firstHeader = chunk.subarray(0, 8);
              const execType = hasExecutableMagicBytes(firstHeader);
              if (execType) {
                throw new DroeEngineError({
                  code: 'INVALID_INPUT',
                  messageAr: `تم رفض الملف أمنياً لاحتوائه على ترويسة ملف تنفيذي أو سكربت (${execType}).`,
                  messageEn: `Dataset file rejected: executable/script header detected (${execType}).`,
                  retryable: false,
                });
              }
            }
            sizeBytes += chunk.byteLength;
            if (sizeBytes > maxBytes) {
              throw new DroeEngineError({
                code: 'INVALID_INPUT',
                messageAr: 'حجم ملف البيانات تجاوز الحد الأقصى المسموح أثناء البث.',
                messageEn: 'Dataset file exceeded configured streaming size cap.',
                retryable: false,
              });
            }
            hash.update(chunk);
            if (chunk.byteLength > 0) {
              sawAnyBytes = true;
              lastByte = chunk[chunk.byteLength - 1];
              for (let i = 0; i < chunk.byteLength; i += 1) {
                if (chunk[i] === 0x0a) newlineCount += 1;
              }
            }
            yield chunk;
          }
        },
        writer
      );
    } else {
      for await (const rawChunk of reader) {
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        sizeBytes += chunk.byteLength;
        if (sizeBytes > maxBytes) {
          throw new DroeEngineError({
            code: 'INVALID_INPUT',
            messageAr: 'حجم ملف البيانات تجاوز الحد الأقصى المسموح.',
            messageEn: 'Dataset file exceeded configured streaming size cap.',
            retryable: false,
          });
        }
        hash.update(chunk);
        if (chunk.byteLength > 0) {
          sawAnyBytes = true;
          lastByte = chunk[chunk.byteLength - 1];
          for (let i = 0; i < chunk.byteLength; i += 1) {
            if (chunk[i] === 0x0a) newlineCount += 1;
          }
        }
      }
    }
  } catch (err) {
    if (destPath && fs.existsSync(destPath)) {
      try {
        fs.unlinkSync(destPath);
      } catch {
        // Ignore cleanup failure
      }
    }
    throw err;
  }

  const recordCount = !sawAnyBytes ? 0 : newlineCount + (lastByte === 0x0a ? 0 : 1);
  return {
    sha256: hash.digest('hex'),
    sizeBytes,
    recordCount,
  };
}

/**
 * Versioned, license-enforced Dataset Manager for DROE Self-Development.
 * Uses streaming SHA-256 hashing and confined storage so large datasets do not
 * exhaust server RAM, and blocks symlinks, executables, traversal, and Zip Bombs.
 */
export class DatasetManager {
  private readonly baseDir: string;
  private readonly filesDir: string;
  private readonly registryPath: string;
  private readonly datasets = new Map<string, VersionedDatasetRecord>();

  constructor(dataDir: string) {
    this.baseDir = path.resolve(dataDir, 'selfdev', 'datasets');
    this.filesDir = path.resolve(this.baseDir, 'files');
    this.registryPath = path.resolve(this.baseDir, 'datasets.json');
    if (
      !this.filesDir.startsWith(this.baseDir + path.sep) ||
      !this.registryPath.startsWith(this.baseDir + path.sep)
    ) {
      throw new Error('DatasetManager path escaped base directory.');
    }
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!fs.existsSync(this.registryPath)) {
      return;
    }
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.registryPath, 'utf8')
      ) as Partial<DatasetRegistrySnapshot>;
      if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.datasets)) {
        return;
      }
      for (const rec of parsed.datasets) {
        if (rec && typeof rec.datasetId === 'string') {
          this.datasets.set(rec.datasetId, rec);
        }
      }
    } catch {
      // Start clean instead of crashing host startup
    }
  }

  private persist(): void {
    fs.mkdirSync(this.baseDir, { recursive: true, mode: 0o700 });
    const snapshot: DatasetRegistrySnapshot = {
      schemaVersion: 1,
      datasets: Array.from(this.datasets.values()),
      updatedAt: Date.now(),
    };
    writeFileAtomic(this.registryPath, JSON.stringify(snapshot, null, 2));
  }

  private resolveStoredFilePath(sha256: string): string {
    if (!/^[a-f0-9]{64}$/i.test(sha256)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'قيمة SHA-256 لملف البيانات غير صالحة.',
        messageEn: 'Invalid dataset SHA-256 hex digest.',
        retryable: false,
      });
    }
    const target = path.resolve(this.filesDir, `${sha256.toLowerCase()}.data`);
    if (!target.startsWith(this.filesDir + path.sep)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'مسار ملف البيانات تجاوز المجلد المسموح.',
        messageEn: 'Resolved dataset file path escaped storage directory.',
        retryable: false,
      });
    }
    return target;
  }

  public getDataset(datasetId: string): VersionedDatasetRecord | null {
    const found = this.datasets.get(datasetId);
    return found ? { ...found } : null;
  }

  public listDatasets(projectId?: string): VersionedDatasetRecord[] {
    return Array.from(this.datasets.values())
      .filter((d) => !projectId || d.projectId === projectId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((d) => ({ ...d }));
  }

  /**
   * Imports a dataset file via streaming copy + incremental SHA-256 hashing.
   * Rejects symlinks, executables, closed-API outputs (by default), and invalid licenses.
   */
  public async importDatasetFileStream(
    input: ImportDatasetStreamInput
  ): Promise<VersionedDatasetRecord> {
    const datasetId = assertSafeSelfDevId(input.datasetId, 'datasetId');
    const projectId = assertSafeSelfDevId(input.projectId, 'projectId');
    const version = input.version.trim();
    if (!/^[a-zA-Z0-9._-]{1,32}$/.test(version) || version.includes('..')) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'صيغة رقم إصدار مجموعة البيانات غير صالحة.',
        messageEn: 'Invalid dataset version label.',
        retryable: false,
      });
    }

    if (this.datasets.has(datasetId)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `مجموعة البيانات (${datasetId}) مسجلة مسبقاً؛ أنشئ إصداراً جديداً للحفاظ على التاريخ.`,
        messageEn: `Dataset "${datasetId}" already exists; versions are immutable.`,
        retryable: false,
      });
    }

    if (input.parentDatasetId) {
      const parent = this.datasets.get(input.parentDatasetId);
      if (!parent) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: `إصدار مجموعة البيانات الأب (${input.parentDatasetId}) غير موجود.`,
          messageEn: `Parent dataset "${input.parentDatasetId}" not found.`,
          retryable: false,
        });
      }
    }

    // Mandatory license enforcement BEFORE touching/storing bytes
    const licenseCheck = checkDatasetLicense(
      {
        name: input.name,
        license: input.license,
        containsClosedApiOutputs: input.containsClosedApiOutputs,
      },
      input.licensePolicy
    );
    assertLicenseAllowed(licenseCheck);

    // Reject symlinks and non-regular files (directories, FIFOs, devices)
    const sourcePath = path.resolve(input.sourceFilePath);
    const stat = fs.lstatSync(sourcePath);
    if (stat.isSymbolicLink()) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'تم رفض استيراد رابط رمزي (Symlink) غير آمن.',
        messageEn: 'Importing symlinks as datasets is forbidden.',
        retryable: false,
      });
    }
    if (!stat.isFile()) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'يجب أن يكون مصدر مجموعة البيانات ملفاً عادياً.',
        messageEn: 'Dataset source path must be a regular file.',
        retryable: false,
      });
    }

    const originalFilename = path.basename(sourcePath);
    const badExt = isDangerousExtension(originalFilename);
    if (badExt) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `تم رفض ملف خطير أو تنفيذي (${badExt}) كمصدر لبيانات التدريب.`,
        messageEn: `Dangerous file extension (${badExt}) rejected for dataset import.`,
        retryable: false,
      });
    }

    const maxBytes = input.maxFileSizeBytes ?? DEFAULT_MAX_FILE_BYTES;
    if (stat.size > maxBytes) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'حجم ملف البيانات يتجاوز الحد الأقصى المسموح.',
        messageEn: 'Dataset file exceeds maximum allowed size.',
        retryable: false,
      });
    }

    fs.mkdirSync(this.filesDir, { recursive: true, mode: 0o700 });
    const tmpDest = path.resolve(
      this.filesDir,
      `tmp_${crypto.randomBytes(8).toString('hex')}.part`
    );
    if (!tmpDest.startsWith(this.filesDir + path.sep)) {
      throw new Error('Temp dataset file escaped storage directory.');
    }

    const streamed = await streamCopyAndHash(sourcePath, tmpDest, maxBytes);
    const finalPath = this.resolveStoredFilePath(streamed.sha256);

    if (fs.existsSync(finalPath)) {
      // Content-addressed dedup: remove temp file cleanly
      fs.unlinkSync(tmpDest);
    } else {
      fs.renameSync(tmpDest, finalPath);
    }

    const record: VersionedDatasetRecord = {
      datasetId,
      projectId,
      name: input.name.trim(),
      version,
      ...(input.parentDatasetId ? { parentDatasetId: input.parentDatasetId } : {}),
      originalFilename,
      logicalUri: `droe://datasets/${projectId}/${datasetId}/${version}`,
      sha256: streamed.sha256,
      sizeBytes: streamed.sizeBytes,
      recordCount: streamed.recordCount,
      languages: [...input.languages],
      sourceDescription: input.sourceDescription.trim(),
      containsClosedApiOutputs: input.containsClosedApiOutputs,
      license: { ...input.license },
      createdAt: Date.now(),
    };

    this.datasets.set(datasetId, record);
    this.persist();
    return { ...record };
  }

  /**
   * Streams the stored dataset file back to recompute SHA-256 and detect tampering or loss.
   */
  public async verifyDatasetIntegrity(
    datasetId: string
  ): Promise<DatasetIntegrityResult> {
    const rec = this.datasets.get(datasetId);
    if (!rec) {
      return {
        ok: false,
        datasetId,
        expectedSha256: '',
        expectedSizeBytes: 0,
        reasonAr: `مجموعة البيانات (${datasetId}) غير مسجلة.`,
      };
    }

    const storedPath = this.resolveStoredFilePath(rec.sha256);
    if (!fs.existsSync(storedPath)) {
      return {
        ok: false,
        datasetId,
        expectedSha256: rec.sha256,
        expectedSizeBytes: rec.sizeBytes,
        reasonAr: 'ملف مجموعة البيانات مفقود من مخزن البيانات.',
      };
    }

    const stat = fs.lstatSync(storedPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return {
        ok: false,
        datasetId,
        expectedSha256: rec.sha256,
        expectedSizeBytes: rec.sizeBytes,
        reasonAr: 'تم رصد استبدال غير آمن لملف البيانات (symlink أو ملف غير عادي).',
      };
    }

    const streamed = await streamCopyAndHash(storedPath, null, DEFAULT_MAX_FILE_BYTES);
    if (streamed.sizeBytes !== rec.sizeBytes) {
      return {
        ok: false,
        datasetId,
        expectedSha256: rec.sha256,
        actualSha256: streamed.sha256,
        expectedSizeBytes: rec.sizeBytes,
        actualSizeBytes: streamed.sizeBytes,
        reasonAr: 'عدم تطابق حجم ملف البيانات مع السجل الموثق.',
      };
    }
    if (streamed.sha256.toLowerCase() !== rec.sha256.toLowerCase()) {
      return {
        ok: false,
        datasetId,
        expectedSha256: rec.sha256,
        actualSha256: streamed.sha256,
        expectedSizeBytes: rec.sizeBytes,
        actualSizeBytes: streamed.sizeBytes,
        reasonAr: 'فشل تحقق SHA-256 لمجموعة البيانات؛ قد يكون الملف تالفاً أو معدّلاً.',
      };
    }
    return {
      ok: true,
      datasetId,
      expectedSha256: rec.sha256,
      actualSha256: streamed.sha256,
      expectedSizeBytes: rec.sizeBytes,
      actualSizeBytes: streamed.sizeBytes,
    };
  }

  /**
   * Enforces BOTH license compatibility AND streaming SHA-256 integrity before training.
   */
  public async assertDatasetUsableForTraining(
    datasetId: string,
    policy?: LicensePolicyOptions
  ): Promise<VersionedDatasetRecord> {
    const rec = this.datasets.get(datasetId);
    if (!rec) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: `مجموعة البيانات (${datasetId}) غير موجودة.`,
        messageEn: `Dataset "${datasetId}" not found.`,
        retryable: false,
      });
    }

    assertLicenseAllowed(checkDatasetLicense(rec, policy));

    const integrity = await this.verifyDatasetIntegrity(datasetId);
    if (!integrity.ok) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: integrity.reasonAr ?? 'فشل تحقق سلامة مجموعة البيانات.',
        messageEn: `Dataset integrity check failed for "${datasetId}".`,
        retryable: false,
      });
    }

    return { ...rec };
  }

  /**
   * Exports a verified dataset via streaming copy alongside `dataset-manifest.json`
   * and `NOTICE.txt` into a confined directory.
   */
  public async exportDatasetStream(
    datasetId: string,
    targetDir: string,
    policy?: LicensePolicyOptions
  ): Promise<{
    dataFilePath: string;
    manifestPath: string;
    noticePath: string;
  }> {
    const rec = await this.assertDatasetUsableForTraining(datasetId, policy);
    const safeTargetDir = path.resolve(targetDir);
    fs.mkdirSync(safeTargetDir, { recursive: true, mode: 0o700 });

    const safeFileName = path.basename(rec.originalFilename).replace(/[^a-zA-Z0-9._-]/g, '_');
    const dataFilePath = path.resolve(safeTargetDir, safeFileName);
    const manifestPath = path.resolve(safeTargetDir, 'dataset-manifest.json');
    const noticePath = path.resolve(safeTargetDir, 'NOTICE.txt');

    if (
      !dataFilePath.startsWith(safeTargetDir + path.sep) ||
      !manifestPath.startsWith(safeTargetDir + path.sep) ||
      !noticePath.startsWith(safeTargetDir + path.sep)
    ) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'مسار تصدير مجموعة البيانات تجاوز المجلد المسموح.',
        messageEn: 'Dataset export path escaped target directory.',
        retryable: false,
      });
    }

    const storedPath = this.resolveStoredFilePath(rec.sha256);
    await pipeline(
      fs.createReadStream(storedPath, { highWaterMark: 64 * 1024 }),
      fs.createWriteStream(dataFilePath, { mode: 0o600 })
    );

    const manifestPayload = {
      schemaVersion: 1,
      ...rec,
      exportedFileName: safeFileName,
      exportedAt: Date.now(),
    };
    writeFileAtomic(manifestPath, JSON.stringify(manifestPayload, null, 2));

    const noticeText = [
      `DROE Dataset Notice`,
      `Dataset: ${rec.name} (${rec.datasetId} @ ${rec.version})`,
      `SHA-256: ${rec.sha256}`,
      `SPDX License: ${rec.license.spdxId}`,
      `Source: ${rec.license.sourceUrl}`,
      `Commercial Use Allowed: ${rec.license.commercialUseAllowed ? 'yes' : 'no'}`,
      `Redistribution Allowed: ${rec.license.redistributionAllowed ? 'yes' : 'no'}`,
      `Attribution Required: ${rec.license.attributionRequired ? 'yes' : 'no'}`,
    ].join('\n');
    writeFileAtomic(noticePath, noticeText);

    return { dataFilePath, manifestPath, noticePath };
  }
}
