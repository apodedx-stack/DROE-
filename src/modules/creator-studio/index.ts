import type { DroeModuleManifest } from '../types';

export interface CreatorWorkspacePreset {
  id: string;
  title: string;
  format: 'script' | 'post' | 'article';
}

export const CREATOR_STUDIO_MODULE: DroeModuleManifest = {
  id: 'creator-studio',
  nameAr: 'استوديو صُنّاع المحتوى',
  summaryAr: 'بيئة مستقلة لإعداد النصوص والمشاريع الإبداعية وإدارتها.',
  status: 'planned',
  requiresUserConsent: false,
  targetTrack: 'v2-public',
};
