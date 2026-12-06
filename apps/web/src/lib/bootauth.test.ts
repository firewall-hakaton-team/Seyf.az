import { describe, expect, it } from 'vitest';
import { bootAction, isNoSessionError } from './bootauth';

const base = { isCallback: false, hasSession: false, signedInBefore: false, probed: false };

describe('bootAction (auth bounce)', () => {
  it('a new tab asks the identity provider silently before showing any sign-in page', () => {
    expect(bootAction(base)).toBe('probe');
  });
  it('a signed-in user goes straight to the app', () => {
    expect(bootAction({ ...base, hasSession: true })).toBe('continue');
    expect(bootAction({ ...base, signedInBefore: true })).toBe('resume');
  });
  it('the sign-in page shows only after the silent check said nobody is signed in, or after sign-out', () => {
    expect(bootAction({ ...base, probed: true })).toBe('signin');
  });
  it('a callback is always finished first', () => {
    expect(bootAction({ ...base, isCallback: true, probed: true })).toBe('callback');
  });
  it('never probes twice in one tab', () => {
    for (const signedInBefore of [false, true]) expect(bootAction({ ...base, probed: true, signedInBefore })).not.toBe('probe');
  });
});

describe('isNoSessionError', () => {
  it('recognises the prompt=none answers', () => {
    expect(isNoSessionError({ error: 'login_required' })).toBe(true);
    expect(isNoSessionError({ error: 'interaction_required' })).toBe(true);
  });
  it('treats anything else as a real failure', () => {
    expect(isNoSessionError({ error: 'invalid_request' })).toBe(false);
    expect(isNoSessionError(new Error('network'))).toBe(false);
    expect(isNoSessionError(null)).toBe(false);
  });
});
