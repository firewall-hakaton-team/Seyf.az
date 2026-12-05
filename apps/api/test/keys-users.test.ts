import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/audit/audit.service';
import {
  auditCount,
  auth,
  b64,
  createTestApp,
  dbDigest,
  enroll,
  keyRecord,
  makeUser,
  newEnrolledUser,
  type TestCtx,
} from './helpers';

describe('keys, directory and /me', () => {
  let ctx: TestCtx;
  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('GET /api/me upserts the caller from the token and reports hasKeys', async () => {
    const u = makeUser(ctx, 'meuser', ['seyf-auditor']);
    const r1 = await request(ctx.http).get('/api/me').set(auth(u));
    expect(r1.status).toBe(200);
    expect(r1.body).toEqual({ userId: u.id, email: u.email, displayName: expect.any(String), roles: ['seyf-auditor'], hasKeys: false });
    expect(Object.keys(r1.body).sort()).toEqual(['displayName', 'email', 'hasKeys', 'roles', 'userId']);
    const row = await ctx.owner.query('SELECT email FROM app_user WHERE id = $1', [u.id]);
    expect(row.rows[0].email).toBe(u.email);
    await enroll(ctx, u);
    const r2 = await request(ctx.http).get('/api/me').set(auth(u));
    expect(r2.body.hasKeys).toBe(true);
    expect(r2.headers['x-seyf-audit-head']).toMatch(/^\d+:[A-Za-z0-9+/]{43}=$/);
    expect(r2.headers['cache-control']).toBe('no-store');
  });

  it('POST /api/keys registers once (KEY_REGISTERED) and the second call is 409 with nothing changed', async () => {
    const u = makeUser(ctx, 'once');
    const first = await request(ctx.http).post('/api/keys').set(auth(u)).send(keyRecord(u));
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ userId: u.id });
    const ev = await ctx.owner.query("SELECT actor, detail FROM audit_event WHERE action = 'KEY_REGISTERED' AND actor = $1", [u.id]);
    expect(ev.rows).toHaveLength(1);
    expect(ev.rows[0].detail).toEqual({ userId: u.id });

    const before = await dbDigest(ctx);
    const second = await request(ctx.http).post('/api/keys').set(auth(u)).send(keyRecord(u));
    expect(second.status).toBe(409);
    expect(second.body.error).toBe('CONFLICT');
    expect(await dbDigest(ctx)).toEqual(before);

    const mine = await request(ctx.http).get('/api/keys/me').set(auth(u));
    expect(mine.status).toBe(200);
    expect(Object.keys(mine.body).sort()).toEqual(['backup', 'keyRecord', 'krSig']);
  });

  it('GET /api/keys/me is 404 without keys', async () => {
    const u = makeUser(ctx, 'nokeys');
    const r = await request(ctx.http).get('/api/keys/me').set(auth(u));
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ error: 'NOT_FOUND' });
  });

  it('rejects a key record for another user id, bad signatures, wrong lengths and non-strict base64', async () => {
    const u = makeUser(ctx, 'badkeys');
    const v = makeUser(ctx, 'badkeys2');
    await request(ctx.http).get('/api/me').set(auth(u)); // upsert first so the digest is stable
    await request(ctx.http).get('/api/me').set(auth(v));
    const victim = randomUUID();
    const casesFor = (who: typeof u): Record<string, unknown>[] => {
      const good = keyRecord(who);
      const kr = Buffer.from(good.keyRecord, 'base64');
      const sig = Buffer.from(good.krSig, 'base64');
      const flipped = Buffer.from(sig);
      flipped[0]! ^= 1;
      const urlSafe = good.keyRecord.replace(/\+/g, '-').replace(/\//g, '_');
      return [
        keyRecord(who, victim), // embedded id is not the caller
        { ...good, krSig: b64(flipped) },
        { ...good, keyRecord: b64(kr.subarray(0, 105)) },
        { ...good, keyRecord: b64(Buffer.concat([kr, Buffer.from([0])])) },
        { ...good, backup: b64(Buffer.alloc(103)) },
        { ...good, backup: b64(Buffer.alloc(105)) },
        { ...good, krSig: b64(Buffer.alloc(63)) },
        { ...good, keyRecord: urlSafe === good.keyRecord ? '-' + good.keyRecord.slice(1) : urlSafe },
        { ...good, keyRecord: good.keyRecord.slice(0, 10) + '\n' + good.keyRecord.slice(10) },
        { ...good, keyRecord: ' ' + good.keyRecord },
        { ...good, keyRecord: good.keyRecord.replace(/=+$/, '') },
        { ...good, keyRecord: good.keyRecord + '=' },
        { ...good, keyRecord: 42 },
        { ...good, userId: victim }, // unknown field: user id never comes from the body
        { keyRecord: good.keyRecord, krSig: good.krSig },
        { ...good, keyRecord: b64(Buffer.concat([Buffer.from('seyf/v1/keyrecorX\n'), kr.subarray(18)])) },
      ];
    };
    const before = await dbDigest(ctx);
    // POST /api/keys is throttled at 10/min per user, so the cases are split across two users.
    const all = [...casesFor(u).slice(0, 9).map((b) => [u, b] as const), ...casesFor(v).slice(9).map((b) => [v, b] as const)];
    for (const [i, [who, body]] of all.entries()) {
      const r = await request(ctx.http).post('/api/keys').set(auth(who)).send(body);
      expect(r.status, `case ${i}`).toBe(400);
      expect(r.body.error, `case ${i}`).toBe('VALIDATION');
    }
    expect(await dbDigest(ctx)).toEqual(before);
  });

  it('rejects non-JSON, arrays, and bodies over 64 kB with 400', async () => {
    const u = makeUser(ctx, 'bodies');
    await request(ctx.http).get('/api/me').set(auth(u));
    const before = await dbDigest(ctx);
    const big = await request(ctx.http)
      .post('/api/keys')
      .set(auth(u))
      .send({ ...keyRecord(u), pad: 'x'.repeat(70_000) });
    expect(big.status).toBe(400);
    expect(big.body).toEqual({ error: 'VALIDATION', message: 'request body too large' });
    const bad = await request(ctx.http).post('/api/keys').set(auth(u)).set('Content-Type', 'application/json').send('{"keyRecord":');
    expect(bad.status).toBe(400);
    const arr = await request(ctx.http).post('/api/keys').set(auth(u)).send([keyRecord(u)]);
    expect(arr.status).toBe(400);
    const form = await request(ctx.http).post('/api/keys').set(auth(u)).type('form').send(keyRecord(u));
    expect(form.status).toBe(400);
    expect(await dbDigest(ctx)).toEqual(before);
  });

  it('A10: 400 and 500 responses and logs never contain the request body', async () => {
    const u = makeUser(ctx, 'canary');
    const canary = 'CANARY_' + randomUUID().replace(/-/g, '');
    const r400 = await request(ctx.http)
      .post('/api/keys')
      .set(auth(u))
      .send({ keyRecord: canary, krSig: canary, backup: canary });
    expect(r400.status).toBe(400);
    expect(JSON.stringify(r400.body)).not.toContain(canary);

    const audit = ctx.app.get(AuditService);
    const spy = vi.spyOn(audit, 'append').mockRejectedValueOnce(new Error(`db exploded ${canary}`));
    const r500 = await request(ctx.http).post('/api/keys').set(auth(u)).send(keyRecord(u));
    spy.mockRestore();
    expect(r500.status).toBe(500);
    expect(r500.body).toEqual({ error: 'INTERNAL' });
    expect(JSON.stringify(r500.body)).not.toContain(canary);
    // fail closed: the key insert rolled back with the audit failure
    expect((await ctx.owner.query('SELECT 1 FROM user_key WHERE user_id = $1', [u.id])).rowCount).toBe(0);

    const r500t = await request(ctx.http).post('/api/transfers').set(auth(u)).send({ transferId: canary });
    expect(r500t.status).toBe(400);
    expect(JSON.stringify(r500t.body)).not.toContain(canary);

    const logs = ctx.logs.join('\n');
    expect(logs).toContain('POST /api/keys -> 500');
    expect(logs).not.toContain(canary);
    expect(logs).not.toContain(u.token);
  });

  describe('directory search', () => {
    it('needs at least 3 characters and only lists enrolled users, max 20, no total', async () => {
      const searcher = makeUser(ctx, 'searcher');
      const tag = `zq${randomUUID().slice(0, 6)}`;
      const enrolled = [];
      for (let i = 0; i < 22; i++) enrolled.push(await newEnrolledUser(ctx, `${tag}e${i}`));
      const lurker = makeUser(ctx, `${tag}lurker`);
      await request(ctx.http).get('/api/me').set(auth(lurker)); // exists in app_user, no keys

      for (const s of ['', 'ab', '  a']) {
        const r = await request(ctx.http).get('/api/users').query({ search: s }).set(auth(searcher));
        expect(r.status, `search=${JSON.stringify(s)}`).toBe(400);
      }
      const none = await request(ctx.http).get('/api/users').set(auth(searcher));
      expect(none.status).toBe(400);
      const extra = await request(ctx.http).get('/api/users').query({ search: tag, limit: 1000 }).set(auth(searcher));
      expect(extra.status).toBe(400);

      const r = await request(ctx.http).get('/api/users').query({ search: tag.toUpperCase() }).set(auth(searcher));
      expect(r.status).toBe(200);
      expect(Array.isArray(r.body)).toBe(true);
      expect(r.body).toHaveLength(20);
      expect(r.body.some((x: { userId: string }) => x.userId === lurker.id)).toBe(false);
      expect(Object.keys(r.body[0]).sort()).toEqual(['displayName', 'email', 'keyRecord', 'krSig', 'userId']);

      const wildcard = await request(ctx.http).get('/api/users').query({ search: '%%%' }).set(auth(searcher));
      expect(wildcard.status).toBe(200);
      expect(wildcard.body).toHaveLength(0);

      const one = await request(ctx.http).get(`/api/users/${enrolled[0]!.id}/key`).set(auth(searcher));
      expect(one.status).toBe(200);
      expect(one.body.userId).toBe(enrolled[0]!.id);
      const missing = await request(ctx.http).get(`/api/users/${lurker.id}/key`).set(auth(searcher));
      expect(missing.status).toBe(404);
      const badId = await request(ctx.http).get('/api/users/NOT-A-UUID/key').set(auth(searcher));
      expect(badId.status).toBe(400);
    });

    it('is rate limited per user (21st request in a minute → 429)', async () => {
      const u = makeUser(ctx, 'hammer');
      const codes: number[] = [];
      for (let i = 0; i < 21; i++) {
        codes.push((await request(ctx.http).get('/api/users').query({ search: 'abc' }).set(auth(u))).status);
      }
      expect(codes.slice(0, 20).every((c) => c === 200)).toBe(true);
      expect(codes[20]).toBe(429);
      const r = await request(ctx.http).get('/api/users').query({ search: 'abc' }).set(auth(u));
      expect(r.body).toEqual({ error: 'TOO_MANY_REQUESTS' });
      // another user is not affected
      const other = makeUser(ctx, 'calm');
      expect((await request(ctx.http).get('/api/users').query({ search: 'abc' }).set(auth(other))).status).toBe(200);
    });
  });

  it('keeps the audit count consistent with registrations', async () => {
    expect(await auditCount(ctx, 'KEY_REGISTERED')).toBeGreaterThan(20);
  });
});
