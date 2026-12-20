import type { DroeModuleManifest } from '../types';

export interface ModelProviderDescriptor {
  id: string;
  displayName: string;
  configuredServerSideOnly: boolean;
}

export const MULTI_PROVIDER_MODULE: DroeModuleManifest = {
  id: 'multi-provider',
  nameAr: 'تعدد مزودي نماذج الذكاء الاصطناعي',
  summaryAr: 'طبقة تبديل مرنة بين مزودي النماذج على الخادم فقط؛ تتطلب ضبط مزود واحد على الأقل للتشغيل.',
  status: 'needs_config',
  requiresUserConsent: false,
  targetTrack: 'v2-public',
};
