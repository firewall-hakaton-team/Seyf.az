/**
 * OIDC (Keycloak, public client, code flow + PKCE S256) with tokens kept in memory only.
 * A reload loses the token and goes straight back through the IdP (SSO makes that instant).
 * There is no silent-renew iframe (the CSP has no frame-src for the IdP); renewal uses the refresh
 * token, and any renewal failure ends the session.
 */
import { InMemoryWebStorage, UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';
import { ENV } from './env';
import { endSession } from './wipe';

export interface Session {
  sub: string;
  email: string;
  name: string;
  roles: string[];
  accessToken: string;
}

let manager: UserManager | null = null;
let current: Session | null = null;

function mgr(): UserManager {
  if (manager) return manager;
  manager = new UserManager({
    authority: ENV.OIDC_AUTHORITY,
    client_id: ENV.OIDC_CLIENT_ID,
    redirect_uri: `${ENV.APP_ORIGIN}/callback`,
    post_logout_redirect_uri: `${ENV.APP_ORIGIN}/`,
    response_type: 'code',
    scope: 'openid profile email',
    // Tokens: memory only.
    userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
    // Only the short-lived PKCE/state record has to survive the redirect to the IdP and back.
    stateStore: new WebStorageStateStore({ store: window.sessionStorage }),
    automaticSilentRenew: false,
    monitorSession: false,
    loadUserInfo: false,
  });
  manager.events.addAccessTokenExpiring(() => {
    void renew();
  });
  manager.events.addAccessTokenExpired(() => endSession('expired'));
  manager.events.addSilentRenewError(() => endSession('renew-failed'));
  return manager;
}

async function renew(): Promise<void> {
  try {
    const user = await mgr().signinSilent();
    if (!user) throw new Error('no user');
    current = toSession(user);
  } catch {
    endSession('renew-failed');
  }
}

function decodeJwtPayload(token: string): Record<string, unknown> {
  const part = token.split('.')[1];
  if (!part) return {};
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '='));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function toSession(user: User): Session {
  // Roles are read from the access token's realm_access.roles for UI gating only; the API enforces them.
  const claims = decodeJwtPayload(user.access_token);
  const realm = claims.realm_access as { roles?: unknown } | undefined;
  const roles = Array.isArray(realm?.roles) ? realm.roles.filter((r): r is string => typeof r === 'string') : [];
  const p = user.profile;
  return {
    sub: p.sub,
    email: typeof p.email === 'string' ? p.email : '',
    name: typeof p.name === 'string' ? p.name : typeof p.preferred_username === 'string' ? p.preferred_username : '',
    roles,
    accessToken: user.access_token,
  };
}

/** Only same-app absolute paths are accepted as a post-login destination. */
export function safeReturnPath(p: unknown): string {
  if (typeof p !== 'string' || !p.startsWith('/') || p.startsWith('//') || p.startsWith('/\\') || p.startsWith('/callback')) return '/';
  return p;
}

export function session(): Session | null {
  return current;
}

export function accessToken(): string | null {
  return current?.accessToken ?? null;
}

// A flag (never a token) that this tab has signed in before. With it, a reload or a link opened in the
// tab goes straight back through the identity provider's single sign-on, as before the sign-in screen;
// without it (a new tab, or after signing out) the sign-in screen comes first.
const SIGNED_IN_FLAG = 'seyf-signed-in';

export function wasSignedIn(): boolean {
  try {
    return sessionStorage.getItem(SIGNED_IN_FLAG) === '1';
  } catch {
    return false;
  }
}

function setSignedIn(on: boolean): void {
  try {
    if (on) sessionStorage.setItem(SIGNED_IN_FLAG, '1');
    else sessionStorage.removeItem(SIGNED_IN_FLAG);
  } catch {
    /* private mode: the sign-in screen shows on every load */
  }
}

/** `loginHint` only pre-fills the email on the identity provider's own page; no password ever reaches this app. */
export async function signIn(returnTo: string, loginHint?: string): Promise<void> {
  if (__SEYF_HARNESS__) {
    // Test harness: no identity provider. Mark the tab as signed in and reload; harnessBoot adopts the session.
    try {
      sessionStorage.setItem('seyf-harness-user', '{}');
    } catch {
      /* private mode */
    }
    location.assign(safeReturnPath(returnTo));
    return;
  }
  const hint = loginHint?.trim();
  await mgr().signinRedirect({ state: { returnTo: safeReturnPath(returnTo) }, ...(hint ? { login_hint: hint.slice(0, 254) } : {}) });
}

export async function completeSignIn(): Promise<string> {
  const user = await mgr().signinRedirectCallback();
  current = toSession(user);
  setSignedIn(true);
  return safeReturnPath((user.state as { returnTo?: unknown } | undefined)?.returnTo);
}

export async function signOut(): Promise<void> {
  current = null;
  setSignedIn(false);
  endSession('signed-out');
  if (__SEYF_HARNESS__) {
    // Test harness: no identity provider to end the session at; forget the tab's sign-in instead.
    try {
      sessionStorage.removeItem('seyf-harness-user');
    } catch {
      /* private mode */
    }
    return;
  }
  await mgr().signoutRedirect();
}

/** Test-harness builds only (vite --mode harness); dead code in production. */
export function harnessAdoptSession(s: Session): void {
  if (!__SEYF_HARNESS__) return;
  current = s;
}
