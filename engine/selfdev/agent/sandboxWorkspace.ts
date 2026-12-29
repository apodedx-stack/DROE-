import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  FORBIDDEN_WORKSPACE_FILE_PATTERNS,
  SKIP_WORKSPACE_DIRS,
  isForbiddenRelativePath,
  scrubSensitiveText,
} from './projectIndexer.ts';

export type SandboxActorRole = 'agent' | 'developer' | 'system';

export type SandboxAuditAction =
  | 'sandbox_create'
  | 'sandbox_delete'
  | 'file_list'
  | 'file_read'
  | 'file_create'
  | 'file_modify'
  | 'file_delete'
  | 'diff_compute'
  | 'snapshot_create'
  | 'snapshot_rollback'
  | 'approval_request'
  | 'approval_approve'
  | 'approval_reject'
  | 'approval_stale'
  | 'merge_blocked'
  | 'access_blocked';

export interface SandboxAuditEntry {
  id: string;
  timestamp: string;
  sandboxId: string;
  actorRole: SandboxActorRole;
  actorId?: string;
  action: SandboxAuditAction;
  relativePath?: string;
  snapshotId?: string;
  approvalId?: string;
  changeSetHash?: string;
  outcome: 'ok' | 'blocked' | 'error';
  bytesBefore?: number;
  bytesAfter?: number;
  summary: string;
}

export interface SandboxFileManifestEntry {
  path: string;
  sha256: string;
  sizeBytes: number;
}

export interface SandboxSnapshotRecord {
  snapshotId: string;
  label: string;
  reason: 'baseline' | 'pre_edit_batch' | 'manual' | 'pre_rollback';
  createdAt: string;
  actorRole: SandboxActorRole;
  fileCount: number;
  totalBytes: number;
  manifestHash: string;
}

export type SandboxDiffStatus = 'added' | 'modified' | 'deleted';

export interface SandboxFileDiff {
  path: string;
  status: SandboxDiffStatus;
  additions: number;
  deletions: number;
  baselineSha256: string | null;
  sandboxSha256: string | null;
  originalDrifted: boolean;
  unifiedDiff: string;
}

export interface SandboxDiffReport {
  sandboxId: string;
  generatedAt: string;
  totalChangedFiles: number;
  addedCount: number;
  modifiedCount: number;
  deletedCount: number;
  totalAdditions: number;
  totalDeletions: number;
  changeSetHash: string;
  originalDriftedFiles: string[];
  files: SandboxFileDiff[];
  unifiedDiff: string;
  truncated: boolean;
}

export type SandboxApprovalStatus =
  | 'pending'
  | 'approved_awaiting_merge'
  | 'rejected'
  | 'stale';

export interface SandboxMergeApprovalRecord {
  approvalId: string;
  sandboxId: string;
  status: SandboxApprovalStatus;
  changeSetHash: string;
  summaryAr: string;
  requestedByRole: SandboxActorRole;
  requestedAt: string;
  decidedByRole?: 'developer';
  decidedByActorId?: string;
  decidedAt?: string;
  decisionNote?: string;
  totalChangedFiles: number;
  addedCount: number;
  modifiedCount: number;
  deletedCount: number;
  diffPreview: string;
  /** Always false in Batch 7C: merging into original workspace is disabled. */
  mergedIntoOriginal: false;
  /** Always false: approvals are strictly single-use and bound to one changeSetHash. */
  permanentDelegation: false;
}

export interface SandboxSummary {
  sandboxId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  baselineFileCount: number;
  currentFileCount: number;
  snapshotCount: number;
  pendingApprovalCount: number;
  auditEventCount: number;
  hasUncommittedChanges: boolean;
  originalRootNeverModified: true;
  mergeEnabled: false;
  terminalEnabled: false;
}

interface SandboxMetadataRecord {
  sandboxId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  baselineManifest: Record<string, SandboxFileManifestEntry>;
  baselineSnapshotId: string;
  skippedFilesCount: number;
  blockedSymlinksCount: number;
  autoSnapshotTakenForBatch: boolean;
}

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;
const MAX_SINGLE_FILE_BYTES = 2 * 1024 * 1024; // 2 MB genuine resource safeguard
const MAX_COPY_TOTAL_BYTES = 128 * 1024 * 1024; // 128 MB genuine disk safeguard
const MAX_DIFF_PREVIEW_CHARS = 32_000;

