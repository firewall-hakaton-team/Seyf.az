import { createHash } from 'node:crypto';
import sodium from 'libsodium-wrappers';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  approveTransfer,
  auditCount,
  auth,
  b64,
  createTestApp,
  dbDigest,
  newEnrolledUser,
  sendTransfer,
  uuidBytes,
  type TestCtx,
  type TestUser,
} from './helpers';

interface ReceiptParts {
  transferId?: string;
  recipientId?: string;
  manifest?: Buffer;
  edPk?: Uint8Array;
  openedAt?: number;
  signer?: Uint8Array;
  label?: string;
}

function makeReceipt(u: TestUser, transferId: string, manifestB64: string, o: ReceiptParts = {}) {
  const manifest = o.manifest ?? Buffer.from(manifestB64, 'base64');
  const at = Buffer.alloc(8);
  at.writeBigUInt64BE(BigInt(o.openedAt ?? Date.now()));
  const receipt = Buffer.concat([
    Buffer.from(o.label ?? 'seyf/v1/receipt\n', 'utf8'),
    uuidBytes(o.transferId ?? transferId),
    uuidBytes(o.recipientId ?? u.id),
    createHash('sha512').update(manifest).digest(),
    Buffer.from(o.edPk ?? u.edPk),
    at,
  ]);
  const sig = sodium.crypto_sign_detached(receipt, o.signer ?? u.edSk);
  return { receipt: b64(receipt), sig: b64(sig) };
}

