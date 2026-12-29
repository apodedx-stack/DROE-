export type InstagramContentType = 'post' | 'reel' | 'story' | 'carousel' | 'idea';

export type InstagramDraftStage = 'idea' | 'draft' | 'review' | 'ready';

export interface InstagramChecklist {
  mediaBriefReady: boolean;
  captionReviewed: boolean;
  hashtagsReviewed: boolean;
  ctaIncluded: boolean;
}

export interface InstagramContentItem {
  id: string;
  title: string;
  type: InstagramContentType;
  stage: InstagramDraftStage;
  hook: string;
  caption: string;
  hashtags: string[];
  scenesOrSlides: string;
  visualBrief: string;
  cta: string;
  /** Optional ISO local date string YYYY-MM-DD for content calendar */
  scheduledDate?: string;
  /** Optional local time string HH:MM */
  scheduledTime?: string;
  checklist: InstagramChecklist;
  /** Strictly false until an official authorized Meta/Instagram API integration exists */
  directPublishEnabled: false;
  createdAt: number;
  updatedAt: number;
}

export const INSTAGRAM_REFERENCE_GUIDES = {
  captionCharReference: 2200,
  hashtagCountReference: 30,
} as const;
