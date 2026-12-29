import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import { writeFileAtomic } from '../server/dataDir.ts';
import type {
  AssemblySettings,
  ProductionProject,
  ProjectScopeMode,
  StoryBible,
} from './types.ts';

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{3,80}$/;

export function assertSafeMediaId(id: string, label = 'identifier'): string {
  const clean = id.trim();
  if (!SAFE_ID_REGEX.test(clean) || clean.includes('..')) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: `معرّف غير صالح (${label}).`,
      messageEn: `Invalid ${label}.`,
      retryable: false,
    });
  }
  return clean;
}

export function createDefaultStoryBible(): StoryBible {
  return {
    synopsis: '',
    visualStyle: 'تصوير سينمائي واقعي بإضاءة طبيعية متماسكة',
    colorPalette: '',
    cinematography: 'لقطات متوسطة وقريبة مع حركة كاميرا سلسة ومستقرة',
    lightingStyle: 'إضاءة دافئة متوازنة مع تباين لطيف',
    audioDirection: 'تعليق صوتي واضح مع موسيقى خلفية خفيفة متناسقة مع المزاج',
    narrationLanguage: 'العربية',
    narrationVoice: 'Kore',
    musicMood: '',
    timelineNotes: '',
    characters: [],
    locations: [],
    globalReferenceAssetIds: [],
    updatedAt: Date.now(),
  };
}

export function createDefaultAssemblySettings(): AssemblySettings {
  return {
    aspectRatio: '9:16',
    resolutionTier: '1080p',
    fitMode: 'cover',
    fps: 30,
    defaultTransition: 'fade',
    transitionDurationSec: 0.4,
    includeClipAudio: true,
    clipAudioVolume: 0.35,
    narrationVolume: 1.0,
    musicVolume: 0.2,
    enableDucking: true,
    normalizeLoudness: true,
    burnSubtitles: true,
    subtitleFontSize: 48,
    subtitleMarginBottomPct: 16,
  };
}

export function createNewProductionProject(input: {
  title: string;
  storyPrompt?: string;
  targetDurationSec?: number;
  providerId?: string;
  userId?: string;
  mode?: ProjectScopeMode;
  storyBible?: Partial<StoryBible>;
  assembly?: Partial<AssemblySettings>;
}): ProductionProject {
  const now = Date.now();
  const id = `vid_${now}_${crypto.randomBytes(4).toString('hex')}`;
  const targetDurationSec =
    typeof input.targetDurationSec === 'number' &&
    Number.isFinite(input.targetDurationSec) &&
    input.targetDurationSec >= 3
      ? Math.round(input.targetDurationSec)
      : 60;

  return {
    id,
    userId: (input.userId ?? '').trim() || 'local-user',
    mode: input.mode === 'developer' ? 'developer' : 'default',
    title: input.title.trim() || 'مشروع فيديو طويل',
    storyPrompt: (input.storyPrompt ?? '').trim(),
    targetDurationSec,
    providerId: (input.providerId ?? '').trim() || 'auto',
    status: 'draft',
    storyBible: {
      ...createDefaultStoryBible(),
      ...input.storyBible,
      updatedAt: now,
    },
    references: [],
    clips: [],
    assembly: {
      ...createDefaultAssemblySettings(),
      ...input.assembly,
    },
    job: {
      active: false,
      kind: 'idle',
      stageLabelAr: 'جاهز',
      completedCount: 0,
      totalCount: 0,
      progressPct: 0,
      updatedAt: now,
    },
    createdAt: now,
    updatedAt: now,
  };
}

export class MediaProjectStore {
  public readonly baseDir: string;

  constructor(dataDir: string) {
    this.baseDir = path.resolve(dataDir, 'media-studio');
    fs.mkdirSync(this.baseDir, { recursive: true, mode: 0o700 });
    this.recoverInterruptedProjects();
  }

