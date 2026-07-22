import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type Theme = 'light' | 'dark';

interface ThemeContextValue {
  theme: Theme;
  toggle: () => void;
  setTheme: (t: Theme) => void;
  /** True once the user has explicitly picked a theme (vs. following the OS). */
  isExplicit: boolean;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);
const STORAGE_KEY = 'earthlens-theme';

function systemTheme(): Theme {
  return globalThis.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function savedTheme(): Theme | null {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === 'light' || saved === 'dark' ? saved : null;
  } catch {
    return null; // private mode / storage disabled
  }
}

/** Keep the document in sync: attribute, colour-scheme, and the browser chrome. */
function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.style.colorScheme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'light' ? '#f2f6fb' : '#030508');
}

export function ThemeProvider({ children }: Readonly<{ children: React.ReactNode }>) {
  // The inline script in index.html has already applied the right theme before
  // first paint; mirror its logic so React starts from the same value.
  const [theme, setThemeState] = useState<Theme>(() => savedTheme() ?? systemTheme());
  const [isExplicit, setIsExplicit] = useState<boolean>(() => savedTheme() !== null);

  // Apply on change. Crucially we do NOT write to localStorage here — doing so
  // would persist a preference the user never expressed, permanently detaching
  // the app from the OS setting.
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  // Follow the OS for as long as the user hasn't chosen for themselves.
  useEffect(() => {
    if (isExplicit) return;
    const mq = globalThis.matchMedia('(prefers-color-scheme: light)');
    const onChange = (e: MediaQueryListEvent) => setThemeState(e.matches ? 'light' : 'dark');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [isExplicit]);

  const choose = useCallback((t: Theme) => {
    setThemeState(t);
    setIsExplicit(true);
    try {
      localStorage.setItem(STORAGE_KEY, t);
    } catch {
      /* storage unavailable — the session still honours the choice */
    }
  }, []);

  // Toggling is just choosing the opposite theme — delegate so the
  // "persist an explicit choice" logic lives in exactly one place.
  const toggle = useCallback(() => {
    choose(theme === 'dark' ? 'light' : 'dark');
  }, [theme, choose]);

  const value = useMemo(() => ({ theme, toggle, setTheme: choose, isExplicit }), [theme, toggle, choose, isExplicit]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}
