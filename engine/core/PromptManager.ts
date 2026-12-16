import type { EngineLanguage, EngineMessage, EngineRole } from '../types.ts';

const ARABIC_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LATIN_REGEX = /[A-Za-z]/;

const DEFAULT_SYSTEM_PROMPT = [
  'You are DROE, a bilingual Arabic and English AI assistant.',
  'Respond clearly, accurately, and concisely in the user’s language unless asked otherwise.',
  'Maintain factual honesty and never fabricate sources or capabilities.',
].join(' ');

export class PromptManager {
  private readonly defaultSystemPrompt: string;

  constructor(defaultSystemPrompt: string = DEFAULT_SYSTEM_PROMPT) {
    this.defaultSystemPrompt = defaultSystemPrompt;
  }

  public detectLanguage(text: string): EngineLanguage {
    for (const ch of text) {
      if (ARABIC_REGEX.test(ch)) {
        return 'ar';
      }
      if (LATIN_REGEX.test(ch)) {
        return 'en';
      }
    }
    return 'ar';
  }

  public buildMessages(params: {
    history: EngineMessage[];
    userMessage: string;
    customSystemPrompt?: string;
  }): Array<{ role: EngineRole; content: string }> {
    const systemText = params.customSystemPrompt?.trim() || this.defaultSystemPrompt;

    const compiled: Array<{ role: EngineRole; content: string }> = [
      { role: 'system', content: systemText },
    ];

    for (const item of params.history) {
      if (item.role === 'user' || item.role === 'assistant') {
        compiled.push({
          role: item.role,
          content: item.content,
        });
      }
    }

    compiled.push({
      role: 'user',
      content: params.userMessage,
    });

    return compiled;
  }
}
