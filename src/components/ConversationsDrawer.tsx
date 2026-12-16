import { UI_COPY } from '../constants/copy';
import type { Conversation } from '../types/chat';

interface ConversationsDrawerProps {
  isOpen: boolean;
  conversations: Conversation[];
  activeConversationId: string | null;
  onClose: () => void;
  onSelectConversation: (id: string) => void;
  onDeleteConversation: (id: string) => void;
  onStartNewChat: () => void;
}

function formatDateLabel(timestamp: number): string {
  return new Intl.DateTimeFormat('en-GB', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp));
}

export function ConversationsDrawer({
  isOpen,
  conversations,
  activeConversationId,
  onClose,
  onSelectConversation,
  onDeleteConversation,
  onStartNewChat,
}: ConversationsDrawerProps) {
  if (!isOpen) {
    return null;
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={UI_COPY.conversationsButton}
      className="fixed inset-0 z-40 flex justify-start"
    >
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs"
      />

      <aside className="relative z-50 flex h-full w-full max-w-xs flex-col border-l border-slate-200 bg-white text-slate-900 dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100">
        <div className="flex h-14 items-center justify-between border-b border-slate-200 px-4 dark:border-white/[0.08]">
          <h2 className="text-base font-semibold">{UI_COPY.conversationsButton}</h2>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] rounded-lg px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-slate-100"
          >
            {UI_COPY.close}
          </button>
        </div>

        <div className="border-b border-slate-200 p-4 dark:border-white/[0.08]">
          <button
            type="button"
            onClick={() => {
              onStartNewChat();
              onClose();
            }}
            className="min-h-[44px] w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            {UI_COPY.newChat}
          </button>
        </div>

        <div className="droe-scroll flex-1 overflow-y-auto p-3">
          {conversations.length === 0 ? (
            <p className="px-2 py-6 text-center text-sm text-slate-500 dark:text-slate-400">
              {UI_COPY.noSavedConversations}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {conversations.map((item) => {
                const isActive = item.id === activeConversationId;
                return (
                  <li
                    key={item.id}
                    className={`flex items-center justify-between gap-2 rounded-xl border p-2.5 transition-colors ${
                      isActive
                        ? 'border-indigo-300 bg-indigo-50/90 dark:border-indigo-400/30 dark:bg-[#151e32]'
                        : 'border-slate-200/80 bg-slate-50/70 hover:bg-slate-100 dark:border-white/[0.07] dark:bg-white/[0.02] dark:hover:bg-white/[0.05]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectConversation(item.id);
                        onClose();
                      }}
                      className="min-w-0 flex-1 text-right focus-visible:outline-none"
                    >
                      <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                        {item.title}
                      </p>
                      <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                        <span className="font-mono tabular-nums">
                          {item.messages.length}
                        </span>
                        <span>رسالة</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {formatDateLabel(item.updatedAt)}
                        </span>
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => onDeleteConversation(item.id)}
                      className="min-h-[36px] shrink-0 rounded-lg px-2.5 py-1 text-xs text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 dark:text-slate-400 dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
                    >
                      {UI_COPY.deleteChat}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
