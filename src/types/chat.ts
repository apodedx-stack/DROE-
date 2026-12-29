export type MessageRole = 'user' | 'assistant';

export type TextDirection = 'rtl' | 'ltr';

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  direction: TextDirection;
  timestamp: string;
  isError?: boolean;
}

export type ConversationKind = 'chat' | 'developer';

export interface Conversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
  kind?: ConversationKind;
  projectId?: string;
  pinned?: boolean;
}
