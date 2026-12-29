import type {
  ModelFiveStateStatus,
  SelfDevInspectionSnapshot,
} from './selfDevInspector.ts';
import { sanitizeWorkerLogText } from './trainingWorkerPort.ts';

export interface SelfDevChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export type SelfDevChatIntent =
  | 'mutation_refused'
  | 'self_capability'
  | 'models_overview'
  | 'models_working'
  | 'models_disconnected'
  | 'gemini_independence'
  | 'training_engine'
  | 'training_blockers'
  | 'media_status'
  | 'project_errors'
  | 'resources_storage'
  | 'roadmap_plan'
  | 'catalog_licenses'
  | 'general_status';

export interface SelfDevChatReply {
  intent: SelfDevChatIntent;
  replyAr: string;
  readOnly: true;
  approvalRequired: boolean;
  inspectedAt: string;
}

function normalizeText(input: string): string {
  return input
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .trim();
}

function detectMutationRequest(norm: string): { matched: boolean; actionSummaryAr: string } {
  const deployMatch = /\b(deploy|push|sync|commit)\b|انشر|رفع الي github|نشر المشروع|زامن|مزامنه|ادفع التعديلات/.test(
    norm
  );
  if (deployMatch && !/(كيف|ماذا|هل|لماذا|حاله|متي|ينقص|افحص)/.test(norm)) {
    return {
      matched: true,
      actionSummaryAr: 'تنفيذ عملية نشر أو دفع/مزامنة (Deploy / Push / Sync)',
    };
  }

  const commandPrefixes = [
    /^(عدل|غير|احذف|امسح|اضف|انشئ|اكتب|ثبت|نزل|شغل|ابدا|نفذ|طبق|حدث|اصلح|اربط|اعمل)(?:\s|$)/,
    /\b(install|delete|remove|edit|modify|update|start training|run training|fix it|apply changes)\b/,
  ];
  const isQuestion = /^(هل|ما|ماذا|كيف|لماذا|اين|متي|كم|اكشف|اعرض|افحص|وضح|اشرح|لخص|ضع خطه|خطه)/.test(
    norm
  );
  if (!isQuestion && commandPrefixes.some((re) => re.test(norm))) {
    if (/(ثبت|نزل|install|pip|npm)/.test(norm)) {
      return { matched: true, actionSummaryAr: 'تثبيت حزم أو اعتماديات جديدة' };
    }
    if (/(شغل التدريب|ابدا التدريب|درب النموذج|start training|run training)/.test(norm)) {
      return { matched: true, actionSummaryAr: 'بدء مهمة تدريب نموذج فعلياً' };
    }
    if (/(احذف|امسح|delete|remove)/.test(norm)) {
      return { matched: true, actionSummaryAr: 'حذف ملفات أو سجلات من المشروع' };
    }
    if (/(عدل|غير|اكتب|اصلح|طبق|حدث|edit|modify|update|fix)/.test(norm)) {
      return { matched: true, actionSummaryAr: 'تعديل ملفات أو إعدادات في المشروع' };
    }
    if (/(اربط|انشئ|اضف|شغل|نفذ)/.test(norm)) {
      return { matched: true, actionSummaryAr: 'تنفيذ تعديل أو إجراء تشغيلي داخل المشروع' };
    }
  }

  return { matched: false, actionSummaryAr: '' };
}

export function classifySelfDevIntent(
  message: string,
  history: SelfDevChatTurn[] = []
): { intent: SelfDevChatIntent; mutationSummaryAr?: string } {
  const norm = normalizeText(message);
  const mutation = detectMutationRequest(norm);
  if (mutation.matched) {
    return { intent: 'mutation_refused', mutationSummaryAr: mutation.actionSummaryAr };
  }

  // Gemini independence
  if (
    /(gemini|جيميناي|جمناي|جمني)/.test(norm) &&
    /(مستقل|استقلال|ينقص|نستغني|بديل|اعتماد|فك الارتباط)/.test(norm)
  ) {
    return { intent: 'gemini_independence' };
  }
  if (/(الاستقلال|مستقل عن|بدون gemini|بدون جيميناي)/.test(norm)) {
    return { intent: 'gemini_independence' };
  }

  // Natural self-development capability questions (e.g. "هل يمكنك تطوير ذاتك؟")
  if (
    /(هل يمكن|هل تقدر|هل تستطيع|تقدر|تستطيع|يمكنك)/.test(norm) &&
    /(تطوير ذاتك|تطور ذاتك|تطور نفسك|تطوير نفسك|تدريب نفسك|تبني نموذجك|تحسن نفسك|تحسين ذاتك)/.test(
      norm
    )
  ) {
    return { intent: 'self_capability' };
  }

  // Training blockers (e.g. "ما الذي يمنعك من تدريب نموذج خاص؟")
  if (
    /(يمنع|منعك|عوائق|عقبات|لماذا لا|ليش ما|مشكله التدريب|سبب عدم|مانع|تقدر تدرب|تستطيع تدريب)/.test(
      norm
    ) &&
    /(تدريب|تدرب|نموذج|gpu|عامل|worker)/.test(norm)
  ) {
    return { intent: 'training_blockers' };
  }

  // Media status (image / video / audio)
  if (
    /(صور|صوره|فيديو|صوت|موسيقي|تعليق صوتي|tts|whisper|lyria|media|وسائط)/.test(norm)
  ) {
    return { intent: 'media_status' };
  }

  // Working models specifically
  if (
    /(نماذج|موديلات|مزود|مزودات|models)/.test(norm) &&
    /(تعمل|شغال|شغاله|متصل|متصله|نشط|نشطه|حاليا|يعمل|working|active|connected)/.test(norm)
  ) {
    return { intent: 'models_working' };
  }

  // Disconnected / unlinked models
  if (
    /(نماذج|موديلات|مزود|مزودات|models)/.test(norm) &&
    /(لم نربط|غير مربوط|غير متصل|لا يعمل|لا تعمل|معطل|ناقص|مفقود|unlinked|disconnected|missing)/.test(
      norm
    )
  ) {
    return { intent: 'models_disconnected' };
  }

  // Catalog & licenses
  if (
    /(كتالوج|ترخيص|تراخيص|رخصه|license|spdx|qwen|smollm|sdxl|flux|xtts|ltx|cogvideo|apache)/.test(
      norm
    )
  ) {
    return { intent: 'catalog_licenses' };
  }

  // Roadmap / development plan
  if (
    /(خطه|خارطه|طريق|الخطوه التاليه|ماذا نفعل|تطوير منظومه|اولويات|roadmap|plan|next step)/.test(
      norm
    )
  ) {
    return { intent: 'roadmap_plan' };
  }

  // Errors & issues
  if (
    /(اخطاء|خطا|مشاكل|مشكلات|اعطال|سجلات|تحذيرات|ثغرات|errors|issues|bugs|logs|health)/.test(
      norm
    )
  ) {
    return { intent: 'project_errors' };
  }

  // Training engine / worker
  if (
    /(محرك تدريب|تدريب النماذج|عامل التدريب|عامل خارجي|droe-training-worker|training worker|worker|fastapi|pytorch|torch|peft|lora|qlora|checkpoint)/.test(
      norm
    )
  ) {
    return { intent: 'training_engine' };
  }

  // Host resources / GPU / storage / datasets
  if (
    /(موارد|عتاد|gpu|vram|ram|cpu|ذاكره|معالج|قرص|تخزين|storage|r2|s3|بيانات|dataset|datasets|بيئه)/.test(
      norm
    )
  ) {
    return { intent: 'resources_storage' };
  }

  // All models overview
  if (/(نماذج|موديلات|مزود|مزودات|models|اكشف لي)/.test(norm)) {
    return { intent: 'models_overview' };
  }

  // Very short follow-up: inherit context from previous user message
  if (norm.length <= 28 && /(اكثر|فصل|تفاصيل|ومذا|وماذا|كمل|تابع|وضح)/.test(norm)) {
    const prevUser = [...history].reverse().find((h) => h.role === 'user');
    if (prevUser) {
      return classifySelfDevIntent(prevUser.content, []);
    }
  }

  return { intent: 'general_status' };
}

