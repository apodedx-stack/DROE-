import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../server/dataDir.ts';
import type { EngineMessage, SessionDigestState } from '../types.ts';

const DEFAULT_MAX_DIGEST_CHARS = 1_600;
const DEFAULT_MAX_DIGEST_SESSIONS = 200;
const MAX_LINE_CHARS = 160;

function compactSnippet(raw: string, maxLen = MAX_LINE_CHARS): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function summarizeMessageLine(msg: EngineMessage): string {
  const label = msg.role === 'user' ? 'المستخدم' : 'DROE';
  return `- ${label}: ${compactSnippet(msg.content)}`;
}

/**
 * Deterministic, zero-cost SessionDigest manager that compresses overflowed
 * conversation messages into compact, updatable summaries keyed strictly by
 * the isolated 4-tuple scope (userId, mode, projectId, conversationId).
 */
export class SessionDigestStore {
  private readonly digests = new Map<string, SessionDigestState>();
  private readonly maxDigestChars: number;
  private readonly maxSessions: number;
  private readonly storePath?: string;

  constructor(options: {
    dataDir?: string;
    maxDigestChars?: number;
    maxSessions?: number;
  } = {}) {
    this.maxDigestChars = Math.max(400, Math.min(options.maxDigestChars ?? DEFAULT_MAX_DIGEST_CHARS, 4_000));
    this.maxSessions = Math.max(10, Math.min(options.maxSessions ?? DEFAULT_MAX_DIGEST_SESSIONS, 1_000));
    if (options.dataDir) {
      this.storePath = path.resolve(options.dataDir, 'session-digests.json');
      this.loadFromDisk();
    }
  }

  private loadFromDisk(): void {
    if (!this.storePath) return;
    try {
      if (!fs.existsSync(this.storePath)) return;
      const raw = fs.readFileSync(this.storePath, 'utf8');
      const parsed = JSON.parse(raw) as {
        version?: number;
        digests?: Record<string, SessionDigestState>;
      };
      if (parsed && parsed.version === 1 && parsed.digests && typeof parsed.digests === 'object') {
        for (const [key, state] of Object.entries(parsed.digests)) {
          if (state && typeof state.summary === 'string') {
            this.digests.set(key, state);
          }
        }
      }
    } catch {
      // Ignore corrupt digest file on boot
    }
  }

  private persistToDisk(): void {
    if (!this.storePath) return;
    try {
      const obj: Record<string, SessionDigestState> = {};
      for (const [k, v] of this.digests.entries()) {
        obj[k] = v;
      }
      writeFileAtomic(
        this.storePath,
        JSON.stringify({ version: 1, digests: obj }, null, 2)
      );
    } catch {
      // Non-fatal; in-memory digest remains intact
    }
  }

  private enforceCapacity(): void {
    while (this.digests.size > this.maxSessions) {
      const oldestKey = this.digests.keys().next().value;
      if (oldestKey === undefined) break;
      this.digests.delete(oldestKey);
    }
  }

  public getDigest(sessionKey: string): SessionDigestState | null {
    const state = this.digests.get(sessionKey.trim());
    return state ? { ...state } : null;
  }

  public deleteDigest(sessionKey: string): boolean {
    const deleted = this.digests.delete(sessionKey.trim());
    if (deleted) {
      this.persistToDisk();
    }
    return deleted;
  }

  /**
   * Incrementally folds overflow messages into the session digest, deduplicating
   * identical entries and capping total length while retaining the newest facts.
   */
  public updateDigest(
    sessionKey: string,
    overflowMessages: EngineMessage[]
  ): SessionDigestState | null {
    const key = sessionKey.trim();
    if (!key || overflowMessages.length === 0) {
      return this.getDigest(key);
    }

    const now = Date.now();
    const existing = this.digests.get(key);
    const existingLines = existing
      ? existing.summary.split('\n').map((l) => l.trim()).filter(Boolean)
      : [];
    const seen = new Set<string>(existingLines);
    const mergedLines = [...existingLines];
    let newlyCompressed = 0;

    for (const msg of overflowMessages) {
      if (msg.role !== 'user' && msg.role !== 'assistant') continue;
      if (!msg.content || !msg.content.trim()) continue;
      const line = summarizeMessageLine(msg);
      if (!seen.has(line)) {
        seen.add(line);
        mergedLines.push(line);
        newlyCompressed += 1;
      }
    }

    if (newlyCompressed === 0 && existing) {
      return { ...existing };
    }

    // Keep the most recent digest lines within the character budget
    const kept: string[] = [];
    let runningChars = 0;
    for (let i = mergedLines.length - 1; i >= 0; i -= 1) {
      const line = mergedLines[i];
      const cost = line.length + (kept.length > 0 ? 1 : 0);
      if (runningChars + cost > this.maxDigestChars && kept.length > 0) {
        break;
      }
      runningChars += cost;
      kept.unshift(line);
    }

    const nextState: SessionDigestState = {
      sessionKey: key,
      summary: kept.join('\n'),
      compressedMessageCount: (existing?.compressedMessageCount ?? 0) + newlyCompressed,
      lastCompressedAt: now,
      updatedAt: now,
    };

    // Refresh LRU order
    this.digests.delete(key);
    this.digests.set(key, nextState);
    this.enforceCapacity();
    this.persistToDisk();

    return { ...nextState };
  }

  public buildDigestPromptBlock(sessionKey: string): string | undefined {
    const state = this.digests.get(sessionKey.trim());
    if (!state || !state.summary.trim()) {
      return undefined;
    }
    return [
      `[ملخص مضغوط للرسائل الأقدم في نفس الجلسة (${state.compressedMessageCount} رسالة مضغوطة)]`,
      state.summary,
    ].join('\n');
  }
}
