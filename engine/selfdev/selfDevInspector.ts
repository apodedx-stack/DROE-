import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ModelDescriptor } from '../types.ts';
import type { CompanionCapability, ProviderCapabilities } from '../media/types.ts';
import type { ServerErrorLogEntry, SystemAuditEvent } from '../dev/devTelemetryService.ts';
import { verifyDroeDataDir } from '../server/dataDir.ts';
import type {
  SelfDevEventRecord,
  SelfDevOrchestrator,
  SelfDevProjectRecord,
} from './selfDevOrchestrator.ts';
import type {
  ExperimentRecord,
  ModelCatalogEntry,
  ModelModality,
  ModelVersionRecord,
} from './types.ts';

export type ModelLifecycleStageLabel =
  | 'موجود في الكود'
  | 'مثبّت'
  | 'محمّل'
  | 'متصل'
  | 'مدرّب فعلياً';

export interface ModelFiveStateStatus {
  id: string;
  label: string;
  group: 'main_engine' | 'selfdev_catalog' | 'selfdev_trained' | 'media_video' | 'media_companion';
  modality: ModelModality | 'music' | 'transcribe';
  source: string;
  inCode: boolean;
  installed: boolean;
  loaded: boolean;
  connected: boolean;
  trained: boolean;
  noteAr: string;
}

export interface GpuProbeResult {
  status: 'gpu_detected' | 'no_gpu_present' | 'gpu_detection_failed';
  gpuModel: string | null;
  vramGb: number | null;
  detailAr: string;
}

export interface PythonPackageStatus {
  name: string;
  installed: boolean;
  group: 'api' | 'ml';
}

export interface WorkerDirectoryInspection {
  exists: boolean;
  rootPath: string;
  presentFiles: string[];
  missingFiles: string[];
  pythonAvailable: boolean;
  pythonVersion: string | null;
  packages: PythonPackageStatus[];
  textTrainingBackendInCode: boolean;
  mediaBackendsImplemented: boolean;
}

export interface HostInspection {
  platform: string;
  arch: string;
  nodeVersion: string;
  cpuModel: string;
  cpuCores: number;
  totalRamGb: number;
  freeRamGb: number;
  usedRamGb: number;
  gpu: GpuProbeResult;
  dataDirPath: string | null;
  dataDirOk: boolean;
  dataDirNoteAr: string;
}

export interface MainEngineProviderSummary {
  id: string;
  providerType: string;
  displayName: string;
  available: boolean;
}

export interface MainEngineInspectionInput {
  connected: boolean;
  activeProvider: string;
  activeModel: string | null;
  providers: MainEngineProviderSummary[];
  models: ModelDescriptor[];
}

export interface MediaInspectionInput {
  videoProviders: ProviderCapabilities[];
  companions: CompanionCapability[];
}

export interface DevTelemetryInspectionInput {
  startedAt: number;
  errors: ServerErrorLogEntry[];
  events: SystemAuditEvent[];
}

export interface SelfDevInspectorDeps {
  orchestrator: SelfDevOrchestrator;
  projectRoot?: string;
  dataDir?: string;
  getMainEngineStatus?: () => MainEngineInspectionInput | null;
  getMediaStatus?: () => MediaInspectionInput | null;
  getDevTelemetry?: () => DevTelemetryInspectionInput | null;
  probeRemoteWorker?: boolean;
}

export interface SelfDevIssueItem {
  severity: 'blocker' | 'warn' | 'info';
  area: string;
  summaryAr: string;
}

