import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  RECEIPT_LEN,
  generateIdentity,
  manifestHash,
  parseReceipt,
  randomUuidV4,
  ready,
  signReceipt,
  uuidToBytes,
  verifyReceipt,
  verifySentReceipt,
} from './index.js';
import { concat, u64be, utf8 } from './internal.js';
import { na } from './sodium.js';
import { expectFail, party, send } from './testkit.js';

await ready();

const s = na();
const sender = party();
const recipient = party();
const other = party();
const t = send(sender, [recipient], utf8('hello'));
const manifest = t.out.manifestBytes;
const openedAt = new Date('2026-12-05T18:30:00.123Z');
const expected = { transferId: t.transferId, recipientId: recipient.userId, manifestBytes: manifest, edPk: recipient.edPk };

describe('signed read receipt', () => {
  it('is the specified 152-byte structure signed with the recipient key', () => {
    const { receipt, sig } = signReceipt(recipient, t.transferId, manifest, openedAt);
    const built = concat(
      utf8('seyf/v1/receipt\n'),
      uuidToBytes(t.transferId),
      uuidToBytes(recipient.userId),
      new Uint8Array(createHash('sha512').update(manifest).digest()),
      recipient.edPk,
      u64be(BigInt(openedAt.getTime())),
    );
    expect(RECEIPT_LEN).toBe(152);
    expect(receipt).toEqual(built);
    expect(s.crypto_sign_verify_detached(sig, built, recipient.edPk)).toBe(true);
    expect(manifestHash(manifest)).toEqual(new Uint8Array(createHash('sha512').update(manifest).digest()));
  });

  it('verifies and returns the signed fields', () => {
    const { receipt, sig } = signReceipt(recipient, t.transferId, manifest, openedAt);
    const r = verifyReceipt(receipt, sig, expected);
    expect(r.transferId).toBe(t.transferId);
    expect(r.recipientId).toBe(recipient.userId);
    expect(r.openedAt.toISOString()).toBe(openedAt.toISOString());
    expect(parseReceipt(receipt).edPk).toEqual(recipient.edPk);
  });

  it('refuses a flipped byte anywhere in the receipt or the signature', () => {
    const { receipt, sig } = signReceipt(recipient, t.transferId, manifest, openedAt);
    for (let i = 0; i < receipt.length; i++) {
      const bad = receipt.slice();
      bad[i]! ^= 0x01;
      expectFail(() => verifyReceipt(bad, sig, expected), 'BAD_RECEIPT');
    }
    for (const i of [0, 31, 32, 63]) {
      const bad = sig.slice();
      bad[i]! ^= 0x01;
      expectFail(() => verifyReceipt(receipt, bad, expected), 'BAD_RECEIPT');
    }
  });

  it('refuses a receipt signed with another key', () => {
    const forged = signReceipt({ ...other, userId: recipient.userId }, t.transferId, manifest, openedAt);
    expectFail(() => verifyReceipt(forged.receipt, forged.sig, expected), 'BAD_RECEIPT');
    const swapped = concat(forged.receipt.subarray(0, 112), recipient.edPk, forged.receipt.subarray(144));
    expectFail(() => verifyReceipt(swapped, forged.sig, expected), 'BAD_RECEIPT');
  });

  it('refuses a receipt replayed on another transfer or recipient', () => {
    const t2 = send(sender, [recipient], utf8('second'));
    const { receipt, sig } = signReceipt(recipient, t.transferId, manifest, openedAt);
    expectFail(() => verifyReceipt(receipt, sig, { ...expected, transferId: t2.transferId, manifestBytes: t2.out.manifestBytes }), 'BAD_RECEIPT');
    expectFail(() => verifyReceipt(receipt, sig, { ...expected, manifestBytes: t2.out.manifestBytes }), 'BAD_RECEIPT');
    expectFail(() => verifyReceipt(receipt, sig, { ...expected, recipientId: other.userId }), 'BAD_RECEIPT');
  });

  it('lets the sender verify a stored receipt end to end, and catches a tampered row', () => {
    const id = generateIdentity(randomUuidV4());
    const sent = send(sender, [id.keys], utf8('report'));
    const { receipt, sig } = signReceipt(id.keys, sent.transferId, sent.out.manifestBytes, openedAt);
    const input = {
      transferId: sent.transferId,
      recipientId: id.keys.userId,
      senderEdPk: sender.edPk,
      manifestBytes: sent.out.manifestBytes,
      manifestSig: sent.out.manifestSig,
      recipientKeyRecord: id.keyRecord,
      recipientKrSig: id.krSig,
      receipt,
      sig,
    };
    expect(verifySentReceipt(input).openedAt.toISOString()).toBe(openedAt.toISOString());

    const edited = receipt.slice();
    edited[150]! ^= 0x01;
    expectFail(() => verifySentReceipt({ ...input, receipt: edited }), 'BAD_RECEIPT');
    expectFail(() => verifySentReceipt({ ...input, senderEdPk: other.edPk }), 'BAD_SIGNATURE');
    expectFail(() => verifySentReceipt({ ...input, transferId: t.transferId }), 'WRONG_TRANSFER');
    expectFail(() => verifySentReceipt({ ...input, recipientId: recipient.userId }), 'NOT_A_RECIPIENT');

    const reset = generateIdentity(id.keys.userId);
    const resigned = signReceipt(reset.keys, sent.transferId, sent.out.manifestBytes, openedAt);
    expectFail(
      () => verifySentReceipt({ ...input, recipientKeyRecord: reset.keyRecord, recipientKrSig: reset.krSig, ...resigned }),
      'KEY_MISMATCH',
    );
  });

  it('refuses wrong lengths', () => {
    const { receipt, sig } = signReceipt(recipient, t.transferId, manifest, openedAt);
    expectFail(() => verifyReceipt(receipt.subarray(1), sig, expected), 'BAD_RECEIPT');
    expectFail(() => verifyReceipt(concat(receipt, new Uint8Array(1)), sig, expected), 'BAD_RECEIPT');
    expectFail(() => verifyReceipt(receipt, sig.subarray(1), expected), 'BAD_RECEIPT');
    expectFail(() => signReceipt(recipient, t.transferId, manifest, new Date(Number.NaN)), 'BAD_INPUT');
  });
});
