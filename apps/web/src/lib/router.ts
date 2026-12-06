/** A tiny history-API router. No library: a handful of fixed routes. */
import { useSyncExternalStore } from 'react';

export type Route =
  | { name: 'inbox' }
  | { name: 'sent' }
  | { name: 'send' }
  | { name: 'transfer'; id: string }
  | { name: 'onboarding' }
  | { name: 'recover' }
  | { name: 'audit' }
  | { name: 'admin' }
  | { name: 'approvals' }
  | { name: 'contacts' }
  | { name: 'drive'; dirId: string | null }
  | { name: 'callback' }
  | { name: 'guest'; linkId: string }
  | { name: 'requests' }
  | { name: 'guardian-requests' }
  | { name: 'request-upload'; requestId: string }
  | { name: 'settings'; section: 'security' | 'devices' | null }
  | { name: 'not-found' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function parseRoute(path: string): Route {
  const p = path.replace(/\/+$/, '') || '/';
  switch (p) {
    case '/':
      return { name: 'inbox' };
    case '/sent':
      return { name: 'sent' };
    case '/send':
      return { name: 'send' };
    case '/onboarding':
      return { name: 'onboarding' };
    case '/recover':
      return { name: 'recover' };
    case '/audit':
      return { name: 'audit' };
    case '/admin':
      return { name: 'admin' };
    case '/approvals':
      return { name: 'approvals' };
    case '/contacts':
      return { name: 'contacts' };
    case '/drive':
      return { name: 'drive', dirId: null };
    case '/callback':
      return { name: 'callback' };
    case '/requests':
      return { name: 'requests' };
    case '/guardian-requests':
      return { name: 'guardian-requests' };
    case '/settings':
      return { name: 'settings', section: null };
    case '/settings/security':
      return { name: 'settings', section: 'security' };
    case '/settings/devices':
      return { name: 'settings', section: 'devices' };
  }
  const m = /^\/t\/([^/]+)$/.exec(p);
  if (m && UUID.test(m[1] ?? '')) return { name: 'transfer', id: m[1] as string };
  const g = /^\/g\/([^/]+)$/.exec(p);
  if (g && UUID.test(g[1] ?? '')) return { name: 'guest', linkId: g[1] as string };
  const rq = /^\/r\/([^/]+)$/.exec(p);
  if (rq && UUID.test(rq[1] ?? '')) return { name: 'request-upload', requestId: rq[1] as string };
  const d = /^\/drive\/([^/]+)$/.exec(p);
  if (d && UUID.test(d[1] ?? '')) return { name: 'drive', dirId: d[1] as string };
  return { name: 'not-found' };
}

const EVT = 'seyf:navigate';

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  if (opts.replace) history.replaceState(null, '', to);
  else history.pushState(null, '', to);
  window.dispatchEvent(new Event(EVT));
  window.scrollTo({ top: 0 });
}

function subscribe(cb: () => void): () => void {
  window.addEventListener('popstate', cb);
  window.addEventListener(EVT, cb);
  return () => {
    window.removeEventListener('popstate', cb);
    window.removeEventListener(EVT, cb);
  };
}

export function usePath(): string {
  return useSyncExternalStore(subscribe, () => location.pathname);
}

export function useRoute(): Route {
  return parseRoute(usePath());
}
