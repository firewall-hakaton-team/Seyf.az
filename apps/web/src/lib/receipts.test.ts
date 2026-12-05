import { describe, expect, it } from 'vitest';
import type { TransferReceiptsResponse, UserKeyResponse } from '@seyf/contracts';
import { encryptTransfer, generateIdentity, randomUuidV4, ready, signReceipt, toB64 } from '@seyf/crypto';
import { checkReceipts } from './receipts';

await ready();

const sender = generateIdentity(randomUuidV4());
const rauf = generateIdentity(randomUuidV4());
const kamran = generateIdentity(randomUuidV4());
const transferId = randomUuidV4();
const file = new TextEncoder().encode('report');
const out = encryptTransfer({
  transferId,
  sender: sender.keys,
  createdAt: '2026-12-05T14:00:00Z',
  expiresAt: '2099-01-01T00:00:00Z',
  maxOpens: 1,
  label: 'confidential',
  recipients: [rauf, kamran].map((r) => ({ userId: r.keys.userId, edPk: r.keys.edPk, xPk: r.keys.xPk })),
  file,
  meta: { name: 'r.txt', type: 'text/plain', size: file.length },
});
const openedAt = new Date('2026-12-05T18:00:00.000Z');

const keyOf = (id: ReturnType<typeof generateIdentity>): UserKeyResponse => ({
  userId: id.keys.userId,
  email: 'x@seyf.local',
  displayName: 'x',
  keyRecord: toB64(id.keyRecord),
  krSig: toB64(id.krSig),
});

function stored(ids: ReturnType<typeof generateIdentity>[]): TransferReceiptsResponse {
  return {
    manifest: toB64(out.manifestBytes),
    manifestSig: toB64(out.manifestSig),
    receipts: ids.map((id) => {
      const r = signReceipt(id.keys, transferId, out.manifestBytes, openedAt);
      return { userId: id.keys.userId, receipt: toB64(r.receipt), sig: toB64(r.sig) };
    }),
  };
}

const deps = (res: TransferReceiptsResponse, keys: Record<string, UserKeyResponse>) => ({
  receipts: async () => res,
  userKey: async (userId: string) => keys[userId]!,
});

const allKeys = { [rauf.keys.userId]: keyOf(rauf), [kamran.keys.userId]: keyOf(kamran) };

describe('checkReceipts', () => {
  it('verifies every stored receipt against the manifest the sender signed', async () => {
    const r = await checkReceipts(transferId, sender.keys.edPk, deps(stored([rauf, kamran]), allKeys));
    expect(r.get(rauf.keys.userId)).toEqual({ state: 'verified', openedAt });
    expect(r.get(kamran.keys.userId)).toEqual({ state: 'verified', openedAt });
  });

  it('shows a tampered receipt row as invalid and leaves the others verified', async () => {
    const res = stored([rauf, kamran]);
    const row = Uint8Array.from(atob(res.receipts[0]!.receipt), (c) => c.charCodeAt(0));
    row[150]! ^= 0x01;
    res.receipts[0] = { ...res.receipts[0]!, receipt: toB64(row) };
    const r = await checkReceipts(transferId, sender.keys.edPk, deps(res, allKeys));
    expect(r.get(rauf.keys.userId)).toEqual({ state: 'invalid', reason: 'BAD_RECEIPT' });
    expect(r.get(kamran.keys.userId)?.state).toBe('verified');
  });

  it('refuses a receipt row moved to another recipient', async () => {
    const res = stored([rauf]);
    res.receipts[0] = { ...res.receipts[0]!, userId: kamran.keys.userId };
    const r = await checkReceipts(transferId, sender.keys.edPk, deps(res, allKeys));
    expect(r.get(kamran.keys.userId)?.state).toBe('invalid');
  });

  it('refuses a manifest the sender did not sign', async () => {
    const r = await checkReceipts(transferId, kamran.keys.edPk, deps(stored([rauf]), allKeys));
    expect(r.get(rauf.keys.userId)).toEqual({ state: 'invalid', reason: 'BAD_SIGNATURE' });
  });

  it('reports a recipient whose key changed after sending', async () => {
    const reset = generateIdentity(rauf.keys.userId);
    const r = await checkReceipts(transferId, sender.keys.edPk, deps(stored([reset]), { [rauf.keys.userId]: keyOf(reset) }));
    expect(r.get(rauf.keys.userId)).toEqual({ state: 'key-changed' });
  });
});
