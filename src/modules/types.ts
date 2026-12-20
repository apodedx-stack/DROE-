export type DroeModuleStatus =
  | 'active'
  | 'needs_config'
  | 'device_dependent'
  | 'planned';

export type DroeModuleId =
  | 'ai-engine'
  | 'long-term-memory'
  | 'web-search'
  | 'attachments-hub'
  | 'live-voice'
  | 'media-generation'
  | 'creator-studio'
  | 'task-agent'
  | 'multi-provider';

export interface DroeModuleManifest {
  id: DroeModuleId;
  nameAr: string;
  summaryAr: string;
  status: DroeModuleStatus;
  requiresUserConsent: boolean;
  targetTrack: 'v1-private' | 'v2-public';
}