function formatFiveStateFlags(m: ModelFiveStateStatus): string {
  const parts: string[] = [];
  parts.push(m.inCode ? 'موجود في الكود' : 'غير موجود في الكود');
  parts.push(m.installed ? 'مثبّت' : 'غير مثبّت');
  parts.push(m.loaded ? 'محمّل' : 'غير محمّل');
  parts.push(m.connected ? 'متصل' : 'غير متصل');
  parts.push(m.trained ? 'مدرّب فعلياً' : 'غير مدرّب');
  return parts.join(' | ');
}

function buildNextStepLine(snap: SelfDevInspectionSnapshot): string {
  if (snap.worker.directory.packages.some((p) => p.group === 'api' && !p.installed)) {
    return 'الخطوة المنطقية التالية: تثبيت حزم خادم العامل (أو تشغيله داخل Docker) على بيئة منفصلة، ثم تجهيز بيئة GPU خارجية لتشغيل حزم PyTorch/Transformers/PEFT.';
  }
  if (!snap.worker.connected) {
    return 'الخطوة المنطقية التالية: استضافة droe-training-worker على خادم GPU خارجي وربطه بـ DROE عبر HTTPS وHMAC دون المساس بخادم المحادثة الأساسية.';
  }
  if (snap.catalog.runnableVerifiedCount === 0) {
    return 'الخطوة المنطقية التالية: تثبيت رقم مراجعة (commit hash) والتحقق من ترخيص نموذج أساسي واحد مثل Qwen2.5-1.5B-Instruct قبل إنشاء أول تجربة.';
  }
  if (snap.training.datasetsCount === 0) {
    return 'الخطوة المنطقية التالية: تجهيز مجموعة بيانات عربية/تطويرية موثقة الترخيص وخالية من مخرجات APIs مغلقة، ثم ربطها بمشروع تطوير.';
  }
  if (!snap.storage.durableExternal) {
    return 'الخطوة المنطقية التالية: ربط تخزين دائم خارجي (R2/S3) لحفظ الأوزان وCheckpoints خارج القرص المحلي.';
  }
  return 'الخطوة المنطقية التالية: تشغيل أول تجربة تدريب محدودة ومراقبة التقييم الفعلي مع اختبار Cold Reload من التخزين الدائم.';
}

function buildMutationRefusalReply(
  actionSummaryAr: string,
  snap: SelfDevInspectionSnapshot
): string {
  const lines = [
    `لا أستطيع تنفيذ «${actionSummaryAr}» تلقائياً من مساحة تطوير ذاتي.`,
    'هذه المساحة مضبوطة حالياً على وضع الفحص والقراءة والتحليل فقط، ولا أعدّل الملفات أو أثبّت الحزم أو أبدأ التدريب أو أنشر المشروع دون موافقة صريحة منك.',
    '',
    'ما سيحتاج إلى تغيير عند موافقتك:',
  ];

  if (actionSummaryAr.includes('تثبيت')) {
    const missing = snap.worker.directory.packages
      .filter((p) => !p.installed)
      .map((p) => p.name);
    lines.push(
      missing.length > 0
        ? `- تثبيت الحزم الناقصة (${missing.join(', ')}) داخل بيئة معزولة أو خادم GPU خارجي؛ لا توجد بطاقة GPU محلية هنا (${snap.host.gpu.detailAr}).`
        : '- التحقق من الحزم المطلوبة وإضافتها داخل بيئة التشغيل المحددة.'
    );
  } else if (actionSummaryAr.includes('تدريب')) {
    lines.push(
      `- لا يمكن بدء تدريب فعلي قبل ربط عامل GPU خارجي متصل (${snap.worker.connected ? 'متصل' : 'غير متصل حالياً'})، وتثبيت نموذج أساسي موثق الترخيص، وربط مجموعة بيانات موثقة.`
    );
  } else if (actionSummaryAr.includes('نشر') || actionSummaryAr.includes('مزامنة')) {
    lines.push(
      '- لن يتم تنفيذ أي Deploy أو Push أو Sync قبل تأكيدك الصريح بعد مراجعة التغييرات والاختبارات.'
    );
  } else {
    lines.push(
      '- تحديد الملفات أو الإعدادات المطلوب تعديلها بدقة، وتوضيح أثر كل تعديل، ثم الانتظار حتى توافق قبل لمس أي ملف.'
    );
  }

  lines.push(
    '',
    'يمكنني الآن الاستمرار في الفحص والتحليل وإعطائك الخطة التفصيلية، وأنت تقرر ما إذا كنت تريد اعتماد التنفيذ.'
  );
  return lines.join('\n');
}

