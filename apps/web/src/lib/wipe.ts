/**
 * Session teardown. On any 401, renew failure or token expiry: every holder of secret or plaintext
 * material drops it (keys are zeroed, decrypted bytes released, the viewer frame unmounted), then the
 * app goes back to sign-in. Keys stay on disk in IndexedDB — that is the documented design — but
 * nothing remains in this page's memory.
 */
export type EndReason = 'unauthorized' | 'renew-failed' | 'expired' | 'signed-out';

const holders = new Set<() => void>();
let ended = false;
let handler: ((reason: EndReason) => void) | null = null;

/** Register a wipe callback; returns the unregister function. */
export function onWipe(fn: () => void): () => void {
  holders.add(fn);
  return () => {
    holders.delete(fn);
  };
}

export function setSessionEndHandler(fn: (reason: EndReason) => void): void {
  handler = fn;
}

export function sessionEnded(): boolean {
  return ended;
}

export function endSession(reason: EndReason): void {
  if (ended) return;
  ended = true;
  for (const fn of holders) {
    try {
      fn();
    } catch {
      /* keep wiping */
    }
  }
  holders.clear();
  handler?.(reason);
}
