import { useEffect, useMemo, useState } from 'react';
import type { AppTheme } from '../config/appConfig';
import { UI_COPY } from '../constants/copy';
import {
  PRIMARY_SECTIONS,
  type NavigationRoute,
  type NavigationSubpage,
  type PrimarySectionId,
} from '../core/navigation/navigationEngine';
import type { Conversation } from '../types/chat';

interface ConversationsDrawerProps {
  isOpen: boolean;
  scope?: 'default' | 'developer';
  activeRoute: NavigationRoute;
  conversations: Conversation[];
  activeConversationId: string | null;
  title?: string;
  newChatLabel?: string;
  emptyLabel?: string;
  theme?: AppTheme;
  projectsCount?: number;
  studioItemsCount?: number;
  pendingMemoriesCount?: number;
  onClose: () => void;
  onNavigate: (section: PrimarySectionId, subpage?: NavigationSubpage) => void;
  onOpenInstagram?: () => void;
  isInstagramActive?: boolean;
  onOpenSelfDev?: () => void;
  isSelfDevActive?: boolean;
  onSelectConversation: (id: string) => void;
  onDeleteConversation: (id: string) => void;
  onTogglePinConversation?: (id: string) => void;
  onStartNewChat: () => void;
  onChangeTheme?: (theme: AppTheme) => void;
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

function PrimarySectionIcon({ id, className }: { id: PrimarySectionId; className?: string }) {
  const cls = className ?? 'h-4 w-4 shrink-0';
  switch (id) {
    case 'chats':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cls}>
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
      );
    case 'projects':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cls}>
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
        </svg>
      );
    case 'files':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cls}>
          <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20" />
        </svg>
      );
    case 'studio':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cls}>
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <polyline points="21 15 16 10 5 21" />
        </svg>
      );
    case 'agents':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cls}>
          <path d="M12 8V4H8" />
          <rect width="16" height="12" x="4" y="8" rx="2" />
          <path d="M2 14h2M20 14h2M15 13v2M9 13v2" />
        </svg>
      );
    case 'research':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cls}>
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
      );
    case 'command':
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cls}>
          <polyline points="16 18 22 12 16 6" />
          <polyline points="8 6 2 12 8 18" />
        </svg>
      );
  }
}

function InstagramSectionIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className ?? 'h-5 w-5 shrink-0'}
    >
      <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
      <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
    </svg>
  );
}

function SelfDevSectionIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className ?? 'h-5 w-5 shrink-0'}
    >
      <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function PinGlyph({ filled }: { filled: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-3.5 w-3.5"
    >
      <line x1="12" x2="12" y1="17" y2="22" />
      <path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" />
    </svg>
  );
}

