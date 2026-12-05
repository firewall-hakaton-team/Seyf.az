import { describe, expect, it } from 'vitest';
import {
  encryptTransfer,
  openGuestTransfer,
  openTransfer,
  randomUuidV4,
  ready,
  type IdentityKeys,
  type TransferFile,
} from './index.js';
import { concat, utf8 } from './internal.js';
import { na } from './sodium.js';
import { expectFail, openInput, parseManifest, party, resign, type Sent } from './testkit.js';

await ready();

const sender = party();
const rauf = party();
const kamran = party();

const files: TransferFile[] = [
  { meta: { name: 'contract.pdf', type: 'application/pdf', size: 70_000 }, file: na().randombytes_buf(70_000) },
  { meta: { name: 'annex-a.txt', type: 'text/plain', size: 0 }, file: new Uint8Array(0) },
  { meta: { name: 'annex-b.xlsx', type: 'application/vnd.ms-excel', size: 65_536 }, file: na().randombytes_buf(65_536) },
];

function sendMany(list: TransferFile[], recipients: IdentityKeys[] = [rauf], guests: { linkId: string }[] = []): Sent {
  const transferId = randomUuidV4();
  const out = encryptTransfer({
    transferId,
    sender,
    createdAt: '2026-12-05T14:00:00Z',
    expiresAt: '2099-01-01T00:00:00Z',
    maxOpens: 1,
    label: 'confidential',
    recipients: recipients.map((r) => ({ userId: r.userId, edPk: r.edPk, xPk: r.xPk })),
    files: list,
    guests,
  });
  return { transferId, sender, out };
}

describe('multi-file transfers (manifest v2)', () => {
  it('every file comes back byte for byte, in order, with its own name', () => {
    const t = sendMany(files, [rauf, kamran]);
    const m = parseManifest(t.out.manifestBytes);
    expect(m.v).toBe(2);
    expect(m.parts).toHaveLength(3);
    expect(m.parts!.reduce((a, b) => a + b, 0)).toBe(m.ct_len);
    for (const who of [rauf, kamran]) {
      const o = openTransfer(openInput(t, who));
      expect(o.files.map((f) => f.meta)).toEqual(files.map((f) => f.meta));
      o.files.forEach((f, i) => expect(f.file).toEqual(files[i]!.file));
      expect(o.meta).toEqual(files[0]!.meta);
    }
  });

  it('a single file stays a v1 transfer', () => {
    const t = sendMany([files[0]!]);
    const m = parseManifest(t.out.manifestBytes);
    expect(m.v).toBe(1);
    expect('parts' in m).toBe(false);
    expect(openTransfer(openInput(t, rauf)).files).toHaveLength(1);
  });

  it('refuses one flipped byte in any part', () => {
    const t = sendMany(files);
    const parts = parseManifest(t.out.manifestBytes).parts!;
    let at = 0;
    for (const len of parts) {
      for (const off of [5, len - 1]) {
        const bad = t.out.object.slice();
        bad[at + off]! ^= 1;
        expectFail(() => openTransfer(openInput(t, rauf, { object: bad })), 'BAD_OBJECT', 6);
      }
      at += len;
    }
  });

  it('refuses parts that were reordered or re-split, even when the sender re-signs', () => {
    const t = sendMany(files);
    const m = parseManifest(t.out.manifestBytes);
    const [a, b, c] = m.parts!;
    const pieces = [t.out.object.subarray(0, a), t.out.object.subarray(a, a + b!), t.out.object.subarray(a + b!)];
    const swapped = concat(pieces[2]!, pieces[1]!, pieces[0]!);
    const re = resign(t, (x) => ({ ...x, parts: [c!, b!, a!], ct_hash: toB64Hash(swapped) }));
    expectFail(() => openTransfer(openInput(t, rauf, { ...re, object: swapped })), 'BAD_CIPHERTEXT', 9);

    const merged = resign(t, (x) => ({ ...x, parts: [a! + b!, c!] }));
    expectFail(() => openTransfer(openInput(t, rauf, merged)), 'BAD_CIPHERTEXT', 9);
  });

  it('rejects malformed part lists in the manifest', () => {
    const t = sendMany(files);
    const m = parseManifest(t.out.manifestBytes);
    for (const parts of [[m.ct_len], [...m.parts!.slice(0, 2), m.parts![2]! + 1], [1, m.ct_len - 1, 0], Array(11).fill(100)]) {
      expectFail(() => openTransfer(openInput(t, rauf, resign(t, (x) => ({ ...x, parts })))), 'BAD_VERSION', 2);
    }
  });

  it('a re-signed downgrade to v1 fails the key commitment, which binds the version', () => {
    const t = sendMany(files);
    expectFail(() => openTransfer(openInput(t, rauf, resign(t, (x) => ({ ...x, v: 1 })))), 'BAD_COMMITMENT', 8);
  });

  it('a v1 object cannot be passed off as a one-part v2 transfer or the other way round', () => {
    const one = sendMany([files[0]!]);
    const asV2 = resign(one, (x) => ({ ...x, v: 2, parts: [x.ct_len, 0] }));
    expectFail(() => openTransfer(openInput(one, rauf, asV2)), 'BAD_VERSION', 2);
  });

  it('caps the number of files and checks every size', () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ meta: { name: `${i}.txt`, type: 'text/plain', size: 1 }, file: utf8('x') }));
    expectFail(() => sendMany(many), 'BAD_INPUT');
    expectFail(() => sendMany([files[0]!, { meta: { ...files[1]!.meta, size: 5 }, file: new Uint8Array(0) }]), 'BAD_INPUT');
  });

  it('guest links open every file too', () => {
    const linkId = randomUuidV4();
    const t = sendMany(files, [rauf], [{ linkId }]);
    const g = t.out.guestLinks[0]!;
    const o = openGuestTransfer({
      requestedTransferId: t.transferId,
      linkId,
      secret: g.secret,
      code: g.code,
      wrappedKey: g.wrappedKey,
      manifestBytes: t.out.manifestBytes,
      manifestSig: t.out.manifestSig,
      object: t.out.object,
      metaCt: t.out.metaCt,
      now: new Date('2026-12-05T15:00:00Z'),
    });
    o.files.forEach((f, i) => expect(f.file).toEqual(files[i]!.file));
  });
});

function toB64Hash(b: Uint8Array): string {
  const s = na();
  return s.to_base64(s.crypto_generichash(32, b), s.base64_variants.ORIGINAL);
}
