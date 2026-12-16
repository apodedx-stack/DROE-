import { AI_ENGINE_MODULE } from './ai-engine';
import { ATTACHMENTS_HUB_MODULE } from './attachments-hub';
import { CREATOR_STUDIO_MODULE } from './creator-studio';
import { LIVE_VOICE_MODULE } from './live-voice';
import { LONG_TERM_MEMORY_MODULE } from './long-term-memory';
import { MEDIA_GENERATION_MODULE } from './media-generation';
import { MULTI_PROVIDER_MODULE } from './multi-provider';
import { TASK_AGENT_MODULE } from './task-agent';
import type { DroeModuleManifest } from './types';
import { WEB_SEARCH_MODULE } from './web-search';

export const DROE_MODULE_REGISTRY: DroeModuleManifest[] = [
  AI_ENGINE_MODULE,
  LONG_TERM_MEMORY_MODULE,
  WEB_SEARCH_MODULE,
  ATTACHMENTS_HUB_MODULE,
  LIVE_VOICE_MODULE,
  MEDIA_GENERATION_MODULE,
  CREATOR_STUDIO_MODULE,
  TASK_AGENT_MODULE,
  MULTI_PROVIDER_MODULE,
];
