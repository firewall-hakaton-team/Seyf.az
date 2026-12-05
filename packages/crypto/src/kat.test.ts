/**
 * Pinned known-answer vector for seyf-v1. A change to any value here is a new format version (spec §4).
 * Randomness (key pairs, K, stream header, nonces) is fixed by seeding; everything else is deterministic.
 */
import _sodium from 'libsodium-wrappers';
import { beforeAll, describe, expect, it } from 'vitest';
import { fingerprint, formatFingerprint, openTransfer, ready, toB64, uuidToBytes, verifyKeyRecord, type IdentityKeys } from './index.js';
import { deriveSubkeys, keyCommit, keyRecordBytes, sealedPlaintext, serializeManifest, transferCtx, utf8 } from './internal.js';
import { parseManifest } from './testkit.js';

const SID = '11111111-1111-4111-8111-111111111111';
const RID = '22222222-2222-4222-8222-222222222222';
const TID = '33333333-3333-4333-8333-333333333333';

const V = {
  senderFp: 'fbba369d2306ea64c25acfbaf9e9fee6fcf940739eeaac1881ae67e5b9f40db4',
  senderFpDisplay: 'ZEX3D 7930V N69GJ TSYXF KTFYW VYFJG 3K',
  recipientFp: '50e32e2d25705e430107a12ccd788ad0795bfe5fd95477336ea6ca0568bc908b',
  recipientFpDisplay: 'A3HJW B95E1 F4608 7M4PC TY4AT 1WNQZ JZ',
  ctx: '808311b52333f5accc2ebdb3b7cc218deb2a118c39d14b0db404de6ac700b1be',
  kFile: 'cc6cc2b6fc30b7596ff24bf24013e8813558b3ab691a3d264a9d9a5b72ecad4a',
  kMeta: '481ba544e1186ba19f050ffd35a892ec369bc709a1229146820bfe5964e3e93f',
  kCom: '1260e0e7f20ddd6854b409d1d551d5979039a737f57792d94036464bbbea5203',
  keyCommit: '0e8b4bbb48f9b1e56f210d63d0b593bfc926e3f74fdd9d183d86706d0a73f20f',
  manifest:
    '{"v":1,"suite":"seyf-v1","transfer_id":"33333333-3333-4333-8333-333333333333","created_at":"2026-12-05T14:00:00Z","expires_at":"2099-01-01T00:00:00Z","max_opens":1,"label":"confidential","sender":{"id":"11111111-1111-4111-8111-111111111111","ed_pk":"iojj3XQJ8ZX9UtstPLpdcspnCb8dlBIb83SIAbQPb1w="},"recipients":[{"id":"22222222-2222-4222-8222-222222222222","x_fp":"UOMuLSVwXkMBB6EszXiK0Hlb/l/ZVHczbqbKBWi8kIs="}],"chunk_size":65536,"ct_len":50,"ct_hash":"Plh7E0cARVfz706sKt3ADCWBV38cuPaI7SO/+jyMhY8=","meta_hash":"6zooubO/8dFK+JQNZuqo8mNtd0bQn46GsDADUJM0Bus=","key_commit":"DotLu0j5seVvIQ1j0LWTv8km4/dP3Z0YPYZwbQpz8g8="}',
  manifestSig:
    'ca4c907783c285351be0beb906a61b05cda2d13353147f5f16d001d83ed35b7394e854d11432678ea281ca7941eb1549fc8534c5a5a72400d68c249ae1c65206',
  object: '53455946010e59da6dceaf69fc53f6984a7a18667c81423d8df0338f1cbd49601f505fd939da1a93bd14b52859fd5aaa0378',
  metaCt:
    'd8b8686a620efd91f228f892175bce87dff8bbdb3ccacd132a56d23ddbacb2f20141896af8341980a0b6bb59a3368d645327c87c8f02ac7f7b7398aa7a9895ca460d252d504f275dd192556589410b6feadd28f08e83ed',
  keyRecord:
    '736579662f76312f6b65797265636f72640a111111111111411181111111111111118a88e3dd7409f195fd52db2d3cba5d72ca6709bf1d94121bf3748801b40f6f5c60346e7c911a5f6ba154129174cafe75b294ac3bbd5549632f48cec6266f8410000000006b1418e0',
  keyRecordCreatedAt: 1796479200n,
  krSig:
    '126ba407f2314ea8e9e1fb334a800a8a050876527a9b1b871f81bc2366687330205669ad06d63754d41d98469f4589a404110e5d230538085dbd3b8068f08203',
};