function buildModelsOverviewReply(snap: SelfDevInspectionSnapshot): string {
  const connected = snap.modelsMatrix.filter((m) => m.connected);
  const trained = snap.modelsMatrix.filter((m) => m.trained);
  const catalogOnly = snap.modelsMatrix.filter(
    (m) => m.group === 'selfdev_catalog' && !m.trained
  );
  const mainDisconnected = snap.modelsMatrix.filter(
    (m) => m.group === 'main_engine' && !m.connected
  );

  const lines: string[] = [];
  lines.push('كشف حيّ لحالة جميع النماذج داخل المشروع (قراءة فقط):');
  lines.push('');

  lines.push('1) ما يعمل ومتصل فعلياً الآن:');
  if (connected.length === 0) {
    lines.push('- لا يوجد أي نموذج متصل فعلياً في هذه اللحظة.');
  } else {
    for (const m of connected) {
      lines.push(`- ${m.label} (${m.id}) — ${formatFiveStateFlags(m)}.`);
    }
  }
  lines.push('');

  lines.push('2) نماذج مدرّبة فعلياً في سجل DROE:');
  if (trained.length === 0) {
    lines.push(
      `- لا يوجد أي نموذج مدرّب فعلياً ومُتحقّق منه حتى الآن (عدد الإصدارات في السجل: ${snap.training.versionsCount}).`
    );
  } else {
    for (const m of trained) {
      lines.push(`- ${m.label} — ${formatFiveStateFlags(m)}.`);
    }
  }
  lines.push('');

  lines.push('3) نماذج موجودة في الكود وغير متصلة في المحرك الأساسي:');
  if (mainDisconnected.length === 0) {
    lines.push('- لا توجد نماذج متوقفة مسجلة في المحرك الأساسي.');
  } else {
    for (const m of mainDisconnected) {
      lines.push(`- ${m.label} (${m.source}) — ${formatFiveStateFlags(m)}.`);
    }
  }
  lines.push('');

  lines.push(
    `4) مرشّحات كتالوج تطوير الذات (${catalogOnly.length} نموذجاً — كلها في الكود فقط وغير مثبّتة أو مدرّبة):`
  );
  for (const m of catalogOnly) {
    lines.push(`- ${m.label} [${m.modality}] — ${formatFiveStateFlags(m)}.`);
  }
  lines.push('');

  lines.push('ما ينقص لتشغيل نماذجنا الخاصة:');
  lines.push(
    `- عامل تدريب GPU خارجي: ${snap.worker.connected ? 'متصل' : 'غير متصل'}.`
  );
  lines.push(
    `- نماذج كتالوج موثقة المراجعة والترخيص: ${snap.catalog.runnableVerifiedCount} من ${snap.catalog.totalCandidates}.`
  );
  lines.push(`- التخزين الدائم للأوزان: ${snap.storage.noteAr}`);
  lines.push('');
  lines.push(buildNextStepLine(snap));
  return lines.join('\n');
}

function buildModelsWorkingReply(snap: SelfDevInspectionSnapshot): string {
  const connected = snap.modelsMatrix.filter((m) => m.connected);
  const loaded = snap.modelsMatrix.filter((m) => m.loaded);
  const trained = snap.modelsMatrix.filter((m) => m.trained);

  const lines: string[] = [];
  lines.push('النماذج التي تعمل ومتصلة فعلياً حسب الفحص الحيّ:');
  lines.push('');

  if (connected.length === 0) {
    lines.push('- لا يوجد حالياً أي نموذج أو مزود متصل جاهز للرد.');
  } else {
    for (const m of connected) {
      lines.push(`- ${m.label} (${m.source}) — ${m.noteAr}`);
      lines.push(`  الحالة: ${formatFiveStateFlags(m)}.`);
    }
  }

  lines.push('');
  lines.push(`ملخص الدقة: متصل (${connected.length}) · محمّل/نشط (${loaded.length}) · مدرّب محلياً (${trained.length}).`);
  if (snap.mainEngine.geminiOnly) {
    lines.push(
      'تنبيه مهم: التشغيل النشط في المحرك الأساسي يعتمد حالياً على Gemini فقط، ولا يوجد نموذج مفتوح الأوزان مستقل متصل بعد.'
    );
  }
  lines.push('');
  lines.push(
    'ما لا يعمل حالياً: تدريب النماذج محلياً متوقف لعدم وجود GPU أو عامل خارجي متصل، ولا توجد نماذج صوت/صورة/فيديو مدرّبة ذاتياً.'
  );
  lines.push('');
  lines.push(buildNextStepLine(snap));
  return lines.join('\n');
}

