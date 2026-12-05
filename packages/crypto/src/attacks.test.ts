/** Key-substitution and client-trust tests (docs/plan.md §5, K1–K10) and the per-step refusals of the nine-step check. */
import _sodium from 'libsodium-wrappers';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  generateIdentity,
  generateRecoveryCode,
  openTransfer,
  parseRecoveryCode,
  ready,
  toB64,
  unwrapBackup,
  uuidToBytes,
  verifyKeyRecord,
  wrapBackup,
} from './index.js';
import {
  backupAad,
  concat,
  deriveSubkeys,
  H,
  manifestSigningInput,
  recoveryWrapKey,
  sealedPlaintext,
  transferCtx,
  utf8,
} from './internal.js';
import { expectFail, openInput, party, resign, send } from './testkit.js';

await ready();
const s = _sodium;
const file = () => new Uint8Array(randomBytes(70_000));

describe('K1 recovery backup', () => {
  const { keys, keyRecord, krSig } = generateIdentity('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  const record = verifyKeyRecord(keyRecord, krSig, keys.userId);
  const { code, display } = generateRecoveryCode();
  const backup = wrapBackup(keys, code);

  it('is 104 bytes and round-trips through the display code', () => {
    expect(backup.length).toBe(104);
    expect(display).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{2}$/);
    const typed = display.toLowerCase().replace(/-/g, ' ').replace(/1/g, 'l').replace(/0/g, 'O');
    expect(parseRecoveryCode(typed)).toEqual(code);
    const back = unwrapBackup(backup, parseRecoveryCode(display), record);
    expect(back.xSk).toEqual(keys.xSk);
    expect(back.edSk).toEqual(keys.edSk);
    expect(back.edPk).toEqual(keys.edPk);
    expect(back.xPk).toEqual(keys.xPk);
  });

  it('rejects a malformed recovery code', () => {
    expectFail(() => parseRecoveryCode(display.slice(0, -1)), 'BAD_RECOVERY_CODE');
    expectFail(() => parseRecoveryCode(display + 'A'), 'BAD_RECOVERY_CODE');
    expectFail(() => parseRecoveryCode(display.replace(/^./, 'U')), 'BAD_RECOVERY_CODE');
  });

  it('rejects every single-byte tamper', () => {
    for (const i of [0, 23, 24, 50, 87, 88, 103]) {
      const t = backup.slice();
      t[i] = t[i]! ^ 0x01;
      expectFail(() => unwrapBackup(t, code, record), 'BAD_BACKUP');
    }
    expectFail(() => unwrapBackup(backup.subarray(0, 103), code, record), 'BAD_BACKUP');
  });

  it('rejects a wrong code', () => {
    expectFail(() => unwrapBackup(backup, generateRecoveryCode().code, record), 'BAD_BACKUP');
  });

  it('rejects the blob moved to another user id', () => {
    expectFail(() => unwrapBackup(backup, code, { ...record, userId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }), 'BAD_BACKUP');
  });

  it('rejects the blob beside a wrong public key', () => {
    const other = party();
    expectFail(() => unwrapBackup(backup, code, { ...record, xPk: other.xPk }), 'BAD_BACKUP');
    expectFail(() => unwrapBackup(backup, code, { ...record, edPk: other.edPk }), 'BAD_BACKUP');
  });

  it('re-derives both public keys and compares them with the record', () => {
    // a well-formed backup whose AAD names this record but whose secret keys are someone else's
    const other = party();
    const nonce = s.randombytes_buf(24);
    const ct = s.crypto_aead_xchacha20poly1305_ietf_encrypt(
      concat(other.xSk, other.edSk.subarray(0, 32)),
      backupAad(record.userId, record.xPk, record.edPk),
      null,
      nonce,
      recoveryWrapKey(code),
    );
    expectFail(() => unwrapBackup(concat(nonce, ct), code, record), 'OWN_KEY_MISMATCH');
  });
});

