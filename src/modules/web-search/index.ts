import type { DroeModuleManifest } from '../types';

export interface WebSearchSourceContract {
  title: string;
  url: string;
  snippet: string;
}

export const WEB_SEARCH_MODULE: DroeModuleManifest = {
  id: 'web-search',
  nameAr: 'البحث في الإنترنت وعرض المصادر',
  summaryAr: 'جلب نتائج حية موثقة عبر مصادر HTTPS متعددة وإرفاق الروابط وتاريخ التحديث مع المحادثة.',
  status: 'active',
  requiresUserConsent: false,
  targetTrack: 'v1-private',
};
