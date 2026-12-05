/**
 * Key transparency (#27). The browser keeps a verified copy of the server's key log: every entry's
 * hash and signature are checked against the log key pinned on the first sync, entries must follow
 * on from the last verified head, and the log may never shrink. A directory key is accepted only if
 * it is the newest logged key for that user, so a key swapped in the database without a log entry,
 * including at first contact, is refused.
 */
import type { TransparencyEntry } from '@seyf/contracts';
import { fromB64, sha256, toB64, transparencyEntryHash, verifyTransparencySig } from '@seyf/crypto';
import { api } from './api';
import type { TransparencyCheckpoint, UserDb } from './db';

export class TransparencyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransparencyError';
  }
}

let inflight: Promise<TransparencyCheckpoint> | null = null;

export function syncTransparency(db: UserDb): Promise<TransparencyCheckpoint> {
  inflight ??= doSync(db).finally(() => {
    inflight = null;
  });
  return inflight;
}

async function doSync(db: UserDb): Promise<TransparencyCheckpoint> {
  const saved = await db.getTransparency();
  let cp: TransparencyCheckpoint = saved ? { ...saved, latest: { ...saved.latest } } : { publicKey: '', seq: 0, hash: toB64(new Uint8Array(32)), latest: {} };
  for (let page = 0; page < 1000; page++) {
    const r = await api.transparency(cp.seq);
    if (!cp.publicKey) cp.publicKey = r.publicKey;
    else if (r.publicKey !== cp.publicKey) throw new TransparencyError('The key transparency log is signed with a different key than before.');
    if (r.head && r.head.seq < cp.seq) throw new TransparencyError('The key transparency log is shorter than this device saw before.');
    if (r.entries.length === 0) {
      if (r.head && r.head.seq === cp.seq && r.head.hash !== cp.hash) throw new TransparencyError('The key transparency log was rewritten.');
      break;
    }
    cp = await apply(cp, r.entries);
  }
  await db.setTransparency(cp);
  return cp;
}

async function apply(cp: TransparencyCheckpoint, entries: TransparencyEntry[]): Promise<TransparencyCheckpoint> {
  const pk = fromB64(cp.publicKey);
  let { seq, hash } = cp;
  const latest = cp.latest;
  for (const e of entries) {
    if (e.seq !== seq + 1 || e.prevHash !== hash) throw new TransparencyError(`The key transparency log does not follow on at entry ${e.seq}.`);
    const h = await transparencyEntryHash(fromB64(e.prevHash), { seq: e.seq, ts: e.ts, userId: e.userId, kind: e.kind, krHash: e.krHash });
    if (toB64(h) !== e.hash || !verifyTransparencySig(pk, h, fromB64(e.sig))) throw new TransparencyError(`Entry ${e.seq} of the key transparency log does not verify.`);
    latest[e.userId] = e.kind === 'REGISTERED' ? e.krHash : null;
    seq = e.seq;
    hash = e.hash;
  }
  return { ...cp, seq, hash, latest };
}

/** true if this key record is the newest logged key for the user (re-syncs once if not yet known). */
export async function isLoggedKey(db: UserDb, userId: string, keyRecordB64: string): Promise<boolean> {
  const want = toB64(await sha256(fromB64(keyRecordB64)));
  let cp = (await db.getTransparency()) ?? (await syncTransparency(db));
  if (cp.latest[userId] === want) return true;
  cp = await syncTransparency(db);
  return cp.latest[userId] === want;
}

/** Every entry for one user as the server serves it, oldest first; syncTransparency verifies the chain. */
export async function historyOf(userId: string): Promise<TransparencyEntry[]> {
  const out: TransparencyEntry[] = [];
  let after = 0;
  for (let page = 0; page < 1000; page++) {
    const r = await api.transparency(after);
    if (r.entries.length === 0) break;
    for (const e of r.entries) if (e.userId === userId) out.push(e);
    after = r.entries[r.entries.length - 1]!.seq;
  }
  return out;
}
