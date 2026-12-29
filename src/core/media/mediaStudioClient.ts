import type { NavigationScope } from '../navigation/navigationEngine';

export type VideoAspectRatio = '9:16' | '4:5' | '1:1' | '16:9';
export type VideoResolutionTier = '720p' | '1080p';
export type VideoTransitionType =
  | 'cut'
  | 'fade'
  | 'dissolve'
  | 'fadewhite'
  | 'slideleft';
export type ClipContinuityMode =
  | 'none'
  | 'ref_images'
  | 'start_frame'
  | 'start_end_frames'
  | 'extend';
export type ClipStatus =
  | 'planned'
  | 'queued'
  | 'generating'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'failed'
  | 'stale'
  | 'interrupted';

export interface ProviderCapabilities {
  id: string;
  displayName: string;
  configured: boolean;
  requiresPaidKey?: boolean;
  minClipDurationSec: number;
  maxClipDurationSec: number;
  durationStepSec: number;
  supportedAspectRatios: VideoAspectRatio[];
  supportedResolutions: string[];
  supportsReferenceImages: boolean;
  maxReferenceImages: number;
  supportsStartFrame: boolean;
  supportsEndFrame: boolean;
  supportsVideoExtension: boolean;
  maxExtensionClipSec: number;
  maxExtensionChainSec: number;
  supportsSeed: boolean;
  supportsAsyncPolling: boolean;
  maxPromptChars: number;
  statusNoteAr: string;
  missingEnvVars?: string[];
}

export interface CompanionCapability {
  kind: 'image' | 'tts' | 'music' | 'transcribe';
  id: string;
  displayName: string;
  configured: boolean;
  requiresPaidKey?: boolean;
  noteAr: string;
}

export interface SystemMediaRuntimeInfo {
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  ffmpegVersion: string | null;
  arabicFontsAvailable: boolean;
  availableArabicFonts: string[];
  dataDir: string;
  storageDurabilityNoteAr: string;
}

export interface MediaStudioProvidersResponse {
  videoProviders: ProviderCapabilities[];
  companionCapabilities: CompanionCapability[];
  aspectPresets: Record<
    VideoAspectRatio,
    Record<VideoResolutionTier, { width: number; height: number; labelAr: string; usageAr: string }>
  >;
  runtime: SystemMediaRuntimeInfo;
}

export interface ReferenceAsset {
  id: string;
  kind: 'character' | 'location' | 'style' | 'frame' | 'music' | 'narration';
  label: string;
  mimeType: string;
  relPath: string;
  sizeBytes: number;
  createdAt: number;
}

export interface StoryCharacter {
  id: string;
  name: string;
  role: string;
  appearance: string;
  wardrobe: string;
  colorNotes: string;
  voiceProfile?: string;
  referenceAssetIds: string[];
}

export interface StoryLocation {
  id: string;
  name: string;
  description: string;
  lightingMood: string;
  props: string;
  timeOfDay: string;
  referenceAssetIds: string[];
}

export interface StoryBible {
  synopsis: string;
  visualStyle: string;
  colorPalette: string;
  cinematography: string;
  lightingStyle: string;
  audioDirection: string;
  narrationLanguage: string;
  narrationVoice: string;
  musicMood: string;
  timelineNotes: string;
  characters: StoryCharacter[];
  locations: StoryLocation[];
  globalReferenceAssetIds: string[];
  updatedAt: number;
}

export interface FfprobeReport {
  ok: boolean;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasVideo: boolean;
  hasAudio: boolean;
  videoCodec: string | null;
  audioCodec: string | null;
  formatName: string | null;
  bitRate: number | null;
  error?: string;
}

