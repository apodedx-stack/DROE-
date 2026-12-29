import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { DroeEngineError } from '../core/ErrorHandler.ts';
import {
  ASPECT_RATIO_PRESETS,
  type AssemblySettings,
  type FfprobeReport,
  type SystemMediaRuntimeInfo,
  type VerificationCheck,
  type VideoTransitionType,
} from './types.ts';

const execFileAsync = promisify(execFile);

export interface AssemblyClipInput {
  id: string;
  title: string;
  videoAbsPath: string;
  narrationAbsPath?: string;
  subtitleText?: string;
  transitionAfter: VideoTransitionType;
}

export interface SubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

export interface AssembleFinalVideoOptions {
  clips: AssemblyClipInput[];
  settings: AssemblySettings;
  workDir: string;
  outputMp4Path: string;
  outputSrtPath: string;
  outputAssPath: string;
  musicAbsPath?: string;
  signal?: AbortSignal;
  onProgress?: (stageLabelAr: string, progressPct: number) => void;
}

export interface AssembleFinalVideoResult {
  outputMp4Path: string;
  outputSrtPath: string;
  outputAssPath: string;
  sizeBytes: number;
  expectedDurationSec: number;
  probe: FfprobeReport;
  checks: VerificationCheck[];
  verified: boolean;
  assemblyLog: string[];
}

function runCommand(
  binary: string,
  args: string[],
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      signal: options.signal,
    });

    let stdout = '';
    let stderr = '';
    const MAX_LOG = 512 * 1024;

    const timer =
      options.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
            child.kill('SIGKILL');
            reject(new Error(`${binary} timed out after ${options.timeoutMs}ms`));
          }, options.timeoutMs)
        : null;

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_LOG) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_LOG) stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        const tail = stderr.trim().split('\n').slice(-8).join(' | ');
        reject(new Error(`${binary} exited with code ${code}: ${tail}`));
      }
    });
  });
}