export interface SelfDevInspectionSnapshot {
  capturedAt: string;
  readOnly: true;
  host: HostInspection;
  worker: {
    workerId: string;
    mode: string;
    connected: boolean;
    gpuModel: string | null;
    availableVramGb: number | null;
    supportsResume: boolean;
    probeReasonAr: string | null;
    directory: WorkerDirectoryInspection;
  };
  storage: {
    storeId: string;
    durableExternal: boolean;
    noteAr: string;
  };
  mainEngine: {
    available: boolean;
    connected: boolean;
    activeProvider: string | null;
    activeModel: string | null;
    providers: Array<{
      id: string;
      label: string;
      available: boolean;
      type: string;
    }>;
    configuredProvidersCount: number;
    geminiOnly: boolean;
  };
  media: {
    available: boolean;
    videoProviders: Array<{
      id: string;
      displayName: string;
      configured: boolean;
      missingEnvVars: string[];
      statusNoteAr: string;
    }>;
    companions: Array<{
      kind: CompanionCapability['kind'];
      id: string;
      displayName: string;
      configured: boolean;
      noteAr: string;
    }>;
    localTrainingMediaReady: boolean;
  };
  catalog: {
    totalCandidates: number;
    runnableVerifiedCount: number;
    byModality: Record<ModelModality, number>;
    entries: Array<{
      baseModelId: string;
      displayName: string;
      modality: ModelModality;
      revision: string;
      approxVramGb: number;
      arabicSupport: ModelCatalogEntry['arabicSupport'];
      licenseSpdx: string;
      licenseStatus: ModelCatalogEntry['license']['licenseStatus'];
      runnable: boolean;
    }>;
  };
  training: {
    projectsCount: number;
    projects: Array<{
      projectId: string;
      name: string;
      modality: ModelModality;
      method: string;
      status: SelfDevProjectRecord['status'];
      baseModelId?: string;
      datasetId?: string;
      activeJobId?: string;
    }>;
    datasetsCount: number;
    experimentsCount: number;
    experiments: Array<{
      experimentId: string;
      projectId: string;
      versionId: string;
      status: ExperimentRecord['status'];
      latestStep?: number;
      latestLoss?: number;
      errorSummary?: string;
    }>;
    versionsCount: number;
    versions: Array<{
      versionId: string;
      projectId: string;
      modality: ModelModality;
      state: ModelVersionRecord['state'];
      baseModelId: string;
      coldReloadVerified: boolean;
      realGenerationTested: boolean;
    }>;
    activePromoted: Record<ModelModality, string | null>;
    evalExecutorsConfigured: Record<ModelModality, boolean>;
    evalReportsCount: number;
    agentProviderId: string;
    agentProviderAvailable: boolean;
  };
  modelsMatrix: ModelFiveStateStatus[];
  projectMeta: {
    packageName: string | null;
    testScripts: string[];
    dependenciesCount: number;
    devDependenciesCount: number;
    selfDevEventsCount: number;
    recentSelfDevIssues: SelfDevEventRecord[];
    recentServerErrors: Array<{
      source: string;
      code: string;
      messageAr: string;
      timestamp: number;
    }>;
  };
  issues: SelfDevIssueItem[];
  geminiIndependenceGaps: string[];
}

const EXPECTED_WORKER_FILES = [
  'worker/app.py',
  'worker/config.py',
  'worker/security.py',
  'worker/resources.py',
  'worker/scheduler.py',
  'worker/storage.py',
  'worker/state_store.py',
  'worker/service.py',
  'worker/backends/base.py',
  'worker/backends/text_hf.py',
  'worker/backends/media_ports.py',
  'Dockerfile',
  'requirements.txt',
  'requirements-ml.txt',
  'tests/test_worker.py',
] as const;

const PYTHON_API_PACKAGES = ['fastapi', 'uvicorn', 'pydantic', 'httpx'] as const;
const PYTHON_ML_PACKAGES = [
  'torch',
  'transformers',
  'peft',
  'safetensors',
  'bitsandbytes',
] as const;

