import { useCallback, useState } from 'react';

export type Theme = 'dark' | 'light';
const KEY = 'seyf-theme';

/** Dark only: the design reference has no light variant, so the toggle is not offered. */
export function initialTheme(): Theme {
  return 'dark';
}

export function applyTheme(t: Theme): void {
  document.documentElement.dataset.theme = t;
}

export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const toggle = useCallback(() => {
    setTheme((t) => {
      const next: Theme = t === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      try {
        localStorage.setItem(KEY, next);
      } catch {
        /* preference only */
      }
      return next;
    });
  }, []);
  return [theme, toggle];
}
