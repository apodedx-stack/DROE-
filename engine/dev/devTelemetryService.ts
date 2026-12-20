import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizePublicMessage } from '../core/ErrorHandler.ts';

export type LogCategory =
  | 'engine'
  | 'search'
  | 'files'
  | 'media'
  | 'agent'
  | 'studio'
  | 'sync'
  | 'auth'
  | 'dev'
  | 'system';

export interface ServerRequestLogEntry {
  id: string;
  timestamp: number;
  method: string;
  path: string;
  statusCode: number;
  durationMs: number;
  category: LogCategory;
}

export interface ServerErrorLogEntry {
  id: string;
  timestamp: number;
  source: LogCategory;
  code: string;
  messageAr: string;
  messageEn: string;
}

export interface SystemAuditEvent {
  id: string;
  timestamp: number;
  level: 'info' | 'warn' | 'error';
  category: LogCategory;
  action: string;
  detail: string;
}

export interface DevelopmentJournalEntry {
  id: string;
  timestamp: number;
  title: string;
  summary: string;
  changedFiles: string[];
  completedFeatures: string[];
  remainingItems: string[];
  testSummary?: string;
}

export interface DevelopmentDiagnosticRecord {
  id: string;
  timestamp: number;
  kind: 'health' | 'connections' | 'typescript' | 'tests';
  passed: boolean;
  durationMs: number;
  summary: string;
}

export interface DeveloperCheckpoint {
  id: string;
  label: string;
  createdAt: number;
  checksum: string;
  activeProviderOverride: string | null;
  activeModelOverride: string | null;
  journalCount: number;
}

interface PersistedContinuityState {
  journal: DevelopmentJournalEntry[];
  diagnosticsHistory: DevelopmentDiagnosticRecord[];
  checkpoints: DeveloperCheckpoint[];
}

const MAX_REQUEST_LOGS = 250;
const MAX_ERROR_LOGS = 150;
const MAX_AUDIT_EVENTS = 200;

const INITIAL_JOURNAL_ENTRIES: DevelopmentJournalEntry[] = [
  {
    id: 'dev_base_engine_v1',
    timestamp: Date.parse('2026-12-17T08:00:00Z'),
    title: 'تأسيس نواة محرك DROE والبث المباشر والميزات الأساسية',
    summary:
      'تنفيذ EngineManager وModelManager وOpenWeightHttpProvider ومحرك البحث الموثق ومحلل الملفات وبوابة وكيل المهام.',
    changedFiles: [
      'engine/core/EngineManager.ts',
      'engine/models/ModelManager.ts',
      'engine/providers/OpenWeightHttpProvider.ts',
      'engine/server/apiRouter.ts',
    ],
    completedFeatures: [
      'بث SSE آمن عبر الخادم',
      'استخراج الملفات (PDF/DOCX/XLSX/CSV/Text/Image)',
      'البحث على الويب بمصادر موثقة',
      'بوابة الموافقة الصريحة لوكيل المهام',
    ],
    remainingItems: ['ضبط متغيرات مزود LLM ومزودات الوسائط في بيئة التشغيل'],
    testSummary: '31/31 اختبار آلي ناجح',
  },
  {
    id: 'dev_chat_tools_hub_v1',
    timestamp: Date.parse('2026-12-18T02:11:00Z'),
    title: 'توحيد مركز أدوات محادثة DROE وأيقونة القائمة الثلاثية',
    summary:
      'جمع أدوات الشريط العلوي داخل زر موحد بأيقونة خطوط ثلاثة (Hamburger) على يسار النص مع دعم RTL/LTR الكامل.',
    changedFiles: [
      'src/components/ChatToolsHub.tsx',
      'src/components/TopBar.tsx',
      'src/components/MessageComposer.tsx',
      'src/components/SettingsSheet.tsx',
      'src/App.tsx',
    ],
    completedFeatures: ['مركز الأدوات الموحد بـ 7 مجموعات', 'إغلاق تلقائي ودعم RTL/LTR'],
    remainingItems: [],
    testSummary: 'نجح البناء وtsc و31/31 اختبار والتحقق الحي في Chromium',
  },
];

export class DevTelemetryService {
  public readonly startedAt = Date.now();
  private readonly requestLogs: ServerRequestLogEntry[] = [];
  private readonly errorLogs: ServerErrorLogEntry[] = [];
  private readonly auditEvents: SystemAuditEvent[] = [];
  private readonly continuityFilePath: string;
  private continuityState: PersistedContinuityState;

