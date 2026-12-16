import type { DroeModuleManifest } from '../types';

export interface VoiceSessionContract {
  sampleRateHz: number;
  supportsArabicAndEnglish: boolean;
}

export const LIVE_VOICE_MODULE: DroeModuleManifest = {
  id: 'live-voice',
  nameAr: 'المحادثة الصوتية المباشرة',
  summaryAr: 'طبقة جلسات الصوت الثنائية الاتجاه للمحادثة الفورية على الهاتف.',
  status: 'planned',
  requiresUserConsent: true,
  targetTrack: 'v2-public',
};
