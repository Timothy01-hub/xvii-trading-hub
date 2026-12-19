import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, getAuthToken, reportClientError } from './api';
import type { ThemePreference } from '../types/foundation';

const THEME_STORAGE_KEY = 'xvii-theme';
const LEGACY_THEME_STORAGE_KEY = 'xvii_theme';

interface ThemeContextValue {
  themePreference: ThemePreference;
  resolvedTheme: 'light' | 'dark';
  setThemePreference: (pref: ThemePreference) => void;
  syncFromProfile: (pref: ThemePreference | undefined) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  themePreference: 'system',
  resolvedTheme: 'light',
  setThemePreference: () => {},
  syncFromProfile: () => {},
});

function getSystemDark(): boolean {
  try {
    return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

function readStoredPreference(): ThemePreference {
  try {
    const val = localStorage.getItem(THEME_STORAGE_KEY) || localStorage.getItem(LEGACY_THEME_STORAGE_KEY);
    if (val === 'light' || val === 'dark' || val === 'system') return val;
  } catch (err) {
    reportClientError('theme.readLocal', err);
  }
  return 'system';
}

function applyThemeToDom(pref: ThemePreference): 'light' | 'dark' {
  const isDark = pref === 'dark' || (pref === 'system' && getSystemDark());
  try {
    const root = document.documentElement;
    root.classList.toggle('dark', isDark);
    root.style.colorScheme = isDark ? 'dark' : 'light';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', isDark ? '#080b11' : '#f7f5f0');
    }
  } catch (err) {
    reportClientError('theme.applyDom', err);
  }
  return isDark ? 'dark' : 'light';
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [themePreference, setThemePreferenceState] = useState<ThemePreference>(() => readStoredPreference());
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() => applyThemeToDom(readStoredPreference()));

  useEffect(() => {
    setResolvedTheme(applyThemeToDom(themePreference));
    if (themePreference !== 'system') return;

    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = () => {
      setResolvedTheme(applyThemeToDom('system'));
    };
    media.addEventListener('change', handleChange);
    return () => media.removeEventListener('change', handleChange);
  }, [themePreference]);

  const persistLocal = (pref: ThemePreference) => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, pref);
      localStorage.setItem(LEGACY_THEME_STORAGE_KEY, pref);
    } catch (err) {
      reportClientError('theme.writeLocal', err);
    }
  };

  const setThemePreference = useCallback((pref: ThemePreference) => {
    setThemePreferenceState(pref);
    persistLocal(pref);
    setResolvedTheme(applyThemeToDom(pref));

    if (getAuthToken()) {
      apiFetch('/api/auth/theme', {
        method: 'PATCH',
        body: { themePreference: pref },
      }).catch((err) => {
        reportClientError('theme.persistServer', err);
      });
    }
  }, []);

  const syncFromProfile = useCallback((pref: ThemePreference | undefined) => {
    if (pref === 'light' || pref === 'dark' || pref === 'system') {
      setThemePreferenceState(pref);
      persistLocal(pref);
      setResolvedTheme(applyThemeToDom(pref));
    }
  }, []);

  return (
    <ThemeContext.Provider
      value={{
        themePreference,
        resolvedTheme,
        setThemePreference,
        syncFromProfile,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