  constructor(options: { dataDir?: string } = {}) {
    const baseDir = options.dataDir ?? path.resolve(process.cwd(), '.droe-data');
    this.continuityFilePath = path.join(baseDir, 'dev-continuity.json');
    this.continuityState = this.loadContinuityState();

    this.recordAudit({
      level: 'info',
      category: 'system',
      action: 'server_boot',
      detail: 'تم تشغيل خادم DROE وتفعيل طبقة المراقبة والتطوير.',
    });
  }

  private loadContinuityState(): PersistedContinuityState {
    try {
      if (fs.existsSync(this.continuityFilePath)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.continuityFilePath, 'utf8')
        ) as Partial<PersistedContinuityState>;
        if (Array.isArray(parsed.journal)) {
          return {
            journal: parsed.journal,
            diagnosticsHistory: Array.isArray(parsed.diagnosticsHistory)
              ? parsed.diagnosticsHistory
              : [],
            checkpoints: Array.isArray(parsed.checkpoints) ? parsed.checkpoints : [],
          };
        }
      }
    } catch {
      // Fallback to baseline seed if local state is corrupt or absent
    }
    return {
      journal: [...INITIAL_JOURNAL_ENTRIES],
      diagnosticsHistory: [],
      checkpoints: [],
    };
  }

  private persistContinuityState(): void {
    try {
      fs.mkdirSync(path.dirname(this.continuityFilePath), { recursive: true, mode: 0o700 });
      fs.writeFileSync(
        this.continuityFilePath,
        JSON.stringify(this.continuityState, null, 2),
        { encoding: 'utf8', mode: 0o600 }
      );
    } catch {
      // Non-fatal in read-only sandboxes; keeps in-memory state consistent
    }
  }

  public recordRequest(entry: Omit<ServerRequestLogEntry, 'id' | 'timestamp'>): void {
    const cleanPath = sanitizePublicMessage(entry.path.split('?')[0] || '/', '/');
    this.requestLogs.push({
      id: `req_${crypto.randomBytes(4).toString('hex')}`,
      timestamp: Date.now(),
      method: entry.method,
      path: cleanPath,
      statusCode: entry.statusCode,
      durationMs: Math.max(0, Math.round(entry.durationMs)),
      category: entry.category,
    });
    if (this.requestLogs.length > MAX_REQUEST_LOGS) {
      this.requestLogs.shift();
    }
  }

  public recordError(entry: Omit<ServerErrorLogEntry, 'id' | 'timestamp'>): void {
    this.errorLogs.push({
      id: `err_${crypto.randomBytes(4).toString('hex')}`,
      timestamp: Date.now(),
      source: entry.source,
      code: entry.code,
      messageAr: sanitizePublicMessage(entry.messageAr, 'خطأ مسجل في الخادم.'),
      messageEn: sanitizePublicMessage(entry.messageEn, 'Server error recorded.'),
    });
    if (this.errorLogs.length > MAX_ERROR_LOGS) {
      this.errorLogs.shift();
    }
  }

  public recordAudit(entry: Omit<SystemAuditEvent, 'id' | 'timestamp'>): void {
    this.auditEvents.push({
      id: `aud_${crypto.randomBytes(4).toString('hex')}`,
      timestamp: Date.now(),
      level: entry.level,
      category: entry.category,
      action: entry.action,
      detail: sanitizePublicMessage(entry.detail, entry.action),
    });
    if (this.auditEvents.length > MAX_AUDIT_EVENTS) {
      this.auditEvents.shift();
    }
  }

  public getLogs(filter?: {
    category?: string;
    search?: string;
    limit?: number;
  }): {
    requests: ServerRequestLogEntry[];
    errors: ServerErrorLogEntry[];
    events: SystemAuditEvent[];
  } {
    const category = filter?.category?.trim().toLowerCase() || '';
    const search = filter?.search?.trim().toLowerCase() || '';
    const limit = Math.min(200, Math.max(10, filter?.limit ?? 80));

    const matchSearch = (parts: Array<string | number>) => {
      if (!search) return true;
      return parts.some((p) => String(p).toLowerCase().includes(search));
    };

    const requests = [...this.requestLogs]
      .reverse()
      .filter(
        (r) =>
          (!category || category === 'all' || r.category === category) &&
          matchSearch([r.method, r.path, r.statusCode, r.category])
      )
      .slice(0, limit);

    const errors = [...this.errorLogs]
      .reverse()
      .filter(
        (e) =>
          (!category || category === 'all' || e.source === category) &&
          matchSearch([e.code, e.messageAr, e.messageEn, e.source])
      )
      .slice(0, limit);

    const events = [...this.auditEvents]
      .reverse()
      .filter(
        (a) =>
          (!category || category === 'all' || a.category === category) &&
          matchSearch([a.action, a.detail, a.category, a.level])
      )
      .slice(0, limit);

    return { requests, errors, events };
  }

  public clearTransientLogs(): void {
    this.requestLogs.length = 0;
    this.errorLogs.length = 0;
    this.recordAudit({
      level: 'warn',
      category: 'dev',
      action: 'logs_cleared',
      detail: 'تم مسح السجلات المؤقتة لطلبات وأخطاء الخادم بناءً على تأكيد المطور.',
    });
  }

  public getContinuityData(): PersistedContinuityState {
    return {
      journal: [...this.continuityState.journal].sort((a, b) => b.timestamp - a.timestamp),
      diagnosticsHistory: [...this.continuityState.diagnosticsHistory]
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, 30),
      checkpoints: [...this.continuityState.checkpoints].sort(
        (a, b) => b.createdAt - a.createdAt
      ),
    };
  }

  public addJournalEntry(input: {
    title: string;
    summary: string;
    changedFiles?: string[];
    completedFeatures?: string[];
    remainingItems?: string[];
    testSummary?: string;
  }): DevelopmentJournalEntry {
    const entry: DevelopmentJournalEntry = {
      id: `dev_${crypto.randomBytes(5).toString('hex')}`,
      timestamp: Date.now(),
      title: sanitizePublicMessage(input.title.trim(), 'تحديث تطوير').slice(0, 140),
      summary: sanitizePublicMessage(input.summary.trim(), '').slice(0, 600),
      changedFiles: (input.changedFiles ?? [])
        .map((f) => f.trim())
        .filter(Boolean)
        .slice(0, 20),
      completedFeatures: (input.completedFeatures ?? [])
        .map((f) => f.trim())
        .filter(Boolean)
        .slice(0, 20),
      remainingItems: (input.remainingItems ?? [])
        .map((f) => f.trim())
        .filter(Boolean)
        .slice(0, 20),
      testSummary: input.testSummary?.trim().slice(0, 200) || undefined,
    };
    this.continuityState.journal.unshift(entry);
    if (this.continuityState.journal.length > 80) {
      this.continuityState.journal.length = 80;
    }
    this.persistContinuityState();
    this.recordAudit({
      level: 'info',
      category: 'dev',
      action: 'journal_entry_added',
      detail: `توثيق تطوير جديد: ${entry.title}`,
    });
    return entry;
  }

  public recordDiagnosticRun(record: Omit<DevelopmentDiagnosticRecord, 'id' | 'timestamp'>): DevelopmentDiagnosticRecord {
    const item: DevelopmentDiagnosticRecord = {
      id: `diag_${crypto.randomBytes(4).toString('hex')}`,
      timestamp: Date.now(),
      kind: record.kind,
      passed: record.passed,
      durationMs: Math.max(0, Math.round(record.durationMs)),
      summary: sanitizePublicMessage(record.summary, 'Diagnostic completed').slice(0, 400),
    };
    this.continuityState.diagnosticsHistory.unshift(item);
    if (this.continuityState.diagnosticsHistory.length > 40) {
      this.continuityState.diagnosticsHistory.length = 40;
    }
    this.persistContinuityState();
    return item;
  }

  public createCheckpoint(params: {
    label: string;
    activeProviderOverride: string | null;
    activeModelOverride: string | null;
  }): DeveloperCheckpoint {
    const cleanLabel = sanitizePublicMessage(params.label.trim(), 'نقطة حفظ تطوير').slice(0, 120);
    const payloadString = JSON.stringify({
      label: cleanLabel,
      activeProviderOverride: params.activeProviderOverride,
      activeModelOverride: params.activeModelOverride,
      journalCount: this.continuityState.journal.length,
    });
    const checksum = crypto.createHash('sha256').update(payloadString).digest('hex').slice(0, 12);
    const checkpoint: DeveloperCheckpoint = {
      id: `chk_${crypto.randomBytes(4).toString('hex')}`,
      label: cleanLabel,
      createdAt: Date.now(),
      checksum,
      activeProviderOverride: params.activeProviderOverride,
      activeModelOverride: params.activeModelOverride,
      journalCount: this.continuityState.journal.length,
    };
    this.continuityState.checkpoints.unshift(checkpoint);
    if (this.continuityState.checkpoints.length > 25) {
      this.continuityState.checkpoints.length = 25;
    }
    this.persistContinuityState();
    this.recordAudit({
      level: 'info',
      category: 'dev',
      action: 'checkpoint_created',
      detail: `إنشاء نقطة حفظ آمنة (${checkpoint.label}) [${checkpoint.checksum}].`,
    });
    return checkpoint;
  }

  public findCheckpoint(checkpointId: string): DeveloperCheckpoint | null {
    return (
      this.continuityState.checkpoints.find((c) => c.id === checkpointId) ?? null
    );
  }
}
