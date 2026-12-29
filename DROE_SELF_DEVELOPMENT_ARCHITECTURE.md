# DROE — الوثيقة المعمارية الكاملة لميزة «تطوير ذاتي» (Self-Development Architecture Blueprint)

> **حالة الوثيقة:** مرجع معماري وتخطيطي مستقل (لم يتم تعديل أي كود أو إعدادات أو خادم أو تنفيذ Deploy / Push / Sync).  
> **النطاق:** إضافة مساحة **«تطوير ذاتي» (Self-Development)** مستقلة داخل **DROE** بواجهة محادثة ذكاء اصطناعي تتيح للمطور قيادة بناء وتخصيص وتقييم وترقية نماذج ذكاء اصطناعي خاصة بـ DROE باللغة الطبيعية.  
> **تاريخ الإصدار:** 2026-12-27  
> **المبدأ المعماري الحاكم:** **Hexagonal Architecture (Ports & Adapters)** مع فصل صارم بين **طبقة التحكم والتنسيق (Control Plane)** داخل DROE و**طبقة التنفيذ والتدريب (GPU Worker Plane)** خارج خادم الويب، دون قفل المنصة على Gemini أو أي مزود واحد.

---

## فهرس المحتويات

1. [الخلاصة التنفيذية والأهداف](#1-الخلاصة-التنفيذية-والأهداف)
2. [القدرات الثماني المستهدفة والقيود المعمارية](#2-القدرات-الثماني-المستهدفة-والقيود-المعمارية)
3. [جرد الواقع الحالي ومواصفات بيئة التشغيل المقاسة](#3-جرد-الواقع-الحالي-ومواصفات-بيئة-التشغيل-المقاسة)
4. [المعمارية العامة ومخططات التدفق](#4-المعمارية-العامة-ومخططات-التدفق)
5. [كيفية دمج الميزة في معمارية DROE الحالية](#5-كيفية-دمج-الميزة-في-معمارية-droe-الحالية)
6. [الملفات الحالية المتأثرة مستقبلاً والوحدات الجديدة المطلوبة](#6-الملفات-الحالية-المتأثرة-مستقبلاً-والوحدات-الجديدة-المطلوبة)
7. [العقود البرمجية المقترحة (Ports & Data Contracts)](#7-العقود-البرمجية-المقترحة-ports--data-contracts)
8. [تصميم واجهة المحادثة التنفيذية وبوابة الموافقات الأمنية](#8-تصميم-واجهة-المحادثة-التنفيذية-وبوابة-الموافقات-الأمنية)
9. [معمارية عامل التدريب الخارجي (GPU Worker) وعقد الاتصال](#9-معمارية-عامل-التدريب-الخارجي-gpu-worker-وعقد-الاتصال)
10. [تصميم واجهة برمجة التطبيقات (`/api/self-dev`) والبث الحي (SSE)](#10-تصميم-واجهة-برمجة-التطبيقات-apiself-dev-والبث-الحي-sse)
11. [الخدمات والأدوات الخارجية المطلوبة (المسار المجاني أولاً ثم التوسّع)](#11-الخدمات-والأدوات-الخارجية-المطلوبة-المسار-المجاني-أولاً-ثم-التوسّع)
12. [مسار البناء التدريجي: من نموذج صغير إلى نماذج متعددة الوسائط](#12-مسار-البناء-التدريجي-من-نموذج-صغير-إلى-نماذج-متعددة-الوسائط)
13. [العقبات الحقيقية والتكاليف ومتطلبات العتاد والذاكرة](#13-العقبات-الحقيقية-والتكاليف-ومُتطلبات-العتاد-والذاكرة)
14. [الأمن وسلسلة توريد النماذج وحوكمة الموافقات](#14-الأمن-وسلسلة-توريد-النماذج-وحوكمة-الموافقات)
15. [خطة التنفيذ الآمنة والمُمرحّلة مع استراتيجية التراجع](#15-خطة-التنفيذ-الآمنة-والمُمرحّلة-مع-استراتيجية-التراجع)
16. [مقارنة الوضع الحالي: الموجود / غير الموجود / المطلوب بناؤه](#16-مقارنة-الوضع-الحالي-الموجود--غير-الموجود--المطلوب-بناؤه)

---

## 1. الخلاصة التنفيذية والأهداف

تهدف ميزة **«تطوير ذاتي» (Self-Development)** إلى تحويل DROE من منصة *تستهلك* نماذج الذكاء الاصطناعي فقط إلى منصة تمتلك **غرفة عمليات محادثة ذكية معزولة** يستطيع عبرها المطور إعطاء أوامر باللغة الطبيعية لـ:

- اختيار النماذج مفتوحة الأوزان المناسبة لكل مهمة (نص / صور / صوت / فيديو).
- تجهيز وتنظيف وتوثيق مجموعات البيانات (خصوصاً العربية).
- تخطيط وتنفيذ دورات تدريب وتخصيص (`LoRA` / `QLoRA` / Fine-Tuning) على موارد GPU المتاحة فعلياً.
- متابعة سجلات التدريب الحية ومقاييس الأداء ونقاط الاستئناف (Checkpoints).
- تقييم ومقارنة الإصدارات قبل اعتماد أي نموذج داخل `DroeCustomModelProvider`.
- حفظ الأوزان والإصدارات وسلسلة النَسَب (Lineage) مع إمكانية استكمال التطوير أو التراجع الفوري (Rollback) في أي وقت.

**الحقيقة الهندسية الحاكمة:**  
لا تحتوي بيئة تشغيل خادم DROE الحالية على GPU أو `docker` أو `pip3`، وتستضيف Render خطة مجانية (`plan: free`) بنظام ملفات مؤقت. لذلك فإن المعمارية الصحيحة هي:

1. **Control Plane داخل DROE (Node.js / TypeScript + React):** محادثة ذكية، تخطيط مهام مُهيكل، إدارة بيانات وMetadata، بوابة موافقات أمنية (`ActionApprovalGate`)، سجل إصدارات الأوزان، وتقييم مقارن.
2. **GPU Worker Plane خارج خادم الويب (Python / PyTorch / FastAPI):** عامل تدريب معزول يعمل على GPU خارجية مجانية (Kaggle / Colab) في البداية ثم قابلة للترقية لخدمات GPU سحابية عند الطلب أو جهاز محلي للمطور.
3. **Persistent Artifact Storage خارج الحاوية (Hugging Face Hub خاص / Cloudflare R2 / S3):** لحفظ الأوزان وCheckpoints ومجموعات البيانات بشكل دائم خارج القرص المؤقت.

---

## 2. القدرات الثماني المستهدفة والقيود المعمارية

### أ. القدرات الثماني المستهدفة مستقبلاً

| # | القدرة | النمط الفني الأساسي |
|---|---|---|
| 1 | إنشاء وتخصيص نماذج توليد الصور | `LoRA` / DreamBooth عبر `diffusers` على نماذج مفتوحة مثل `SDXL` أو فئة `FLUX-schnell` |
| 2 | إنشاء وتخصيص نماذج توليد الفيديو | `LoRA` على نماذج فيديو مفتوحة مثل `LTX-Video` / `CogVideoX` / `Wan` (يتطلب VRAM مرتفعة) |
| 3 | إنشاء وتخصيص نماذج توليد/تحليل الصوت | `LoRA` على `Whisper` (تفريغ عربي) أو تخصيص نماذج TTS مفتوحة الأوزان (مثل فئة `XTTS` / `Kokoro` / `Fish`) |
| 4 | اختيار النماذج مفتوحة الأوزان المناسبة | كتالوج منسق (`modelCatalog.ts`) يرشح النموذج حسب المهمة، دعم العربية، الترخيص، وVRAM المتاحة |
| 5 | تجهيز بيانات التدريب وبيئة التنفيذ | فحص أمني، تنظيف، إزالة تكرار، تقسيم Train/Val/Test، حساب `SHA-256`، وتوليد حزمة بيئة تشغيل قابلة لإعادة الإنتاج |
| 6 | تشغيل التدريب والتخصيص على GPU المتاحة | محوّلات `TrainingWorkerPort` (تصدير Kaggle/Colab مجاني ← عامل HTTP/FastAPI ← HF Jobs / RunPod / Modal) |
| 7 | اختبار النماذج وتقييم النتائج | `evalRunner.ts` بمجموعات اختبار قياسية ثابتة ومقارنة الإصدار الجديد مع الأساسي وتقارير جودة قبل الاعتماد |
| 8 | حفظ الأوزان والإصدارات واستكمال التطوير | `modelRegistry.ts` مع ربط Checkpoints بمخزن دائم، lineage كامل، وحالات دورة حياة صارمة مع Rollback |

### ب. القيود المعمارية الإلزامية

- **عزل كامل** عن محرك المحادثة العادية للمستخدمين (`default` ≠ `developer` ≠ `self-dev`).
- **لا اعتماد دائم على Gemini** كمحرك وحيد؛ يجب أن تعمل طبقة المحادثة عبر `EngineManager` وموجّه القدرات (`CapabilityRouter`) مع أي مزود `Open-Weight` أو محلي.
- **قابلية تعدد المزودين وأدوات التدريب** عبر عقود Ports & Adapters لا تعرف الواجهة تفاصيلها.
- **الموارد المجانية أولاً** مع قابلية الترقية السلسة لـ GPU مدفوعة أو خارجية دون إعادة كتابة التطبيق.
- **حفظ دائم** للمشاريع، بيانات وصف الأوزان، سجلات التدريب، وحالة الاستئناف خارج النظام المؤقت.
- **منع وضع مفاتيح API أو أسرار** في الواجهة أو ملفات Git أو السجلات.
- **منع تعديل الكود الأساسي أو دمج التغييرات أو ترقية نموذج** دون موافقة صريحة ومُوثقة من المطور.
- **بلا حصص أو قيود تجارية مصطنعة**؛ الحدود الوحيدة هي حدود العتاد والذاكرة والمزودين الفعليين.

---

## 3. جرد الواقع الحالي ومواصفات بيئة التشغيل المقاسة

### أ. مواصفات بيئة التشغيل الفعلية (تم قياسها عملياً)

| العنصر | القياس الفعلي | الأثر المعماري |
|---|---|---|
| المعالج (CPU) | `4 vCPUs` (`x64 Linux`) | كافٍ لتنسيق المهام، تجهيز النصوص الصغيرة، وفحص البيانات — غير كافٍ للتدريب |
| الذاكرة (RAM) | `4.00 GB` (`3.38 GB` متاحة) | لا تتسع لتحميل نماذج 3B+ أو عمليات تدريب Diffusion/Video |
| البطاقة الرسومية (GPU) | **غير موجودة** (`nvidia-smi` غير متوفر) | يستحيل تنفيذ تدريب ML فعلي داخل الحاوية |
| بيئات التشغيل | `Node v22.24.0`، `Python 3.11.2`، `git` | جاهزة لطبقة التحكم والمنطق فقط |
| الحاويات وحزم بايثون | **`docker` غير متوفر، `pip3` غير متوفر** | لا يمكن تشغيل عزل حاويات ML أو تثبيت PyTorch محلياً |
| الاستضافة الحالية (`render.yaml`) | `runtime: node`، **`plan: free`**، `startCommand: node server.ts` | نظام الملفات **مؤقت (Ephemeral)**؛ `.droe-data/` لا يضمن البقاء عبر إعادة النشر/التشغيل |
| ديمومة التخزين (`devControlRouter.ts`) | `durabilityVerified: false` | يجب ربط تخزين خارجي دائم للأوزان وmanifests قبل أي تدريب حقيقي |

> **ملاحظة سياقية مهمة من الاختبار العملي السابق لـ DROE Media Engine:**  
> عند اختبار مزودات الوسائط الحقيقية، عمل `gemini-3.8-flash-lite-tts` بنجاح وأنتج ملفات WAV عربية، بينما وصلت `gemini-omni-1.2-flash` و`gemini-3.1-flash-lite-image` و`lyria-4` إلى `429 limit: 0` على الطبقة المجانية. يؤكد هذا الدليل العملي صحة قرار المعمارية بعدم الارتهان لـ Gemini وتبني مسار الأوزان المفتوحة والموارد المستقلة.

### ب. الأصول الهندسية الموجودة فعلياً في DROE التي سنعيد استخدامها

| المكون / المسار | الدور الحالي الذي سيُعاد استخدامه |
|---|---|
| `server.ts` | نمط تركيب Routers معزولة (`/api/engine`, `/api/dev`, `/api/media-studio`, `/api/instagram`) على المنفذ `3000` |
| `engine/providers/DroeCustomModelProvider.ts` | خانة جاهزة مسبقاً (`droe-custom` / `droe-core-custom-v1`) تقرأ `DROE_CUSTOM_MODEL_ENDPOINT` و`DROE_CUSTOM_MODEL_ID` و`DROE_CUSTOM_MODEL_API_KEY` |
| `engine/providers/OpenWeightHttpProvider.ts` | محوّل SSE متوافق مع OpenAI API (Ollama / llama.cpp / OpenRouter / Groq / HF) مع حماية SSRF |
| `engine/gateway/TaskClassifier.ts` & `CapabilityRouter.ts` | تصنيف المهام وتوجيهها بين المزودين دون ربط الواجهة بمزود بعينه |
| `engine/agent/actionApprovalGate.ts` | 4 مستويات خطورة (`safe`, `requires_approval`, `sensitive`, `prohibited`)، رموز موافقة SHA-256 أحادية الاستخدام، عزل `default`/`developer`، وحظر `system_shell_exec` و`destructive_file_delete` و`credential_access` |
| `engine/dev/devControlRouter.ts` | لوحة فحص ومراقبة البيئة (`ENV_SPEC_LIST` بدون تسريب أسرار)، اختبارات Allowlisted، وضع صيانة للقراءة فقط |
| `engine/server/dataDir.ts` | `writeFileAtomic` وفحص صحة مجلد البيانات |
| `src/components/pages/InstagramContentPage.tsx` | نموذج تجربة مستخدم مجرّب لمساعد محادثة متخصص (تاريخ محادثات + مسودات/مشاريع + نطاق معزول) |
| `src/components/ConversationsDrawer.tsx` | شبكة العمودين الحالية (7 أقسام من `PRIMARY_SECTIONS` + مربع ثامن لإنستغرام عبر `onOpenInstagram`) |
| `src/App.tsx` | نمط التحميل الكسول `lazy()` وربط مسار مستقل مثل `/instagram` عبر state و`popstate` |
| `src/components/pages/CommandControlPage.tsx` | غلاف مركز تحكم المطور (`engines`, `resources`, `memory`, `storage`, `security`, `lab`, `changelog`) |
| `engine/media/ffmpegAssembler.ts` | نمط بوابة التحقق الصارمة (`ffprobe`) المُلهم لبوابة تقييم النماذج (`evalRunner`) |
| `.restore-points/` | نقاط استعادة محلية يجب إبقاؤها سليمة (بما فيها `pre-nav-redesign-20261224.tar.gz`) |

> **ملاحظة أمنية دقيقة من الكود الحالي:**  
> `engine/dev/devControlRouter.ts` يعمل حالياً في *«وضع المالك الفردي المباشر» (Personal single-owner mode)* بدون بوابة هوية/دور مستخدم منفصلة (مع إبقاء rate limiting وتأكيد `confirmed === true` وتجريد الأسرار). قبل ربط `/api/self-dev` بعامل GPU خارجي أو مدفوع، **يجب** إضافة طبقة مصادقة قوية للمسار ومصادقة متبادلة مع العامل الخارجي.

---

## 4. المعمارية العامة ومخططات التدفق

### أ. مخطط الطبقات (Component Architecture)

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                     1. طبقة الواجهة (Self-Dev UI — Isolated)                 │
│  SelfDevelopmentPage.tsx  (محادثة طبيعية متخصصة + لوحة جانبية خفيفة)         │
│  • سجل المحادثات والمشاريع    • بطاقات التجارب والأوزان    • بوابة الموافقات  │
│  • عارض السجلات الحي (SSE)   • مقارنة التقييم قبل الترقية                    │
└────────────────────────────────────┬─────────────────────────────────────────┘
                                     │ HTTPS + Auth + REST / SSE
┌────────────────────────────────────▼─────────────────────────────────────────┐
│                2. طبقة التحكم والأمان (DROE Server: /api/self-dev)            │
│  Auth Guard · Rate Limiter · Input Validator · Secret Redaction              │
│  ActionApprovalGate (4 tiers + SHA-256 single-use tokens + rollback guard)   │
└──────────────┬───────────────────────────────────────┬───────────────────────┘
               │                                       │
┌──────────────▼──────────────────┐     ┌──────────────▼───────────────────────┐
│   3. SelfDev Domain Layer       │     │     4. Existing DROE AI Plane        │
│   (`engine/selfdev/*`)          │     │   EngineManager · CapabilityRouter   │
│  • SelfDevOrchestrator          │◄───►│   OpenWeightHttpProvider             │
│  • ModelCatalog (Open-Weight)   │     │   DroeCustomModelProvider (Target)   │
│  • DatasetManager               │     │   GeminiApiProvider (Optional/Temp)  │
│  • ModelRegistry (Versions)     │     └──────────────────────────────────────┘
│  • EvalRunner (Benchmarks)      │
│  • TrainingWorkerPort (Hex Port)│
└──────────────┬──────────────────┘
               │ JSON Job Spec (Allowlisted) — HTTPS + HMAC/Bearer (NO Raw Shell)
               ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│            5. طبقة التنفيذ الخارجي (Training Worker Plane — Adapters)        │
│  [Free Stage]  Notebook/Bundle Exporter (Kaggle T4 / Colab T4)               │
│  [Remote]      droe-training-worker (Python/FastAPI + PyTorch/PEFT/Diffusers)│
│  [Scale]       Hugging Face Jobs / Modal / RunPod / Lambda / Local GPU Rig   │
└──────────────────────────────┬───────────────────────────────────────────────┘
                               │ safetensors + Checksums + Metrics
                               ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│             6. طبقة التخزين الدائم للأوزان والبيانات (External Storage)       │
│  Hugging Face Hub (Private Repos)  ·  Cloudflare R2 / S3  ·  Registry DB/JSON│
└──────────────────────────────────────────────────────────────────────────────┘
```

### ب. مخطط Mermaid للتدفق المعماري

```mermaid
flowchart TB
    Dev([المطور]) -->|أمر باللغة الطبيعية| UI[SelfDevelopmentPage.tsx]
    UI -->|REST / SSE| API[/api/self-dev/]
    API --> Guard[Auth + RateLimit + SecretGuard]
    Guard --> Orch[SelfDevOrchestrator]
    Orch <-->|تخطيط واختيار نموذج| LLM[EngineManager / CapabilityRouter]
    Orch --> Gate[ActionApprovalGate<br/>4 Tiers + SHA-256 Token]
    Gate -->|safe| Cat[ModelCatalog & DatasetManager]
    Gate -->|requires_approval| WorkerPort[TrainingWorkerPort]
    Gate -->|sensitive + Eval Pass| Reg[ModelRegistry]
    Gate -.->|prohibited| Deny[رفض تام: Shell / Delete / Secrets / Core Patch]

    WorkerPort --> A1[NotebookExportAdapter<br/>Kaggle / Colab Free]
    WorkerPort --> A2[RemoteHttpWorkerAdapter<br/>Python FastAPI GPU]
    WorkerPort --> A3[CloudGpuJobsAdapter<br/>HF Jobs / Modal / RunPod]

    A1 & A2 & A3 -->|safetensors + SHA-256| Store[(HF Hub Private / R2 / S3)]
    A2 & A3 -->|SSE Logs & Metrics| API
    Store --> Eval[EvalRunner]
    Eval --> Reg
    Reg -->|موافقة صريحة للترقية| Custom[DroeCustomModelProvider<br/>droe-custom]
```

### ج. تسلسل تنفيذ أمر تدريبي كامل (Sequence Diagram)

```mermaid
sequenceDiagram
    actor M as المطور
    participant UI as واجهة تطوير ذاتي
    participant O as SelfDevOrchestrator
    participant G as ActionApprovalGate
    participant W as GPU Worker (خارجي)
    participant S as HF Hub / R2 Storage
    participant E as EvalRunner
    participant R as DroeCustomModelProvider

    M->>UI: "درّب LoRA صغير لتحسين أسلوب DROE العربي"
    UI->>O: POST /api/self-dev/chat
    O->>O: ترشيح نموذج مفتوح + تقدير VRAM + بناء خطة مُهيكلة
    O->>G: تسجيل خطوات الخطة (مستويات الخطورة)
    O-->>UI: عرض الخطة + البيانات + التكلفة/الموارد المقدرة
    M->>UI: موافقة صريحة على بدء التدريب
    UI->>G: إرسال رمز الموافقة أحادي الاستخدام (SHA-256)
    G-->>O: تصريح تنفيذ start_training_job
    O->>W: POST /jobs (مواصفة JSON مُدققة + توقيع HMAC)
    loop بث حي
        W-->>O: تقدم / Loss / VRAM / Checkpoint URI
        O-->>UI: SSE event: job_progress
    end
    W->>S: رفع أوزان safetensors + checksum
    W-->>O: job_completed + artifact metadata
    O->>E: تشغيل مجموعة التقييم المقارن (الأساسي مقابل الجديد)
    E-->>UI: تقرير مقارنة النتائج (Regression Check)
    M->>UI: موافقة صريحة ثانية (Sensitive) على الترقية
    UI->>G: تأكيد ترقية الإصدار
    G-->>O: تصريح promote_model
    O->>R: تحديث مؤشر الإصدار النشط (مع الاحتفاظ بنقطة Rollback)
```

### د. آلة حالات دورة حياة النموذج والإصدار (Model Version State Machine)

```mermaid
stateDiagram-v2
    [*] --> draft: إنشاء مشروع / اختيار نموذج أساسي
    draft --> dataset_ready: تنظيف وتوثيق البيانات (checksum)
    dataset_ready --> training: موافقة المطور + بدء Worker
    training --> paused_checkpoint: انقطاع أو إيقاف مؤقت
    paused_checkpoint --> training: استكمال من آخر Checkpoint
    training --> failed: خطأ مزود/OOM/فحص
    failed --> draft: تعديل المعلمات
    training --> artifact_saved: رفع safetensors + تحقق SHA-256
    artifact_saved --> evaluating: تشغيل EvalRunner
    evaluating --> rejected: تراجع في الجودة أو فشل الأمان
    evaluating --> evaluated_pass: اجتياز عتبات الجودة
    evaluated_pass --> approved: موافقة المطور الصريحة
    approved --> promoted: تفعيل في droe-custom
    promoted --> rolled_back: تراجع فوري لإصدار سابق
    rolled_back --> approved
```

---

## 5. كيفية دمج الميزة في معمارية DROE الحالية

### خيارا الدمج في واجهة التنقل

| الخيار | الوصف | الأثر على التصميم الحالي | التوصية |
|---|---|---|---|
| **الخيار أ (مسار مستقل — على نمط إنستغرام)** | إضافة مسار `/self-dev` وحالة عرض مستقلة في `src/App.tsx` مع مدخل تاسع في `ConversationsDrawer.tsx` | يحافظ على `navigationEngine.ts` دون تعديل. بصرياً: مربع تاسع في شبكة العمودين سيظهر منفرداً في الصف الخامس. | الأفضل إذا أردت إبراز «تطوير ذاتي» كمساحة رئيسية مستقلة مثل «إدارة محتوى إنستغرام». |
| **الخيار ب (داخل نطاق `command` / المطور)** | إضافة مدخل/تبويب «تطوير ذاتي» داخل `CommandControlPage.tsx` أو `navigationEngine.ts` بعلامة `requiresDeveloperScope: true` | يحافظ على توازن الصفوف الأربعة (8 مربعات) في القائمة الرئيسية، ويبقي الميزة حصراً داخل نطاق المطور. | الأفضل إذا أردت إبقاء القائمة الرئيسية عند 8 مربعات متوازنة تماماً. |

**مبدأ الدمج المشترك في الخيارين:**
- يظل محرك المحادثة العادية (`chats` / `default`) غير متأثر إطلاقاً.
- تُعزل محادثات «تطوير ذاتي» ومشاريعها وسجلاتها في نطاق مستقل (`scope: 'self-dev'`).
- يُسجل مسار API مستقل في `server.ts` على `/api/self-dev`.
- يتم التواصل مع أي نموذج مدرّب مُعتمد فقط عبر `DroeCustomModelProvider` الموجود مسبقاً.

---

## 6. الملفات الحالية المتأثرة مستقبلاً والوحدات الجديدة المطلوبة

### أ. ملفات حالية ستحتاج تعديلات جراحية محدودة مستقبلاً

| الملف | نوع التعديل المستقبلي |
|---|---|
| `server.ts` | تركيب `/api/self-dev` وتهيئة خدمات `engine/selfdev/*` عند الإقلاع |
| `src/App.tsx` | إضافة التحميل الكسول `lazy(() => import('./components/pages/SelfDevelopmentPage'))` وربط المسار `/self-dev` |
| `src/components/ConversationsDrawer.tsx` | إضافة زر المربع التاسع «تطوير ذاتي» (عند اختيار الخيار أ) |
| `src/components/pages/CommandControlPage.tsx` | إضافة رابط دخول سريع إلى «تطوير ذاتي» (عند اختيار الخيار ب) |
| `src/core/navigation/navigationEngine.ts` | *اختياري:* فقط إذا تقرر دمج `/self-dev` رسمياً كقسم أو صفحة فرعية داخل `command` |
| `engine/dev/devControlRouter.ts` | إضافة متغيرات `DROE_SELFDEV_*` إلى `ENV_SPEC_LIST` (إخفاء القيم السرية) وحالة الخدمة في `buildFeatureMatrix()` |
| `engine/agent/actionApprovalGate.ts` | تسجيل فئات المخاطر الخاصة بـ `selfdev_*` دون إضعاف أي قيود حالية |
| `engine/providers/DroeCustomModelProvider.ts` | *اختياري لاحقاً:* دعم قراءة الإصدار المرقّى ديناميكياً من `ModelRegistry` مع fallback للبيئة |
| `package.json` | إضافة أمر اختبار `test:selfdev` |

### ب. وحدات جديدة يجب بناؤها مستقبلاً

```text
engine/selfdev/
├── types.ts                        # جميع عقود البيانات والحالات والأنواع
├── modelCatalog.ts                 # كتالوج النماذج مفتوحة الأوزان (نص/صورة/صوت/فيديو)
├── datasetManager.ts               # فحص وتنظيف وتوثيق مجموعات البيانات العربية/الإنجليزية
├── trainingWorkerPort.ts           # المنفذ المجرد (Hexagonal Port) لفصل DROE عن مزودي GPU
├── adapters/
│   ├── notebookExportAdapter.ts    # [مجاني] توليد حزم Kaggle / Google Colab قابلة للتشغيل
│   ├── remoteHttpWorkerAdapter.ts  # [أساسي] ربط عامل Python/FastAPI عن بُعد بـ HMAC + SSE
│   └── cloudGpuJobsAdapter.ts      # [توسّع] HF Jobs / Modal / RunPod / Lambda
├── artifactStorePort.ts            # منفذ التخزين الدائم للأوزان وCheckpoints (HF Hub / R2 / S3)
├── modelRegistry.ts                # سجل الإصدارات والـ lineage وحالات الاعتماد والـ Rollback
├── evalRunner.ts                   # اختبارات قياسية ومقارنة الأداء قبل الترقية
├── selfDevOrchestrator.ts          # تحويل أوامر المحادثة إلى خطط مهام مُهيكلة تمر عبر بوابة الموافقة
└── selfDevRouter.ts                # مسارات Express REST + SSE تحت /api/self-dev

src/
├── core/selfdev/
│   └── selfDevClient.ts            # عميل TypeScript متوافق مع /api/self-dev
└── components/pages/
    └── SelfDevelopmentPage.tsx     # واجهة محادثة متخصصة + لوحة التجارب/الأوزان/الموافقات

# خدمة مستقلة خارج خادم Node (مستودع أو مجلد منفصل)
droe-training-worker/
├── app.py                          # FastAPI + مصادقة HMAC + إرسال SSE/Webhook
├── runners/
│   ├── text_lora_runner.py         # PyTorch + PEFT + QLoRA + TRL (المرحلة 1)
│   ├── image_lora_runner.py        # Diffusers LoRA للصور (المرحلة 2)
│   ├── audio_runner.py             # Whisper LoRA / TTS open-weight (المرحلة 3)
│   └── video_lora_runner.py        # Video LoRA (المرحلة 4 — GPU كبيرة)
├── safety.py                       # safetensors-only + SHA-256 + Allowlisted schemas
└── requirements.txt
```

---

## 7. العقود البرمجية المقترحة (Ports & Data Contracts)

> *المقاطع التالية هي **مواصفات معمارية مقترحة للتوثيق فقط** وليست كوداً مطبقاً حالياً.*

### أ. منفذ عامل التدريب (`TrainingWorkerPort`)

```ts
export type ModelModality = 'text' | 'image' | 'audio' | 'video';

export type TrainingMethod =
  | 'qlora'
  | 'lora'
  | 'full_finetune'
  | 'tts_adapt'
  | 'whisper_lora'
  | 'bundle_export';

export interface WorkerCapabilities {
  workerId: string;
  displayName: string;
  mode: 'bundle_export' | 'remote_http' | 'cloud_jobs';
  modalities: ModelModality[];
  availableVramGb: number | null;
  gpuModel: string | null;
  supportsResume: boolean;
  supportsLiveLogs: boolean;
  costProfile: 'free' | 'metered' | 'self_hosted';
}

export interface TrainingJobSpec {
  jobId: string;
  projectId: string;
  baseModelId: string;
  modality: ModelModality;
  method: TrainingMethod;
  datasetUri: string;
  datasetSha256: string;
  outputArtifactPrefix: string;
  hyperparams: {
    epochs: number;
    batchSize: number;
    learningRate: number;
    loraRank?: number;
    loraAlpha?: number;
    maxSeqLen?: number;
    precision?: 'bf16' | 'fp16' | 'nf4';
  };
  resumeFromCheckpointUri?: string;
  requireSafetensorsOnly: true;
  approvalTokenHash: string;
}

export interface TrainingWorkerPort {
  probeCapabilities(): Promise<WorkerCapabilities>;
  estimateResources(spec: TrainingJobSpec): Promise<{
    estimatedVramGb: number;
    estimatedMinutes: number;
    warningsAr: string[];
  }>;
  submitJob(spec: TrainingJobSpec): Promise<{ externalJobId: string }>;
  getJobStatus(externalJobId: string): Promise<{
    state: 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
    progressPct: number;
    latestStep?: number;
    latestLoss?: number;
    checkpointUri?: string;
    artifactUri?: string;
    artifactSha256?: string;
    errorMessage?: string;
  }>;
  pauseOrCancelJob(externalJobId: string, mode: 'pause' | 'cancel'): Promise<void>;
}
```

### ب. سجل النماذج والإصدارات (`ModelVersionRecord`)

```ts
export type ModelLifecycleState =
  | 'draft'
  | 'dataset_ready'
  | 'training'
  | 'paused_checkpoint'
  | 'artifact_saved'
  | 'evaluating'
  | 'evaluated_pass'
  | 'rejected'
  | 'approved'
  | 'promoted'
  | 'rolled_back';

export interface ModelVersionRecord {
  versionId: string;            // e.g. droe-ar-lora-v0.1.0
  projectId: string;
  modality: ModelModality;
  baseModelId: string;
  baseModelRevision: string;
  trainingMethod: TrainingMethod;
  datasetId: string;
  datasetSha256: string;
  artifactUri: string;          // hf://... أو r2://... أو s3://...
  artifactFormat: 'safetensors' | 'gguf' | 'awq';
  artifactSha256: string;
  artifactSizeBytes: number;
  parentVersionId?: string;
  evalReportId?: string;
  state: ModelLifecycleState;
  createdAt: number;
  approvedAt?: number;
  promotedAt?: number;
}
```

### ج. منفذ التخزين الدائم للأوزان (`ArtifactStorePort`)

```ts
export interface ArtifactStorePort {
  putMetadata(key: string, payload: unknown): Promise<{ uri: string }>;
  getSignedUploadUrl(path: string, contentType: string): Promise<{ url: string; expiresAt: number }>;
  verifyArtifactChecksum(uri: string, expectedSha256: string): Promise<boolean>;
  listVersions(projectId: string): Promise<Array<{ uri: string; sizeBytes: number; sha256: string }>>;
}
```

---

## 8. تصميم واجهة المحادثة التنفيذية وبوابة الموافقات الأمنية

تعتمد الواجهة على **تجربة محادثة طبيعية** (مثل تجربة `InstagramContentPage.tsx`) وليست لوحة أدوات معقدة أو محرر كود:

- **منطقة المحادثة الرئيسية (RTL):**
  - يتحدث المطور بحرية: *"اقترح لي نموذج نصي مفتوح صغير يدعم العربية"، "جهّز بيانات التقييم من هذه الملفات"، "أنشئ خطة تدريب LoRA وقيّم استهلاك VRAM"، "قارن بين v1 و v2".*
  - يعرض المساعد **بطاقات منظمة داخل المحادثة** لكل قرار:
    - بطاقة ترشيح نموذج مفتوح (الحجم، الترخيص، دعم العربية، VRAM).
    - بطاقة خطة تدريب وتقدير موارد/تكلفة.
    - بطاقة موافقة صريحة (`ActionApprovalGate`) بأزرار اعتماد/رفض قبل أي تنفيذ فعلي.
    - بطاقة تقدم حي للـ Loss وEpochs واستهلاك VRAM عبر SSE.
    - بطاقة مقارنة التقييم (الأساسي مقابل المدرّب) وزر **ترقية إلى `droe-custom`** (محمي بتأكيد إضافي).
- **درج/لوحة جانبية خفيفة (قابلة للطي):**
  - المشاريع والمحادثات المحفوظة.
  - سجل الإصدارات والأوزان (`draft` / `evaluated_pass` / `promoted`) مع زر Rollback.
  - حالة عامل GPU المتصل (أو وضع «تصدير Kaggle/Colab»).

### تصنيف إجراءات الوكيل عبر `ActionApprovalGate`

| مستوى الخطورة | أمثلة إجراءات «تطوير ذاتي» | السياسة |
|---|---|---|
| **`safe`** | البحث في `modelCatalog`، تقدير VRAM، توليد خطة تدريب، قراءة السجلات، عرض المقارنات | تنفيذ تلقائي مباشر |
| **`requires_approval`** | تنظيف وحفظ مجموعة بيانات، تصدير/رفع حزمة تدريب، إرسال مهمة `submitJob` إلى GPU، تشغيل `evalRunner` | رمز موافقة SHA-256 أحادي الاستخدام |
| **`sensitive`** | ترقية نموذج إلى `droe-custom` (`promote_model`)، استبدال الإصدار النشط، ربط عامل GPU جديد أو مدفوع | تأكيد إضافي صريح بعد عرض تقرير التقييم |
| **`prohibited`** | تنفيذ Shell حر على خادم DROE (`system_shell_exec`)، حذف أوزان/نقاط استعادة بشكل مدمر، قراءة مفاتيح API، تعديل الكود الأساسي لـ DROE أو الدمج التلقائي | **مرفوض برمجياً على الخادم** — أي تغيير في الكود الأساسي يخرج كاقتراح/Patch يراجعه المطور خارجياً |

---

## 9. معمارية عامل التدريب الخارجي (GPU Worker) وعقد الاتصال

يعمل `droe-training-worker` كخدمة مستقلة بالكامل عن خادم Node.js (على جهاز GPU محلي، أو حاوية RunPod/Modal/HF Jobs):

- **لا يقبل أوامر Shell مطلقاً**؛ يقبل فقط `TrainingJobSpec` مُدقق عبر `Pydantic` ويوجّهه إلى أحد الـ runners الثابتة (`text_lora_runner`, `image_lora_runner`, `audio_runner`, `video_lora_runner`).
- **المصادقة المتبادلة:** توقيع `HMAC-SHA256` مع `timestamp` و`nonce` لمنع هجمات إعادة الإرسال (Replay Attacks)، بالإضافة إلى `Bearer` token محفوظ كمتغير بيئة فقط.
- **حماية SSRF والتحميل:** قائمة نطاقات مسموحة لتنزيل النماذج والبيانات (مثل `huggingface.co`، رابط مخزن R2/S3 الموقّع).
- **فرض `safetensors` فقط:** رفض تلقائي لملفات `.pkl`/`.pickle` أو التحميل غير الآمن (`weights_only=True` عند الضرورة).
- **استئناف مرن (Checkpointing):** حفظ checkpoint كل `N` خطوة إلى المخزن الدائم بحيث يمكن متابعة المهمة عند انقطاع GPU المجانية.

---

## 10. تصميم واجهة برمجة التطبيقات (`/api/self-dev`) والبث الحي (SSE)

> *مقترح للتنفيذ المستقبلي — غير موجود حالياً في `server.ts`.*

| المسار | الطريقة | الوظيفة | مستوى الأمان |
|---|---|---|---|
| `/api/self-dev/status` | `GET` | حالة العامل المتصل، المخزن الدائم، والإصدار المرقّى | `Auth` |
| `/api/self-dev/catalog` | `GET` | كتالوج النماذج مفتوحة الأوزان حسب `modality` و`vram` | `Auth` |
| `/api/self-dev/projects` | `GET/POST` | قائمة/إنشاء مشاريع التطوير الذاتي | `Auth` |
| `/api/self-dev/chat` | `POST` (SSE) | محادثة المساعد وإصدار الخطط وبطاقات الموافقة | `Auth` + Rate Limit |
| `/api/self-dev/datasets` | `GET/POST` | رفع/فحص/توثيق بيانات التدريب (SHA-256) | `Approval` عند الحفظ |
| `/api/self-dev/jobs` | `GET/POST` | عرض المهام / إرسال مهمة بعد التحقق من رمز الموافقة | `ActionApprovalGate` |
| `/api/self-dev/jobs/:id/stream` | `GET` (SSE) | بث السجلات الحي ومقاييس التدريب | `Auth` |
| `/api/self-dev/jobs/:id/control` | `POST` | إيقاف مؤقت (`pause`) أو إلغاء (`cancel`) | `Auth` |
| `/api/self-dev/evals` | `POST` | تشغيل مقارنة تقييم بين إصدارين | `Approval` |
| `/api/self-dev/registry` | `GET` | سجل الأوزان والإصدارات وسلسلة النَسَب | `Auth` |
| `/api/self-dev/registry/:ver/promote` | `POST` | ترقية إصدار مجتاز للتقييم إلى `droe-custom` | `Sensitive` + Double Confirm |
| `/api/self-dev/registry/rollback` | `POST` | تراجع فوري إلى الإصدار السابق الموثق | `Sensitive` |

### متغيرات البيئة المستقبلية المقترحة (على الخادم فقط — بلا أسرار في الكود أو الواجهة)

- `DROE_SELFDEV_ENABLED` (`true` / `false`)
- `DROE_SELFDEV_AUTH_SECRET` (مفتاح مصادقة المسار — سري)
- `DROE_SELFDEV_WORKER_MODE` (`bundle_export` | `remote_http` | `cloud_jobs`)
- `DROE_SELFDEV_WORKER_ENDPOINT` (رابط عامل GPU الخارجي)
- `DROE_SELFDEV_WORKER_HMAC_SECRET` (مفتاح توقيع الطلبات — سري)
- `DROE_SELFDEV_ARTIFACT_STORE` (`hf_hub` | `r2` | `s3`)
- `DROE_SELFDEV_ARTIFACT_BUCKET_OR_REPO` (اسم المستودع الخاص أو الـ Bucket)
- `DROE_SELFDEV_ARTIFACT_TOKEN` (رمز كتابة محدود الصلاحية — سري)

*(وتُستخدم المتغيرات الموجودة فعلياً `DROE_CUSTOM_MODEL_ENDPOINT` و`DROE_CUSTOM_MODEL_ID` و`DROE_CUSTOM_MODEL_API_KEY` عند تشغيل النموذج المرقّى.)*

---

## 11. الخدمات والأدوات الخارجية المطلوبة (المسار المجاني أولاً ثم التوسّع)

### أ. المسار المجاني أولاً (Free-First)

| الغرض | الأداة / الخدمة المجانية | الملاحظات |
|---|---|---|
| حفظ النماذج والأوزان والبيانات | **Hugging Face Hub (Private Repos)** | مجاني بالحصص الأولى، يدعم `safetensors` وGit LFS وإدارة المراجعات |
| GPU للتجارب والتدريب الأول | **Kaggle Notebooks** و**Google Colab** | بطاقات T4 (16GB VRAM) مجانية بقيود جلسات وحصص أسبوعية |
| تشغيل محادثة «تطوير ذاتي» دون Gemini | **Ollama / llama.cpp** محلياً أو طبقات مجانية OpenAI-compatible | مربوطة مباشرة عبر `OpenWeightHttpProvider.ts` |
| إطار التدريب (داخل العامل) | `PyTorch`, `transformers`, `peft`, `bitsandbytes`, `trl`, `datasets`, `accelerate`, `safetensors` | مفتوحة المصدر بالكامل |
| إطار الصور والفيديو | `diffusers` | يدعم LoRA للصور وبعض نماذج الفيديو المفتوحة |
| إطار الصوت | `faster-whisper`, `XTTS` / `Kokoro` / `Fish` (مفتوحة الأوزان) | يدعم التجارب على T4 للعينات الصغيرة |

### ب. مسار التوسّع عند الحاجة (Paid / External Scale)

| الغرض | الخيارات | متى تحتاجها |
|---|---|---|
| GPU سحابية بالثانية | **Modal**, **RunPod**, **Lambda Labs**, **Vast.ai**, **Hugging Face Jobs** | عند الانتقال من نماذج نصية صغيرة إلى صور عالية الدقة أو صوت متعدد اللغات أو فيديو |
| تخزين كائنات دائم للأوزان الكبيرة | **Cloudflare R2**, **Backblaze B2**, **AWS S3** | عندما تتجاوز الأوزان والـ checkpoints حدود التخزين المجاني |
| تتبع التجارب المتقدم (اختياري) | **MLflow** (ذاتي الاستضافة) أو **Weights & Biases** | عند إدارة عشرات التجارب والمقارنات المتوازية |

---

## 12. مسار البناء التدريجي: من نموذج صغير إلى نماذج متعددة الوسائط

| المرحلة | الهدف | التقنية والنماذج المقترحة | متطلبات GPU الواقعية | معيار النجاح |
|---|---|---|---|---|
| **المرحلة 0** | التحضير والتقييم بلا GPU | تنظيف بيانات عربية، بناء مجموعة أسئلة/مطالبات قياسية، توليد إعدادات LoRA | **CPU فقط** | جاهزية dataset + benchmark ثابتة بـ `SHA-256` |
| **المرحلة 1** | أول نموذج نصي مخصص لـ DROE | **QLoRA (4-bit)** على نموذج صغير مفتوح (مثل `Qwen2.5-1.5B/3B` أو `SmolLM2-1.7B`) ثم تحويل لـ `GGUF`/`AWQ` | **T4 16GB** (Kaggle / Colab مجاني) | تفوق واضح أو تكافؤ بدون تراجع مع ربطه بـ `droe-custom` |
| **المرحلة 2** | تخصيص توليد الصور | **LoRA** على `SDXL` أو فئة `FLUX-schnell` لهوية وأسلوب DROE البصري | T4 (بطيء) أو **L4 / A10G (24GB)** | اتساق بصري عبر مجموعة مطالبات اختبار ثابتة |
| **المرحلة 3** | تخصيص الصوت (STT / TTS) | **LoRA** على `Whisper` (تفريغ عربي) أو تكييف نموذج TTS مفتوح | **T4 / L4 (16–24GB)** | تحسن معدل أخطاء الكلمات (WER) أو جودة النطق العربي |
| **المرحلة 4** | تخصيص الفيديو | **LoRA** على `LTX-Video` / `CogVideoX` / `Wan` | **24GB–80GB VRAM** (مدفوعة عند الطلب) | إنتاج مقاطع ثابتة ومجتازة لفحص `ffprobe` |
| **المرحلة 5** | حلقة التحسين المستمر | Data Flywheel من حالات فشل التقييم + استكمال التدريب من آخر checkpoint | حسب الموارد المتاحة فعلياً | إصدار `v2` يتفوق رقمياً وبشرياً على `v1` |

---

## 13. العقبات الحقيقية والتكاليف ومتطلبات العتاد والذاكرة

### أ. العقبات التقنية الفعلية

1. **غياب GPU في البيئة الحالية:** مستحيل تنفيذ تدريب ML داخل خادم Node/Render الحالي؛ الحل الإلزامي هو العامل الخارجي.
2. **التخزين المؤقت في Render (`plan: free`):** أي وزن أو checkpoint أو سجل محلي في `.droe-data/` معرّض للفقدان عند إعادة التشغيل أو النشر؛ لذا التخزين الخارجي الدائم إلزامي قبل المرحلة 1.
3. **قيود GPU المجانية:** انقطاع الجلسات (Timeouts)، قوائم انتظار، وحصص أسبوعية — يخفف أثرها حفظ Checkpoints الدوري ودعم الاستئناف (`resumeFromCheckpointUri`).
4. **متطلبات VRAM حسب النمط (تقديرات واقعية):**
   - `QLoRA` لنموذج نصي `1.5B–3B`: `8–16 GB VRAM`.
   - `QLoRA` لنموذج نصي `7B–8B`: `12–24 GB VRAM`.
   - `LoRA` لنموذج صور (`SDXL` / فئة `FLUX`): `12–24 GB VRAM`.
   - `Whisper LoRA` / `TTS` صغير: `8–16 GB VRAM`.
   - `Video LoRA` (`LTX` / `CogVideoX` / `Wan`): **`24–80 GB VRAM`**.
5. **أحجام الملفات ونقلها:** تتراوح من `50–300 MB` (مُكيّفات LoRA صغيرة) إلى `2–25+ GB` للنماذج الأساسية وcheckpoints الكاملة.
6. **جودة البيانات العربية:** البيانات المنسوخة عشوائياً أو غير المنقحة تُضعف الأداء العربي وتسبب *Catastrophic Forgetting*.
7. **حساب التكاليف الواقعية:**
   - **المرحلتان 0 و1:** `$0` باستخدام CPU + Kaggle/Colab المجاني + HF Hub المجاني.
   - **تخزين الأوزان الدائم:** مجاني ضمن الحصص الأولى، ثم تكلفة تخزين منخفضة عند التوسع (R2 / B2).
   - **التدريب المتكرر للصور/الصوت:** منخفض نسبياً (محسوب بالثانية على GPU مثل L4 / A10G / 4090).
   - **تدريب/تخصيص الفيديو:** الأعلى تكلفة وزمناً، لذا يؤجّل بعد نجاح المراحل النصية والصور والصوت.

---

## 14. الأمن وسلسلة توريد النماذج وحوكمة الموافقات

1. **منع Shell المفتوح تماماً:** يُبقى `system_shell_exec` محظوراً كما في `ActionApprovalGate`؛ كل تفاعل مع GPU يتم عبر `TrainingJobSpec` مُدقق.
2. **صيغة الأوزان الآمنة (`safetensors` فقط):** منع تحميل ملفات `pickle` غير الموثوقة (`.pt`/`.bin`) لتجنب تنفيذ كود خبيث عند تحميل النموذج.
3. **التحقق من السلامة (Integrity):** حساب ومطابقة `SHA-256` لكل مجموعة بيانات وكل ملف أوزان قبل التدريب وقبل التقييم وقبل الترقية.
4. **مصادقة قوية قبل أي GPU خارجية:** استبدال نمط المالك الفردي المفتوح لمسار `/api/self-dev` بمصادقة حقيقية + توقيع `HMAC-SHA256` متبادل مع العامل الخارجي.
5. **حماية الأسرار:** عدم تمرير أي مفاتيح إلى المتصفح، وعدم تخزينها في Git أو في manifests الأوزان، وتمرير كل السجلات عبر `sanitizePublicMessage`.
6. **منع التعديل الذاتي العشوائي للكود الأساسي:** لا يمتلك وكيل «تطوير ذاتي» صلاحية الكتابة في مستودع DROE أو تنفيذ Deploy/Push/Sync؛ أي اقتراح لتحسين الكود يُعرض كمسودة Patch للمطور فقط.
7. **قابلية التراجع الفوري (Rollback):** لا يُحذف آخر إصدار مستقر من `droe-custom` عند ترقية إصدار جديد.

---

## 15. خطة التنفيذ الآمنة والمُمرحّلة مع استراتيجية التراجع

| المرحلة | نطاق العمل | معيار الخروج (Exit Criteria) | الحماية / التراجع |
|---|---|---|---|
| **0 — نقطة استعادة** | إنشاء أرشيف استعادة جديد داخل `.restore-points/` (مع الحفاظ على الأرشيفات السابقة) | تحقق سلامة النسخة قبل أي تعديل | استعادة فورية لأي ملف |
| **1 — العقود والكتالوج المعزول** | إنشاء `engine/selfdev/types.ts`, `modelCatalog.ts`, `modelRegistry.ts` دون لمس المحادثة الأساسية | نجاح `npm run lint` + اختبارات وحدة `test:selfdev` | مجلد معزول بالكامل |
| **2 — التخزين الدائم** | تنفيذ `ArtifactStorePort` مع Hugging Face Hub الخاص (أو R2/S3) | رفع واسترجاع والتحقق من `SHA-256` لملف تجريبي عبر إعادة تشغيل الخادم | لا يعتمد على `.droe-data/` المؤقت |
| **3 — واجهة المحادثة وبوابة الموافقة** | بناء `selfDevRouter.ts` + `selfDevClient.ts` + `SelfDevelopmentPage.tsx` + مصادقة `/api/self-dev` | رفض أي خطوة حساسة بدون رمز موافقة + عدم تأثير `chats` | `DROE_SELFDEV_ENABLED=false` يعطّل الميزة فوراً |
| **4 — المسار المجاني العملي** | تنفيذ `datasetManager.ts` + `notebookExportAdapter.ts` وتدريب أول **LoRA نصي صغير** على Kaggle/Colab | رفع أول أوزان `safetensors` حقيقية إلى السجل | `$0` تكلفة GPU |
| **5 — عامل GPU عن بُعد** | بناء `droe-training-worker` (Python/FastAPI) و`remoteHttpWorkerAdapter.ts` ببث SSE | تشغيل مهمة حقيقية مع استئناف من checkpoint بنجاح | إيقاف العامل دون التأثير على DROE |
| **6 — التقييم والترقية الآمنة** | تنفيذ `evalRunner.ts` وربط الترقية/Rollback بـ `DroeCustomModelProvider` | ترقية `v1` ثم اختبار التراجع للإصدار السابق | زر Rollback فوري |
| **7 — التوسّع متعدد الوسائط** | إضافة runners الصور ثم الصوت ثم الفيديو تدريجياً على نفس `TrainingWorkerPort` | اجتياز كل نمط لاختبار حقيقي ومستقل | كل نمط مستقل كـ adapter |

---

## 16. مقارنة الوضع الحالي: الموجود / غير الموجود / المطلوب بناؤه

| المجال | الموجود فعلياً في DROE الآن | غير الموجود حالياً | المطلوب بناؤه |
|---|---|---|---|
| **محرك النماذج وتعدد المزودين** | `EngineManager`, `TaskClassifier`, `CapabilityRouter`, `OpenWeightHttpProvider`, وفتحة `DroeCustomModelProvider` (`droe-custom`) | كتالوج نماذج مفتوحة للتدريب أو تبديل إصدارات ديناميكي من سجل أوزان | `modelCatalog.ts` + `modelRegistry.ts` وربطهما الاختياري بـ `droe-custom` |
| **الأمان وبوابة الموافقة** | `ActionApprovalGate` (4 مستويات + رموز SHA-256 + حظر Shell المفتوح + عزل النطاقات) | مصادقة مستخدم منفصلة لمسار المطور ومصادقة HMAC مع عامل GPU | تسجيل إجراءات `selfdev_*` + مصادقة `/api/self-dev` + توقيع `HMAC` |
| **واجهة المحادثة والتنقل** | نمط محادثة متخصصة (`InstagramContentPage.tsx`), شبكة 8 أقسام (`ConversationsDrawer.tsx`), لوحة `CommandControlPage.tsx` | صفحة محادثة «تطوير ذاتي» وعارض التجارب والأوزان والموافقات | `SelfDevelopmentPage.tsx` + `selfDevClient.ts` + مسار `/self-dev` |
| **البيانات والتخزين الدائم** | `writeFileAtomic`, محلل ملفات، فهرسة/تلخيص سياق | تخزين دائم للأوزان الكبيرة (`render.yaml` مجاني ومؤقت، `durabilityVerified: false`) | `datasetManager.ts` + `ArtifactStorePort` (HF Hub / R2 / S3) |
| **العتاد والتدريب الفعلي** | Node 22 + Python 3.11 (`4 vCPUs`, `4 GB RAM`) | **لا GPU، لا `docker`، لا `pip3`، لا خدمة تدريب ML** | `TrainingWorkerPort` + `notebookExportAdapter` + `droe-training-worker` (FastAPI/PyTorch) |
| **التقييم والمراقبة** | `DevTelemetryService`, اختبارات Allowlisted في `devControlRouter.ts`, بوابة `ffprobe` للفيديو | حزمة قياس وتقييم النماذج ومقارنة الإصدارات | `evalRunner.ts` + بث سجلات SSE + تقارير Regression |

---

*نهاية الوثيقة المعمارية — `DROE_SELF_DEVELOPMENT_ARCHITECTURE.md` (وثيقة تخطيط معماري مستقلة دون أي تعديل على الكود أو الخادم أو الاستضافة).*
