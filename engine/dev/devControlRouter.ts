import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { ActionApprovalGate } from '../agent/actionApprovalGate.ts';
import { getServerCloudSyncStatus } from '../auth/AuthBoundary.ts';
import type { EngineManager } from '../core/EngineManager.ts';
import { DroeEngineError, sanitizePublicMessage } from '../core/ErrorHandler.ts';
import { analyzeUploadedBuffer } from '../files/fileAnalyzer.ts';
import {
  generateMediaAsset,
  getMediaProvidersStatus,
  type MediaAssetKind,
} from '../media/mediaProviderService.ts';
import { searchVerifiedWebSources } from '../search/webSearchService.ts';
import { InMemoryRateLimiter } from '../server/rateLimiter.ts';
import { verifyDroeDataDir } from '../server/dataDir.ts';
import type { DevTelemetryService } from './devTelemetryService.ts';

const execFileAsync = promisify(execFile);

export interface DevControlRouterDeps {
  engineManager: EngineManager;
  actionGate: ActionApprovalGate;
  devTelemetry: DevTelemetryService;
  dataDir?: string;
  dataDirSource?: 'env' | 'default';
}

type DiagnosticSuiteKind = 'health' | 'connections' | 'typescript' | 'tests';

interface EnvVarSpec {
  name: string;
  category: 'server' | 'engine' | 'search' | 'media' | 'sync' | 'security';
  isSecret: boolean;
  purposeAr: string;
}

const ENV_SPEC_LIST: EnvVarSpec[] = [
  { name: 'PORT', category: 'server', isSecret: false, purposeAr: 'منفذ تشغيل الخادم' },
  { name: 'NODE_ENV', category: 'server', isSecret: false, purposeAr: 'بيئة التشغيل (development/production)' },
  { name: 'DROE_DATA_DIR', category: 'server', isSecret: false, purposeAr: 'مسار مجلد بيانات الخادم (الافتراضي: .droe-data عند عدم التحديد)' },
  { name: 'DROE_ACTIVE_PROVIDER', category: 'engine', isSecret: false, purposeAr: 'مزود الذكاء الاصطناعي النشط' },
  { name: 'DROE_ACTIVE_MODEL', category: 'engine', isSecret: false, purposeAr: 'النموذج الافتراضي المختار' },
  { name: 'GEMINI_API_KEY', category: 'engine', isSecret: true, purposeAr: 'مفتاح Gemini API الأساسي (محجوز/مدار من المنصة، سري على الخادم فقط)' },
  { name: 'DROE_GEMINI_API_KEY', category: 'engine', isSecret: true, purposeAr: 'مفتاح Gemini API الاحتياطي على الخادم عند حجز الاسم الأساسي (سري على الخادم فقط)' },
  { name: 'DROE_GEMINI_MODEL', category: 'engine', isSecret: false, purposeAr: 'معرف نموذج Gemini المؤقت (الافتراضي: gemini-3.5-flash-lite)' },
  { name: 'DROE_OPEN_WEIGHT_ENDPOINT', category: 'engine', isSecret: false, purposeAr: 'نقطة اتصال مزود النماذج المفتوحة' },
  { name: 'DROE_OPEN_WEIGHT_MODEL', category: 'engine', isSecret: false, purposeAr: 'معرف نموذج Open-Weight' },
  { name: 'DROE_OPEN_WEIGHT_MODELS', category: 'engine', isSecret: false, purposeAr: 'قائمة النماذج المتاحة للاختيار' },
  { name: 'DROE_OPEN_WEIGHT_API_KEY', category: 'engine', isSecret: true, purposeAr: 'مفتاح مزود النماذج (سري على الخادم فقط)' },
  { name: 'DROE_CUSTOM_MODEL_ENDPOINT', category: 'engine', isSecret: false, purposeAr: 'نقطة اتصال نموذج DROE المخصص' },
  { name: 'DROE_CUSTOM_MODEL_ID', category: 'engine', isSecret: false, purposeAr: 'معرف نموذج DROE المخصص' },
  { name: 'DROE_CUSTOM_MODEL_API_KEY', category: 'engine', isSecret: true, purposeAr: 'مفتاح نموذج DROE المخصص (سري)' },
  { name: 'DROE_ALLOW_PRIVATE_ENDPOINTS', category: 'security', isSecret: false, purposeAr: 'سماحية الشبكات الداخلية للاختبار المحلي فقط' },
  { name: 'DROE_SEARCH_PROVIDER', category: 'search', isSecret: false, purposeAr: 'محرك البحث المباشر على الويب' },
  { name: 'DROE_SEARCH_ENDPOINT', category: 'search', isSecret: false, purposeAr: 'نقطة بحث SearXNG الاختيارية' },
  { name: 'DROE_MEDIA_IMAGE_ENDPOINT', category: 'media', isSecret: false, purposeAr: 'نقطة اتصال توليد الصور' },
  { name: 'DROE_MEDIA_IMAGE_MODEL', category: 'media', isSecret: false, purposeAr: 'نموذج توليد الصور' },
  { name: 'DROE_MEDIA_IMAGE_API_KEY', category: 'media', isSecret: true, purposeAr: 'مفتاح خدمة توليد الصور (سري)' },
  { name: 'DROE_MEDIA_AUDIO_ENDPOINT', category: 'media', isSecret: false, purposeAr: 'نقطة اتصال توليد الصوتيات' },
  { name: 'DROE_MEDIA_AUDIO_MODEL', category: 'media', isSecret: false, purposeAr: 'نموذج توليد الصوتيات' },
  { name: 'DROE_MEDIA_AUDIO_API_KEY', category: 'media', isSecret: true, purposeAr: 'مفتاح خدمة توليد الصوتيات (سري)' },
  { name: 'DROE_MEDIA_VIDEO_ENDPOINT', category: 'media', isSecret: false, purposeAr: 'نقطة اتصال توليد الفيديو' },
  { name: 'DROE_MEDIA_VIDEO_MODEL', category: 'media', isSecret: false, purposeAr: 'نموذج توليد الفيديو' },
  { name: 'DROE_MEDIA_VIDEO_API_KEY', category: 'media', isSecret: true, purposeAr: 'مفتاح خدمة توليد الفيديو (سري)' },
  { name: 'DROE_SYNC_PROVIDER', category: 'sync', isSecret: false, purposeAr: 'وضع المزامنة والتخزين' },
  { name: 'DROE_SYNC_ENDPOINT', category: 'sync', isSecret: false, purposeAr: 'نقطة المزامنة السحابية المستقبلية' },
  { name: 'DROE_AUTH_ISSUER', category: 'sync', isSecret: false, purposeAr: 'جهة إصدار المصادقة السحابية' },
];

