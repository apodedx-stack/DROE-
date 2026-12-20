import type { DroeModuleManifest } from '../types';

export interface AttachmentDescriptor {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export const ATTACHMENTS_HUB_MODULE: DroeModuleManifest = {
  id: 'attachments-hub',
  nameAr: 'مركز الملفات والمرفقات',
  summaryAr: 'استخراج نصوص المستندات والجداول والنصوص والتحقق الثنائي من الصور بالذاكرة (قراءة نصوص الصور تتطلب نموذج رؤية).',
  status: 'active',
  requiresUserConsent: false,
  targetTrack: 'v1-private',
};
