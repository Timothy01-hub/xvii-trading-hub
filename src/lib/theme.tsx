import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, getAuthToken, reportClientError } from './api';
import type { ThemePreference } from '../types/foundation';

const THEME_STORAGE_KEY = 'xvii_theme';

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
    const val = localStorage.getItem(THEME_STORAGE_KEY);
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
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', isDark ? '#090d16' : '#047857');
    }
  } catch (err) {
    reportClientError('theme.applyDom', err);
  }
  return isDark ? 'dark' : 'light';
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [themePreference, setPrefState] = useState<ThemePreference>(() => readStoredPreference());
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() => applyThemeToDom(readStoredPreference()));

  useEffect(() => {
    setResolvedTheme(applyThemeToDom(themePreference));
    try {
      localStorage.setItem(THEME_STORAGE_KEY, themePreference);
    } catch (err) {
      reportClientError('theme.writeLocal', err);
    }
  }, [themePreference]);

  useEffect(() => {
    if (themePreference !== 'system' || typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setResolvedTheme(applyThemeToDom('system'));
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [themePreference]);

  const setThemePreference = useCallback((pref: ThemePreference) => {
    setPrefState(pref);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, pref);
    } catch (err) {
      reportClientError('theme.saveLocalFallback', err);
    }

    if (getAuthToken()) {
      apiFetch('/api/profile/theme', {
        method: 'PUT',
        body: { themePreference: pref },
        retries: 1,
      }).catch((err) => {
        // Silent fallback: keep local preference and log error without breaking the page
        reportClientError('theme.saveProfile', err, { pref });
      });
    }
  }, []);

  const syncFromProfile = useCallback((pref: ThemePreference | undefined) => {
    if (pref === 'light' || pref === 'dark' || pref === 'system') {
      setPrefState(pref);
    }
  }, []);

  return (
    <ThemeContext.Provider value={{ themePreference, resolvedTheme, setThemePreference, syncFromProfile }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
