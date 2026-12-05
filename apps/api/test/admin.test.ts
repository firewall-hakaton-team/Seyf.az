import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auth,
  buildTransfer,
  createTestApp,
  dbDigest,
  newEnrolledUser,
  recipientRow,
  sendTransfer,
  type TestCtx,
  type TestUser,
} from './helpers';

describe('admin overview and admin delete', () => {
  let ctx: TestCtx;
  let admin: TestUser;
  let auditor: TestUser;
  let leyla: TestUser;
  let rauf: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    admin = await newEnrolledUser(ctx, 'admin', ['seyf-admin']);
    auditor = await newEnrolledUser(ctx, 'auditor', ['seyf-auditor']);
    leyla = await newEnrolledUser(ctx, 'leyla');
    rauf = await newEnrolledUser(ctx, 'rauf');
  });
  afterAll(async () => {
    await ctx.close();
  });

  const overview = (u: TestUser) => request(ctx.http).get('/api/admin/overview').set(auth(u));
  const del = (u: TestUser, id: string) => request(ctx.http).delete(`/api/admin/transfers/${id}`).set(auth(u));

  it('shows per-user usage against the quota and live transfers, without names or keys', async () => {
    const { transferId } = await sendTransfer(ctx, leyla, [rauf], { ctLen: 4096, maxOpens: 2 });
    await request(ctx.http).post(`/api/transfers/${transferId}/open`).set(auth(rauf));
    const unfinished = buildTransfer(leyla, [rauf], { ctLen: 1000 });
    expect((await request(ctx.http).post('/api/transfers').set(auth(leyla)).send(unfinished)).status).toBe(201);

    const r = await overview(admin);
    expect(r.status).toBe(200);
    expect(r.body.quotaBytes).toBe(ctx.config.userQuotaBytes);
    const me = r.body.users.find((u: { userId: string }) => u.userId === leyla.id);
    expect(me).toMatchObject({ email: leyla.email, enrolled: true, usedBytes: 5096, liveTransfers: 2 });
    const t = r.body.transfers.find((x: { transferId: string }) => x.transferId === transferId);
    expect(t).toMatchObject({ ownerId: leyla.id, ctLen: 4096, completed: true, recipients: 1, opensUsed: 1 });
    expect(r.body.transfers.find((x: { transferId: string }) => x.transferId === unfinished.transferId).completed).toBe(false);
    expect(r.body.totals.usedBytes).toBeGreaterThanOrEqual(5096);
    // never key material or ciphertext metadata
    const raw = JSON.stringify(r.body);
    for (const k of ['sealed', 'manifest', 'metaCt', 'objectKey', 'object_key']) expect(raw).not.toContain(k);
  });

  it('is admin-only: auditors and users get 403 and nothing changes', async () => {
    const before = await dbDigest(ctx);
    expect((await overview(auditor)).status).toBe(403);
    expect((await overview(leyla)).status).toBe(403);
    expect(await dbDigest(ctx)).toEqual(before);
  });

  it('deletes a transfer now: keys gone, opens refused, object removed, audited', async () => {
    const { transferId, objectKey } = await sendTransfer(ctx, leyla, [rauf]);
    const r = await del(admin, transferId);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ transferId });
    expect((await recipientRow(ctx, transferId, rauf.id))!.sealed_key).toBeNull();
    expect(ctx.store.objects.has(objectKey)).toBe(false);
    expect((await request(ctx.http).post(`/api/transfers/${transferId}/open`).set(auth(rauf))).status).toBe(410);
    const ev = await ctx.owner.query(
      "SELECT actor, detail FROM audit_event WHERE action = 'TRANSFER_DELETED' AND detail->>'transferId' = $1",
      [transferId],
    );
    expect(ev.rows).toEqual([{ actor: admin.id, detail: { transferId, reason: 'ADMIN', sealedKeysCleared: 1 } }]);
    const row = await ctx.owner.query('SELECT deleted_at, object_deleted_at FROM transfer WHERE id = $1', [transferId]);
    expect(row.rows[0].deleted_at).not.toBeNull();
    expect(row.rows[0].object_deleted_at).not.toBeNull();
    // frees the owner's quota
    const after = await overview(admin);
    expect(after.body.transfers.some((x: { transferId: string }) => x.transferId === transferId)).toBe(false);
  });

  it('refuses non-admins and unknown or already-deleted transfers without changing anything', async () => {
    const { transferId } = await sendTransfer(ctx, leyla, [rauf]);
    const before = await dbDigest(ctx);
    expect((await del(leyla, transferId)).status).toBe(403);
    expect((await del(auditor, transferId)).status).toBe(403);
    expect((await del(admin, randomUUID())).status).toBe(404);
    expect(await dbDigest(ctx)).toEqual(before);
    expect((await del(admin, transferId)).status).toBe(200);
    const again = await dbDigest(ctx);
    expect((await del(admin, transferId)).status).toBe(404);
    expect(await dbDigest(ctx)).toEqual(again);
  });

  it('rejects a malformed id with 400', async () => {
    expect((await del(admin, 'nope')).status).toBe(400);
  });
});
