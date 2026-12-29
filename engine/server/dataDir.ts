import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface ResolvedDataDir {
  path: string;
  source: 'env' | 'default';
  envVarName: 'DROE_DATA_DIR';
}

export interface DataDirVerificationResult {
  ok: boolean;
  exists: boolean;
  isDirectory: boolean;
  readable: boolean;
  writable: boolean;
  selfCheckPassed: boolean;
  durabilityVerified: false;
  errorAr?: string;
  errorEn?: string;
}

const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F]/;

/**
 * Resolves the server data directory from DROE_DATA_DIR when explicitly set,
 * falling back to `<defaultBaseDir>/.droe-data` to preserve full backwards compatibility.
 * Never moves or deletes existing files automatically when changed.
 */
export function resolveDroeDataDir(options: {
  envValue?: string;
  defaultBaseDir?: string;
}): ResolvedDataDir {
  const defaultBase = options.defaultBaseDir
    ? path.resolve(options.defaultBaseDir)
    : process.cwd();
  const rawEnv = typeof options.envValue === 'string' ? options.envValue.trim() : '';

  if (!rawEnv) {
    return {
      path: path.resolve(defaultBase, '.droe-data'),
      source: 'default',
      envVarName: 'DROE_DATA_DIR',
    };
  }

  if (CONTROL_CHARS_REGEX.test(rawEnv) || rawEnv.includes('\0')) {
    throw new Error('DROE_DATA_DIR contains disallowed control or null characters.');
  }

  const resolved = path.isAbsolute(rawEnv)
    ? path.resolve(rawEnv)
    : path.resolve(defaultBase, rawEnv);

  return {
    path: resolved,
    source: 'env',
    envVarName: 'DROE_DATA_DIR',
  };
}

/**
 * Ensures the target data directory exists (0o700), verifies it is a directory,
 * checks read/write access permissions, and performs a safe self-cleaning atomic
 * write/read/unlink probe without touching any existing data files.
 */
export function verifyDroeDataDir(dirPath: string): DataDirVerificationResult {
  const resolved = path.resolve(dirPath);
  let probePath: string | null = null;

  try {
    if (!fs.existsSync(resolved)) {
      fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
    }

    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      return {
        ok: false,
        exists: true,
        isDirectory: false,
        readable: false,
        writable: false,
        selfCheckPassed: false,
        durabilityVerified: false,
        errorAr: 'مسار تخزين بيانات الخادم يشير إلى ملف وليس مجلداً.',
        errorEn: 'Configured data directory path points to a file, not a directory.',
      };
    }

    let readable = false;
    let writable = false;
    try {
      fs.accessSync(resolved, fs.constants.R_OK);
      readable = true;
    } catch {
      readable = false;
    }
    try {
      fs.accessSync(resolved, fs.constants.W_OK);
      writable = true;
    } catch {
      writable = false;
    }

    if (!readable || !writable) {
      return {
        ok: false,
        exists: true,
        isDirectory: true,
        readable,
        writable,
        selfCheckPassed: false,
        durabilityVerified: false,
        errorAr: 'صلاحيات القراءة أو الكتابة غير متوفرة لمجلد تخزين بيانات الخادم.',
        errorEn: 'Data directory lacks read or write permissions.',
      };
    }

    const nonce = crypto.randomBytes(8).toString('hex');
    probePath = path.resolve(resolved, `.droe-rw-probe-${nonce}.tmp`);
    if (!probePath.startsWith(resolved + path.sep)) {
      throw new Error('Probe path escaped configured data directory.');
    }

    fs.writeFileSync(probePath, nonce, { encoding: 'utf8', mode: 0o600 });
    const readBack = fs.readFileSync(probePath, 'utf8');
    fs.unlinkSync(probePath);
    probePath = null;

    if (readBack !== nonce) {
      return {
        ok: false,
        exists: true,
        isDirectory: true,
        readable,
        writable,
        selfCheckPassed: false,
        durabilityVerified: false,
        errorAr: 'فشل فحص تطابق القراءة والكتابة داخل مجلد التخزين.',
        errorEn: 'Data directory read/write integrity check mismatch.',
      };
    }

    return {
      ok: true,
      exists: true,
      isDirectory: true,
      readable: true,
      writable: true,
      selfCheckPassed: true,
      durabilityVerified: false,
    };
  } catch {
    return {
      ok: false,
      exists: fs.existsSync(resolved),
      isDirectory: false,
      readable: false,
      writable: false,
      selfCheckPassed: false,
      durabilityVerified: false,
      errorAr: 'تعذر الوصول إلى مجلد تخزين بيانات الخادم أو التحقق من صلاحياته.',
      errorEn: 'Unable to access or verify the configured data directory.',
    };
  } finally {
    if (probePath) {
      try {
        fs.unlinkSync(probePath);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

/**
 * Atomically writes UTF-8 content to target file inside its parent directory
 * using a unique temp file + rename, cleaning up the temp file on error.
 */
export function writeFileAtomic(filePath: string, content: string): void {
  const resolvedFile = path.resolve(filePath);
  const dir = path.dirname(resolvedFile);
  if (!resolvedFile.startsWith(dir + path.sep)) {
    throw new Error('Invalid atomic write target path.');
  }

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${resolvedFile}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, resolvedFile);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Ignore temp cleanup failure
    }
    throw err;
  }
}
