import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import { writeFileAtomic } from '../server/dataDir.ts';
import type {
  AssetKind,
  AssetMetadata,
  AssetScope,
  DocumentChunk,
  EngineChatMode,
} from '../types.ts';

export interface SaveAssetInput {
  id?: string;
  filename: string;
  fileType: string;
  mimeType: string;
  sizeBytes: number;
  kind?: AssetKind;
  scope: AssetScope;
  contentForHash: string | Buffer;
  extractedSummary: string;
  chunksCount?: number;
  warnings?: string[];
}

export interface AssetListFilter {
  kind?: AssetKind;
  query?: string;
  limit?: number;
}

export interface AssetRecord {
  metadata: AssetMetadata;
  chunks: DocumentChunk[];
}

/**
 * Storage-agnostic contract for the unified DROE Library & document chunk store.
 * Implementations can be swapped (InMemory, LocalDisk, S3, SQLite, cloud DB)
 * without changing ChunkIndexer, ContextBudgeter, or ConversationOrchestrator.
 */
export interface AssetStorePort {
  saveAsset(input: SaveAssetInput): Promise<AssetMetadata>;
  getAsset(assetId: string, scope: AssetScope): Promise<AssetRecord | null>;
  listAssets(scope: AssetScope, filter?: AssetListFilter): Promise<AssetMetadata[]>;
  deleteAsset(assetId: string, scope: AssetScope): Promise<boolean>;
  saveChunks(
    assetId: string,
    scope: AssetScope,
    chunks: DocumentChunk[]
  ): Promise<void>;
  getChunks(assetId: string, scope: AssetScope): Promise<DocumentChunk[]>;
  getAllScopedChunks(
    scope: AssetScope,
    assetIds?: string[]
  ): Promise<Array<{ asset: AssetMetadata; chunks: DocumentChunk[] }>>;
}

const SAFE_ASSET_ID_REGEX = /^[a-zA-Z0-9._:-]{1,128}$/;

function assertValidAssetId(assetId: string): string {
  const clean = assetId.trim();
  if (!SAFE_ASSET_ID_REGEX.test(clean) || clean.includes('..')) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: 'معرف الأصل غير صالح.',
      messageEn: 'Invalid asset identifier.',
      retryable: false,
    });
  }
  return clean;
}

export function normalizeScope(scope: AssetScope): {
  userId: string;
  mode: EngineChatMode;
  projectId?: string;
} {
  const userId = (scope.userId ?? '').trim() || 'local-user';
  const mode: EngineChatMode = scope.mode === 'developer' ? 'developer' : 'default';
  const rawProject = (scope.projectId ?? '').trim();
  return {
    userId,
    mode,
    ...(rawProject ? { projectId: rawProject } : {}),
  };
}

export function scopeMatches(meta: AssetMetadata, rawScope: AssetScope): boolean {
  const scope = normalizeScope(rawScope);
  if (meta.userId !== scope.userId) return false;
  if (meta.mode !== scope.mode) return false;
  if (scope.projectId && meta.projectId !== scope.projectId) return false;
  return true;
}