function buildModelsDisconnectedReply(snap: SelfDevInspectionSnapshot): string {
  const disconnected = snap.modelsMatrix.filter((m) => !m.connected);
  const mainOff = disconnected.filter((m) => m.group === 'main_engine');
  const catalogOff = disconnected.filter((m) => m.group === 'selfdev_catalog');
  const mediaOff = disconnected.filter(
    (m) => m.group === 'media_video' || m.group === 'media_companion'
  );

  const lines: string[] = [];
  lines.push(`النماذج والمزودات غير المربوطة أو غير المتصلة حالياً (${disconnected.length} عنصراً):`);
  lines.push('');

  lines.push('في المحرك الأساسي:');
  if (mainOff.length === 0) {
    lines.push('- لا توجد نماذج غير مربوطة.');
  } else {
    for (const m of mainOff) {
      lines.push(`- ${m.label} (${m.source}): ${formatFiveStateFlags(m)}.`);
    }
  }
  lines.push('');

  lines.push('في كتالوج تطوير الذات (موجودة في الكود فقط ولم تُثبّت أو تُربط):');
  for (const m of catalogOff) {
    lines.push(`- ${m.label} [${m.modality}]: ${m.noteAr}`);
  }
  lines.push('');

  lines.push('في محركات الصور والصوت والفيديو:');
  if (mediaOff.length === 0) {
    lines.push('- جميع مزودات الوسائط المسجلة مضبوطة.');
  } else {
    for (const m of mediaOff) {
      lines.push(`- ${m.label} [${m.modality}]: ${m.noteAr}`);
    }
  }
  lines.push('');
  lines.push(buildNextStepLine(snap));
  return lines.join('\n');
}

function buildGeminiIndependenceReply(snap: SelfDevInspectionSnapshot): string {
  const lines: string[] = [];
  lines.push('تقييم الاستقلال عن Gemini بناءً على الفحص الفعلي للمشروع:');
  lines.push('');

  lines.push('ما يعمل الآن:');
  if (snap.mainEngine.configuredProvidersCount === 0) {
    lines.push('- لا يوجد أي مزود نشط في المحرك الأساسي حالياً.');
  } else {
    const activeNames = snap.mainEngine.providers
      .filter((p) => p.id !== 'unconfigured' && p.available)
      .map((p) => p.label);
    lines.push(`- المزودات المتصلة في المحرك الأساسي: ${activeNames.join('، ')}.`);
  }
  lines.push(
    `- البنية التحتية للتدريب المستقل موجودة في الكود: engine/selfdev/ مكتمل العقود، ومجلد droe-training-worker (${snap.worker.directory.exists ? 'موجود' : 'غير موجود'}) يحتوي على ${snap.worker.directory.presentFiles.length} ملفاً أساسياً.`
  );
  lines.push('');

  lines.push('ما ينقص DROE فعلياً ليصبح مستقلاً عن Gemini:');
  if (snap.geminiIndependenceGaps.length === 0) {
    lines.push('- لا توجد فجوات حرجة مسجلة حالياً للاستقلال النصي والوسائطي.');
  } else {
    snap.geminiIndependenceGaps.forEach((gap, i) => {
      lines.push(`${i + 1}. ${gap}`);
    });
  }
  lines.push('');

  lines.push('المتطلبات الأساسية للتشغيل الفعلي:');
  lines.push(
    `- عتاد GPU: الوضع المحلي الحالي (${snap.host.gpu.detailAr}) بذاكرة RAM ${snap.host.totalRamGb} GB؛ التدريب يحتاج خادم GPU خارجي (8–24 GB VRAM حسب النموذج).`
  );
  lines.push(
    `- تخزين دائم للأوزان: الحالي (${snap.storage.storeId}) ${snap.storage.durableExternal ? 'خارجي دائم' : 'محلي فقط ويحتاج R2/S3'}.`
  );
  lines.push('');
  lines.push(buildNextStepLine(snap));
  return lines.join('\n');
}

function buildTrainingEngineReply(snap: SelfDevInspectionSnapshot): string {
  const dir = snap.worker.directory;
  const apiInstalled = dir.packages.filter((p) => p.group === 'api' && p.installed).map((p) => p.name);
  const apiMissing = dir.packages.filter((p) => p.group === 'api' && !p.installed).map((p) => p.name);
  const mlInstalled = dir.packages.filter((p) => p.group === 'ml' && p.installed).map((p) => p.name);
  const mlMissing = dir.packages.filter((p) => p.group === 'ml' && !p.installed).map((p) => p.name);

  const lines: string[] = [];
  lines.push('فحص محرك تدريب النماذج (Self-Development + droe-training-worker):');
  lines.push('');

  lines.push('ما هو موجود في الكود ويعمل منطقياً:');
  lines.push(
    `- مجلد droe-training-worker: ${dir.exists ? `موجود (${dir.presentFiles.length} من ${dir.presentFiles.length + dir.missingFiles.length} ملفات متوقعة).` : 'غير موجود.'}`
  );
  lines.push(
    `- خلفية تدريب النصوص (worker/backends/text_hf.py): ${dir.textTrainingBackendInCode ? 'موجودة في الكود وتدعم LoRA وQLoRA وFull Fine-Tuning مع التحقق من التراخيص وCheckpoint الكامل.' : 'غير مكتملة في الكود.'}`
  );
  lines.push(
    `- مشاريع التطوير المسجلة: ${snap.training.projectsCount} · مجموعات البيانات: ${snap.training.datasetsCount} · التجارب: ${snap.training.experimentsCount} · الإصدارات: ${snap.training.versionsCount} · تقارير التقييم: ${snap.training.evalReportsCount}.`
  );
  lines.push('');

  lines.push('ما لا يعمل أو غير مثبّت حالياً:');
  lines.push(
    `- اتصال العامل الخارجي: ${snap.worker.connected ? `متصل (${snap.worker.workerId})` : `غير متصل (${snap.worker.probeReasonAr ?? snap.worker.workerId})`}.`
  );
  lines.push(
    `- Python على هذه البيئة: ${dir.pythonAvailable ? `مثبّت (${dir.pythonVersion ?? 'unknown'})` : 'غير متاح'}.`
  );
  lines.push(
    `- حزم واجهة العامل (API): مثبّت (${apiInstalled.length > 0 ? apiInstalled.join(', ') : 'لا شيء'}) · ناقص (${apiMissing.length > 0 ? apiMissing.join(', ') : 'لا شيء'}).`
  );
  lines.push(
    `- حزم التدريب (PyTorch/ML): مثبّت (${mlInstalled.length > 0 ? mlInstalled.join(', ') : 'لا شيء'}) · ناقص (${mlMissing.length > 0 ? mlMissing.join(', ') : 'لا شيء'}).`
  );
  lines.push(
    `- بطاقة الرسوميات (GPU): ${snap.host.gpu.detailAr}`
  );
  lines.push(
    `- خلفيات تدريب الوسائط (صور/صوت/فيديو): ${dir.mediaBackendsImplemented ? 'منفّذة' : 'قيد التطوير (منافذ غير منفّذة ترجع 503 حتى تنفيذها)'}.`
  );
  if (dir.missingFiles.length > 0) {
    lines.push(`- ملفات ناقصة داخل العامل: ${dir.missingFiles.join(', ')}.`);
  }
  lines.push('');

  lines.push(
    `مُنفّذات التقييم الفعلية المتصلة: نصوص (${snap.training.evalExecutorsConfigured.text ? 'متصل' : 'غير متصل'}) · صور (${snap.training.evalExecutorsConfigured.image ? 'متصل' : 'غير متصل'}) · صوت (${snap.training.evalExecutorsConfigured.audio ? 'متصل' : 'غير متصل'}) · فيديو (${snap.training.evalExecutorsConfigured.video ? 'متصل' : 'غير متصل'}).`
  );
  lines.push('');
  lines.push(buildNextStepLine(snap));
  return lines.join('\n');
}