describe('K2 swapping parts between two transfers is refused', () => {
  const sender = party();
  const rcpt = party();
  const t1 = send(sender, [rcpt], file());
  const t2 = send(sender, [rcpt], file());

  it('both open on their own', () => {
    expect(openTransfer(openInput(t1, rcpt)).file.length).toBe(70_000);
    expect(openTransfer(openInput(t2, rcpt)).file.length).toBe(70_000);
  });
  it('object swapped → step 6', () => {
    expectFail(() => openTransfer(openInput(t1, rcpt, { object: t2.out.object })), 'BAD_OBJECT', 6);
  });
  it('metadata swapped → step 6', () => {
    expectFail(() => openTransfer(openInput(t1, rcpt, { metaCt: t2.out.metaCt })), 'BAD_OBJECT', 6);
  });
  it('sealed key swapped → step 7', () => {
    expectFail(() => openTransfer(openInput(t1, rcpt, { sealedKey: t2.out.sealedKeys[0]!.sealedKey })), 'BAD_SEALED_KEY', 7);
  });
  it('manifest swapped → step 3', () => {
    const m = { manifestBytes: t2.out.manifestBytes, manifestSig: t2.out.manifestSig };
    expectFail(() => openTransfer(openInput(t1, rcpt, m)), 'WRONG_TRANSFER', 3);
  });
  it('manifest and everything else swapped, but the route asks for t1 → step 3', () => {
    expectFail(() => openTransfer(openInput(t2, rcpt, { requestedTransferId: t1.transferId })), 'WRONG_TRANSFER', 3);
  });
  it("another recipient's sealed key from the same transfer → step 7", () => {
    const a = party();
    const b = party();
    const t = send(sender, [a, b], file());
    expectFail(() => openTransfer(openInput(t, b, { sealedKey: t.out.sealedKeys[0]!.sealedKey })), 'BAD_SEALED_KEY', 7);
  });
});

describe('K3 domain separation', () => {
  const sender = party();
  const rcpt = party();
  const t = send(sender, [rcpt], file());

  it('metadata ciphertext does not decrypt as a file', () => {
    // the sender itself presents metaCt as the object, framed and re-signed
    const fake = concat(utf8('SEYF'), Uint8Array.of(1), t.out.metaCt);
    const m = resign(t, (x) => ({ ...x, ct_len: fake.length, ct_hash: toB64(H(fake)) }));
    expectFail(() => openTransfer(openInput(t, rcpt, { ...m, object: fake })), 'BAD_CIPHERTEXT', 9);
  });

  it('file chunk does not decrypt as metadata, and subkeys differ', () => {
    const K = s.randombytes_buf(32);
    const sub = deriveSubkeys(K);
    expect(new Set([s.to_hex(sub.kFile), s.to_hex(sub.kMeta), s.to_hex(sub.kCom), s.to_hex(K)]).size).toBe(4);
    const ctx = transferCtx(uuidToBytes(t.transferId), uuidToBytes(sender.userId), sender.edPk, 65536);
    const { state, header } = s.crypto_secretstream_xchacha20poly1305_init_push(sub.kFile);
    const c = s.crypto_secretstream_xchacha20poly1305_push(state, utf8('x'.repeat(40)), ctx, s.crypto_secretstream_xchacha20poly1305_TAG_FINAL);
    expect(() => s.crypto_aead_xchacha20poly1305_ietf_decrypt(null, c, ctx, header, sub.kMeta)).toThrow();
  });

  it('a manifest signature does not verify as another domain', () => {
    const sig = t.out.manifestSig;
    // not over the raw bytes, not as a key-record signature
    expect(s.crypto_sign_verify_detached(sig, t.out.manifestBytes, sender.edPk)).toBe(false);
    expect(s.crypto_sign_verify_detached(sig, concat(utf8('seyf/v1/keyrecord\n'), t.out.manifestBytes), sender.edPk)).toBe(false);
    expect(s.crypto_sign_verify_detached(sig, manifestSigningInput(t.out.manifestBytes), sender.edPk)).toBe(true);
  });

  it('a key-record signature is not accepted as a manifest signature', () => {
    const { keys, keyRecord, krSig } = generateIdentity(sender.userId);
    expectFail(
      () => openTransfer(openInput(t, rcpt, { manifestBytes: keyRecord, manifestSig: krSig, pinnedSenderEdPk: keys.edPk })),
      'BAD_SIGNATURE',
      1,
    );
  });
});

describe('K6 sealed plaintext layout', () => {
  it('is exactly 65 bytes: 0x01 ‖ transfer_id ‖ recipient_id ‖ K, sealed to 113', () => {
    const sender = party();
    const rcpt = party();
    const t = send(sender, [rcpt], file());
    const sealed = t.out.sealedKeys[0]!.sealedKey;
    expect(sealed.length).toBe(113);
    const pt = s.crypto_box_seal_open(sealed, rcpt.xPk, rcpt.xSk);
    expect(pt.length).toBe(65);
    expect(pt[0]).toBe(1);
    expect(pt.subarray(1, 17)).toEqual(uuidToBytes(t.transferId));
    expect(pt.subarray(17, 33)).toEqual(uuidToBytes(rcpt.userId));
  });
});

