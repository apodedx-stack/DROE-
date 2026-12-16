import type { DroeModuleManifest } from '../types';

export type MediaKind = 'image' | 'video' | 'audio';

export interface MediaGenerationRequest {
  kind: MediaKind;
  prompt: string;
}

export const MEDIA_GENERATION_MODULE: DroeModuleManifest = {
  id: 'media-generation',
  nameAr: 'إنشاء الصور والفيديو والصوت',
  summaryAr: 'واجهة موحدة لطلبات توليد الوسائط المتعددة مستقبلاً.',
  status: 'planned',
  requiresUserConsent: false,
  targetTrack: 'v2-public',
};
