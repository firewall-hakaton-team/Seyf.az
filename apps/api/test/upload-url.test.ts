import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auth,
  buildTransfer,
  createTestApp,
  dbDigest,
  newEnrolledUser,
  objectKeyFromUrl,
  sendTransfer,
  type TestCtx,
  type TestUser,
} from './helpers';

describe('upload retry: POST /transfers/:id/upload-url', () => {
  let ctx: TestCtx;
  let leyla: TestUser;
  let rauf: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    leyla = await newEnrolledUser(ctx, 'leyla');
    rauf = await newEnrolledUser(ctx, 'rauf');
  });
  afterAll(async () => {
    await ctx.close();
  });

  const uploadUrl = (u: TestUser, id: string) => request(ctx.http).post(`/api/transfers/${id}/upload-url`).set(auth(u));

  async function created() {
    const body = buildTransfer(leyla, [rauf], { ctLen: 2048 });
    const r = await request(ctx.http).post('/api/transfers').set(auth(leyla)).send(body);
    expect(r.status).toBe(201);
    return { body, objectKey: objectKeyFromUrl(r.body.upload.url) };
  }

  it('gives the owner a fresh write-once target for the same object, then completion works', async () => {
    const { body, objectKey } = await created();
    const r = await uploadUrl(leyla, body.transferId);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      upload: {
        url: `memory://put/${objectKey}?len=2048`,
        method: 'PUT',
        headers: { 'content-type': 'application/octet-stream', 'if-none-match': '*' },
      },
    });
    ctx.store.put(objectKey, Buffer.alloc(2048, 1));
    expect((await request(ctx.http).post(`/api/transfers/${body.transferId}/complete`).set(auth(leyla))).status).toBe(200);
  });

  it('returns 409 once the object is stored, so a lost response never causes a second write', async () => {
    const { body, objectKey } = await created();
    ctx.store.put(objectKey, Buffer.alloc(2048, 1));
    const r = await uploadUrl(leyla, body.transferId);
    expect(r.status).toBe(409);
  });

  it('returns 409 for a completed transfer', async () => {
    const { transferId } = await sendTransfer(ctx, leyla, [rauf]);
    expect((await uploadUrl(leyla, transferId)).status).toBe(409);
  });

  it('is 404 for anyone but the owner (recipients included), for unknown and deleted transfers; nothing changes', async () => {
    const { body } = await created();
    const before = await dbDigest(ctx);
    expect((await uploadUrl(rauf, body.transferId)).status).toBe(404);
    expect((await uploadUrl(leyla, randomUUID())).status).toBe(404);
    expect(await dbDigest(ctx)).toEqual(before);
    await ctx.owner.query('UPDATE transfer SET deleted_at = clock_timestamp() WHERE id = $1', [body.transferId]);
    expect((await uploadUrl(leyla, body.transferId)).status).toBe(404);
  });

  it('rejects a malformed id with 400', async () => {
    expect((await uploadUrl(leyla, 'not-a-uuid')).status).toBe(400);
  });
});
