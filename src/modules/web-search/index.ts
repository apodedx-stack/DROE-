import type { DroeModuleManifest } from '../types';

export interface WebSearchSourceContract {
  title: string;
  url: string;
  snippet: string;
}

export const WEB_SEARCH_MODULE: DroeModuleManifest = {
  id: 'web-search',
  nameAr: 'البحث في الإنترنت وعرض المصادر',
  summaryAr: 'بنية مهيأة لجلب النتائج الحديثة وإرفاق روابط المصادر مع الردود.',
  status: 'planned',
  requiresUserConsent: false,
  targetTrack: 'v1-private',
};
