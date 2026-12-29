# DROE — التصميم المعماري الشامل والنهائي (Master Architecture Blueprint)

> **حالة الوثيقة:** مرجع معماري معتمد للتخطيط (دون تعديل أي كود أو إعدادات تشغيل أو استضافة).  
> **النطاق:** منصة **DROE** كمنصة ذكاء اصطناعي مستقلة ومتعددة القدرات، قابلة للتوسع عالمياً، وغير مرتبطة بمزود واحد.  
> **تاريخ الإصدار:** 2026-12-24  
> **مبدأ التصميم الحاكم:** الحفاظ الكامل على جميع المكونات والاختبارات والهوية البصرية الحالية، والبناء التدريجي فوقها وفق نمط **Hexagonal Architecture (Ports & Adapters)** مع **مصدر حقيقة واحد (Single Source of Truth)** لكل مجال.

---

## 1. جرد الوضع الحالي (الأساس الفعلي في المشروع)

المنصة تمتلك بالفعل أساساً هندسياً مفصولاً عن الواجهة ومستقلاً عن مزود بعينه:

| الطبقة / الملف | الوضع الحالي الموثّق في الكود | الفجوة المطلوب إغلاقها |
|---|---|---|
| `engine/types.ts` | عقد `ModelProvider` موحد (`id`, `providerType`, `displayName`, `isAvailable`, `listModels`, `generateStream`). | `ModelCapability` يضم فقط `streaming \| arabic \| english \| reasoning \| tools`؛ ينقصه `coding`, `vision`, `citations`, `structured_output`, `long_context`, `audio`, `video`. |
| `engine/core/EngineManager.ts` | يسجل 4 مزودين: `UnconfiguredProvider`, `GeminiApiProvider` (مؤقت عبر الخادم)، `OpenWeightHttpProvider` (OpenAI SSE)، و`DroeCustomModelProvider`. | لا يوجد `ProviderRegistry` ديناميكي ببطاقة `ModelSpec` (تكلفة/سرعة/خصوصية/صحة حية). |
| `engine/models/ModelManager.ts` | يختار مزوداً واحداً ثابتاً بأولوية (`pinned` ← `DROE_ACTIVE_PROVIDER` ← `open-weight` ← `droe-custom` ← `gemini` ← `unconfigured`). | لا يوجد توجيه ذكي حسب نوع المهمة أو سلسلة Fallback / Circuit Breaker. |
| `engine/providers/GeminiApiProvider.ts` | مزود مؤقت عبر الخادم فقط باستخدام `@google/genai` Interactions API (لا يُستدعى من المتصفح). | يجب الحفاظ على حظر استيراد `@google/genai` خارج هذا الملف فقط. |
| `engine/providers/OpenWeightHttpProvider.ts` | محوّل SSE متوافق مع OpenAI API (Ollama / llama.cpp / OpenRouter / Groq / HuggingFace) مع حماية SSRF. | جاهز للتوسع عبر متغيرات البيئة لإضافة مزودات متوافقة دون تعديل الكود. |
| `engine/providers/DroeCustomModelProvider.ts` | فتحة مخصصة (`droe-custom`) لنموذج DROE المستقبلي المضبوط/الخاص. | غير مهيأة بنموذج فعلي بعد (تحتاج استضافة/GPU وتقييم جودة لاحقاً). |
| `engine/core/ConversationOrchestrator.ts` | جلسات LRU في الذاكرة (حتى 200 جلسة و48 رسالة للجلسة) مع عزل وإيقاف فوري (`AbortController`). | لا يوجد `SessionDigest` لضغط التاريخ الطويل بدلاً من القص عند 48 رسالة. |
| `engine/core/PromptManager.ts` | يحقن سياق `Continuity` والذكريات المعتمدة والمرفقات (حتى 3) ومصادر الويب (حتى 5)، ويفصل `default` عن `developer`. | لا يوجد `ContextBudgeter` ديناميكي يضبط حجم السياق حسب نوع المهمة وميزانية الرموز. |
| `engine/search/webSearchService.ts` | بحث ويب حقيقي مجاني دون مفاتيح (`DuckDuckGo Instant`, `Wikipedia ar/en`, `Hacker News`, `StackOverflow`, `GitHub`) + دعم اختياري لـ `SearXNG`. | لا يوجد جلب آمن لنص الصفحات (`Safe Page Reader`) أو تقطيع ومطابقة ادعاءات على مستوى الجملة. |
| `engine/files/fileAnalyzer.ts` | استخراج نص محلي حقيقي (`PDF` via `unpdf`, `DOCX` via `mammoth`, `XLSX/XLS` via `xlsx`, `CSV/TXT/MD/JSON`) مع تحقق `magic bytes` ورفض التنفيذيات (حد 5MB و14,000 حرف). | لا يوجد `ChunkIndexer` للمستندات الكبيرة ولا تحليل بصري/OCR محلي للصور دون `VisionProvider`. |
| `engine/media/mediaProviderService.ts` | فتحات صادقة متوافقة مع HTTP لـ `image / audio / video` دون توليد وسائط وهمية. | لا يوجد نظام مهام غير متزامنة (`MediaJob`)؛ والخدمات غير مضبوطة حالياً. |
| `src/core/media/voiceMediaService.ts` | تسجيل صوتي حقيقي (`MediaRecorder`) وإملاء عربي (`SpeechRecognition` بـ `ar-SA`) مع فصل صارم بين النتائج النهائية والمؤقتة. | يعتمد على دعم المتصفح لـ `SpeechRecognition`؛ قابل لإضافة فتحة Whisper/AudioProvider لاحقاً. |
| `engine/agent/actionApprovalGate.ts` | 4 مستويات خطورة (`safe`, `requires_approval`, `sensitive`, `prohibited`)، رموز لمرة واحدة، إعادة إصدار آمنة بعد التحديث، عزل `default`/`developer`، حفظ ذري تحت `DROE_DATA_DIR`، وفصل أوامر `device_*` كواجهات فقط. | لا يوجد `ToolRegistry` موحد ولا `StepExecutor` متسلسل يمرر مخرجات كل خطوة للتي تليها كوكيل عام. |
| `src/core/memory/memoryService.ts` | ذاكرة طويلة المدى بنظام موافقة مسبقة (`PendingMemoryCandidate`)، حظر الأسرار والمفاتيح، عزل `(userId, projectId)`. | الاسترجاع لفظي بالكلمات المفتاحية فقط (لا يوجد BM25 عربي محسّن أو Embeddings). |
| `src/core/continuity/*` & `src/types/continuity.ts` | بنية مشاريع كاملة: قرارات بتاريخ تعديل، مشكلات، مهام، إنجازات موثقة، مراجع، خط زمني، ومقترحات معلقة بموافقة المستخدم. | مربوطة محلياً؛ تحتاج ربطاً أوسع مع `AssetStore` والمكتبة ووكلاء المهام. |
| `src/core/studio/creatorStudioService.ts` | مسودات `article \| post \| script` بمراحل `idea \| draft \| review \| approved` و`autoPublishEnabled: false`. | غير مربوطة بعد بـ `MediaJob` أو تقارير `Research Engine` أو المكتبة الموحدة. |
| `src/storage/*` & `src/core/cloud/CloudSyncPort.ts` & `engine/auth/AuthBoundary.ts` | تخزين `Local-First` (`localStorage`) + نسخ احتياطي JSON موثق (`schemaVersion: 1`)، وعقود جاهزة للمصادقة والمزامنة. | لا توجد مصادقة مستخدمين أو قاعدة بيانات سحابية مفعلة بعد. |
| `src/platform/androidBridge.ts` & `android/` | غلاف Capacitor 7 (`Keyboard`, `SplashScreen`, `StatusBar`). | لا يوجد منفذ Kotlin أصلي أو Accessibility لأوامر `device_*`. |
| `src/components/ConversationsDrawer.tsx` & `src/types/chat.ts` | قائمة محادثات بسيطة مع إنشاء وحذف. | لا يوجد حقل `pinned?: boolean` ولا القائمة الجانبية السباعية المنظمة (`الصور، المكتبة، تخصيص، التحكم عن بُعد، استكشاف، المثبت، الدردشات`). |
| `engine/dev/devControlRouter.ts` | مركز تحكم مطور مع قياسات صحة/أخطاء/تشخيص وفحص أسماء متغيرات البيئة وتبديل مؤقت للمزود. | جاهز للتوسع لدعم معاينة مسار التوجيه (`route-preview`) وتقارير `Gateway`. |

