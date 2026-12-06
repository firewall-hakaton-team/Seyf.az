import { randomUUID } from 'node:crypto';
import sodium from 'libsodium-wrappers';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auth, b64, createTestApp, dbDigest, makeUser, newEnrolledUser, type TestCtx, type TestUser } from './helpers';

/** Guardian recovery (crypto-spec section 15): the server stores and relays opaque sealed bytes only. */
describe('guardian recovery API', () => {
  let ctx: TestCtx;
  let owner: TestUser;
  let g: TestUser[];
  let outsider: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    owner = await newEnrolledUser(ctx, 'owner');
    g = [];
    for (let i = 0; i < 6; i++) g.push(await newEnrolledUser(ctx, `guardian${i}`));
    outsider = await newEnrolledUser(ctx, 'outsider');
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(() => {
    ctx.mailer.sent.length = 0;
  });

  const put = (u: TestUser, body: unknown) => request(ctx.http).put('/api/recovery/guardians').set(auth(u)).send(body as object);
  const getSetup = (u: TestUser) => request(ctx.http).get('/api/recovery/guardians').set(auth(u));
  const createReq = (u: TestUser, body: unknown) => request(ctx.http).post('/api/recovery/requests').set(auth(u)).send(body as object);
  const mine = (u: TestUser) => request(ctx.http).get('/api/recovery/requests/mine').set(auth(u));
  const pending = (u: TestUser) => request(ctx.http).get('/api/recovery/requests/pending').set(auth(u));
  const approve = (u: TestUser, id: string, share = b64(sodium.randombytes_buf(114))) =>
    request(ctx.http).post(`/api/recovery/requests/${id}/approve`).set(auth(u)).send({ releasedShare: share });
  const refuse = (u: TestUser, id: string) => request(ctx.http).post(`/api/recovery/requests/${id}/refuse`).set(auth(u)).send({});
  const shares = (u: TestUser, id: string) => request(ctx.http).get(`/api/recovery/requests/${id}/shares`).set(auth(u));
  const cancel = (u: TestUser, id: string) => request(ctx.http).delete(`/api/recovery/requests/${id}`).set(auth(u));

  /** A share sealed to the guardian's real x_pk, as the browser does: the server cannot open it. */
  function setupBody(guardians: TestUser[], setupId = randomUUID()) {
    return {
      setupId,
      guardianBackup: b64(sodium.randombytes_buf(104)),
      shares: guardians.map((x) => ({ guardianId: x.id, sealedShare: b64(sodium.crypto_box_seal(sodium.randombytes_buf(66), x.xPk)) })),
    };
  }
  const requestBody = () => ({ requestId: randomUUID(), requestPk: b64(sodium.crypto_box_keypair().publicKey) });

  async function refusedUnchanged(call: () => Promise<request.Response>, status: number) {
    const before = await dbDigest(ctx);
    const r = await call();
    expect(r.status, JSON.stringify(r.body)).toBe(status);
    expect(await dbDigest(ctx)).toEqual(before);
    return r;
  }

  it('refuses a malformed guardian setup and stores nothing', async () => {
    const five = g.slice(0, 5);
    await refusedUnchanged(() => put(owner, setupBody(g.slice(0, 4))), 400);
    await refusedUnchanged(() => put(owner, setupBody(g.slice(0, 6))), 400);
    await refusedUnchanged(() => put(owner, setupBody([g[0]!, g[0]!, g[1]!, g[2]!, g[3]!])), 400);
    await refusedUnchanged(() => put(owner, setupBody([owner, ...g.slice(0, 4)])), 400);
    const unkeyed = makeUser(ctx, 'unkeyed');
    await request(ctx.http).get('/api/me').set(auth(unkeyed)); // exists as a user, has no keys
    await refusedUnchanged(() => put(owner, setupBody([unkeyed, ...g.slice(0, 4)])), 400);
    const short = setupBody(five);
    short.shares[2]!.sealedShare = b64(sodium.randombytes_buf(113));
    await refusedUnchanged(() => put(owner, short), 400);
    const badBackup = setupBody(five);
    badBackup.guardianBackup = b64(sodium.randombytes_buf(103));
    await refusedUnchanged(() => put(owner, badBackup), 400);
    await refusedUnchanged(() => put(owner, { ...setupBody(five), extra: 1 }), 400);
    // the caller needs keys of their own
    const noKeys = makeUser(ctx, 'nokeys');
    await request(ctx.http).get('/api/me').set(auth(noKeys));
    await refusedUnchanged(() => put(noKeys, setupBody(five)), 400);
  });

  it('stores a setup, lists the guardians to the owner only, never returns the backup', async () => {
    const body = setupBody(g.slice(0, 5));
    const r = await put(owner, body);
    expect(r.status, JSON.stringify(r.body)).toBe(204);
    const s = await getSetup(owner);
    expect(s.status).toBe(200);
    expect(s.body.setupId).toBe(body.setupId);
    expect(s.body.threshold).toBe(3);
    expect(s.body.guardians.map((x: { userId: string }) => x.userId).sort()).toEqual(g.slice(0, 5).map((x) => x.id).sort());
    expect(JSON.stringify(s.body)).not.toContain(body.guardianBackup);
    await refusedUnchanged(() => getSetup(outsider), 404);
    const a = await ctx.owner.query("SELECT actor, detail FROM audit_event WHERE action = 'RECOVERY_SETUP' ORDER BY seq DESC LIMIT 1");
    expect(a.rows[0]).toEqual({ actor: owner.id, detail: { setupId: body.setupId, state: 'set' } });
  });

  it('two approvals release nothing; a refusal does not count; three release to the owner only', async () => {
    await refusedUnchanged(() => createReq(outsider, requestBody()), 404); // no setup of their own
    await refusedUnchanged(() => createReq(owner, { requestId: randomUUID(), requestPk: b64(sodium.randombytes_buf(31)) }), 400);

    const rb = requestBody();
    const c = await createReq(owner, rb);
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect(c.body).toMatchObject({ requestId: rb.requestId, requestPk: rb.requestPk, threshold: 3, approvals: 0, released: false });
    expect(Date.parse(c.body.expiresAt) - Date.parse(c.body.createdAt)).toBe(48 * 3_600_000);
    // content-free mail to the five guardians
    expect(ctx.mailer.sent.map((m) => m.to).sort()).toEqual(g.slice(0, 5).map((x) => x.email).sort());
    for (const m of ctx.mailer.sent) expect(m.text).not.toMatch(/[A-Za-z0-9+/]{40,}={0,2}/);
    await refusedUnchanged(() => createReq(owner, requestBody()), 409); // one open request at a time
    const id = rb.requestId;

    // pending: each guardian sees their own sealed share; outsider and owner see nothing
    const p0 = await pending(g[0]!);
    expect(p0.body).toHaveLength(1);
    expect(p0.body[0]).toMatchObject({ requestId: id, ownerId: owner.id, requestPk: rb.requestPk });
    const stored = await ctx.owner.query('SELECT sealed_share FROM recovery_share WHERE guardian_id = $1', [g[0]!.id]);
    expect(p0.body[0].sealedShare).toBe(stored.rows[0].sealed_share.toString('base64'));
    expect((await pending(outsider)).body).toEqual([]);
    expect((await pending(owner)).body).toEqual([]);
    expect((await pending(g[5]!)).body).toEqual([]);

    // only guardians may answer
    await refusedUnchanged(() => approve(outsider, id), 404);
    await refusedUnchanged(() => approve(owner, id), 404);
    await refusedUnchanged(() => approve(g[5]!, id), 404);
    await refusedUnchanged(() => approve(g[0]!, id, b64(sodium.randombytes_buf(113))), 400);
    await refusedUnchanged(() => approve(g[0]!, randomUUID()), 404);

    const released = [b64(sodium.randombytes_buf(114)), b64(sodium.randombytes_buf(114)), b64(sodium.randombytes_buf(114))];
    expect((await approve(g[0]!, id, released[0])).status).toBe(204);
    expect((await approve(g[1]!, id, released[1])).status).toBe(204);
    await refusedUnchanged(() => approve(g[0]!, id), 409); // once per guardian
    await refusedUnchanged(() => refuse(g[0]!, id), 409);
    expect((await refuse(g[2]!, id)).status).toBe(204);
    expect((await pending(g[0]!)).body).toEqual([]); // answered

    // TWO APPROVALS (plus a refusal) RELEASE NOTHING
    const two = await refusedUnchanged(() => shares(owner, id), 409);
    expect(two.body).toEqual({ error: 'CONFLICT', message: 'not enough approvals' });
    const m2 = await mine(owner);
    expect(m2.body).toMatchObject({ approvals: 2, released: false });
    await refusedUnchanged(() => shares(g[0]!, id), 404);

    expect((await approve(g[3]!, id, released[2])).status).toBe(204);
    expect((await mine(owner)).body).toMatchObject({ approvals: 3, released: true });
    // still nobody but the owner
    await refusedUnchanged(() => shares(g[0]!, id), 404);
    await refusedUnchanged(() => shares(outsider, id), 404);

    const setup = await ctx.owner.query('SELECT guardian_backup FROM recovery_setup WHERE owner_id = $1 AND removed_at IS NULL', [owner.id]);
    const s = await shares(owner, id);
    expect(s.status).toBe(200);
    expect(s.body.guardianBackup).toBe(setup.rows[0].guardian_backup.toString('base64'));
    expect([...s.body.releasedShares].sort()).toEqual([...released].sort());
    // a second read works (the device may retry) and audits once
    expect((await shares(owner, id)).status).toBe(200);
    const rel = await ctx.owner.query("SELECT actor, detail FROM audit_event WHERE action = 'RECOVERY_RELEASED' AND detail->>'requestId' = $1", [id]);
    expect(rel.rows).toHaveLength(1);
    expect(rel.rows[0].actor).toBe(owner.id);
    expect(Object.keys(rel.rows[0].detail).sort()).toEqual(['requestId', 'setupId']);
    const answers = await ctx.owner.query(
      "SELECT action, actor FROM audit_event WHERE action IN ('RECOVERY_APPROVED','RECOVERY_REFUSED') AND detail->>'requestId' = $1 ORDER BY seq",
      [id],
    );
    expect(answers.rows.map((r) => r.action)).toEqual(['RECOVERY_APPROVED', 'RECOVERY_APPROVED', 'RECOVERY_REFUSED', 'RECOVERY_APPROVED']);

    // the owner cancels: shares are gone and nothing more is released
    await refusedUnchanged(() => cancel(outsider, id), 404);
    await refusedUnchanged(() => cancel(g[0]!, id), 404);
    expect((await cancel(owner, id)).status).toBe(204);
    await refusedUnchanged(() => cancel(owner, id), 410);
    await refusedUnchanged(() => shares(owner, id), 410);
    await refusedUnchanged(() => approve(g[4]!, id), 410);
    await refusedUnchanged(() => mine(owner), 404);
    const wiped = await ctx.owner.query('SELECT count(*)::int AS n FROM recovery_approval WHERE request_id = $1 AND released_share IS NOT NULL', [id]);
    expect(wiped.rows[0].n).toBe(0);
  });

  it('an expired request answers 410 and frees the slot for a new one', async () => {
    const rb = requestBody();
    expect((await createReq(owner, rb)).status).toBe(201);
    for (const x of g.slice(0, 3)) expect((await approve(x, rb.requestId)).status).toBe(204);
    await ctx.owner.query(
      "UPDATE recovery_request SET created_at = clock_timestamp() - interval '49 hours', expires_at = clock_timestamp() - interval '1 hour' WHERE id = $1",
      [rb.requestId],
    );
    await refusedUnchanged(() => shares(owner, rb.requestId), 410);
    await refusedUnchanged(() => approve(g[3]!, rb.requestId), 410);
    await refusedUnchanged(() => mine(owner), 404);
    expect((await pending(g[3]!)).body).toEqual([]);
    const next = requestBody();
    expect((await createReq(owner, next)).status).toBe(201);
    expect((await mine(owner)).body.requestId).toBe(next.requestId);
    expect((await cancel(owner, next.requestId)).status).toBe(204);
  });

  it('a new setup replaces the old one: its request closes, old shares and backup are wiped', async () => {
    const rb = requestBody();
    expect((await createReq(owner, rb)).status).toBe(201);
    expect((await approve(g[0]!, rb.requestId)).status).toBe(204);
    const oldSetup = (await getSetup(owner)).body.setupId as string;

    const nb = setupBody([g[1]!, g[2]!, g[3]!, g[4]!, g[5]!]);
    expect((await put(owner, nb)).status).toBe(204);
    await refusedUnchanged(() => put(outsider, { ...setupBody(g.slice(0, 5)), setupId: nb.setupId }), 409); // setupId taken
    expect((await getSetup(owner)).body.setupId).toBe(nb.setupId);
    // the old request is closed and g0 is no longer a guardian
    await refusedUnchanged(() => approve(g[1]!, rb.requestId), 404);
    await refusedUnchanged(() => shares(owner, rb.requestId), 410);
    const old = await ctx.owner.query('SELECT guardian_backup, removed_at FROM recovery_setup WHERE id = $1', [oldSetup]);
    expect(old.rows[0].guardian_backup).toBeNull();
    expect(old.rows[0].removed_at).not.toBeNull();
    const oldShares = await ctx.owner.query('SELECT count(*)::int AS n FROM recovery_share WHERE setup_id = $1', [oldSetup]);
    expect(oldShares.rows[0].n).toBe(0);
    const rs = await ctx.owner.query('SELECT count(*)::int AS n FROM recovery_approval WHERE request_id = $1 AND released_share IS NOT NULL', [rb.requestId]);
    expect(rs.rows[0].n).toBe(0);
  });

  it('removing the setup wipes it; then there is nothing to request', async () => {
    const setupId = (await getSetup(owner)).body.setupId as string;
    await refusedUnchanged(() => request(ctx.http).delete('/api/recovery/guardians').set(auth(outsider)), 404);
    expect((await request(ctx.http).delete('/api/recovery/guardians').set(auth(owner))).status).toBe(204);
    await refusedUnchanged(() => getSetup(owner), 404);
    await refusedUnchanged(() => createReq(owner, requestBody()), 404);
    const s = await ctx.owner.query('SELECT guardian_backup FROM recovery_setup WHERE id = $1', [setupId]);
    expect(s.rows[0].guardian_backup).toBeNull();
    const a = await ctx.owner.query("SELECT detail FROM audit_event WHERE action = 'RECOVERY_SETUP' ORDER BY seq DESC LIMIT 1");
    expect(a.rows[0].detail).toEqual({ setupId, state: 'removed' });
  });

  it('every recovery route needs a token', async () => {
    const id = randomUUID();
    const calls = [
      request(ctx.http).put('/api/recovery/guardians').send({}),
      request(ctx.http).get('/api/recovery/guardians'),
      request(ctx.http).delete('/api/recovery/guardians'),
      request(ctx.http).post('/api/recovery/requests').send({}),
      request(ctx.http).get('/api/recovery/requests/mine'),
      request(ctx.http).get('/api/recovery/requests/pending'),
      request(ctx.http).delete(`/api/recovery/requests/${id}`),
      request(ctx.http).post(`/api/recovery/requests/${id}/approve`).send({}),
      request(ctx.http).post(`/api/recovery/requests/${id}/refuse`).send({}),
      request(ctx.http).get(`/api/recovery/requests/${id}/shares`),
    ];
    for (const c of calls) expect((await c).status).toBe(401);
  });
});
