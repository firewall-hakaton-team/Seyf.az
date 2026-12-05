import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auth, createTestApp, newEnrolledUser, type TestCtx, type TestUser } from './helpers';

describe('external audit anchors (#28)', () => {
  let ctx: TestCtx;
  let auditor: TestUser;
  let plain: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    auditor = await newEnrolledUser(ctx, 'anchor-auditor', ['seyf-auditor']);
    plain = await newEnrolledUser(ctx, 'anchor-plain');
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('anchor routes are for auditors only', async () => {
    expect((await request(ctx.http).get('/api/audit/anchors').set(auth(plain))).status).toBe(403);
    expect((await request(ctx.http).post('/api/audit/anchors').set(auth(plain))).status).toBe(403);
    expect(ctx.anchors.objects.size).toBe(0);
  });

  it('anchors the head once, write-once, and mails the compliance mailbox', async () => {
    const head = (await ctx.owner.query('SELECT seq, hash FROM audit_event ORDER BY seq DESC LIMIT 1')).rows[0] as { seq: string; hash: Buffer };
    const r = await request(ctx.http).post('/api/audit/anchors').set(auth(auditor));
    expect(r.status).toBe(201);
    const a = r.body.anchors.find((x: { seq: number }) => x.seq === Number(head.seq));
    expect(a).toMatchObject({ hash: head.hash.toString('base64'), status: 'match' });
    expect(ctx.mailer.sent.some((m) => m.to === 'compliance@seyf.test' && m.subject === `Seyf audit anchor #${head.seq}`)).toBe(true);
    // Same head again: nothing new is written.
    const before = ctx.anchors.objects.size;
    await request(ctx.http).post('/api/audit/anchors').set(auth(auditor));
    expect(ctx.anchors.objects.size).toBe(before);
    // Anchoring writes no audit event: the head did not move.
    const after = (await ctx.owner.query('SELECT max(seq) AS seq FROM audit_event')).rows[0] as { seq: string };
    expect(after.seq).toBe(head.seq);
  });

  it('a chain rebuilt after the anchor no longer matches it', async () => {
    const list = await request(ctx.http).get('/api/audit/anchors').set(auth(auditor));
    const anchored = list.body.anchors[0] as { seq: number; hash: string };
    // The operator rebuilds history: the row at the anchored seq gets a different, self-consistent hash.
    const c = await ctx.owner.connect();
    try {
      await c.query('ALTER TABLE audit_event DISABLE TRIGGER audit_event_no_update_delete');
      await c.query('UPDATE audit_event SET hash = $2 WHERE seq = $1', [anchored.seq, randomBytes(32)]);
      await c.query('ALTER TABLE audit_event ENABLE TRIGGER audit_event_no_update_delete');
    } finally {
      c.release();
    }
    const r = await request(ctx.http).get('/api/audit/anchors').set(auth(auditor));
    expect(r.body.anchors.find((x: { seq: number }) => x.seq === anchored.seq).status).toBe('mismatch');

    const c2 = await ctx.owner.connect();
    try {
      await c2.query('ALTER TABLE audit_event DISABLE TRIGGER audit_event_no_update_delete');
      await c2.query('UPDATE audit_event SET hash = $2 WHERE seq = $1', [anchored.seq, Buffer.from(anchored.hash, 'base64')]);
      await c2.query('ALTER TABLE audit_event ENABLE TRIGGER audit_event_no_update_delete');
    } finally {
      c2.release();
    }
    const ok = await request(ctx.http).get('/api/audit/anchors').set(auth(auditor));
    expect(ok.body.anchors.find((x: { seq: number }) => x.seq === anchored.seq).status).toBe('match');
  });
});
