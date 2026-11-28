import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

type Theme = 'light' | 'dark';
const STORAGE_KEY = 'maicra.theme';
const SYSTEM_QUERY = '(prefers-color-scheme: dark)';

function readPreference(): Theme | null {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === 'light' || saved === 'dark' ? saved : null;
  } catch {
    return null;
  }
}

const ThemeContext = createContext<{ theme: Theme; toggleTheme: () => void } | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const preference = useRef(readPreference());
  const [theme, setTheme] = useState<Theme>(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    const canvas = getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim();
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', canvas);
  }, [theme]);

  useEffect(() => {
    const system = window.matchMedia(SYSTEM_QUERY);
    const followSystem = () => {
      if (preference.current === null) setTheme(system.matches ? 'dark' : 'light');
    };
    const syncTabs = (event: StorageEvent) => {
      if (event.storageArea !== localStorage || (event.key !== STORAGE_KEY && event.key !== null)) return;
      preference.current = readPreference();
      setTheme(preference.current ?? (system.matches ? 'dark' : 'light'));
    };
    followSystem();
    system.addEventListener('change', followSystem);
    window.addEventListener('storage', syncTabs);
    return () => {
      system.removeEventListener('change', followSystem);
      window.removeEventListener('storage', syncTabs);
    };
  }, []);

  const value = useMemo(() => ({
    theme,
    toggleTheme: () => {
      const next = theme === 'dark' ? 'light' : 'dark';
      preference.current = next;
      setTheme(next);
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // The theme can still change for this visit without persistence.
      }
    },
  }), [theme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const theme = useContext(ThemeContext);
  if (!theme) throw new Error('useTheme must be used inside ThemeProvider');
  return theme;
}