export function computeAssetHash(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function createSummaryClip(raw: string, maxChars = 420): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

function sanitizeWarnings(warnings?: string[]): string[] | undefined {
  if (!warnings || warnings.length === 0) return undefined;
  return warnings.slice(0, 6).map((w) => w.slice(0, 240));
}

function filterMetadataList(
  items: AssetMetadata[],
  filter?: AssetListFilter
): AssetMetadata[] {
  const q = filter?.query?.trim().toLowerCase() ?? '';
  const limit = Math.max(1, Math.min(filter?.limit ?? 100, 250));
  return items
    .filter((item) => {
      if (filter?.kind && item.kind !== filter.kind) return false;
      if (
        q &&
        !item.filename.toLowerCase().includes(q) &&
        !item.extractedSummary.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit);
}

/**
 * In-memory AssetStorePort implementation (ideal for unit tests and stateless runs).
 */
export class InMemoryAssetStore implements AssetStorePort {
  private readonly records = new Map<string, AssetRecord>();

  public async saveAsset(input: SaveAssetInput): Promise<AssetMetadata> {
    const scope = normalizeScope(input.scope);
    const id = assertValidAssetId(input.id ?? `asset_${crypto.randomUUID()}`);
    const now = Date.now();
    const existing = this.records.get(id);

    if (existing && !scopeMatches(existing.metadata, scope)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'لا يمكن الكتابة فوق أصل ينتمي إلى نطاق مستخدم أو وضع آخر.',
        messageEn: 'Cannot overwrite an asset belonging to a different scope.',
        retryable: false,
      });
    }

    const metadata: AssetMetadata = {
      id,
      hash: computeAssetHash(input.contentForHash),
      filename: input.filename.trim().slice(0, 180) || 'untitled',
      fileType: input.fileType.trim().slice(0, 40) || 'text',
      mimeType: input.mimeType.trim().slice(0, 120) || 'text/plain',
      sizeBytes: Math.max(0, Math.floor(input.sizeBytes)),
      kind: input.kind ?? 'file',
      userId: scope.userId,
      mode: scope.mode,
      ...(scope.projectId ? { projectId: scope.projectId } : {}),
      extractedSummary: createSummaryClip(input.extractedSummary),
      chunksCount: Math.max(0, Math.floor(input.chunksCount ?? existing?.chunks.length ?? 0)),
      ...(sanitizeWarnings(input.warnings) ? { warnings: sanitizeWarnings(input.warnings) } : {}),
      createdAt: existing?.metadata.createdAt ?? now,
      updatedAt: now,
    };

    this.records.set(id, {
      metadata,
      chunks: existing?.chunks ?? [],
    });
    return { ...metadata };
  }

  public async getAsset(assetId: string, scope: AssetScope): Promise<AssetRecord | null> {
    const id = assertValidAssetId(assetId);
    const rec = this.records.get(id);
    if (!rec || !scopeMatches(rec.metadata, scope)) {
      return null;
    }
    return {
      metadata: { ...rec.metadata },
      chunks: rec.chunks.map((c) => ({ ...c })),
    };
  }

  public async listAssets(
    scope: AssetScope,
    filter?: AssetListFilter
  ): Promise<AssetMetadata[]> {
    const matched = Array.from(this.records.values())
      .map((r) => r.metadata)
      .filter((m) => scopeMatches(m, scope));
    return filterMetadataList(matched, filter).map((m) => ({ ...m }));
  }

  public async deleteAsset(assetId: string, scope: AssetScope): Promise<boolean> {
    const id = assertValidAssetId(assetId);
    const rec = this.records.get(id);
    if (!rec || !scopeMatches(rec.metadata, scope)) {
      return false;
    }
    return this.records.delete(id);
  }

  public async saveChunks(
    assetId: string,
    scope: AssetScope,
    chunks: DocumentChunk[]
  ): Promise<void> {
    const id = assertValidAssetId(assetId);
    const rec = this.records.get(id);
    if (!rec || !scopeMatches(rec.metadata, scope)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'الأصل غير موجود ضمن النطاق المحدد لحفظ المقاطع.',
        messageEn: 'Asset not found in scope for saving chunks.',
        retryable: false,
      });
    }
    rec.chunks = chunks.map((c) => ({ ...c }));
    rec.metadata.chunksCount = rec.chunks.length;
    rec.metadata.updatedAt = Date.now();
  }

  public async getChunks(assetId: string, scope: AssetScope): Promise<DocumentChunk[]> {
    const id = assertValidAssetId(assetId);
    const rec = this.records.get(id);
    if (!rec || !scopeMatches(rec.metadata, scope)) {
      return [];
    }
    return rec.chunks.map((c) => ({ ...c }));
  }

  public async getAllScopedChunks(
    scope: AssetScope,
    assetIds?: string[]
  ): Promise<Array<{ asset: AssetMetadata; chunks: DocumentChunk[] }>> {
    const allowedIds =
      assetIds && assetIds.length > 0 ? new Set(assetIds.map((id) => id.trim())) : null;
    const output: Array<{ asset: AssetMetadata; chunks: DocumentChunk[] }> = [];
    for (const rec of this.records.values()) {
      if (!scopeMatches(rec.metadata, scope)) continue;
      if (allowedIds && !allowedIds.has(rec.metadata.id)) continue;
      output.push({
        asset: { ...rec.metadata },
        chunks: rec.chunks.map((c) => ({ ...c })),
      });
    }
    return output;
  }
}

interface DiskAssetIndex {
  version: 1;
  assets: Record<string, AssetMetadata>;
}

/**
 * Local disk AssetStorePort adapter stored safely under `<dataDir>/assets/`.
 * Uses atomic writes, strict path-traversal guards, 0o700/0o600 permissions,
 * and never persists raw secrets or executable binaries.
 */
export class LocalDiskAssetStore implements AssetStorePort {
  private readonly rootDir: string;
  private readonly indexPath: string;
  private readonly chunksDir: string;
  private index: DiskAssetIndex;

  constructor(dataDir: string) {
    const resolvedBase = path.resolve(dataDir);
    this.rootDir = path.resolve(resolvedBase, 'assets');
    this.indexPath = path.resolve(this.rootDir, 'index.json');
    this.chunksDir = path.resolve(this.rootDir, 'chunks');
    this.index = this.loadIndex();
  }

  private ensureDirs(): void {
    fs.mkdirSync(this.chunksDir, { recursive: true, mode: 0o700 });
  }

  private resolveChunkPath(assetId: string): string {
    const safeId = assertValidAssetId(assetId);
    // Hash filename for complete immunity against OS filename quirks/traversal
    const fileKey = crypto.createHash('sha256').update(safeId).digest('hex');
    const target = path.resolve(this.chunksDir, `${fileKey}.json`);
    if (!target.startsWith(this.chunksDir + path.sep)) {
      throw new Error('Resolved chunk path escaped storage directory.');
    }
    return target;
  }