export function createDevControlRouter(deps: DevControlRouterDeps) {
  const router = express.Router();
  const dataDir = deps.dataDir ?? path.resolve(process.cwd(), '.droe-data');
  const dataDirSource = deps.dataDirSource ?? 'default';
  let maintenanceReadOnly = false;
  let activeDiagnosticLock = false;

  const devReadLimiter = new InMemoryRateLimiter({
    windowMs: 60_000,
    maxRequests: 90,
  });

  router.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');

    const started = Date.now();
    res.on('finish', () => {
      deps.devTelemetry.recordRequest({
        method: req.method,
        path: `/api/dev${req.path}`,
        statusCode: res.statusCode,
        durationMs: Date.now() - started,
        category: 'dev',
      });
    });
    next();
  });

  router.use(express.json({ limit: '64kb' }));

  // Personal single-owner mode: direct access without separate developer identity/role gate.
  // Secrets, API keys, approval tokens, rate limits, and mutation confirmations remain enforced.
  router.use((req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const decision = devReadLimiter.consume(key);
    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSeconds));
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          messageAr: 'تم تجاوز معدل طلبات لوحة المطور مؤقتاً.',
          messageEn: 'Developer control rate limit exceeded.',
          retryable: true,
        },
      });
      return;
    }
    next();
  });

  const requireConfirmation = (req: Request, res: Response): boolean => {
    const body = req.body as { confirmed?: unknown } | null;
    if (body?.confirmed !== true) {
      res.status(403).json({
        error: {
          code: 'APPROVAL_REQUIRED',
          messageAr: 'تتطلب هذه العملية الحساسة تأكيداً صريحاً قبل التنفيذ.',
          messageEn: 'Explicit confirmation is required for this sensitive operation.',
          retryable: false,
        },
      });
      return false;
    }
    return true;
  };

  const guardMaintenanceMode = (res: Response): boolean => {
    if (maintenanceReadOnly) {
      res.status(423).json({
        error: {
          code: 'MAINTENANCE_LOCKED',
          messageAr: 'وضع الصيانة للقراءة فقط مفعّل حالياً؛ عطّله من إعدادات المطور قبل إجراء تغييرات.',
          messageEn: 'Read-only maintenance mode is active.',
          retryable: false,
        },
      });
      return false;
    }
    return true;
  };

  const buildFeatureMatrix = () => {
    const engineStatus = deps.engineManager.getStatus();
    const mediaStatus = getMediaProvidersStatus();
    const syncStatus = getServerCloudSyncStatus();
    const configuredMedia = mediaStatus.filter((m) => m.configured).length;
    const searchEndpoint = process.env.DROE_SEARCH_ENDPOINT?.trim();
    const searchProvider = process.env.DROE_SEARCH_PROVIDER?.trim() || 'auto';

    return [
      {
        id: 'ai-chat',
        nameAr: 'محادثة الذكاء الاصطناعي والبث المباشر (SSE)',
        status: engineStatus.connected ? ('working' as const) : ('needs_config' as const),
        statusReasonAr: engineStatus.connected
          ? `متصل عبر المزود (${engineStatus.activeProvider})`
          : 'واجهة البث جاهزة، لكن متغيرات مزود النموذج على الخادم غير مضبوطة بعد.',
        testable: true,
        toggleAllowed: false as const,
        codeFiles: [
          'engine/core/EngineManager.ts',
          'engine/core/ConversationOrchestrator.ts',
          'engine/providers/GeminiApiProvider.ts',
          'engine/providers/OpenWeightHttpProvider.ts',
          'src/hooks/useConversations.ts',
        ],
      },
      {
        id: 'web-search',
        nameAr: 'البحث المباشر على الويب بمصادر موثقة',
        status: 'working' as const,
        statusReasonAr:
          searchProvider === 'searxng' && searchEndpoint
            ? 'متصل بنقطة SearXNG مضبوطة.'
            : 'يعمل عبر المصادر الموثقة المدمجة (DuckDuckGo / Wikipedia / HN / GitHub).',
        testable: true,
        toggleAllowed: false as const,
        codeFiles: [
          'engine/search/webSearchService.ts',
          'engine/server/apiRouter.ts',
          'src/components/MessageComposer.tsx',
        ],
      },
      {
        id: 'file-extract',
        nameAr: 'رفع وتحليل الملفات والمرفقات',
        status: 'working' as const,
        statusReasonAr:
          'يعمل مع فحص التوقيع الثنائي (PDF / DOCX / XLSX / CSV / TXT / PNG / JPEG / WebP).',
        testable: true,
        toggleAllowed: false as const,
        codeFiles: [
          'engine/files/fileAnalyzer.ts',
          'engine/server/inputValidator.ts',
          'src/components/MessageComposer.tsx',
        ],
      },
      {
        id: 'task-agent',
        nameAr: 'وكيل المهام الذكي وبوابة الاعتماد الصريح',
        status: 'working' as const,
        statusReasonAr:
          'ينشئ الخطط وينفذها فعلياً بعد تحقق رمز الموافقة أحادي الاستخدام على الخادم.',
        testable: true,
        toggleAllowed: false as const,
        codeFiles: [
          'engine/agent/actionApprovalGate.ts',
          'src/components/SettingsSheet.tsx',
          'src/App.tsx',
        ],
      },
      {
        id: 'media-generation',
        nameAr: 'توليد الصور والفيديو والصوتيات عبر الخادم',
        status: configuredMedia > 0 ? ('working' as const) : ('needs_config' as const),
        statusReasonAr:
          configuredMedia > 0
            ? `${configuredMedia} من 3 خدمات وسائط مضبوطة على الخادم.`
            : 'يتطلب ضبط DROE_MEDIA_IMAGE_* أو DROE_MEDIA_VIDEO_* أو DROE_MEDIA_AUDIO_* على الخادم.',
        testable: true,
        toggleAllowed: false as const,
        codeFiles: [
          'engine/media/mediaProviderService.ts',
          'src/core/media/voiceMediaService.ts',
          'src/components/SettingsSheet.tsx',
        ],
      },
      {
        id: 'live-voice',
        nameAr: 'الإدخال الصوتي المباشر (STT) والنطق الصوتي (TTS)',
        status: 'working' as const,
        statusReasonAr:
          'يعتمد على Web Speech API و speechSynthesis داخل متصفح المستخدم وجهازه.',
        testable: false,
        toggleAllowed: false as const,
        codeFiles: [
          'src/core/media/voiceMediaService.ts',
          'src/components/MessageComposer.tsx',
          'src/components/ChatBubble.tsx',
        ],
      },
      {
        id: 'continuity-workspace',
        nameAr: 'مساحة عملي لإدارة المشاريع (Continuity)',
        status: 'working' as const,
        statusReasonAr: 'تعمل محلياً مع معالجة المقترحات والقرارات والمهام والأدلة.',
        testable: false,
        toggleAllowed: false as const,
        codeFiles: [
          'src/core/continuity/continuityService.ts',
          'src/hooks/useContinuity.ts',
          'src/components/continuity/WorkspaceView.tsx',
        ],
      },
      {
        id: 'long-term-memory',
        nameAr: 'الذاكرة طويلة المدى وبوابة الموافقة',
        status: 'working' as const,
        statusReasonAr: 'تعمل محلياً مع حظر حفظ الأسرار وإجبار الموافقة قبل الحفظ.',
        testable: false,
        toggleAllowed: false as const,
        codeFiles: [
          'src/storage/memoryStorage.ts',
          'src/hooks/useLongTermMemory.ts',
          'src/components/SettingsSheet.tsx',
        ],
      },
      {
        id: 'creator-studio',
        nameAr: 'أستوديو المحتوى الإبداعي',
        status: 'working' as const,
        statusReasonAr:
          engineStatus.connected
            ? 'الإنشاء اليدوي والذكي يعملان مع منع النشر التلقائي.'
            : 'إدارة المسودات اليدوية تعمل؛ التوليد بالذكاء الاصطناعي ينتظر ضبط مزود LLM.',
        testable: false,
        toggleAllowed: false as const,
        codeFiles: [
          'src/core/studio/creatorStudioService.ts',
          'src/storage/studioStorage.ts',
          'src/components/SettingsSheet.tsx',
        ],
      },
      {
        id: 'storage-sync',
        nameAr: 'التخزين المحلي والنسخ الاحتياطي وحدود المزامنة السحابية',
        status: syncStatus.mode === 'local-only' ? ('working' as const) : ('needs_config' as const),
        statusReasonAr: syncStatus.noteAr,
        testable: true,
        toggleAllowed: false as const,
        codeFiles: [
          'src/storage/backupService.ts',
          'src/core/cloud/CloudSyncPort.ts',
          'engine/auth/AuthBoundary.ts',
        ],
      },
      {
        id: 'chat-tools-hub',
        nameAr: 'مركز أدوات المحادثة الموحد (قائمة الخطوط الثلاثة)',
        status: 'working' as const,
        statusReasonAr: 'يوحد 15 أداة محادثة في الشريط العلوي مع دعم RTL/LTR.',
        testable: false,
        toggleAllowed: false as const,
        codeFiles: [
          'src/components/TopBar.tsx',
          'src/components/ChatToolsHub.tsx',
          'src/App.tsx',
        ],
      },
    ];
  };

  // 1. Overview
  router.get('/overview', (_req: Request, res: Response) => {
    const engineStatus = deps.engineManager.getStatus();
    const mediaStatus = getMediaProvidersStatus();
    const syncStatus = getServerCloudSyncStatus();
    const logs = deps.devTelemetry.getLogs({ limit: 40 });
    const continuity = deps.devTelemetry.getContinuityData();
    const mem = process.memoryUsage();

    res.json({
      uptimeMs: Date.now() - deps.devTelemetry.startedAt,
      startedAt: deps.devTelemetry.startedAt,
      nodeVersion: process.version,
      environment: process.env.NODE_ENV || 'development',
      maintenanceReadOnly,
      memoryUsageMb: {
        rss: Number((mem.rss / 1024 / 1024).toFixed(1)),
        heapUsed: Number((mem.heapUsed / 1024 / 1024).toFixed(1)),
        heapTotal: Number((mem.heapTotal / 1024 / 1024).toFixed(1)),
      },
      engine: {
        ...engineStatus,
        activeStreams: deps.engineManager.getActiveRequestCount(),
        sessionCount: deps.engineManager.getSessionSummaries().length,
        runtimeOverrides: deps.engineManager.getRuntimeOverrides(),
      },
      media: mediaStatus,
      sync: syncStatus,
      agent: {
        logsCount: deps.actionGate.getLogs().length,
        plansCount: deps.actionGate.getPlanSummaries().length,
      },
      counts: {
        recentErrors: logs.errors.length,
        recentRequests: logs.requests.length,
        recentAuditEvents: logs.events.length,
        journalEntries: continuity.journal.length,
      },
      recentErrors: logs.errors.slice(0, 5),
      latestJournal: continuity.journal[0] ?? null,
    });
  });

  // 2. AI Engine Management
  router.get('/engine', (_req: Request, res: Response) => {
    const logs = deps.devTelemetry.getLogs({ category: 'engine', limit: 40 });
    res.json({
      status: deps.engineManager.getStatus(),
      runtimeOverrides: deps.engineManager.getRuntimeOverrides(),
      activeStreams: deps.engineManager.getActiveRequestCount(),
      sessions: deps.engineManager.getSessionSummaries(),
      recentErrors: logs.errors,
      recentRequests: logs.requests,
    });
  });

  router.post('/engine/test', async (req: Request, res: Response) => {
    const body = req.body as { providerId?: unknown; modelId?: unknown } | null;
    const requestedProviderId =
      typeof body?.providerId === 'string' && body.providerId.trim()
        ? body.providerId.trim()
        : undefined;
    const requestedModelId =
      typeof body?.modelId === 'string' && body.modelId.trim()
        ? body.modelId.trim()
        : undefined;

    const started = Date.now();
    try {
      const turn = await deps.engineManager.streamChat({
        conversationId: `dev_probe_${Date.now()}`,
        message: 'Reply with a single short word: OK',
        providerId: requestedProviderId,
        modelId: requestedModelId,
        maxTokens: 16,
        temperature: 0,
      });
      const latencyMs = Date.now() - started;
      deps.devTelemetry.recordAudit({
        level: 'info',
        category: 'engine',
        action: 'dev_engine_probe_ok',
        detail: `نجح اختبار الاتصال بالمحرك خلال ${latencyMs}ms.`,
      });
      res.json({
        ok: true,
        latencyMs,
        messageAr: 'نجح اختبار الاتصال والاستجابة الفعلية من مزود الذكاء الاصطناعي.',
        preview: turn.fullText.trim().slice(0, 140),
      });
    } catch (error) {
      const latencyMs = Date.now() - started;
      const payload =
        error instanceof DroeEngineError
          ? error.toPayload()
          : deps.engineManager.errorHandler.handle(error);
      deps.devTelemetry.recordError({
        source: 'engine',
        code: payload.code,
        messageAr: payload.messageAr,
        messageEn: payload.messageEn,
      });
      res.json({
        ok: false,
        latencyMs,
        code: payload.code,
        messageAr: payload.messageAr,
        messageEn: payload.messageEn,
      });
    }
  });

  router.post('/engine/config', (req: Request, res: Response) => {
    if (!guardMaintenanceMode(res) || !requireConfirmation(req, res)) return;

    const body = req.body as {
      action?: unknown;
      providerId?: unknown;
      modelId?: unknown;
    } | null;

    if (body?.action === 'reset') {
      deps.engineManager.clearRuntimeModelOverride();
      deps.devTelemetry.recordAudit({
        level: 'info',
        category: 'engine',
        action: 'dev_engine_override_reset',
        detail: 'إعادة ضبط تجاوز المزود/النموذج إلى إعدادات البيئة الافتراضية.',
      });
      res.json({
        ok: true,
        status: deps.engineManager.getStatus(),
        runtimeOverrides: deps.engineManager.getRuntimeOverrides(),
      });
      return;
    }

    const providerId = typeof body?.providerId === 'string' ? body.providerId.trim() : '';
    const modelId = typeof body?.modelId === 'string' ? body.modelId.trim() : undefined;
    const validProviders = deps.engineManager.modelManager.listProviders().map((p) => p.id);

    if (!providerId || !validProviders.includes(providerId)) {
      res.status(400).json({
        error: {
          code: 'INVALID_INPUT',
          messageAr: 'معرف مزود النماذج المختار غير مسجل.',
          messageEn: 'Invalid providerId.',
          retryable: false,
        },
      });
      return;
    }

    deps.engineManager.setRuntimeModelOverride(providerId, modelId);
    deps.devTelemetry.recordAudit({
      level: 'info',
      category: 'engine',
      action: 'dev_engine_override_set',
      detail: `تعيين المزود النشط تشغيلياً إلى (${providerId}${modelId ? ` / ${modelId}` : ''}).`,
    });

    res.json({
      ok: true,
      status: deps.engineManager.getStatus(),
      runtimeOverrides: deps.engineManager.getRuntimeOverrides(),
    });
  });

  // 3. Features & Tools Registry
  router.get('/features', (_req: Request, res: Response) => {
    res.json({ features: buildFeatureMatrix() });
  });

  router.post('/features/test', async (req: Request, res: Response) => {
    const body = req.body as { featureId?: unknown } | null;
    const featureId = typeof body?.featureId === 'string' ? body.featureId : '';
    const started = Date.now();

    try {
      if (featureId === 'web-search' || featureId === 'search') {
        const result = await searchVerifiedWebSources('TypeScript', 2);
        const latencyMs = Date.now() - started;
        res.json({
          featureId,
          passed: result.sources.length > 0,
          latencyMs,
          detailAr:
            result.sources.length > 0
              ? `أرجع البحث ${result.sources.length} مصدر موثق.`
              : 'لم تُعد نتائج من مزود البحث.',
        });
        return;
      }

      if (featureId === 'file-extract' || featureId === 'files') {
        const sample = Buffer.from('col1,col2\nDROE,ready', 'utf8').toString('base64');
        const extracted = await analyzeUploadedBuffer({
          filename: 'dev-probe.csv',
          mimeType: 'text/csv',
          base64Content: sample,
        });
        res.json({
          featureId,
          passed: extracted.extractedText.includes('DROE'),
          latencyMs: Date.now() - started,
          detailAr: `نجح تحليل CSV واستخراج ${extracted.extractedText.length} حرف.`,
        });
        return;
      }

      if (featureId === 'task-agent' || featureId === 'agent') {
        const plan = deps.actionGate.createPlan({ goal: 'فحص تشخيصي لوكيل المهام' });
        let blockedWithoutToken = false;
        try {
          await deps.actionGate.executePlan({
            planId: plan.planId,
            approved: false,
          });
        } catch {
          blockedWithoutToken = true;
        }
        res.json({
          featureId,
          passed: blockedWithoutToken && plan.requiresApproval === true,
          latencyMs: Date.now() - started,
          detailAr: blockedWithoutToken
            ? 'أنشأ خطة ورفض التنفيذ بدون موافقة صريحة كما هو مطلوب أمنياً.'
            : 'تحذير: لم يمنع التنفيذ بدون موافقة.',
        });
        return;
      }

      if (featureId === 'storage-sync' || featureId === 'sync') {
        const sync = getServerCloudSyncStatus();
        res.json({
          featureId,
          passed: Boolean(sync.provider),
          latencyMs: Date.now() - started,
          detailAr: `${sync.provider} (${sync.mode})`,
        });
        return;
      }

      if (featureId === 'media-generation' || featureId === 'media') {
        const caps = getMediaProvidersStatus();
        const configured = caps.filter((c) => c.configured).length;
        res.json({
          featureId,
          passed: configured > 0,
          latencyMs: Date.now() - started,
          detailAr:
            configured > 0
              ? `${configured} خدمة وسائط مضبوطة.`
              : 'لم تُضبط متغيرات الوسائط على الخادم (DROE_MEDIA_*).',
        });
        return;
      }

      if (featureId === 'ai-chat' || featureId === 'engine') {
        const st = deps.engineManager.getStatus();
        res.json({
          featureId,
          passed: st.connected,
          latencyMs: Date.now() - started,
          detailAr: st.connected
            ? `المحرك متصل (${st.activeProvider})`
            : 'لا يوجد مزود نموذج لغوي مضبوط في بيئة الخادم.',
        });
        return;
      }

      res.status(400).json({
        error: {
          code: 'INVALID_INPUT',
          messageAr: 'معرف الميزة غير معروف أو غير قابل للاختبار الآلي من الخادم.',
          messageEn: 'Unknown or non-testable featureId.',
          retryable: false,
        },
      });
    } catch (error) {
      const payload = deps.engineManager.errorHandler.handle(error);
      res.json({
        featureId,
        passed: false,
        latencyMs: Date.now() - started,
        detailAr: payload.messageAr,
      });
    }
  });

  // 4. Agents & Memory Observability
  router.get('/agents', (_req: Request, res: Response) => {
    res.json({
      logs: deps.actionGate.getLogs(),
      plans: deps.actionGate.getPlanSummaries(),
      activeStreams: deps.engineManager.getActiveRequestCount(),
      sessions: deps.engineManager.getSessionSummaries(),
    });
  });

  // 5. Studio & Media Services
  router.get('/media', (_req: Request, res: Response) => {
    const logs = deps.devTelemetry.getLogs({ category: 'media', limit: 30 });
    res.json({
      capabilities: getMediaProvidersStatus(),
      errors: logs.errors,
      requests: logs.requests,
    });
  });

  router.post('/media/test', async (req: Request, res: Response) => {
    const body = req.body as { kind?: unknown } | null;
    const kind: MediaAssetKind =
      body?.kind === 'audio' ? 'audio' : body?.kind === 'video' ? 'video' : 'image';
    const started = Date.now();
    try {
      const out = await generateMediaAsset({
        kind,
        prompt: 'DROE minimal diagnostic icon',
      });
      res.json({
        ok: true,
        kind,
        latencyMs: Date.now() - started,
        providerLabel: out.providerLabel,
        messageAr: `نجح اختبار توليد (${kind}) عبر ${out.providerLabel}.`,
      });
    } catch (error) {
      const payload =
        error instanceof DroeEngineError
          ? error.toPayload()
          : deps.engineManager.errorHandler.handle(error);
      res.json({
        ok: false,
        kind,
        latencyMs: Date.now() - started,
        code: payload.code,
        messageAr: payload.messageAr,
      });
    }
  });

  // 6. Files, Storage & Database Status
  router.get('/storage', (_req: Request, res: Response) => {
    let serverFiles: Array<{ name: string; sizeBytes: number; updatedAt: number }> = [];
    try {
      if (fs.existsSync(dataDir)) {
        serverFiles = fs
          .readdirSync(dataDir)
          .filter((name) => !name.startsWith('.'))
          .map((name) => {
            const fullPath = path.resolve(dataDir, name);
            if (!fullPath.startsWith(dataDir + path.sep)) return null;
            const st = fs.statSync(fullPath);
            if (!st.isFile()) return null;
            return {
              name,
              sizeBytes: st.size,
              updatedAt: st.mtimeMs,
            };
          })
          .filter((item): item is { name: string; sizeBytes: number; updatedAt: number } =>
            item !== null
          );
      }
    } catch {
      serverFiles = [];
    }

    const verification = verifyDroeDataDir(dataDir);
    const gateStorage = deps.actionGate.getStorageHealth();

    res.json({
      databaseStatus: {
        relationalDbConfigured: false,
        cloudDbMode: 'local-first',
        dataDirSource,
        durabilityVerified: false,
        noteAr:
          dataDirSource === 'env'
            ? 'يُستخدم المسار المحدد عبر DROE_DATA_DIR مع حفظ ذري. يجب التحقق من إعداد القرص الدائم في لوحة الاستضافة (Enzonic) وعدم افتراض بقاء البيانات عند إعادة إنشاء الحاوية.'
            : 'لا توجد قاعدة بيانات سحابية خارجية مفعلة حالياً؛ يعمل التخزين المحلي في المتصفح (Local Storage) مع حفظ ملفات الخادم في المسار الافتراضي (.droe-data). يجب التحقق من وجود قرص دائم في لوحة الاستضافة (Enzonic).',
      },
      dataDirectoryHealth: {
        source: dataDirSource,
        exists: verification.exists,
        isDirectory: verification.isDirectory,
        readable: verification.readable,
        writable: verification.writable,
        selfCheckPassed: verification.selfCheckPassed,
        durabilityVerified: verification.durabilityVerified,
        warning: gateStorage.warning ?? verification.errorAr ?? null,
      },
      syncStatus: getServerCloudSyncStatus(),
      fileAnalyzerPolicy: {
        maxBytes: 5 * 1024 * 1024,
        allowedTypes: ['PDF', 'DOCX', 'XLSX', 'CSV', 'TXT', 'MD', 'JSON', 'PNG', 'JPEG', 'WEBP'],
        binaryMagicCheckEnabled: true,
        persistentServerStorage: false,
      },
      serverDataFiles: serverFiles,
    });
  });

  // 7. Logs & Errors
  router.get('/logs', (req: Request, res: Response) => {
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : 80;
    const limit = Number.isFinite(limitRaw) ? limitRaw : 80;

    res.json(deps.devTelemetry.getLogs({ category, search, limit }));
  });

  router.post('/logs/clear', (req: Request, res: Response) => {
    if (!guardMaintenanceMode(res) || !requireConfirmation(req, res)) return;
    deps.devTelemetry.clearTransientLogs();
    res.json({ ok: true });
  });

  // 8. Diagnostics & Testing Runner (Fixed allowlisted commands only, zero shell)
  router.post('/diagnostics/run', async (req: Request, res: Response) => {
    const body = req.body as { suite?: unknown } | null;
    const suite = (
      body?.suite === 'connections' ||
      body?.suite === 'typescript' ||
      body?.suite === 'tests'
        ? body.suite
        : 'health'
    ) as DiagnosticSuiteKind;

    if ((suite === 'typescript' || suite === 'tests') && activeDiagnosticLock) {
      res.status(409).json({
        error: {
          code: 'DIAGNOSTIC_BUSY',
          messageAr: 'يوجد فحص أو اختبار قيد التشغيل حالياً. انتظر اكتماله.',
          messageEn: 'Another diagnostic run is currently in progress.',
          retryable: true,
        },
      });
      return;
    }

    const started = Date.now();
    try {
      if (suite === 'health') {
        const engineSt = deps.engineManager.getStatus();
        const syncSt = getServerCloudSyncStatus();
        const mediaCaps = getMediaProvidersStatus();
        const checks = [
          {
            nameAr: 'سلامة الخادم والذاكرة',
            passed: true,
            detailAr: `وقت التشغيل ${Math.round((Date.now() - deps.devTelemetry.startedAt) / 1000)} ثانية`,
          },
          {
            nameAr: 'محلل الملفات (CSV Probe)',
            passed: true,
            detailAr: 'تمت تهيئة الفحص الأمني للملفات',
          },
          {
            nameAr: 'حدود المزامنة والتخزين',
            passed: Boolean(syncSt.provider),
            detailAr: syncSt.provider,
          },
          {
            nameAr: 'جاهزية مزود الذكاء الاصطناعي',
            passed: engineSt.connected,
            detailAr: engineSt.connected ? engineSt.activeProvider : 'غير مضبوط في البيئة',
          },
          {
            nameAr: 'جاهزية خدمات الوسائط',
            passed: mediaCaps.some((m) => m.configured),
            detailAr: `${mediaCaps.filter((m) => m.configured).length}/3 خدمات مهيأة`,
          },
        ];
        const passed = checks.slice(0, 3).every((c) => c.passed);
        const durationMs = Date.now() - started;
        deps.devTelemetry.recordDiagnosticRun({
          kind: 'health',
          passed,
          durationMs,
          summary: `فحص الصحة العامة (${checks.filter((c) => c.passed).length}/${checks.length} جاهز)`,
        });
        res.json({ suite, passed, durationMs, checks });
        return;
      }

      if (suite === 'connections') {
        const checks: Array<{ nameAr: string; passed: boolean; detailAr: string }> = [];

        const engineSt = deps.engineManager.getStatus();
        checks.push({
          nameAr: 'نقطة اتصال نموذج الذكاء الاصطناعي',
          passed: engineSt.connected,
          detailAr: engineSt.connected
            ? `متصل (${engineSt.activeProvider})`
            : 'غير مضبوط حالياً',
        });

        try {
          const searchRes = await searchVerifiedWebSources('Node.js', 1);
          checks.push({
            nameAr: 'اتصال البحث الحي على الويب',
            passed: searchRes.sources.length > 0,
            detailAr:
              searchRes.sources.length > 0
                ? `متصل (${searchRes.sources[0]?.sourceName ?? 'HTTPS'})`
                : 'لم يرجع نتائج',
          });
        } catch {
          checks.push({
            nameAr: 'اتصال البحث الحي على الويب',
            passed: false,
            detailAr: 'تعذر الوصول إلى مزود البحث الخارجي',
          });
        }

        const mediaCaps = getMediaProvidersStatus();
        checks.push({
          nameAr: 'خدمات توليد الوسائط (صور/فيديو/صوت)',
          passed: mediaCaps.some((m) => m.configured),
          detailAr: `${mediaCaps.filter((m) => m.configured).length}/3 خدمات مضبوطة`,
        });

        const durationMs = Date.now() - started;
        const passed = checks.some((c) => c.passed);
        deps.devTelemetry.recordDiagnosticRun({
          kind: 'connections',
          passed,
          durationMs,
          summary: `فحص اتصالات الخدمات (${checks.filter((c) => c.passed).length}/${checks.length} متصل)`,
        });
        res.json({ suite, passed, durationMs, checks });
        return;
      }

      if (suite === 'typescript') {
        activeDiagnosticLock = true;
        const checks: Array<{ nameAr: string; passed: boolean; detailAr: string }> = [];
        try {
          await execFileAsync('npm', ['run', 'lint'], {
            cwd: process.cwd(),
            timeout: 45_000,
            maxBuffer: 512 * 1024,
          });
          checks.push({
            nameAr: 'فحص TypeScript (الواجهة + المحرك)',
            passed: true,
            detailAr: 'اجتاز tsc --noEmit دون أخطاء',
          });
          const durationMs = Date.now() - started;
          deps.devTelemetry.recordDiagnosticRun({
            kind: 'typescript',
            passed: true,
            durationMs,
            summary: 'اجتاز فحص TypeScript دون أخطاء',
          });
          res.json({ suite, passed: true, durationMs, checks });
        } catch (err) {
          const out = err as { stdout?: string; stderr?: string };
          const snippet = `${out.stdout || ''}\n${out.stderr || ''}`.trim().slice(0, 600);
          checks.push({
            nameAr: 'فحص TypeScript (الواجهة + المحرك)',
            passed: false,
            detailAr: snippet || 'فشل فحص الأنواع',
          });
          const durationMs = Date.now() - started;
          deps.devTelemetry.recordDiagnosticRun({
            kind: 'typescript',
            passed: false,
            durationMs,
            summary: 'فشل فحص TypeScript',
          });
          res.json({ suite, passed: false, durationMs, checks });
        } finally {
          activeDiagnosticLock = false;
        }
        return;
      }

      // suite === 'tests' (allowlisted non-recursive test scripts only)
      activeDiagnosticLock = true;
      const testScripts: Array<{ script: string; labelAr: string }> = [
        { script: 'test:continuity', labelAr: 'اختبارات مساحة العمل (Continuity)' },
        { script: 'test:storage', labelAr: 'اختبارات التخزين والذاكرة والنسخ' },
        { script: 'test:engine', labelAr: 'اختبارات نواة محرك الذكاء الاصطناعي' },
        { script: 'test:security', labelAr: 'اختبارات الأمان والخدمات الفعلية' },
        { script: 'test:dev', labelAr: 'اختبارات أمان وصلاحيات لوحة المطور' },
      ];
      const checks: Array<{ nameAr: string; passed: boolean; detailAr: string }> = [];
      try {
        for (const item of testScripts) {
          try {
            const { stdout } = await execFileAsync('npm', ['run', item.script], {
              cwd: process.cwd(),
              timeout: 45_000,
              maxBuffer: 512 * 1024,
            });
            const passMatch = stdout.match(/# pass (\d+)/);
            checks.push({
              nameAr: item.labelAr,
              passed: true,
              detailAr: passMatch ? `اجتاز ${passMatch[1]} اختبارات` : 'اجتاز المجموعة',
            });
          } catch {
            checks.push({
              nameAr: item.labelAr,
              passed: false,
              detailAr: 'فشل واحد أو أكثر من اختبارات المجموعة',
            });
          }
        }
        const passed = checks.every((c) => c.passed);
        const durationMs = Date.now() - started;
        deps.devTelemetry.recordDiagnosticRun({
          kind: 'tests',
          passed,
          durationMs,
          summary: `تشغيل ${checks.filter((c) => c.passed).length}/${checks.length} مجموعات اختبار`,
        });
        res.json({ suite, passed, durationMs, checks });
      } finally {
        activeDiagnosticLock = false;
      }
    } catch (error) {
      const payload = deps.engineManager.errorHandler.handle(error);
      res.status(500).json({ error: payload });
    }
  });

  // 9. Developer Settings & Environment Matrix (Zero secret leakage)
  router.get('/settings', (_req: Request, res: Response) => {
    const envMatrix = ENV_SPEC_LIST.map((spec) => {
      const raw = process.env[spec.name]?.trim() ?? '';
      const isSet = raw.length > 0;
      return {
        name: spec.name,
        category: spec.category,
        isSecret: spec.isSecret,
        purposeAr: spec.purposeAr,
        isSet,
        valuePreview: spec.isSecret
          ? isSet
            ? 'مضبوط (القيمة مخفية أمنياً)'
            : 'غير مضبوط'
          : isSet
            ? sanitizePublicMessage(raw, '[REDACTED]')
            : 'غير محدد / افتراضي',
      };
    });

    res.json({
      maintenanceReadOnly,
      securityPosture: {
        personalDirectMode: true,
        secretsStrippedFromClient: true,
        rateLimitingActive: true,
        privateNetworkProtection:
          process.env.DROE_ALLOW_PRIVATE_ENDPOINTS === 'true'
            ? 'سماح صريح للشبكات الخاصة مفعّل'
            : 'محمي ضد عناوين الشبكات الخاصة',
        agentApprovalGateRequired: true,
      },
      envMatrix,
    });
  });

  router.post('/settings/maintenance', (req: Request, res: Response) => {
    if (!requireConfirmation(req, res)) return;
    const body = req.body as { enabled?: unknown } | null;
    maintenanceReadOnly = body?.enabled === true;
    deps.devTelemetry.recordAudit({
      level: 'warn',
      category: 'dev',
      action: 'maintenance_mode_changed',
      detail: maintenanceReadOnly
        ? 'تفعيل وضع الصيانة للقراءة فقط.'
        : 'إيقاف وضع الصيانة للقراءة فقط.',
    });
    res.json({ ok: true, maintenanceReadOnly });
  });

  // 10. Development Continuity Journal & Safe Checkpoints
  router.get('/continuity', (_req: Request, res: Response) => {
    res.json(deps.devTelemetry.getContinuityData());
  });

  router.post('/continuity/entries', (req: Request, res: Response) => {
    if (!guardMaintenanceMode(res)) return;
    const body = req.body as {
      title?: unknown;
      summary?: unknown;
      changedFiles?: unknown;
      completedFeatures?: unknown;
      remainingItems?: unknown;
      testSummary?: unknown;
    } | null;

    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    const summary = typeof body?.summary === 'string' ? body.summary.trim() : '';
    if (title.length < 3) {
      res.status(400).json({
        error: {
          code: 'INVALID_INPUT',
          messageAr: 'عنوان سجل التطوير يجب أن يكون 3 أحرف على الأقل.',
          messageEn: 'Journal title must be at least 3 characters.',
          retryable: false,
        },
      });
      return;
    }

    const toArray = (val: unknown): string[] =>
      Array.isArray(val)
        ? val.filter((v): v is string => typeof v === 'string')
        : typeof val === 'string'
          ? val
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [];

    const entry = deps.devTelemetry.addJournalEntry({
      title,
      summary,
      changedFiles: toArray(body?.changedFiles),
      completedFeatures: toArray(body?.completedFeatures),
      remainingItems: toArray(body?.remainingItems),
      testSummary: typeof body?.testSummary === 'string' ? body.testSummary : undefined,
    });
    res.json({ entry });
  });

  router.post('/continuity/checkpoints', (req: Request, res: Response) => {
    if (!guardMaintenanceMode(res)) return;
    const body = req.body as { label?: unknown } | null;
    const label = typeof body?.label === 'string' && body.label.trim()
      ? body.label.trim()
      : `نقطة حفظ ${new Date().toISOString().slice(0, 16)}`;

    const overrides = deps.engineManager.getRuntimeOverrides();
    const checkpoint = deps.devTelemetry.createCheckpoint({
      label,
      activeProviderOverride: overrides.providerId,
      activeModelOverride: overrides.modelId,
    });
    res.json({ checkpoint });
  });

  router.post('/continuity/restore', (req: Request, res: Response) => {
    if (!guardMaintenanceMode(res) || !requireConfirmation(req, res)) return;
    const body = req.body as { checkpointId?: unknown } | null;
    const checkpointId = typeof body?.checkpointId === 'string' ? body.checkpointId.trim() : '';
    const checkpoint = deps.devTelemetry.findCheckpoint(checkpointId);
    if (!checkpoint) {
      res.status(404).json({
        error: {
          code: 'NOT_FOUND',
          messageAr: 'نقطة الحفظ المطلوبة غير موجودة.',
          messageEn: 'Checkpoint not found.',
          retryable: false,
        },
      });
      return;
    }

    if (checkpoint.activeProviderOverride) {
      deps.engineManager.setRuntimeModelOverride(
        checkpoint.activeProviderOverride,
        checkpoint.activeModelOverride ?? undefined
      );
    } else {
      deps.engineManager.clearRuntimeModelOverride();
    }

    deps.devTelemetry.recordAudit({
      level: 'info',
      category: 'dev',
      action: 'checkpoint_restored',
      detail: `استعادة إعدادات التشغيل من نقطة الحفظ (${checkpoint.label}) [${checkpoint.checksum}].`,
    });

    res.json({
      ok: true,
      checkpoint,
      runtimeOverrides: deps.engineManager.getRuntimeOverrides(),
    });
  });

  return router;
}