---

## 2. المبدأ المعماري الحاكم والمخطط العام

تعتمد المنظومة على **6 طبقات مفصولة** بحيث:
- لا تعرف الواجهة (`src/components/*`) اسم أي مزود ذكاء اصطناعي.
- لا يرتبط المحرك (`engine/`) بأي شركة أو نموذج محدد.
- لا يختلط سياق المحادثات العادية (`default`) مع وضع المطور (`developer`).
- لا يتجاوز أي وكيل أو ميزة بوابة الموافقات (`ActionApprovalGate`).

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    1. طبقة الواجهة والمنصات (Clients)                   │
│   Web SPA (React + RTL)  │  Android Shell (Capacitor 7 / لاحقاً Kotlin)  │
│   Chat · Sidebar(7) · Workspace · Studio · Library · Media · DevCenter  │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ AIEnginePort + REST/SSE موحّد
┌───────────────────────────────▼─────────────────────────────────────────┐
│              2. طبقة التحكم والأمان (API & Policy Plane)                │
│  RateLimit · CORS · InputValidator · AuthBoundary · Mode Isolation      │
│  (default ≠ developer) · ActionApprovalGate (4 tiers + 1-time tokens)   │
└───────┬───────────────────────┬──────────────────────────┬──────────────┘
        │                       │                          │
┌───────▼───────────┐  ┌────────▼────────────┐  ┌──────────▼──────────────┐
│ 3. DROE AI Gateway│  │ 4. Context & Memory │  │ 5. Capability Bus       │
│  TaskClassifier   │  │  Continuity Engine  │  │  • Research (Web/SearX) │
│  CapabilityRouter │  │  Approved Memory    │  │  • Files & Code Indexer │
│  Fallback/Health  │  │  Context Budgeter   │  │  • Media Hub (I/A/V)    │
│  Usage Telemetry  │  │  Secret Guard       │  │  • Agent Runtime        │
└───────┬───────────┘  └────────┬────────────┘  │  • Creator Studio       │
        │                       │               └──────────┬──────────────┘
┌───────▼───────────────────────▼──────────────────────────▼──────────────┐
│                6. طبقة المزودين والتخزين (Adapters)                      │
│  Gemini (مؤقت) │ Open-Weight SSE │ Anthropic/OpenAI/DeepSeek (مستقبلاً)  │
│  DROE Custom   │ Media Providers │ SearXNG / Public Web │ Local/CloudDB │
└─────────────────────────────────────────────────────────────────────────┘
```

### تدفق الطلب القياسي (Request Lifecycle)

```text
User Input (text / voice / files / mode)
   │
   ▼
[API & Policy Plane]  ──► التحقق من المدخلات + RateLimit + تحديد النطاق (userId, mode, conversationId)
   │
   ▼
[TaskClassifier]      ──► تصنيف حتمي (<1ms): chat | reasoning | coding | research | multimodal | studio | agent
   │
   ▼
[Capability Bus]      ──► تشغيل الأدوات المطلوبة فقط (Lazy Loading) + عزل أي محتوى خارجي كـ untrusted data
   │
   ▼
[Context Engine]      ──► بناء ContextPacket مضبوط بميزانية رموز (Continuity + Memory + Files + Research + Digest)
   │
   ▼
[CapabilityRouter]    ──► ترشيح واختيار أفضل مزود/نموذج متاح وفق سياسة الخصوصية والتكلفة والسرعة
   │
   ▼
[Unified SSE Stream]  ──► start → route_meta → stage → citations → delta → approval_request → usage → done
   │
   ▼
