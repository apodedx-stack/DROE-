import type { DroeModuleManifest } from '../types';

export interface MemoryConsentRecord {
  granted: boolean;
  updatedAt: number | null;
}

export interface MemoryEntryContract {
  id: string;
  summary: string;
  createdAt: number;
}

export const LONG_TERM_MEMORY_MODULE: DroeModuleManifest = {
  id: 'long-term-memory',
  nameAr: 'الذاكرة طويلة المدى بموافقة المستخدم',
  summaryAr: 'تخزين واسترجاع التفضيلات والسياق محلياً فقط بعد موافقة صريحة من المستخدم.',
  status: 'active',
  requiresUserConsent: true,
  targetTrack: 'v1-private',
};
