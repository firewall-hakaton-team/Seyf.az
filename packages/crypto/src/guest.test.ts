import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  encryptTransfer,
  guestProof,
  guestVerifier,
  openGuestTransfer,
  randomUuidV4,
  ready,
  type GuestLinkSecret,
  type IdentityKeys,
  type OpenGuestTransferInput,
} from './index.js';
import { expectFail, party, resign, type Sent } from './testkit.js';

await ready();

const file = new Uint8Array(randomBytes(70_000));

function sendToGuests(sender: IdentityKeys, n = 1): Sent & { links: GuestLinkSecret[] } {
  const transferId = randomUuidV4();
  const out = encryptTransfer({
    transferId,
    sender,
    createdAt: '2026-12-05T14:00:00Z',
    expiresAt: '2099-01-01T00:00:00Z',
    maxOpens: 1,
    label: 'confidential',
    // guest-only transfer: the sender is the only member recipient (crypto-spec §10)
    recipients: [{ userId: sender.userId, edPk: sender.edPk, xPk: sender.xPk }],
    file,
    meta: { name: 'audit-report.pdf', type: 'application/pdf', size: file.length },
    guests: Array.from({ length: n }, () => ({ linkId: randomUuidV4() })),
  });
  return { transferId, sender, out, links: out.guestLinks };
}

function guestInput(t: Sent, link: GuestLinkSecret, over: Partial<OpenGuestTransferInput> = {}): OpenGuestTransferInput {
  return {
    requestedTransferId: t.transferId,
    linkId: link.linkId,
    secret: link.secret,
    code: link.code,
    manifestBytes: t.out.manifestBytes,
    manifestSig: t.out.manifestSig,
    object: t.out.object,
    metaCt: t.out.metaCt,
    wrappedKey: link.wrappedKey,
    now: new Date('2026-12-05T15:00:00Z'),
    ...over,
  };
}

