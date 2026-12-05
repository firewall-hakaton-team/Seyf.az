import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auth, buildTransfer, createTestApp, dbDigest, newEnrolledUser, sendTransfer, type TestCtx, type TestUser } from './helpers';

const MB = 1024 * 1024;

describe('multi-file transfers', () => {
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

  const create = (body: unknown) => request(ctx.http).post('/api/transfers').set(auth(leyla)).send(body as object);

  async function refusedUnchanged(body: unknown) {
    const before = await dbDigest(ctx);
    const r = await create(body);
    expect(r.status, JSON.stringify(r.body)).toBe(400);
    expect(await dbDigest(ctx)).toEqual(before);
  }

  it('sends three files as one transfer, one open releases one key for all of them', async () => {
    const t = await sendTransfer(ctx, leyla, [rauf], { parts: [70_045, 46, 65_598], maxOpens: 1 });
    expect(t.body.ctLen).toBe(70_045 + 46 + 65_598);
    const used = await ctx.owner.query('SELECT ct_len FROM transfer WHERE id = $1', [t.transferId]);
    expect(Number(used.rows[0].ct_len)).toBe(t.body.ctLen);
    const opened = await request(ctx.http).post(`/api/transfers/${t.transferId}/open`).set(auth(rauf));
    expect(opened.status).toBe(200);
    expect(Buffer.from(opened.body.manifest, 'base64').toString()).toContain('"parts":[70045,46,65598]');
    expect((await request(ctx.http).post(`/api/transfers/${t.transferId}/open`).set(auth(rauf))).status).toBe(410);
  });

  it('allows up to 250 MB in all as long as each file stays within 110 MB', async () => {
    const r = await create(buildTransfer(leyla, [rauf], { parts: [100 * MB, 100 * MB, 40 * MB] }));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  });

  it('refuses a single file over 110 MB, a part over 110 MB and a total over 250 MB', async () => {
    await refusedUnchanged(buildTransfer(leyla, [rauf], { ctLen: 110 * MB + 1 }));
    await refusedUnchanged(buildTransfer(leyla, [rauf], { parts: [110 * MB + 1, 1000] }));
    await refusedUnchanged(buildTransfer(leyla, [rauf], { parts: [100 * MB, 100 * MB, 50 * MB + 1] }));
  });

  it('refuses part lists that do not add up, have one or more than ten parts, or appear in a v1 manifest', async () => {
    await refusedUnchanged(buildTransfer(leyla, [rauf], { parts: [1000, 2000], ctLen: 3001 }));
    await refusedUnchanged(buildTransfer(leyla, [rauf], { parts: [1000] }));
    await refusedUnchanged(buildTransfer(leyla, [rauf], { parts: Array(11).fill(1000) }));
    await refusedUnchanged(buildTransfer(leyla, [rauf], { parts: [1000, 0] }));
    await refusedUnchanged(buildTransfer(leyla, [rauf], { mutateManifest: (m) => Object.assign(m, { parts: [512, 512] }) }));
    await refusedUnchanged(
      buildTransfer(leyla, [rauf], {
        parts: [512, 512],
        mutateManifest: (m) => {
          delete m.parts;
        },
      }),
    );
  });
});
