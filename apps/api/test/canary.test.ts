import { createHash, randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CanaryService } from '../src/canary/canary.service';
import { auditCount, auth, createTestApp, dbDigest, newEnrolledUser, sendTransfer, type TestCtx, type TestUser } from './helpers';

const newToken = () => {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: createHash('sha256').update(token).digest('base64url') };
};

describe('leak canary (#68)', () => {
  let ctx: TestCtx;
  let leyla: TestUser;
  let rauf: TestUser;
  let kamran: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    leyla = await newEnrolledUser(ctx, 'leyla');
    rauf = await newEnrolledUser(ctx, 'rauf');
    kamran = await newEnrolledUser(ctx, 'kamran');
  });
  afterAll(async () => {
    await ctx.close();
  });

  const arm = (u: TestUser, id: string, tokenHash: unknown) =>
    request(ctx.http).post(`/api/transfers/${id}/canary`).set(auth(u)).send({ tokenHash });
  /** Background trigger work (audit + mail) runs after the response; wait for it. */
  const settle = async () => {
    const svc = ctx.app.get(CanaryService);
    while (svc.pending.size) await Promise.all([...svc.pending]);
  };
  const shape = (r: request.Response) => ({
    status: r.status,
    text: r.text ?? '',
    length: r.headers['content-length'] ?? null,
    type: r.headers['content-type'] ?? null,
    cache: r.headers['cache-control'],
    head: r.headers['x-seyf-audit-head'] ?? null,
  });

  async function armed() {
    const t = await sendTransfer(ctx, leyla, [rauf]);
    const c = newToken();
    const r = await arm(leyla, t.transferId, c.tokenHash);
    expect(r.status, JSON.stringify(r.body)).toBe(204);
    return { ...t, ...c };
  }

  it('the sender arms once: 204 and CANARY_ARMED, then 409 with nothing changed', async () => {
    const t = await armed();
    expect(await auditCount(ctx, 'CANARY_ARMED', t.transferId)).toBe(1);
    const stored = await ctx.owner.query('SELECT token_hash FROM transfer_canary WHERE transfer_id = $1', [t.transferId]);
    expect(stored.rows[0].token_hash.toString('base64url')).toBe(t.tokenHash);

    const before = await dbDigest(ctx);
    const again = await arm(leyla, t.transferId, newToken().tokenHash);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('CONFLICT');
    expect(await dbDigest(ctx)).toEqual(before);
  });

  it('a recipient, a stranger or an unknown transfer cannot arm (404, nothing changed)', async () => {
    const t = await sendTransfer(ctx, leyla, [rauf]);
    const before = await dbDigest(ctx);
    expect((await arm(rauf, t.transferId, newToken().tokenHash)).status).toBe(404);
    expect((await arm(kamran, t.transferId, newToken().tokenHash)).status).toBe(404);
    expect((await arm(leyla, '6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60', newToken().tokenHash)).status).toBe(404);
    expect(await dbDigest(ctx)).toEqual(before);
  });

  it('rejects a token hash that is not base64url of 32 bytes', async () => {
    const t = await sendTransfer(ctx, leyla, [rauf]);
    for (const bad of ['', 'abc', randomBytes(32).toString('base64'), randomBytes(31).toString('base64url'), 42, null]) {
      const r = await arm(leyla, t.transferId, bad);
      expect(r.status, String(bad)).toBe(400);
    }
    expect(await auditCount(ctx, 'CANARY_ARMED', t.transferId)).toBe(0);
  });

  it('known, unknown and malformed tokens get the identical response on every method', async () => {
    const t = await armed();
    const unknown = newToken().token;
    for (const m of ['get', 'head', 'options'] as const) {
      const known = shape(await request(ctx.http)[m](`/api/canary/${t.token}`));
      expect(known.status).toBe(200);
      expect(known.text).toBe('');
      expect(known.cache).toBe('no-store');
      expect(known.head).toBeNull();
      expect(shape(await request(ctx.http)[m](`/api/canary/${unknown}`)), m).toEqual(known);
      expect(shape(await request(ctx.http)[m]('/api/canary/not-a-token')), m).toEqual(known);
    }
    const pk = shape(await request(ctx.http).propfind(`/api/canary/${t.token}`));
    expect(pk.status).toBe(200);
    expect(shape(await request(ctx.http).propfind(`/api/canary/${unknown}`))).toEqual(pk);
    await settle();
  });

  it('an unknown token changes nothing', async () => {
    const before = await dbDigest(ctx);
    await request(ctx.http).get(`/api/canary/${newToken().token}`);
    await settle();
    expect(await dbDigest(ctx)).toEqual(before);
  });

  it('a match writes CANARY_TRIGGERED with ip and a capped user agent, without a token', async () => {
    const t = await armed();
    const ua = `\u00e9Microsoft Office Word 2016 ${'x'.repeat(400)}`;
    const r = await request(ctx.http).get(`/api/canary/${t.token}`).set('User-Agent', ua);
    expect(r.status).toBe(200);
    await settle();
    const ev = await ctx.owner.query(
      "SELECT actor, detail FROM audit_event WHERE action = 'CANARY_TRIGGERED' AND detail->>'transferId' = $1",
      [t.transferId],
    );
    expect(ev.rows).toHaveLength(1);
    expect(ev.rows[0].actor).toBeNull();
    const d = ev.rows[0].detail;
    expect(Object.keys(d).sort()).toEqual(['ip', 'transferId', 'userAgent']);
    expect(typeof d.ip).toBe('string');
    expect(d.userAgent.length).toBe(200);
    expect(d.userAgent.startsWith('Microsoft Office Word 2016')).toBe(true);
    expect(JSON.stringify(d)).not.toContain(t.token);
  });

  it("records Word's burst of requests for one opening as one event, and a later opening as another", async () => {
    const t = await armed();
    // what Word sent for one real opening: discovery, OPTIONS, PROPFIND, GET, HEAD within ~100 ms
    await Promise.all([
      request(ctx.http).options(`/api/canary/${t.token}`),
      request(ctx.http).get(`/api/canary/${t.token}`).set('User-Agent', 'Microsoft Office Word 2014'),
      request(ctx.http).head(`/api/canary/${t.token}`).set('User-Agent', 'Microsoft Office Existence Discovery'),
      request(ctx.http).get(`/api/canary/${t.token}`).set('User-Agent', 'Mozilla/4.0 (compatible; ms-office; MSOffice 16)'),
    ]);
    await settle();
    expect(await auditCount(ctx, 'CANARY_TRIGGERED', t.transferId)).toBe(1);
    await ctx.owner.query("UPDATE transfer_canary SET last_trigger_at = clock_timestamp() - interval '61 seconds' WHERE transfer_id = $1", [t.transferId]);
    await request(ctx.http).get(`/api/canary/${t.token}`);
    await settle();
    expect(await auditCount(ctx, 'CANARY_TRIGGERED', t.transferId)).toBe(2);
  });

  it('mails the sender content-free, at most once per hour', async () => {
    const t = await armed();
    const mailsTo = () => ctx.mailer.sent.filter((m) => m.to === leyla.email && m.subject.includes('opened outside Seyf'));
    const start = mailsTo().length;

    await request(ctx.http).get(`/api/canary/${t.token}`);
    await settle();
    // the same opening a minute later: no new event, still one mail
    await ctx.owner.query("UPDATE transfer_canary SET last_trigger_at = clock_timestamp() - interval '61 seconds' WHERE transfer_id = $1", [t.transferId]);
    await request(ctx.http).head(`/api/canary/${t.token}`);
    await settle();
    expect(await auditCount(ctx, 'CANARY_TRIGGERED', t.transferId)).toBe(2);
    expect(mailsTo().length - start).toBe(1);
    const m = mailsTo().at(-1)!;
    expect(m.text).toContain('A file you sent with Seyf was opened outside Seyf. See your audit log.');
    expect(m.text).not.toContain(t.transferId);
    expect(m.text + m.subject).not.toContain(t.token);

    // An hour later the next hit mails again.
    await ctx.owner.query("UPDATE transfer_canary SET last_mail_at = clock_timestamp() - interval '61 minutes', last_trigger_at = clock_timestamp() - interval '61 minutes' WHERE transfer_id = $1", [t.transferId]);
    await request(ctx.http).get(`/api/canary/${t.token}`);
    await settle();
    expect(mailsTo().length - start).toBe(2);
  });
});
