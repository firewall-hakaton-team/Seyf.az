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

describe('owner delete: DELETE /transfers/:id', () => {
  let ctx: TestCtx;
  let leyla: TestUser;
  let rauf: TestUser;
  let kamran: TestUser;
  let admin: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    leyla = await newEnrolledUser(ctx, 'leyla');
    rauf = await newEnrolledUser(ctx, 'rauf');
    kamran = await newEnrolledUser(ctx, 'kamran');
    admin = await newEnrolledUser(ctx, 'admin', ['seyf-admin']);
  });
  afterAll(async () => {
    await ctx.close();
  });

  const del = (u: TestUser, id: string) => request(ctx.http).delete(`/api/transfers/${id}`).set(auth(u));

  it('ends access for every recipient at once, removes the object and audits it', async () => {
    const { transferId, objectKey } = await sendTransfer(ctx, leyla, [rauf, kamran], { maxOpens: 3 });
    expect((await request(ctx.http).post(`/api/transfers/${transferId}/open`).set(auth(rauf))).status).toBe(200);

    const r = await del(leyla, transferId);
    expect(r.status).toBe(204);
    expect((await recipientRow(ctx, transferId, rauf.id))!.sealed_key).toBeNull();
    expect((await recipientRow(ctx, transferId, kamran.id))!.sealed_key).toBeNull();
    expect(ctx.store.objects.has(objectKey)).toBe(false);
    for (const u of [rauf, kamran]) {
      expect((await request(ctx.http).post(`/api/transfers/${transferId}/open`).set(auth(u))).status).toBe(410);
    }
    const ev = await ctx.owner.query(
      "SELECT actor, detail FROM audit_event WHERE action = 'TRANSFER_DELETED' AND detail->>'transferId' = $1",
      [transferId],
    );
    expect(ev.rows).toEqual([{ actor: leyla.id, detail: { transferId, reason: 'OWNER', sealedKeysCleared: 2 } }]);

    const sent = await request(ctx.http).get('/api/transfers/sent').set(auth(leyla));
    expect(sent.body.find((t: { transferId: string }) => t.transferId === transferId).deleted).toBe(true);
  });

  it('can end an unfinished upload and frees its quota', async () => {
    ctx.config.userQuotaBytes = 5000;
    try {
      const fresh = await newEnrolledUser(ctx, 'sender');
      const own = buildTransfer(fresh, [rauf], { ctLen: 5000 });
      expect((await request(ctx.http).post('/api/transfers').set(auth(fresh)).send(own)).status).toBe(201);
      expect((await request(ctx.http).post('/api/transfers').set(auth(fresh)).send(buildTransfer(fresh, [rauf], { ctLen: 1 }))).status).toBe(422);
      expect((await del(fresh, own.transferId)).status).toBe(204);
      expect((await request(ctx.http).post('/api/transfers').set(auth(fresh)).send(buildTransfer(fresh, [rauf], { ctLen: 5000 }))).status).toBe(201);
    } finally {
      ctx.config.userQuotaBytes = 2 * 1024 * 1024 * 1024;
    }
  });

  it('is 404 for recipients, other users, admins (they use the admin route), unknown and already-deleted transfers', async () => {
    const { transferId } = await sendTransfer(ctx, leyla, [rauf]);
    const before = await dbDigest(ctx);
    expect((await del(rauf, transferId)).status).toBe(404);
    expect((await del(kamran, transferId)).status).toBe(404);
    expect((await del(admin, transferId)).status).toBe(404);
    expect((await del(leyla, randomUUID())).status).toBe(404);
    expect(await dbDigest(ctx)).toEqual(before);
    expect((await del(leyla, transferId)).status).toBe(204);
    const after = await dbDigest(ctx);
    expect((await del(leyla, transferId)).status).toBe(404);
    expect(await dbDigest(ctx)).toEqual(after);
  });

  it('rejects a malformed id with 400', async () => {
    expect((await del(leyla, 'nope')).status).toBe(400);
  });
});
