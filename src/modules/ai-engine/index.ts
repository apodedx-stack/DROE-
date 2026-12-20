import type { DroeModuleManifest } from '../types';

export interface AiEngineConfig {
  defaultTimeoutMs: number;
  supportsStreaming: boolean;
  supportsCancellation: boolean;
}

export const AI_ENGINE_MODULE: DroeModuleManifest = {
  id: 'ai-engine',
  nameAr: 'محرك الذكاء الاصطناعي DROE',
  summaryAr: 'واجهة الربط الأساسية للبث المباشر وإيقاف التوليد؛ تُفعّل فور ضبط مزود لغوي على الخادم.',
  status: 'needs_config',
  requiresUserConsent: false,
  targetTrack: 'v1-private',
};