function probeHostGpu(): GpuProbeResult {
  const hasNvidiaDevice =
    fs.existsSync('/dev/nvidia0') || fs.existsSync('/dev/nvidiactl');
  try {
    const out = execFileSync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
      {
        encoding: 'utf8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }
    ).trim();
    if (out) {
      const firstLine = out.split('\n')[0] ?? '';
      const [nameRaw, memRaw] = firstLine.split(',').map((s) => s.trim());
      const memMb = Number.parseFloat(memRaw ?? '');
      const vramGb = Number.isFinite(memMb) ? Number((memMb / 1024).toFixed(1)) : null;
      return {
        status: 'gpu_detected',
        gpuModel: nameRaw || 'NVIDIA GPU',
        vramGb,
        detailAr: `تم رصد بطاقة رسوميات فعلية: ${nameRaw || 'NVIDIA GPU'}${vramGb !== null ? ` (${vramGb} GB VRAM)` : ''}.`,
      };
    }
    return {
      status: hasNvidiaDevice ? 'gpu_detection_failed' : 'no_gpu_present',
      gpuModel: null,
      vramGb: null,
      detailAr: hasNvidiaDevice
        ? 'تم العثور على جهاز /dev/nvidia لكن nvidia-smi لم يرجع بيانات.'
        : 'لا توجد بطاقة GPU محلية على هذا الخادم.',
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT' && !hasNvidiaDevice) {
      return {
        status: 'no_gpu_present',
        gpuModel: null,
        vramGb: null,
        detailAr: 'لا توجد بطاقة GPU محلية (/dev/nvidia* غير موجود وأداة nvidia-smi غير متاحة).',
      };
    }
    if (hasNvidiaDevice) {
      return {
        status: 'gpu_detection_failed',
        gpuModel: null,
        vramGb: null,
        detailAr: 'تم العثور على /dev/nvidia* لكن تعذر فحص GPU عبر nvidia-smi.',
      };
    }
    return {
      status: 'no_gpu_present',
      gpuModel: null,
      vramGb: null,
      detailAr: 'لا توجد بطاقة GPU محلية متاحة على بيئة التشغيل الحالية.',
    };
  }
}