  public getProjectDir(projectId: string): string {
    const safeId = assertSafeMediaId(projectId, 'projectId');
    const resolved = path.resolve(this.baseDir, safeId);
    if (!resolved.startsWith(this.baseDir + path.sep)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'مسار المشروع خارج المجلد المسموح به.',
        messageEn: 'Project path escaped media-studio directory.',
        retryable: false,
      });
    }
    return resolved;
  }

  public resolveProjectFilePath(projectId: string, relPath: string): string {
    const projectDir = this.getProjectDir(projectId);
    const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanRel || cleanRel.includes('..') || cleanRel.includes('\0')) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'مسار الملف داخل المشروع غير صالح.',
        messageEn: 'Invalid relative file path inside project.',
        retryable: false,
      });
    }
    const resolved = path.resolve(projectDir, cleanRel);
    if (!resolved.startsWith(projectDir + path.sep)) {
      throw new DroeEngineError({
        code: 'INVALID_INPUT',
        messageAr: 'تم رفض محاولة الوصول خارج مجلد المشروع.',
        messageEn: 'Attempted path traversal outside project directory.',
        retryable: false,
      });
    }
    return resolved;
  }

  public ensureProjectSubdirs(projectId: string): string {
    const projectDir = this.getProjectDir(projectId);
    for (const sub of ['refs', 'clips', 'frames', 'audio', 'subtitles', 'final', 'tmp']) {
      fs.mkdirSync(path.join(projectDir, sub), { recursive: true, mode: 0o700 });
    }
    return projectDir;
  }

  public saveProject(project: ProductionProject): ProductionProject {
    const dir = this.ensureProjectSubdirs(project.id);
    const stamped: ProductionProject = {
      ...project,
      updatedAt: Date.now(),
    };
    writeFileAtomic(path.join(dir, 'manifest.json'), JSON.stringify(stamped, null, 2));
    return stamped;
  }

  public getProject(
    projectId: string,
    scope?: { userId?: string; mode?: ProjectScopeMode }
  ): ProductionProject | null {
    let dir: string;
    try {
      dir = this.getProjectDir(projectId);
    } catch {
      return null;
    }
    const manifestPath = path.join(dir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) return null;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(manifestPath, 'utf8')
      ) as ProductionProject;
      if (scope?.mode && parsed.mode !== scope.mode) return null;
      if (scope?.userId && parsed.userId !== scope.userId) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  public listProjects(scope?: {
    userId?: string;
    mode?: ProjectScopeMode;
  }): ProductionProject[] {
    if (!fs.existsSync(this.baseDir)) return [];
    const entries = fs.readdirSync(this.baseDir, { withFileTypes: true });
    const items: ProductionProject[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!SAFE_ID_REGEX.test(entry.name)) continue;
      const project = this.getProject(entry.name, scope);
      if (project) items.push(project);
    }
    return items.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  public deleteProject(
    projectId: string,
    scope?: { userId?: string; mode?: ProjectScopeMode }
  ): boolean {
    const existing = this.getProject(projectId, scope);
    if (!existing) return false;
    const dir = this.getProjectDir(projectId);
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  }

  public writeBinaryFile(
    projectId: string,
    relPath: string,
    data: Buffer
  ): { absPath: string; relPath: string; sizeBytes: number } {
    this.ensureProjectSubdirs(projectId);
    const absPath = this.resolveProjectFilePath(projectId, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true, mode: 0o700 });
    const tmpPath = `${absPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmpPath, data, { mode: 0o600 });
      fs.renameSync(tmpPath, absPath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
    return {
      absPath,
      relPath: relPath.replace(/\\/g, '/').replace(/^\/+/, ''),
      sizeBytes: data.length,
    };
  }

  public readBinaryFile(projectId: string, relPath: string): Buffer | null {
    try {
      const absPath = this.resolveProjectFilePath(projectId, relPath);
      if (!fs.existsSync(absPath)) return null;
      return fs.readFileSync(absPath);
    } catch {
      return null;
    }
  }

  public fileExists(projectId: string, relPath: string | undefined): boolean {
    if (!relPath) return false;
    try {
      const absPath = this.resolveProjectFilePath(projectId, relPath);
      return fs.existsSync(absPath) && fs.statSync(absPath).isFile();
    } catch {
      return false;
    }
  }

  public recoverInterruptedProjects(): number {
    let recovered = 0;
    const all = this.listProjects();
    for (const project of all) {
      let dirty = false;
      const nextClips = project.clips.map((clip) => {
        if (
          clip.status === 'generating' ||
          clip.status === 'downloading' ||
          clip.status === 'verifying' ||
          clip.status === 'queued'
        ) {
          dirty = true;
          return {
            ...clip,
            status: 'interrupted' as const,
            errorAr: 'توقفت المعالجة بسبب إعادة تشغيل الخادم. يمكنك إعادة المحاولة أو الاستكمال.',
            updatedAt: Date.now(),
          };
        }
        return clip;
      });

      const wasRunning =
        project.job.active ||
        project.status === 'generating' ||
        project.status === 'assembling' ||
        project.status === 'verifying';

      if (dirty || wasRunning) {
        this.saveProject({
          ...project,
          status: wasRunning ? 'interrupted' : project.status,
          clips: nextClips,
          job: {
            ...project.job,
            active: false,
            kind: 'idle',
            stageLabelAr: 'متوقف — قابل للاستكمال',
            updatedAt: Date.now(),
          },
        });
        recovered += 1;
      }
    }
    return recovered;
  }
}
