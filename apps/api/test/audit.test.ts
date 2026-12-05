import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditHash, ChainVerifier, formatAuditTs, GENESIS_PREV_HASH } from '../src/audit/audit-hash';
import { AuditService } from '../src/audit/audit.service';
import { Db } from '../src/platform/db';
import { auth, createTestApp, dbDigest, newEnrolledUser, sendTransfer, type TestCtx, type TestUser } from './helpers';

describe('audit chain (A15)', () => {
  let ctx: TestCtx;
  let auditor: TestUser;
  let plain: TestUser;
  let admin: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    auditor = await newEnrolledUser(ctx, 'auditor', ['seyf-auditor']);
    plain = await newEnrolledUser(ctx, 'plain');
    admin = await newEnrolledUser(ctx, 'admin', ['seyf-admin']);
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('the hash is SHA-256("seyf-audit-v1\\n" ‖ prev ‖ JCS(event)) and genesis prev is 32 zero bytes', async () => {
    const ev = { seq: 1, ts: '2026-12-05T14:00:00.000Z', actor: null, action: 'AUDIT_VERIFIED', detail: { b: 1, a: 'x' } };
    const { createHash } = await import('node:crypto');
    const jcs = '{"action":"AUDIT_VERIFIED","actor":null,"detail":{"a":"x","b":1},"seq":1,"ts":"2026-12-05T14:00:00.000Z"}';
    const expected = createHash('sha256').update('seyf-audit-v1\n').update(Buffer.alloc(32)).update(jcs).digest();
    expect(auditHash(GENESIS_PREV_HASH, ev).equals(expected)).toBe(true);
  });

  it('every audit route is 403 without seyf-auditor (roles from the token only), with nothing changed', async () => {
    for (const u of [plain, admin]) {
      const before = await dbDigest(ctx);
      for (const p of ['/api/audit', '/api/audit/verify', '/api/audit?limit=5', `/api/watermark/ABCDEFGHJK`]) {
        const r = await request(ctx.http).get(p).set(auth(u));
        expect(r.status, p).toBe(403);
        expect(r.body).toEqual({ error: 'FORBIDDEN' });
      }
      expect(await dbDigest(ctx)).toEqual(before);
    }
  });

  it('GET /api/audit/head?seq= works for any signed-in user and matches the response header', async () => {
    const me = await request(ctx.http).get('/api/me').set(auth(plain));
    const header = String(me.headers['x-seyf-audit-head']);
    const [seqStr, hash] = header.split(':');
    const h = await request(ctx.http).get('/api/audit/head').query({ seq: seqStr }).set(auth(plain));
    expect(h.status).toBe(200);
    expect(h.body).toEqual({ seq: Number(seqStr), hash });
    expect((await request(ctx.http).get('/api/audit/head').query({ seq: 99_999_999 }).set(auth(plain))).status).toBe(404);
    expect((await request(ctx.http).get('/api/audit/head').query({ seq: 'abc' }).set(auth(plain))).status).toBe(400);
    expect((await request(ctx.http).get('/api/audit/head').set(auth(plain))).status).toBe(400);
  });

  it('the header is also set on error responses for a signed-in caller', async () => {
    const r = await request(ctx.http).get(`/api/transfers/${randomUUID()}`).set(auth(plain));
    expect(r.status).toBe(404);
    expect(r.headers['x-seyf-audit-head']).toMatch(/^\d+:[A-Za-z0-9+/]{43}=$/);
  });

  it('GET /api/audit lists newest first with pagination, ids and enums only', async () => {
    const r = await request(ctx.http).get('/api/audit').query({ limit: 3 }).set(auth(auditor));
    expect(r.status).toBe(200);
    expect(r.body.events).toHaveLength(3);
    const [a, b] = r.body.events;
    expect(a.seq).toBeGreaterThan(b.seq);
    expect(r.body.head.seq).toBe(a.seq);
    expect(Object.keys(a).sort()).toEqual(['action', 'actor', 'detail', 'hash', 'prevHash', 'seq', 'ts']);
    for (const e of r.body.events) if (e.actor) expect(r.body.people[e.actor]?.email).toMatch(/@/);
    const page2 = await request(ctx.http).get('/api/audit').query({ beforeSeq: b.seq, limit: 2 }).set(auth(auditor));
    expect(page2.body.events[0].seq).toBe(b.seq - 1);
    expect((await request(ctx.http).get('/api/audit').query({ limit: 201 }).set(auth(auditor))).status).toBe(400);
    expect((await request(ctx.http).get('/api/audit').query({ foo: 1 }).set(auth(auditor))).status).toBe(400);
  });

  it('the chain verifies after many concurrent appends (business transactions and direct appends)', async () => {
    const sender = await newEnrolledUser(ctx, 'bulk');
    const recips: TestUser[] = [];
    for (let i = 0; i < 5; i++) recips.push(await newEnrolledUser(ctx, `bulkr${i}`));
    const transfers = await Promise.all(recips.map((r) => sendTransfer(ctx, sender, [r], { maxOpens: 3 })));
    // concurrent opens (granted and denied) and concurrent raw appends through the service
    const svc = ctx.app.get(AuditService);
    const db = ctx.app.get(Db);
    const before = (await ctx.owner.query('SELECT count(*)::int AS n FROM audit_event')).rows[0].n as number;
    await Promise.all([
      ...transfers.flatMap((t, i) => Array.from({ length: 4 }, () => request(ctx.http).post(`/api/transfers/${t.transferId}/open`).set(auth(recips[i]!)))),
      ...Array.from({ length: 30 }, (_, i) =>
        db.tx((c) => svc.append(c, { actor: null, action: 'DECRYPT_FAILED', detail: { transferId: randomUUID(), n: i, source: 'client-reported' } })),
      ),
    ]);
    const after = (await ctx.owner.query('SELECT count(*)::int AS n FROM audit_event')).rows[0].n as number;
    expect(after - before).toBe(5 * 4 + 30);

    const seqs = await ctx.owner.query('SELECT seq FROM audit_event ORDER BY seq');
    expect(seqs.rows.map((r) => Number(r.seq))).toEqual(Array.from({ length: after }, (_, i) => i + 1));

    const v = await request(ctx.http).get('/api/audit/verify').set(auth(auditor));
    expect(v.status).toBe(200);
    expect(v.body).toEqual({ ok: true, checked: after, head: { seq: after, hash: expect.any(String) } });
    const last = await ctx.owner.query("SELECT actor, detail FROM audit_event ORDER BY seq DESC LIMIT 1");
    expect(last.rows[0]).toEqual({
      actor: auditor.id,
      detail: { ok: true, checked: after, headSeq: after, brokenAt: null, reason: null },
    });
  });

  it('the runtime role cannot UPDATE, DELETE or TRUNCATE audit_event; the trigger stops even the owner', async () => {
    await expect(ctx.api.query("UPDATE audit_event SET action = 'KEY_RESET' WHERE seq = 1")).rejects.toThrow(/permission denied/);
    await expect(ctx.api.query('DELETE FROM audit_event WHERE seq = 1')).rejects.toThrow(/permission denied/);
    await expect(ctx.api.query('TRUNCATE audit_event')).rejects.toThrow(/permission denied/);
    await expect(ctx.api.query('ALTER TABLE audit_event DISABLE TRIGGER ALL')).rejects.toThrow(/must be owner/);
    await expect(ctx.owner.query("UPDATE audit_event SET action = 'KEY_RESET' WHERE seq = 1")).rejects.toThrow(/append-only/);
    await expect(ctx.owner.query('DELETE FROM audit_event WHERE seq = 1')).rejects.toThrow(/append-only/);
    await expect(ctx.owner.query('TRUNCATE audit_event')).rejects.toThrow(/append-only/);
    // and the runtime role holds no table privileges beyond what it needs
    const privs = await ctx.owner.query(
      `SELECT table_name, string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
         FROM information_schema.role_table_grants WHERE grantee = 'seyf_api' GROUP BY table_name ORDER BY table_name`,
    );
    expect(Object.fromEntries(privs.rows.map((r) => [r.table_name, r.p]))).toEqual({
      app_user: 'INSERT,SELECT,UPDATE',
      audit_event: 'INSERT,SELECT',
      drive_chunk: 'DELETE,INSERT,SELECT',
      drive_file: 'DELETE,INSERT,SELECT',
      drive_token: 'DELETE,INSERT,SELECT',
      guest_link: 'INSERT,SELECT', // plus column-level UPDATE on the counters and the wrapped key
      receipt: 'INSERT,SELECT',
      recipient: 'INSERT,SELECT,UPDATE',
      recovery_approval: 'INSERT,SELECT', // plus column-level UPDATE on released_share
      recovery_request: 'INSERT,SELECT', // plus column-level UPDATE on released_at, closed_at, close_reason
      recovery_setup: 'INSERT,SELECT', // plus column-level UPDATE on guardian_backup and removed_at
      recovery_share: 'DELETE,INSERT,SELECT',
      request_challenge: 'INSERT,SELECT', // plus column-level UPDATE on attempts, token and transfer
      request_link: 'INSERT,SELECT', // plus column-level UPDATE on uploads_used and revoked_at
      sandbox_submission: 'INSERT,SELECT', // plus column-level UPDATE on status, verdict, findings, done_at
      transfer: 'INSERT,SELECT,UPDATE',
      transfer_canary: 'INSERT,SELECT', // plus column-level UPDATE on last_mail_at
      user_key: 'DELETE,INSERT,SELECT,UPDATE',
      key_transparency: 'INSERT,SELECT',
      watermark_code: 'INSERT,SELECT',
    });
  });

  it('every stored column is covered: mutating any one of them breaks verification (property test)', async () => {
    const rows = await ctx.owner.query('SELECT seq, ts, actor, action, detail, prev_hash, hash FROM audit_event ORDER BY seq');
    for (const r of rows.rows) r.seq = Number(r.seq); // the owner pool has no int8 parser
    const verify = (rs: typeof rows.rows) => {
      const v = new ChainVerifier();
      for (const r of rs) if (!v.push(r)) break;
      return v;
    };
    expect(verify(rows.rows).broken).toBeNull();
    const n = rows.rows.length;
    const target = Math.floor(n / 2);
    const mutations: Record<string, (r: Record<string, unknown>) => void> = {
      seq: (r) => (r.seq = (r.seq as number) + 1),
      ts: (r) => (r.ts = new Date((r.ts as Date).getTime() + 1)),
      actor: (r) => (r.actor = r.actor === null ? randomUUID() : null),
      action: (r) => (r.action = r.action === 'KEY_RESET' ? 'KEY_REGISTERED' : 'KEY_RESET'),
      detail: (r) => (r.detail = { ...(r.detail as object), injected: true }),
      prev_hash: (r) => {
        const b = Buffer.from(r.prev_hash as Buffer);
        b[0]! ^= 1;
        r.prev_hash = b;
      },
      hash: (r) => {
        const b = Buffer.from(r.hash as Buffer);
        b[31]! ^= 1;
        r.hash = b;
      },
    };
    expect(Object.keys(mutations).sort()).toEqual(rows.fields.map((f) => f.name).sort());
    for (const [col, mutate] of Object.entries(mutations)) {
      const copy = rows.rows.map((r) => ({ ...r }));
      mutate(copy[target]!);
      expect(verify(copy).broken, col).not.toBeNull();
    }
    // deleting a middle row is a gap
    const gap = rows.rows.filter((_, i) => i !== target);
    expect(verify(gap).broken?.reason).toBe('SEQ_GAP');
    expect(formatAuditTs(rows.rows[0].ts)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  // Runs last in this file: tampers through the OWNER connection (trigger disabled), checks that
  // verification fails and names the row, then restores the original value.
  it('verification fails after an UPDATE made by the owner role, and passes again once restored', async () => {
    const target = await ctx.owner.query("SELECT seq, detail FROM audit_event WHERE action = 'OPEN_GRANTED' ORDER BY seq LIMIT 1");
    const { seq, detail } = target.rows[0] as { seq: number; detail: Record<string, unknown> };
    const c = await ctx.owner.connect();
    try {
      await c.query('ALTER TABLE audit_event DISABLE TRIGGER audit_event_no_update_delete');
      await c.query('UPDATE audit_event SET detail = $2::jsonb WHERE seq = $1', [seq, JSON.stringify({ ...detail, openSeq: 0 })]);
      await c.query('ALTER TABLE audit_event ENABLE TRIGGER audit_event_no_update_delete');
    } finally {
      c.release();
    }
    const v = await request(ctx.http).get('/api/audit/verify').set(auth(auditor));
    expect(v.status).toBe(200);
    expect(v.body.ok).toBe(false);
    expect(v.body.brokenAt).toBe(Number(seq));
    expect(v.body.reason).toBe('HASH_MISMATCH');
    const rec = await ctx.owner.query("SELECT detail FROM audit_event WHERE action = 'AUDIT_VERIFIED' ORDER BY seq DESC LIMIT 1");
    expect(rec.rows[0].detail).toMatchObject({ ok: false, brokenAt: Number(seq), reason: 'HASH_MISMATCH' });

    const c2 = await ctx.owner.connect();
    try {
      await c2.query('ALTER TABLE audit_event DISABLE TRIGGER audit_event_no_update_delete');
      await c2.query('UPDATE audit_event SET detail = $2::jsonb WHERE seq = $1', [seq, JSON.stringify(detail)]);
      await c2.query('ALTER TABLE audit_event ENABLE TRIGGER audit_event_no_update_delete');
    } finally {
      c2.release();
    }
    const ok = await request(ctx.http).get('/api/audit/verify').set(auth(auditor));
    expect(ok.body.ok).toBe(true);
  });
});
