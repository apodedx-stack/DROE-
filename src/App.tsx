import { useEffect, useState } from 'react';
import { AmbientBackdrop } from './components/AmbientBackdrop';
import { ConversationsDrawer } from './components/ConversationsDrawer';
import { ConversationView } from './components/ConversationView';
import { MessageComposer } from './components/MessageComposer';
import { SettingsSheet } from './components/SettingsSheet';
import { TopBar } from './components/TopBar';
import { WelcomeView } from './components/WelcomeView';
import { useConversations } from './hooks/useConversations';
import { useTheme } from './hooks/useTheme';
import { initializeAndroidBridge } from './platform/androidBridge';

export default function App() {
  const { theme, setTheme } = useTheme();
  const {
    conversations,
    activeConversationId,
    messages,
    input,
    setInput,
    isGenerating,
    sendMessage,
    stopGeneration,
    startNewChat,
    selectConversation,
    deleteConversation,
  } = useConversations();

  const [isConversationsOpen, setIsConversationsOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  useEffect(() => {
    void initializeAndroidBridge(theme);
    // Run once on native Android startup
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasMessages = messages.length > 0;

  return (
    <div className="relative flex h-dvh flex-col overflow-hidden bg-[#f8fafc] text-slate-900 dark:bg-[#07090f] dark:text-slate-100">
      <AmbientBackdrop />

      <TopBar
        hasMessages={hasMessages}
        onStartNewChat={startNewChat}
        onOpenConversations={() => setIsConversationsOpen(true)}
        onOpenSettings={() => setIsSettingsOpen(true)}
      />

      <main className="droe-scroll relative z-10 flex flex-1 flex-col overflow-y-auto overscroll-contain">
        {hasMessages ? (
          <ConversationView
            messages={messages}
            isGenerating={isGenerating}
          />
        ) : (
          <WelcomeView />
        )}
      </main>

      <MessageComposer
        value={input}
        onChange={setInput}
        onSubmit={() => {
          void sendMessage();
        }}
        onStop={stopGeneration}
        isGenerating={isGenerating}
      />

      <ConversationsDrawer
        isOpen={isConversationsOpen}
        conversations={conversations}
        activeConversationId={activeConversationId}
        onClose={() => setIsConversationsOpen(false)}
        onSelectConversation={selectConversation}
        onDeleteConversation={deleteConversation}
        onStartNewChat={startNewChat}
      />

      <SettingsSheet
        isOpen={isSettingsOpen}
        theme={theme}
        onChangeTheme={setTheme}
        onClose={() => setIsSettingsOpen(false)}
      />
    </div>
  );
}