function parseFrameRate(raw: string | undefined): number {
  if (!raw || typeof raw !== 'string') return 0;
  const parts = raw.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Math.round((num / den) * 100) / 100;
    }
  }
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function escapeFfmpegFilterPath(filePath: string): string {
  // Escape characters special to FFmpeg filtergraph option parsing
  return filePath
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

let cachedRuntimeInfo: { checkedAt: number; info: Omit<SystemMediaRuntimeInfo, 'dataDir' | 'storageDurabilityNoteAr'> } | null = null;

export async function getSystemMediaRuntimeInfo(
  dataDir: string
): Promise<SystemMediaRuntimeInfo> {
  const now = Date.now();
  if (!cachedRuntimeInfo || now - cachedRuntimeInfo.checkedAt > 60_000) {
    let ffmpegAvailable = false;
    let ffprobeAvailable = false;
    let ffmpegVersion: string | null = null;
    let availableArabicFonts: string[] = [];

    try {
      const res = await execFileAsync('ffmpeg', ['-version'], { timeout: 5000 });
      ffmpegAvailable = true;
      const firstLine = res.stdout.split('\n')[0] ?? '';
      ffmpegVersion = firstLine.trim() || null;
    } catch {
      ffmpegAvailable = false;
    }

    try {
      await execFileAsync('ffprobe', ['-version'], { timeout: 5000 });
      ffprobeAvailable = true;
    } catch {
      ffprobeAvailable = false;
    }

    try {
      const fontsRes = await execFileAsync('fc-list', [':lang=ar', 'family'], {
        timeout: 5000,
      });
      const unique = new Set<string>();
      for (const line of fontsRes.stdout.split('\n')) {
        const fam = line.split(',')[0]?.trim();
        if (fam) unique.add(fam);
      }
      availableArabicFonts = [...unique].sort();
    } catch {
      availableArabicFonts = [];
    }

    cachedRuntimeInfo = {
      checkedAt: now,
      info: {
        ffmpegAvailable,
        ffprobeAvailable,
        ffmpegVersion,
        arabicFontsAvailable: availableArabicFonts.length > 0,
        availableArabicFonts,
      },
    };
  }

  return {
    ...cachedRuntimeInfo.info,
    dataDir,
    storageDurabilityNoteAr:
      'تُحفظ المشاريع والمقاطع والمراجع على قرص الخادم (DROE_DATA_DIR/media-studio) وتبقى بعد إعادة تحميل الصفحة أو إعادة تشغيل الخادم.',
  };
}

export async function probeMediaFile(absPath: string): Promise<FfprobeReport> {
  if (!absPath || !fs.existsSync(absPath)) {
    return {
      ok: false,
      sizeBytes: 0,
      durationSec: 0,
      width: 0,
      height: 0,
      fps: 0,
      hasVideo: false,
      hasAudio: false,
      videoCodec: null,
      audioCodec: null,
      formatName: null,
      bitRate: null,
      error: 'الملف غير موجود على القرص.',
    };
  }

  let sizeBytes = 0;
  try {
    sizeBytes = fs.statSync(absPath).size;
  } catch {
    sizeBytes = 0;
  }

  if (sizeBytes <= 0) {
    return {
      ok: false,
      sizeBytes: 0,
      durationSec: 0,
      width: 0,
      height: 0,
      fps: 0,
      hasVideo: false,
      hasAudio: false,
      videoCodec: null,
      audioCodec: null,
      formatName: null,
      bitRate: null,
      error: 'حجم الملف صفر بايت.',
    };
  }

  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', absPath],
      { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 }
    );
    const data = JSON.parse(stdout) as {
      format?: { duration?: string; format_name?: string; bit_rate?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        r_frame_rate?: string;
        avg_frame_rate?: string;
        duration?: string;
      }>;
    };

    const streams = Array.isArray(data.streams) ? data.streams : [];
    const vStream = streams.find((s) => s.codec_type === 'video');
    const aStream = streams.find((s) => s.codec_type === 'audio');

    const rawDur =
      Number(data.format?.duration) ||
      Number(vStream?.duration) ||
      Number(aStream?.duration) ||
      0;

    return {
      ok: Boolean(vStream || aStream) && Number.isFinite(rawDur) && rawDur > 0,
      sizeBytes,
      durationSec: Number.isFinite(rawDur) ? Math.round(rawDur * 1000) / 1000 : 0,
      width: Number(vStream?.width ?? 0) || 0,
      height: Number(vStream?.height ?? 0) || 0,
      fps: parseFrameRate(vStream?.avg_frame_rate || vStream?.r_frame_rate),
      hasVideo: Boolean(vStream),
      hasAudio: Boolean(aStream),
      videoCodec: vStream?.codec_name ?? null,
      audioCodec: aStream?.codec_name ?? null,
      formatName: data.format?.format_name ?? null,
      bitRate: Number(data.format?.bit_rate) || null,
    };
  } catch (error) {
    return {
      ok: false,
      sizeBytes,
      durationSec: 0,
      width: 0,
      height: 0,
      fps: 0,
      hasVideo: false,
      hasAudio: false,
      videoCodec: null,
      audioCodec: null,
      formatName: null,
      bitRate: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function extractFrameFromVideo(
  videoAbsPath: string,
  outPngAbsPath: string,
  position: 'first' | 'last',
  signal?: AbortSignal
): Promise<boolean> {
  fs.mkdirSync(path.dirname(outPngAbsPath), { recursive: true, mode: 0o700 });
  const args =
    position === 'first'
      ? ['-y', '-i', videoAbsPath, '-frames:v', '1', '-q:v', '2', outPngAbsPath]
      : ['-y', '-sseof', '-0.15', '-i', videoAbsPath, '-update', '1', '-frames:v', '1', '-q:v', '2', outPngAbsPath];
  try {
    await runCommand('ffmpeg', args, { timeoutMs: 30_000, signal });
    return fs.existsSync(outPngAbsPath) && fs.statSync(outPngAbsPath).size > 0;
  } catch {
    // Fallback for very short clips when -sseof fails
    if (position === 'last') {
      try {
        await runCommand(
          'ffmpeg',
          ['-y', '-i', videoAbsPath, '-frames:v', '1', '-q:v', '2', outPngAbsPath],
          { timeoutMs: 30_000, signal }
        );
        return fs.existsSync(outPngAbsPath) && fs.statSync(outPngAbsPath).size > 0;
      } catch {
        return false;
      }
    }
    return false;
  }
}

function formatSrtTimestamp(sec: number): string {
  const safe = Math.max(0, sec);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(Math.min(999, ms), 3)}`;
}

function formatAssTimestamp(sec: number): string {
  const safe = Math.max(0, sec);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  const cs = Math.round((safe - Math.floor(safe)) * 100);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${h}:${pad(m)}:${pad(s)}.${pad(Math.min(99, cs))}`;
}

export function buildSrtSubtitles(cues: SubtitleCue[]): string {
  const valid = cues.filter((c) => c.text.trim().length > 0 && c.endSec > c.startSec);
  if (valid.length === 0) return '';
  return valid
    .map(
      (cue, idx) =>
        `${idx + 1}\n${formatSrtTimestamp(cue.startSec)} --> ${formatSrtTimestamp(cue.endSec)}\n${cue.text.trim()}\n`
    )
    .join('\n');
}

export function buildArabicAssSubtitles(
  cues: SubtitleCue[],
  width: number,
  height: number,
  settings: Pick<AssemblySettings, 'subtitleFontSize' | 'subtitleMarginBottomPct'>,
  fontFamily = 'Noto Sans Arabic'
): string {
  const valid = cues.filter((c) => c.text.trim().length > 0 && c.endSec > c.startSec);
  const marginV = Math.max(
    24,
    Math.round((height * Math.max(5, Math.min(40, settings.subtitleMarginBottomPct || 16))) / 100)
  );
  const marginLR = Math.max(24, Math.round(width * 0.06));
  const scaleFactor = Math.min(width, height) / 1080;
  const fontSize = Math.max(22, Math.round((settings.subtitleFontSize || 48) * Math.max(0.65, scaleFactor)));

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${fontFamily},${fontSize},&H00FFFFFF,&H0000FFFF,&H0010141C,&H99080A0F,-1,0,0,0,100,100,0,0,1,3,1,2,${marginLR},${marginLR},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].join('\n');

  const lines = valid.map((cue) => {
    const cleanText = cue.text
      .trim()
      .replace(/\{/g, '(')
      .replace(/\}/g, ')')
      .replace(/\r?\n/g, '\\N');
    // Wrap with Unicode RLE/PDF markers so mixed Arabic+Latin lines render in proper RTL order
    const rtlText = `\u202B${cleanText}\u202C`;
    return `Dialogue: 0,${formatAssTimestamp(cue.startSec)},${formatAssTimestamp(cue.endSec)},Default,,0,0,0,,${rtlText}`;
  });

  return `${header}\n${lines.join('\n')}\n`;
}

