import { useCallback, useState } from 'react';

export type Theme = 'dark' | 'light';
const KEY = 'seyf-theme';

/** Dark unless the person chose light with the switch in the navbar. */
export function initialTheme(): Theme {
  try {
    return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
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
