/**
 * What the app does on load before anything renders, so a signed-in user never sees the sign-in page.
 *
 * - callback:  back from the identity provider; finish the sign-in (or learn there is no session).
 * - continue:  a token is already in memory.
 * - resume:    this tab signed in before; go back through single sign-on.
 * - probe:     a new tab: ask the identity provider once, without any prompt (`prompt=none`), whether the
 *              browser already has a session. Yes: straight to the app. No: the sign-in page.
 * - signin:    already asked in this tab, or signed out here: show the sign-in page and wait for a click.
 */
export type BootAction = 'callback' | 'continue' | 'resume' | 'probe' | 'signin';

export interface BootState {
  isCallback: boolean;
  hasSession: boolean;
  signedInBefore: boolean;
  probed: boolean;
}

export function bootAction(s: BootState): BootAction {
  if (s.isCallback) return 'callback';
  if (s.hasSession) return 'continue';
  if (s.signedInBefore) return 'resume';
  if (!s.probed) return 'probe';
  return 'signin';
}

/** Identity provider answers to a `prompt=none` request that mean "nobody is signed in here". */
const NO_SESSION = new Set(['login_required', 'interaction_required', 'consent_required', 'account_selection_required']);

export function isNoSessionError(e: unknown): boolean {
  const code = (e as { error?: unknown } | null)?.error;
  return typeof code === 'string' && NO_SESSION.has(code);
}