function buildTrainingBlockersReply(snap: SelfDevInspectionSnapshot): string {
  const blockers: string[] = [];

  if (snap.host.gpu.status !== 'gpu_detected' && !snap.worker.connected) {
    blockers.push(
      `لا توجد بطاقة GPU محلية (${snap.host.gpu.detailAr}) ولا يوجد عامل تدريب GPU خارجي متصل.`
    );
  }
  const missingMl = snap.worker.directory.packages
    .filter((p) => p.group === 'ml' && !p.installed)
    .map((p) => p.name);
  if (missingMl.length > 0) {
    blockers.push(
      `حزم التدريب الفعلية غير مثبّتة في هذه البيئة: ${missingMl.join(', ')}.`
    );
  }
  const missingApi = snap.worker.directory.packages
    .filter((p) => p.group === 'api' && !p.installed)
    .map((p) => p.name);
  if (missingApi.length > 0) {
    blockers.push(
      `حزم تشغيل خادم العامل FastAPI غير مثبّتة هنا: ${missingApi.join(', ')}.`
    );
  }
  if (snap.catalog.runnableVerifiedCount === 0) {
    blockers.push(
      `لم يُتحقَّق بعد من مراجعة (commit hash) أو ترخيص أي نموذج في الكتالوج (0 من ${snap.catalog.totalCandidates}).`
    );
  }
  if (snap.training.datasetsCount === 0) {
    blockers.push(
      'لا توجد مجموعة بيانات موثقة ومسجلة للتدريب بعد (يجب أن تكون خالية من مخرجات APIs مغلقة وموثقة الترخيص).'
    );
  }
  if (!snap.storage.durableExternal) {
    blockers.push(
      `تخزين الأوزان الحالي (${snap.storage.storeId}) محلي فقط ولا يدعم الترقية السحابية الدائمة بعد.`
    );
  }
  const hasEval = Object.values(snap.training.evalExecutorsConfigured).some(Boolean);
  if (!hasEval) {
    blockers.push(
      'لا يوجد مُنفّذ تقييم متصل لإثبات Cold Reload والتوليد الحقيقي بعد انتهاء التدريب.'
    );
  }

  const lines: string[] = [];
  lines.push('العوائق الفعلية التي تمنع تدريب نموذجنا الخاص الآن:');
  lines.push('');
  if (blockers.length === 0) {
    lines.push('- لا توجد عوائق حرجة مكتشفة؛ البنية جاهزة لإعداد تجربة تدريب تجريبية.');
  } else {
    blockers.forEach((b, idx) => lines.push(`${idx + 1}. ${b}`));
  }
  lines.push('');
  lines.push('ملاحظة مهمة: ما هو جاهز فعلياً في الكود هو البنية المعمارية والأمنية ومنطق الجدولة والتراخيص والعقود؛ أما التنفيذ الفعلي فيحتاج البيئة والحزم والبيانات المذكورة أعلاه.');
  lines.push('');
  lines.push(buildNextStepLine(snap));
  return lines.join('\n');
}