describe('guest links (crypto-spec §10)', () => {
  const sender = party();
  const t = sendToGuests(sender, 2);
  const [g1, g2] = t.links as [GuestLinkSecret, GuestLinkSecret];

  it('produces one link per guest with the fixed sizes and formats', () => {
    expect(t.links).toHaveLength(2);
    expect(g1.wrappedKey.length).toBe(153);
    expect(g1.verifier.length).toBe(32);
    expect(g1.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(g1.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(g1.secret).not.toBe(g2.secret);
    expect(g1.code).not.toBe(g2.code);
  });

  it('round-trips for each guest and reports the sender bound inside the wrapped key', () => {
    for (const g of [g1, g2]) {
      const r = openGuestTransfer(guestInput(t, g));
      expect(Buffer.from(r.file).equals(Buffer.from(file))).toBe(true);
      expect(r.meta.name).toBe('audit-report.pdf');
      expect(r.sender.id).toBe(sender.userId);
      expect(Buffer.from(r.sender.edPk).equals(Buffer.from(sender.edPk))).toBe(true);
    }
  });

  it('the verifier is SHA3-256("seyf/v1/guest-verifier" ‖ proof), computable without libsodium', () => {
    const p = guestProof(g1.linkId, g1.secret, g1.code);
    const v = createHash('sha3-256').update('seyf/v1/guest-verifier').update(p).digest();
    expect(Buffer.from(guestVerifier(p)).equals(v)).toBe(true);
    expect(Buffer.from(g1.verifier).equals(v)).toBe(true);
  });

  it('the code is case-insensitive and tolerates I/L/O and missing dash', () => {
    const typed = g1.code.toLowerCase().replace('-', '').replace(/1/g, 'l').replace(/0/g, 'o');
    expect(Buffer.from(guestProof(g1.linkId, g1.secret, typed)).equals(Buffer.from(guestProof(g1.linkId, g1.secret, g1.code)))).toBe(true);
    expect(openGuestTransfer(guestInput(t, g1, { code: typed })).file.length).toBe(file.length);
  });

  it('a malformed code is BAD_ACCESS_CODE before anything is decrypted', () => {
    expectFail(() => openGuestTransfer(guestInput(t, g1, { code: 'ABC' })), 'BAD_ACCESS_CODE');
    expectFail(() => guestProof(g1.linkId, g1.secret, 'UUUU-UUUU'), 'BAD_ACCESS_CODE');
  });

  it('a wrong code or a wrong secret does not open the wrapped key (step 7)', () => {
    const wrongCode = g1.code[0] === '0' ? `1${g1.code.slice(1)}` : `0${g1.code.slice(1)}`;
    expectFail(() => openGuestTransfer(guestInput(t, g1, { code: wrongCode })), 'BAD_SEALED_KEY', 7);
    expectFail(() => openGuestTransfer(guestInput(t, g1, { secret: g2.secret })), 'BAD_SEALED_KEY', 7);
    expect(Buffer.from(guestProof(g1.linkId, g1.secret, wrongCode)).equals(Buffer.from(guestProof(g1.linkId, g1.secret, g1.code)))).toBe(false);
  });

  it("one guest's wrapped key does not open under another guest's link (link id bound)", () => {
    expectFail(() => openGuestTransfer(guestInput(t, g1, { wrappedKey: g2.wrappedKey })), 'BAD_SEALED_KEY', 7);
    expectFail(() => openGuestTransfer(guestInput(t, g1, { linkId: g2.linkId })), 'BAD_SEALED_KEY', 7);
  });

  it('a wrapped key moved to another transfer is refused', () => {
    const other = sendToGuests(sender, 1);
    expectFail(() => openGuestTransfer(guestInput(t, g1, { requestedTransferId: other.transferId })), 'BAD_SEALED_KEY', 7);
    expectFail(() => openGuestTransfer({ ...guestInput(other, other.links[0]!), requestedTransferId: t.transferId }), 'BAD_SEALED_KEY', 7);
  });

  it('a flipped byte in the wrapped key is refused', () => {
    const w = new Uint8Array(g1.wrappedKey);
    w[60] = (w[60] ?? 0) ^ 1;
    expectFail(() => openGuestTransfer(guestInput(t, g1, { wrappedKey: w })), 'BAD_SEALED_KEY', 7);
    expectFail(() => openGuestTransfer(guestInput(t, g1, { wrappedKey: g1.wrappedKey.subarray(0, 152) })), 'BAD_SEALED_KEY', 7);
  });

  it('the server cannot substitute a manifest signed by someone else (sender comes from the wrapped key)', () => {
    const mallory = party();
    const forged = resign(t, (m) => ({ ...m, sender: { id: mallory.userId, ed_pk: Buffer.from(mallory.edPk).toString('base64') } }), undefined, mallory.edSk);
    expectFail(() => openGuestTransfer(guestInput(t, g1, forged)), 'BAD_SIGNATURE', 1);
  });

  it('tampered object, expired manifest and a manifest for another transfer are refused', () => {
    const obj = new Uint8Array(t.out.object);
    obj[100] = (obj[100] ?? 0) ^ 1;
    expectFail(() => openGuestTransfer(guestInput(t, g1, { object: obj })), 'BAD_OBJECT', 6);
    expectFail(() => openGuestTransfer(guestInput(t, g1, { now: new Date('2100-01-01T00:00:00Z') })), 'EXPIRED', 5);
    const other = sendToGuests(sender, 1);
    expectFail(
      () => openGuestTransfer(guestInput(t, g1, { manifestBytes: other.out.manifestBytes, manifestSig: other.out.manifestSig })),
      'WRONG_TRANSFER',
      3,
    );
  });

  it('a malformed link secret is BAD_INPUT', () => {
    expectFail(() => openGuestTransfer(guestInput(t, g1, { secret: 'short' })), 'BAD_INPUT');
    expectFail(() => guestProof(g1.linkId, `${g1.secret.slice(0, 42)}+`, g1.code), 'BAD_INPUT');
  });

  it('duplicate guest link ids are refused at send time', () => {
    const id = randomUuidV4();
    expectFail(
      () =>
        encryptTransfer({
          transferId: randomUuidV4(),
          sender,
          createdAt: '2026-12-05T14:00:00Z',
          expiresAt: '2099-01-01T00:00:00Z',
          maxOpens: 1,
          label: 'internal',
          recipients: [{ userId: sender.userId, edPk: sender.edPk, xPk: sender.xPk }],
          file,
          meta: { name: 'x', type: '', size: file.length },
          guests: [{ linkId: id }, { linkId: id }],
        }),
      'BAD_INPUT',
    );
  });

  it('a transfer without guests returns no guest links', () => {
    const r = encryptTransfer({
      transferId: randomUuidV4(),
      sender,
      createdAt: '2026-12-05T14:00:00Z',
      expiresAt: '2099-01-01T00:00:00Z',
      maxOpens: 1,
      label: 'internal',
      recipients: [{ userId: sender.userId, edPk: sender.edPk, xPk: sender.xPk }],
      file,
      meta: { name: 'x', type: '', size: file.length },
    });
    expect(r.guestLinks).toEqual([]);
  });
});
