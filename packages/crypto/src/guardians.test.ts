import { describe, expect, it } from 'vitest';
import {
  approveRecovery,
  generateIdentity,
  randomUuidV4,
  ready,
  recoverWithGuardians,
  recoveryRequestCode,
  recoveryRequestKeys,
  setupGuardians,
  verifyKeyRecord,
  type IdentityKeys,
} from './index.js';
import { gfInv, gfMul, shamirCombine, shamirSplit } from './internal.js';
import { expectFail, party } from './testkit.js';

await ready();

const pub = (k: IdentityKeys) => ({ userId: k.userId, edPk: k.edPk, xPk: k.xPk });

function world() {
  const g = generateIdentity(randomUuidV4());
  const owner = g.keys;
  const record = verifyKeyRecord(g.keyRecord, g.krSig, owner.userId);
  const guardians = Array.from({ length: 5 }, () => party());
  const setupId = randomUuidV4();
  const setup = setupGuardians({ self: owner, setupId, guardians: guardians.map(pub) });
  const requestId = randomUuidV4();
  const req = recoveryRequestKeys();
  const approve = (i: number, over: { requestPk?: Uint8Array; requestId?: string } = {}) =>
    approveRecovery({
      self: guardians[i]!,
      ownerId: owner.userId,
      setupId,
      requestId: over.requestId ?? requestId,
      requestPk: over.requestPk ?? req.pk,
      sealedShare: setup.shares[i]!.sealedShare,
    });
  const recover = (releasedShares: Uint8Array[]) =>
    recoverWithGuardians({ requestId, requestPk: req.pk, requestSk: req.sk, setupId, record, guardianBackup: setup.guardianBackup, releasedShares });
  return { owner, record, guardians, setupId, setup, requestId, req, approve, recover };
}

describe('GF(2^8) and Shamir (crypto-spec §15)', () => {
  it('field inverse and known product', () => {
    expect(gfMul(0x57, 0x83)).toBe(0xc1); // FIPS-197 example
    for (let a = 1; a < 256; a++) expect(gfMul(a, gfInv(a))).toBe(1);
  });

  it('any 3 of 5 rebuild the secret; 2 give something else', () => {
    const secret = new Uint8Array(16).map((_, i) => i * 17 + 3);
    const sh = shamirSplit(secret, 5, 3);
    for (const pick of [[0, 1, 2], [0, 2, 4], [1, 3, 4], [2, 3, 4]]) {
      expect(Buffer.from(shamirCombine(pick.map((i) => sh[i]!))).equals(Buffer.from(secret))).toBe(true);
    }
    expect(Buffer.from(shamirCombine([sh[0]!, sh[1]!])).equals(Buffer.from(secret))).toBe(false);
  });
});

