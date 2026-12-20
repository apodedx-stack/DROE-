import type { DroeModuleManifest } from '../types';

export type MediaKind = 'image' | 'video' | 'audio';

export interface MediaGenerationRequest {
  kind: MediaKind;
  prompt: string;
}

export const MEDIA_GENERATION_MODULE: DroeModuleManifest = {
  id: 'media-generation',
  nameAr: 'إنشاء الصور والفيديو والصوت',
  summaryAr: 'مسارات وخدمة توليد الوسائط المتعددة منفذة على الخادم، وتنتظر ضبط متغيرات المزود الخارجي.',
  status: 'needs_config',
  requiresUserConsent: false,
  targetTrack: 'v2-public',
};
