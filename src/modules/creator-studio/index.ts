import type { DroeModuleManifest } from '../types';

export interface CreatorWorkspacePreset {
  id: string;
  title: string;
  format: 'script' | 'post' | 'article';
}

export const CREATOR_STUDIO_MODULE: DroeModuleManifest = {
  id: 'creator-studio',
  nameAr: 'استوديو صُنّاع المحتوى',
  summaryAr: 'بيئة محلية لإدارة الأفكار والمسودات والمراجعة والاعتماد دون أي نشر تلقائي.',
  status: 'active',
  requiresUserConsent: false,
  targetTrack: 'v2-public',
};