describe('K7 malformed sealed keys → step 7, no output', () => {
  const sender = party();
  const rcpt = party();
  const t = send(sender, [rcpt], file());
  const good = t.out.sealedKeys[0]!.sealedKey;
  const flip = (i: number) => {
    const x = good.slice();
    x[i] = x[i]! ^ 0x80;
    return x;
  };
  const cases: Record<string, Uint8Array> = {
    'corrupted (ephemeral pk)': flip(5),
    'corrupted (ciphertext)': flip(60),
    'corrupted (MAC)': flip(112),
    empty: new Uint8Array(0),
    'short (112)': good.subarray(0, 112),
    'long (114)': concat(good, Uint8Array.of(0)),
    'all-zero (113)': new Uint8Array(113),
  };
  for (const [name, sk] of Object.entries(cases)) {
    it(name, () => {
      expectFail(() => openTransfer(openInput(t, rcpt, { sealedKey: sk })), 'BAD_SEALED_KEY', 7);
    });
  }

  const K = s.randombytes_buf(32);
  const tid = uuidToBytes(t.transferId);
  const rid = uuidToBytes(rcpt.userId);
  const structural: Record<string, Uint8Array> = {
    'version 0x02': concat(Uint8Array.of(2), tid, rid, K),
    'other transfer id': sealedPlaintext(uuidToBytes('44444444-4444-4444-8444-444444444444'), rid, K),
    'other recipient id': sealedPlaintext(tid, uuidToBytes(sender.userId), K),
  };
  for (const [name, pt] of Object.entries(structural)) {
    it(`well-sealed but ${name}`, () => {
      const sk = s.crypto_box_seal(pt, rcpt.xPk);
      expect(sk.length).toBe(113);
      expectFail(() => openTransfer(openInput(t, rcpt, { sealedKey: sk })), 'BAD_SEALED_KEY', 7);
    });
  }
});

describe('K8 manifest signed by a different key', () => {
  const sender = party();
  const rcpt = party();
  const mallory = party();
  const t = send(sender, [rcpt], file());

  it('same content, signature by another key → BAD_SIGNATURE', () => {
    const m = resign(t, (x) => x, undefined, mallory.edSk);
    expectFail(() => openTransfer(openInput(t, rcpt, m)), 'BAD_SIGNATURE', 1);
  });
  it('sender fields replaced by the signer → still not the pinned sender', () => {
    const m = resign(t, (x) => ({ ...x, sender: { id: mallory.userId, ed_pk: toB64(mallory.edPk) } }), undefined, mallory.edSk);
    expectFail(() => openTransfer(openInput(t, rcpt, m)), 'BAD_SIGNATURE', 1);
  });
  it('correct key, but the pin is for a different sender id → step 1', () => {
    expectFail(() => openTransfer(openInput(t, rcpt, { pinnedSenderId: mallory.userId })), 'BAD_SIGNATURE', 1);
  });
  it('pinned key differs from the key in the manifest → step 1', () => {
    expectFail(() => openTransfer(openInput(t, rcpt, { pinnedSenderEdPk: mallory.edPk })), 'BAD_SIGNATURE', 1);
  });
  it('truncated or zero signature → step 1', () => {
    expectFail(() => openTransfer(openInput(t, rcpt, { manifestSig: t.out.manifestSig.subarray(0, 63) })), 'BAD_SIGNATURE', 1);
    expectFail(() => openTransfer(openInput(t, rcpt, { manifestSig: new Uint8Array(64) })), 'BAD_SIGNATURE', 1);
  });
  it('one changed manifest byte → step 1', () => {
    const mb = t.out.manifestBytes.slice();
    mb[mb.length - 3] = mb[mb.length - 3]! ^ 1;
    expectFail(() => openTransfer(openInput(t, rcpt, { manifestBytes: mb })), 'BAD_SIGNATURE', 1);
  });
});

describe('K9 sender equivocation', () => {
  it('same object, a different K sealed to the second recipient → step 8', () => {
    const sender = party();
    const a = party();
    const b = party();
    const t = send(sender, [a, b], file());
    expect(openTransfer(openInput(t, a)).file.length).toBe(70_000);
    const K2 = s.randombytes_buf(32);
    const forged = s.crypto_box_seal(sealedPlaintext(uuidToBytes(t.transferId), uuidToBytes(b.userId), K2), b.xPk);
    expectFail(() => openTransfer(openInput(t, b, { sealedKey: forged })), 'BAD_COMMITMENT', 8);
  });
});