export interface MediaClip {
  id: string;
  partNumber: number;
  sceneNumber: number;
  clipIndex: number;
  title: string;
  visualDescription: string;
  compiledPrompt: string;
  narrationText: string;
  subtitleText: string;
  characterIds: string[];
  locationId?: string;
  continuityNote: string;
  plannedDurationSec: number;
  continuityMode: ClipContinuityMode;
  transitionAfter: VideoTransitionType;
  locked: boolean;
  seed?: number;
  status: ClipStatus;
  attempts: number;
  providerId?: string;
  providerJobId?: string;
  interactionId?: string;
  extensionChainSec?: number;
  videoRelPath?: string;
  firstFrameRelPath?: string;
  lastFrameRelPath?: string;
  narrationAudioRelPath?: string;
  narrationDurationSec?: number;
  probe?: FfprobeReport;
  errorCode?: string;
  errorAr?: string;
  updatedAt: number;
}

export interface AssemblySettings {
  aspectRatio: VideoAspectRatio;
  resolutionTier: VideoResolutionTier;
  fitMode: 'cover' | 'contain';
  fps: 24 | 30;
  defaultTransition: VideoTransitionType;
  transitionDurationSec: number;
  includeClipAudio: boolean;
  clipAudioVolume: number;
  narrationVolume: number;
  musicAssetId?: string;
  musicVolume: number;
  enableDucking: boolean;
  normalizeLoudness: boolean;
  burnSubtitles: boolean;
  subtitleFontSize: number;
  subtitleMarginBottomPct: number;
}

export interface VerificationCheck {
  name: string;
  ok: boolean;
  detailAr: string;
}

export interface FinalOutputArtifact {
  relPath: string;
  srtRelPath?: string;
  assRelPath?: string;
  sizeBytes: number;
  mimeType: 'video/mp4';
  probe: FfprobeReport;
  verified: boolean;
  checks: VerificationCheck[];
  expectedDurationSec: number;
  assembledAt: number;
  assemblyLog?: string[];
}

export interface ProductionJobState {
  active: boolean;
  kind: 'idle' | 'generate_clip' | 'generate_all' | 'assemble';
  currentClipId?: string;
  stageLabelAr: string;
  completedCount: number;
  totalCount: number;
  progressPct: number;
  startedAt?: number;
  updatedAt: number;
  errorAr?: string;
}

export interface ProductionProject {
  id: string;
  userId: string;
  mode: 'default' | 'developer';
  title: string;
  storyPrompt: string;
  targetDurationSec: number;
  providerId: string;
  status:
    | 'draft'
    | 'planning'
    | 'generating'
    | 'ready_to_assemble'
    | 'assembling'
    | 'verifying'
    | 'completed'
    | 'verification_failed'
    | 'failed'
    | 'interrupted';
  storyBible: StoryBible;
  references: ReferenceAsset[];
  clips: MediaClip[];
  assembly: AssemblySettings;
  finalOutput?: FinalOutputArtifact;
  job: ProductionJobState;
  createdAt: number;
  updatedAt: number;
}

