import type {
  EngineAttachmentContextItem,
  EngineChatMode,
  EngineWebSourceItem,
  ModelCapability,
  TaskClassificationResult,
  TaskIntent,
} from '../types.ts';

export interface ClassifyTaskInput {
  message: string;
  mode?: EngineChatMode;
  requestedIntent?: TaskIntent;
  attachmentContexts?: EngineAttachmentContextItem[];
  webSources?: EngineWebSourceItem[];
}

const INTENT_CAPABILITIES: Record<TaskIntent, ModelCapability[]> = {
  chat: ['streaming'],
  reasoning: ['streaming', 'reasoning'],
  coding: ['streaming', 'coding'],
  research: ['streaming', 'citations'],
  multimodal: ['streaming', 'vision'],
  studio: ['streaming', 'structured_output'],
  agent: ['streaming', 'tools'],
};

const CODING_REGEX =
  /```|\b(typescript|javascript|python|kotlin|react|vite|express|sql|api|bug|debug|refactor|compile|stack\s*trace|interface|function|class|regex)\b|(?:كود|برمج|خوارزمي|تصحيح\s*خطأ|إعادة\s*هيكلة|مكوّن|معماري|اختبار\s*وحدة|بنية\s*المشروع)/i;

const RESEARCH_REGEX =
  /\b(sources?|citations?|latest|research|compare|verified|benchmark)\b|(?:مصدر|مصادر|مراجع|بحث|موثق|أحدث|مقارنة|تحقق\s*من)/i;

const REASONING_REGEX =
  /\b(analyze|trade-?offs?|prove|step[\s-]by[\s-]step|strategy|architecture|risk|design)\b|(?:حلل|تحليل|برهن|خطوة\s*بخطوة|استراتيجي|مخاطر|بدائل|خطة\s*متكاملة)/i;

const STUDIO_REGEX =
  /\b(article|script|post|outline|draft|copywriting|storyboard)\b|(?:مقال|سيناريو|سكريبت|منشور|مسودة\s*محتوى|صياغة\s*إعلانية)/i;

const AGENT_REGEX =
  /\b(plan\s+and\s+execute|workflow|automate|checklist|multi-?step)\b|(?:نفذ\s*خطة|مهام\s*متعددة|خطوات\s*متسلسلة|وكيل\s*المهام)/i;

export function getRequiredCapabilitiesForIntent(
  intent: TaskIntent
): ModelCapability[] {
  return [...INTENT_CAPABILITIES[intent]];
}

/**
 * Deterministic, zero-cost task classifier (< 1ms) driving DROE AI Gateway routing.
 * Never calls an external LLM or mutates state.
 */
export function classifyTaskIntent(
  input: ClassifyTaskInput
): TaskClassificationResult {
  if (input.requestedIntent) {
    return {
      intent: input.requestedIntent,
      requiredCapabilities: getRequiredCapabilitiesForIntent(input.requestedIntent),
      reason: 'explicit-request-intent',
      explicitOverride: true,
    };
  }

  const hasImageAttachment = Boolean(
    input.attachmentContexts?.some((item) => item.fileType === 'image')
  );
  if (hasImageAttachment) {
    return {
      intent: 'multimodal',
      requiredCapabilities: getRequiredCapabilitiesForIntent('multimodal'),
      reason: 'image-attachment-detected',
      explicitOverride: false,
    };
  }

  if (input.webSources && input.webSources.length > 0) {
    return {
      intent: 'research',
      requiredCapabilities: getRequiredCapabilitiesForIntent('research'),
      reason: 'web-sources-attached',
      explicitOverride: false,
    };
  }

  const text = input.message.trim();

  if (input.mode === 'developer') {
    return {
      intent: 'coding',
      requiredCapabilities: getRequiredCapabilitiesForIntent('coding'),
      reason: 'developer-mode-scope',
      explicitOverride: false,
    };
  }

  if (CODING_REGEX.test(text)) {
    return {
      intent: 'coding',
      requiredCapabilities: getRequiredCapabilitiesForIntent('coding'),
      reason: 'coding-signals-detected',
      explicitOverride: false,
    };
  }

  if (RESEARCH_REGEX.test(text)) {
    return {
      intent: 'research',
      requiredCapabilities: getRequiredCapabilitiesForIntent('research'),
      reason: 'research-signals-detected',
      explicitOverride: false,
    };
  }

  if (AGENT_REGEX.test(text)) {
    return {
      intent: 'agent',
      requiredCapabilities: getRequiredCapabilitiesForIntent('agent'),
      reason: 'agent-workflow-signals-detected',
      explicitOverride: false,
    };
  }

  if (STUDIO_REGEX.test(text)) {
    return {
      intent: 'studio',
      requiredCapabilities: getRequiredCapabilitiesForIntent('studio'),
      reason: 'studio-draft-signals-detected',
      explicitOverride: false,
    };
  }

  if (REASONING_REGEX.test(text) || text.length >= 420) {
    return {
      intent: 'reasoning',
      requiredCapabilities: getRequiredCapabilitiesForIntent('reasoning'),
      reason: text.length >= 420 ? 'long-complex-prompt' : 'reasoning-signals-detected',
      explicitOverride: false,
    };
  }

  return {
    intent: 'chat',
    requiredCapabilities: getRequiredCapabilitiesForIntent('chat'),
    reason: 'default-general-chat',
    explicitOverride: false,
  };
}