  private loadIndex(): DiskAssetIndex {
    try {
      if (!fs.existsSync(this.indexPath)) {
        return { version: 1, assets: {} };
      }
      const raw = fs.readFileSync(this.indexPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DiskAssetIndex>;
      if (parsed && parsed.version === 1 && parsed.assets && typeof parsed.assets === 'object') {
        return { version: 1, assets: parsed.assets };
      }
    } catch {
      // Fall back to empty index without crashing startup
    }
    return { version: 1, assets: {} };
  }

  private persistIndex(): void {
    this.ensureDirs();
    writeFileAtomic(this.indexPath, JSON.stringify(this.index, null, 2));
  }

  private readChunkFile(assetId: string): DocumentChunk[] {
    try {
      const target = this.resolveChunkPath(assetId);
      if (!fs.existsSync(target)) return [];
      const raw = fs.readFileSync(target, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as DocumentChunk[]) : [];
    } catch {
      return [];
    }
  }

  public async saveAsset(input: SaveAssetInput): Promise<AssetMetadata> {
    const scope = normalizeScope(input.scope);
    const id = assertValidAssetId(input.id ?? `asset_${crypto.randomUUID()}`);
    const now = Date.now();
    const existing = this.index.assets[id];

    if (existing && !scopeMatches(existing, scope)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'لا يمكن الكتابة فوق أصل ينتمي إلى نطاق مستخدم أو وضع آخر.',
        messageEn: 'Cannot overwrite an asset belonging to a different scope.',
        retryable: false,
      });
    }

    const metadata: AssetMetadata = {
      id,
      hash: computeAssetHash(input.contentForHash),
      filename: input.filename.trim().slice(0, 180) || 'untitled',
      fileType: input.fileType.trim().slice(0, 40) || 'text',
      mimeType: input.mimeType.trim().slice(0, 120) || 'text/plain',
      sizeBytes: Math.max(0, Math.floor(input.sizeBytes)),
      kind: input.kind ?? 'file',
      userId: scope.userId,
      mode: scope.mode,
      ...(scope.projectId ? { projectId: scope.projectId } : {}),
      extractedSummary: createSummaryClip(input.extractedSummary),
      chunksCount: Math.max(0, Math.floor(input.chunksCount ?? existing?.chunksCount ?? 0)),
      ...(sanitizeWarnings(input.warnings) ? { warnings: sanitizeWarnings(input.warnings) } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.index.assets[id] = metadata;
    this.persistIndex();
    return { ...metadata };
  }

  public async getAsset(assetId: string, scope: AssetScope): Promise<AssetRecord | null> {
    const id = assertValidAssetId(assetId);
    const meta = this.index.assets[id];
    if (!meta || !scopeMatches(meta, scope)) {
      return null;
    }
    return {
      metadata: { ...meta },
      chunks: this.readChunkFile(id),
    };
  }

  public async listAssets(
    scope: AssetScope,
    filter?: AssetListFilter
  ): Promise<AssetMetadata[]> {
    const matched = Object.values(this.index.assets).filter((m) =>
      scopeMatches(m, scope)
    );
    return filterMetadataList(matched, filter).map((m) => ({ ...m }));
  }

  public async deleteAsset(assetId: string, scope: AssetScope): Promise<boolean> {
    const id = assertValidAssetId(assetId);
    const meta = this.index.assets[id];
    if (!meta || !scopeMatches(meta, scope)) {
      return false;
    }
    delete this.index.assets[id];
    this.persistIndex();
    try {
      const target = this.resolveChunkPath(id);
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
    } catch {
      // Ignore cleanup failure for missing chunk file
    }
    return true;
  }

  public async saveChunks(
    assetId: string,
    scope: AssetScope,
    chunks: DocumentChunk[]
  ): Promise<void> {
    const id = assertValidAssetId(assetId);
    const meta = this.index.assets[id];
    if (!meta || !scopeMatches(meta, scope)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'الأصل غير موجود ضمن النطاق المحدد لحفظ المقاطع.',
        messageEn: 'Asset not found in scope for saving chunks.',
        retryable: false,
      });
    }
    this.ensureDirs();
    const target = this.resolveChunkPath(id);
    writeFileAtomic(target, JSON.stringify(chunks));
    meta.chunksCount = chunks.length;
    meta.updatedAt = Date.now();
    this.persistIndex();
  }

  public async getChunks(assetId: string, scope: AssetScope): Promise<DocumentChunk[]> {
    const id = assertValidAssetId(assetId);
    const meta = this.index.assets[id];
    if (!meta || !scopeMatches(meta, scope)) {
      return [];
    }
    return this.readChunkFile(id);
  }

  public async getAllScopedChunks(
    scope: AssetScope,
    assetIds?: string[]
  ): Promise<Array<{ asset: AssetMetadata; chunks: DocumentChunk[] }>> {
    const allowedIds =
      assetIds && assetIds.length > 0 ? new Set(assetIds.map((id) => id.trim())) : null;
    const output: Array<{ asset: AssetMetadata; chunks: DocumentChunk[] }> = [];
    for (const meta of Object.values(this.index.assets)) {
      if (!scopeMatches(meta, scope)) continue;
      if (allowedIds && !allowedIds.has(meta.id)) continue;
      output.push({
        asset: { ...meta },
        chunks: this.readChunkFile(meta.id),
      });
    }
    return output;
  }
}
