/**
 * Own keys in memory for this page session, plus the unlock check run on every sign-in:
 * the server's KR for our own id, the local own-key pin and the public keys re-derived from the
 * local secret keys must all agree. Our own public keys are never taken from the API.
 */
import type { MyKeysResponse } from '@seyf/contracts';
import { derivePublic, fingerprint, formatFingerprint, fromB64, verifyKeyRecord, type IdentityKeys } from '@seyf/crypto';
import { equalBytes, zero } from './bytes';
import type { UserDb } from './db';
import { onWipe } from './wipe';

let keys: IdentityKeys | null = null;
let unregister: (() => void) | null = null;

export function ownKeys(): IdentityKeys {
  if (!keys) throw new Error('keys are not unlocked');
  return keys;
}

export function hasOwnKeys(): boolean {
  return keys !== null;
}

export function holdKeys(k: IdentityKeys): void {
  dropKeys();
  keys = k;
  unregister = onWipe(dropKeys);
}

export function dropKeys(): void {
  if (keys) zero(keys.edSk, keys.xSk);
  keys = null;
  unregister?.();
  unregister = null;
}

export function ownFingerprint(): string {
  const k = ownKeys();
  return formatFingerprint(fingerprint(k.userId, k.edPk, k.xPk));
}

export type UnlockResult =
  | { ok: true; keys: IdentityKeys }
  | { ok: false; reason: 'no-local-keys' }
  | { ok: false; reason: 'mismatch'; detail: string };

/** Load keys from IndexedDB and run the own-key pin check against the server record. */
export async function unlock(db: UserDb, userId: string, server: MyKeysResponse): Promise<UnlockResult> {
  const stored = await db.getKeys();
  if (!stored) return { ok: false, reason: 'no-local-keys' };
  const pin = await db.getPin();
  if (!pin || pin.userId !== userId || stored.userId !== userId) {
    return { ok: false, reason: 'mismatch', detail: 'The key pin on this device is missing or belongs to another account.' };
  }
  let record;
  try {
    record = verifyKeyRecord(fromB64(server.keyRecord), fromB64(server.krSig), userId);
  } catch {
    return { ok: false, reason: 'mismatch', detail: 'The server returned a key record for you that does not verify.' };
  }
  const derived = derivePublic({ edSk: stored.edSk, xSk: stored.xSk });
  if (!equalBytes(derived.edPk, pin.edPk) || !equalBytes(derived.xPk, pin.xPk)) {
    return { ok: false, reason: 'mismatch', detail: 'The keys stored on this device do not match their own pin.' };
  }
  if (!equalBytes(record.edPk, pin.edPk) || !equalBytes(record.xPk, pin.xPk)) {
    return { ok: false, reason: 'mismatch', detail: 'The server’s copy of your public key differs from the key this device pinned.' };
  }
  return { ok: true, keys: { userId, edPk: derived.edPk, edSk: stored.edSk, xPk: derived.xPk, xSk: stored.xSk } };
}
