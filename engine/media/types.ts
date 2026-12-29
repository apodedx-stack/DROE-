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

export type ProjectScopeMode = 'default' | 'developer';

export type ProjectStatus =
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

export interface AspectRatioDimensions {
  width: number;
  height: number;
  labelAr: string;
  usageAr: string;
}

export const ASPECT_RATIO_PRESETS: Record<
  VideoAspectRatio,
  Record<VideoResolutionTier, AspectRatioDimensions>
> = {
  '9:16': {
    '720p': { width: 720, height: 1280, labelAr: '9:16 (عمودي 720p)', usageAr: 'ريلز وقصص إنستغرام' },
    '1080p': { width: 1080, height: 1920, labelAr: '9:16 (عمودي 1080p)', usageAr: 'ريلز وقصص إنستغرام' },
  },
  '4:5': {
    '720p': { width: 720, height: 900, labelAr: '4:5 (طولي 720p)', usageAr: 'منشورات إنستغرام الطولية' },
    '1080p': { width: 1080, height: 1350, labelAr: '4:5 (طولي 1080p)', usageAr: 'منشورات إنستغرام الطولية' },
  },
  '1:1': {
    '720p': { width: 720, height: 720, labelAr: '1:1 (مربع 720p)', usageAr: 'منشورات مربعة' },
    '1080p': { width: 1080, height: 1080, labelAr: '1:1 (مربع 1080p)', usageAr: 'منشورات مربعة' },
  },
  '16:9': {
    '720p': { width: 1280, height: 720, labelAr: '16:9 (أفقي 720p)', usageAr: 'فيديو أفقي قياسي' },
    '1080p': { width: 1920, height: 1080, labelAr: '16:9 (أفقي 1080p)', usageAr: 'فيديو أفقي قياسي' },
  },
};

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
  startFrameOverrideRelPath?: string;
  endFrameOverrideRelPath?: string;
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
  mode: ProjectScopeMode;
  title: string;
  storyPrompt: string;
  targetDurationSec: number;
  providerId: string;
  status: ProjectStatus;
  storyBible: StoryBible;
  references: ReferenceAsset[];
  clips: MediaClip[];
  assembly: AssemblySettings;
  finalOutput?: FinalOutputArtifact;
  job: ProductionJobState;
  createdAt: number;
  updatedAt: number;
}

export interface ReferenceImageInput {
  mimeType: string;
  buffer: Buffer;
  label?: string;
}

export interface VideoGenerationRequest {
  prompt: string;
  durationSec: number;
  aspectRatio: VideoAspectRatio;
  resolution: VideoResolutionTier;
  referenceImages?: ReferenceImageInput[];
  startFrame?: ReferenceImageInput;
  endFrame?: ReferenceImageInput;
  seed?: number;
  extendFromInteractionId?: string;
  extendFromVideo?: { buffer: Buffer; mimeType: string };
  storeForContinuation?: boolean;
  signal?: AbortSignal;
  onProgress?: (labelAr: string) => void;
}

export interface VideoGenerationResult {
  buffer: Buffer;
  mimeType: string;
  providerId: string;
  providerLabel: string;
  providerJobId?: string;
  interactionId?: string;
  remoteUrl?: string;
  actualDurationHintSec?: number;
}

export interface VideoProviderPort {
  readonly id: string;
  getCapabilities(): ProviderCapabilities;
  generateClip(request: VideoGenerationRequest): Promise<VideoGenerationResult>;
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