describe('K10 sealed box with an all-zero ephemeral public key', () => {
  it('fails to open', () => {
    const sender = party();
    const rcpt = party();
    const t = send(sender, [rcpt], file());
    const sk = t.out.sealedKeys[0]!.sealedKey.slice();
    sk.fill(0, 0, 32);
    expect(() => s.crypto_box_seal_open(sk, rcpt.xPk, rcpt.xSk)).toThrow();
    expectFail(() => openTransfer(openInput(t, rcpt, { sealedKey: sk })), 'BAD_SEALED_KEY', 7);
  });
});

describe('nine-step refusals', () => {
  const sender = party();
  const rcpt = party();
  const t = send(sender, [rcpt], file(), { expiresAt: '2026-12-06T14:00:00Z' });

  it('wrong requested transfer id → WRONG_TRANSFER (3)', () => {
    expectFail(() => openTransfer(openInput(t, rcpt, { requestedTransferId: '55555555-5555-4555-8555-555555555555' })), 'WRONG_TRANSFER', 3);
  });
  it('recipient not in the list → NOT_A_RECIPIENT (4)', () => {
    expectFail(() => openTransfer(openInput(t, party())), 'NOT_A_RECIPIENT', 4);
  });
  it('recipient key changed (same id, new keys) → KEY_MISMATCH (4)', () => {
    const reKeyed = { ...generateIdentity(rcpt.userId).keys };
    expectFail(() => openTransfer(openInput(t, reKeyed)), 'KEY_MISMATCH', 4);
  });
  it('sender sealed to a substituted key (x_fp of a different key) → KEY_MISMATCH (4)', () => {
    const other = party();
    const fake = { ...other, userId: rcpt.userId };
    const t2 = send(sender, [{ ...fake, edSk: other.edSk, xSk: other.xSk }], file());
    expectFail(() => openTransfer(openInput(t2, rcpt)), 'KEY_MISMATCH', 4);
  });
  it('expired by the local clock → EXPIRED (5)', () => {
    expectFail(() => openTransfer(openInput(t, rcpt, { now: new Date('2026-12-07T00:00:00Z') })), 'EXPIRED', 5);
    expect(openTransfer(openInput(t, rcpt, { now: new Date('2026-12-06T13:59:59Z') })).file.length).toBe(70_000);
  });
  it('downgrade v:2 re-signed by the real sender → BAD_VERSION (2)', () => {
    const m = resign(t, (x) => ({ ...x, v: 2 }) as never);
    expectFail(() => openTransfer(openInput(t, rcpt, m)), 'BAD_VERSION', 2);
  });
  it('other suite re-signed by the real sender → BAD_VERSION (2)', () => {
    const m = resign(t, (x) => ({ ...x, suite: 'seyf-v0' }) as never);
    expectFail(() => openTransfer(openInput(t, rcpt, m)), 'BAD_VERSION', 2);
  });
  it('non-canonical bytes (whitespace) re-signed by the real sender → BAD_VERSION (2)', () => {
    const m = resign(t, (x) => x, (x) => utf8(JSON.stringify(x, null, 1)));
    expectFail(() => openTransfer(openInput(t, rcpt, m)), 'BAD_VERSION', 2);
  });
  it('extra field re-signed by the real sender → BAD_VERSION (2)', () => {
    const m = resign(t, (x) => x, (x) => utf8(JSON.stringify({ ...x, extra: 1 })));
    expectFail(() => openTransfer(openInput(t, rcpt, m)), 'BAD_VERSION', 2);
  });
  it('other chunk size re-signed by the real sender → BAD_VERSION (2)', () => {
    const m = resign(t, (x) => ({ ...x, chunk_size: 4096 }));
    expectFail(() => openTransfer(openInput(t, rcpt, m)), 'BAD_VERSION', 2);
  });
  it('a re-signed manifest naming a different key_commit → BAD_COMMITMENT (8)', () => {
    const m = resign(t, (x) => ({ ...x, key_commit: toB64(new Uint8Array(32)) }));
    expectFail(() => openTransfer(openInput(t, rcpt, m)), 'BAD_COMMITMENT', 8);
  });
  it('metadata ciphertext tampered with a matching signed hash → BAD_CIPHERTEXT (9)', () => {
    const mc = t.out.metaCt.slice();
    mc[30] = mc[30]! ^ 1;
    const m = resign(t, (x) => ({ ...x, meta_hash: toB64(H(mc)) }));
    expectFail(() => openTransfer(openInput(t, rcpt, { ...m, metaCt: mc })), 'BAD_CIPHERTEXT', 9);
  });
});
