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
      description: 'نسخة محلية أولاً للواجهة والنواة مع قابلية الربط الآمن بمحرك الذكاء الاصطناعي.',
    },
    {
      id: 'v2-public' as AppReleaseTrack,
      label: 'الإصدار العام (V2 — مستقبلاً)',
      description: 'تهيئة معمارية لإتاحة التوسعات والمزودات المتعددة والمزامنة عند التفعيل.',
    },
  ],
  storageKeys: {
    conversations: 'droe.conversations.v1',
    activeConversationId: 'droe.active_conversation.v1',
    activeDeveloperConversationId: 'droe.active_developer_conversation.v1',
    theme: 'droe.theme.v1',
    continuityProjects: 'droe.continuity.projects.v1',
    continuityActiveProjectId: 'droe.continuity.active_project.v1',
    continuityWelcomeCompleted: 'droe.continuity.welcome_completed.v1',
    linkedContinuityProjectId: 'droe.continuity.linked_chat_project.v1',
    developerContinuityProjectId: 'droe.continuity.developer_project.v1',
    longTermMemory: 'droe.memory.v1',
    memoryConsentQueue: 'droe.memory.pending.v1',
    creatorStudioDrafts: 'droe.creator_studio.v1',
    navigationState: 'droe.navigation.v1',
    researchSaved: 'droe.research.saved.v1',
    instagramStudioDrafts: 'droe.instagram_studio.v1',
    instagramAssistant: 'droe.instagram_assistant.v1',
  },
} as const;
