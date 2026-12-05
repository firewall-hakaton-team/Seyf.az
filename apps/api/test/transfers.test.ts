import { randomUUID } from 'node:crypto';
import sodium from 'libsodium-wrappers';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auditCount,
  auth,
  b64,
  buildTransfer,
  createTestApp,
  dbDigest,
  isoIn,
  makeUser,
  newEnrolledUser,
  objectKeyFromUrl,
  recipientRow,
  sendTransfer,
  type TestCtx,
  type TestUser,
} from './helpers';

describe('transfers', () => {
  let ctx: TestCtx;
  let leyla: TestUser;
  let rauf: TestUser;
  let kamran: TestUser;
  let nigar: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    leyla = await newEnrolledUser(ctx, 'leyla');
    rauf = await newEnrolledUser(ctx, 'rauf');
    kamran = await newEnrolledUser(ctx, 'kamran');
    nigar = await newEnrolledUser(ctx, 'nigar');
  });
  afterAll(async () => {
    await ctx.close();
  });

  const post = (u: TestUser, body: unknown) => request(ctx.http).post('/api/transfers').set(auth(u)).send(body as object);

  describe('POST /api/transfers', () => {
    it('creates a transfer, returns a presigned PUT with the exact headers, and audits TRANSFER_CREATED', async () => {
      const body = buildTransfer(leyla, [rauf, kamran], { label: 'confidential', maxOpens: 2 });
      const r = await post(leyla, body);
      expect(r.status).toBe(201);
      expect(r.body).toEqual({
        transferId: body.transferId,
        upload: {
          url: expect.stringMatching(/^memory:\/\/put\//),
          method: 'PUT',
          headers: { 'content-type': 'application/octet-stream', 'if-none-match': '*' },
        },
      });
      const key = objectKeyFromUrl(r.body.upload.url);
      expect(key).not.toBe(body.transferId); // never derived from input
      const t = await ctx.owner.query('SELECT owner_id, object_key, completed_at, manifest FROM transfer WHERE id = $1', [body.transferId]);
      expect(t.rows[0].owner_id).toBe(leyla.id);
      expect(t.rows[0].object_key).toBe(key);
      expect(t.rows[0].completed_at).toBeNull();
      expect(b64(t.rows[0].manifest)).toBe(body.manifest); // stored verbatim
      const rs = await ctx.owner.query('SELECT user_id, position, max_opens FROM recipient WHERE transfer_id = $1 ORDER BY position', [body.transferId]);
      expect(rs.rows.map((x) => x.user_id)).toEqual([rauf.id, kamran.id]);
      expect(rs.rows.every((x) => x.max_opens === 2)).toBe(true);
      expect(await auditCount(ctx, 'TRANSFER_CREATED', body.transferId)).toBe(1);
    });

    it('409 on a duplicate transfer id, nothing changed', async () => {
      const body = buildTransfer(leyla, [rauf]);
      expect((await post(leyla, body)).status).toBe(201);
      const before = await dbDigest(ctx);
      const again = await post(leyla, body);
      expect(again.status).toBe(409);
      expect(await dbDigest(ctx)).toEqual(before);
    });

    /** Every one of these is refused with 400 and leaves the database unchanged (A1, A4, A7, A13). */
    let S: TestUser;
    const invalid: [string, () => unknown][] = [
      // A1/A4: label rules
      ['confidential expiry beyond 168 h', () => buildTransfer(S, [rauf], { label: 'confidential', expiresAt: isoIn(169 * 3_600_000) })],
      ['strictly-confidential expiry beyond 24 h', () => buildTransfer(S, [rauf], { label: 'strictly-confidential', expiresAt: isoIn(25 * 3_600_000) })],
      ['strictly-confidential maxOpens 2', () => buildTransfer(S, [rauf], { label: 'strictly-confidential', maxOpens: 2 })],
      ['confidential maxOpens 6', () => buildTransfer(S, [rauf], { label: 'confidential', maxOpens: 6 })],
      ['expiry in the past', () => buildTransfer(S, [rauf], { expiresAt: isoIn(-1000) })],
      ['expiry not ISO UTC', () => ({ ...buildTransfer(S, [rauf]), expiresAt: '2030-01-01 00:00:00' })],
      ['flagged on internal without override', () => buildTransfer(S, [rauf], { label: 'internal', verdict: 'flagged', verdictRules: ['AZ_FIN'] })],
      ['not-scanned on public without override', () => buildTransfer(S, [rauf], { label: 'public', verdict: 'not-scanned' })],
      ['not-scanned on internal without override', () => buildTransfer(S, [rauf], { label: 'internal', verdict: 'not-scanned' })],
      ['not-scanned with false-positive', () => buildTransfer(S, [rauf], { label: 'internal', verdict: 'not-scanned', override: { reason: 'false-positive' } })],
      ['not-scanned with rule ids', () => buildTransfer(S, [rauf], { label: 'confidential', verdict: 'not-scanned', verdictRules: ['AZ_FIN'] })],
      ['flagged without rule ids', () => buildTransfer(S, [rauf], { label: 'confidential', verdict: 'flagged', verdictRules: [] })],
      ['clean with rule ids', () => buildTransfer(S, [rauf], { verdict: 'clean', verdictRules: ['AZ_FIN'] })],
      ['override on a clean verdict', () => buildTransfer(S, [rauf], { verdict: 'clean', override: { reason: 'false-positive' } })],
      ['verdict "blocked"', () => ({ ...buildTransfer(S, [rauf]), verdict: 'blocked' })],
      ['unknown label', () => ({ ...buildTransfer(S, [rauf]), label: 'top-secret' })],
      ['unknown rule id', () => ({ ...buildTransfer(S, [rauf], { label: 'confidential', verdict: 'flagged', verdictRules: ['AZ_FIN'] }), verdictRules: ['MATCHED TEXT 1234'] })],
      ['unknown override reason', () => ({ ...buildTransfer(S, [rauf], { label: 'internal', verdict: 'flagged', verdictRules: ['AZ_FIN'] }), override: { reason: 'because' } })],
      ['override with an extra note field', () => ({ ...buildTransfer(S, [rauf], { label: 'internal', verdict: 'flagged', verdictRules: ['AZ_FIN'] }), override: { reason: 'false-positive', note: 'x' } })],
      // body vs manifest consistency
      ['transferId not UUIDv4', () => ({ ...buildTransfer(S, [rauf]), transferId: 'ABC' })],
      ['transferId uppercase', () => { const b = buildTransfer(S, [rauf]); return { ...b, transferId: b.transferId.toUpperCase() }; }],
      ['transferId differs from manifest', () => ({ ...buildTransfer(S, [rauf]), transferId: randomUUID() })],
      ['manifest sender is someone else', () => buildTransfer(S, [rauf], { mutateManifest: (m) => { m.sender = { id: kamran.id, ed_pk: b64(S.edPk) }; } })],
      ['manifest sender key is not the registered key', () => buildTransfer(S, [rauf], { mutateManifest: (m) => { m.sender = { id: S.id, ed_pk: b64(kamran.edPk) }; } })],
      ['manifest signed by another key', () => buildTransfer(S, [rauf], { signer: kamran.edSk })],
      ['manifest label differs', () => ({ ...buildTransfer(S, [rauf], { label: 'confidential' }), label: 'internal' })],
      ['manifest expires_at differs', () => ({ ...buildTransfer(S, [rauf]), expiresAt: isoIn(7_200_000) })],
      ['manifest max_opens differs', () => ({ ...buildTransfer(S, [rauf], { maxOpens: 1 }), maxOpens: 2 })],
      ['manifest ct_len differs', () => ({ ...buildTransfer(S, [rauf], { ctLen: 100 }), ctLen: 101 })],
      ['manifest version 2', () => buildTransfer(S, [rauf], { mutateManifest: (m) => { m.v = 2; } })],
      ['manifest suite', () => buildTransfer(S, [rauf], { mutateManifest: (m) => { m.suite = 'seyf-v0'; } })],
      ['manifest chunk_size', () => buildTransfer(S, [rauf], { mutateManifest: (m) => { m.chunk_size = 1024; } })],
      ['manifest extra field', () => buildTransfer(S, [rauf], { mutateManifest: (m) => { m.extra = 1; } })],
      ['manifest missing field', () => buildTransfer(S, [rauf], { mutateManifest: (m) => { delete m.key_commit; } })],
      ['manifest fields reordered', () => buildTransfer(S, [rauf], { mutateManifest: (m) => { const v = m.v; delete m.v; m.v = v; } })],
      ['manifest recipients in a different order', () => { const b = buildTransfer(S, [rauf, kamran]); return { ...b, recipients: [b.recipients[1], b.recipients[0]] }; }],
      ['manifest names a recipient not in the body', () => { const b = buildTransfer(S, [rauf, kamran]); return { ...b, recipients: [b.recipients[0]] }; }],
      ['manifest not JSON', () => ({ ...buildTransfer(S, [rauf]), manifest: b64(Buffer.from('not json')) })],
      // A13: blobs and mass assignment
      ['duplicate recipient', () => buildTransfer(S, [rauf, rauf])],
      ['sender is the only recipient', () => buildTransfer(S, [S])],
      ['sealed key 112 bytes', () => { const b = buildTransfer(S, [rauf]); b.recipients[0]!.sealedKey = b64(Buffer.alloc(112)); return b; }],
      ['sealed key 114 bytes', () => { const b = buildTransfer(S, [rauf]); b.recipients[0]!.sealedKey = b64(Buffer.alloc(114)); return b; }],
      ['sealed key url-safe base64', () => { const b = buildTransfer(S, [rauf]); b.recipients[0]!.sealedKey = b64(Buffer.alloc(113, 0xfb)).replace(/\+/g, '-').replace(/\//g, '_'); return b; }],
      ['manifest signature 63 bytes', () => ({ ...buildTransfer(S, [rauf]), manifestSig: b64(Buffer.alloc(63)) })],
      ['metaCt too short', () => ({ ...buildTransfer(S, [rauf]), metaCt: b64(Buffer.alloc(10)) })],
      ['metaCt over 4096', () => ({ ...buildTransfer(S, [rauf]), metaCt: b64(Buffer.alloc(4097)) })],
      ['ctLen over OBJECT_MAX', () => ({ ...buildTransfer(S, [rauf]), ctLen: 110 * 1024 * 1024 + 1 })],
      ['ctLen as a string', () => ({ ...buildTransfer(S, [rauf]), ctLen: '1024' })],
      ['ctLen negative', () => ({ ...buildTransfer(S, [rauf]), ctLen: -1 })],
      ['maxOpens fractional', () => ({ ...buildTransfer(S, [rauf]), maxOpens: 1.5 })],
      ['unknown top-level field', () => ({ ...buildTransfer(S, [rauf]), ownerId: kamran.id })],
      ['unknown field inside recipients[0]', () => { const b = buildTransfer(S, [rauf]); return { ...b, recipients: [{ ...b.recipients[0], maxOpens: 99 }] }; }],
      ['recipients empty', () => ({ ...buildTransfer(S, [rauf]), recipients: [] })],
      ['recipients not an array', () => ({ ...buildTransfer(S, [rauf]), recipients: { userId: rauf.id } })],
      ['missing manifest', () => { const b: Record<string, unknown> = { ...buildTransfer(S, [rauf]) }; delete b.manifest; return b; }],
      ['recipient id not a UUID', () => { const b = buildTransfer(S, [rauf]); b.recipients[0]!.userId = 'rauf'; return b; }],
      ['51 recipients', () => { const b = buildTransfer(S, [rauf]); return { ...b, recipients: Array.from({ length: 51 }, () => ({ ...b.recipients[0]! })) }; }],
      ['5 MB manifest', () => ({ ...buildTransfer(S, [rauf]), manifest: 'A'.repeat(5 * 1024 * 1024) })],
      ['10,000 recipients', () => { const b = buildTransfer(S, [rauf]); return { ...b, recipients: Array.from({ length: 10_000 }, () => ({ userId: randomUUID(), sealedKey: 'AAAA' })) }; }],
    ];

    it.each(invalid)('400 VALIDATION: %s', async (_name, make) => {
      S = await newEnrolledUser(ctx, 'v'); // fresh sender per case keeps the per-user rate limit out of the way
      const body = make() as Record<string, unknown>;
      const before = await dbDigest(ctx);
      const r = await post(S, body);
      expect(r.status).toBe(400);
      expect(r.body.error).toBe('VALIDATION');
      expect(await dbDigest(ctx)).toEqual(before);
    });

    it('422 when a recipient has no registered keys (the server never creates keys), nothing changed', async () => {
      const ghost = makeUser(ctx, 'ghost');
      await request(ctx.http).get('/api/me').set(auth(ghost)); // known to the directory, but not enrolled
      const unknown = makeUser(ctx, 'unknown'); // never seen by the API
      for (const rs of [[rauf, ghost], [unknown]]) {
        const before = await dbDigest(ctx);
        const r = await post(leyla, buildTransfer(leyla, rs));
        expect(r.status).toBe(422);
        expect(r.body.error).toBe('UNPROCESSABLE');
        expect(await dbDigest(ctx)).toEqual(before);
      }
      expect((await ctx.owner.query('SELECT 1 FROM user_key WHERE user_id = ANY($1::uuid[])', [[ghost.id, unknown.id]])).rowCount).toBe(0);
    });

    it('422 when the sender has no keys', async () => {
      const s = makeUser(ctx, 'unenrolled');
      await request(ctx.http).get('/api/me').set(auth(s));
      const before = await dbDigest(ctx);
      const r = await post(s, buildTransfer(s, [rauf]));
      expect(r.status).toBe(422);
      expect(await dbDigest(ctx)).toEqual(before);
    });

    it('flagged below confidential with an override reason is accepted and audited as POLICY_OVERRIDE', async () => {
      const body = buildTransfer(leyla, [rauf], {
        label: 'internal',
        verdict: 'flagged',
        verdictRules: ['AZ_FIN', 'AZ_IBAN'],
        override: { reason: 'business-need-approved' },
      });
      const r = await post(leyla, body);
      expect(r.status).toBe(201);
      const ev = await ctx.owner.query("SELECT detail, actor FROM audit_event WHERE action = 'POLICY_OVERRIDE' AND detail->>'transferId' = $1", [body.transferId]);
      expect(ev.rows).toHaveLength(1);
      expect(ev.rows[0].actor).toBe(leyla.id);
      expect(ev.rows[0].detail).toEqual({ transferId: body.transferId, label: 'internal', reason: 'business-need-approved', verdict: 'flagged', rules: 'AZ_FIN,AZ_IBAN' });
    });

    it('not-scanned below confidential with an override reason is accepted and audited as POLICY_OVERRIDE', async () => {
      const body = buildTransfer(leyla, [rauf], { label: 'internal', verdict: 'not-scanned', override: { reason: 'recipient-authorised' } });
      const r = await post(leyla, body);
      expect(r.status).toBe(201);
      const ev = await ctx.owner.query("SELECT detail FROM audit_event WHERE action = 'POLICY_OVERRIDE' AND detail->>'transferId' = $1", [body.transferId]);
      expect(ev.rows).toHaveLength(1);
      expect(ev.rows[0].detail).toEqual({ transferId: body.transferId, label: 'internal', reason: 'recipient-authorised', verdict: 'not-scanned', rules: '' });
    });

    it('not-scanned at confidential needs no override', async () => {
      const r = await post(leyla, buildTransfer(leyla, [rauf], { label: 'confidential', verdict: 'not-scanned' }));
      expect(r.status).toBe(201);
    });

    it('flagged at confidential needs no override', async () => {
      const r = await post(leyla, buildTransfer(leyla, [rauf], { label: 'confidential', verdict: 'flagged', verdictRules: ['PAYMENT_CARD'] }));
      expect(r.status).toBe(201);
    });

    it('the sender may include themself alongside a real recipient', async () => {
      const r = await post(leyla, buildTransfer(leyla, [rauf, leyla]));
      expect(r.status).toBe(201);
    });
  });

  describe('POST /api/transfers/:id/complete', () => {
    it('A2: a non-owner (even a recipient) cannot complete; 404 and nothing changed', async () => {
      const body = buildTransfer(leyla, [rauf]);
      const r = await post(leyla, body);
      ctx.store.put(objectKeyFromUrl(r.body.upload.url), Buffer.alloc(body.ctLen));
      for (const u of [rauf, kamran]) {
        const before = await dbDigest(ctx);
        const c = await request(ctx.http).post(`/api/transfers/${body.transferId}/complete`).set(auth(u));
        expect(c.status).toBe(404);
        expect(c.body).toEqual({ error: 'NOT_FOUND' });
        expect(await dbDigest(ctx)).toEqual(before);
      }
      const ok = await request(ctx.http).post(`/api/transfers/${body.transferId}/complete`).set(auth(leyla));
      expect(ok.status).toBe(200);
      expect(ok.body).toEqual({ transferId: body.transferId, completedAt: expect.stringMatching(/Z$/) });
      const t = await ctx.owner.query('SELECT etag, completed_at FROM transfer WHERE id = $1', [body.transferId]);
      expect(t.rows[0].etag).toBe(`"etag-${body.ctLen}"`);
      expect(await auditCount(ctx, 'TRANSFER_COMPLETED', body.transferId)).toBe(1);
      const twice = await request(ctx.http).post(`/api/transfers/${body.transferId}/complete`).set(auth(leyla));
      expect(twice.status).toBe(409);
    });

    it('400 when the object is missing; 400 and the object is deleted when the size differs from ctLen', async () => {
      const body = buildTransfer(leyla, [rauf], { ctLen: 500 });
      const r = await post(leyla, body);
      const key = objectKeyFromUrl(r.body.upload.url);
      const missing = await request(ctx.http).post(`/api/transfers/${body.transferId}/complete`).set(auth(leyla));
      expect(missing.status).toBe(400);
      ctx.store.put(key, Buffer.alloc(501));
      const before = await dbDigest(ctx);
      const wrong = await request(ctx.http).post(`/api/transfers/${body.transferId}/complete`).set(auth(leyla));
      expect(wrong.status).toBe(400);
      expect(ctx.store.objects.has(key)).toBe(false);
      expect(await dbDigest(ctx)).toEqual(before);
    });

    it('unknown id → 404, malformed id → 400', async () => {
      expect((await request(ctx.http).post(`/api/transfers/${randomUUID()}/complete`).set(auth(leyla))).status).toBe(404);
      expect((await request(ctx.http).post('/api/transfers/not-a-uuid/complete').set(auth(leyla))).status).toBe(400);
    });
  });

  describe('GET /api/transfers/:id, inbox, sent (A3, O2, O5, O7)', () => {
    it('owner and recipient get their own views; a third user and an unknown id get the same 404; nothing changes', async () => {
      const { transferId } = await sendTransfer(ctx, leyla, [rauf, kamran], { maxOpens: 2 });
      const before = await dbDigest(ctx);

      const owner = await request(ctx.http).get(`/api/transfers/${transferId}`).set(auth(leyla));
      expect(owner.status).toBe(200);
      expect(owner.headers['cache-control']).toBe('no-store');
      expect(owner.body.role).toBe('owner');
      expect(owner.body.self).toBeUndefined();
      expect(owner.body.recipients.map((r: { userId: string }) => r.userId)).toEqual([rauf.id, kamran.id]);
      expect(Object.keys(owner.body.recipients[0]).sort()).toEqual(['displayName', 'email', 'lastOpenAt', 'maxOpens', 'opensUsed', 'receiptSigned', 'revokedAt', 'userId']);

      const rec = await request(ctx.http).get(`/api/transfers/${transferId}`).set(auth(rauf));
      expect(rec.status).toBe(200);
      expect(rec.body.role).toBe('recipient');
      expect(rec.body.recipients).toBeUndefined();
      expect(rec.body.self).toEqual({ maxOpens: 2, opensUsed: 0, revoked: false, openable: true, receiptRequested: false });
      expect(Object.keys(rec.body).sort()).toEqual(
        ['approval', 'completed', 'createdAt', 'expiresAt', 'label', 'role', 'self', 'senderDisplayName', 'senderEmail', 'senderId', 'transferId'].sort(),
      );
      expect(JSON.stringify(rec.body)).not.toContain(kamran.id);

      const third = await request(ctx.http).get(`/api/transfers/${transferId}`).set(auth(nigar));
      const unknown = await request(ctx.http).get(`/api/transfers/${randomUUID()}`).set(auth(nigar));
      expect(third.status).toBe(404);
      expect(unknown.status).toBe(404);
      expect(third.body).toEqual(unknown.body);
      expect(third.body).toEqual({ error: 'NOT_FOUND' });

      for (let i = 0; i < 5; i++) await request(ctx.http).get(`/api/transfers/${transferId}`).set(auth(rauf));
      await request(ctx.http).get('/api/transfers/inbox').set(auth(rauf));
      await request(ctx.http).get('/api/transfers/sent').set(auth(leyla));
      expect(await dbDigest(ctx)).toEqual(before);
    });

    it('inbox lists completed transfers for the caller only; sent lists the caller own transfers', async () => {
      const { transferId } = await sendTransfer(ctx, kamran, [nigar]);
      const inbox = await request(ctx.http).get('/api/transfers/inbox').set(auth(nigar));
      expect(inbox.status).toBe(200);
      const item = inbox.body.find((x: { transferId: string }) => x.transferId === transferId);
      expect(item).toEqual({
        transferId,
        senderId: kamran.id,
        senderEmail: kamran.email,
        senderDisplayName: expect.any(String),
        label: 'confidential',
        createdAt: expect.any(String),
        expiresAt: expect.any(String),
        maxOpens: 1,
        opensUsed: 0,
        revoked: false,
        approval: null,
        openable: true,
      });
      const raufInbox = await request(ctx.http).get('/api/transfers/inbox').set(auth(rauf));
      expect(raufInbox.body.some((x: { transferId: string }) => x.transferId === transferId)).toBe(false);
      const sent = await request(ctx.http).get('/api/transfers/sent').set(auth(kamran));
      const s = sent.body.find((x: { transferId: string }) => x.transferId === transferId);
      expect(s).toMatchObject({ transferId, label: 'confidential', completed: true, verdict: 'clean' });
      expect(s.recipients).toHaveLength(1);
      const leylaSent = await request(ctx.http).get('/api/transfers/sent').set(auth(leyla));
      expect(leylaSent.body.some((x: { transferId: string }) => x.transferId === transferId)).toBe(false);
    });
  });

  describe('DELETE /api/transfers/:id/recipients/:userId (A2, A6)', () => {
    it('only the owner revokes; the row must belong to this transfer; revoke nulls the sealed key', async () => {
      const a = await sendTransfer(ctx, leyla, [rauf, kamran], { maxOpens: 2 });
      const b = await sendTransfer(ctx, nigar, [kamran]);

      // A2: recipient and third user cannot revoke
      for (const [u, target] of [[rauf, kamran], [kamran, kamran], [nigar, rauf]] as const) {
        const before = await dbDigest(ctx);
        const r = await request(ctx.http).delete(`/api/transfers/${a.transferId}/recipients/${target.id}`).set(auth(u));
        expect(r.status).toBe(404);
        expect(await dbDigest(ctx)).toEqual(before);
      }
      // A6: leyla owns A; kamran is a recipient of B, but leyla addresses him through A? He IS on A, so use nigar's B row:
      // nigar's transfer B has recipient kamran; leyla tries to revoke B's row through her own transfer A for a user not on A.
      const before = await dbDigest(ctx);
      const cross = await request(ctx.http).delete(`/api/transfers/${a.transferId}/recipients/${nigar.id}`).set(auth(leyla));
      expect(cross.status).toBe(404);
      const cross2 = await request(ctx.http).delete(`/api/transfers/${b.transferId}/recipients/${kamran.id}`).set(auth(leyla));
      expect(cross2.status).toBe(404);
      expect(await dbDigest(ctx)).toEqual(before);
      expect((await recipientRow(ctx, b.transferId, kamran.id))!.sealed_key).not.toBeNull();

      const ok = await request(ctx.http).delete(`/api/transfers/${a.transferId}/recipients/${rauf.id}`).set(auth(leyla));
      expect(ok.status).toBe(204);
      const row = (await recipientRow(ctx, a.transferId, rauf.id))!;
      expect(row.revoked_at).not.toBeNull();
      expect(row.sealed_key).toBeNull();
      expect((await recipientRow(ctx, a.transferId, kamran.id))!.sealed_key).not.toBeNull();
      expect(await auditCount(ctx, 'RECIPIENT_REVOKED', a.transferId)).toBe(1);

      // idempotent: a second revoke changes nothing
      const before2 = await dbDigest(ctx);
      expect((await request(ctx.http).delete(`/api/transfers/${a.transferId}/recipients/${rauf.id}`).set(auth(leyla))).status).toBe(204);
      expect(await dbDigest(ctx)).toEqual(before2);

      // revoked recipient can no longer open
      const open = await request(ctx.http).post(`/api/transfers/${a.transferId}/open`).set(auth(rauf));
      expect(open.status).toBe(410);
    });
  });

  describe('POST /api/transfers/:id/events', () => {
    it('a named recipient reports DECRYPT_FAILED (client-reported); others get 404 and nothing changes', async () => {
      const { transferId } = await sendTransfer(ctx, leyla, [rauf]);
      const ok = await request(ctx.http).post(`/api/transfers/${transferId}/events`).set(auth(rauf)).send({ type: 'DECRYPT_FAILED', reason: 'BAD_SIGNATURE' });
      expect(ok.status).toBe(204);
      const ev = await ctx.owner.query("SELECT detail FROM audit_event WHERE action = 'DECRYPT_FAILED' AND detail->>'transferId' = $1", [transferId]);
      expect(ev.rows[0].detail).toEqual({ transferId, reason: 'BAD_SIGNATURE', source: 'client-reported' });
      const before = await dbDigest(ctx);
      const other = await request(ctx.http).post(`/api/transfers/${transferId}/events`).set(auth(kamran)).send({ type: 'DECRYPT_FAILED', reason: 'BAD_SIGNATURE' });
      expect(other.status).toBe(404);
      const bad = await request(ctx.http).post(`/api/transfers/${transferId}/events`).set(auth(rauf)).send({ type: 'DECRYPT_FAILED', reason: 'my file name.pdf' });
      expect(bad.status).toBe(400);
      expect(await dbDigest(ctx)).toEqual(before);
    });
  });

  it('every binary in the sealed key fixtures is a real crypto_box_seal of 113 bytes', () => {
    const b = buildTransfer(leyla, [rauf]);
    const sealed = Buffer.from(b.recipients[0]!.sealedKey, 'base64');
    expect(sealed.length).toBe(113);
    const opened = sodium.crypto_box_seal_open(sealed, rauf.xPk, rauf.xSk);
    expect(opened.length).toBe(65);
  });
});