export function assertSafeSandboxId(id: string): string {
  const trimmed = id.trim();
  if (!SAFE_ID_REGEX.test(trimmed)) {
    throw new Error('Invalid sandbox/snapshot/approval identifier format.');
  }
  return trimmed;
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256String(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function computeManifestHash(manifest: Record<string, SandboxFileManifestEntry>): string {
  const lines = Object.keys(manifest)
    .sort()
    .map((k) => `${k}:${manifest[k]!.sha256}:${manifest[k]!.sizeBytes}`);
  return sha256String(lines.join('\n'));
}

function normalizeRelativeInput(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed === '.') {
    throw new Error('A relative file path inside the sandbox is required.');
  }
  if (trimmed.includes('\0')) {
    throw new Error('Invalid null byte in path.');
  }
  if (trimmed.includes('\\')) {
    throw new Error('Backslashes are not allowed in sandbox paths.');
  }
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error('Absolute paths are not allowed inside the sandbox.');
  }
  const normalized = path.posix.normalize(trimmed).replace(/^\.\//, '');
  if (
    !normalized ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.includes('/../')
  ) {
    throw new Error('Path traversal outside sandbox root is strictly blocked.');
  }
  if (isForbiddenRelativePath(normalized)) {
    throw new Error('Access to secret, credential, or excluded path is blocked in sandbox.');
  }
  return normalized;
}

/**
 * Resolves a relative path STRICTLY inside `rootReal`, defending against:
 * - `..` traversal, absolute paths, null bytes, backslashes,
 * - forbidden secret/config files (`.env*`, `*.key`, `*.pem`, `credentials.json`, etc.),
 * - symlinks on the target file OR any existing ancestor directory escaping `rootReal`.
 */
export function resolveConfinedSandboxPath(
  rootReal: string,
  relativeInput: string,
  options: { allowDirectory?: boolean; mustExist?: boolean } = {}
): { absPath: string; relPath: string } {
  const relPath =
    options.allowDirectory && (relativeInput.trim() === '' || relativeInput.trim() === '.')
      ? '.'
      : normalizeRelativeInput(relativeInput);

  if (relPath === '.') {
    return { absPath: rootReal, relPath: '.' };
  }

  const candidate = path.resolve(rootReal, relPath);
  if (candidate !== rootReal && !candidate.startsWith(rootReal + path.sep)) {
    throw new Error('Resolved path escaped sandbox root.');
  }

  // Walk up to the nearest existing ancestor and verify realpath stays inside rootReal
  let checkPath = candidate;
  while (true) {
    if (fs.existsSync(checkPath) || lstatSafe(checkPath)) {
      const lstat = lstatSafe(checkPath);
      if (lstat?.isSymbolicLink()) {
        throw new Error('Symbolic links are strictly blocked inside the sandbox.');
      }
      const realExisting = fs.realpathSync(checkPath);
      if (realExisting !== rootReal && !realExisting.startsWith(rootReal + path.sep)) {
        throw new Error('Path or ancestor symlink escaped sandbox root.');
      }
      break;
    }
    const parent = path.dirname(checkPath);
    if (parent === checkPath) break;
    checkPath = parent;
  }

  if (options.mustExist) {
    const lstat = lstatSafe(candidate);
    if (!lstat) {
      throw new Error(`Path "${relPath}" does not exist inside the sandbox.`);
    }
    if (lstat.isSymbolicLink()) {
      throw new Error('Symbolic links are strictly blocked inside the sandbox.');
    }
    const realTarget = fs.realpathSync(candidate);
    if (realTarget !== rootReal && !realTarget.startsWith(rootReal + path.sep)) {
      throw new Error('Target escaped sandbox root.');
    }
  }

  const finalRel = path.relative(rootReal, candidate).replace(/\\/g, '/');
  if (finalRel && isForbiddenRelativePath(finalRel)) {
    throw new Error('Resolved path targets a forbidden or sensitive file.');
  }
  return { absPath: candidate, relPath: finalRel };
}

function lstatSafe(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
}

/**
 * Pure TypeScript unified diff generator (context = 3 lines, LCS DP with safe fallback
 * for very large files so memory stays bounded).
 */
export function computeUnifiedDiff(
  filePath: string,
  beforeText: string | null,
  afterText: string | null,
  contextLines = 3
): { unifiedDiff: string; additions: number; deletions: number } {
  if (beforeText === afterText) {
    return { unifiedDiff: '', additions: 0, deletions: 0 };
  }

  const splitLines = (text: string | null): string[] => {
    if (text === null) return [];
    const norm = text.replace(/\r\n/g, '\n');
    const lines = norm.split('\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') {
      lines.pop();
    }
    return lines;
  };

  const a = splitLines(beforeText);
  const b = splitLines(afterText);
  const headerA = beforeText === null ? '/dev/null' : `a/${filePath}`;
  const headerB = afterText === null ? '/dev/null' : `b/${filePath}`;

  if (beforeText === null) {
    const body = b.map((l) => `+${l}`).join('\n');
    const diff =
      `--- ${headerA}\n+++ ${headerB}\n@@ -0,0 +1,${b.length} @@\n` +
      (body ? `${body}\n` : '');
    return { unifiedDiff: diff, additions: b.length, deletions: 0 };
  }

  if (afterText === null) {
    const body = a.map((l) => `-${l}`).join('\n');
    const diff =
      `--- ${headerA}\n+++ ${headerB}\n@@ -1,${a.length} +0,0 @@\n` +
      (body ? `${body}\n` : '');
    return { unifiedDiff: diff, additions: 0, deletions: a.length };
  }

  // Trim common prefix & suffix first to minimize LCS matrix size
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  type Op = { type: 'eq' | 'del' | 'add'; line: string };
  const ops: Op[] = [];
  for (let i = 0; i < prefix; i += 1) ops.push({ type: 'eq', line: a[i]! });

  const MAX_LCS_CELLS = 250_000;
  if (midA.length * midB.length <= MAX_LCS_CELLS) {
    const m = midA.length;
    const n = midB.length;
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        dp[i]![j] =
          midA[i] === midB[j]
            ? dp[i + 1]![j + 1]! + 1
            : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        ops.push({ type: 'eq', line: midA[i]! });
        i += 1;
        j += 1;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
        ops.push({ type: 'del', line: midA[i]! });
        i += 1;
      } else {
        ops.push({ type: 'add', line: midB[j]! });
        j += 1;
      }
    }
    while (i < m) {
      ops.push({ type: 'del', line: midA[i]! });
      i += 1;
    }
    while (j < n) {
      ops.push({ type: 'add', line: midB[j]! });
      j += 1;
    }
  } else {
    // Bounded fallback for very large edits: emit full replacement chunk for middle slice
    for (const line of midA) ops.push({ type: 'del', line });
    for (const line of midB) ops.push({ type: 'add', line });
  }

  for (let i = a.length - suffix; i < a.length; i += 1) ops.push({ type: 'eq', line: a[i]! });

  let additions = 0;
  let deletions = 0;
  const changedIndices: number[] = [];
  for (let idx = 0; idx < ops.length; idx += 1) {
    const op = ops[idx]!;
    if (op.type === 'add') {
      additions += 1;
      changedIndices.push(idx);
    } else if (op.type === 'del') {
      deletions += 1;
      changedIndices.push(idx);
    }
  }

  if (changedIndices.length === 0) {
    return { unifiedDiff: '', additions: 0, deletions: 0 };
  }

  // Group into unified hunks with `contextLines` around each change
  const hunks: Array<{ start: number; end: number }> = [];
  for (const ci of changedIndices) {
    const start = Math.max(0, ci - contextLines);
    const end = Math.min(ops.length - 1, ci + contextLines);
    const prev = hunks[hunks.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end);
    } else {
      hunks.push({ start, end });
    }
  }

  // Track original/new 1-based line numbers
  const lineA: number[] = [];
  const lineB: number[] = [];
  let ca = 1;
  let cb = 1;
  for (const op of ops) {
    lineA.push(ca);
    lineB.push(cb);
    if (op.type === 'eq' || op.type === 'del') ca += 1;
    if (op.type === 'eq' || op.type === 'add') cb += 1;
  }

  const parts: string[] = [`--- ${headerA}`, `+++ ${headerB}`];
  for (const hunk of hunks) {
    const slice = ops.slice(hunk.start, hunk.end + 1);
    const countA = slice.filter((o) => o.type !== 'add').length;
    const countB = slice.filter((o) => o.type !== 'del').length;
    const startA = countA === 0 ? Math.max(0, lineA[hunk.start]! - 1) : lineA[hunk.start]!;
    const startB = countB === 0 ? Math.max(0, lineB[hunk.start]! - 1) : lineB[hunk.start]!;
    parts.push(`@@ -${startA},${countA} +${startB},${countB} @@`);
    for (const op of slice) {
      const prefixChar = op.type === 'add' ? '+' : op.type === 'del' ? '-' : ' ';
      parts.push(`${prefixChar}${op.line}`);
    }
  }

  return { unifiedDiff: `${parts.join('\n')}\n`, additions, deletions };
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function readJsonFile<T>(filePath: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

/**
 * Isolated Sandbox Copy Manager for DROE Self-Development Agent (Batch 7C).
 *
 * Guarantees:
 * - Creates complete isolated copies under `<dataDir>/selfdev-agent/sandboxes/<sandboxId>/`.
 * - NEVER modifies, deletes, or writes to any file in `projectRoot`.
 * - Strictly blocks path traversal, symlink escapes, and secret/credential files.
 * - Provides Unified Diff against baseline, SHA-256 `changeSetHash`, automatic & manual
 *   Snapshots, reliable SHA-256-verified Rollback, append-only redacted audit logs,
 *   and single-use change-set-bound merge approvals (merge execution stays disabled in 7C).
 */
export class SandboxWorkspaceManager {
  private readonly projectRootReal: string;
  private readonly sandboxesRoot: string;

  constructor(options: { projectRoot: string; dataDir: string }) {
    this.projectRootReal = fs.realpathSync(path.resolve(options.projectRoot));
    const dataRoot = path.resolve(options.dataDir);
    const sandboxesBase = path.join(dataRoot, 'selfdev-agent', 'sandboxes');
    if (
      sandboxesBase === this.projectRootReal ||
      (sandboxesBase.startsWith(this.projectRootReal + path.sep) &&
        !sandboxesBase.startsWith(path.join(this.projectRootReal, '.droe-data') + path.sep))
    ) {
      throw new Error(
        'Sandbox storage directory must be outside project source tree (or inside .droe-data).'
      );
    }
    fs.mkdirSync(sandboxesBase, { recursive: true, mode: 0o700 });
    this.sandboxesRoot = fs.realpathSync(sandboxesBase);
  }

  public getProjectRoot(): string {
    return this.projectRootReal;
  }

  public getSandboxesRoot(): string {
    return this.sandboxesRoot;
  }

  private getSandboxDir(sandboxId: string): string {
    const safeId = assertSafeSandboxId(sandboxId);
    const dir = path.resolve(this.sandboxesRoot, safeId);
    if (!dir.startsWith(this.sandboxesRoot + path.sep)) {
      throw new Error('Sandbox directory escaped sandboxes root.');
    }
    return dir;
  }

  private getWorkspaceRealDir(sandboxId: string): string {
    const dir = this.getSandboxDir(sandboxId);
    const ws = path.join(dir, 'workspace');
    if (!fs.existsSync(ws)) {
      throw new Error(`Sandbox "${sandboxId}" does not exist.`);
    }
    const real = fs.realpathSync(ws);
    if (!real.startsWith(this.sandboxesRoot + path.sep)) {
      throw new Error('Sandbox workspace escaped sandboxes root.');
    }
    return real;
  }

  private getMetaPath(sandboxId: string): string {
    return path.join(this.getSandboxDir(sandboxId), 'meta.json');
  }

  private getBaselineFilesDir(sandboxId: string): string {
    return path.join(this.getSandboxDir(sandboxId), 'baseline');
  }

  private getSnapshotsDir(sandboxId: string): string {
    return path.join(this.getSandboxDir(sandboxId), 'snapshots');
  }

  private getAuditPath(sandboxId: string): string {
    return path.join(this.getSandboxDir(sandboxId), 'audit.jsonl');
  }

  private getApprovalsPath(sandboxId: string): string {
    return path.join(this.getSandboxDir(sandboxId), 'approvals.json');
  }

  private loadMeta(sandboxId: string): SandboxMetadataRecord {
    const meta = readJsonFile<SandboxMetadataRecord>(this.getMetaPath(sandboxId));
    if (!meta) {
      throw new Error(`Sandbox "${sandboxId}" metadata not found.`);
    }
    return meta;
  }

  private saveMeta(meta: SandboxMetadataRecord): void {
    meta.updatedAt = new Date().toISOString();
    writeJsonAtomic(this.getMetaPath(meta.sandboxId), meta);
  }

  private appendAudit(
    sandboxId: string,
    entry: Omit<SandboxAuditEntry, 'id' | 'timestamp' | 'sandboxId'>
  ): SandboxAuditEntry {
    const record: SandboxAuditEntry = {
      id: `aud_${crypto.randomBytes(6).toString('hex')}`,
      timestamp: new Date().toISOString(),
      sandboxId,
      actorRole: entry.actorRole,
      ...(entry.actorId ? { actorId: scrubSensitiveText(entry.actorId).slice(0, 120) } : {}),
      action: entry.action,
      ...(entry.relativePath
        ? { relativePath: scrubSensitiveText(entry.relativePath).slice(0, 300) }
        : {}),
      ...(entry.snapshotId ? { snapshotId: entry.snapshotId } : {}),
      ...(entry.approvalId ? { approvalId: entry.approvalId } : {}),
      ...(entry.changeSetHash ? { changeSetHash: entry.changeSetHash } : {}),
      outcome: entry.outcome,
      ...(entry.bytesBefore !== undefined ? { bytesBefore: entry.bytesBefore } : {}),
      ...(entry.bytesAfter !== undefined ? { bytesAfter: entry.bytesAfter } : {}),
      summary: scrubSensitiveText(entry.summary).slice(0, 500),
    };
    const auditPath = this.getAuditPath(sandboxId);
    fs.mkdirSync(path.dirname(auditPath), { recursive: true, mode: 0o700 });
    fs.appendFileSync(auditPath, `${JSON.stringify(record)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    return record;
  }

  private loadApprovals(sandboxId: string): SandboxMergeApprovalRecord[] {
    return readJsonFile<SandboxMergeApprovalRecord[]>(this.getApprovalsPath(sandboxId)) ?? [];
  }

  private saveApprovals(sandboxId: string, list: SandboxMergeApprovalRecord[]): void {
    writeJsonAtomic(this.getApprovalsPath(sandboxId), list);
  }

  private copyProjectIntoDir(
    targetDir: string,
    baselineCopyDir: string
  ): {
    manifest: Record<string, SandboxFileManifestEntry>;
    skippedFilesCount: number;
    blockedSymlinksCount: number;
  } {
    const manifest: Record<string, SandboxFileManifestEntry> = {};
    let totalBytes = 0;
    let skippedFilesCount = 0;
    let blockedSymlinksCount = 0;

    const walk = (srcDirAbs: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs
          .readdirSync(srcDirAbs, { withFileTypes: true })
          .sort((a, b) => a.name.localeCompare(b.name));
      } catch {
        return;
      }

      for (const item of entries) {
        if (SKIP_WORKSPACE_DIRS.has(item.name)) continue;
        if (FORBIDDEN_WORKSPACE_FILE_PATTERNS.some((re) => re.test(item.name))) {
          skippedFilesCount += 1;
          continue;
        }

        const srcAbs = path.join(srcDirAbs, item.name);
        if (item.isSymbolicLink()) {
          // Never copy symlinks into a sandbox (eliminates symlink-escape vectors completely)
          blockedSymlinksCount += 1;
          continue;
        }

        const realAbs = fs.realpathSync(srcAbs);
        if (realAbs !== this.projectRootReal && !realAbs.startsWith(this.projectRootReal + path.sep)) {
          blockedSymlinksCount += 1;
          continue;
        }

        const rel = path.relative(this.projectRootReal, realAbs).replace(/\\/g, '/');
        if (!rel || isForbiddenRelativePath(rel)) {
          skippedFilesCount += 1;
          continue;
        }

        if (item.isDirectory()) {
          walk(realAbs);
          continue;
        }

        if (!item.isFile()) continue;

        let stat: fs.Stats;
        try {
          stat = fs.statSync(realAbs);
        } catch {
          continue;
        }
        if (stat.size > MAX_SINGLE_FILE_BYTES || totalBytes + stat.size > MAX_COPY_TOTAL_BYTES) {
          skippedFilesCount += 1;
          continue;
        }

        const buf = fs.readFileSync(realAbs);
        if (buf.includes(0)) {
          // Skip binary assets during text-oriented code sandbox copy
          skippedFilesCount += 1;
          continue;
        }

        totalBytes += buf.length;
        const hash = sha256Buffer(buf);

        const wsDest = path.join(targetDir, rel);
        const blDest = path.join(baselineCopyDir, rel);
        fs.mkdirSync(path.dirname(wsDest), { recursive: true, mode: 0o700 });
        fs.mkdirSync(path.dirname(blDest), { recursive: true, mode: 0o700 });
        fs.writeFileSync(wsDest, buf, { mode: 0o600 });
        fs.writeFileSync(blDest, buf, { mode: 0o600 });

        manifest[rel] = { path: rel, sha256: hash, sizeBytes: buf.length };
      }
    };

    walk(this.projectRootReal);
    return { manifest, skippedFilesCount, blockedSymlinksCount };
  }

  private scanDirManifest(rootReal: string): Record<string, SandboxFileManifestEntry> {
    const manifest: Record<string, SandboxFileManifestEntry> = {};
    const walk = (dirAbs: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs
          .readdirSync(dirAbs, { withFileTypes: true })
          .sort((a, b) => a.name.localeCompare(b.name));
      } catch {
        return;
      }
      for (const item of entries) {
        if (SKIP_WORKSPACE_DIRS.has(item.name)) continue;
        if (FORBIDDEN_WORKSPACE_FILE_PATTERNS.some((re) => re.test(item.name))) continue;
        const abs = path.join(dirAbs, item.name);
        if (item.isSymbolicLink()) continue;
        const rel = path.relative(rootReal, abs).replace(/\\/g, '/');
        if (!rel || isForbiddenRelativePath(rel)) continue;
        if (item.isDirectory()) {
          walk(abs);
        } else if (item.isFile()) {
          const buf = fs.readFileSync(abs);
          manifest[rel] = {
            path: rel,
            sha256: sha256Buffer(buf),
            sizeBytes: buf.length,
          };
        }
      }
    };
    walk(rootReal);
    return manifest;
  }

  private copyTreeFiltered(srcRootReal: string, dstRoot: string): Record<string, SandboxFileManifestEntry> {
    const manifest: Record<string, SandboxFileManifestEntry> = {};
    fs.rmSync(dstRoot, { recursive: true, force: true });
    fs.mkdirSync(dstRoot, { recursive: true, mode: 0o700 });

    const walk = (dirAbs: string) => {
      const entries = fs
        .readdirSync(dirAbs, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const item of entries) {
        if (SKIP_WORKSPACE_DIRS.has(item.name)) continue;
        if (FORBIDDEN_WORKSPACE_FILE_PATTERNS.some((re) => re.test(item.name))) continue;
        const abs = path.join(dirAbs, item.name);
        if (item.isSymbolicLink()) continue;
        const rel = path.relative(srcRootReal, abs).replace(/\\/g, '/');
        if (!rel || isForbiddenRelativePath(rel)) continue;
        if (item.isDirectory()) {
          walk(abs);
        } else if (item.isFile()) {
          const buf = fs.readFileSync(abs);
          const dst = path.join(dstRoot, rel);
          fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
          fs.writeFileSync(dst, buf, { mode: 0o600 });
          manifest[rel] = { path: rel, sha256: sha256Buffer(buf), sizeBytes: buf.length };
        }
      }
    };
    walk(srcRootReal);
    return manifest;
  }

  public createSandbox(options: {
    sandboxId?: string;
    title?: string;
    actorRole?: SandboxActorRole;
    actorId?: string;
  } = {}): SandboxSummary {
    const sandboxId = options.sandboxId
      ? assertSafeSandboxId(options.sandboxId)
      : `sbx_${crypto.randomBytes(6).toString('hex')}`;
    const sandboxDir = this.getSandboxDir(sandboxId);
    if (fs.existsSync(sandboxDir)) {
      throw new Error(`Sandbox "${sandboxId}" already exists.`);
    }

    const wsDir = path.join(sandboxDir, 'workspace');
    const baselineDir = this.getBaselineFilesDir(sandboxId);
    const snapshotsDir = this.getSnapshotsDir(sandboxId);
    fs.mkdirSync(wsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(baselineDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(snapshotsDir, { recursive: true, mode: 0o700 });

    const { manifest, skippedFilesCount, blockedSymlinksCount } = this.copyProjectIntoDir(
      wsDir,
      baselineDir
    );

    const baselineSnapId = 'snap_baseline';
    const snapDir = path.join(snapshotsDir, baselineSnapId);
    const snapFilesDir = path.join(snapDir, 'files');
    const snapManifest = this.copyTreeFiltered(fs.realpathSync(wsDir), snapFilesDir);
    const totalBytes = Object.values(snapManifest).reduce((acc, f) => acc + f.sizeBytes, 0);
    const now = new Date().toISOString();

    const baselineSnap: SandboxSnapshotRecord = {
      snapshotId: baselineSnapId,
      label: 'النسخة الأساسية قبل أي تعديل (Baseline)',
      reason: 'baseline',
      createdAt: now,
      actorRole: options.actorRole ?? 'system',
      fileCount: Object.keys(snapManifest).length,
      totalBytes,
      manifestHash: computeManifestHash(snapManifest),
    };
    writeJsonAtomic(path.join(snapDir, 'snapshot.json'), {
      record: baselineSnap,
      manifest: snapManifest,
    });

    const meta: SandboxMetadataRecord = {
      sandboxId,
      title: scrubSensitiveText(options.title?.trim() || `Sandbox ${sandboxId}`).slice(0, 120),
      createdAt: now,
      updatedAt: now,
      baselineManifest: manifest,
      baselineSnapshotId: baselineSnapId,
      skippedFilesCount,
      blockedSymlinksCount,
      autoSnapshotTakenForBatch: false,
    };
    this.saveMeta(meta);
    this.saveApprovals(sandboxId, []);

    this.appendAudit(sandboxId, {
      actorRole: options.actorRole ?? 'agent',
      actorId: options.actorId,
      action: 'sandbox_create',
      snapshotId: baselineSnapId,
      outcome: 'ok',
      summary: `تم إنشاء نسخة معزولة (${sandboxId}) بعدد ${Object.keys(manifest).length} ملفاً (استُبعد ${skippedFilesCount} ملف حساس/غير نصي، وحُجب ${blockedSymlinksCount} رابط رمزي).`,
    });

    return this.getSandboxSummary(sandboxId);
  }

  public listSandboxes(): SandboxSummary[] {
    if (!fs.existsSync(this.sandboxesRoot)) return [];
    const dirs = fs
      .readdirSync(this.sandboxesRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && SAFE_ID_REGEX.test(d.name))
      .map((d) => d.name)
      .sort();

    const out: SandboxSummary[] = [];
    for (const id of dirs) {
      try {
        out.push(this.getSandboxSummary(id));
      } catch {
        // Skip incomplete directories
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  public getSandboxSummary(sandboxId: string): SandboxSummary {
    const meta = this.loadMeta(sandboxId);
    const wsReal = this.getWorkspaceRealDir(sandboxId);
    const currentManifest = this.scanDirManifest(wsReal);
    const baselineHash = computeManifestHash(meta.baselineManifest);
    const currentHash = computeManifestHash(currentManifest);
    const snapshots = this.listSnapshots(sandboxId);
    const approvals = this.loadApprovals(sandboxId);
    const audit = this.getAuditLog(sandboxId, 500);

    return {
      sandboxId: meta.sandboxId,
      title: meta.title,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      baselineFileCount: Object.keys(meta.baselineManifest).length,
      currentFileCount: Object.keys(currentManifest).length,
      snapshotCount: snapshots.length,
      pendingApprovalCount: approvals.filter((a) => a.status === 'pending').length,
      auditEventCount: audit.length,
      hasUncommittedChanges: baselineHash !== currentHash,
      originalRootNeverModified: true,
      mergeEnabled: false,
      terminalEnabled: false,
    };
  }

  public deleteSandbox(
    sandboxId: string,
    actor: { actorRole: 'developer'; actorId?: string }
  ): { deleted: true; sandboxId: string } {
    if (actor.actorRole !== 'developer') {
      throw new Error('Only developer can delete a sandbox.');
    }
    const dir = this.getSandboxDir(sandboxId);
    if (!fs.existsSync(dir)) {
      throw new Error(`Sandbox "${sandboxId}" does not exist.`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
    return { deleted: true, sandboxId };
  }

  public listFiles(
    sandboxId: string,
    options: { subpath?: string; maxEntries?: number; actorRole?: SandboxActorRole } = {}
  ): { subpath: string; entries: Array<{ path: string; type: 'file' | 'dir'; sizeBytes?: number }>; truncated: boolean } {
    const wsReal = this.getWorkspaceRealDir(sandboxId);
    const subpath = options.subpath?.trim() || '.';
    let target: { absPath: string; relPath: string };
    try {
      target = resolveConfinedSandboxPath(wsReal, subpath, { allowDirectory: true, mustExist: true });
    } catch (err) {
      this.appendAudit(sandboxId, {
        actorRole: options.actorRole ?? 'agent',
        action: 'access_blocked',
        relativePath: subpath,
        outcome: 'blocked',
        summary: err instanceof Error ? err.message : 'Blocked listFiles path',
      });
      throw err;
    }

    const maxEntries = Math.max(1, Math.min(options.maxEntries ?? 150, 500));
    const entries: Array<{ path: string; type: 'file' | 'dir'; sizeBytes?: number }> = [];

    const walk = (dirAbs: string) => {
      if (entries.length >= maxEntries) return;
      const items = fs
        .readdirSync(dirAbs, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        if (entries.length >= maxEntries) break;
        if (SKIP_WORKSPACE_DIRS.has(item.name)) continue;
        if (FORBIDDEN_WORKSPACE_FILE_PATTERNS.some((re) => re.test(item.name))) continue;
        if (item.isSymbolicLink()) continue;
        const abs = path.join(dirAbs, item.name);
        const rel = path.relative(wsReal, abs).replace(/\\/g, '/');
        if (item.isDirectory()) {
          entries.push({ path: `${rel}/`, type: 'dir' });
          walk(abs);
        } else if (item.isFile()) {
          const stat = fs.statSync(abs);
          entries.push({ path: rel, type: 'file', sizeBytes: stat.size });
        }
      }
    };

    const stat = fs.statSync(target.absPath);
    if (stat.isFile()) {
      entries.push({ path: target.relPath, type: 'file', sizeBytes: stat.size });
    } else {
      walk(target.absPath);
    }

    this.appendAudit(sandboxId, {
      actorRole: options.actorRole ?? 'agent',
      action: 'file_list',
      relativePath: target.relPath,
      outcome: 'ok',
      summary: `استعراض ${entries.length} عنصر داخل Sandbox (${target.relPath}).`,
    });

    return { subpath: target.relPath, entries, truncated: entries.length >= maxEntries };
  }

  public readFile(
    sandboxId: string,
    relativePath: string,
    options: { startLine?: number; endLine?: number; actorRole?: SandboxActorRole } = {}
  ): {
    path: string;
    totalLines: number;
    startLine: number;
    endLine: number;
    content: string;
    fullText: string;
  } {
    const wsReal = this.getWorkspaceRealDir(sandboxId);
    let target: { absPath: string; relPath: string };
    try {
      target = resolveConfinedSandboxPath(wsReal, relativePath, { mustExist: true });
    } catch (err) {
      this.appendAudit(sandboxId, {
        actorRole: options.actorRole ?? 'agent',
        action: 'access_blocked',
        relativePath,
        outcome: 'blocked',
        summary: err instanceof Error ? err.message : 'Blocked readFile path',
      });
      throw err;
    }

    const stat = fs.statSync(target.absPath);
    if (!stat.isFile()) {
      throw new Error(`"${target.relPath}" is not a file.`);
    }
    if (stat.size > MAX_SINGLE_FILE_BYTES) {
      throw new Error('File exceeds sandbox text read safety limit (2MB).');
    }

    const raw = fs.readFileSync(target.absPath, 'utf8');
    if (raw.includes('\0')) {
      throw new Error('Binary files cannot be read as text in sandbox.');
    }

    const allLines = raw.split(/\r?\n/);
    const start = Math.max(1, Math.round(options.startLine ?? 1));
    const end = Math.min(allLines.length, Math.max(start, Math.round(options.endLine ?? allLines.length)));
    const content = scrubSensitiveText(
      allLines
        .slice(start - 1, end)
        .map((line, idx) => `${start + idx}: ${line}`)
        .join('\n')
    );

    this.appendAudit(sandboxId, {
      actorRole: options.actorRole ?? 'agent',
      action: 'file_read',
      relativePath: target.relPath,
      outcome: 'ok',
      bytesAfter: stat.size,
      summary: `قراءة الأسطر ${start}–${end} من ${target.relPath} داخل Sandbox.`,
    });

    return {
      path: target.relPath,
      totalLines: allLines.length,
      startLine: start,
      endLine: end,
      content,
      fullText: scrubSensitiveText(raw),
    };
  }

  private ensurePreBatchSnapshot(meta: SandboxMetadataRecord, actorRole: SandboxActorRole): void {
    if (meta.autoSnapshotTakenForBatch) return;
    this.createSnapshot(meta.sandboxId, {
      label: 'لقطة تلقائية قبل دفعة التعديلات',
      reason: 'pre_edit_batch',
      actorRole,
    });
    const refreshed = this.loadMeta(meta.sandboxId);
    refreshed.autoSnapshotTakenForBatch = true;
    this.saveMeta(refreshed);
  }

  private markApprovalsStaleIfHashChanged(sandboxId: string, newChangeSetHash: string): void {
    const approvals = this.loadApprovals(sandboxId);
    let dirty = false;
    for (const a of approvals) {
      if (
        (a.status === 'pending' || a.status === 'approved_awaiting_merge') &&
        a.changeSetHash !== newChangeSetHash
      ) {
        a.status = 'stale';
        dirty = true;
        this.appendAudit(sandboxId, {
          actorRole: 'system',
          action: 'approval_stale',
          approvalId: a.approvalId,
          changeSetHash: a.changeSetHash,
          outcome: 'ok',
          summary: `تم إبطال الموافقة (${a.approvalId}) لتغيّر ملفات Sandbox بعد إنشاء Diff.`,
        });
      }
    }
    if (dirty) {
      this.saveApprovals(sandboxId, approvals);
    }
  }

  public writeFile(
    sandboxId: string,
    relativePath: string,
    content: string,
    options: { actorRole?: SandboxActorRole; actorId?: string } = {}
  ): { path: string; created: boolean; bytesBefore: number; bytesAfter: number; sha256: string } {
    const actorRole = options.actorRole ?? 'agent';
    const wsReal = this.getWorkspaceRealDir(sandboxId);
    let target: { absPath: string; relPath: string };
    try {
      target = resolveConfinedSandboxPath(wsReal, relativePath);
    } catch (err) {
      this.appendAudit(sandboxId, {
        actorRole,
        actorId: options.actorId,
        action: 'access_blocked',
        relativePath,
        outcome: 'blocked',
        summary: err instanceof Error ? err.message : 'Blocked writeFile path',
      });
      throw err;
    }

    const buf = Buffer.from(content, 'utf8');
    if (buf.length > MAX_SINGLE_FILE_BYTES) {
      throw new Error('File content exceeds sandbox per-file safety limit (2MB).');
    }
    if (buf.includes(0)) {
      throw new Error('Binary null bytes are not permitted in sandbox text writes.');
    }

    const meta = this.loadMeta(sandboxId);
    this.ensurePreBatchSnapshot(meta, actorRole);

    const existed = fs.existsSync(target.absPath);
    if (existed && !fs.lstatSync(target.absPath).isFile()) {
      throw new Error(`"${target.relPath}" exists and is not a regular file.`);
    }
    const bytesBefore = existed ? fs.statSync(target.absPath).size : 0;

    fs.mkdirSync(path.dirname(target.absPath), { recursive: true, mode: 0o700 });
    // Atomic write inside sandbox only
    const tmp = `${target.absPath}.${crypto.randomBytes(4).toString('hex')}.sbxtmp`;
    fs.writeFileSync(tmp, buf, { mode: 0o600 });
    fs.renameSync(tmp, target.absPath);

    const refreshed = this.loadMeta(sandboxId);
    this.saveMeta(refreshed);

    const diff = this.getDiff(sandboxId, { recordAudit: false });
    this.markApprovalsStaleIfHashChanged(sandboxId, diff.changeSetHash);

    this.appendAudit(sandboxId, {
      actorRole,
      actorId: options.actorId,
      action: existed ? 'file_modify' : 'file_create',
      relativePath: target.relPath,
      changeSetHash: diff.changeSetHash,
      outcome: 'ok',
      bytesBefore,
      bytesAfter: buf.length,
      summary: existed
        ? `تعديل/كتابة الملف ${target.relPath} داخل Sandbox (${bytesBefore} → ${buf.length} بايت).`
        : `إنشاء ملف جديد ${target.relPath} داخل Sandbox (${buf.length} بايت).`,
    });

    return {
      path: target.relPath,
      created: !existed,
      bytesBefore,
      bytesAfter: buf.length,
      sha256: sha256Buffer(buf),
    };
  }

  public editFile(
    sandboxId: string,
    relativePath: string,
    targetContent: string,
    replacementContent: string,
    options: { allowMultiple?: boolean; actorRole?: SandboxActorRole; actorId?: string } = {}
  ): { path: string; replacements: number; bytesBefore: number; bytesAfter: number; sha256: string } {
    const actorRole = options.actorRole ?? 'agent';
    const wsReal = this.getWorkspaceRealDir(sandboxId);
    let target: { absPath: string; relPath: string };
    try {
      target = resolveConfinedSandboxPath(wsReal, relativePath, { mustExist: true });
    } catch (err) {
      this.appendAudit(sandboxId, {
        actorRole,
        actorId: options.actorId,
        action: 'access_blocked',
        relativePath,
        outcome: 'blocked',
        summary: err instanceof Error ? err.message : 'Blocked editFile path',
      });
      throw err;
    }

    if (!targetContent) {
      throw new Error('targetContent must be a non-empty string.');
    }
    if (!fs.statSync(target.absPath).isFile()) {
      throw new Error(`"${target.relPath}" is not a regular file.`);
    }

    const beforeRaw = fs.readFileSync(target.absPath, 'utf8');
    const occurrences = beforeRaw.split(targetContent).length - 1;
    if (occurrences === 0) {
      throw new Error(`targetContent not found in "${target.relPath}".`);
    }
    if (occurrences > 1 && !options.allowMultiple) {
      throw new Error(
        `targetContent matched ${occurrences} times in "${target.relPath}". Pass allowMultiple=true or provide more unique context.`
      );
    }

    const afterRaw = options.allowMultiple
      ? beforeRaw.split(targetContent).join(replacementContent)
      : beforeRaw.replace(targetContent, () => replacementContent);

    const beforeBuf = Buffer.from(beforeRaw, 'utf8');
    const afterBuf = Buffer.from(afterRaw, 'utf8');
    if (afterBuf.length > MAX_SINGLE_FILE_BYTES) {
      throw new Error('Edited file exceeds sandbox per-file safety limit (2MB).');
    }

    const meta = this.loadMeta(sandboxId);
    this.ensurePreBatchSnapshot(meta, actorRole);

    const tmp = `${target.absPath}.${crypto.randomBytes(4).toString('hex')}.sbxtmp`;
    fs.writeFileSync(tmp, afterBuf, { mode: 0o600 });
    fs.renameSync(tmp, target.absPath);

    const refreshed = this.loadMeta(sandboxId);
    this.saveMeta(refreshed);

    const diff = this.getDiff(sandboxId, { recordAudit: false });
    this.markApprovalsStaleIfHashChanged(sandboxId, diff.changeSetHash);

    this.appendAudit(sandboxId, {
      actorRole,
      actorId: options.actorId,
      action: 'file_modify',
      relativePath: target.relPath,
      changeSetHash: diff.changeSetHash,
      outcome: 'ok',
      bytesBefore: beforeBuf.length,
      bytesAfter: afterBuf.length,
      summary: `تعديل دقيق داخل ${target.relPath} (${options.allowMultiple ? occurrences : 1} استبدال، ${beforeBuf.length} → ${afterBuf.length} بايت).`,
    });

    return {
      path: target.relPath,
      replacements: options.allowMultiple ? occurrences : 1,
      bytesBefore: beforeBuf.length,
      bytesAfter: afterBuf.length,
      sha256: sha256Buffer(afterBuf),
    };
  }

  public deleteFile(
    sandboxId: string,
    relativePath: string,
    options: { actorRole?: SandboxActorRole; actorId?: string } = {}
  ): { path: string; deleted: true; bytesBefore: number } {
    const actorRole = options.actorRole ?? 'agent';
    const wsReal = this.getWorkspaceRealDir(sandboxId);
    let target: { absPath: string; relPath: string };
    try {
      target = resolveConfinedSandboxPath(wsReal, relativePath, { mustExist: true });
    } catch (err) {
      this.appendAudit(sandboxId, {
        actorRole,
        actorId: options.actorId,
        action: 'access_blocked',
        relativePath,
        outcome: 'blocked',
        summary: err instanceof Error ? err.message : 'Blocked deleteFile path',
      });
      throw err;
    }

    const stat = fs.statSync(target.absPath);
    if (!stat.isFile()) {
      throw new Error(`"${target.relPath}" is not a regular file.`);
    }

    const meta = this.loadMeta(sandboxId);
    this.ensurePreBatchSnapshot(meta, actorRole);

    fs.rmSync(target.absPath);

    const refreshed = this.loadMeta(sandboxId);
    this.saveMeta(refreshed);

    const diff = this.getDiff(sandboxId, { recordAudit: false });
    this.markApprovalsStaleIfHashChanged(sandboxId, diff.changeSetHash);

    this.appendAudit(sandboxId, {
      actorRole,
      actorId: options.actorId,
      action: 'file_delete',
      relativePath: target.relPath,
      changeSetHash: diff.changeSetHash,
      outcome: 'ok',
      bytesBefore: stat.size,
      bytesAfter: 0,
      summary: `حذف الملف ${target.relPath} من داخل Sandbox فقط (لم يُمس الملف الأصلي).`,
    });

    return { path: target.relPath, deleted: true, bytesBefore: stat.size };
  }

  public createSnapshot(
    sandboxId: string,
    options: {
      label?: string;
      reason?: SandboxSnapshotRecord['reason'];
      actorRole?: SandboxActorRole;
      actorId?: string;
    } = {}
  ): SandboxSnapshotRecord {
    const wsReal = this.getWorkspaceRealDir(sandboxId);
    const snapshotId = `snap_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const snapDir = path.join(this.getSnapshotsDir(sandboxId), snapshotId);
    const filesDir = path.join(snapDir, 'files');
    const manifest = this.copyTreeFiltered(wsReal, filesDir);
    const totalBytes = Object.values(manifest).reduce((acc, f) => acc + f.sizeBytes, 0);

    const record: SandboxSnapshotRecord = {
      snapshotId,
      label: scrubSensitiveText(options.label?.trim() || `Snapshot ${snapshotId}`).slice(0, 120),
      reason: options.reason ?? 'manual',
      createdAt: new Date().toISOString(),
      actorRole: options.actorRole ?? 'agent',
      fileCount: Object.keys(manifest).length,
      totalBytes,
      manifestHash: computeManifestHash(manifest),
    };
    writeJsonAtomic(path.join(snapDir, 'snapshot.json'), { record, manifest });

    const meta = this.loadMeta(sandboxId);
    if (options.reason === 'manual') {
      meta.autoSnapshotTakenForBatch = false;
    }
    this.saveMeta(meta);

    this.appendAudit(sandboxId, {
      actorRole: options.actorRole ?? 'agent',
      actorId: options.actorId,
      action: 'snapshot_create',
      snapshotId,
      outcome: 'ok',
      summary: `تم إنشاء Snapshot (${snapshotId}) بعدد ${record.fileCount} ملفاً (${record.manifestHash.slice(0, 12)}).`,
    });

    return record;
  }

  public listSnapshots(sandboxId: string): SandboxSnapshotRecord[] {
    const snapRoot = this.getSnapshotsDir(sandboxId);
    if (!fs.existsSync(snapRoot)) return [];
    const entries = fs
      .readdirSync(snapRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory());

    const records: SandboxSnapshotRecord[] = [];
    for (const d of entries) {
      const data = readJsonFile<{ record: SandboxSnapshotRecord }>(
        path.join(snapRoot, d.name, 'snapshot.json')
      );
      if (data?.record) {
        records.push(data.record);
      }
    }
    return records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  public rollbackToSnapshot(
    sandboxId: string,
    snapshotId: string,
    options: { actorRole?: SandboxActorRole; actorId?: string } = {}
  ): {
    sandboxId: string;
    restoredSnapshotId: string;
    safetySnapshotId: string;
    restoredFileCount: number;
    integrityVerified: boolean;
    changeSetHash: string;
  } {
    const safeSnapId = assertSafeSandboxId(snapshotId);
    const snapDir = path.join(this.getSnapshotsDir(sandboxId), safeSnapId);
    const snapData = readJsonFile<{
      record: SandboxSnapshotRecord;
      manifest: Record<string, SandboxFileManifestEntry>;
    }>(path.join(snapDir, 'snapshot.json'));
    const snapFilesDir = path.join(snapDir, 'files');

    if (!snapData || !fs.existsSync(snapFilesDir)) {
      throw new Error(`Snapshot "${safeSnapId}" not found in sandbox "${sandboxId}".`);
    }

    // Create safety snapshot before rollback so rollbacks themselves are reversible
    const safetySnap = this.createSnapshot(sandboxId, {
      label: `لقطة أمان قبل التراجع إلى ${safeSnapId}`,
      reason: 'pre_rollback',
      actorRole: options.actorRole ?? 'agent',
      actorId: options.actorId,
    });

    const wsReal = this.getWorkspaceRealDir(sandboxId);
    const restoredManifest = this.copyTreeFiltered(fs.realpathSync(snapFilesDir), wsReal);
    const restoredHash = computeManifestHash(restoredManifest);
    const integrityVerified = restoredHash === snapData.record.manifestHash;

    const meta = this.loadMeta(sandboxId);
    meta.autoSnapshotTakenForBatch = false;
    this.saveMeta(meta);

    const diff = this.getDiff(sandboxId, { recordAudit: false });
    this.markApprovalsStaleIfHashChanged(sandboxId, diff.changeSetHash);

    this.appendAudit(sandboxId, {
      actorRole: options.actorRole ?? 'agent',
      actorId: options.actorId,
      action: 'snapshot_rollback',
      snapshotId: safeSnapId,
      changeSetHash: diff.changeSetHash,
      outcome: integrityVerified ? 'ok' : 'error',
      summary: `تمت استعادة Sandbox إلى Snapshot (${safeSnapId}) مع التحقق من سلامة SHA-256 (${integrityVerified ? 'مطابق' : 'غير مطابق'}).`,
    });

    return {
      sandboxId,
      restoredSnapshotId: safeSnapId,
      safetySnapshotId: safetySnap.snapshotId,
      restoredFileCount: Object.keys(restoredManifest).length,
      integrityVerified,
      changeSetHash: diff.changeSetHash,
    };
  }

  public getDiff(
    sandboxId: string,
    options: { recordAudit?: boolean; actorRole?: SandboxActorRole } = {}
  ): SandboxDiffReport {
    const meta = this.loadMeta(sandboxId);
    const wsReal = this.getWorkspaceRealDir(sandboxId);
    const baselineDir = this.getBaselineFilesDir(sandboxId);
    const currentManifest = this.scanDirManifest(wsReal);

    const allPaths = new Set<string>([
      ...Object.keys(meta.baselineManifest),
      ...Object.keys(currentManifest),
    ]);

    const files: SandboxFileDiff[] = [];
    const originalDriftedFiles: string[] = [];
    let addedCount = 0;
    let modifiedCount = 0;
    let deletedCount = 0;
    let totalAdditions = 0;
    let totalDeletions = 0;

    for (const rel of Array.from(allPaths).sort()) {
      const baseEntry = meta.baselineManifest[rel];
      const curEntry = currentManifest[rel];

      if (baseEntry && curEntry && baseEntry.sha256 === curEntry.sha256) {
        continue;
      }

      // Check whether the original project file drifted externally since sandbox creation
      let originalDrifted = false;
      const origAbs = path.join(this.projectRootReal, rel);
      const origLstat = lstatSafe(origAbs);
      if (baseEntry) {
        if (!origLstat || !origLstat.isFile()) {
          originalDrifted = true;
        } else {
          const origHash = sha256Buffer(fs.readFileSync(origAbs));
          if (origHash !== baseEntry.sha256) originalDrifted = true;
        }
      } else if (origLstat) {
        originalDrifted = true;
      }
      if (originalDrifted) originalDriftedFiles.push(rel);

      const beforeText =
        baseEntry && fs.existsSync(path.join(baselineDir, rel))
          ? fs.readFileSync(path.join(baselineDir, rel), 'utf8')
          : null;
      const afterText =
        curEntry && fs.existsSync(path.join(wsReal, rel))
          ? fs.readFileSync(path.join(wsReal, rel), 'utf8')
          : null;

      const status: SandboxDiffStatus = !baseEntry
        ? 'added'
        : !curEntry
          ? 'deleted'
          : 'modified';
      if (status === 'added') addedCount += 1;
      else if (status === 'deleted') deletedCount += 1;
      else modifiedCount += 1;

      const { unifiedDiff, additions, deletions } = computeUnifiedDiff(rel, beforeText, afterText);
      totalAdditions += additions;
      totalDeletions += deletions;

      files.push({
        path: rel,
        status,
        additions,
        deletions,
        baselineSha256: baseEntry?.sha256 ?? null,
        sandboxSha256: curEntry?.sha256 ?? null,
        originalDrifted,
        unifiedDiff: scrubSensitiveText(unifiedDiff),
      });
    }

    const changeSetSeed = files
      .map((f) => `${f.status}:${f.path}:${f.baselineSha256 ?? 'none'}:${f.sandboxSha256 ?? 'none'}`)
      .join('\n');
    const changeSetHash = sha256String(changeSetSeed || 'empty-changeset');

    const rawCombined = files.map((f) => f.unifiedDiff).join('\n');
    const truncated = rawCombined.length > MAX_DIFF_PREVIEW_CHARS;
    const unifiedDiff = truncated
      ? `${rawCombined.slice(0, MAX_DIFF_PREVIEW_CHARS)}\n... [diff preview truncated]`
      : rawCombined;

    const report: SandboxDiffReport = {
      sandboxId,
      generatedAt: new Date().toISOString(),
      totalChangedFiles: files.length,
      addedCount,
      modifiedCount,
      deletedCount,
      totalAdditions,
      totalDeletions,
      changeSetHash,
      originalDriftedFiles,
      files,
      unifiedDiff,
      truncated,
    };

    if (options.recordAudit !== false) {
      this.appendAudit(sandboxId, {
        actorRole: options.actorRole ?? 'agent',
        action: 'diff_compute',
        changeSetHash,
        outcome: 'ok',
        summary: `حساب Diff لـ Sandbox (${files.length} ملف متغير: +${addedCount} / ~${modifiedCount} / -${deletedCount}).`,
      });
    }

    return report;
  }

  public getAuditLog(sandboxId: string, limit = 100): SandboxAuditEntry[] {
    const auditPath = this.getAuditPath(sandboxId);
    if (!fs.existsSync(auditPath)) return [];
    const lines = fs
      .readFileSync(auditPath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean);
    const capped = Math.max(1, Math.min(limit, 1000));
    const parsed: SandboxAuditEntry[] = [];
    for (const line of lines.slice(-capped)) {
      try {
        parsed.push(JSON.parse(line) as SandboxAuditEntry);
      } catch {
        // Ignore malformed audit lines
      }
    }
    return parsed;
  }

  public listApprovals(sandboxId: string): SandboxMergeApprovalRecord[] {
    this.loadMeta(sandboxId);
    return this.loadApprovals(sandboxId);
  }

  /**
   * Agent or developer requests explicit approval for the exact current Sandbox Diff.
   * Approval is strictly bound to one `changeSetHash` — NEVER a permanent delegation,
   * and NEVER merges changes automatically.
   */
  public requestMergeApproval(
    sandboxId: string,
    options: { summaryAr?: string; actorRole?: SandboxActorRole; actorId?: string } = {}
  ): SandboxMergeApprovalRecord {
    const diff = this.getDiff(sandboxId, { recordAudit: false });
    if (diff.totalChangedFiles === 0) {
      throw new Error('No changes detected inside sandbox; cannot request merge approval.');
    }

    const approvals = this.loadApprovals(sandboxId);
    // Avoid creating duplicate pending requests for the exact same changeSetHash
    const existingPending = approvals.find(
      (a) => a.status === 'pending' && a.changeSetHash === diff.changeSetHash
    );
    if (existingPending) {
      return existingPending;
    }

    const approvalId = `apr_${crypto.randomBytes(6).toString('hex')}`;
    const record: SandboxMergeApprovalRecord = {
      approvalId,
      sandboxId,
      status: 'pending',
      changeSetHash: diff.changeSetHash,
      summaryAr: scrubSensitiveText(
        options.summaryAr?.trim() ||
          `طلب موافقة لدمج ${diff.totalChangedFiles} ملف متغير (+${diff.addedCount} / ~${diff.modifiedCount} / -${diff.deletedCount}) — المعرّف ${diff.changeSetHash.slice(0, 12)}.`
      ).slice(0, 500),
      requestedByRole: options.actorRole ?? 'agent',
      requestedAt: new Date().toISOString(),
      totalChangedFiles: diff.totalChangedFiles,
      addedCount: diff.addedCount,
      modifiedCount: diff.modifiedCount,
      deletedCount: diff.deletedCount,
      diffPreview: diff.unifiedDiff,
      mergedIntoOriginal: false,
      permanentDelegation: false,
    };

    approvals.push(record);
    this.saveApprovals(sandboxId, approvals);

    this.appendAudit(sandboxId, {
      actorRole: options.actorRole ?? 'agent',
      actorId: options.actorId,
      action: 'approval_request',
      approvalId,
      changeSetHash: diff.changeSetHash,
      outcome: 'ok',
      summary: `تم إنشاء طلب موافقة مرتبط بمجموعة التغييرات (${diff.changeSetHash.slice(0, 12)}) دون دمج تلقائي.`,
    });

    return record;
  }

  /**
   * Developer-only explicit approval/rejection of ONE specific change-set.
   * Rejects if the sandbox drifted after Diff was shown (stale approval).
   * In Batch 7C, approving records `approved_awaiting_merge` and does NOT touch original files.
   */
  public decideMergeApproval(
    sandboxId: string,
    approvalId: string,
    decision: 'approve' | 'reject',
    actor: { actorRole: 'developer'; actorId?: string; note?: string }
  ): SandboxMergeApprovalRecord {
    if (actor.actorRole !== 'developer') {
      this.appendAudit(sandboxId, {
        actorRole: actor.actorRole,
        action: 'access_blocked',
        approvalId,
        outcome: 'blocked',
        summary: 'محاولة غير مصرح بها للموافقة على دمج Sandbox من خارج دور المطور.',
      });
      throw new Error('Only an authenticated developer may approve or reject sandbox change-sets.');
    }

    const safeApprovalId = assertSafeSandboxId(approvalId);
    const approvals = this.loadApprovals(sandboxId);
    const target = approvals.find((a) => a.approvalId === safeApprovalId);
    if (!target) {
      throw new Error(`Approval request "${safeApprovalId}" not found.`);
    }
    if (target.status !== 'pending') {
      throw new Error(`Approval request "${safeApprovalId}" is already "${target.status}".`);
    }

    if (decision === 'approve') {
      const currentDiff = this.getDiff(sandboxId, { recordAudit: false });
      if (currentDiff.changeSetHash !== target.changeSetHash) {
        target.status = 'stale';
        this.saveApprovals(sandboxId, approvals);
        this.appendAudit(sandboxId, {
          actorRole: 'developer',
          actorId: actor.actorId,
          action: 'approval_stale',
          approvalId: safeApprovalId,
          changeSetHash: target.changeSetHash,
          outcome: 'blocked',
          summary: `رُفضت الموافقة لأن Sandbox تغيرت بعد إصدار Diff (${target.changeSetHash.slice(0, 12)} ≠ ${currentDiff.changeSetHash.slice(0, 12)}).`,
        });
        const staleErr = new Error(
          'Sandbox files changed after this Diff was generated; request a fresh Diff and approval.'
        );
        (staleErr as Error & { statusCode?: number }).statusCode = 409;
        throw staleErr;
      }
      target.status = 'approved_awaiting_merge';
    } else {
      target.status = 'rejected';
    }

    target.decidedByRole = 'developer';
    target.decidedByActorId = actor.actorId;
    target.decidedAt = new Date().toISOString();
    if (actor.note) {
      target.decisionNote = scrubSensitiveText(actor.note).slice(0, 300);
    }
    this.saveApprovals(sandboxId, approvals);

    this.appendAudit(sandboxId, {
      actorRole: 'developer',
      actorId: actor.actorId,
      action: decision === 'approve' ? 'approval_approve' : 'approval_reject',
      approvalId: safeApprovalId,
      changeSetHash: target.changeSetHash,
      outcome: 'ok',
      summary:
        decision === 'approve'
          ? `اعتماد صريح من المطور لمجموعة التغييرات (${target.changeSetHash.slice(0, 12)}) — لم يتم الدمج في المشروع الأصلي ضمن 7C.`
          : `رفض طلب الموافقة (${safeApprovalId}) من المطور.`,
    });

    return target;
  }

  /**
   * Explicitly records and blocks any merge attempt into original project files during Batch 7C.
   */
  public recordBlockedMergeAttempt(
    sandboxId: string,
    actor: { actorRole: SandboxActorRole; actorId?: string }
  ): never {
    const dir = this.getSandboxDir(sandboxId);
    if (fs.existsSync(path.join(dir, 'meta.json'))) {
      this.appendAudit(sandboxId, {
        actorRole: actor.actorRole,
        actorId: actor.actorId,
        action: 'merge_blocked',
        outcome: 'blocked',
        summary: 'دمج تغييرات Sandbox في ملفات المشروع الأصلية معطّل صراحةً في الدفعة 7C.',
      });
    }
    const err = new Error(
      'Merging sandbox changes into the original workspace is explicitly disabled in Batch 7C.'
    );
    (err as Error & { statusCode?: number }).statusCode = 403;
    throw err;
  }
}