function mapTransitionToXfade(transition: VideoTransitionType): string | null {
  switch (transition) {
    case 'cut':
      return null;
    case 'fade':
      return 'fade';
    case 'dissolve':
      return 'dissolve';
    case 'fadewhite':
      return 'fadewhite';
    case 'slideleft':
      return 'slideleft';
    default:
      return 'fade';
  }
}

export async function verifyFinalOutput(input: {
  outputPath: string;
  expectedDurationSec: number;
  expectedWidth: number;
  expectedHeight: number;
  expectAudio: boolean;
}): Promise<{ probe: FfprobeReport; checks: VerificationCheck[]; verified: boolean }> {
  const probe = await probeMediaFile(input.outputPath);
  const checks: VerificationCheck[] = [];

  checks.push({
    name: 'file_exists_nonzero',
    ok: probe.sizeBytes > 0,
    detailAr:
      probe.sizeBytes > 0
        ? `حجم الملف النهائي: ${(probe.sizeBytes / (1024 * 1024)).toFixed(2)} MB`
        : 'ملف الفيديو النهائي مفقود أو فارغ (0 بايت).',
  });

  checks.push({
    name: 'valid_video_stream',
    ok: probe.ok && probe.hasVideo,
    detailAr: probe.hasVideo
      ? `مسار الفيديو سليم (${probe.videoCodec ?? 'unknown'} · ${probe.fps}fps)`
      : `مسار الفيديو غير صالح: ${probe.error ?? 'لا يوجد stream فيديو'}`,
  });

  const dimsOk =
    probe.width === input.expectedWidth && probe.height === input.expectedHeight;
  checks.push({
    name: 'expected_dimensions',
    ok: dimsOk,
    detailAr: dimsOk
      ? `الأبعاد مطابقة تماماً: ${probe.width}×${probe.height}`
      : `الأبعاد الفعلية (${probe.width}×${probe.height}) لا تطابق المطلوبة (${input.expectedWidth}×${input.expectedHeight}).`,
  });

  const toleranceSec = Math.max(1.0, input.expectedDurationSec * 0.08);
  const durDiff = Math.abs(probe.durationSec - input.expectedDurationSec);
  const durOk = probe.durationSec > 0 && durDiff <= toleranceSec;
  checks.push({
    name: 'duration_within_tolerance',
    ok: durOk,
    detailAr: durOk
      ? `المدة الفعلية: ${probe.durationSec.toFixed(2)}ث (المتوقعة: ${input.expectedDurationSec.toFixed(2)}ث)`
      : `المدة الفعلية (${probe.durationSec.toFixed(2)}ث) خارج هامش التسامح للمتوقعة (${input.expectedDurationSec.toFixed(2)}ث ± ${toleranceSec.toFixed(2)}ث).`,
  });

  if (input.expectAudio) {
    checks.push({
      name: 'audio_stream_present',
      ok: probe.hasAudio,
      detailAr: probe.hasAudio
        ? `مسار الصوت مدمج وسليم (${probe.audioCodec ?? 'unknown'})`
        : 'لم يُعثر على مسار صوتي في الملف النهائي رغم تفعيل الصوت.',
    });
  }

  const verified = checks.every((c) => c.ok);
  return { probe, checks, verified };
}

