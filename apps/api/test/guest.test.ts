import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CreateGuestLink, CreateTransferRequest } from '@seyf/contracts';
import {
  auditCount,
  auth,
  buildTransfer,
  createTestApp,
  dbDigest,
  newEnrolledUser,
  objectKeyFromUrl,
  type TestCtx,
  type TestUser,
  type TransferOpts,
} from './helpers';

/** A guest link as the browser would send it, plus the proof the test plays the guest with. */
function guest(email: string): { link: CreateGuestLink; proof: string } {
  const proof = randomBytes(32);
  const verifier = createHash('sha3-256').update('seyf/v1/guest-verifier').update(proof).digest();
  return {
    link: { linkId: randomUUID(), email, wrappedKey: randomBytes(153).toString('base64'), verifier: verifier.toString('base64') },
    proof: proof.toString('base64'),
  };
}

const wrongProof = () => randomBytes(32).toString('base64');

describe('guest links (crypto-spec section 10)', () => {
  let ctx: TestCtx;
  let leyla: TestUser;
  let rauf: TestUser;
  let audit: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    leyla = await newEnrolledUser(ctx, 'leyla');
    rauf = await newEnrolledUser(ctx, 'rauf');
    audit = await newEnrolledUser(ctx, 'audit', ['seyf-auditor']);
  });
  afterAll(async () => {
    await ctx.close();
  });

  async function create(body: CreateTransferRequest, complete = true) {
    const r = await request(ctx.http).post('/api/transfers').set(auth(leyla)).send(body);
    if (r.status !== 201) return r;
    ctx.store.put(objectKeyFromUrl(r.body.upload.url), Buffer.alloc(body.ctLen, 7));
    if (complete) expect((await request(ctx.http).post(`/api/transfers/${body.transferId}/complete`).set(auth(leyla))).status).toBe(200);
    return r;
  }

  /** Guest-only transfer: the sender is the only member recipient. */
  async function guestTransfer(guests: CreateGuestLink[], o: TransferOpts = {}) {
    const body = { ...buildTransfer(leyla, [leyla], o), guests };
    const r = await create(body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return body;
  }

  // Public routes are limited per client address; each call here comes from its own address (trust proxy = 1 hop).
  let ip = 0;
  const from = () => `198.51.100.${(ip++ % 250) + 1}`;
  const openAs = (linkId: string, proof: string, addr = from()) =>
    request(ctx.http).post(`/api/guest/${linkId}/open`).set('X-Forwarded-For', addr).send({ proof });

  it('a guest-only transfer is accepted; without guests "only the sender" is still refused', async () => {
    const g = guest('auditor@external.test');
    await guestTransfer([g.link]);
    const alone = await create(buildTransfer(leyla, [leyla]));
    expect(alone.status).toBe(400);
    expect(alone.body.message).toBe('a transfer needs a recipient other than the sender');
  });

  it('the landing is public and content-free; the sender sees the guest in Sent; the inbox does not list it', async () => {
    const g = guest('Client@External.test');
    const body = await guestTransfer([g.link], { label: 'internal', maxOpens: 2 });
    const l = await request(ctx.http).get(`/api/guest/${g.link.linkId}`);
    expect(l.status).toBe(200);
    expect(l.body).toEqual({
      linkId: g.link.linkId,
      transferId: body.transferId,
      senderEmail: leyla.email,
      senderDisplayName: expect.any(String),
      label: 'internal',
      expiresAt: body.expiresAt.replace(/\.\d+Z$/, '.000Z').replace(/:(\d\d)Z$/, ':$1.000Z'),
      maxOpens: 2,
      opensUsed: 0,
      openable: true,
      locked: false,
      attemptsLeft: 5,
    });
    const sent = await request(ctx.http).get('/api/transfers/sent').set(auth(leyla));
    const item = sent.body.find((t: { transferId: string }) => t.transferId === body.transferId);
    expect(item.guests).toEqual([
      { linkId: g.link.linkId, email: 'Client@External.test', maxOpens: 2, opensUsed: 0, lastOpenAt: null, revokedAt: null, lockedAt: null },
    ]);
    const owner = await request(ctx.http).get(`/api/transfers/${body.transferId}`).set(auth(leyla));
    expect(owner.body.guests).toHaveLength(1);
    const inbox = await request(ctx.http).get('/api/transfers/inbox').set(auth(leyla));
    expect(inbox.body.some((t: { transferId: string }) => t.transferId === body.transferId)).toBe(false);
  });

  it('the right proof releases the wrapped key once; the open is audited with no actor and watermarked for the guest', async () => {
    const g = guest('one@external.test');
    const body = await guestTransfer([g.link], { label: 'confidential', maxOpens: 1 });
    const r = await openAs(g.link.linkId, g.proof);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      transferId: body.transferId,
      manifest: body.manifest,
      manifestSig: body.manifestSig,
      metaCt: body.metaCt,
      wrappedKey: g.link.wrappedKey,
      downloadUrl: expect.any(String),
      watermarkCode: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{16}$/),
      watermarkRequired: true,
      guestEmail: 'one@external.test',
    });
    const ev = await ctx.owner.query(
      `SELECT actor, detail FROM audit_event WHERE action = 'GUEST_OPEN_GRANTED' AND detail->>'linkId' = $1`,
      [g.link.linkId],
    );
    expect(ev.rows).toEqual([{ actor: null, detail: { transferId: body.transferId, linkId: g.link.linkId, openSeq: 1, watermarkCode: r.body.watermarkCode } }]);

    const again = await openAs(g.link.linkId, g.proof);
    expect(again.status).toBe(410);

    const w = await request(ctx.http).get(`/api/watermark/${r.body.watermarkCode}`).set(auth(audit));
    expect(w.status).toBe(200);
    expect(w.body).toEqual({
      code: r.body.watermarkCode,
      transferId: body.transferId,
      recipientId: g.link.linkId,
      recipientEmail: 'one@external.test',
      guest: true,
      issuedAt: expect.stringMatching(/Z$/),
    });
  });

  it('wrong proofs count down, are audited, and the fifth locks the link even for the right proof', async () => {
    const g = guest('lock@external.test');
    await guestTransfer([g.link], { maxOpens: 3 });
    for (let i = 1; i <= 4; i++) {
      const r = await openAs(g.link.linkId, wrongProof());
      expect(r.status).toBe(422);
      expect(r.body.message).toBe(`wrong access code; ${5 - i} attempt(s) left`);
    }
    const last = await openAs(g.link.linkId, wrongProof());
    expect(last.status).toBe(422);
    expect(last.body.message).toBe('wrong access code; the link is now locked');
    expect((await openAs(g.link.linkId, g.proof)).status).toBe(410);
    const l = await request(ctx.http).get(`/api/guest/${g.link.linkId}`);
    expect(l.body).toMatchObject({ locked: true, openable: false, attemptsLeft: 0, opensUsed: 0 });
    const denied = await ctx.owner.query<{ reason: string }>(
      `SELECT detail->>'reason' AS reason FROM audit_event WHERE action = 'GUEST_OPEN_DENIED' AND detail->>'linkId' = $1 ORDER BY seq`,
      [g.link.linkId],
    );
    expect(denied.rows.map((r) => r.reason)).toEqual(['WRONG_CODE', 'WRONG_CODE', 'WRONG_CODE', 'WRONG_CODE', 'LOCKED']);
  });

  it('refusals for state do not grow the audit log (anonymous callers)', async () => {
    const g = guest('state@external.test');
    await guestTransfer([g.link]);
    await ctx.owner.query('UPDATE guest_link SET locked_at = clock_timestamp() WHERE id = $1', [g.link.linkId]);
    const before = await auditCount(ctx);
    for (let i = 0; i < 3; i++) expect((await openAs(g.link.linkId, wrongProof())).status).toBe(410);
    expect(await auditCount(ctx)).toBe(before);
  });

  it('the sender can revoke one guest; the key is erased; others cannot revoke', async () => {
    const a = guest('a@external.test');
    const b = guest('b@external.test');
    const body = await guestTransfer([a.link, b.link], { maxOpens: 2 });
    expect((await request(ctx.http).delete(`/api/transfers/${body.transferId}/guests/${a.link.linkId}`).set(auth(rauf))).status).toBe(404);
    expect((await request(ctx.http).delete(`/api/transfers/${body.transferId}/guests/${randomUUID()}`).set(auth(leyla))).status).toBe(404);
    expect((await request(ctx.http).delete(`/api/transfers/${body.transferId}/guests/${a.link.linkId}`).set(auth(leyla))).status).toBe(204);
    expect((await openAs(a.link.linkId, a.proof)).status).toBe(410);
    expect((await openAs(b.link.linkId, b.proof)).status).toBe(200);
    const row = await ctx.owner.query('SELECT wrapped_key, revoked_at FROM guest_link WHERE id = $1', [a.link.linkId]);
    expect(row.rows[0].wrapped_key).toBeNull();
    expect(row.rows[0].revoked_at).not.toBeNull();
    expect(await auditCount(ctx, 'GUEST_REVOKED', body.transferId)).toBe(1);
  });

  it('deleting the transfer erases every guest key', async () => {
    const g = guest('gone@external.test');
    const body = await guestTransfer([g.link]);
    expect((await request(ctx.http).delete(`/api/transfers/${body.transferId}`).set(auth(leyla))).status).toBe(204);
    const row = await ctx.owner.query('SELECT wrapped_key FROM guest_link WHERE id = $1', [g.link.linkId]);
    expect(row.rows[0].wrapped_key).toBeNull();
    expect((await openAs(g.link.linkId, g.proof)).status).toBe(410);
  });

  it('an incomplete transfer does not open for a guest', async () => {
    const g = guest('early@external.test');
    const body = { ...buildTransfer(leyla, [leyla]), guests: [g.link] };
    expect((await create(body, false)).status).toBe(201);
    expect((await openAs(g.link.linkId, g.proof)).status).toBe(410);
  });

  it('members and guests can share one transfer; the member opens as before', async () => {
    const g = guest('mixed@external.test');
    const body = { ...buildTransfer(leyla, [rauf]), guests: [g.link] };
    expect((await create(body)).status).toBe(201);
    expect((await request(ctx.http).post(`/api/transfers/${body.transferId}/open`).set(auth(rauf))).status).toBe(200);
    expect((await openAs(g.link.linkId, g.proof)).status).toBe(200);
  });

  it('create refuses bad guest input', async () => {
    const strict = { ...buildTransfer(leyla, [leyla], { label: 'strictly-confidential' }), guests: [guest('x@external.test').link] };
    const r1 = await create(strict);
    expect(r1.status).toBe(400);
    expect(r1.body.message).toBe('this label does not allow guest links');

    const dup = { ...buildTransfer(leyla, [leyla]), guests: [guest('Same@external.test').link, guest('same@external.test').link] };
    const d = await create(dup);
    expect(d.status).toBe(400);
    expect(d.body.message).toBe('duplicate guest');

    const tooMany = { ...buildTransfer(leyla, [leyla]), guests: Array.from({ length: 11 }, (_, i) => guest(`g${i}@external.test`).link) };
    expect((await create(tooMany)).status).toBe(400);

    const shortKey = guest('short@external.test');
    shortKey.link.wrappedKey = randomBytes(152).toString('base64');
    expect((await create({ ...buildTransfer(leyla, [leyla]), guests: [shortKey.link] })).status).toBe(400);

    const badMail = guest('a@b.test');
    badMail.link.email = 'a@b.test\r\nBcc: x@y.test';
    expect((await create({ ...buildTransfer(leyla, [leyla]), guests: [badMail.link] })).status).toBe(400);

    const reused = guest('reuse@external.test');
    await guestTransfer([reused.link]);
    const again = await create({ ...buildTransfer(leyla, [leyla]), guests: [reused.link] });
    expect(again.status).toBe(409);
  });

  it('public routes: unknown link 404, malformed id or proof 400, GET/HEAD on open 405, and none change the database', async () => {
    const g = guest('probe@external.test');
    await guestTransfer([g.link]);
    const before = await dbDigest(ctx);
    expect((await request(ctx.http).get(`/api/guest/${randomUUID()}`)).status).toBe(404);
    expect((await openAs(randomUUID(), wrongProof())).status).toBe(404);
    expect((await openAs(g.link.linkId, 'abc')).status).toBe(400);
    expect((await openAs(g.link.linkId, randomBytes(31).toString('base64'))).status).toBe(400);
    expect((await request(ctx.http).get(`/api/guest/${g.link.linkId}/open`)).status).toBe(405);
    expect((await request(ctx.http).head(`/api/guest/${g.link.linkId}/open`)).status).toBe(405);
    expect((await request(ctx.http).get('/api/guest/not-a-uuid')).status).toBe(400);
    expect(await dbDigest(ctx)).toEqual(before);
  });

  it('opens are rate limited per client address (10 a minute)', async () => {
    const g = guest('flood@external.test');
    await guestTransfer([g.link]);
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await openAs(randomUUID(), wrongProof(), '203.0.113.77')).status);
    expect(codes.slice(0, 10).every((c) => c === 404)).toBe(true);
    expect(codes[10]).toBe(429);
    // another address is not affected
    expect((await openAs(g.link.linkId, g.proof, '203.0.113.78')).status).toBe(200);
  });

  it('nothing about the guest reaches the logs', async () => {
    const g = guest('quiet@external.test');
    await guestTransfer([g.link]);
    const before = ctx.logs.length;
    await openAs(g.link.linkId, wrongProof());
    await openAs(g.link.linkId, g.proof);
    const logged = ctx.logs.slice(before).join('\n');
    for (const secret of ['quiet@external.test', g.proof, g.link.verifier, g.link.wrappedKey]) expect(logged).not.toContain(secret);
  });
});
