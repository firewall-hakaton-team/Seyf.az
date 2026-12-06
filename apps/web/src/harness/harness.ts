/**
 * TEST HARNESS ONLY — compiled exclusively by `vite build --mode harness`.
 * Replaces the OIDC sign-in with a fixed session so the rest of the app (crypto, IndexedDB, viewer
 * frame, API client) can be exercised in a browser without Keycloak. The API is expected to be
 * mocked by the test runner. Production builds never contain this module (see scripts/check-dist).
 */
import { harnessAdoptSession, type Session } from '../lib/auth';

const DEFAULT: Session = {
  sub: '6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60',
  email: 'leyla@seyf.local',
  name: 'Leyla Məmmədova',
  roles: [],
  accessToken: 'harness:6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60',
};

export function harnessBoot(): void {
  // Signed in only when the tab says so (the test runner sets it, or the sign-in screen does).
  let s: Session | null = null;
  try {
    const raw = sessionStorage.getItem('seyf-harness-user');
    if (raw) s = { ...DEFAULT, ...(JSON.parse(raw) as Partial<Session>) };
  } catch {
    /* signed out */
  }
  if (s) harnessAdoptSession(s);
  document.documentElement.dataset.harness = 'true';
}