describe('signed read receipts', () => {
  let ctx: TestCtx;
  let leyla: TestUser;
  let rauf: TestUser;
  let kamran: TestUser;
  let nigar: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    leyla = await newEnrolledUser(ctx, 'leyla');
    rauf = await newEnrolledUser(ctx, 'rauf');
    kamran = await newEnrolledUser(ctx, 'kamran');
    nigar = await newEnrolledUser(ctx, 'nigar', ['seyf-approver']);
  });
  afterAll(async () => {
    await ctx.close();
  });

  const open = (u: TestUser, id: string) => request(ctx.http).post(`/api/transfers/${id}/open`).set(auth(u));
  const submit = (u: TestUser, id: string, body: unknown) => request(ctx.http).post(`/api/transfers/${id}/receipt`).set(auth(u)).send(body as object);
  const list = (u: TestUser, id: string) => request(ctx.http).get(`/api/transfers/${id}/receipts`).set(auth(u));

  async function openedTransfer(o: { requestReceipt?: boolean; label?: 'confidential' | 'strictly-confidential' | 'internal' } = {}) {
    const t = await sendTransfer(ctx, leyla, [rauf], { label: o.label ?? 'confidential', maxOpens: 1, requestReceipt: o.requestReceipt ?? true });
    if (o.label === 'strictly-confidential') await approveTransfer(ctx, nigar, t.transferId);
    const r = await open(rauf, t.transferId);
    expect(r.status).toBe(200);
    return { ...t, opened: r.body as { manifest: string; receiptRequested: boolean } };
  }

  async function refusedUnchanged(call: () => Promise<request.Response>, status: number) {
    const before = await dbDigest(ctx);
    const r = await call();
    expect(r.status, JSON.stringify(r.body)).toBe(status);
    expect(await dbDigest(ctx)).toEqual(before);
    return r;
  }

  it('stores a valid receipt, audits it once and shows it to the sender only', async () => {
    const t = await openedTransfer();
    expect(t.opened.receiptRequested).toBe(true);
    const landing = await request(ctx.http).get(`/api/transfers/${t.transferId}`).set(auth(rauf));
    expect(landing.body.self.receiptRequested).toBe(true);

    const body = makeReceipt(rauf, t.transferId, t.opened.manifest);
    expect((await submit(rauf, t.transferId, body)).status).toBe(204);
    expect(await auditCount(ctx, 'RECEIPT_SIGNED', t.transferId)).toBe(1);

    const got = await list(leyla, t.transferId);
    expect(got.status).toBe(200);
    expect(got.body.manifest).toBe(t.body.manifest);
    expect(got.body.manifestSig).toBe(t.body.manifestSig);
    expect(got.body.receipts).toEqual([{ userId: rauf.id, receipt: body.receipt, sig: body.sig }]);

    const sent = await request(ctx.http).get('/api/transfers/sent').set(auth(leyla));
    const item = sent.body.find((s: { transferId: string }) => s.transferId === t.transferId);
    expect(item.receiptRequested).toBe(true);
    expect(item.recipients[0].receiptSigned).toBe(true);

    await refusedUnchanged(() => list(rauf, t.transferId), 404);
    await refusedUnchanged(() => list(kamran, t.transferId), 404);
    await refusedUnchanged(() => submit(rauf, t.transferId, body), 409);
  });

  it('refuses a bad signature', async () => {
    const t = await openedTransfer();
    const body = makeReceipt(rauf, t.transferId, t.opened.manifest);
    const sig = Buffer.from(body.sig, 'base64');
    sig[5]! ^= 0x01;
    await refusedUnchanged(() => submit(rauf, t.transferId, { ...body, sig: b64(sig) }), 400);
    const receipt = Buffer.from(body.receipt, 'base64');
    receipt[150]! ^= 0x01;
    await refusedUnchanged(() => submit(rauf, t.transferId, { ...body, receipt: b64(receipt) }), 400);
  });

  it('refuses a receipt made with the wrong key', async () => {
    const t = await openedTransfer();
    await refusedUnchanged(() => submit(rauf, t.transferId, makeReceipt(rauf, t.transferId, t.opened.manifest, { signer: kamran.edSk })), 400);
    await refusedUnchanged(
      () => submit(rauf, t.transferId, makeReceipt(rauf, t.transferId, t.opened.manifest, { edPk: kamran.edPk, signer: kamran.edSk })),
      400,
    );
  });

  it('refuses a receipt replayed on another transfer or naming another recipient', async () => {
    const a = await openedTransfer();
    const b = await openedTransfer();
    const forA = makeReceipt(rauf, a.transferId, a.opened.manifest);
    await refusedUnchanged(() => submit(rauf, b.transferId, forA), 400);
    await refusedUnchanged(() => submit(rauf, b.transferId, makeReceipt(rauf, b.transferId, a.opened.manifest)), 400);
    await refusedUnchanged(() => submit(rauf, a.transferId, makeReceipt(rauf, a.transferId, a.opened.manifest, { recipientId: kamran.id })), 400);
    expect((await submit(rauf, a.transferId, forA)).status).toBe(204);
  });

  it('refuses anyone who is not a recipient with the same 404 as a missing transfer', async () => {
    const t = await openedTransfer();
    await refusedUnchanged(() => submit(kamran, t.transferId, makeReceipt(kamran, t.transferId, t.opened.manifest)), 404);
    await refusedUnchanged(() => submit(leyla, t.transferId, makeReceipt(leyla, t.transferId, t.opened.manifest)), 404);
    const missing = '6f1d2a8e-1b7c-4c3e-9a5f-2d4b6c8e0a1f';
    await refusedUnchanged(() => submit(rauf, missing, makeReceipt(rauf, missing, t.opened.manifest)), 404);
  });

  it('refuses before the first open, when none was requested, and with an implausible time', async () => {
    const unopened = await sendTransfer(ctx, leyla, [rauf], { label: 'confidential', requestReceipt: true });
    await refusedUnchanged(() => submit(rauf, unopened.transferId, makeReceipt(rauf, unopened.transferId, unopened.body.manifest)), 409);

    const plain = await openedTransfer({ requestReceipt: false });
    expect(plain.opened.receiptRequested).toBe(false);
    await refusedUnchanged(() => submit(rauf, plain.transferId, makeReceipt(rauf, plain.transferId, plain.opened.manifest)), 409);

    const t = await openedTransfer();
    const future = Date.now() + 60 * 60_000;
    await refusedUnchanged(() => submit(rauf, t.transferId, makeReceipt(rauf, t.transferId, t.opened.manifest, { openedAt: future })), 400);
    await refusedUnchanged(() => submit(rauf, t.transferId, makeReceipt(rauf, t.transferId, t.opened.manifest, { openedAt: 0 })), 400);
  });

  it('refuses malformed bodies', async () => {
    const t = await openedTransfer();
    const good = makeReceipt(rauf, t.transferId, t.opened.manifest);
    await refusedUnchanged(() => submit(rauf, t.transferId, { ...good, receipt: b64(Buffer.alloc(151)) }), 400);
    await refusedUnchanged(() => submit(rauf, t.transferId, { ...good, sig: b64(Buffer.alloc(63)) }), 400);
    await refusedUnchanged(() => submit(rauf, t.transferId, { ...good, receipt: 'not base64!' }), 400);
    await refusedUnchanged(() => submit(rauf, t.transferId, makeReceipt(rauf, t.transferId, t.opened.manifest, { label: 'seyf/v1/receipX\n' })), 400);
    await refusedUnchanged(() => submit(rauf, t.transferId, { ...good, extra: 1 }), 400);
  });

  it('always requests a receipt for strictly-confidential transfers', async () => {
    const t = await openedTransfer({ label: 'strictly-confidential', requestReceipt: false });
    expect(t.opened.receiptRequested).toBe(true);
    expect((await submit(rauf, t.transferId, makeReceipt(rauf, t.transferId, t.opened.manifest))).status).toBe(204);
  });
});