describe('guardian recovery (crypto-spec §15)', () => {
  it('3 approvals restore the same keys on a new device', () => {
    const w = world();
    const keys = w.recover([w.approve(0), w.approve(2), w.approve(4)]);
    expect(Buffer.from(keys.xSk).equals(Buffer.from(w.owner.xSk))).toBe(true);
    expect(Buffer.from(keys.edSk).equals(Buffer.from(w.owner.edSk))).toBe(true);
  });

  it('2 approvals are not enough', () => {
    const w = world();
    expectFail(() => w.recover([w.approve(1), w.approve(3)]), 'NOT_ENOUGH_SHARES');
  });

  it('server-side data alone (backup + sealed shares) cannot rebuild the secret', () => {
    const w = world();
    // The server holds the guardian backup and all five sealed shares, but no guardian key and no request key:
    // feeding the sealed shares in directly opens none of them.
    expectFail(() => w.recover(w.setup.shares.map((s) => s.sealedShare)), 'NOT_ENOUGH_SHARES');
  });

  it('a share approved for a server-made request key is useless to the real device, and the code differs', () => {
    const w = world();
    const fake = recoveryRequestKeys();
    expect(recoveryRequestCode(w.requestId, fake.pk)).not.toBe(recoveryRequestCode(w.requestId, w.req.pk));
    expect(recoveryRequestCode(w.requestId, w.req.pk)).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expectFail(() => w.recover([w.approve(0, { requestPk: fake.pk }), w.approve(1), w.approve(2)]), 'NOT_ENOUGH_SHARES');
  });

  it('shares bound to another request are dropped', () => {
    const w = world();
    expectFail(() => w.recover([w.approve(0, { requestId: randomUuidV4() }), w.approve(1), w.approve(2)]), 'NOT_ENOUGH_SHARES');
  });

  it('a guardian cannot open another guardian’s share, and checks owner and setup', () => {
    const w = world();
    expectFail(
      () => approveRecovery({ self: w.guardians[1]!, ownerId: w.owner.userId, setupId: w.setupId, requestId: w.requestId, requestPk: w.req.pk, sealedShare: w.setup.shares[0]!.sealedShare }),
      'BAD_SHARE',
    );
    expectFail(
      () => approveRecovery({ self: w.guardians[0]!, ownerId: randomUuidV4(), setupId: w.setupId, requestId: w.requestId, requestPk: w.req.pk, sealedShare: w.setup.shares[0]!.sealedShare }),
      'BAD_SHARE',
    );
    expectFail(
      () => approveRecovery({ self: w.guardians[0]!, ownerId: w.owner.userId, setupId: randomUuidV4(), requestId: w.requestId, requestPk: w.req.pk, sealedShare: w.setup.shares[0]!.sealedShare }),
      'BAD_SHARE',
    );
  });

  it('a duplicate share counts once', () => {
    const w = world();
    const a = w.approve(0);
    expectFail(() => w.recover([a, a, w.approve(1)]), 'NOT_ENOUGH_SHARES');
  });

  it('a corrupted share among four is skipped; three good ones still restore', () => {
    const w = world();
    const bad = w.approve(3);
    bad[60] = (bad[60] ?? 0) ^ 1;
    const keys = w.recover([bad, w.approve(0), w.approve(1), w.approve(2)]);
    expect(Buffer.from(keys.xSk).equals(Buffer.from(w.owner.xSk))).toBe(true);
  });

  it('the key record check still applies: shares for another user fail', () => {
    const w = world();
    const other = generateIdentity(randomUuidV4());
    const rec = verifyKeyRecord(other.keyRecord, other.krSig, other.keys.userId);
    expectFail(
      () =>
        recoverWithGuardians({
          requestId: w.requestId,
          requestPk: w.req.pk,
          requestSk: w.req.sk,
          setupId: w.setupId,
          record: rec,
          guardianBackup: w.setup.guardianBackup,
          releasedShares: [w.approve(0), w.approve(1), w.approve(2)],
        }),
      'NOT_ENOUGH_SHARES',
    );
  });

  it('setup refuses the wrong guardian count, duplicates and the user as guardian', () => {
    const owner = party();
    const g = Array.from({ length: 5 }, () => party()).map(pub);
    expectFail(() => setupGuardians({ self: owner, setupId: randomUuidV4(), guardians: g.slice(0, 4) }), 'BAD_INPUT');
    expectFail(() => setupGuardians({ self: owner, setupId: randomUuidV4(), guardians: [...g.slice(0, 4), g[0]!] }), 'BAD_INPUT');
    expectFail(() => setupGuardians({ self: owner, setupId: randomUuidV4(), guardians: [...g.slice(0, 4), pub(owner)] }), 'BAD_INPUT');
    const ok = setupGuardians({ self: owner, setupId: randomUuidV4(), guardians: g });
    expect(ok.guardianBackup.length).toBe(104);
    expect(ok.shares.map((s) => s.sealedShare.length)).toEqual([114, 114, 114, 114, 114]);
  });
});
