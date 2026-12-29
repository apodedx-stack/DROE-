import type {
  AssetKind,
  AssetMetadata,
  AssetScope,
  ChunkSearchResult,
  DocumentChunk,
} from '../types.ts';
import type { AssetStorePort } from './AssetStorePort.ts';

const ARABIC_DIACRITICS_REGEX = /[\u064B-\u065F\u0670]/g;
const ARABIC_TATWEEL_REGEX = /\u0640/g;
const NON_WORD_REGEX = /[^\p{L}\p{N}_]+/gu;

const STOP_WORDS = new Set([
  'في', 'من', 'الى', 'على', 'عن', 'مع', 'هذا', 'هذه', 'ذلك', 'تلك',
  'التي', 'الذي', 'الذين', 'كان', 'كانت', 'يكون', 'هو', 'هي', 'هم',
  'ان', 'او', 'ثم', 'ما', 'لا', 'لم', 'لن', 'قد', 'كل', 'بعض', 'غير',
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had',
  'her', 'was', 'one', 'our', 'out', 'has', 'have', 'from', 'that', 'this',
  'with', 'into', 'your', 'about', 'what', 'when', 'where', 'which', 'how',
]);

export function normalizeArabicAndEnglish(raw: string): string {
  return raw
    .toLowerCase()
    .replace(ARABIC_DIACRITICS_REGEX, '')
    .replace(ARABIC_TATWEEL_REGEX, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه');
}

function lightStem(token: string): string {
  // Light Arabic prefix stripping (definite article / single-letter conjunctions)
  if (/^[\u0600-\u06FF]+$/.test(token) && token.length > 4) {
    if (token.startsWith('وال') || token.startsWith('بال') || token.startsWith('كال') || token.startsWith('فال')) {
      return token.slice(3);
    }
    if (token.startsWith('ال') || token.startsWith('لل')) {
      return token.slice(2);
    }
    if (
      (token.startsWith('و') || token.startsWith('ب') || token.startsWith('ل') || token.startsWith('ف')) &&
      token.length > 5
    ) {
      return token.slice(1);
    }
  }
  return token;
}

export function tokenizeBilingual(raw: string): string[] {
  const normalized = normalizeArabicAndEnglish(raw);
  const parts = normalized.split(NON_WORD_REGEX);
  const tokens: string[] = [];
  for (const part of parts) {
    if (!part || part.length < 2) continue;
    if (STOP_WORDS.has(part)) continue;
    const stemmed = lightStem(part);
    if (stemmed.length >= 2 && !STOP_WORDS.has(stemmed)) {
      tokens.push(stemmed);
    }
  }
  return tokens;
}

export function estimateTokenCount(text: string): number {
  // Practical conservative estimate for mixed Arabic/English text
  return Math.max(1, Math.ceil(text.length / 3.2));
}

export interface ChunkIndexerOptions {
  chunkSizeChars?: number;
  overlapChars?: number;
  maxChunksPerAsset?: number;
}

const DEFAULT_CHUNK_SIZE = 1_200;
const DEFAULT_OVERLAP = 180;
const DEFAULT_MAX_CHUNKS = 300;

/**
 * Splits large documents into overlapping chunks and supports zero-cost
 * Arabic/English BM25 retrieval strictly scoped via AssetStorePort.
 */
export class ChunkIndexer {
  private readonly store: AssetStorePort;
  private readonly chunkSizeChars: number;
  private readonly overlapChars: number;
  private readonly maxChunksPerAsset: number;

  constructor(store: AssetStorePort, options: ChunkIndexerOptions = {}) {
    this.store = store;
    this.chunkSizeChars = Math.max(300, Math.min(options.chunkSizeChars ?? DEFAULT_CHUNK_SIZE, 4_000));
    this.overlapChars = Math.max(
      0,
      Math.min(options.overlapChars ?? DEFAULT_OVERLAP, Math.floor(this.chunkSizeChars / 3))
    );
    this.maxChunksPerAsset = Math.max(10, Math.min(options.maxChunksPerAsset ?? DEFAULT_MAX_CHUNKS, 1_000));
  }

  public chunkText(assetId: string, rawText: string): DocumentChunk[] {
    const clean = rawText.replace(/\u0000/g, '').trim();
    if (!clean) return [];

    const chunks: DocumentChunk[] = [];
    let cursor = 0;
    let index = 0;

    while (cursor < clean.length && index < this.maxChunksPerAsset) {
      const hardEnd = Math.min(clean.length, cursor + this.chunkSizeChars);
      let end = hardEnd;

      // Prefer breaking on paragraph, newline, or sentence boundaries
      if (hardEnd < clean.length) {
        const searchWindowStart = Math.max(cursor + Math.floor(this.chunkSizeChars * 0.6), cursor + 1);
        const windowSlice = clean.slice(searchWindowStart, hardEnd);
        const lastDoubleNl = windowSlice.lastIndexOf('\n\n');
        const lastNl = windowSlice.lastIndexOf('\n');
        const lastPeriod = Math.max(
          windowSlice.lastIndexOf('. '),
          windowSlice.lastIndexOf('؟ '),
          windowSlice.lastIndexOf('! '),
          windowSlice.lastIndexOf('۔')
        );
        const lastSpace = windowSlice.lastIndexOf(' ');

        const relBreak =
          lastDoubleNl >= 0
            ? lastDoubleNl + 2
            : lastNl >= 0
              ? lastNl + 1
              : lastPeriod >= 0
                ? lastPeriod + 2
                : lastSpace >= 0
                  ? lastSpace + 1
                  : -1;

        if (relBreak > 0) {
          end = searchWindowStart + relBreak;
        }
      }

      const slice = clean.slice(cursor, end).trim();
      if (slice) {
        chunks.push({
          id: `${assetId}#c${index}`,
          assetId,
          index,
          text: slice,
          tokenEstimate: estimateTokenCount(slice),
          charStart: cursor,
          charEnd: end,
        });
        index += 1;
      }

      if (end >= clean.length) {
        break;
      }

      const nextCursor = Math.max(end - this.overlapChars, cursor + 1);
      cursor = nextCursor;
    }

    return chunks;
  }

  public async indexAsset(input: {
    id?: string;
    filename: string;
    fileType: string;
    mimeType: string;
    sizeBytes: number;
    kind?: AssetKind;
    scope: AssetScope;
    fullText: string;
    warnings?: string[];
  }): Promise<{ metadata: AssetMetadata; chunks: DocumentChunk[] }> {
    const saved = await this.store.saveAsset({
      id: input.id,
      filename: input.filename,
      fileType: input.fileType,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      kind: input.kind ?? 'file',
      scope: input.scope,
      contentForHash: input.fullText,
      extractedSummary: input.fullText,
      warnings: input.warnings,
    });

    const chunks = this.chunkText(saved.id, input.fullText);
    await this.store.saveChunks(saved.id, input.scope, chunks);

    return {
      metadata: {
        ...saved,
        chunksCount: chunks.length,
      },
      chunks,
    };
  }

  public async search(
    query: string,
    options: {
      scope: AssetScope;
      assetIds?: string[];
      limit?: number;
    }
  ): Promise<ChunkSearchResult[]> {
    const queryTokens = tokenizeBilingual(query);
    if (queryTokens.length === 0) return [];
    const uniqueQueryTerms = Array.from(new Set(queryTokens));

    const scopedBuckets = await this.store.getAllScopedChunks(
      options.scope,
      options.assetIds
    );
    if (scopedBuckets.length === 0) return [];

    // Prepare tokenized corpus for BM25
    const docs: Array<{
      asset: AssetMetadata;
      chunk: DocumentChunk;
      tf: Map<string, number>;
      len: number;
    }> = [];
    const df = new Map<string, number>();
    let totalLen = 0;

    for (const bucket of scopedBuckets) {
      for (const chunk of bucket.chunks) {
        const tokens = tokenizeBilingual(chunk.text);
        if (tokens.length === 0) continue;
        const tf = new Map<string, number>();
        for (const t of tokens) {
          tf.set(t, (tf.get(t) ?? 0) + 1);
        }
        for (const term of tf.keys()) {
          df.set(term, (df.get(term) ?? 0) + 1);
        }
        totalLen += tokens.length;
        docs.push({ asset: bucket.asset, chunk, tf, len: tokens.length });
      }
    }

    if (docs.length === 0) return [];
    const avgDl = totalLen / docs.length || 1;
    const N = docs.length;
    const k1 = 1.5;
    const b = 0.75;

    const normalizedQuery = normalizeArabicAndEnglish(query).trim();
    const results: ChunkSearchResult[] = [];

    for (const doc of docs) {
      let score = 0;
      for (const term of uniqueQueryTerms) {
        const freq = doc.tf.get(term) ?? 0;
        if (freq === 0) continue;
        const docFreq = df.get(term) ?? 0;
        const idf = Math.log((N - docFreq + 0.5) / (docFreq + 0.5) + 1);
        const tfNorm =
          (freq * (k1 + 1)) / (freq + k1 * (1 - b + (b * doc.len) / avgDl));
        score += idf * tfNorm;
      }

      if (score <= 0) continue;

      // Small exact phrase boost for precision on Arabic/English titles & identifiers
      if (
        normalizedQuery.length >= 4 &&
        normalizeArabicAndEnglish(doc.chunk.text).includes(normalizedQuery)
      ) {
        score += 1.25;
      }

      results.push({
        assetId: doc.asset.id,
        filename: doc.asset.filename,
        fileType: doc.asset.fileType,
        chunkId: doc.chunk.id,
        chunkIndex: doc.chunk.index,
        text: doc.chunk.text,
        score: Math.round(score * 1000) / 1000,
      });
    }

    const limit = Math.max(1, Math.min(options.limit ?? 5, 12));
    return results.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  public async removeAsset(assetId: string, scope: AssetScope): Promise<boolean> {
    return this.store.deleteAsset(assetId, scope);
  }
}