export function ConversationsDrawer({
  isOpen,
  scope = 'default',
  activeRoute,
  conversations,
  activeConversationId,
  title,
  newChatLabel,
  emptyLabel,
  theme = 'dark',
  projectsCount = 0,
  studioItemsCount = 0,
  pendingMemoriesCount = 0,
  onClose,
  onNavigate,
  onOpenInstagram,
  isInstagramActive = false,
  onOpenSelfDev,
  isSelfDevActive = false,
  onSelectConversation,
  onDeleteConversation,
  onTogglePinConversation,
  onStartNewChat,
  onChangeTheme,
}: ConversationsDrawerProps) {
  const [shouldRender, setShouldRender] = useState(isOpen);
  const [isVisible, setIsVisible] = useState(false);
  const [expandedSection, setExpandedSection] = useState<PrimarySectionId | null>(
    isInstagramActive || isSelfDevActive ? null : activeRoute.section
  );
  const [chatFilter, setChatFilter] = useState<'all' | 'pinned'>(
    activeRoute.section === 'chats' && activeRoute.subpage === 'pinned'
      ? 'pinned'
      : 'all'
  );

  useEffect(() => {
    if (isOpen) {
      setExpandedSection(isInstagramActive || isSelfDevActive ? null : activeRoute.section);
      if (activeRoute.section === 'chats' && activeRoute.subpage === 'pinned') {
        setChatFilter('pinned');
      }
      setShouldRender(true);
      const frame = window.requestAnimationFrame(() => {
        setIsVisible(true);
      });
      return () => window.cancelAnimationFrame(frame);
    }

    setIsVisible(false);
    const timer = window.setTimeout(() => {
      setShouldRender(false);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [isOpen, isInstagramActive, isSelfDevActive, activeRoute.section, activeRoute.subpage]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen, onClose]);

  const sortedConversations = useMemo(
    () => [...conversations].sort((a, b) => b.updatedAt - a.updatedAt),
    [conversations]
  );

  const pinnedConversations = useMemo(
    () => sortedConversations.filter((item) => item.pinned === true),
    [sortedConversations]
  );

  const visibleConversations =
    chatFilter === 'pinned' ? pinnedConversations : sortedConversations;

  if (!shouldRender) {
    return null;
  }

  const isDeveloperScope = scope === 'developer';
  const drawerTitle =
    title ?? (isDeveloperScope ? UI_COPY.developerChatsLabel : UI_COPY.brandName);
  const drawerNewChat = newChatLabel ?? UI_COPY.newChat;
  const drawerEmpty = emptyLabel ?? UI_COPY.noSavedConversations;

  const getSectionCount = (id: PrimarySectionId): number | null => {
    switch (id) {
      case 'chats':
        return sortedConversations.length;
      case 'projects':
        return projectsCount;
      case 'studio':
        return studioItemsCount > 0 ? studioItemsCount : null;
      case 'command':
        return pendingMemoriesCount > 0 ? pendingMemoriesCount : null;
      default:
        return null;
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={drawerTitle}
      dir="rtl"
      className={`fixed inset-0 z-40 flex justify-start ${
        isVisible ? 'pointer-events-auto' : 'pointer-events-none'
      }`}
    >
      <div
        aria-hidden="true"
        onClick={onClose}
        className={`fixed inset-0 bg-slate-950/50 backdrop-blur-xs transition-opacity duration-200 ${
          isVisible ? 'opacity-100' : 'opacity-0'
        }`}
      />

      <aside
        className={`relative z-50 flex h-full w-full max-w-[min(22rem,calc(100vw-1.5rem))] flex-col border-l border-slate-200 bg-white text-slate-900 shadow-2xl transition-transform duration-200 ease-out dark:border-white/10 dark:bg-[#0b0f19] dark:text-slate-100 sm:max-w-[21rem] ${
          isVisible ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        {/* Header */}
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-4 dark:border-white/[0.08]">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate text-base font-semibold tracking-tight">
              {drawerTitle}
            </h2>
            {isDeveloperScope && (
              <span className="shrink-0 text-[11px] font-medium text-indigo-600 dark:text-indigo-300">
                · معزول
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 dark:text-slate-400 dark:hover:bg-white/[0.07] dark:hover:text-slate-100"
          >
            {UI_COPY.close}
          </button>
        </div>

        {/* New chat primary action */}
        <div className="shrink-0 border-b border-slate-200 p-3 dark:border-white/[0.08]">
          <button
            type="button"
            onClick={() => {
              onStartNewChat();
              onClose();
            }}
            className="min-h-[42px] w-full whitespace-nowrap rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-indigo-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            {drawerNewChat}
          </button>
        </div>

        <div className="droe-scroll flex-1 overflow-y-auto overscroll-contain">
          {/* 8 Primary Sections — 2-Column Square Grid (4 equal rows) */}
          {(() => {
            const expandedSectionDef = expandedSection
              ? PRIMARY_SECTIONS.find((section) => section.id === expandedSection) ?? null
              : null;

            return (
              <nav
                aria-label="أقسام مركز التحكم الرئيسية"
                className="border-b border-slate-200 p-3 dark:border-white/[0.08]"
              >
                <p className="mb-2.5 px-0.5 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  الأقسام الرئيسية
                </p>

                <ul className="grid grid-cols-2 gap-2.5">
                  {PRIMARY_SECTIONS.map((section) => {
                    const isActive =
                      !isInstagramActive && activeRoute.section === section.id;
                    const isExpanded = expandedSection === section.id;
                    const count = getSectionCount(section.id);

                    return (
                      <li key={section.id} className="relative">
                        <button
                          type="button"
                          id={`droe-nav-${section.id}`}
                          aria-current={isActive ? 'page' : undefined}
                          onClick={() => {
                            onNavigate(section.id, section.defaultSubpage);
                            onClose();
                          }}
                          className={`group flex aspect-square w-full flex-col items-center justify-center gap-2.5 rounded-2xl border p-3 text-center transition-[transform,background-color,border-color,color,box-shadow] duration-150 ease-out active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 ${
                            isActive
                              ? 'border-indigo-500/70 bg-indigo-50/90 text-indigo-900 shadow-sm shadow-indigo-500/10 dark:border-indigo-400/50 dark:bg-indigo-500/15 dark:text-indigo-100 dark:shadow-none'
                              : 'border-slate-200/80 bg-slate-50/80 text-slate-700 hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-200 dark:hover:border-white/[0.18] dark:hover:bg-white/[0.06] dark:hover:text-white'
                          }`}
                        >
                          <span
                            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors duration-150 ${
                              isActive
                                ? 'bg-indigo-500/15 text-indigo-600 dark:bg-indigo-400/20 dark:text-indigo-200'
                                : section.requiresDeveloperScope
                                  ? 'bg-indigo-50 text-indigo-600/90 group-hover:bg-indigo-100/80 dark:bg-indigo-500/10 dark:text-indigo-300/90 dark:group-hover:bg-indigo-500/15'
                                  : 'border border-slate-200/70 bg-white text-slate-600 group-hover:border-slate-300/80 group-hover:text-slate-900 dark:border-white/[0.06] dark:bg-white/[0.04] dark:text-slate-300 dark:group-hover:bg-white/[0.08] dark:group-hover:text-white'
                            }`}
                          >
                            <PrimarySectionIcon
                              id={section.id}
                              className="h-5 w-5 shrink-0"
                            />
                          </span>
                          <span
                            className={`line-clamp-2 max-w-full px-0.5 text-[12px] leading-[1.35] text-balance ${
                              isActive ? 'font-semibold' : 'font-medium'
                            }`}
                          >
                            {section.label}
                          </span>
                        </button>

                        {count !== null && (
                          <span className="pointer-events-none absolute right-2.5 top-2 font-mono text-[10px] font-medium tabular-nums text-slate-500 dark:text-slate-400">
                            {count}
                          </span>
                        )}

                        <button
                          type="button"
                          aria-label={
                            isExpanded
                              ? `إخفاء الصفحات الفرعية لقسم ${section.label}`
                              : `عرض الصفحات الفرعية لقسم ${section.label}`
                          }
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setExpandedSection((prev) =>
                              prev === section.id ? null : section.id
                            )
                          }
                          className={`absolute left-1.5 top-1.5 inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 ${
                            isExpanded
                              ? 'bg-indigo-100/90 text-indigo-700 dark:bg-indigo-500/25 dark:text-indigo-200'
                              : 'text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-white/[0.08] dark:hover:text-slate-200'
                          }`}
                        >
                          <svg
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={1.8}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                            className={`h-3.5 w-3.5 transition-transform duration-150 ${
                              isExpanded ? 'rotate-180' : ''
                            }`}
                          >
                            <polyline points="6 9 12 15 18 9" />
                          </svg>
                        </button>
                      </li>
                    );
                  })}

                  {onOpenInstagram && (
                    <li className="relative">
                      <button
                        type="button"
                        id="droe-nav-instagram"
                        aria-current={isInstagramActive ? 'page' : undefined}
                        onClick={() => {
                          onOpenInstagram();
                          onClose();
                        }}
                        className={`group flex aspect-square w-full flex-col items-center justify-center gap-2.5 rounded-2xl border p-3 text-center transition-[transform,background-color,border-color,color,box-shadow] duration-150 ease-out active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 ${
                          isInstagramActive
                            ? 'border-indigo-500/70 bg-indigo-50/90 text-indigo-900 shadow-sm shadow-indigo-500/10 dark:border-indigo-400/50 dark:bg-indigo-500/15 dark:text-indigo-100 dark:shadow-none'
                            : 'border-slate-200/80 bg-slate-50/80 text-slate-700 hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-200 dark:hover:border-white/[0.18] dark:hover:bg-white/[0.06] dark:hover:text-white'
                        }`}
                      >
                        <span
                          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors duration-150 ${
                            isInstagramActive
                              ? 'bg-indigo-500/15 text-indigo-600 dark:bg-indigo-400/20 dark:text-indigo-200'
                              : 'border border-slate-200/70 bg-white text-slate-600 group-hover:border-slate-300/80 group-hover:text-slate-900 dark:border-white/[0.06] dark:bg-white/[0.04] dark:text-slate-300 dark:group-hover:bg-white/[0.08] dark:group-hover:text-white'
                          }`}
                        >
                          <InstagramSectionIcon className="h-5 w-5 shrink-0" />
                        </span>
                        <span
                          className={`line-clamp-2 max-w-full px-0.5 text-[12px] leading-[1.35] text-balance ${
                            isInstagramActive ? 'font-semibold' : 'font-medium'
                          }`}
                        >
                          إدارة محتوى إنستغرام
                        </span>
                      </button>
                    </li>
                  )}

                  {onOpenSelfDev && (
                    <li className="relative">
                      <button
                        type="button"
                        id="droe-nav-self-dev"
                        aria-current={isSelfDevActive ? 'page' : undefined}
                        onClick={() => {
                          onOpenSelfDev();
                          onClose();
                        }}
                        className={`group flex aspect-square w-full flex-col items-center justify-center gap-2.5 rounded-2xl border p-3 text-center transition-[transform,background-color,border-color,color,box-shadow] duration-150 ease-out active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 ${
                          isSelfDevActive
                            ? 'border-indigo-500/70 bg-indigo-50/90 text-indigo-900 shadow-sm shadow-indigo-500/10 dark:border-indigo-400/50 dark:bg-indigo-500/15 dark:text-indigo-100 dark:shadow-none'
                            : 'border-slate-200/80 bg-slate-50/80 text-slate-700 hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-slate-200 dark:hover:border-white/[0.18] dark:hover:bg-white/[0.06] dark:hover:text-white'
                        }`}
                      >
                        <span
                          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors duration-150 ${
                            isSelfDevActive
                              ? 'bg-indigo-500/15 text-indigo-600 dark:bg-indigo-400/20 dark:text-indigo-200'
                              : 'border border-slate-200/70 bg-white text-slate-600 group-hover:border-slate-300/80 group-hover:text-slate-900 dark:border-white/[0.06] dark:bg-white/[0.04] dark:text-slate-300 dark:group-hover:bg-white/[0.08] dark:group-hover:text-white'
                          }`}
                        >
                          <SelfDevSectionIcon className="h-5 w-5 shrink-0" />
                        </span>
                        <span
                          className={`line-clamp-2 max-w-full px-0.5 text-[12px] leading-[1.35] text-balance ${
                            isSelfDevActive ? 'font-semibold' : 'font-medium'
                          }`}
                        >
                          تطوير ذاتي
                        </span>
                      </button>
                    </li>
                  )}
                </ul>

                {expandedSectionDef && (
                  <div className="mt-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-2 dark:border-white/[0.08] dark:bg-white/[0.025]">
                    <div className="mb-1 flex items-center justify-between gap-2 px-1.5">
                      <span className="truncate text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        صفحات {expandedSectionDef.label}
                      </span>
                      <button
                        type="button"
                        onClick={() => setExpandedSection(null)}
                        aria-label={`إغلاق صفحات ${expandedSectionDef.label}`}
                        className="rounded-md px-1.5 py-0.5 text-[10px] font-medium text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/[0.08] dark:hover:text-slate-200"
                      >
                        إخفاء
                      </button>
                    </div>
                    <ul
                      aria-label={`صفحات ${expandedSectionDef.label}`}
                      className="flex flex-col gap-0.5"
                    >
                      {expandedSectionDef.subpages.map((sub) => {
                        const isSubActive =
                          activeRoute.section === expandedSectionDef.id &&
                          activeRoute.subpage === sub.id;
                        return (
                          <li key={sub.id}>
                            <button
                              type="button"
                              id={`droe-nav-${expandedSectionDef.id}-${sub.id}`}
                              onClick={() => {
                                if (
                                  expandedSectionDef.id === 'chats' &&
                                  sub.id === 'pinned'
                                ) {
                                  setChatFilter('pinned');
                                }
                                onNavigate(
                                  expandedSectionDef.id,
                                  sub.id as NavigationSubpage
                                );
                                onClose();
                              }}
                              className={`flex min-h-[34px] w-full items-center justify-between rounded-lg px-2.5 py-1 text-start text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 ${
                                isSubActive
                                  ? 'bg-indigo-50 font-semibold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-200'
                                  : 'text-slate-600 hover:bg-white hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.05] dark:hover:text-slate-200'
                              }`}
                            >
                              <span className="truncate">{sub.label}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </nav>
            );
          })()}

          {/* Conversations & Pinned quick access within current isolated scope */}
          <div className="p-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 dark:bg-white/[0.05]">
                <button
                  type="button"
                  onClick={() => setChatFilter('all')}
                  className={`min-h-[30px] whitespace-nowrap rounded-md px-2.5 text-[11px] font-medium transition-colors ${
                    chatFilter === 'all'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-white/[0.12] dark:text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  الدردشات ({sortedConversations.length})
                </button>
                <button
                  type="button"
                  onClick={() => setChatFilter('pinned')}
                  className={`min-h-[30px] whitespace-nowrap rounded-md px-2.5 text-[11px] font-medium transition-colors ${
                    chatFilter === 'pinned'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-white/[0.12] dark:text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  المثبتة ({pinnedConversations.length})
                </button>
              </div>
            </div>

            {visibleConversations.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-200 px-3 py-5 text-center text-xs leading-6 text-slate-500 dark:border-white/10 dark:text-slate-400">
                {chatFilter === 'pinned'
                  ? 'لا توجد محادثات مثبتة بعد. اضغط على أيقونة التثبيت بجانب أي محادثة.'
                  : drawerEmpty}
              </p>
            ) : (
              <ul
                aria-label={chatFilter === 'pinned' ? 'المحادثات المثبتة' : drawerTitle}
                className="flex flex-col gap-1.5"
              >
                {visibleConversations.map((item) => {
                  const isCurrent = item.id === activeConversationId;
                  const isPinned = item.pinned === true;
                  return (
                    <li
                      key={item.id}
                      className={`flex items-center justify-between gap-1.5 rounded-xl border p-2.5 transition-colors ${
                        isCurrent
                          ? 'border-indigo-300 bg-indigo-50/90 dark:border-indigo-400/35 dark:bg-[#151e32]'
                          : isPinned
                            ? 'border-indigo-200/70 bg-indigo-50/30 hover:bg-indigo-50/60 dark:border-indigo-400/20 dark:bg-indigo-500/[0.05] dark:hover:bg-indigo-500/[0.1]'
                            : 'border-slate-200/80 bg-slate-50/60 hover:bg-slate-100 dark:border-white/[0.07] dark:bg-white/[0.02] dark:hover:bg-white/[0.05]'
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
                        <p className="flex items-center gap-1.5 truncate text-xs font-medium text-slate-900 dark:text-slate-100">
                          {isPinned && (
                            <span
                              className="shrink-0 text-indigo-600 dark:text-indigo-300"
                              aria-label="مثبتة"
                            >
                              <PinGlyph filled />
                            </span>
                          )}
                          <span className="truncate">{item.title}</span>
                        </p>
                        <p className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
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

                      <div className="flex shrink-0 items-center gap-1">
                        {onTogglePinConversation && (
                          <button
                            type="button"
                            aria-label={isPinned ? 'إلغاء تثبيت المحادثة' : 'تثبيت المحادثة'}
                            title={isPinned ? 'إلغاء التثبيت' : 'تثبيت'}
                            onClick={() => onTogglePinConversation(item.id)}
                            className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                              isPinned
                                ? 'bg-indigo-100 text-indigo-700 hover:bg-indigo-200/80 dark:bg-indigo-500/20 dark:text-indigo-200 dark:hover:bg-indigo-500/30'
                                : 'text-slate-500 hover:bg-slate-200/70 hover:text-indigo-700 dark:text-slate-400 dark:hover:bg-white/[0.08] dark:hover:text-indigo-300'
                            }`}
                          >
                            <PinGlyph filled={isPinned} />
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label={`${UI_COPY.deleteChat}: ${item.title}`}
                          title={UI_COPY.deleteChat}
                          onClick={() => onDeleteConversation(item.id)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 dark:text-slate-400 dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
                        >
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-3.5 w-3.5">
                            <path d="M3 6h18" />
                            <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                            <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
                          </svg>
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        {/* Footer: theme switch only (clean, zero clutter) */}
        {onChangeTheme && (
          <div className="shrink-0 border-t border-slate-200 p-2.5 dark:border-white/[0.08]">
            <button
              type="button"
              onClick={() => onChangeTheme(theme === 'dark' ? 'light' : 'dark')}
              className="flex min-h-[38px] w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/[0.06]"
            >
              <span>المظهر الحالي</span>
              <span className="text-indigo-600 dark:text-indigo-300">
                {theme === 'dark' ? 'الداكن · تبديل للفاتح' : 'الفاتح · تبديل للداكن'}
              </span>
            </button>
          </div>
        )}
      </aside>
    </div>
  );
}