function inspectPythonEnvironment(): {
  pythonAvailable: boolean;
  pythonVersion: string | null;
  packages: PythonPackageStatus[];
} {
  const allPackages = [
    ...PYTHON_API_PACKAGES.map((name) => ({ name, group: 'api' as const })),
    ...PYTHON_ML_PACKAGES.map((name) => ({ name, group: 'ml' as const })),
  ];
  const emptyPackages = (): PythonPackageStatus[] =>
    allPackages.map((p) => ({ name: p.name, group: p.group, installed: false }));

  const probeScript = [
    'import importlib.util, json, sys',
    `names = ${JSON.stringify(allPackages.map((p) => p.name))}`,
    'print(json.dumps({"version": sys.version.split()[0], "pkgs": {n: importlib.util.find_spec(n) is not None for n in names}}))',
  ].join('; ');

  try {
    const raw = execFileSync('python3', ['-c', probeScript], {
      encoding: 'utf8',
      timeout: 2500,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const parsed = JSON.parse(raw) as {
      version?: string;
      pkgs?: Record<string, boolean>;
    };
    return {
      pythonAvailable: true,
      pythonVersion: typeof parsed.version === 'string' ? parsed.version : null,
      packages: allPackages.map((p) => ({
        name: p.name,
        group: p.group,
        installed: parsed.pkgs?.[p.name] === true,
      })),
    };
  } catch {
    return {
      pythonAvailable: false,
      pythonVersion: null,
      packages: emptyPackages(),
    };
  }
}

function inspectWorkerDirectory(projectRoot: string): WorkerDirectoryInspection {
  const rootPath = path.resolve(projectRoot, 'droe-training-worker');
  const exists = fs.existsSync(rootPath);
  const presentFiles: string[] = [];
  const missingFiles: string[] = [];

  for (const rel of EXPECTED_WORKER_FILES) {
    const full = path.join(rootPath, rel);
    if (exists && fs.existsSync(full)) {
      presentFiles.push(rel);
    } else {
      missingFiles.push(rel);
    }
  }

  const py = inspectPythonEnvironment();
  const textBackendPath = path.join(rootPath, 'worker/backends/text_hf.py');
  const mediaPortsPath = path.join(rootPath, 'worker/backends/media_ports.py');

  let textTrainingBackendInCode = false;
  if (fs.existsSync(textBackendPath)) {
    try {
      const content = fs.readFileSync(textBackendPath, 'utf8');
      textTrainingBackendInCode =
        content.includes('qlora') && content.includes('lora') && content.includes('full_finetune');
    } catch {
      textTrainingBackendInCode = false;
    }
  }

  let mediaBackendsImplemented = false;
  if (fs.existsSync(mediaPortsPath)) {
    try {
      const content = fs.readFileSync(mediaPortsPath, 'utf8');
      // Honest check: if media_ports explicitly raises 503 / NotImplemented, mark false
      mediaBackendsImplemented =
        !/503|unimplemented|not_implemented|NotImplemented/i.test(content);
    } catch {
      mediaBackendsImplemented = false;
    }
  }

  return {
    exists,
    rootPath: 'droe-training-worker',
    presentFiles,
    missingFiles,
    pythonAvailable: py.pythonAvailable,
    pythonVersion: py.pythonVersion,
    packages: py.packages,
    textTrainingBackendInCode,
    mediaBackendsImplemented,
  };
}

function readPackageMeta(projectRoot: string): {
  packageName: string | null;
  testScripts: string[];
  dependenciesCount: number;
  devDependenciesCount: number;
} {
  const pkgPath = path.join(projectRoot, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return {
      packageName: null,
      testScripts: [],
      dependenciesCount: 0,
      devDependenciesCount: 0,
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      name?: string;
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const testScripts = Object.keys(parsed.scripts ?? {}).filter((k) =>
      k.startsWith('test')
    );
    return {
      packageName: typeof parsed.name === 'string' ? parsed.name : null,
      testScripts,
      dependenciesCount: Object.keys(parsed.dependencies ?? {}).length,
      devDependenciesCount: Object.keys(parsed.devDependencies ?? {}).length,
    };
  } catch {
    return {
      packageName: null,
      testScripts: [],
      dependenciesCount: 0,
      devDependenciesCount: 0,
    };
  }
}

export async function collectSelfDevInspection(
  deps: SelfDevInspectorDeps
): Promise<SelfDevInspectionSnapshot> {
  const projectRoot = path.resolve(deps.projectRoot ?? process.cwd());
  const orch = deps.orchestrator;
  const sysStatus = orch.getSystemStatus();

  const cpus = os.cpus();
  const totalRamGb = Number((os.totalmem() / 1024 ** 3).toFixed(2));
  const freeRamGb = Number((os.freemem() / 1024 ** 3).toFixed(2));
  const usedRamGb = Number(Math.max(0, totalRamGb - freeRamGb).toFixed(2));
  const gpu = probeHostGpu();

  let dataDirOk = false;
  let dataDirNoteAr = 'لم يُمرَّر مسار تخزين بيانات للتحقق.';
  if (deps.dataDir) {
    const check = verifyDroeDataDir(deps.dataDir);
    dataDirOk = check.ok;
    dataDirNoteAr = check.ok
      ? 'مجلد بيانات DROE صالح وقابل للقراءة والكتابة.'
      : check.errorEn ?? 'تعذر التحقق من مجلد بيانات DROE.';
  }

  const workerDir = inspectWorkerDirectory(projectRoot);
  let workerConnected =
    sysStatus.worker.workerId !== 'unconfigured-worker' &&
    sysStatus.worker.availableVramGb !== null;
  let probeReasonAr: string | null = null;
  if (sysStatus.worker.workerId === 'unconfigured-worker') {
    probeReasonAr = 'لم يُربط عامل تدريب خارجي (Remote HTTP Worker) بعد.';
    workerConnected = false;
  } else if (deps.probeRemoteWorker) {
    try {
      const probe = await orch.worker.probe();
      workerConnected = probe.connected;
      probeReasonAr = probe.reasonAr ?? (probe.connected ? 'متصل.' : 'غير متصل.');
    } catch {
      workerConnected = false;
      probeReasonAr = 'فشل فحص الاتصال بالعامل الخارجي.';
    }
  }

  const mainRaw = deps.getMainEngineStatus?.() ?? null;
  const mediaRaw = deps.getMediaStatus?.() ?? null;
  const telemetryRaw = deps.getDevTelemetry?.() ?? null;

  const providers = (mainRaw?.providers ?? []).map((p) => ({
    id: p.id,
    label: p.displayName,
    available: p.available,
    type: p.providerType,
  }));
  const activeRealProviders = providers.filter(
    (p) => p.id !== 'unconfigured' && p.available
  );
  const geminiOnly =
    activeRealProviders.length > 0 &&
    activeRealProviders.every((p) => p.id === 'gemini');

  const catalogAll = orch.catalog.listAll();
  const runnableSet = new Set(
    orch.catalog.listRunnableModels().map((m) => m.baseModelId)
  );
  const byModality: Record<ModelModality, number> = {
    text: 0,
    image: 0,
    audio: 0,
    video: 0,
  };
  for (const item of catalogAll) {
    byModality[item.modality] += 1;
  }

  const versions = orch.registry.listVersions();
  const experiments = orch.registry.listExperiments();
  const projects = orch.listProjects();
  const datasets = orch.datasetManager.listDatasets();
  const evalReports = orch.evalRunner.listReports();
  const recentEvents = orch.listEvents({ limit: 40 });
  const recentSelfDevIssues = recentEvents.filter(
    (e) => e.outcome === 'error' || e.outcome === 'blocked' || e.outcome === 'warn'
  );

  const pkgMeta = readPackageMeta(projectRoot);

  // Build unified 5-state model matrix with zero guesswork
  const modelsMatrix: ModelFiveStateStatus[] = [];

  for (const m of mainRaw?.models ?? []) {
    const provider = providers.find((p) => p.id === m.providerId);
    const providerConnected = Boolean(provider?.available && provider.id !== 'unconfigured');
    const isActiveLoaded =
      Boolean(mainRaw?.activeModel && m.id === mainRaw.activeModel && m.isConfigured && providerConnected);
    modelsMatrix.push({
      id: m.id,
      label: m.name,
      group: 'main_engine',
      modality: 'text',
      source: m.providerId,
      inCode: true,
      installed: m.privacyTier === 'local' && m.isConfigured,
      loaded: isActiveLoaded,
      connected: m.isConfigured && providerConnected,
      trained: false,
      noteAr: m.isConfigured && providerConnected
        ? 'مرتبط بمزود خارجي متاح للمحادثة الأساسية.'
        : 'مُعرَّف في المحرك الأساسي لكنه غير مضبوط أو غير متصل.',
    });
  }

  for (const c of catalogAll) {
    const runnable = runnableSet.has(c.baseModelId);
    const hasTrainedVersion = versions.some(
      (v) =>
        v.baseModelId === c.baseModelId &&
        v.verificationProof.coldReloadVerified &&
        v.verificationProof.realGenerationTested
    );
    modelsMatrix.push({
      id: c.baseModelId,
      label: c.displayName,
      group: 'selfdev_catalog',
      modality: c.modality,
      source: 'ModelCatalog',
      inCode: true,
      installed: false,
      loaded: false,
      connected: false,
      trained: hasTrainedVersion,
      noteAr: hasTrainedVersion
        ? 'له إصدار مدرّب ومُتحقّق منه في السجل.'
        : runnable
          ? 'مراجعة مثبتة وترخيص موثق في الكتالوج، لكنه غير مثبّت محلياً وغير مدرّب بعد.'
          : 'مدرج كمرشّح في الكود فقط (المراجعة غير مثبتة والترخيص يحتاج تحققاً).',
    });
  }

  for (const v of versions) {
    const isVerifiedTrained =
      v.verificationProof.checksumVerified &&
      v.verificationProof.durableReadBackVerified &&
      v.verificationProof.coldReloadVerified &&
      v.verificationProof.realGenerationTested;
    modelsMatrix.push({
      id: v.versionId,
      label: `${v.baseModelId} (${v.versionId})`,
      group: 'selfdev_trained',
      modality: v.modality,
      source: 'ModelRegistry',
      inCode: true,
      installed: isVerifiedTrained,
      loaded: v.state === 'promoted',
      connected: v.state === 'promoted',
      trained: isVerifiedTrained,
      noteAr: `الحالة في السجل: ${v.state}${isVerifiedTrained ? ' · اجتاز التحقق الكامل' : ' · لم يجتز التحقق الكامل بعد'}.`,
    });
  }

  for (const vp of mediaRaw?.videoProviders ?? []) {
    modelsMatrix.push({
      id: vp.id,
      label: vp.displayName,
      group: 'media_video',
      modality: 'video',
      source: 'VideoProviderRegistry',
      inCode: true,
      installed: false,
      loaded: false,
      connected: vp.configured,
      trained: false,
      noteAr: vp.statusNoteAr,
    });
  }

  for (const comp of mediaRaw?.companions ?? []) {
    modelsMatrix.push({
      id: comp.id,
      label: comp.displayName,
      group: 'media_companion',
      modality: comp.kind === 'tts' ? 'audio' : comp.kind,
      source: 'VideoProviderRegistry',
      inCode: true,
      installed: false,
      loaded: false,
      connected: comp.configured,
      trained: false,
      noteAr: comp.noteAr,
    });
  }

  const missingApiPkgs = workerDir.packages
    .filter((p) => p.group === 'api' && !p.installed)
    .map((p) => p.name);
  const missingMlPkgs = workerDir.packages
    .filter((p) => p.group === 'ml' && !p.installed)
    .map((p) => p.name);

  // Compute honest issues list
  const issues: SelfDevIssueItem[] = [];
  if (gpu.status !== 'gpu_detected') {
    issues.push({
      severity: 'blocker',
      area: 'العتاد (GPU)',
      summaryAr: gpu.detailAr,
    });
  }
  if (!workerConnected) {
    issues.push({
      severity: 'blocker',
      area: 'عامل التدريب',
      summaryAr: probeReasonAr ?? 'لا يوجد عامل تدريب GPU خارجي متصل فعلياً.',
    });
  }
  if (!workerDir.exists) {
    issues.push({
      severity: 'blocker',
      area: 'ملفات العامل',
      summaryAr: 'مجلد droe-training-worker غير موجود في جذر المشروع.',
    });
  } else if (workerDir.missingFiles.length > 0) {
    issues.push({
      severity: 'warn',
      area: 'ملفات العامل',
      summaryAr: `تنقص ملفات في droe-training-worker: ${workerDir.missingFiles.join(', ')}.`,
    });
  }
  if (missingApiPkgs.length > 0) {
    issues.push({
      severity: 'warn',
      area: 'حزم Python API',
      summaryAr: `غير مثبّتة على هذه البيئة: ${missingApiPkgs.join(', ')}.`,
    });
  }
  if (missingMlPkgs.length > 0) {
    issues.push({
      severity: 'blocker',
      area: 'حزم التدريب (ML)',
      summaryAr: `غير مثبّتة على هذه البيئة: ${missingMlPkgs.join(', ')}.`,
    });
  }
  if (!sysStatus.artifactStore.durableExternal) {
    issues.push({
      severity: 'warn',
      area: 'التخزين الدائم',
      summaryAr:
        sysStatus.artifactStore.storeId === 'local-disk'
          ? 'تخزين الأوزان على القرص المحلي فقط؛ يلزم ربط تخزين سحابي دائم (R2/S3) قبل ترقية النماذج.'
          : 'مخزن الأوزان الخارجي غير مضبوط.',
    });
  }
  if (sysStatus.catalog.runnableVerifiedCount === 0) {
    issues.push({
      severity: 'warn',
      area: 'كتالوج النماذج',
      summaryAr: `يوجد ${sysStatus.catalog.totalCandidates} نموذجاً مرشحاً في الكود، لكن 0 منها مثبّت المراجعة وموثق الترخيص للتشغيل.`,
    });
  }
  if (datasets.length === 0) {
    issues.push({
      severity: 'warn',
      area: 'مجموعات البيانات',
      summaryAr: 'لا توجد مجموعات بيانات موثقة ومسجلة للتدريب بعد.',
    });
  }
  if (!workerDir.mediaBackendsImplemented) {
    issues.push({
      severity: 'info',
      area: 'تدريب الوسائط',
      summaryAr: 'خلفيات تدريب الصور والصوت والفيديو داخل العامل ما زالت منافذ غير منفّذة (503).',
    });
  }
  const configuredEvalCount = Object.values(sysStatus.evalExecutors).filter(
    (e) => e.configured
  ).length;
  if (configuredEvalCount === 0) {
    issues.push({
      severity: 'warn',
      area: 'مُنفّذات التقييم',
      summaryAr: 'لا يوجد أي مُنفّذ تقييم فعلي (Text/Image/Audio/Video) متصل لإجراء Cold Reload واختبار توليد حقيقي.',
    });
  }
  if (geminiOnly) {
    issues.push({
      severity: 'info',
      area: 'الاعتماد على Gemini',
      summaryAr: 'المزود الوحيد النشط حالياً في المحرك الأساسي هو Gemini.',
    });
  }
  for (const err of (telemetryRaw?.errors ?? []).slice(0, 5)) {
    issues.push({
      severity: 'warn',
      area: `خطأ خادم (${err.source})`,
      summaryAr: `${err.code}: ${err.messageAr}`,
    });
  }
  const normalizedIssues: SelfDevIssueItem[] = issues;

  // Compute concrete gaps to become independent from Gemini
  const geminiIndependenceGaps: string[] = [];
  const hasNonGeminiTextProvider = activeRealProviders.some(
    (p) => p.id !== 'gemini'
  );
  if (!hasNonGeminiTextProvider) {
    geminiIndependenceGaps.push(
      'مزود نصي مستقل مفتوح الأوزان متصل فعلياً (OpenWeightHttpProvider أو DroeCustomModelProvider).'
    );
  }
  if (!workerConnected) {
    geminiIndependenceGaps.push(
      'استضافة وتشغيل عامل التدريب droe-training-worker على خادم GPU خارجي وربطه بـ DROE عبر HTTPS/HMAC.'
    );
  }
  if (missingMlPkgs.length > 0 || gpu.status !== 'gpu_detected') {
    geminiIndependenceGaps.push(
      `بيئة GPU تحتوي على حزم التدريب (${missingMlPkgs.length > 0 ? missingMlPkgs.join(', ') : 'ML stack'}).`
    );
  }
  if (sysStatus.catalog.runnableVerifiedCount === 0) {
    geminiIndependenceGaps.push(
      'تثبيت رقم المراجعة (commit hash) والتحقق الرسمي من ترخيص نموذج نصي أساسي واحد على الأقل (مثل Qwen2.5-1.5B-Instruct).'
    );
  }
  if (datasets.length === 0) {
    geminiIndependenceGaps.push(
      'تجهيز مجموعة بيانات عربية/تطويرية نظيفة وموثقة الترخيص وخالية من مخرجات APIs مغلقة.'
    );
  }
  if (!sysStatus.artifactStore.durableExternal) {
    geminiIndependenceGaps.push(
      'ربط تخزين كائنات دائم (S3 أو Cloudflare R2) لحفظ الأوزان وCheckpoints خارج القرص المحلي.'
    );
  }
  const hasVerifiedTrainedText = versions.some(
    (v) =>
      v.modality === 'text' &&
      v.verificationProof.coldReloadVerified &&
      v.verificationProof.realGenerationTested
  );
  if (!hasVerifiedTrainedText) {
    geminiIndependenceGaps.push(
      'إتمام أول دورة تدريب حقيقية + اختبار Cold Reload من التخزين الدائم + توليد فعلي قبل ترقية أي نموذج.'
    );
  }
  const nonGeminiVideoConnected = (mediaRaw?.videoProviders ?? []).some(
    (vp) => vp.configured && !vp.id.includes('gemini')
  );
  if (!nonGeminiVideoConnected) {
    geminiIndependenceGaps.push(
      'ربط مزود فيديو مستقل (عبر DROE_MEDIA_VIDEO_ENDPOINT) وتنفيذ خلفيات تدريب الصور/الصوت/الفيديو.'
    );
  }
  const nonGeminiImageConnected = (mediaRaw?.companions ?? []).some(
    (c) => c.kind === 'image' && c.configured && !c.id.includes('gemini')
  );
  const nonGeminiAudioConnected = (mediaRaw?.companions ?? []).some(
    (c) => c.kind === 'tts' && c.configured && !c.id.includes('gemini')
  );
  if (!nonGeminiImageConnected || !nonGeminiAudioConnected) {
    geminiIndependenceGaps.push(
      'ربط نقاط اتصال مستقلة للصور والصوت (DROE_MEDIA_IMAGE_ENDPOINT / DROE_MEDIA_AUDIO_ENDPOINT) بدلاً من الاعتماد على Gemini.'
    );
  }

  return {
    capturedAt: new Date().toISOString(),
    readOnly: true,
    host: {
      platform: os.platform(),
      arch: os.arch(),
      nodeVersion: process.version,
      cpuModel: cpus[0]?.model?.trim() || 'Unknown CPU',
      cpuCores: cpus.length,
      totalRamGb,
      freeRamGb,
      usedRamGb,
      gpu,
      dataDirPath: deps.dataDir ? path.basename(deps.dataDir) : null,
      dataDirOk,
      dataDirNoteAr,
    },
    worker: {
      workerId: sysStatus.worker.workerId,
      mode: sysStatus.worker.mode,
      connected: workerConnected,
      gpuModel: sysStatus.worker.gpuModel,
      availableVramGb: sysStatus.worker.availableVramGb,
      supportsResume: sysStatus.worker.supportsResume,
      probeReasonAr,
      directory: workerDir,
    },
    storage: {
      storeId: sysStatus.artifactStore.storeId,
      durableExternal: sysStatus.artifactStore.durableExternal,
      noteAr: sysStatus.artifactStore.durableExternal
        ? `مخزن خارجي دائم (${sysStatus.artifactStore.storeId}).`
        : sysStatus.artifactStore.storeId === 'local-disk'
          ? 'تخزين محلي فقط على القرص (local-disk) — غير كافٍ كبديل دائم لترقية الأوزان.'
          : 'مخزن الأوزان غير مهيأ.',
    },
    mainEngine: {
      available: mainRaw !== null,
      connected: mainRaw?.connected ?? false,
      activeProvider: mainRaw?.activeProvider ?? null,
      activeModel: mainRaw?.activeModel ?? null,
      providers,
      configuredProvidersCount: activeRealProviders.length,
      geminiOnly,
    },
    media: {
      available: mediaRaw !== null,
      videoProviders: (mediaRaw?.videoProviders ?? []).map((vp) => ({
        id: vp.id,
        displayName: vp.displayName,
        configured: vp.configured,
        missingEnvVars: vp.missingEnvVars ?? [],
        statusNoteAr: vp.statusNoteAr,
      })),
      companions: (mediaRaw?.companions ?? []).map((c) => ({
        kind: c.kind,
        id: c.id,
        displayName: c.displayName,
        configured: c.configured,
        noteAr: c.noteAr,
      })),
      localTrainingMediaReady: workerDir.mediaBackendsImplemented,
    },
    catalog: {
      totalCandidates: sysStatus.catalog.totalCandidates,
      runnableVerifiedCount: sysStatus.catalog.runnableVerifiedCount,
      byModality,
      entries: catalogAll.map((c) => ({
        baseModelId: c.baseModelId,
        displayName: c.displayName,
        modality: c.modality,
        revision: c.revision,
        approxVramGb: c.approxVramGb,
        arabicSupport: c.arabicSupport,
        licenseSpdx: c.license.spdxId,
        licenseStatus: c.license.licenseStatus,
        runnable: runnableSet.has(c.baseModelId),
      })),
    },
    training: {
      projectsCount: projects.length,
      projects: projects.map((p) => ({
        projectId: p.projectId,
        name: p.name,
        modality: p.modality,
        method: p.method,
        status: p.status,
        baseModelId: p.baseModelId,
        datasetId: p.datasetId,
        activeJobId: p.activeJobId,
      })),
      datasetsCount: datasets.length,
      experimentsCount: experiments.length,
      experiments: experiments.slice(0, 15).map((e) => ({
        experimentId: e.experimentId,
        projectId: e.projectId,
        versionId: e.versionId,
        status: e.status,
        latestStep: e.latestStep,
        latestLoss: e.latestLoss,
        errorSummary: e.errorSummary,
      })),
      versionsCount: versions.length,
      versions: versions.map((v) => ({
        versionId: v.versionId,
        projectId: v.projectId,
        modality: v.modality,
        state: v.state,
        baseModelId: v.baseModelId,
        coldReloadVerified: v.verificationProof.coldReloadVerified,
        realGenerationTested: v.verificationProof.realGenerationTested,
      })),
      activePromoted: sysStatus.activePromoted,
      evalExecutorsConfigured: {
        text: sysStatus.evalExecutors.text.configured,
        image: sysStatus.evalExecutors.image.configured,
        audio: sysStatus.evalExecutors.audio.configured,
        video: sysStatus.evalExecutors.video.configured,
      },
      evalReportsCount: evalReports.length,
      agentProviderId: sysStatus.agentProvider.providerId,
      agentProviderAvailable: sysStatus.agentProvider.registeredProviders.some(
        (p) => p.id === sysStatus.agentProvider.providerId && p.available
      ),
    },
    modelsMatrix,
    projectMeta: {
      ...pkgMeta,
      selfDevEventsCount: recentEvents.length,
      recentSelfDevIssues,
      recentServerErrors: (telemetryRaw?.errors ?? []).slice(0, 10).map((e) => ({
        source: e.source,
        code: e.code,
        messageAr: e.messageAr,
        timestamp: e.timestamp,
      })),
    },
    issues: normalizedIssues,
    geminiIndependenceGaps,
  };
}
