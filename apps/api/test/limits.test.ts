import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OPEN_FAILURE_LIMIT } from '../src/transfers/transfers.service';
import {
  auditCount,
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

describe('storage quota and failed-open lockout', () => {
  let ctx: TestCtx;
  let rauf: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    rauf = await newEnrolledUser(ctx, 'rauf');
  });
  afterAll(async () => {
    await ctx.close();
  });

  const create = (u: TestUser, body: ReturnType<typeof buildTransfer>) =>
    request(ctx.http).post('/api/transfers').set(auth(u)).send(body);
  const open = (u: TestUser, id: string) => request(ctx.http).post(`/api/transfers/${id}/open`).set(auth(u));

  describe('quota', () => {
    beforeEach(() => {
      ctx.config.userQuotaBytes = 3000;
    });
    afterAll(() => {
      ctx.config.userQuotaBytes = 2 * 1024 * 1024 * 1024;
    });

    it('refuses a transfer that would exceed the quota and leaves the database unchanged', async () => {
      const leyla = await newEnrolledUser(ctx, 'leyla');
      expect((await create(leyla, buildTransfer(leyla, [rauf], { ctLen: 1500 }))).status).toBe(201);
      expect((await create(leyla, buildTransfer(leyla, [rauf], { ctLen: 1500 }))).status).toBe(201);
      const before = await dbDigest(ctx);
      const r = await create(leyla, buildTransfer(leyla, [rauf], { ctLen: 1 }));
      expect(r.status).toBe(422);
      expect(r.body).toEqual({ error: 'UNPROCESSABLE', message: 'storage quota exceeded' });
      expect(await dbDigest(ctx)).toEqual(before);
    });

    it('counts unfinished uploads, and frees space once a transfer is deleted', async () => {
      const leyla = await newEnrolledUser(ctx, 'leyla');
      const first = buildTransfer(leyla, [rauf], { ctLen: 3000 });
      expect((await create(leyla, first)).status).toBe(201); // never completed: still reserved
      expect((await create(leyla, buildTransfer(leyla, [rauf], { ctLen: 1 }))).status).toBe(422);
      await ctx.owner.query('UPDATE transfer SET deleted_at = clock_timestamp() WHERE id = $1', [first.transferId]);
      expect((await create(leyla, buildTransfer(leyla, [rauf], { ctLen: 3000 }))).status).toBe(201);
    });

    it('is per user: one sender at the limit does not block another', async () => {
      const leyla = await newEnrolledUser(ctx, 'leyla');
      const kamran = await newEnrolledUser(ctx, 'kamran');
      expect((await create(leyla, buildTransfer(leyla, [rauf], { ctLen: 3000 }))).status).toBe(201);
      expect((await create(kamran, buildTransfer(kamran, [rauf], { ctLen: 3000 }))).status).toBe(201);
    });

    it('holds under parallel creates: exactly as many succeed as fit', async () => {
      const leyla = await newEnrolledUser(ctx, 'leyla');
      const bodies = Array.from({ length: 10 }, () => buildTransfer(leyla, [rauf], { ctLen: 1000 }));
      const res = await Promise.all(bodies.map((b) => create(leyla, b)));
      expect(res.filter((r) => r.status === 201)).toHaveLength(3);
      expect(res.filter((r) => r.status === 422)).toHaveLength(7);
      const sum = await ctx.owner.query<{ s: string }>(
        'SELECT coalesce(sum(ct_len), 0)::text AS s FROM transfer WHERE owner_id = $1',
        [leyla.id],
      );
      expect(Number(sum.rows[0]!.s)).toBe(3000);
    });
  });

  describe('failed-open lockout', () => {
    it(`refuses every open with 429 after ${OPEN_FAILURE_LIMIT} failures, without consuming or recording anything`, async () => {
      const leyla = await newEnrolledUser(ctx, 'leyla');
      const guesser = await newEnrolledUser(ctx, 'guesser');
      const { transferId } = await sendTransfer(ctx, leyla, [guesser], { maxOpens: 1 });

      for (let i = 0; i < OPEN_FAILURE_LIMIT; i++) {
        expect((await open(guesser, randomUUID())).status).toBe(410);
      }
      const before = await dbDigest(ctx);
      const r = await open(guesser, transferId); // a real, openable transfer
      expect(r.status).toBe(429);
      expect(r.body).toEqual({ error: 'TOO_MANY_REQUESTS' });
      expect(await dbDigest(ctx)).toEqual(before);
      expect((await recipientRow(ctx, transferId, guesser.id))!.opens_used).toBe(0);
    });

    it('is per user: another user opens normally', async () => {
      const leyla = await newEnrolledUser(ctx, 'leyla');
      const guesser = await newEnrolledUser(ctx, 'guesser');
      const kamran = await newEnrolledUser(ctx, 'kamran');
      for (let i = 0; i < OPEN_FAILURE_LIMIT; i++) await open(guesser, randomUUID());
      const { transferId } = await sendTransfer(ctx, leyla, [kamran]);
      expect((await open(kamran, transferId)).status).toBe(200);
    });

    it('never counts successful opens', async () => {
      const leyla = await newEnrolledUser(ctx, 'leyla');
      const kamran = await newEnrolledUser(ctx, 'kamran');
      for (let i = 0; i < OPEN_FAILURE_LIMIT + 2; i++) {
        const { transferId } = await sendTransfer(ctx, leyla, [kamran]);
        expect((await open(kamran, transferId)).status).toBe(200);
      }
      expect(await auditCount(ctx, 'OPEN_DENIED')).toBeGreaterThanOrEqual(OPEN_FAILURE_LIMIT * 2);
    });
  });
});
