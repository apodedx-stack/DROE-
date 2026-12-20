import type { DroeModuleManifest } from '../types';

export interface VoiceSessionContract {
  sampleRateHz: number;
  supportsArabicAndEnglish: boolean;
}

export const LIVE_VOICE_MODULE: DroeModuleManifest = {
  id: 'live-voice',
  nameAr: 'المحادثة الصوتية المباشرة',
  summaryAr: 'إملاء ونطق صوتي عبر قدرات المتصفح مع معالجة أذونات الميكروفون والمتصفحات غير الداعمة.',
  status: 'device_dependent',
  requiresUserConsent: true,
  targetTrack: 'v2-public',
};
