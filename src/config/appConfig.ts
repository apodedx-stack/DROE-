export type AppTheme = 'dark' | 'light';

export type AppReleaseTrack = 'v1-private' | 'v2-public';

export const APP_CONFIG = {
  appName: 'DROE',
  packageId: 'com.droe.app',
  version: '1.0.0',
  releaseTrack: 'v1-private' as AppReleaseTrack,
  supportedTracks: [
    {
      id: 'v1-private' as AppReleaseTrack,
      label: 'الإصدار الخاص (V1)',
      description: 'نسخة تطويرية مغلقة للواجهة والبنية الأساسية دون ربط سحابي أو محرك خارجي.',
    },
    {
      id: 'v2-public' as AppReleaseTrack,
      label: 'الإصدار العام (V2 — مستقبلاً)',
      description: 'تهيئة معمارية لإتاحة التوسعات والمزودات المتعددة عند جاهزية المحرك.',
    },
  ],
  storageKeys: {
    conversations: 'droe.conversations.v1',
    activeConversationId: 'droe.active_conversation.v1',
    theme: 'droe.theme.v1',
  },
} as const;
