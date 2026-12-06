import { useCallback, useEffect, useState } from 'react';

/** The user's choice; 'system' follows the operating system's light or dark setting. */
export type ThemePref = 'system' | 'light' | 'dark';
const KEY = 'seyf-theme'; // a display preference, nothing else

export function initialTheme(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

const systemDark = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;

export function applyTheme(t: ThemePref): void {
  const dark = t === 'dark' || (t === 'system' && systemDark());
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

export function useTheme(): [ThemePref, (t: ThemePref) => void] {
  const [theme, set] = useState<ThemePref>(initialTheme);
  useEffect(() => {
    applyTheme(theme);
    if (theme !== 'system' || typeof matchMedia !== 'function') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => applyTheme('system');
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [theme]);
  const choose = useCallback((t: ThemePref) => {
    set(t);
    try {
      if (t === 'system') localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, t);
    } catch {
      /* preference only */
    }
  }, []);
  return [theme, choose];
}
