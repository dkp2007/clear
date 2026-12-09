import { useEffect, useRef, useState } from 'react';
import { SUPPORTED_LANGUAGES } from '../../shared/schema';
import type { ChatSession, Preferences } from '../types';
import { DEFAULT_PREFERENCES } from '../types';

const STORAGE_PREF_KEY = 'clear_persist_history_v1';
const STORAGE_CHATS_KEY = 'clear_chat_history_v1';
const STORAGE_THEME_KEY = 'clear_theme_v1';
const STORAGE_PREFERENCES_KEY = 'clear_preferences_v1';

function loadInitialPersistence(): { persist: boolean; chats: ChatSession[] } {
  try {
    const persist = window.localStorage.getItem(STORAGE_PREF_KEY) === 'true';
    if (!persist) return { persist: false, chats: [] };
    const raw = window.localStorage.getItem(STORAGE_CHATS_KEY);
    if (!raw) return { persist: true, chats: [] };
    const parsed = JSON.parse(raw);
    return { persist: true, chats: Array.isArray(parsed) ? (parsed as ChatSession[]) : [] };
  } catch {
    return { persist: false, chats: [] };
  }
}

function loadInitialPreferences(): Preferences {
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFERENCES_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<Preferences> | null;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_PREFERENCES;
    return {
      language: SUPPORTED_LANGUAGES.includes(parsed.language as (typeof SUPPORTED_LANGUAGES)[number])
        ? (parsed.language as Preferences['language'])
        : DEFAULT_PREFERENCES.language,
      detail: parsed.detail === 'quick' ? 'quick' : 'detailed',
      tone:
        parsed.tone === 'professional' || parsed.tone === 'concise' || parsed.tone === 'direct'
          ? parsed.tone
          : 'friendly',
      textSize:
        parsed.textSize === 'compact' || parsed.textSize === 'large'
          ? parsed.textSize
          : 'default',
      highContrast: parsed.highContrast === true,
      reducedMotion: parsed.reducedMotion === true,
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

function loadInitialTheme(): 'light' | 'dark' {
  try {
    const saved = window.localStorage.getItem(STORAGE_THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage access issues and fall back to the default theme.
  }
  return 'dark';
}

export function useWorkspacePersistence() {
  const initialState = useRef(loadInitialPersistence()).current;
  const [chats, setChats] = useState<ChatSession[]>(initialState.chats);
  const [persistLocally, setPersistLocally] = useState(initialState.persist);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => loadInitialTheme());
  const [preferences, setPreferences] = useState<Preferences>(() => loadInitialPreferences());

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        if (persistLocally) {
          window.localStorage.setItem(STORAGE_PREF_KEY, 'true');
          const sanitized = chats.map((chat) => ({
            ...chat,
            turns: chat.turns.map((turn) => ({ ...turn, imagePreviewUrl: undefined })),
          }));
          window.localStorage.setItem(STORAGE_CHATS_KEY, JSON.stringify(sanitized));
        } else {
          window.localStorage.removeItem(STORAGE_PREF_KEY);
          window.localStorage.removeItem(STORAGE_CHATS_KEY);
        }
      } catch {
        // Persistence is optional; continue with in-memory state if storage is unavailable.
      }
    }, 400);

    return () => window.clearTimeout(timer);
  }, [chats, persistLocally]);

  useEffect(() => {
    try {
      // Keep the preference marker responsive while chat history is debounced.
      if (persistLocally) window.localStorage.setItem(STORAGE_PREF_KEY, 'true');
      else window.localStorage.removeItem(STORAGE_PREF_KEY);
    } catch {
      // Persistence is optional; continue with in-memory state if storage is unavailable.
    }
  }, [persistLocally]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem(STORAGE_THEME_KEY, theme);
    } catch {
      // Ignore storage access issues.
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.text = preferences.textSize;
    document.documentElement.dataset.contrast = preferences.highContrast ? 'high' : 'normal';
    document.documentElement.dataset.motion = preferences.reducedMotion ? 'reduced' : 'auto';
    try {
      window.localStorage.setItem(STORAGE_PREFERENCES_KEY, JSON.stringify(preferences));
    } catch {
      // Ignore storage access issues.
    }
  }, [preferences]);

  return {
    chats,
    setChats,
    persistLocally,
    setPersistLocally,
    theme,
    setTheme,
    preferences,
    setPreferences,
  };
}