function buildMediaStatusReply(snap: SelfDevInspectionSnapshot): string {
  const lines: string[] = [];
  lines.push('حالة محركات توليد الصور والفيديو والصوت والموسيقى:');
  lines.push('');

  if (!snap.media.available) {
    lines.push('- لم يتوفر سجل مزودات الوسائط من الخادم في هذا الفحص.');
  } else {
    const activeVideo = snap.media.videoProviders.filter((v) => v.configured);
    const offVideo = snap.media.videoProviders.filter((v) => !v.configured);
    lines.push('توليد الفيديو:');
    if (activeVideo.length > 0) {
      for (const v of activeVideo) {
        lines.push(`- [متصل] ${v.displayName}: ${v.statusNoteAr}`);
      }
    } else {
      lines.push('- لا يوجد مزود فيديو متصل حالياً.');
    }
    for (const v of offVideo) {
      lines.push(`- [غير متصل · موجود في الكود] ${v.displayName}: ${v.statusNoteAr}`);
    }
    lines.push('');

    lines.push('الصور والصوت والموسيقى والتفريغ الصوتي:');
    for (const c of snap.media.companions) {
      const state = c.configured ? 'متصل' : 'غير متصل · موجود في الكود';
      lines.push(`- [${state}] ${c.displayName} (${c.kind}): ${c.noteAr}`);
    }
  }
  lines.push('');

  lines.push('تدريب نماذج الوسائط الخاصة بـ DROE:');
  lines.push(
    `- عدد المرشّحات في الكتالوج: صور (${snap.catalog.byModality.image}) · صوت (${snap.catalog.byModality.audio}) · فيديو (${snap.catalog.byModality.video}).`
  );
  lines.push(
    `- حالة التنفيذ داخل droe-training-worker: ${snap.media.localTrainingMediaReady ? 'مكتمل' : 'قيد التطوير (منافذ غير منفّذة ترجع 503 حالياً)'}.`
  );
  lines.push(
    `- مُنفّذات التقييم: صور (${snap.training.evalExecutorsConfigured.image ? 'متصل' : 'غير متصل'}) · صوت (${snap.training.evalExecutorsConfigured.audio ? 'متصل' : 'غير متصل'}) · فيديو (${snap.training.evalExecutorsConfigured.video ? 'متصل' : 'غير متصل'}).`
  );
  lines.push('');
  lines.push(
    'الخطوة المنطقية التالية: حسم ما إذا كنت تريد تشغيل الوسائط أولاً عبر نقاط HTTP مستقلة (مثل ComfyUI/vLLM للصور والفيديو والصوت) أم البدء باستكمال نموذج النصوص المستقل قبل التوسع لتدريب الوسائط.'
  );
  return lines.join('\n');
}

function buildProjectErrorsReply(snap: SelfDevInspectionSnapshot): string {
  const blockers = snap.issues.filter((i) => i.severity === 'blocker');
  const warnings = snap.issues.filter((i) => i.severity === 'warn');
  const infos = snap.issues.filter((i) => i.severity === 'info');

  const lines: string[] = [];
  lines.push('فحص المشكلات والتحذيرات والأخطاء الحالية في المشروع:');
  lines.push('');

  lines.push(`عوائق حرجة تمنع التشغيل الفعلي للتدريب (${blockers.length}):`);
  if (blockers.length === 0) {
    lines.push('- لا توجد عوائق حرجة.');
  } else {
    for (const item of blockers) {
      lines.push(`- [${item.area}] ${item.summaryAr}`);
    }
  }
  lines.push('');

  lines.push(`تحذيرات ونواقص تشغيلية (${warnings.length}):`);
  if (warnings.length === 0) {
    lines.push('- لا توجد تحذيرات.');
  } else {
    for (const item of warnings) {
      lines.push(`- [${item.area}] ${item.summaryAr}`);
    }
  }

  if (infos.length > 0) {
    lines.push('');
    lines.push(`ملاحظات معمارية (${infos.length}):`);
    for (const item of infos) {
      lines.push(`- [${item.area}] ${item.summaryAr}`);
    }
  }

  if (snap.projectMeta.recentSelfDevIssues.length > 0) {
    lines.push('');
    lines.push(`آخر أحداث التحذير/الرفض في سجل تطوير الذات (${snap.projectMeta.recentSelfDevIssues.length}):`);
    for (const ev of snap.projectMeta.recentSelfDevIssues.slice(0, 5)) {
      lines.push(`- [${ev.stage}/${ev.outcome}] ${ev.messageAr}`);
    }
  } else {
    lines.push('');
    lines.push('- سجل أحداث تطوير الذات لا يحتوي حالياً على أخطاء أو عمليات مرفوضة.');
  }

  if (snap.projectMeta.recentServerErrors.length > 0) {
    lines.push('');
    lines.push(`أحدث أخطاء الخادم المسجلة (${snap.projectMeta.recentServerErrors.length}):`);
    for (const err of snap.projectMeta.recentServerErrors.slice(0, 5)) {
      lines.push(`- [${err.source}/${err.code}] ${err.messageAr}`);
    }
  }

  lines.push('');
  lines.push(buildNextStepLine(snap));
  return lines.join('\n');
}

function buildResourcesStorageReply(snap: SelfDevInspectionSnapshot): string {
  const lines: string[] = [];
  lines.push('الموارد الفعلية وبيئة التخزين على هذا الخادم:');
  lines.push('');
  lines.push(`- النظام: ${snap.host.platform} (${snap.host.arch}) · Node ${snap.host.nodeVersion}.`);
  lines.push(`- المعالج: ${snap.host.cpuCores} أنوية (${snap.host.cpuModel}).`);
  lines.push(
    `- الذاكرة (RAM): ${snap.host.totalRamGb} GB إجمالي · ${snap.host.freeRamGb} GB متاح · ${snap.host.usedRamGb} GB مستخدم.`
  );
  lines.push(`- بطاقة الرسوميات (GPU): ${snap.host.gpu.detailAr}`);
  lines.push(
    `- مجلد بيانات DROE: ${snap.host.dataDirOk ? 'سليم وقابل للاستخدام' : 'يحتاج فحصاً'} (${snap.host.dataDirNoteAr}).`
  );
  lines.push(`- مخزن الأوزان (Artifact Store): ${snap.storage.noteAr}`);
  lines.push(
    `- مجموعات البيانات المسجلة: ${snap.training.datasetsCount} · الإصدارات في السجل: ${snap.training.versionsCount} · ملفات الاختبار المعرفة في package.json: ${snap.projectMeta.testScripts.length}.`
  );
  lines.push('');
  lines.push(
    'التقييم العملي: هذه البيئة مناسبة لتشغيل الخادم وتجارب التحقق والاختبارات البرمجية فقط، لكنها غير مناسبة لتدريب النماذج الفعلية دون خادم GPU خارجي.'
  );
  lines.push('');
  lines.push(buildNextStepLine(snap));
  return lines.join('\n');
}

