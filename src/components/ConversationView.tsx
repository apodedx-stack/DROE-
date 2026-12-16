import { useEffect, useRef } from 'react';
import { UI_COPY } from '../constants/copy';
import type { ChatMessage } from '../types/chat';
import { ChatBubble } from './ChatBubble';

interface ConversationViewProps {
  messages: ChatMessage[];
  isGenerating: boolean;
}

export function ConversationView({
  messages,
  isGenerating,
}: ConversationViewProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const lastMessage = messages[messages.length - 1];
  const lastContent = lastMessage?.content ?? '';
  const showPreparingIndicator =
    isGenerating && (!lastMessage || lastMessage.role !== 'assistant');

  useEffect(() => {
    bottomRef.current?.scrollIntoView({
      behavior: isGenerating ? 'auto' : 'smooth',
      block: 'end',
    });
  }, [messages.length, lastContent, isGenerating]);

  return (
    <section
      aria-label="المحادثة"
      aria-live="polite"
      className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-4 py-5 sm:gap-5 sm:px-6 sm:py-8"
    >
      {messages.map((message) => (
        <ChatBubble key={message.id} message={message} />
      ))}

      {showPreparingIndicator && (
        <div className="flex w-full justify-end">
          <div className="rounded-2xl border border-slate-200/90 bg-white/90 px-4 py-3 text-sm text-slate-600 dark:border-white/[0.08] dark:bg-[#0d121d]/85 dark:text-slate-400 sm:px-5">
            {UI_COPY.preparingReply}
          </div>
        </div>
      )}

      <div ref={bottomRef} />
    </section>
  );
}