/**
 * Full real FFmpeg assembly pipeline:
 * 1. Probe every input clip
 * 2. Normalize resolution/aspect/fps/audio (silent fallback when clip lacks audio)
 * 3. Concatenate with real xfade/acrossfade transitions (or frame-accurate cut)
 * 4. Mix per-clip narration tracks at exact timeline offsets
 * 5. Mix optional looping background music with sidechain ducking + loudnorm
 * 6. Burn optional Arabic RTL .ass subtitles via libass
 * 7. Verify output strictly via ffprobe
 */
export async function assembleFinalVideo(
  options: AssembleFinalVideoOptions
): Promise<AssembleFinalVideoResult> {
  const { clips, settings, workDir, outputMp4Path, outputSrtPath, outputAssPath, musicAbsPath, signal, onProgress } =
    options;
  const assemblyLog: string[] = [];

  if (clips.length === 0) {
    throw new DroeEngineError({
      code: 'INVALID_INPUT',
      messageAr: 'لا توجد مقاطع جاهزة لتجميع الفيديو النهائي.',
      messageEn: 'No clips supplied for assembly.',
      retryable: false,
    });
  }

  const runtime = await getSystemMediaRuntimeInfo(workDir);
  if (!runtime.ffmpegAvailable || !runtime.ffprobeAvailable) {
    throw new DroeEngineError({
      code: 'PROVIDER_UNAVAILABLE',
      messageAr: 'أداة FFmpeg أو FFprobe غير متوفرة على الخادم لإتمام التجميع الفعلي.',
      messageEn: 'FFmpeg or FFprobe is unavailable on the server.',
      retryable: false,
    });
  }

  fs.mkdirSync(workDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(outputMp4Path), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(outputSrtPath), { recursive: true, mode: 0o700 });

  const preset = ASPECT_RATIO_PRESETS[settings.aspectRatio][settings.resolutionTier];
  const width = preset.width;
  const height = preset.height;
  const fps = settings.fps || 30;
  const clipVolume = Math.max(0, Math.min(2, settings.clipAudioVolume));
  const narrationVolume = Math.max(0, Math.min(2, settings.narrationVolume));
  const musicVolume = Math.max(0, Math.min(2, settings.musicVolume));

  const tempFiles: string[] = [];
  const cleanup = () => {
    for (const f of tempFiles) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        // Best-effort cleanup
      }
    }
  };

  try {
    // 1. Probe & validate all input clips
    onProgress?.('جارٍ فحص سلامة جميع المقاطع عبر ffprobe...', 8);
    const probedClips: Array<AssemblyClipInput & { probe: FfprobeReport }> = [];
    for (const clip of clips) {
      const probe = await probeMediaFile(clip.videoAbsPath);
      if (!probe.ok || !probe.hasVideo || probe.durationSec <= 0.1) {
        throw new DroeEngineError({
          code: 'INVALID_INPUT',
          messageAr: `المقطع «${clip.title}» تالف أو مفقود أو لا يحتوي فيديو صالحاً (${probe.error ?? 'خطأ ffprobe'}).`,
          messageEn: `Clip ${clip.id} failed ffprobe check: ${probe.error ?? 'invalid video'}`,
          retryable: false,
        });
      }
      probedClips.push({ ...clip, probe });
      assemblyLog.push(
        `probed ${clip.id}: ${probe.width}x${probe.height} ${probe.durationSec.toFixed(2)}s audio=${probe.hasAudio}`
      );
    }

    // 2. Normalize every clip to exact dimensions, fps, yuv420p, and 48kHz stereo pcm/aac
    const normPaths: string[] = [];
    const normDurations: number[] = [];

    const vfFilter =
      settings.fitMode === 'contain'
        ? `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=${fps},format=yuv420p`
        : `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1,fps=${fps},format=yuv420p`;

    for (let i = 0; i < probedClips.length; i++) {
      const clip = probedClips[i]!;
      const pct = 12 + Math.round(((i + 1) / probedClips.length) * 30);
      onProgress?.(`جارٍ توحيد الأبعاد والصوت للمقطع ${i + 1}/${probedClips.length}...`, pct);

      const normOut = path.join(workDir, `norm_${i}.mp4`);
      tempFiles.push(normOut);

      const args: string[] = ['-y', '-i', clip.videoAbsPath];
      const keepClipAudio = settings.includeClipAudio && clip.probe.hasAudio;

      if (keepClipAudio) {
        args.push(
          '-vf',
          vfFilter,
          '-af',
          `aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${clipVolume.toFixed(2)}`,
          '-map',
          '0:v:0',
          '-map',
          '0:a:0'
        );
      } else {
        args.push(
          '-f',
          'lavfi',
          '-i',
          'anullsrc=channel_layout=stereo:sample_rate=48000',
          '-vf',
          vfFilter,
          '-map',
          '0:v:0',
          '-map',
          '1:a:0',
          '-shortest'
        );
      }

      args.push(
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '18',
        '-r',
        String(fps),
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-movflags',
        '+faststart',
        normOut
      );

      await runCommand('ffmpeg', args, { timeoutMs: 180_000, signal });
      const normProbe = await probeMediaFile(normOut);
      if (!normProbe.ok || !normProbe.hasVideo) {
        throw new DroeEngineError({
          code: 'INTERNAL_ERROR',
          messageAr: `فشل توحيد أبعاد المقطع «${clip.title}».`,
          messageEn: `Normalization failed for clip ${clip.id}`,
          retryable: true,
        });
      }
      normPaths.push(normOut);
      normDurations.push(normProbe.durationSec);
    }

    // 3. Calculate exact clip start offsets & stitch with real transitions (xfade/acrossfade or concat cut)
    onProgress?.('جارٍ دمج المقاطع والانتقالات البصرية والصوتية...', 48);
    const clipStartOffsets: number[] = [0];
    const effectiveTransitions: Array<{ xfade: string | null; durationSec: number }> = [];

    for (let i = 0; i < probedClips.length - 1; i++) {
      const requestedType = probedClips[i]!.transitionAfter;
      const xfadeName = mapTransitionToXfade(requestedType);
      const maxAllowedDur = Math.min(
        normDurations[i]! * 0.4,
        normDurations[i + 1]! * 0.4,
        1.5
      );
      const trDur =
        xfadeName && settings.transitionDurationSec > 0.05
          ? Math.max(0.1, Math.min(settings.transitionDurationSec, maxAllowedDur))
          : 0;
      effectiveTransitions.push({
        xfade: trDur > 0 ? xfadeName : null,
        durationSec: trDur > 0 ? trDur : 0,
      });
      const prevStart = clipStartOffsets[i]!;
      const nextStart = prevStart + normDurations[i]! - (trDur > 0 ? trDur : 0);
      clipStartOffsets.push(Math.max(0, Math.round(nextStart * 1000) / 1000));
    }

    const totalExpectedDuration =
      clipStartOffsets[clipStartOffsets.length - 1]! +
      normDurations[normDurations.length - 1]!;

    // Build stitched timeline video
    let stitchedPath = normPaths[0]!;
    if (normPaths.length > 1) {
      stitchedPath = path.join(workDir, 'stitched.mp4');
      tempFiles.push(stitchedPath);

      const inputArgs: string[] = [];
      for (const p of normPaths) {
        inputArgs.push('-i', p);
      }

      const filterSteps: string[] = [];
      let prevV = '[0:v]';
      let prevA = '[0:a]';
      let runningDuration = normDurations[0]!;

      for (let i = 1; i < normPaths.length; i++) {
        const tr = effectiveTransitions[i - 1]!;
        const outV = i === normPaths.length - 1 ? '[vout]' : `[v${i}]`;
        const outA = i === normPaths.length - 1 ? '[aout]' : `[a${i}]`;

        if (tr.xfade && tr.durationSec > 0) {
          const offset = Math.max(0, runningDuration - tr.durationSec);
          filterSteps.push(
            `${prevV}[${i}:v]xfade=transition=${tr.xfade}:duration=${tr.durationSec.toFixed(3)}:offset=${offset.toFixed(3)}${outV}`
          );
          filterSteps.push(
            `${prevA}[${i}:a]acrossfade=d=${tr.durationSec.toFixed(3)}:c1=tri:c2=tri${outA}`
          );
          runningDuration = runningDuration + normDurations[i]! - tr.durationSec;
        } else {
          filterSteps.push(`${prevV}${prevA}[${i}:v][${i}:a]concat=n=2:v=1:a=1${outV}${outA}`);
          runningDuration = runningDuration + normDurations[i]!;
        }
        prevV = outV;
        prevA = outA;
      }

      await runCommand(
        'ffmpeg',
        [
          '-y',
          ...inputArgs,
          '-filter_complex',
          filterSteps.join(';'),
          '-map',
          '[vout]',
          '-map',
          '[aout]',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '19',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-ar',
          '48000',
          '-ac',
          '2',
          stitchedPath,
        ],
        { timeoutMs: 300_000, signal }
      );
      assemblyLog.push(
        `stitched ${normPaths.length} clips -> expected ${totalExpectedDuration.toFixed(2)}s`
      );
    }

    // 4. Build narration track & SRT/ASS subtitles
    onProgress?.('جارٍ تجهيز التعليق الصوتي والترجمة العربية...', 68);
    const narrationEntries: Array<{ absPath: string; startSec: number; durationSec: number }> = [];
    const subtitleCues: SubtitleCue[] = [];

    for (let i = 0; i < probedClips.length; i++) {
      const clip = probedClips[i]!;
      const startSec = clipStartOffsets[i]!;
      const clipDur = normDurations[i]!;

      let cueEnd = startSec + clipDur;
      if (clip.narrationAbsPath && fs.existsSync(clip.narrationAbsPath)) {
        const narrProbe = await probeMediaFile(clip.narrationAbsPath);
        if (narrProbe.ok && narrProbe.hasAudio) {
          narrationEntries.push({
            absPath: clip.narrationAbsPath,
            startSec,
            durationSec: narrProbe.durationSec,
          });
          cueEnd = Math.min(totalExpectedDuration, startSec + Math.max(1.5, narrProbe.durationSec));
        }
      }

      if (clip.subtitleText && clip.subtitleText.trim()) {
        subtitleCues.push({
          startSec,
          endSec: Math.max(startSec + 0.5, cueEnd - 0.1),
          text: clip.subtitleText.trim(),
        });
      }
    }

    const srtContent = buildSrtSubtitles(subtitleCues);
    fs.writeFileSync(outputSrtPath, srtContent, 'utf8');

    const chosenArabicFont =
      runtime.availableArabicFonts.find((f) => /Noto Sans Arabic/i.test(f)) ||
      runtime.availableArabicFonts.find((f) => /Noto Kufi Arabic/i.test(f)) ||
      runtime.availableArabicFonts[0] ||
      'DejaVu Sans';

    const assContent = buildArabicAssSubtitles(
      subtitleCues,
      width,
      height,
      settings,
      chosenArabicFont
    );
    fs.writeFileSync(outputAssPath, assContent, 'utf8');

    // 5. Mix narration + optional music (with ducking + loudnorm) + burn optional Arabic ASS subtitles
    onProgress?.('جارٍ دمج الموسيقى وخفضها تلقائياً وحرق الترجمة العربية...', 82);
    const hasMusic = Boolean(musicAbsPath && fs.existsSync(musicAbsPath));
    const hasNarration = narrationEntries.length > 0;
    const burnSubs = settings.burnSubtitles && subtitleCues.length > 0 && runtime.arabicFontsAvailable;

    const finalArgs: string[] = ['-y', '-i', stitchedPath];
    let nextInputIdx = 1;

    const narrationInputIndexes: Array<{ idx: number; startMs: number }> = [];
    for (const narr of narrationEntries) {
      finalArgs.push('-i', narr.absPath);
      narrationInputIndexes.push({
        idx: nextInputIdx,
        startMs: Math.max(0, Math.round(narr.startSec * 1000)),
      });
      nextInputIdx += 1;
    }

    let musicInputIdx = -1;
    if (hasMusic && musicAbsPath) {
      finalArgs.push('-stream_loop', '-1', '-i', musicAbsPath);
      musicInputIdx = nextInputIdx;
      nextInputIdx += 1;
    }

    const filterComplexParts: string[] = [];

    // Video branch
    let finalVLabel = '0:v:0';
    if (burnSubs) {
      filterComplexParts.push(
        `[0:v]ass='${escapeFfmpegFilterPath(outputAssPath)}'[vfinal]`
      );
      finalVLabel = '[vfinal]';
      assemblyLog.push(`burning Arabic subtitles with font=${chosenArabicFont}`);
    }

    // Audio branch
    let narrBusLabel: string | null = null;
    if (hasNarration) {
      const delayedLabels: string[] = [];
      for (let i = 0; i < narrationInputIndexes.length; i++) {
        const entry = narrationInputIndexes[i]!;
        const lbl = `[narr_${i}]`;
        filterComplexParts.push(
          `[${entry.idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${narrationVolume.toFixed(2)},adelay=${entry.startMs}|${entry.startMs}${lbl}`
        );
        delayedLabels.push(lbl);
      }
      if (delayedLabels.length === 1) {
        narrBusLabel = delayedLabels[0]!;
      } else {
        filterComplexParts.push(
          `${delayedLabels.join('')}amix=inputs=${delayedLabels.length}:normalize=0:dropout_transition=0[narr_bus]`
        );
        narrBusLabel = '[narr_bus]';
      }
    }

    let musicBusLabel: string | null = null;
    if (musicInputIdx !== -1) {
      const fadeOutStart = Math.max(0, totalExpectedDuration - 1.5);
      filterComplexParts.push(
        `[${musicInputIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${totalExpectedDuration.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=1.0,afade=t=out:st=${fadeOutStart.toFixed(3)}:d=1.5,volume=${musicVolume.toFixed(2)}[music_raw]`
      );
      if (settings.enableDucking && narrBusLabel) {
        filterComplexParts.push(`${narrBusLabel}asplit=2[narr_mix][narr_sc]`);
        filterComplexParts.push(
          `[music_raw][narr_sc]sidechaincompress=threshold=0.05:ratio=6:attack=25:release=300[music_ducked]`
        );
        narrBusLabel = '[narr_mix]';
        musicBusLabel = '[music_ducked]';
        assemblyLog.push('applied sidechaincompress ducking under narration');
      } else {
        musicBusLabel = '[music_raw]';
      }
    }

    const mixInputs: string[] = ['[0:a]'];
    if (narrBusLabel) mixInputs.push(narrBusLabel);
    if (musicBusLabel) mixInputs.push(musicBusLabel);

    let finalALabel = '0:a:0';
    if (mixInputs.length > 1) {
      filterComplexParts.push(
        `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:normalize=0[mixed_a]`
      );
      finalALabel = '[mixed_a]';
    }

    if (settings.normalizeLoudness) {
      const src = finalALabel.startsWith('[') ? finalALabel : `[${finalALabel}]`;
      filterComplexParts.push(`${src}loudnorm=I=-16:TP=-1.5:LRA=11[anorm]`);
      finalALabel = '[anorm]';
      assemblyLog.push('applied loudnorm I=-16 TP=-1.5');
    }

    if (filterComplexParts.length > 0) {
      finalArgs.push('-filter_complex', filterComplexParts.join(';'));
    }

    finalArgs.push(
      '-map',
      finalVLabel,
      '-map',
      finalALabel,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-t',
      totalExpectedDuration.toFixed(3),
      '-movflags',
      '+faststart',
      outputMp4Path
    );

    await runCommand('ffmpeg', finalArgs, { timeoutMs: 420_000, signal });

    // 6. Strict mandatory ffprobe verification gate
    onProgress?.('جارٍ التحقق النهائي الإلزامي عبر ffprobe...', 94);
    const expectAudio =
      settings.includeClipAudio || hasNarration || hasMusic;
    const verification = await verifyFinalOutput({
      outputPath: outputMp4Path,
      expectedDurationSec: totalExpectedDuration,
      expectedWidth: width,
      expectedHeight: height,
      expectAudio,
    });

    assemblyLog.push(
      `verification: verified=${verification.verified} size=${verification.probe.sizeBytes} dur=${verification.probe.durationSec}s ${verification.probe.width}x${verification.probe.height}`
    );

    onProgress?.(
      verification.verified
        ? 'اكتمل التجميع والتحقق النهائي بنجاح.'
        : 'انتهى التجميع لكن فشل أحد فحوص التحقق النهائي.',
      100
    );

    return {
      outputMp4Path,
      outputSrtPath,
      outputAssPath,
      sizeBytes: verification.probe.sizeBytes,
      expectedDurationSec: Math.round(totalExpectedDuration * 1000) / 1000,
      probe: verification.probe,
      checks: verification.checks,
      verified: verification.verified,
      assemblyLog,
    };
  } finally {
    cleanup();
  }
}
