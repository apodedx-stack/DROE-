import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SessionDigestStore } from '../../context/SessionDigest.ts';
import { writeFileAtomic } from '../../server/dataDir.ts';
import type { EngineMessage, SessionDigestState } from '../../types.ts';
import { sanitizeWorkerLogText } from '../trainingWorkerPort.ts';
import type { DevExecutionPlan } from './devPlanner.ts';

const SAFE_SESSION_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;
const DEFAULT_MAX_ACTIVE_MESSAGES = 24;
const DEFAULT_MAX_SESSIONS = 100;
const DEFAULT_MAX_DECISIONS = 200;
const DEFAULT_MAX_PLANS = 100;

const EXTRA_SECRET_SCRUB_REGEX =
  /\b(AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{20,}|ghp_[0-9A-Za-z]{20,}|Bearer\s+[0-9A-Za-z._~+/-]{12,})\b/g;

function scrubText(raw: string, maxLen = 16_000): string {
  const cleaned = sanitizeWorkerLogText(raw).replace(EXTRA_SECRET_SCRUB_REGEX, '[REDACTED]');
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

export interface DevToolTraceRecord {
  callId: string;
  tool: string;
  riskTier: 'read' | 'sandbox_write' | 'approval_required' | 'prohibited';
  ok: boolean;
  durationMs: number;
  summary: string;
  timestamp: number;
}

export interface DevChatMessageRecord {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  providerId?: string;
  modelId?: string;
  isTemporaryProvider?: boolean;
  toolTraces?: DevToolTraceRecord[];
}

export interface DevSessionSummary {
  sessionId: string;
  title: string;
  projectId: string | null;
  messageCount: number;
  compressedMessageCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface DevSessionRecord extends DevSessionSummary {
  schemaVersion: 1;
  messages: DevChatMessageRecord[];
}

export interface DevDecisionRecord {
  decisionId: string;
  sessionId: string | null;
  projectId: string | null;
  title: string;
  rationale: string;
  createdAt: number;
}

export interface DevMemoryStorageInfo {
  rootDir: string;
  storageMode: 'local_disk';
  /** Honestly false on local/ephemeral filesystems until external durable storage is wired. */
  durabilityVerified: false;
  noteAr: string;
}

function assertValidSessionId(sessionId: string): string {
  const trimmed = sessionId.trim();
  if (!SAFE_SESSION_ID_REGEX.test(trimmed)) {
    throw new Error('Invalid dev session identifier.');
  }
  return trimmed;
}

/**
 * Isolated persistent memory & continuity store for the Self-Development Agent.
 *
 * Stored exclusively under `<DROE_DATA_DIR>/selfdev-agent/` so it never mixes
 * with normal user chats. Uses atomic writes and reuses `SessionDigestStore`
 * to compress overflowed history without dropping older architectural facts.
 */
export class DevMemoryStore {
  public readonly rootDir: string;
  private readonly sessionsDir: string;
  private readonly indexPath: string;
  private readonly decisionsPath: string;
  private readonly plansPath: string;
  private readonly digestStore: SessionDigestStore;
  private readonly maxActiveMessages: number;
  private readonly maxSessions: number;
  private readonly maxDecisions: number;
  private readonly maxPlans: number;

  private sessionIndex = new Map<string, DevSessionSummary>();
  private decisions: DevDecisionRecord[] = [];
  private plans: DevExecutionPlan[] = [];

  constructor(
    dataDir: string,
    options: {
      maxActiveMessages?: number;
      maxSessions?: number;
      maxDecisions?: number;
      maxPlans?: number;
    } = {}
  ) {
    this.rootDir = path.resolve(dataDir, 'selfdev-agent');
    this.sessionsDir = path.resolve(this.rootDir, 'sessions');
    this.indexPath = path.resolve(this.rootDir, 'sessions-index.json');
    this.decisionsPath = path.resolve(this.rootDir, 'decisions.json');
    this.plansPath = path.resolve(this.rootDir, 'plans.json');
    this.maxActiveMessages = Math.max(6, Math.min(options.maxActiveMessages ?? DEFAULT_MAX_ACTIVE_MESSAGES, 120));
    this.maxSessions = Math.max(5, Math.min(options.maxSessions ?? DEFAULT_MAX_SESSIONS, 500));
    this.maxDecisions = Math.max(10, Math.min(options.maxDecisions ?? DEFAULT_MAX_DECISIONS, 1000));
    this.maxPlans = Math.max(10, Math.min(options.maxPlans ?? DEFAULT_MAX_PLANS, 500));

    fs.mkdirSync(this.sessionsDir, { recursive: true, mode: 0o700 });
    this.digestStore = new SessionDigestStore({ dataDir: this.rootDir });

    this.loadIndex();
    this.loadDecisions();
    this.loadPlans();
  }

  public getStorageInfo(): DevMemoryStorageInfo {
    return {
      rootDir: this.rootDir,
      storageMode: 'local_disk',
      durabilityVerified: false,
      noteAr:
        'تُحفظ جلسات وقرارات الوكيل ذرّياً داخل DROE_DATA_DIR/selfdev-agent/. التخزين المحلي مؤقت في بيئات الاستضافة المجانية ما لم يُربط بقرص دائم.',
    };
  }

  private resolveSessionFilePath(sessionId: string): string {
    const safeId = assertValidSessionId(sessionId);
    const resolved = path.resolve(this.sessionsDir, `${safeId}.json`);
    if (!resolved.startsWith(this.sessionsDir + path.sep)) {
      throw new Error('Resolved session path escaped sessions directory.');
    }
    return resolved;
  }

  private loadIndex(): void {
    try {
      if (!fs.existsSync(this.indexPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.indexPath, 'utf8')) as {
        schemaVersion?: number;
        sessions?: DevSessionSummary[];
      };
      if (parsed?.schemaVersion === 1 && Array.isArray(parsed.sessions)) {
        for (const item of parsed.sessions) {
          if (item && typeof item.sessionId === 'string' && SAFE_SESSION_ID_REGEX.test(item.sessionId)) {
            this.sessionIndex.set(item.sessionId, item);
          }
        }
      }
    } catch {
      // Ignore corrupt index on startup; sessions remain safely isolated
    }
  }

  private persistIndex(): void {
    const sessions = Array.from(this.sessionIndex.values()).sort(
      (a, b) => b.updatedAt - a.updatedAt
    );
    writeFileAtomic(
      this.indexPath,
      JSON.stringify({ schemaVersion: 1, updatedAt: Date.now(), sessions }, null, 2)
    );
  }

  private loadDecisions(): void {
    try {
      if (!fs.existsSync(this.decisionsPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.decisionsPath, 'utf8')) as {
        schemaVersion?: number;
        decisions?: DevDecisionRecord[];
      };
      if (parsed?.schemaVersion === 1 && Array.isArray(parsed.decisions)) {
        this.decisions = parsed.decisions.filter(
          (d) => d && typeof d.decisionId === 'string' && typeof d.title === 'string'
        );
      }
    } catch {
      this.decisions = [];
    }
  }

  private persistDecisions(): void {
    writeFileAtomic(
      this.decisionsPath,
      JSON.stringify({ schemaVersion: 1, updatedAt: Date.now(), decisions: this.decisions }, null, 2)
    );
  }

  private loadPlans(): void {
    try {
      if (!fs.existsSync(this.plansPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.plansPath, 'utf8')) as {
        schemaVersion?: number;
        plans?: DevExecutionPlan[];
      };
      if (parsed?.schemaVersion === 1 && Array.isArray(parsed.plans)) {
        this.plans = parsed.plans.filter(
          (p) => p && typeof p.planId === 'string' && typeof p.goal === 'string'
        );
      }
    } catch {
      this.plans = [];
    }
  }

  private persistPlans(): void {
    writeFileAtomic(
      this.plansPath,
      JSON.stringify({ schemaVersion: 1, updatedAt: Date.now(), plans: this.plans }, null, 2)
    );
  }

  private enforceSessionLimit(): void {
    if (this.sessionIndex.size <= this.maxSessions) return;
    const sorted = Array.from(this.sessionIndex.values()).sort(
      (a, b) => a.updatedAt - b.updatedAt
    );
    while (this.sessionIndex.size > this.maxSessions && sorted.length > 0) {
      const oldest = sorted.shift()!;
      this.deleteSession(oldest.sessionId);
    }
  }

  public createSession(options: {
    sessionId?: string;
    title?: string;
    projectId?: string | null;
  } = {}): DevSessionRecord {
    const sessionId = options.sessionId
      ? assertValidSessionId(options.sessionId)
      : `sdev_${crypto.randomBytes(8).toString('hex')}`;
    const existing = this.getSession(sessionId);
    if (existing) return existing;

    const now = Date.now();
    const record: DevSessionRecord = {
      schemaVersion: 1,
      sessionId,
      title: scrubText(options.title?.trim() || 'جلسة تطوير جديدة', 120),
      projectId: options.projectId ? scrubText(options.projectId, 64) : null,
      messageCount: 0,
      compressedMessageCount: 0,
      createdAt: now,
      updatedAt: now,
      messages: [],
    };

    writeFileAtomic(this.resolveSessionFilePath(sessionId), JSON.stringify(record, null, 2));
    this.sessionIndex.set(sessionId, this.toSummary(record));
    this.enforceSessionLimit();
    this.persistIndex();
    return record;
  }

  private toSummary(record: DevSessionRecord): DevSessionSummary {
    return {
      sessionId: record.sessionId,
      title: record.title,
      projectId: record.projectId,
      messageCount: record.messageCount,
      compressedMessageCount: record.compressedMessageCount,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  public getSession(sessionId: string): DevSessionRecord | null {
    let filePath: string;
    try {
      filePath = this.resolveSessionFilePath(sessionId);
    } catch {
      return null;
    }
    try {
      if (!fs.existsSync(filePath)) return null;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as DevSessionRecord;
      if (!parsed || parsed.schemaVersion !== 1 || !Array.isArray(parsed.messages)) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  public listSessions(): DevSessionSummary[] {
    return Array.from(this.sessionIndex.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  public getSessionDigest(sessionId: string): SessionDigestState | null {
    const safeId = assertValidSessionId(sessionId);
    return this.digestStore.getDigest(`selfdev:${safeId}`);
  }

  public getDigestPromptBlock(sessionId: string): string | undefined {
    const safeId = assertValidSessionId(sessionId);
    return this.digestStore.buildDigestPromptBlock(`selfdev:${safeId}`);
  }

  public appendMessage(
    sessionId: string,
    input: {
      role: 'user' | 'assistant';
      content: string;
      providerId?: string;
      modelId?: string;
      isTemporaryProvider?: boolean;
      toolTraces?: DevToolTraceRecord[];
    }
  ): DevSessionRecord {
    const safeId = assertValidSessionId(sessionId);
    const session = this.getSession(safeId) ?? this.createSession({ sessionId: safeId });
    const now = Date.now();
    const cleanContent = scrubText(input.content);

    const msg: DevChatMessageRecord = {
      id: `msg_${crypto.randomBytes(6).toString('hex')}`,
      role: input.role,
      content: cleanContent,
      createdAt: now,
      ...(input.providerId ? { providerId: input.providerId } : {}),
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(input.isTemporaryProvider !== undefined
        ? { isTemporaryProvider: input.isTemporaryProvider }
        : {}),
      ...(input.toolTraces && input.toolTraces.length > 0
        ? {
            toolTraces: input.toolTraces.map((t) => ({
              ...t,
              summary: scrubText(t.summary, 600),
            })),
          }
        : {}),
    };

    session.messages.push(msg);

    // Derive session title automatically from the first user prompt
    if (
      input.role === 'user' &&
      session.messageCount === 0 &&
      session.title === 'جلسة تطوير جديدة'
    ) {
      session.title = scrubText(cleanContent.replace(/\s+/g, ' '), 72);
    }

    // Fold older overflow turns into SessionDigestStore to keep prompt context tight
    if (session.messages.length > this.maxActiveMessages) {
      const overflowCount = session.messages.length - this.maxActiveMessages;
      const overflow = session.messages.splice(0, overflowCount);
      const engineMsgs: EngineMessage[] = overflow.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        language: /[\u0600-\u06FF]/.test(m.content) ? 'ar' : 'en',
        createdAt: m.createdAt,
      }));
      const digest = this.digestStore.updateDigest(`selfdev:${safeId}`, engineMsgs);
      session.compressedMessageCount = digest?.compressedMessageCount ?? session.compressedMessageCount + overflow.length;
    }

    session.messageCount += 1;
    session.updatedAt = now;

    writeFileAtomic(this.resolveSessionFilePath(safeId), JSON.stringify(session, null, 2));
    this.sessionIndex.set(safeId, this.toSummary(session));
    this.persistIndex();
    return session;
  }

  public deleteSession(sessionId: string): boolean {
    let filePath: string;
    let safeId: string;
    try {
      safeId = assertValidSessionId(sessionId);
      filePath = this.resolveSessionFilePath(safeId);
    } catch {
      return false;
    }
    const hadIndex = this.sessionIndex.delete(safeId);
    let removedFile = false;
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        removedFile = true;
      }
    } catch {
      // Non-fatal
    }
    this.digestStore.deleteDigest(`selfdev:${safeId}`);
    if (hadIndex) {
      this.persistIndex();
    }
    return hadIndex || removedFile;
  }

  public recordDecision(input: {
    sessionId?: string | null;
    projectId?: string | null;
    title: string;
    rationale: string;
  }): DevDecisionRecord {
    const decision: DevDecisionRecord = {
      decisionId: `dec_${crypto.randomBytes(6).toString('hex')}`,
      sessionId: input.sessionId ? assertValidSessionId(input.sessionId) : null,
      projectId: input.projectId ? scrubText(input.projectId, 64) : null,
      title: scrubText(input.title, 180),
      rationale: scrubText(input.rationale, 2_000),
      createdAt: Date.now(),
    };
    this.decisions.unshift(decision);
    if (this.decisions.length > this.maxDecisions) {
      this.decisions = this.decisions.slice(0, this.maxDecisions);
    }
    this.persistDecisions();
    return decision;
  }

  public listDecisions(limit = 30): DevDecisionRecord[] {
    const safeLimit = Math.max(1, Math.min(limit, 200));
    return this.decisions.slice(0, safeLimit);
  }

  public savePlan(plan: DevExecutionPlan): DevExecutionPlan {
    this.plans = [plan, ...this.plans.filter((p) => p.planId !== plan.planId)];
    if (this.plans.length > this.maxPlans) {
      this.plans = this.plans.slice(0, this.maxPlans);
    }
    this.persistPlans();
    return plan;
  }

  public getPlan(planId: string): DevExecutionPlan | null {
    const clean = planId.trim();
    if (!SAFE_SESSION_ID_REGEX.test(clean)) return null;
    return this.plans.find((p) => p.planId === clean) ?? null;
  }

  public listPlans(options: { sessionId?: string; limit?: number } = {}): DevExecutionPlan[] {
    const safeLimit = Math.max(1, Math.min(options.limit ?? 30, 200));
    const filtered = options.sessionId
      ? this.plans.filter((p) => p.sessionId === options.sessionId)
      : this.plans;
    return filtered.slice(0, safeLimit);
  }

  public getStats() {
    return {
      ...this.getStorageInfo(),
      sessionsCount: this.sessionIndex.size,
      decisionsCount: this.decisions.length,
      plansCount: this.plans.length,
    };
  }
}
