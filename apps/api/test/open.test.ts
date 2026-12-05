import { randomUUID } from 'node:crypto';
import sodium from 'libsodium-wrappers';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/audit/audit.service';
import { watermarkCode } from '../src/transfers/watermark';
import {
  auditCount,
  auth,
  createTestApp,
  dbDigest,
  newEnrolledUser,
  objectKeyFromUrl,
  recipientRow,
  sendTransfer,
  buildTransfer,
  keyRecord,
  uuidBytes,
  type TestCtx,
  type TestUser,
} from './helpers';

describe('open, download-url and one-time semantics', () => {
  let ctx: TestCtx;
  let leyla: TestUser;
  let rauf: TestUser;
  let kamran: TestUser;
  let audit: TestUser;
  let admin: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    leyla = await newEnrolledUser(ctx, 'leyla');
    rauf = await newEnrolledUser(ctx, 'rauf');
    kamran = await newEnrolledUser(ctx, 'kamran');
    audit = await newEnrolledUser(ctx, 'audit', ['seyf-auditor']);
    admin = await newEnrolledUser(ctx, 'admin', ['seyf-admin']);
  });
  afterAll(async () => {
    await ctx.close();
  });

  const open = (u: TestUser, id: string) => request(ctx.http).post(`/api/transfers/${id}/open`).set(auth(u));

  it('releases exactly the caller own sealed key, with manifest, signature, metadata, URL and watermark (A3)', async () => {
    const { transferId, body, objectKey } = await sendTransfer(ctx, leyla, [rauf, kamran], { label: 'confidential', maxOpens: 2 });
    const r = await open(rauf, transferId);
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(Object.keys(r.body).sort()).toEqual(
      ['downloadUrl', 'manifest', 'manifestSig', 'metaCt', 'sealedKey', 'receiptRequested', 'transferId', 'watermarkCode', 'watermarkRequired'].sort(),
    );
    expect(r.body.manifest).toBe(body.manifest);
    expect(r.body.manifestSig).toBe(body.manifestSig);
    expect(r.body.metaCt).toBe(body.metaCt);
    expect(r.body.sealedKey).toBe(body.recipients[0]!.sealedKey);
    expect(r.body.sealedKey).not.toBe(body.recipients[1]!.sealedKey);
    expect(JSON.stringify(r.body)).not.toContain(body.recipients[1]!.sealedKey);
    expect(r.body.downloadUrl).toBe(`memory://get/${objectKey}`);
    expect(r.body.watermarkRequired).toBe(true);
    expect(r.body.watermarkCode).toMatch(/^[0-9A-HJKMNP-TV-Z]{16}$/);
    expect(r.body.watermarkCode).toBe(watermarkCode(ctx.config.watermarkKey, transferId, rauf.id, 1));
    // the sealed key really opens to the bound 65-byte plaintext
    const pt = sodium.crypto_box_seal_open(Buffer.from(r.body.sealedKey, 'base64'), rauf.xPk, rauf.xSk);
    expect(Buffer.from(pt.subarray(1, 17)).equals(uuidBytes(transferId))).toBe(true);
    expect(Buffer.from(pt.subarray(17, 33)).equals(uuidBytes(rauf.id))).toBe(true);

    const row = (await recipientRow(ctx, transferId, rauf.id))!;
    expect(row.opens_used).toBe(1);
    expect(row.last_open_at).not.toBeNull();
    expect((await recipientRow(ctx, transferId, kamran.id))!.opens_used).toBe(0);
    const ev = await ctx.owner.query("SELECT actor, detail FROM audit_event WHERE action = 'OPEN_GRANTED' AND detail->>'transferId' = $1", [transferId]);
    expect(ev.rows).toEqual([{ actor: rauf.id, detail: { transferId, recipientId: rauf.id, openSeq: 1, watermarkCode: r.body.watermarkCode } }]);

    // second open gets a different code (open sequence 2)
    const r2 = await open(rauf, transferId);
    expect(r2.status).toBe(200);
    expect(r2.body.watermarkCode).not.toBe(r.body.watermarkCode);
    expect((await open(rauf, transferId)).status).toBe(410);
  });

  it('watermarkRequired follows the label', async () => {
    const { transferId } = await sendTransfer(ctx, leyla, [rauf], { label: 'internal' });
    const r = await open(rauf, transferId);
    expect(r.status).toBe(200);
    expect(r.body.watermarkRequired).toBe(false);
  });

  it('O1: 20 parallel opens on max_opens = 1 → exactly one 200, nineteen 410, opens_used = 1, one OPEN_GRANTED', async () => {
    const racer = await newEnrolledUser(ctx, 'racer'); // fresh user: the per-user open limit (30/min) is not what decides
    const { transferId } = await sendTransfer(ctx, leyla, [racer], { label: 'strictly-confidential', maxOpens: 1 });
    const results = await Promise.all(Array.from({ length: 20 }, () => open(racer, transferId)));
    const codes = results.map((r) => r.status).sort();
    expect(codes.filter((c) => c === 200)).toHaveLength(1);
    expect(codes.filter((c) => c === 410)).toHaveLength(19);
    for (const r of results.filter((x) => x.status === 410)) expect(r.body).toEqual({ error: 'GONE' });
    expect((await recipientRow(ctx, transferId, racer.id))!.opens_used).toBe(1);
    expect(await auditCount(ctx, 'OPEN_GRANTED', transferId)).toBe(1);
    expect(await auditCount(ctx, 'OPEN_DENIED', transferId)).toBe(19);
    expect((await ctx.owner.query('SELECT count(*)::int AS n FROM watermark_code WHERE transfer_id = $1', [transferId])).rows[0].n).toBe(1);
    const reasons = await ctx.owner.query("SELECT DISTINCT detail->>'reason' AS r FROM audit_event WHERE action = 'OPEN_DENIED' AND detail->>'transferId' = $1", [transferId]);
    expect(reasons.rows.map((x) => x.r).sort()).toEqual(['EXHAUSTED']);
  });

  it('O9/A5: a non-recipient (even a recipient of another transfer, even the owner) changes no counter; same 410 as an unknown id', async () => {
    const a = await sendTransfer(ctx, leyla, [rauf], { maxOpens: 1 });
    await sendTransfer(ctx, leyla, [kamran], { maxOpens: 1 }); // kamran is a recipient of a different transfer
    const before = await ctx.owner.query('SELECT id, opens_used, last_open_at, sealed_key FROM recipient ORDER BY id');
    const auditBefore = await auditCount(ctx);
    const denied = [await open(kamran, a.transferId), await open(leyla, a.transferId), await open(kamran, randomUUID())];
    for (const r of denied) {
      expect(r.status).toBe(410);
      expect(r.body).toEqual({ error: 'GONE' });
    }
    const after = await ctx.owner.query('SELECT id, opens_used, last_open_at, sealed_key FROM recipient ORDER BY id');
    expect(after.rows).toEqual(before.rows);
    expect(await auditCount(ctx)).toBe(auditBefore + 3); // exactly the three OPEN_DENIED events
    const reasons = await ctx.owner.query(
      "SELECT detail->>'reason' AS r FROM audit_event WHERE action = 'OPEN_DENIED' ORDER BY seq DESC LIMIT 3",
    );
    expect(reasons.rows.map((x) => x.r)).toEqual(['UNKNOWN_TRANSFER', 'NOT_RECIPIENT', 'NOT_RECIPIENT']);
    // and the real recipient still has the full allowance
    expect((await open(rauf, a.transferId)).status).toBe(200);
  });

  it('O2/O3: GET and HEAD on /open are 405 and consume nothing; GET on the landing route consumes nothing', async () => {
    const { transferId } = await sendTransfer(ctx, leyla, [rauf], { maxOpens: 1 });
    const before = await dbDigest(ctx);
    for (let i = 0; i < 3; i++) {
      const g = await request(ctx.http).get(`/api/transfers/${transferId}/open`).set(auth(rauf));
      expect(g.status).toBe(405);
      expect(g.body).toEqual({ error: 'METHOD_NOT_ALLOWED' });
      expect(g.headers['allow']).toBe('POST');
      const h = await request(ctx.http).head(`/api/transfers/${transferId}/open`).set(auth(rauf));
      expect(h.status).toBe(405);
      const l = await request(ctx.http).get(`/api/transfers/${transferId}`).set(auth(rauf));
      expect(l.status).toBe(200);
    }
    expect(await dbDigest(ctx)).toEqual(before);
    expect((await open(rauf, transferId)).status).toBe(200);
  });

  it('O4: download-url within 10 minutes of the caller own last open, no counter change; after the window 410', async () => {
    const { transferId, objectKey } = await sendTransfer(ctx, leyla, [rauf, kamran], { maxOpens: 1 });
    // before any open: 410
    expect((await request(ctx.http).post(`/api/transfers/${transferId}/download-url`).set(auth(rauf))).status).toBe(410);
    expect((await open(rauf, transferId)).status).toBe(200);
    const row1 = (await recipientRow(ctx, transferId, rauf.id))!;
    const d = await request(ctx.http).post(`/api/transfers/${transferId}/download-url`).set(auth(rauf));
    expect(d.status).toBe(200);
    expect(d.body).toEqual({ downloadUrl: `memory://get/${objectKey}` });
    const row2 = (await recipientRow(ctx, transferId, rauf.id))!;
    expect(row2.opens_used).toBe(row1.opens_used);
    expect(row2.last_open_at).toEqual(row1.last_open_at);
    expect(await auditCount(ctx, 'DOWNLOAD_URL_ISSUED', transferId)).toBe(1);
    // another recipient who has not opened, the owner, and a stranger: 410
    for (const u of [kamran, leyla]) {
      expect((await request(ctx.http).post(`/api/transfers/${transferId}/download-url`).set(auth(u))).status).toBe(410);
    }
    // move the open 11 minutes into the past (operator action through the owner connection)
    await ctx.owner.query("UPDATE recipient SET last_open_at = clock_timestamp() - interval '11 minutes' WHERE transfer_id = $1 AND user_id = $2", [transferId, rauf.id]);
    const before = await dbDigest(ctx);
    const late = await request(ctx.http).post(`/api/transfers/${transferId}/download-url`).set(auth(rauf));
    expect(late.status).toBe(410);
    expect(late.body).toEqual({ error: 'GONE' });
    expect(await dbDigest(ctx)).toEqual(before);
  });

  it('O6: an audit-insert failure rolls the open back (fail closed)', async () => {
    const { transferId } = await sendTransfer(ctx, leyla, [rauf], { maxOpens: 1 });
    const svc = ctx.app.get(AuditService);
    const spy = vi.spyOn(svc, 'append').mockRejectedValueOnce(new Error('audit down'));
    const before = await dbDigest(ctx);
    const r = await open(rauf, transferId);
    spy.mockRestore();
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: 'INTERNAL' });
    expect(await dbDigest(ctx)).toEqual(before); // no counter, no watermark row, no audit row
    expect((await recipientRow(ctx, transferId, rauf.id))!.opens_used).toBe(0);
    expect((await open(rauf, transferId)).status).toBe(200);
  });

  it('O10: incomplete upload → 410; expired by one second → 410; counters unchanged', async () => {
    const body = buildTransfer(leyla, [rauf], { maxOpens: 1 });
    const c = await request(ctx.http).post('/api/transfers').set(auth(leyla)).send(body);
    ctx.store.put(objectKeyFromUrl(c.body.upload.url), Buffer.alloc(body.ctLen));
    expect((await open(rauf, body.transferId)).status).toBe(410);
    expect((await recipientRow(ctx, body.transferId, rauf.id))!.opens_used).toBe(0);

    const { transferId } = await sendTransfer(ctx, leyla, [rauf], { maxOpens: 1 });
    await ctx.owner.query("UPDATE transfer SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1", [transferId]);
    expect((await open(rauf, transferId)).status).toBe(410);
    expect((await recipientRow(ctx, transferId, rauf.id))!.opens_used).toBe(0);
    const reasons = await ctx.owner.query(
      "SELECT detail->>'reason' AS r FROM audit_event WHERE action = 'OPEN_DENIED' AND detail->>'transferId' = ANY($1::text[]) ORDER BY seq",
      [[body.transferId, transferId]],
    );
    expect(reasons.rows.map((x) => x.r)).toEqual(['INCOMPLETE', 'EXPIRED']);
    // landing reflects it, without side effects
    const l = await request(ctx.http).get(`/api/transfers/${transferId}`).set(auth(rauf));
    expect(l.body.self.openable).toBe(false);
  });

  it('a malformed id on /open is 400 before any lookup', async () => {
    const before = await dbDigest(ctx);
    expect((await request(ctx.http).post('/api/transfers/1%20OR%201=1/open').set(auth(rauf))).status).toBe(400);
    expect(await dbDigest(ctx)).toEqual(before);
  });

  it('A11: logs never contain presigned URLs, tokens, sealed keys or manifests', async () => {
    const { transferId, body } = await sendTransfer(ctx, leyla, [rauf], { maxOpens: 1 });
    const o = await open(rauf, transferId);
    expect(o.status).toBe(200);
    const logs = ctx.logs.join('\n');
    expect(logs).not.toContain('memory://');
    expect(logs).not.toContain(o.body.downloadUrl);
    expect(logs).not.toContain(body.recipients[0]!.sealedKey);
    expect(logs).not.toContain(body.manifest.slice(0, 40));
    expect(logs).not.toContain(rauf.token);
    expect(logs).not.toContain(transferId);
  });

  describe('watermark lookup', () => {
    it('auditor only, logged, 404 for unknown codes', async () => {
      const { transferId } = await sendTransfer(ctx, leyla, [rauf], { maxOpens: 1 });
      const o = await open(rauf, transferId);
      const code: string = o.body.watermarkCode;
      for (const u of [rauf, leyla, admin]) {
        const before = await dbDigest(ctx);
        const r = await request(ctx.http).get(`/api/watermark/${code}`).set(auth(u));
        expect(r.status).toBe(403);
        expect(r.body).toEqual({ error: 'FORBIDDEN' });
        expect(await dbDigest(ctx)).toEqual(before);
      }
      const r = await request(ctx.http).get(`/api/watermark/${code.toLowerCase()}`).set(auth(audit));
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ code, transferId, recipientId: rauf.id, recipientEmail: rauf.email, guest: false, issuedAt: expect.stringMatching(/Z$/) });
      const miss = await request(ctx.http).get('/api/watermark/0000000000000000').set(auth(audit));
      expect(miss.status).toBe(404);
      const bad = await request(ctx.http).get('/api/watermark/not-a-code!').set(auth(audit));
      expect(bad.status).toBe(400);
      const ev = await ctx.owner.query("SELECT detail FROM audit_event WHERE action = 'WATERMARK_LOOKUP' ORDER BY seq DESC LIMIT 2");
      expect(ev.rows.map((x) => x.detail)).toEqual([
        { code: '0000000000000000', found: false, transferId: null },
        { code, found: true, transferId },
      ]);
    });
  });

  describe('admin key reset', () => {
    it('seyf-admin only; deletes the key, nulls the user sealed keys, audits KEY_RESET; opens then fail; re-enrolment works', async () => {
      const victim = await newEnrolledUser(ctx, 'victim');
      const { transferId } = await sendTransfer(ctx, leyla, [victim, rauf], { maxOpens: 2 });
      for (const u of [victim, leyla, audit]) {
        const before = await dbDigest(ctx);
        const r = await request(ctx.http).post(`/api/admin/keys/${victim.id}/reset`).set(auth(u));
        expect(r.status).toBe(403);
        expect(await dbDigest(ctx)).toEqual(before);
      }
      const r = await request(ctx.http).post(`/api/admin/keys/${victim.id}/reset`).set(auth(admin));
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ userId: victim.id });
      expect((await ctx.owner.query('SELECT 1 FROM user_key WHERE user_id = $1', [victim.id])).rowCount).toBe(0);
      expect((await recipientRow(ctx, transferId, victim.id))!.sealed_key).toBeNull();
      expect((await recipientRow(ctx, transferId, rauf.id))!.sealed_key).not.toBeNull();
      const ev = await ctx.owner.query("SELECT actor, detail FROM audit_event WHERE action = 'KEY_RESET' ORDER BY seq DESC LIMIT 1");
      expect(ev.rows[0]).toEqual({ actor: admin.id, detail: { userId: victim.id, sealedKeysCleared: 1 } });

      const o = await open(victim, transferId);
      expect(o.status).toBe(410);
      expect((await recipientRow(ctx, transferId, victim.id))!.opens_used).toBe(0);
      expect((await request(ctx.http).post(`/api/admin/keys/${victim.id}/reset`).set(auth(admin))).status).toBe(404);
      expect((await request(ctx.http).get('/api/me').set(auth(victim))).body.hasKeys).toBe(false);
      const again = await request(ctx.http).post('/api/keys').set(auth(victim)).send(keyRecord(victim));
      expect(again.status).toBe(201);
    });
  });
});