function buildCatalogLicensesReply(snap: SelfDevInspectionSnapshot): string {
  const lines: string[] = [];
  lines.push(
    `حالة كتالوج النماذج مفتوحة الأوزان والتراخيص (${snap.catalog.totalCandidates} مرشّحاً · ${snap.catalog.runnableVerifiedCount} موثق للتشغيل):`
  );
  lines.push('');
  for (const e of snap.catalog.entries) {
    const readiness = e.runnable ? 'موثق ومؤهل' : 'بانتظار تثبيت المراجعة والتحقق من الترخيص';
    lines.push(
      `- ${e.displayName} [${e.modality}] · ~${e.approxVramGb} GB VRAM · العربية: ${e.arabicSupport} · الترخيص: ${e.licenseSpdx} (${e.licenseStatus}) · المراجعة: ${e.revision} — ${readiness}.`
    );
  }
  lines.push('');
  lines.push(
    'سياسة الأمان الحالية تمنع إدراج أي نموذج كجاهز للتشغيل ما لم يُثبَّت رقم المراجعة (commit hash) وتُراجَع رخصته صراحةً.'
  );
  lines.push('');
  lines.push(buildNextStepLine(snap));
  return lines.join('\n');
}

function buildRoadmapPlanReply(snap: SelfDevInspectionSnapshot): string {
  const lines: string[] = [];
  lines.push('خطة عملية مرتبة لتطوير منظومة الذكاء الاصطناعي الخاصة بـ DROE (انطلاقاً من الوضع الفعلي الآن):');
  lines.push('');

  lines.push('المرحلة 1 — تثبيت الاستقلال التشغيلي (النصوص أولاً):');
  lines.push(
    `1. تشغيل droe-training-worker على خادم GPU خارجي (8–24 GB VRAM) مع تثبيت requirements.txt وrequirements-ml.txt، ثم ربطه بـ DROE عبر HTTPS وHMAC. (الحالة الآن: ${snap.worker.connected ? 'منجز' : 'لم يبدأ'}).`
  );
  lines.push(
    `2. ربط تخزين سحابي دائم للأوزان وCheckpoints (R2 أو S3) بدلاً من القرص المحلي (${snap.storage.storeId}). (الحالة الآن: ${snap.storage.durableExternal ? 'منجز' : 'قيد الانتظار'}).`
  );
  lines.push(
    `3. تثبيت رقم المراجعة والتحقق من ترخيص نموذج نصي عربي مناسب مثل Qwen2.5-1.5B-Instruct. (الحالة الآن: ${snap.catalog.runnableVerifiedCount}/${snap.catalog.totalCandidates} موثق).`
  );
  lines.push('');

  lines.push('المرحلة 2 — أول تدريب وتحقق حقيقي:');
  lines.push(
    `4. إعداد مجموعة بيانات عربية/تطويرية نظيفة وموثقة الترخيص وخالية من مخرجات APIs مغلقة. (الحالة الآن: ${snap.training.datasetsCount} مجموعة مسجلة).`
  );
  lines.push(
    '5. تنفيذ تجربة QLoRA قصيرة على العامل الخارجي، والتأكد من حفظ واستئناف Checkpoint الكامل (أوزان + Optimizer + Scheduler + RNG).'
  );
  lines.push(
    '6. ربط مُنفّذ تقييم حقيقي لإجراء اختبار Cold Reload من التخزين الدائم وتوليد مخرجات فعلية قبل ترقية النموذج.'
  );
  lines.push('');

  lines.push('المرحلة 3 — تقليص الاعتماد على Gemini وتوسيع الوسائط:');
  lines.push(
    '7. ربط النموذج المُرقّى (أو مزود مفتوح الأوزان مستقل) داخل بوابة المحادثة كمسار مستقل وقابل للتراجع (Rollback).'
  );
  lines.push(
    '8. ربط نقاط اتصال مستقلة للصور والصوت والفيديو، ثم استكمال خلفيات تدريب الوسائط داخل droe-training-worker (المنافذ الحالية 503).'
  );
  lines.push('');
  lines.push(
    'ملاحظة: هذه خطة تحليلية فقط ولم أغيّر أي ملف أو إعداد. أخبرني بأي مرحلة تريد فحص تفاصيلها أو اعتماد تنفيذها.'
  );
  return lines.join('\n');
}

function buildGeneralStatusReply(snap: SelfDevInspectionSnapshot): string {
  const connectedModels = snap.modelsMatrix.filter((m) => m.connected).length;
  const trainedModels = snap.modelsMatrix.filter((m) => m.trained).length;
  const blockersCount = snap.issues.filter((i) => i.severity === 'blocker').length;
  const warnsCount = snap.issues.filter((i) => i.severity === 'warn').length;

  const lines: string[] = [];
  lines.push('ملخص حيّ لمساحة تطوير ذاتي داخل DROE (فحص قراءة فقط):');
  lines.push('');
  lines.push('ما يعمل الآن:');
  lines.push(
    `- المحرك الأساسي: ${snap.mainEngine.connected ? `متصل عبر ${snap.mainEngine.activeProvider}${snap.mainEngine.activeModel ? ` (${snap.mainEngine.activeModel})` : ''}` : 'غير متصل'}.`
  );
  lines.push(
    `- النماذج والمزودات المتصلة حالياً: ${connectedModels} · المدرّبة محلياً فعلياً: ${trainedModels}.`
  );
  lines.push(
    `- بيئة الاستضافة: ${snap.host.cpuCores} أنوية CPU · ${snap.host.freeRamGb}/${snap.host.totalRamGb} GB RAM متاحة · GPU: ${snap.host.gpu.status === 'gpu_detected' ? snap.host.gpu.gpuModel : 'غير موجودة محلياً'}.`
  );
  lines.push('');
  lines.push('ما لا يعمل أو قيد التطوير:');
  lines.push(
    `- عامل التدريب الخارجي (droe-training-worker): ${snap.worker.connected ? 'متصل' : 'غير متصل'} (ملفات العامل الموجودة: ${snap.worker.directory.presentFiles.length}).`
  );
  lines.push(
    `- كتالوج النماذج: ${snap.catalog.runnableVerifiedCount} موثق للتشغيل من أصل ${snap.catalog.totalCandidates} مرشّحاً في الكود.`
  );
  lines.push(
    `- التخزين الدائم للأوزان: ${snap.storage.durableExternal ? 'خارجي دائم' : 'محلي فقط'} · مشاريع: ${snap.training.projectsCount} · بيانات: ${snap.training.datasetsCount}.`
  );
  lines.push(
    `- الملاحظات المرصودة: ${blockersCount} عوائق حرجة · ${warnsCount} تحذيرات.`
  );
  return lines.join('\n');
}

