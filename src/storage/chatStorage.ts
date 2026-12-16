import { APP_CONFIG, type AppTheme } from '../config/appConfig';
import type { Conversation } from '../types/chat';

export function loadStoredTheme(): AppTheme {
  try {
    const raw = window.localStorage.getItem(APP_CONFIG.storageKeys.theme);
    return raw === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function saveStoredTheme(theme: AppTheme): void {
  try {
    window.localStorage.setItem(APP_CONFIG.storageKeys.theme, theme);
  } catch {
    // Ignore storage quota / private mode failures gracefully
  }
}

export function loadStoredConversations(): Conversation[] {
  try {
    const raw = window.localStorage.getItem(APP_CONFIG.storageKeys.conversations);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Conversation[]) : [];
  } catch {
    return [];
  }
}

export function saveStoredConversations(conversations: Conversation[]): void {
  try {
    window.localStorage.setItem(
      APP_CONFIG.storageKeys.conversations,
      JSON.stringify(conversations)
    );
  } catch {
    // Ignore storage quota failures gracefully
  }
}

export function loadActiveConversationId(): string | null {
  try {
    return window.localStorage.getItem(APP_CONFIG.storageKeys.activeConversationId);
  } catch {
    return null;
  }
}

export function saveActiveConversationId(id: string | null): void {
  try {
    if (id) {
      window.localStorage.setItem(APP_CONFIG.storageKeys.activeConversationId, id);
    } else {
      window.localStorage.removeItem(APP_CONFIG.storageKeys.activeConversationId);
    }
  } catch {
    // Ignore storage failures gracefully
  }
}
