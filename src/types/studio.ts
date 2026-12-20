export type StudioContentFormat = 'script' | 'post' | 'article';
export type StudioDraftStage = 'idea' | 'draft' | 'review' | 'approved';

export interface CreatorStudioItem {
  id: string;
  title: string;
  format: StudioContentFormat;
  stage: StudioDraftStage;
  body: string;
  projectId?: string;
  autoPublishEnabled: false;
  createdAt: number;
  updatedAt: number;
}
