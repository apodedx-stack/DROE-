import type { TextDirection } from '../types/chat';

const ARABIC_CHAR_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LATIN_CHAR_REGEX = /[A-Za-z]/;

/**
 * Detects whether text starts with Arabic (RTL) or Latin (LTR) characters.
 * Falls back to RTL for the primary Arabic interface.
 */
export function detectTextDirection(text: string): TextDirection {
  for (const char of text) {
    if (ARABIC_CHAR_REGEX.test(char)) {
      return 'rtl';
    }
    if (LATIN_CHAR_REGEX.test(char)) {
      return 'ltr';
    }
  }
  return 'rtl';
}

export function formatMessageTime(date: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}
