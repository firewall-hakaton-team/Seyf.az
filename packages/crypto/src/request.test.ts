import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  encryptRequestUpload,
  openRequestUpload,
  randomUuidV4,
  ready,
  requestLinkFragment,
  requestLinkSecret,
  type EncryptRequestUploadOutput,
  type IdentityKeys,
  type OpenRequestUploadInput,
} from './index.js';
import { expectFail, party } from './testkit.js';

await ready();

const file = new Uint8Array(randomBytes(90_000));

function upload(member: IdentityKeys, requestId: string, fragment = requestLinkFragment(member, requestId), transferId = randomUuidV4()) {
  const out = encryptRequestUpload({
    requestId,
    fragment,
    member: { userId: member.userId, edPk: member.edPk, xPk: member.xPk },
    transferId,
    createdAt: '2026-12-05T14:00:00Z',
    expiresAt: '2099-01-01T00:00:00Z',
    maxOpens: 3,
    label: 'confidential',
    file,
    meta: { name: 'invoice.pdf', type: 'application/pdf', size: file.length },
  });
  return { out, transferId };
}

function openInput(self: IdentityKeys, requestId: string, u: { out: EncryptRequestUploadOutput; transferId: string }, over: Partial<OpenRequestUploadInput> = {}): OpenRequestUploadInput {
  return {
    requestedTransferId: u.transferId,
    self,
    requestId,
    senderEdPk: u.out.senderEdPk,
    senderTag: u.out.senderTag,
    manifestBytes: u.out.manifestBytes,
    manifestSig: u.out.manifestSig,
    object: u.out.object,
    metaCt: u.out.metaCt,
    sealedKey: u.out.sealedKeys[0]!.sealedKey,
    now: new Date('2026-12-05T15:00:00Z'),
    ...over,
  };
}

describe('file-request links (crypto-spec §14)', () => {
  const member = party();
  const requestId = randomUuidV4();

  it('the fragment is 86 url-safe characters and the secret is stable per member and request', () => {
    const f = requestLinkFragment(member, requestId);
    expect(f).toMatch(/^[A-Za-z0-9_-]{86}$/);
    expect(requestLinkFragment(member, requestId)).toBe(f);
    expect(requestLinkFragment(member, randomUuidV4())).not.toBe(f);
    expect(Buffer.from(requestLinkSecret(member, requestId)).equals(Buffer.from(requestLinkSecret(party(), requestId)))).toBe(false);
  });

  it('round-trips: the member opens the upload, bytes and name match', () => {
    const u = upload(member, requestId);
    const r = openRequestUpload(openInput(member, requestId, u));
    expect(Buffer.from(r.file).equals(Buffer.from(file))).toBe(true);
    expect(r.meta.name).toBe('invoice.pdf');
    expect(r.manifest.sender.id).toBe(requestId);
    expect(r.manifest.recipients.map((x) => x.id)).toEqual([member.userId]);
  });

  it('a fresh one-time signing key per upload', () => {
    const a = upload(member, requestId);
    const b = upload(member, requestId);
    expect(Buffer.from(a.out.senderEdPk).equals(Buffer.from(b.out.senderEdPk))).toBe(false);
  });

  it('the uploader refuses a member key that does not match the link (server key swap)', () => {
    const mallory = party();
    expectFail(
      () =>
        encryptRequestUpload({
          requestId,
          fragment: requestLinkFragment(member, requestId),
          member: { userId: member.userId, edPk: mallory.edPk, xPk: mallory.xPk },
          transferId: randomUuidV4(),
          createdAt: '2026-12-05T14:00:00Z',
          expiresAt: '2099-01-01T00:00:00Z',
          maxOpens: 1,
          label: 'internal',
          file,
          meta: { name: 'x', type: '', size: file.length },
        }),
      'KEY_MISMATCH',
    );
  });

  it('an upload forged without the link secret is refused at step 1 (server cannot inject files)', () => {
    // The server knows the member's public keys, not R: it builds a fragment with a random secret.
    const s = Buffer.concat([Buffer.from(requestLinkFragment(member, requestId), 'base64url').subarray(0, 32), randomBytes(32)]).toString('base64url');
    const forged = upload(member, requestId, s);
    expectFail(() => openRequestUpload(openInput(member, requestId, forged)), 'BAD_SIGNATURE', 1);
  });

  it('the tag binds request, transfer and signing key', () => {
    const u = upload(member, requestId);
    expectFail(() => openRequestUpload(openInput(member, randomUuidV4(), u)), 'BAD_SIGNATURE', 1);
    const other = upload(member, requestId);
    expectFail(() => openRequestUpload(openInput(member, requestId, u, { senderTag: other.out.senderTag })), 'BAD_SIGNATURE', 1);
    expectFail(() => openRequestUpload(openInput(member, requestId, u, { senderEdPk: other.out.senderEdPk })), 'BAD_SIGNATURE', 1);
  });

  it('a link of another request cannot be used for this one', () => {
    const otherReq = randomUuidV4();
    const u = upload(member, requestId, requestLinkFragment(member, otherReq));
    expectFail(() => openRequestUpload(openInput(member, requestId, u)), 'BAD_SIGNATURE', 1);
  });

  it('nobody but the member opens it', () => {
    const u = upload(member, requestId);
    const eve = party();
    expectFail(() => openRequestUpload(openInput(eve, requestId, u)), 'BAD_SIGNATURE', 1);
  });

  it('tampering with the object or manifest is still caught by the nine-step check', () => {
    const u = upload(member, requestId);
    const obj = new Uint8Array(u.out.object);
    obj[200] = (obj[200] ?? 0) ^ 1;
    expectFail(() => openRequestUpload(openInput(member, requestId, u, { object: obj })), 'BAD_OBJECT', 6);
    const sig = new Uint8Array(u.out.manifestSig);
    sig[0] = (sig[0] ?? 0) ^ 1;
    expectFail(() => openRequestUpload(openInput(member, requestId, u, { manifestSig: sig })), 'BAD_SIGNATURE', 1);
  });

  it('malformed fragments and sizes are BAD_INPUT', () => {
    expectFail(() => upload(member, requestId, 'short'), 'BAD_INPUT');
    const u = upload(member, requestId);
    expectFail(() => openRequestUpload(openInput(member, requestId, u, { senderTag: u.out.senderTag.subarray(0, 31) })), 'BAD_INPUT');
  });

  it('a recovered device computes the same link (keys only)', () => {
    const copy: IdentityKeys = { ...member, edSk: new Uint8Array(member.edSk), xSk: new Uint8Array(member.xSk) };
    expect(requestLinkFragment(copy, requestId)).toBe(requestLinkFragment(member, requestId));
  });
});