[Resilience & Logs]   ──► Fallback تلقائي عند 429/5xx/TIMEOUT + تسجيل مقاييس غير حساسة محلياً
```

---

## 3. الأنظمة العشرة بالتفصيل

### النظام 1: جميع مزودي الذكاء الاصطناعي وتوحيدهم وتوجيه المهام بينهم

- **الموجود حالياً**: `ModelProvider` في `engine/types.ts` مع `GeminiApiProvider` (مؤقت)، `OpenWeightHttpProvider` (Ollama / llama.cpp / OpenRouter / Groq / HF)، `DroeCustomModelProvider`، و`UnconfiguredProvider`.
- **التصميم النهائي**:
  - إنشاء **`ProviderRegistry`** ديناميكي يدعم **3 عائلات مستقلة من المزودين**:
    1. **LLM / Reasoning / Coding** (عقد `ModelProvider`): مزود سحابي مؤقت عبر مفاتيح الخادم، نماذج `Open-Weight` مجانية أو مستضافة محلياً، أو `droe-custom`.
    2. **Multimodal / Media** (عقد `MediaProvider`): رؤية/OCR، توليد صور، صوت (TTS/STT)، وتوليد فيديو.
    3. **Search / Retrieval** (عقد `SearchProvider`): بحث ويب عام، `SearXNG` ذاتي الاستضافة، أو مزودات بحث خارجية مستقبلاً.
  - **توسيع `ModelCapability`** في `engine/types.ts` إلى:
    `streaming | arabic | english | reasoning | coding | vision | tools | citations | structured_output | long_context | audio | video`.
  - **بطاقة وصف موحدة لكل نموذج (`ModelSpec`)**:
    - `id`, `providerId`, `providerType`, `family`
    - `capabilities[]`, `contextWindow`
    - `costTier`: `'free' | 'low' | 'medium' | 'high'`
    - `latencyTier`: `'fast' | 'balanced' | 'deep'`
    - `privacyTier`: `'local' | 'self_hosted' | 'external_api'`
    - `healthStatus`: `'healthy' | 'degraded' | 'cooldown' | 'unconfigured'`
  - **سياسة التوجيه الافتراضية حسب نوع المهمة**:
    - `fast_chat` ← أسرع نموذج متاح (محلي / مجاني / خفيف).
    - `reasoning / complex_problem` ← أعلى نموذج قدرة في `reasoning`.
    - `coding / architecture` ← نموذج يدعم `coding + long_context`.
    - `research` ← مسار `SearchProvider` + نموذج يدعم `citations`.
    - `multimodal / image_input` ← نموذج يدعم `vision` أو إبلاغ المستخدم بصراحة عند عدم توفره دون تخمين.
    - `studio` ← نموذج قوي في الصياغة العربية/الإنجليزية مع مخرجات منظمة.

### النظام 2: `DROE AI Gateway` واستقلاله التام عن Gemini

- **القاعدة الهندسية الإلزامية**: يُحظر استيراد `@google/genai` أو الاعتماد على بنية ردود Gemini في أي ملف خارج `engine/providers/GeminiApiProvider.ts`.
- **المكونات الخمسة للبوابة (تُبنى فوق `ModelManager.ts` و`EngineManager.ts`)**:
  1. **`TaskClassifier`**: مصنّف حتمي سريع (`< 1ms`، صفر تكلفة API) يعتمد على إشارات واضحة فقط: `mode` (`default`/`developer`)، نوع المرفقات، تفعيل البحث أو الاستوديو أو الوكيل، أو اختيار المستخدم للوضع (*تلقائي / سريع / عميق / برمجة / بحث*).
  2. **`CapabilityRouter`**: يرشّح النماذج التي تطابق القدرات المطلوبة، ويستبعد النماذج غير الصحية أو المخالفة لسياسة الخصوصية، ثم يرتّبها وفق أولوية المستخدم: `local-first | free-first | quality-first | latency-first`.
  3. **`ResilienceLayer` (Fallback + Circuit Breaker)**: عند `429` أو `5xx` أو `TIMEOUT`:
     - ينتقل تلقائياً للمزود البديل المسموح ضمن نفس `privacyTier` (لا يرسل بيانات مصنفة `local` إلى `external_api` أبداً).
     - يضع المزود المتعطل في حالة `cooldown` مؤقتة لمنع تكرار التأخير.
     - يُبلّغ الواجهة بالمزود الذي نفّذ الطلب فعلياً عبر حدث `route_meta`.
  4. **`UnifiedStreamEnvelope`**: يحوّل مخرجات كل مزود إلى أحداث SSE موحدة:
     `start` · `route_meta` · `stage` · `citations` · `delta` · `approval_request` · `usage` · `done` · `error`.
  5. **`Evaluation & Telemetry Store`** (محلياً تحت `DROE_DATA_DIR`): يسجل لكل طلب (نوع المهمة، المزود، النموذج، زمن الاستجابة، رمز النجاح/الخطأ) **دون تخزين محتوى المحادثات أو الأسرار**، ليُستخدم لاحقاً في تقييم الأداء واختيار/ضبط نموذج DROE الخاص (`droe-custom`).

### النظام 3: `DROE Continuity` والذاكرة وسياق المشاريع

- **الموجود حالياً**: `ContinuityProject` (`mainGoal`, `lastDocumentedStage`, `nextStep`, `decisions` بتاريخ تعديل، `openIssues`, `upcomingTasks`, `verifiedAchievements`, `references`, `pendingProposals`, `timeline`) + `LongTermMemoryEntry` (موافقة مسبقة، حظر أسرار) + `PromptManager.ts`.
- **التصميم النهائي (`Context Engine`)**:
  - **مصفوفة العزل الإلزامية**: كل سياق مرتبط بمفتاح رباعي `(userId, mode, projectId, conversationId)`. لا تتسرب ذاكرة مشروع إلى مشروع آخر، ولا محادثة عادية إلى وضع `developer`.
  - **عقد `ContextPacket` وميزانية الرموز (`ContextBudgeter`)**:
    1. **أولوية 1 (ثابتة)**: تعليمات نظام DROE الأساسية + قواعد الصدق وعدم اختلاق المصادر أو التنفيذ.
    2. **أولوية 2**: ملخص المشروع النشط (الهدف الرئيسي + آخر مرحلة + الخطوة التالية + أحدث قرارات `active` ومشكلات `high` فقط).
    3. **أولوية 3**: أعلى 3–6 ذكريات معتمدة مطابقة للاستعلام.
    4. **أولوية 4**: مقاطع الملفات والمصادر المرتبطة مباشرة بالسؤال (موسومة صراحةً كـ `untrusted data` لمنع Prompt Injection).
    5. **أولوية 5**: نافذة المحادثة الحديثة + ملخص مضغوط للرسائل الأقدم (**`SessionDigest`**) بدلاً من القص الأعمى عند 48 رسالة.
  - **تطوير الاسترجاع (`MemoryRetrieverPort`)**:
    - البدء بفهرسة محلية عربية/إنجليزية (BM25 + Tokenization وتجذير عربي خفيف، صفر تكلفة).
    - واجهة قابلة لاحقاً لإضافة Embeddings محلية أو سحابية دون تغيير `memoryService.ts`.
  - **القاعدة الذهبية**: لا يُعدَّل مشروع أو تُحفظ ذاكرة من مخرجات النموذج تلقائياً؛ تمر كافة التغييرات عبر `pendingProposals` / `PendingMemoryCandidate` بموافقة المستخدم الصريحة.

### النظام 4: البحث المتقدم والموثق (`Research Engine`)

- **الموجود حالياً**: `webSearchService.ts` (DuckDuckGo Instant، ويكيبيديا العربية والإنجليزية، Hacker News، StackOverflow، GitHub + دعم `SearXNG` اختياري) بدون مفاتيح API.
- **التصميم النهائي**:
  - واجهة **`SearchProvider`** موحدة تقبل مزود البحث المجاني الحالي أو `SearXNG` ذاتي الاستضافة أو مزودات خارجية مستقبلاً.
  - **مسار بحث من 4 مراحل**:
    1. **`Query Planner`**: تفكيك الأسئلة المركبة إلى استعلامات عربية وإنجليزية متوازنة.
    2. **`Source Aggregator`**: جلب متوازٍ مع إزالة الروابط المكررة، والتحقق الصارم من الروابط (حماية SSRF ضد العناوين الداخلية والبيانات الوصفية السحابية).
    3. **`Safe Page Reader`** (توسعة لاحقة): جلب نص مقروء من أفضل 2–4 صفحات بحد حجم ومهلة صارمة وتحويله لمقتطفات (`chunks`) موثقة، دون تنفيذ أي JavaScript.
    4. **`Citation Verifier`**: ربط كل ادعاء بمصدره (`[1]`، العنوان، الرابط الدقيق، التاريخ، اسم المصدر) مع تصنيف صريح: *موثق من مصدر / يحتاج تحققاً / غير متوفر*.
  - **وضع Deep Research** (اختياري): يعمل فوق `Agent Runtime` كسلسلة خطوات قراءة آمنة (`safe`) وينتج تقريراً موثقاً في المحادثة أو مسودة قابلة للتعديل داخل `Creator Studio`.

### النظام 5: البرمجة وتحليل المشاريع والملفات (`Code & Files Workspace`)

- **الموجود حالياً**: `fileAnalyzer.ts` (`PDF`, `DOCX`, `XLSX/XLS`, `CSV`, `TXT`, `MD`, `JSON` مع فحص `magic bytes` وحظر الملفات التنفيذية) + وضع `developer` المعزول + `devControlRouter.ts`.
- **التصميم النهائي**:
  - **مخزن موحّد للملفات والمرفقات (`AssetStorePort`)**: بدلاً من بقاء المرفق محصوراً داخل محادثة واحدة، يُفهرس في قسم **المكتبة** مع بياناته الوصفية (`id`, `hash`, `size`, `mimeType`, `projectId?`, `mode`, `extractedSummary`, `chunksCount`, `createdAt`).
  - **تقطيع وفهرسة المستندات الكبيرة (`ChunkIndexer`)**: تجاوز السقف الحالي (`14,000` حرف) عبر حفظ مقاطع الملف محلياً واسترجاع المقاطع ذات الصلة فقط لكل سؤال بدلاً من إرسال الملف كاملاً.
  - **محلل المشاريع البرمجية (`WorkspaceIndexer`)** في وضع `developer`:
    - قراءة هيكل ملفات/مجلدات مصرح بها فقط (وضع **قراءة فقط افتراضياً**، بدون تشغيل أوامر Shell).
    - توليد خريطة اعتماديات وملخص معماري لكل وحدة.
    - عرض أي اقتراح تعديل كـ **`Diff / Patch` للمراجعة البشرية** قبل تطبيقه؛ لا تعديل صامت للملفات.
  - **التحليل البصري والـ OCR**: يعمل حصراً عبر فتحة `VisionProvider`. عند غيابه يُخطر المستخدم بصراحة دون اختلاق قراءة للصورة.

### النظام 6: إنشاء الصور والفيديو والصوت (`Media Hub`)

- **الموجود حالياً**: `mediaProviderService.ts` (فتحات صادقة لـ `image`, `audio`, `video`) + `voiceMediaService.ts` (`MediaRecorder` + `SpeechRecognition` عربي `ar-SA` مع فصل Final/Interim) + TTS محلي في المتصفح.
- **التصميم النهائي**:
  - توحيد كل توليد وسائط عبر **`MediaJob` غير متزامن** بحالات: `queued | running | completed | failed | cancelled` حتى لا يحجز توليد الوسائط البطيء مسار المحادثة النصية.
  - **ثلاث قنوات مستقلة ضمن بوابة واحدة**:
    - **الصور (`ImageProvider`)**: فتحات لنماذج محلية/مستضافة (مثل Stable Diffusion / FLUX HTTP endpoint) أو خارجية + معرض نتائج في قسم **الصور**.
    - **الفيديو (`VideoProvider`)**: فتحات مستقبلية + معاينة الملفات المحلية فقط حالياً.
    - **الصوت (`AudioProvider`)**: الإدخال الصوتي العربي الحالي (`ar-SA`) + TTS المتصفح + فتحة مستقبلية لخدمات تحويل صوت عالي الجودة أو Whisper عبر الخادم.
  - تسجيل كل مخرج وسائط تلقائياً في **المكتبة** مع (`prompt`, `providerId`, `modelId`, `mimeType`, `createdAt`, `projectId?`).

### النظام 7: الوكلاء وتنفيذ المهام متعددة الخطوات (`Agent Runtime`)

- **الموجود حالياً**: `ActionApprovalGate` بـ 4 مستويات خطورة (`safe`, `requires_approval`, `sensitive`, `prohibited`)، رموز موافقة لمرة واحدة، إعادة إصدار آمنة بعد التحديث، عزل `default` عن `developer`، سجل تدقيق ذري، وفصل أوامر الهاتف (`device_*`) كواجهات مستقبلية (`allowedOnWeb: false`).
- **التصميم النهائي (توسيع فوق `ActionApprovalGate` دون استبداله)**:
  - **توحيد جميع الأدوات داخل `ToolRegistry`** بحيث يعرّف كل عنصر:
    - `toolId`, `labelAr`, `descriptionAr`, `inputSchema`
    - `riskLevel`: `'safe' | 'requires_approval' | 'sensitive' | 'prohibited'`
    - `allowedModes`: `Array<'default' | 'developer'>`
    - `allowedPlatforms`: `Array<'web' | 'android-native'>`
    - `dryRunPreview`: معاينة نصية واضحة للنتيجة المتوقعة قبل التنفيذ.
  - **محرك التنفيذ المتسلسل (`StepExecutor`)**:
    - ينفّذ الخطوة `safe` تلقائياً فقط إن كانت `allowedOnWeb: true` (أو داخل منصة أصلية مصرحة).
    - يوقف الخطة عند أي خطوة `requires_approval` أو `sensitive` ويرسل `approval_request` للواجهة بانتظار ضغطة المستخدم ورمز هذه الخطوة فقط (لا رمز موحد لتجاوز الخطوات).
    - يمرّر مخرجات كل خطوة (`outputs`) للخطوة التالية بعد تنقيتها ووسمها كبيانات غير موثوقة عند احتوائها على نتائج ويب أو ملفات.
    - يدعم إلغاء الخطة أو رفض خطوة مع توثيق القرار في سجل التدقيق دون تسجيل الرمز الخام.
  - **الوكلاء المتخصصون** (تهيئة أدوات فوق نفس الـ Runtime دون بناء محركات مكررة):
    - *وكيل البحث*: `run_web_research` ← `summarize_checklist`.
    - *وكيل المشاريع*: `draft_continuity_proposal` ← (موافقة) `create_continuity_task`.
    - *وكيل الاستوديو*: `draft_content_outline` ← (موافقة) `create_studio_draft`.
    - *وكيل الهاتف (لاحقاً)*: يعمل حصراً عبر `AndroidNativeExecutor` (Kotlin) عند ربطه، مع إبقاء `allowedOnWeb: false`.

### النظام 8: `Creator Studio`

- **الموجود حالياً**: `creatorStudioService.ts` + `studioStorage.ts` + `/api/engine/studio/generate` (صيغ `article | post | script`، مراحل `idea | draft | review | approved`، و`autoPublishEnabled: false`).
- **التصميم النهائي**:
  - **ربط ثنائي الاتجاه**: يمكن إنشاء مسودة انطلاقاً من (محادثة، تقرير بحث، مرفق مكتبة، أو خطة وكيل) وربطها اختيارياً بـ `projectId` داخل `DROE Continuity`.
  - **مساحة إنتاج متعددة الوسائط**: ربط النص الأساسي بمراجع من **المكتبة** وبمهام وسائط (`MediaJob`) اختيارية (صور/صوت) ضمن نفس المشروع.
  - **تصدير آمن فقط**: `Markdown / TXT / HTML آمن / JSON` أو نسخ للحافظة. أي إجراء نشر خارجي مستقبلي يُصنّف إلزامياً كـ `sensitive` داخل `ActionApprovalGate`.

### النظام 9: التخصيص الشخصي وتجربة الهاتف والكمبيوتر

- **الهيكل الموحد للتنقل (القائمة الجانبية السباعية المطلوبة، بهوية DROE الأصلية ودعم RTL)**:
  1. **الصور**: معرض الصور المولّدة والمرفقة + حالة مزود الصور بصدق.
  2. **المكتبة**: نقطة موحدة للملفات المحلَّلة، المرفقات، مسودات `Creator Studio`، وتقارير البحث المحفوظة.
  3. **تخصيص**: اللغة (العربية/الإنجليزية)، المظهر، أسلوب الرد، سياسة التوجيه الافتراضية في `Gateway` (`local-first / free-first / quality-first / latency-first`)، وإدارة الذاكرة المعتمدة.
  4. **التحكم عن بُعد**: حالة ربط Android الأصلي بصدق (`غير مفعّل بعد على الويب`) + استعراض صلاحيات `device_*` المستقبلية والأفعال الممنوعة + وصول سريع إلى `Developer Control Center`.
  5. **استكشاف**: قوالب جاهزة للمهام (بحث موثق، تحليل مستند، خطة مشروع، مراجعة كود، مسودة محتوى) تعرض فقط القدرات المفعّلة فعلياً.
  6. **المثبت**: المحادثات المثبتة (`pinned?: boolean` كحقل اختياري متوافق للخلف داخل `Conversation`).
  7. **الدردشات**: المحادثات السابقة مرتبة زمنياً مع فصل واضح لمحادثات `developer`.
- **تجربة الأجهزة والاستجابة**:
  - **الهاتف**: قائمة جانبية منزلقة (`Drawer`) فوق مساحة المحادثة بانتقال سلس (`transform` + backdrop) دون كسر التخطيط، مع الحفاظ التام على الشريط العلوي (`⋯`, New Chat, `DROE`, `☰`) وشريط الكتابة السفلي (`Send ↑, Mic, Textarea, +`).
  - **الكمبيوتر**: قائمة جانبية قابلة للطي تحافظ على عرض مريح لمساحة القراءة.
  - **تدويل الواجهة (`i18n`)**: نقل النصوص تدريجياً من `src/constants/copy.ts` إلى قاموس `ar / en` موحد مع ضبط تلقائي لـ `dir` (`rtl` / `ltr`) لتمكين إضافة لغات أخرى مستقبلاً.

### النظام 10: الأمان والخصوصية والموافقات والتحكم بالبيانات

- **الضوابط الموجودة فعلياً (تُحفظ كما هي)**:
  - حظر حفظ مفاتيح API وكلمات المرور في الذاكرة طويلة المدى (`memoryService.ts`).
  - تحقق `magic bytes` وحظر الملفات التنفيذية في `fileAnalyzer.ts`.
  - حماية SSRF في مزودي `OpenWeightHttpProvider` والبحث والوسائط.
  - `RateLimiter` و`ConcurrentStreamTracker` وتقييد CORS و`X-Content-Type-Options: nosniff`.
  - `ActionApprovalGate` بـ 4 مستويات ورموز لمرة واحدة وعزل `default` عن `developer` وسجل تدقيق ذري.
- **الإضافات المعمارية للتوسع العالمي**:
  1. **المصادقة والملكية (`AuthBoundary`)**: تفعيل التحقق من هوية المستخدم قبل أي مزامنة سحابية أو تعدد مستخدمين، مع عزل صارم لكل `userId` في الخادم والتخزين.
  2. **سياسة الخصوصية ومصادر المعالجة (`DataControlPolicy`)**: تصنيف صريح لكل مزود (`local / self_hosted / external_api`)، وخيار «وضع الخصوصية الكاملة» الذي يمنع توجيه أي سياق أو ملف لمزود خارجي.
  3. **لوحة تحكم البيانات**: تصدير كامل (`JSON`)، استيراد متحقق منه، حذف انتقائي (محادثة/ذاكرة/مشروع/ملف)، ومسح شامل فوري.
  4. **عزل التنفيذ المستقبلي (Sandboxing)**: أي تنفيذ كود أو متصفح مؤتمت مستقبلاً يعمل في حاوية معزولة دون وصول إلى `process.env` أو ملفات المستخدم أو الشبكة الداخلية.
  5. **سجل تدقيق نظيف**: حظر تسجيل مفاتيح API أو رموز الموافقة الخام أو النصوص الحساسة في `devTelemetry` وسجلات التدقيق.

---

## 4. العلاقات بين الأنظمة ومنع التكرار والتعارض (Single Source of Truth)

| البيانات / المسؤولية | المالك الوحيد (SSOT) | من يقرأه | ممنوع عليه تعديله مباشرة |
|---|---|---|---|
| قرار اختيار المزود والنموذج | `DROE AI Gateway` (`ModelManager` + `Router`) | المحادثة، البحث، الاستوديو، الوكيل | مكونات الواجهة أو `PromptManager` |
| سياق المشروع والقرارات والمهام | `DROE Continuity` | `ContextEngine`، الوكيل، الاستوديو | النموذج اللغوي أو البحث (يمرّون عبر مقترح + موافقة) |
| التفضيلات والذكريات الدائمة | `MemoryService` | `ContextEngine`، صفحة التخصيص | النموذج أو الوكيل دون `PendingMemoryCandidate` + موافقة |
| استخراج النصوص وفهرسة الملفات | `fileAnalyzer` + `AssetStore` | المكتبة، `ContextEngine`، البرمجة، الاستوديو | استدعاءات تحليل مكررة داخل الواجهة |
| المراجع الخارجية الموثقة | `Research Engine` (`SearchProvider`) | المحادثة، وكيل البحث، الاستوديو، `Continuity` | اختلاق روابط أو استشهادات داخل الـ Prompt |
| توليد وإدارة الوسائط | `Media Hub` (`MediaJob`) | قسم الصور، المكتبة، الاستوديو، المحادثة | استدعاء مزودي وسائط مباشرة من الواجهة |
| الموافقات والأمان والتدقيق | `ActionApprovalGate` + `ToolRegistry` | الوكيل، التحكم عن بُعد، الاستوديو (للنشر مستقبلاً) | أي مسار API جديد أو وكيل فرعي |
| التخزين والمزامنة والنسخ الاحتياطي | `StoragePort` (`Local` الآن ← `Cloud` اختيارياً) | جميع أنظمة الواجهة | كتابة `localStorage` عشوائية خارج `src/storage/` |

**قواعد الحوكمة المعمارية:**
- **بوابة موافقات واحدة** (`ActionApprovalGate`) تحكم الويب والوكيل والاستوديو ولاحقاً Android الأصلي.
- **عقد `ContextPacket` واحد** يغذي جميع استدعاءات `DROE AI Gateway` لمنع تكرار تجميع السياق.
- **نطاق `mode` (`default` vs `developer`)** يُفرض في الخادم والواجهة معاً عبر جميع الأنظمة.

---

## 5. خريطة الواجهات البرمجية الموحدة (`APIs & Internal Ports`)

جميع المسارات الحالية تبقى **متوافقة للخلف (`Backwards-Compatible`)**، وتضاف المسارات الجديدة تدريجياً فقط عند تنفيذ كل مرحلة:

| النطاق | المسارات الحالية (تُحفظ) | التوسيع المعماري المقترح (إضافات متوافقة) |
|---|---|---|
| **Gateway & Models** | `GET /api/engine/health`<br>`GET /api/engine/models`<br>`POST /api/engine/chat/stream`<br>`POST /api/engine/chat/stop` | `POST /api/engine/gateway/route-preview`<br>`GET /api/engine/gateway/capabilities`<br>أحداث SSE إضافية في نفس البث: `route_meta`, `stage`, `citations`, `usage`, `approval_request` |
| **Research** | `POST /api/engine/search` | `POST /api/engine/research/run`<br>`GET /api/engine/research/providers` |
| **Files & Library** | `POST /api/engine/files/extract` | `GET /api/engine/assets`<br>`POST /api/engine/assets/index`<br>`DELETE /api/engine/assets/:id` |
| **Media Hub** | `GET /api/engine/media/status`<br>`POST /api/engine/media/generate` | `GET /api/engine/media/jobs/:id`<br>`POST /api/engine/media/jobs/:id/cancel` |
| **Agent & Approvals** | `GET /api/engine/agent/policy`<br>`POST /api/engine/agent/plan`<br>`POST /api/engine/agent/execute`<br>`POST /api/engine/agent/step/execute`<br>`POST /api/engine/agent/step/reject`<br>`POST /api/engine/agent/step/reissue`<br>`POST /api/engine/agent/plan/cancel`<br>`GET /api/engine/agent/plans`<br>`GET /api/engine/agent/logs` | `GET /api/engine/agent/tools` (مولَّد من `ToolRegistry`)<br>حقل `dryRunPreview` في بيانات الخطوة قبل الموافقة |
| **Studio** | `POST /api/engine/studio/generate` | مدخلات ربط اختيارية: `researchId`, `assetIds`, `mediaJobIds` (مع بقاء `autoPublishEnabled: false`) |
| **Sync & Remote** | `GET /api/engine/sync/status` | `GET /api/engine/remote/status` (يعرض بصراحة عدم ربط منفذ Android بعد) |
| **Developer Control** | `/api/dev/*` | تقارير توجيه `Gateway` ومعدلات النجاح/الزمن لكل مزود دون كشف أي أسرار أو محتوى رسائل |

### عقود TypeScript الأساسية المستهدفة (Ports)

```ts
// ملاحظة: نماذج عقود معمارية توضيحية — لم تُنشأ في الكود بعد.
export type TaskIntent =
  | 'chat' | 'reasoning' | 'coding' | 'research' | 'multimodal' | 'studio' | 'agent';

export type PrivacyTier = 'local' | 'self_hosted' | 'external_api';
export type CostTier = 'free' | 'low' | 'medium' | 'high';
export type LatencyTier = 'fast' | 'balanced' | 'deep';
export type RoutingPreference = 'local-first' | 'free-first' | 'quality-first' | 'latency-first';

export interface ModelSpec {
  id: string;
  providerId: string;
  capabilities: string[];
  contextWindow: number;
  costTier: CostTier;
  latencyTier: LatencyTier;
  privacyTier: PrivacyTier;
  healthStatus: 'healthy' | 'degraded' | 'cooldown' | 'unconfigured';
}

export interface ContextPacket {
  userId: string;
  mode: 'default' | 'developer';
  conversationId: string;
  projectId?: string;
  taskIntent: TaskIntent;
  systemPrompt: string;
  projectSummary?: string;
  memories: Array<{ id: string; category: string; content: string }>;
  fileChunks: Array<{ assetId: string; filename: string; text: string }>;
  webCitations: Array<{ title: string; url: string; snippet: string; date?: string }>;
  sessionDigest?: string;
  tokenBudget: number;
}
```

---

## 6. التوسع العالمي وإضافة مزود/نموذج دون إعادة بناء DROE

1. **إضافة مزود OpenAI-compatible (Ollama / vLLM / Groq / OpenRouter / DeepSeek / Together)**: يتم عبر متغيرات البيئة فقط (`DROE_OPEN_WEIGHT_ENDPOINT`, `DROE_OPEN_WEIGHT_MODEL`, `DROE_OPEN_WEIGHT_MODELS`, `DROE_OPEN_WEIGHT_API_KEY`) دون تعديل سطر واحد من الكود.
2. **إضافة مزود ذي بروتوكول خاص (مثل Anthropic أو محرك مستقبلي)**: إضافة ملف Adapter واحد فقط داخل `engine/providers/` يطبّق `ModelProvider` وتسجيله في `ProviderRegistry` مع بطاقة `ModelSpec`.
3. **الملفات التي لا تتغير إطلاقاً عند تبديل أو إضافة مزود**:
   - جميع مكونات الواجهة (`src/components/*`).
   - `AIEnginePort` و`HttpEngineAdapter`.
   - `ContextEngine` و`DROE Continuity` و`MemoryService`.
   - `ActionApprovalGate` و`ToolRegistry`.
   - `Creator Studio` ونظام النسخ الاحتياطي (`backupService.ts`).
4. **الجاهزية العالمية**:
   - توطين تدريجي (`i18n`): العربية والإنجليزية أولاً ثم أي لغة عبر ملفات ترجمة دون تعديل منطق المكونات.
   - توجيه واعٍ بالخصوصية والإقليم (`privacyTier` / `region`).
   - نقل التخزين مستقبلاً عبر `StoragePort` من `localStorage` إلى قاعدة بيانات سحابية (PostgreSQL أو Firestore) عند تفعيل الحسابات متعددة الأجهزة.

---

## 7. التبعيات والمخاطر والتكلفة المتوقعة

### التبعيات الحرجة (Critical Path)
- **القائمة الجانبية السباعية والمثبت** تعتمد على إضافة `pinned?: boolean` الاختياري في `Conversation` وتحديث `chatStorage.ts`.
- **التوجيه الذكي (`DROE AI Gateway v1`)** يعتمد على توسيع `ModelCapability` وإضافة `ModelSpec` في `engine/types.ts`.
- **المكتبة الموحدة وتحليل الملفات الكبيرة** تعتمدان على `AssetStorePort` و`ChunkIndexer` فوق `fileAnalyzer.ts`.
- **البحث العميق** يعتمد على `Research Engine` + `ContextBudgeter` لمنع تضخم السياق.
- **الوكيل المتسلسل والتحكم عن بُعد** يعتمدان على `ToolRegistry` الموحّد فوق `ActionApprovalGate`.
- **المزامنة السحابية وتعدد المستخدمين** يعتمدان على تفعيل `AuthBoundary` وقرص دائم أو قاعدة بيانات حقيقية (لا يكفي التخزين المحلي أو حاوية بدون قرص دائم).

### سجل المخاطر وآليات التخفيف

| الخطر | مستوى الأثر | آلية التخفيف المعمارية |
|---|---|---|
| تضخم زمن الاستجابة وتعقيد السياق | مرتفع | `TaskClassifier` حتمي (`<1ms`) + `ContextBudgeter` + تحميل كسول للأدوات (`Lazy Loading`). |
| الاعتماد الخفي على Gemini | مرتفع | حظر استيراد `@google/genai` خارج `GeminiApiProvider.ts` + اختبارات دورية بـ `OpenWeightHttpProvider`. |
| فقدان البيانات عند إعادة إنشاء الحاوية | مرتفع | دعم `DROE_DATA_DIR` موثّق + تصدير/استيراد JSON كامل + قاعدة بيانات دائمة عند الانتقال للإنتاج متعدد المستخدمين. |
| حقن التعليمات عبر الملفات أو الويب (Prompt Injection) | مرتفع | وسم جميع المرفقات ونتائج البحث كـ `untrusted data` + منع تنفيذ أي إجراء مؤثر خارج `ActionApprovalGate`. |
| وعود ميزات غير مهيأة (صور/فيديو/هاتف) | متوسط | عرض الحالة الصريحة (`غير مضبوط` / `يتطلب Android الأصلي`) دون توليد وهمي أو محاكاة خادعة. |
| كسر تجربة الهاتف أو اتجاه RTL | متوسط | `Drawer` متجاوب للهاتف ولوحة قابلة للطي للكمبيوتر مع إبقاء شريط الإدخال الحالي والشريط العلوي ثابتين. |
| تعارض خطط وسجلات الوضعين `default` و`developer` | مرتفع | فرض مفتاح النطاق `(userId, mode, conversationId)` في الخادم قبل القراءة أو التنفيذ أو إعادة الإصدار. |

### ملف التكلفة المتوقعة (انطلاقة مجانية بدون شرط خدمات مدفوعة)

| المرحلة | التكلفة الأساسية | المكونات المستخدمة |
|---|---|---|
| **المسار التأسيسي (المراحل 0–4 على الويب)** | **$0 (مجاني كأساس)** | تخزين محلي، بحث عام بدون مفاتيح (`DuckDuckGo/Wikipedia/HN/SO/GitHub` أو `SearXNG`)، تحليل ملفات محلي (`PDF/DOCX/XLSX`)، ومزود مؤقت أو نماذج Open-Weight مجانية/محلية (`Ollama`). |
| **المسار المتوسط (مزامنة وبحث كثيف)** | منخفضة واختيارية | قرص دائم/قاعدة بيانات، استضافة خفيفة لـ `SearXNG`، أو حصص API مرنة حسب الاستخدام. |
| **المسار المتقدم (وسائط عالية + نموذج DROE الخاص)** | حسب حجم الـ GPU والاستخدام | استئجار GPU أو مزودي صور/فيديو خارجيين، مع بقاء هذا المسار **اختيارياً بالكامل** ولا يوقف تشغيل بقية المنصة. |

---

## 8. ترتيب التنفيذ حسب الأولوية التقنية والاعتماديات

| الترتيب | المرحلة | النطاق العملي | لماذا بهذا الترتيب؟ | الاعتماد على خدمات مدفوعة |
|---|---|---|---|---|
| **1** | **المرحلة 0 — القائمة الجانبية والتخصيص الأساسي** | إضافة `pinned?: boolean` المتوافق للخلف، وبناء القائمة الجانبية السباعية (`الصور، المكتبة، تخصيص، التحكم عن بُعد، استكشاف، المثبت، الدردشات`) وربطها صادقاً بالمكونات الحالية دون تعديل منطقة الكتابة أو الميكروفون أو المرفقات. | أقل مخاطرة وأعلى أثر تنظيمي مباشر، ويهيئ واجهة عرض كل الأنظمة التالية. | **لا ($0)** |
| **2** | **المرحلة 1 — نواة `DROE AI Gateway v1`** | توسيع `ModelCapability`، بناء `ProviderRegistry` + `TaskClassifier` حتمي + `CapabilityRouter` + `Fallback / CircuitBreaker` + أحداث `route_meta` و`stage` مع إبقاء `Gemini` مؤقتاً وقابلاً للاستبدال. | تفك ارتباط المشروع بمزود واحد قبل بناء أي قدرات جديدة تعتمد على النماذج. | **لا** |
| **3** | **المرحلة 2 — `Context Engine` والمكتبة وتحليل الملفات** | بناء `ContextBudgeter` و`SessionDigest` و`ChunkIndexer` و`AssetStorePort`، وربطها بقسم **المكتبة** مع تحسين البحث المحلي العربي/الإنجليزي للذاكرة والمشاريع. | يمنع بطء وتضخم السياق قبل دمج البحث العميق والوكلاء المتسلسلين. | **لا** |
| **4** | **المرحلة 3 — ترقية `Research Engine`** | إضافة `Safe Page Reader` وترتيب المقتطفات وإلزام الاستشهاد المرجعي (`citations`) عبر بث `Gateway`. | يبني طبقة بحث موثق متاحة لكل من المحادثة والاستوديو ووكيل البحث. | **لا** |
| **5** | **المرحلة 4 — `ToolRegistry` والوكيل المتسلسل ومراجعة الكود** | توحيد الأدوات فوق `ActionApprovalGate` لتنفيذ سلاسل خطوات ويب آمنة بموافقة مستقلة لكل خطوة، وإضافة عرض `Diff` للقراءة والمراجعة في `developer`. | يحقق قدرات الوكلاء متعدد الخطوات والبرمجة الآمنة دون اختراق الصلاحيات. | **لا** |
| **6** | **المرحلة 5 — `Media Jobs` وربط `Creator Studio`** | تحويل توليد الوسائط لمهام غير متزامنة وربط قسم **الصور** و**المكتبة** و`Creator Studio` في مسار إنتاج واحد دون نشر تلقائي. | يفصل المهام الثقيلة عن مسار البث النصي ويكمل منظومة المحتوى. | **اختياري عند ربط مزود وسائط** |
| **7** | **المرحلة 6 — الهاتف الأصلي والاستقلالية الكاملة** | تطوير `AndroidNativeExecutor` (Kotlin) لربط `device_*` عبر نفس `ActionApprovalGate`، تفعيل `AuthBoundary` للمزامنة السحابية عند الحاجة، ثم تشغيل وضبط نموذج DROE الخاص عبر `DroeCustomModelProvider`. | مرحلة توسع طويلة المدى تُبنى بعد استقرار النواة والعقود والأمان. | **اختياري حسب البنية المستهدفة** |

---

## 9. معايير النجاح والتحقق لكل مرحلة

قبل اعتماد أي مرحلة مستقبلية، يجب التحقق من:
1. نجاح `lint` (`tsc --noEmit && tsc --noEmit -p tsconfig.engine.json`) والبناء (`npm run build`).
2. اجتياز كامل اختبارات المشروع (`npm test`) دون كسر أي ميزة سابقة.
3. عدم وجود استيراد لـ `@google/genai` خارج `engine/providers/GeminiApiProvider.ts`.
4. استمرار عمل النسخ الاحتياطي والاستعادة (`schemaVersion: 1` متوافق للخلف).
5. استمرار عزل `default` عن `developer` وسلامة بوابة `ActionApprovalGate` والأمر الصريح بأن `device_*` ممنوعة على الويب قبل ربط Android الأصلي.
6. عدم عرض أي حالة وهمية لمزود غير مضبوط أو قدرة لم تُربط فعلياً.

---

> **الخطوة التالية:** بانتظار موافقتك للبدء بتنفيذ **المرحلة 0** (القائمة الجانبية السباعية + تثبيت المحادثات) أو **المرحلة 1** (`DROE AI Gateway v1`) وفق الترتيب الذي تختاره.
