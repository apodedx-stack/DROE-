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
  summaryAr: 'إدارة اختيار الملفات والمستندات وتمريرها بأمان إلى المحرك عند تفعيله.',
  status: 'planned',
  requiresUserConsent: false,
  targetTrack: 'v1-private',
};