let s: typeof _sodium;
let sender: IdentityKeys;
let rcpt: IdentityKeys;
const K = Uint8Array.from({ length: 32 }, (_, i) => i);

beforeAll(async () => {
  await ready();
  s = _sodium;
  const seed = (b: number) => new Uint8Array(32).fill(b);
  const sEd = s.crypto_sign_seed_keypair(seed(1));
  const sX = s.crypto_box_seed_keypair(seed(2));
  const rEd = s.crypto_sign_seed_keypair(seed(3));
  const rX = s.crypto_box_seed_keypair(seed(4));
  sender = { userId: SID, edPk: sEd.publicKey, edSk: sEd.privateKey, xPk: sX.publicKey, xSk: sX.privateKey };
  rcpt = { userId: RID, edPk: rEd.publicKey, edSk: rEd.privateKey, xPk: rX.publicKey, xSk: rX.privateKey };
});

describe('seyf-v1 known-answer vector', () => {
  it('fingerprints', () => {
    const fs = fingerprint(SID, sender.edPk, sender.xPk);
    const fr = fingerprint(RID, rcpt.edPk, rcpt.xPk);
    expect(s.to_hex(fs)).toBe(V.senderFp);
    expect(s.to_hex(fr)).toBe(V.recipientFp);
    expect(formatFingerprint(fs)).toBe(V.senderFpDisplay);
    expect(formatFingerprint(fr)).toBe(V.recipientFpDisplay);
  });

  it('key record and its signature', () => {
    const kr = keyRecordBytes(uuidToBytes(SID), sender.edPk, sender.xPk, V.keyRecordCreatedAt);
    expect(kr.length).toBe(106);
    expect(s.to_hex(kr)).toBe(V.keyRecord);
    expect(s.to_hex(s.crypto_sign_detached(kr, sender.edSk))).toBe(V.krSig);
    const rec = verifyKeyRecord(s.from_hex(V.keyRecord), s.from_hex(V.krSig), SID);
    expect(rec.createdAt).toBe(V.keyRecordCreatedAt);
    expect(rec.userId).toBe(SID);
  });

  it('ctx, subkeys and key_commit', () => {
    const ctx = transferCtx(uuidToBytes(TID), uuidToBytes(SID), sender.edPk, 65536);
    expect(s.to_hex(ctx)).toBe(V.ctx);
    const sub = deriveSubkeys(K);
    expect(s.to_hex(sub.kFile)).toBe(V.kFile);
    expect(s.to_hex(sub.kMeta)).toBe(V.kMeta);
    expect(s.to_hex(sub.kCom)).toBe(V.kCom);
    expect(s.to_hex(keyCommit(sub.kCom, ctx))).toBe(V.keyCommit);
  });

  it('manifest bytes are the fixed-order serialisation, and the signature is pinned', () => {
    const bytes = utf8(V.manifest);
    expect(serializeManifest(parseManifest(bytes))).toEqual(bytes);
    // same bytes even when the object's own key order is scrambled
    const m = parseManifest(bytes);
    const scrambled = Object.fromEntries(Object.entries(m).reverse()) as typeof m;
    expect(serializeManifest(scrambled)).toEqual(bytes);
    const sig = s.crypto_sign_detached(utf8('seyf/v1/manifest\n' + V.manifest), sender.edSk);
    expect(s.to_hex(sig)).toBe(V.manifestSig);
    expect(parseManifest(bytes).key_commit).toBe(toB64(s.from_hex(V.keyCommit)));
  });

  it('the pinned transfer opens through all nine steps', () => {
    // a sealed key is randomised, so seal the fixed K freshly; its plaintext layout is fixed
    const sealed = s.crypto_box_seal(sealedPlaintext(uuidToBytes(TID), uuidToBytes(RID), K), rcpt.xPk);
    const r = openTransfer({
      requestedTransferId: TID,
      self: rcpt,
      pinnedSenderId: SID,
      pinnedSenderEdPk: sender.edPk,
      manifestBytes: utf8(V.manifest),
      manifestSig: s.from_hex(V.manifestSig),
      object: s.from_hex(V.object),
      metaCt: s.from_hex(V.metaCt),
      sealedKey: sealed,
      now: new Date('2026-12-05T15:00:00Z'),
    });
    expect(new TextDecoder().decode(r.file)).toBe('seyf');
    expect(r.meta).toEqual({ name: 'kat.txt', type: 'text/plain', size: 4 });
  });
});
