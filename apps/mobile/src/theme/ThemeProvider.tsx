import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { getSyncKv, setSyncKv } from '@/db/repositories';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import { useAuthStore } from '@/store/authStore';
import { DARK_TOKENS, LIGHT_TOKENS, type ThemeMode, type ThemeTokens } from './tokens';

const UI_THEME_MODE_KV_KEY = 'ui_theme_mode';

interface ThemeContextValue {
  tokens: ThemeTokens;
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  toggleMode: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function isThemeMode(value: string | null | undefined): value is ThemeMode {
  return value === 'dark' || value === 'light';
}

export function ThemeProvider({
  children,
  initialMode = 'dark',
}: {
  children: React.ReactNode;
  initialMode?: ThemeMode;
}) {
  const [mode, setModeState] = useState<ThemeMode>(initialMode);
  const userThemeMode = useAuthStore((s) => s.user?.themeMode);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const didHydrateLocalRef = useRef(false);
  const lastSyncedUserModeRef = useRef<string | null>(null);

  useEffect(() => {
    if (didHydrateLocalRef.current) return;
    didHydrateLocalRef.current = true;
    const runtime = getAppRuntime();
    if (!runtime) return;
    try {
      const saved = getSyncKv(runtime.db, UI_THEME_MODE_KV_KEY);
      if (isThemeMode(saved)) {
        setModeState(saved);
      }
    } catch {
      // Non-fatal when local storage isn't ready yet.
    }
  }, []);

  useEffect(() => {
    if (!userId || !isThemeMode(userThemeMode)) {
      lastSyncedUserModeRef.current = null;
      return;
    }
    const signature = `${userId}:${userThemeMode}`;
    if (lastSyncedUserModeRef.current === signature) return;
    lastSyncedUserModeRef.current = signature;
    setModeState(userThemeMode);
    const runtime = getAppRuntime();
    if (runtime) {
      try {
        setSyncKv(runtime.db, UI_THEME_MODE_KV_KEY, userThemeMode);
      } catch {
        // Ignore persistence failures in offline/mock runtimes.
      }
    }
  }, [userId, userThemeMode]);

  const applyMode = useCallback(
    (nextMode: ThemeMode) => {
      setModeState(nextMode);
      const runtime = getAppRuntime();
      if (runtime) {
        try {
          setSyncKv(runtime.db, UI_THEME_MODE_KV_KEY, nextMode);
        } catch {
          // Ignore local SQLite write errors.
        }
      }
      if (isAuthenticated && userId) {
        lastSyncedUserModeRef.current = `${userId}:${nextMode}`;
        void useAuthStore
          .getState()
          .updateProfile({ themeMode: nextMode })
          .catch(() => {
            // Non-blocking offline persistence; local sync_kv keeps the choice.
          });
      }
    },
    [isAuthenticated, userId]
  );

  const toggleMode = useCallback(() => {
    const next: ThemeMode = mode === 'dark' ? 'light' : 'dark';
    applyMode(next);
  }, [mode, applyMode]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      tokens: mode === 'dark' ? DARK_TOKENS : LIGHT_TOKENS,
      mode,
      setMode: applyMode,
      toggleMode,
    }),
    [mode, applyMode, toggleMode]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used inside ThemeProvider');
  }
  return ctx;
}
