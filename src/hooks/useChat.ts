import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatMessage } from '../types/chat';
import { detectTextDirection, formatMessageTime } from '../utils/textDirection';

function createMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function createLocalReply(userText: string): { content: string; direction: 'rtl' | 'ltr' } {
  const direction = detectTextDirection(userText);

  if (direction === 'ltr') {
    return {
      direction: 'ltr',
      content:
        'Message received in DROE. Bilingual Arabic and English input is active, and the AI engine will be connected in the next phase.',
    };
  }

  return {
    direction: 'rtl',
    content:
      'تم استلام رسالتك في DROE. الواجهة جاهزة للكتابة بالعربية والإنجليزية، وسيتم ربط محرك الذكاء الاصطناعي في المرحلة القادمة.',
  };
}

export function useChat() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isPreparingReply, setIsPreparingReply] = useState(false);
  const timerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearTimer();
    };
  }, [clearTimer]);

  const sendMessage = useCallback(() => {
    const trimmed = input.trim();
    if (!trimmed || isPreparingReply) {
      return;
    }

    const userMessage: ChatMessage = {
      id: createMessageId(),
      role: 'user',
      content: trimmed,
      direction: detectTextDirection(trimmed),
      timestamp: formatMessageTime(new Date()),
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput('');
    setIsPreparingReply(true);

    clearTimer();
    timerRef.current = window.setTimeout(() => {
      const reply = createLocalReply(trimmed);
      const assistantMessage: ChatMessage = {
        id: createMessageId(),
        role: 'assistant',
        content: reply.content,
        direction: reply.direction,
        timestamp: formatMessageTime(new Date()),
      };

      setMessages((prev) => [...prev, assistantMessage]);
      setIsPreparingReply(false);
      timerRef.current = null;
    }, 260);
  }, [clearTimer, input, isPreparingReply]);

  const startNewChat = useCallback(() => {
    clearTimer();
    setMessages([]);
    setInput('');
    setIsPreparingReply(false);
  }, [clearTimer]);

  return {
    messages,
    input,
    setInput,
    isPreparingReply,
    sendMessage,
    startNewChat,
  };
}