function buildSelfCapabilityReply(snap: SelfDevInspectionSnapshot): string {
  const connected = snap.modelsMatrix.filter((m) => m.connected);
  const loaded = snap.modelsMatrix.filter((m) => m.loaded);
  const trained = snap.modelsMatrix.filter((m) => m.trained);
  const catalogCount = snap.catalog.totalCandidates;
  const runnableCount = snap.catalog.runnableVerifiedCount;

  const missingMl = snap.worker.directory.packages
    .filter((p) => p.group === 'ml' && !p.installed)
    .map((p) => p.name);

  const lines: string[] = [];
  lines.push('بصراحة ووفق الفحص الفعلي الآن: لا أستطيع تطوير أو تدريب نفسي تلقائياً في هذه اللحظة، لكنني أستطيع فحص البنية والتخطيط بدقة دون أي تعديل.');
  lines.push('');

  lines.push('ما يعمل فعلياً الآن:');
  lines.push(
    `- الفحص الحيّ للقراءة فقط يعمل على بيئة الاستضافة (${snap.host.cpuCores} أنوية CPU · ${snap.host.freeRamGb}/${snap.host.totalRamGb} GB RAM متاحة).`
  );
  lines.push(
    `- بنية تطوير الذات وعامل التدريب droe-training-worker موجودة في الكود (${snap.worker.directory.presentFiles.length} ملفاً أساسياً).`
  );
  lines.push(
    `- حالة النماذج الآن: موجود في الكتالوج (${catalogCount} مرشّحاً، ${runnableCount} موثق) · متصل (${connected.length}) · محمّل (${loaded.length}) · مدرّب فعلياً (${trained.length}).`
  );
  lines.push('');

  lines.push('ما يمنع التطوير الذاتي الفعلي حالياً:');
  lines.push(
    `- عامل التدريب GPU الخارجي: ${snap.worker.connected ? 'متصل' : 'غير متصل'} · GPU محلية: ${snap.host.gpu.status === 'gpu_detected' ? snap.host.gpu.gpuModel : 'غير موجودة'}.`
  );
  if (missingMl.length > 0) {
    lines.push(`- حزم التدريب غير مثبّتة هنا: ${missingMl.join(', ')}.`);
  }
  if (!snap.storage.durableExternal) {
    lines.push(`- التخزين الدائم للأوزان: ${snap.storage.noteAr}`);
  }
  lines.push(
    `- مجموعات البيانات الموثقة: ${snap.training.datasetsCount} · مُنفّذات التقييم المتصلة: ${Object.values(snap.training.evalExecutorsConfigured).filter(Boolean).length}/4.`
  );
  lines.push('');

  lines.push('قاعدة الأمان: لا أنفّذ أي تعديل ملفات أو تثبيت حزم أو تدريب أو نشر من هذه المحادثة دون موافقة صريحة منك.');
  lines.push('');
  lines.push(buildNextStepLine(snap));
  return lines.join('\n');
}

export function generateSelfDevChatReply(
  message: string,
  snapshot: SelfDevInspectionSnapshot,
  history: SelfDevChatTurn[] = []
): SelfDevChatReply {
  const { intent, mutationSummaryAr } = classifySelfDevIntent(message, history);
  let rawReply: string;
  let approvalRequired = false;

  switch (intent) {
    case 'mutation_refused':
      approvalRequired = true;
      rawReply = buildMutationRefusalReply(
        mutationSummaryAr || 'تعديل أو تنفيذ إجراء داخل المشروع',
        snapshot
      );
      break;
    case 'self_capability':
      rawReply = buildSelfCapabilityReply(snapshot);
      break;
    case 'models_overview':
      rawReply = buildModelsOverviewReply(snapshot);
      break;
    case 'models_working':
      rawReply = buildModelsWorkingReply(snapshot);
      break;
    case 'models_disconnected':
      rawReply = buildModelsDisconnectedReply(snapshot);
      break;
    case 'gemini_independence':
      rawReply = buildGeminiIndependenceReply(snapshot);
      break;
    case 'training_engine':
      rawReply = buildTrainingEngineReply(snapshot);
      break;
    case 'training_blockers':
      rawReply = buildTrainingBlockersReply(snapshot);
      break;
    case 'media_status':
      rawReply = buildMediaStatusReply(snapshot);
      break;
    case 'project_errors':
      rawReply = buildProjectErrorsReply(snapshot);
      break;
    case 'resources_storage':
      rawReply = buildResourcesStorageReply(snapshot);
      break;
    case 'catalog_licenses':
      rawReply = buildCatalogLicensesReply(snapshot);
      break;
    case 'roadmap_plan':
      rawReply = buildRoadmapPlanReply(snapshot);
      break;
    case 'general_status':
    default:
      rawReply = buildGeneralStatusReply(snapshot);
      break;
  }

  // Final defense-in-depth sanitization to ensure zero credential leaks
  const safeReply = sanitizeWorkerLogText(rawReply, 12000);

  return {
    intent,
    replyAr: safeReply,
    readOnly: true,
    approvalRequired,
    inspectedAt: snapshot.capturedAt,
  };
}
