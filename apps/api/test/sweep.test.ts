import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SweepService } from '../src/transfers/sweep.service';
import {
  auth,
  buildTransfer,
  createTestApp,
  newEnrolledUser,
  objectKeyFromUrl,
  recipientRow,
  sendTransfer,
  type TestCtx,
  type TestUser,
} from './helpers';

describe('deletion sweep', () => {
  let ctx: TestCtx;
  let sweep: SweepService;
  let leyla: TestUser;
  let rauf: TestUser;
  let kamran: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    sweep = ctx.app.get(SweepService);
    leyla = await newEnrolledUser(ctx, 'leyla');
    rauf = await newEnrolledUser(ctx, 'rauf');
    kamran = await newEnrolledUser(ctx, 'kamran');
  });
  afterAll(async () => {
    await ctx.close();
  });

  const state = async (id: string) =>
    (await ctx.owner.query('SELECT deleted_at, object_deleted_at FROM transfer WHERE id = $1', [id])).rows[0] as {
      deleted_at: Date | null;
      object_deleted_at: Date | null;
    };
  const deletedEvent = async (id: string) =>
    (await ctx.owner.query("SELECT actor, detail FROM audit_event WHERE action = 'TRANSFER_DELETED' AND detail->>'transferId' = $1", [id])).rows;

  it('deletes expired transfers: sealed keys nulled, object removed, TRANSFER_DELETED audited', async () => {
    const { transferId, objectKey } = await sendTransfer(ctx, leyla, [rauf, kamran], { maxOpens: 2 });
    const live = await sendTransfer(ctx, leyla, [rauf], { maxOpens: 1 });
    await ctx.owner.query("UPDATE transfer SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [transferId]);
    const r = await sweep.sweep();
    expect(r.deleted).toContainEqual({ transferId, reason: 'EXPIRED' });
    expect(r.deleted.some((d) => d.transferId === live.transferId)).toBe(false);
    const s = await state(transferId);
    expect(s.deleted_at).not.toBeNull();
    expect(s.object_deleted_at).not.toBeNull();
    expect(ctx.store.objects.has(objectKey)).toBe(false);
    expect(ctx.store.objects.has(live.objectKey)).toBe(true);
    expect((await recipientRow(ctx, transferId, rauf.id))!.sealed_key).toBeNull();
    expect((await recipientRow(ctx, transferId, kamran.id))!.sealed_key).toBeNull();
    expect(await deletedEvent(transferId)).toEqual([{ actor: null, detail: { transferId, reason: 'EXPIRED', sealedKeysCleared: 2 } }]);
    // idempotent
    const again = await sweep.sweep();
    expect(again.deleted.some((d) => d.transferId === transferId)).toBe(false);
    expect(await deletedEvent(transferId)).toHaveLength(1);
  });

  it('spent transfers are kept for 15 minutes after the last open, then deleted', async () => {
    const { transferId, objectKey } = await sendTransfer(ctx, leyla, [rauf], { maxOpens: 1 });
    expect((await request(ctx.http).post(`/api/transfers/${transferId}/open`).set(auth(rauf))).status).toBe(200);
    await sweep.sweep();
    expect((await state(transferId)).deleted_at).toBeNull(); // still inside the re-download window
    expect((await request(ctx.http).post(`/api/transfers/${transferId}/download-url`).set(auth(rauf))).status).toBe(200);
    await ctx.owner.query("UPDATE recipient SET last_open_at = clock_timestamp() - interval '16 minutes' WHERE transfer_id = $1", [transferId]);
    const r = await sweep.sweep();
    expect(r.deleted).toContainEqual({ transferId, reason: 'SPENT' });
    expect(ctx.store.objects.has(objectKey)).toBe(false);
    expect((await request(ctx.http).post(`/api/transfers/${transferId}/download-url`).set(auth(rauf))).status).toBe(410);
  });

  it('a transfer with a recipient who still has opens left is not deleted; all revoked is', async () => {
    const { transferId } = await sendTransfer(ctx, leyla, [rauf, kamran], { maxOpens: 1 });
    expect((await request(ctx.http).post(`/api/transfers/${transferId}/open`).set(auth(rauf))).status).toBe(200);
    await ctx.owner.query("UPDATE recipient SET last_open_at = clock_timestamp() - interval '1 hour' WHERE transfer_id = $1", [transferId]);
    await sweep.sweep();
    expect((await state(transferId)).deleted_at).toBeNull(); // kamran can still open
    expect((await request(ctx.http).delete(`/api/transfers/${transferId}/recipients/${kamran.id}`).set(auth(leyla))).status).toBe(204);
    const r = await sweep.sweep();
    expect(r.deleted).toContainEqual({ transferId, reason: 'SPENT' });
  });

  it('incomplete uploads older than one hour are deleted; younger ones are kept', async () => {
    const mk = async () => {
      const body = buildTransfer(leyla, [rauf]);
      const c = await request(ctx.http).post('/api/transfers').set(auth(leyla)).send(body);
      const key = objectKeyFromUrl(c.body.upload.url);
      ctx.store.put(key, Buffer.alloc(body.ctLen));
      return { id: body.transferId, key };
    };
    const old = await mk();
    const young = await mk();
    await ctx.owner.query("UPDATE transfer SET created_at = clock_timestamp() - interval '61 minutes' WHERE id = $1", [old.id]);
    const r = await sweep.sweep();
    expect(r.deleted).toContainEqual({ transferId: old.id, reason: 'INCOMPLETE' });
    expect(r.deleted.some((d) => d.transferId === young.id)).toBe(false);
    expect(ctx.store.objects.has(old.key)).toBe(false);
    expect(ctx.store.objects.has(young.key)).toBe(true);
    // a deleted transfer cannot be completed afterwards
    expect((await request(ctx.http).post(`/api/transfers/${old.id}/complete`).set(auth(leyla))).status).toBe(404);
  });

  it('a failed object deletion is retried on the next pass', async () => {
    const { transferId, objectKey } = await sendTransfer(ctx, leyla, [rauf]);
    await ctx.owner.query("UPDATE transfer SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [transferId]);
    const orig = ctx.store.delete.bind(ctx.store);
    ctx.store.delete = async () => {
      throw new Error('store down');
    };
    await sweep.sweep();
    expect((await state(transferId)).deleted_at).not.toBeNull();
    expect((await state(transferId)).object_deleted_at).toBeNull();
    ctx.store.delete = orig;
    await sweep.sweep();
    expect((await state(transferId)).object_deleted_at).not.toBeNull();
    expect(ctx.store.objects.has(objectKey)).toBe(false);
  });
});
