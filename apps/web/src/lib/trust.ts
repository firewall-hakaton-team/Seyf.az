/**
 * Key-directory trust (docs/crypto-spec.md §1, "Key directory rules").
 * Fetching a contact: verify kr_sig under the ed_pk inside KR; require the user id to equal the one
 * asked for; compute the fingerprint; compare with the local pin.
 *   no pin        → "first contact — not verified" (the pin is recorded)
 *   pin, same fp  → pinned (or verified, if the user compared it in person)
 *   pin, other fp → CHANGED: blocked until the user explicitly accepts, which is logged locally
 */
import type { PublicKeyRecord } from '@seyf/contracts';
import { fingerprint, formatFingerprint, fromB64, verifyKeyRecord } from '@seyf/crypto';
import { equalBytes } from './bytes';
import type { ContactPin, UserDb } from './db';
import { isLoggedKey, TransparencyError } from './transparency';

export type TrustState = 'verified' | 'pinned' | 'first-contact' | 'changed';

export interface CheckedContact {
  userId: string;
  email: string;
  displayName: string;
  edPk: Uint8Array;
  xPk: Uint8Array;
  fp: Uint8Array;
  fpText: string;
  trust: TrustState;
  /** the pin as it was BEFORE this check (for a changed key: the old fingerprint) */
  previous: ContactPin | null;
}

export class TrustError extends Error {
  constructor(
    readonly code: 'BAD_KEY_RECORD' | 'WRONG_USER' | 'NOT_LOGGED' | 'LOG_INVALID',
    message: string,
  ) {
    super(message);
    this.name = 'TrustError';
  }
}

/** Verify a directory record and classify it against the local pin. Records first contacts. */
export async function checkContact(db: UserDb, rec: PublicKeyRecord, expectedUserId: string): Promise<CheckedContact> {
  if (rec.userId !== expectedUserId) throw new TrustError('WRONG_USER', 'The directory returned a record for a different user.');
  let parsed;
  try {
    parsed = verifyKeyRecord(fromB64(rec.keyRecord), fromB64(rec.krSig), expectedUserId);
  } catch {
    throw new TrustError('BAD_KEY_RECORD', 'The key record from the directory failed signature verification.');
  }
  // Key transparency (#27): the key must be the newest one in the signed log, even at first contact.
  let logged: boolean;
  try {
    logged = await isLoggedKey(db, expectedUserId, rec.keyRecord);
  } catch (e) {
    if (e instanceof TransparencyError) throw new TrustError('LOG_INVALID', e.message);
    throw e;
  }
  if (!logged) throw new TrustError('NOT_LOGGED', 'This key is not in the key transparency log, so the server may be substituting it.');
  const fp = fingerprint(expectedUserId, parsed.edPk, parsed.xPk);
  const fpText = formatFingerprint(fp);
  const pin = (await db.getContact(expectedUserId)) ?? null;
  const now = new Date().toISOString();

  let trust: TrustState;
  if (!pin) {
    trust = 'first-contact';
    await db.putContact({
      userId: expectedUserId,
      fp,
      fpText,
      email: rec.email,
      displayName: rec.displayName,
      firstSeen: now,
      lastSeen: now,
      verified: false,
      verifiedAt: null,
    });
    await db.log({ kind: 'first-contact', userId: expectedUserId, email: rec.email, oldFp: null, newFp: fpText });
  } else if (equalBytes(pin.fp, fp)) {
    trust = pin.verified ? 'verified' : 'pinned';
    await db.putContact({ ...pin, lastSeen: now, email: rec.email, displayName: rec.displayName });
  } else {
    trust = 'changed';
  }

  return {
    userId: expectedUserId,
    email: rec.email,
    displayName: rec.displayName,
    edPk: parsed.edPk,
    xPk: parsed.xPk,
    fp,
    fpText,
    trust,
    previous: pin,
  };
}

/** The explicit acknowledgement step for a changed key. Logged locally; the new pin starts unverified. */
export async function acceptKeyChange(db: UserDb, c: CheckedContact, comparedOutOfBand: boolean): Promise<CheckedContact> {
  const now = new Date().toISOString();
  await db.putContact({
    userId: c.userId,
    fp: c.fp,
    fpText: c.fpText,
    email: c.email,
    displayName: c.displayName,
    firstSeen: now,
    lastSeen: now,
    verified: comparedOutOfBand,
    verifiedAt: comparedOutOfBand ? now : null,
  });
  await db.log({ kind: 'key-change-accepted', userId: c.userId, email: c.email, oldFp: c.previous?.fpText ?? null, newFp: c.fpText });
  return { ...c, trust: comparedOutOfBand ? 'verified' : 'pinned', previous: null };
}

export async function setVerified(db: UserDb, pin: ContactPin, verified: boolean): Promise<ContactPin> {
  const next: ContactPin = { ...pin, verified, verifiedAt: verified ? new Date().toISOString() : null };
  await db.putContact(next);
  await db.log({ kind: verified ? 'marked-verified' : 'unmarked-verified', userId: pin.userId, email: pin.email, oldFp: null, newFp: pin.fpText });
  return next;
}