function getBaseUrl(): string {
  const configured = (
    (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env
      ?.VITE_DROE_ENGINE_URL ?? ''
  )
    .trim()
    .replace(/\/+$/, '');
  return `${configured}/api/media-studio`;
}

function buildHeaders(scope: NavigationScope, json = true): Record<string, string> {
  const headers: Record<string, string> = {
    'x-droe-mode': scope === 'developer' ? 'developer' : 'default',
    'x-droe-user-id': 'local-user',
  };
  if (json) headers['Content-Type'] = 'application/json';
  return headers;
}

async function requestJson<T>(
  path: string,
  scope: NavigationScope,
  init: RequestInit = {}
): Promise<T> {
  const resp = await fetch(`${getBaseUrl()}${path}`, {
    ...init,
    headers: {
      ...buildHeaders(scope, Boolean(init.body)),
      ...(init.headers ?? {}),
    },
  });
  const data = (await resp.json().catch(() => ({}))) as {
    error?: { messageAr?: string; messageEn?: string };
  } & T;
  if (!resp.ok) {
    throw new Error(
      data?.error?.messageAr || data?.error?.messageEn || `HTTP ${resp.status}`
    );
  }
  return data;
}

export function buildMediaFileUrl(
  projectId: string,
  relPath: string,
  scope: NavigationScope,
  download = false
): string {
  const mode = scope === 'developer' ? 'developer' : 'default';
  const encoded = relPath
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
  const dl = download ? '&download=1' : '';
  return `${getBaseUrl()}/projects/${encodeURIComponent(projectId)}/files/${encoded}?mode=${mode}${dl}`;
}

export function buildMediaSrtUrl(projectId: string, scope: NavigationScope): string {
  const mode = scope === 'developer' ? 'developer' : 'default';
  return `${getBaseUrl()}/projects/${encodeURIComponent(projectId)}/subtitles.srt?mode=${mode}`;
}

export function buildMediaExportUrl(projectId: string, scope: NavigationScope): string {
  const mode = scope === 'developer' ? 'developer' : 'default';
  return `${getBaseUrl()}/projects/${encodeURIComponent(projectId)}/export?mode=${mode}`;
}

export function fetchMediaProviders(scope: NavigationScope) {
  return requestJson<MediaStudioProvidersResponse>('/providers', scope);
}

export function listProductionProjects(scope: NavigationScope) {
  return requestJson<{ projects: ProductionProject[] }>('/projects', scope);
}

export function createProductionProject(
  scope: NavigationScope,
  input: {
    title: string;
    storyPrompt?: string;
    targetDurationSec: number;
    providerId?: string;
    aspectRatio: VideoAspectRatio;
    resolutionTier: VideoResolutionTier;
  }
) {
  return requestJson<{ project: ProductionProject }>('/projects', scope, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function getProductionProject(scope: NavigationScope, id: string) {
  return requestJson<{ project: ProductionProject }>(`/projects/${encodeURIComponent(id)}`, scope);
}

export function patchProductionProject(
  scope: NavigationScope,
  id: string,
  patch: Partial<Pick<ProductionProject, 'title' | 'storyPrompt' | 'targetDurationSec' | 'providerId'>> & {
    assembly?: Partial<AssemblySettings>;
  }
) {
  return requestJson<{ project: ProductionProject }>(`/projects/${encodeURIComponent(id)}`, scope, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function deleteProductionProject(scope: NavigationScope, id: string) {
  return requestJson<{ deleted: boolean }>(`/projects/${encodeURIComponent(id)}`, scope, {
    method: 'DELETE',
  });
}

export function saveStoryBible(scope: NavigationScope, id: string, storyBible: Partial<StoryBible>) {
  return requestJson<{ project: ProductionProject }>(
    `/projects/${encodeURIComponent(id)}/story-bible`,
    scope,
    { method: 'PUT', body: JSON.stringify(storyBible) }
  );
}

export function generateStoryBibleWithAi(
  scope: NavigationScope,
  id: string,
  storyPrompt?: string
) {
  return requestJson<{
    project: ProductionProject;
    providerLabel: string;
    planSummary: {
      clipCount: number;
      estimatedRawTotalSec: number;
      estimatedAssembledSec: number;
      clipLimitSec: number;
    };
  }>(`/projects/${encodeURIComponent(id)}/story-bible/generate`, scope, {
    method: 'POST',
    body: JSON.stringify({ storyPrompt }),
  });
}

export function autoPlanProjectClips(
  scope: NavigationScope,
  id: string,
  input: { targetDurationSec?: number; storyPrompt?: string; providerId?: string }
) {
  return requestJson<{
    project: ProductionProject;
    planSummary: {
      clipCount: number;
      estimatedRawTotalSec: number;
      estimatedAssembledSec: number;
      clipLimitSec: number;
    };
  }>(`/projects/${encodeURIComponent(id)}/plan`, scope, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function uploadProjectReference(
  scope: NavigationScope,
  id: string,
  input: {
    kind: ReferenceAsset['kind'];
    label: string;
    dataUrl: string;
    targetId?: string;
  }
) {
  return requestJson<{ project: ProductionProject; asset: ReferenceAsset }>(
    `/projects/${encodeURIComponent(id)}/references`,
    scope,
    { method: 'POST', body: JSON.stringify(input) }
  );
}

export function generateProjectReference(
  scope: NavigationScope,
  id: string,
  input: {
    kind: 'character' | 'location' | 'style' | 'music';
    label: string;
    prompt: string;
    targetId?: string;
    aspectRatio?: VideoAspectRatio;
  }
) {
  return requestJson<{ project: ProductionProject; asset: ReferenceAsset }>(
    `/projects/${encodeURIComponent(id)}/references/generate`,
    scope,
    { method: 'POST', body: JSON.stringify(input) }
  );
}

export function addProjectClip(
  scope: NavigationScope,
  id: string,
  input: Partial<MediaClip>
) {
  return requestJson<{ project: ProductionProject; clip: MediaClip }>(
    `/projects/${encodeURIComponent(id)}/clips`,
    scope,
    { method: 'POST', body: JSON.stringify(input) }
  );
}

export function patchProjectClip(
  scope: NavigationScope,
  id: string,
  clipId: string,
  patch: Partial<MediaClip>
) {
  return requestJson<{ project: ProductionProject }>(
    `/projects/${encodeURIComponent(id)}/clips/${encodeURIComponent(clipId)}`,
    scope,
    { method: 'PATCH', body: JSON.stringify(patch) }
  );
}

export function deleteProjectClip(
  scope: NavigationScope,
  id: string,
  clipId: string
) {
  return requestJson<{ project: ProductionProject }>(
    `/projects/${encodeURIComponent(id)}/clips/${encodeURIComponent(clipId)}`,
    scope,
    { method: 'DELETE' }
  );
}

export function reorderProjectClips(
  scope: NavigationScope,
  id: string,
  orderedIds: string[]
) {
  return requestJson<{ project: ProductionProject }>(
    `/projects/${encodeURIComponent(id)}/clips/reorder`,
    scope,
    { method: 'POST', body: JSON.stringify({ orderedIds }) }
  );
}

export function triggerGenerateClip(scope: NavigationScope, id: string, clipId: string) {
  return requestJson<{ started: boolean }>(
    `/projects/${encodeURIComponent(id)}/clips/${encodeURIComponent(clipId)}/generate`,
    scope,
    { method: 'POST' }
  );
}

export function generateClipNarrationTts(scope: NavigationScope, id: string, clipId: string) {
  return requestJson<{ project: ProductionProject }>(
    `/projects/${encodeURIComponent(id)}/clips/${encodeURIComponent(clipId)}/narration`,
    scope,
    { method: 'POST' }
  );
}

export function triggerGenerateAllClips(
  scope: NavigationScope,
  id: string,
  includeStale = true
) {
  return requestJson<{ started: boolean }>(
    `/projects/${encodeURIComponent(id)}/generate-all`,
    scope,
    { method: 'POST', body: JSON.stringify({ includeStale }) }
  );
}

export function triggerCancelProject(scope: NavigationScope, id: string) {
  return requestJson<{ cancelled: boolean }>(
    `/projects/${encodeURIComponent(id)}/cancel`,
    scope,
    { method: 'POST' }
  );
}

export function triggerAssembleProject(scope: NavigationScope, id: string) {
  return requestJson<{ started: boolean }>(
    `/projects/${encodeURIComponent(id)}/assemble`,
    scope,
    { method: 'POST' }
  );
}

export function subscribeProjectEvents(
  scope: NavigationScope,
  projectId: string,
  onEvent: (event: {
    type: 'snapshot' | 'progress' | 'error' | 'completed';
    project: ProductionProject;
    messageAr?: string;
  }) => void
): () => void {
  const mode = scope === 'developer' ? 'developer' : 'default';
  const url = `${getBaseUrl()}/projects/${encodeURIComponent(projectId)}/events?mode=${mode}`;
  const source = new EventSource(url);
  source.onmessage = (evt) => {
    try {
      const parsed = JSON.parse(evt.data);
      if (parsed?.project) onEvent(parsed);
    } catch {
      // Ignore malformed SSE payload
    }
  };
  return () => {
    source.close();
  };
}
