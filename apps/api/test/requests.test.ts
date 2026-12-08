import { randomBytes, randomUUID } from 'node:crypto';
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
  newEnrolledUser,
  objectKeyFromUrl,
  type TestCtx,
  type TestUser,
} from './helpers';

describe('file-request links (crypto-spec section 14)', () => {
  let ctx: TestCtx;
  let mina: TestUser;
  let rauf: TestUser;

  beforeAll(async () => {
    await sodium.ready;
    ctx = await createTestApp();
    mina = await newEnrolledUser(ctx, 'mina');
    rauf = await newEnrolledUser(ctx, 'rauf');
  });
  afterAll(async () => {
    await ctx.close();
  });

  let ip = 0;
  const from = () => `198.51.100.${(ip++ % 250) + 1}`;
  const pub = (method: 'get' | 'post', path: string, addr = from()) => request(ctx.http)[method](path).set('X-Forwarded-For', addr);

  async function newLink(owner = mina, o: { label?: string; maxUploads?: number; expiresAt?: string } = {}) {
    const requestId = randomUUID();
    const r = await request(ctx.http)
      .post('/api/requests')
      .set(auth(owner))
      .send({ requestId, label: o.label ?? 'confidential', expiresAt: o.expiresAt ?? isoIn(86_400_000), maxUploads: o.maxUploads ?? 2 });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return requestId;
  }

  const lastCode = (to: string) => {
    const m = [...ctx.mailer.sent].reverse().find((x) => x.to === to && x.subject === 'Your Seyf upload code');
    return /Your code: (\d{6})/.exec(m?.text ?? '')?.[1] ?? null;
  };

  async function token(requestId: string, email = `ext.${randomUUID().slice(0, 6)}@partner.test`) {
    expect((await pub('post', `/api/request/${requestId}/email`).send({ email })).status).toBe(204);
    const code = lastCode(email);
    expect(code).toMatch(/^\d{6}$/);
    const v = await pub('post', `/api/request/${requestId}/verify`).send({ email, code });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    return { email, uploadToken: v.body.uploadToken as string };
  }

  /** What an uploader's browser sends: signed by a one-time key whose id is the request id, sealed to the member. */
  function uploadBody(requestId: string, member: TestUser, uploadToken: string, o: { maxOpens?: number; expiresAt?: string; label?: string } = {}) {
    const ed = sodium.crypto_sign_keypair();
    const eph = { id: requestId, edPk: ed.publicKey, edSk: ed.privateKey } as unknown as TestUser;
    const t = buildTransfer(eph, [member], { label: (o.label ?? 'confidential') as never, maxOpens: o.maxOpens ?? 1, expiresAt: o.expiresAt });
    return {
      uploadToken,
      transferId: t.transferId,
      manifest: t.manifest,
      manifestSig: t.manifestSig,
      metaCt: t.metaCt,
      ctLen: t.ctLen,
      expiresAt: t.expiresAt,
      maxOpens: t.maxOpens,
      verdict: 'flagged' as const,
      verdictRules: ['AZ_IBAN' as const],
      sealedKey: t.recipients[0]!.sealedKey,
      senderEdPk: b64(ed.publicKey),
      senderTag: b64(randomBytes(32)),
    };
  }

  async function fullUpload(requestId: string, member = mina) {
    const tk = await token(requestId);
    const body = uploadBody(requestId, member, tk.uploadToken);
    const u = await pub('post', `/api/request/${requestId}/uploads`).send(body);
    expect(u.status, JSON.stringify(u.body)).toBe(201);
    ctx.store.put(objectKeyFromUrl(u.body.upload.url), Buffer.alloc(body.ctLen, 7));
    const c = await pub('post', `/api/request/${requestId}/uploads/${body.transferId}/complete`).send({ uploadToken: tk.uploadToken });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    return { ...tk, body };
  }

  it('the member creates a link; it is listed and audited; the public landing carries the signed key record', async () => {
    const id = await newLink();
    const l = await request(ctx.http).get('/api/requests').set(auth(mina));
    expect(l.body.find((x: { requestId: string }) => x.requestId === id)).toMatchObject({ label: 'confidential', maxUploads: 2, uploadsUsed: 0, open: true, uploads: [] });
    expect(await auditCount(ctx, 'REQUEST_LINK_CREATED')).toBeGreaterThan(0);
    const g = await pub('get', `/api/request/${id}`);
    expect(g.status).toBe(200);
    expect(g.body).toMatchObject({ requestId: id, memberId: mina.id, memberEmail: mina.email, label: 'confidential', open: true });
    expect(Buffer.from(g.body.memberKeyRecord, 'base64').length).toBe(106);
    // Others do not see it in their list.
    const other = await request(ctx.http).get('/api/requests').set(auth(rauf));
    expect(other.body.some((x: { requestId: string }) => x.requestId === id)).toBe(false);
  });

  it('a full upload lands in the member inbox as an external transfer, opens once, and notifies the member', async () => {
    const id = await newLink();
    const before = ctx.mailer.sent.length;
    const up = await fullUpload(id);
    const inbox = await request(ctx.http).get('/api/transfers/inbox').set(auth(mina));
    const item = inbox.body.find((x: { transferId: string }) => x.transferId === up.body.transferId);
    expect(item).toMatchObject({ external: { requestId: id, email: up.email }, openable: true });
    const landing = await request(ctx.http).get(`/api/transfers/${up.body.transferId}`).set(auth(mina));
    expect(landing.body.role).toBe('recipient');
    expect(landing.body.external).toEqual({ requestId: id, email: up.email, senderEdPk: up.body.senderEdPk, senderTag: up.body.senderTag, verdict: 'flagged' });
    const open = await request(ctx.http).post(`/api/transfers/${up.body.transferId}/open`).set(auth(mina));
    expect(open.status).toBe(200);
    expect(open.body.sealedKey).toBe(up.body.sealedKey);
    const sent = await request(ctx.http).get('/api/transfers/sent').set(auth(mina));
    expect(sent.body.some((x: { transferId: string }) => x.transferId === up.body.transferId)).toBe(false);
    const note = ctx.mailer.sent.slice(before).find((m) => m.to === mina.email);
    expect(note?.subject).toBe('New file from an external sender in Seyf');
    expect(note?.text).toContain(up.email);
    const ev = await ctx.owner.query(`SELECT actor, detail FROM audit_event WHERE action = 'REQUEST_UPLOAD' AND detail->>'transferId' = $1`, [up.body.transferId]);
    expect(ev.rows).toEqual([{ actor: null, detail: { requestId: id, transferId: up.body.transferId, label: 'confidential', verdict: 'flagged', rules: 'AZ_IBAN' } }]);
    const l = await request(ctx.http).get('/api/requests').set(auth(mina));
    expect(l.body.find((x: { requestId: string }) => x.requestId === id).uploads).toEqual([
      { transferId: up.body.transferId, email: up.email, createdAt: expect.any(String), completed: true },
    ]);
  });

  it('a used-up link refuses codes and uploads', async () => {
    const id = await newLink(mina, { maxUploads: 1 });
    const tk2 = await token(id); // verified before the first upload uses the link up
    await fullUpload(id);
    expect((await pub('post', `/api/request/${id}/email`).send({ email: 'late@partner.test' })).status).toBe(410);
    expect((await pub('post', `/api/request/${id}/uploads`).send(uploadBody(id, mina, tk2.uploadToken))).status).toBe(410);
    expect((await pub('get', `/api/request/${id}`)).body.open).toBe(false);
  });

  it('an expired or revoked link refuses everything; others cannot revoke it', async () => {
    const id = await newLink();
    expect((await request(ctx.http).delete(`/api/requests/${id}`).set(auth(rauf))).status).toBe(404);
    const tk = await token(id);
    expect((await request(ctx.http).delete(`/api/requests/${id}`).set(auth(mina))).status).toBe(204);
    expect(await auditCount(ctx, 'REQUEST_LINK_REVOKED')).toBeGreaterThan(0);
    expect((await pub('post', `/api/request/${id}/uploads`).send(uploadBody(id, mina, tk.uploadToken))).status).toBe(410);
    expect((await pub('post', `/api/request/${id}/email`).send({ email: 'x@partner.test' })).status).toBe(410);
    const old = await newLink();
    await ctx.owner.query(`UPDATE request_link SET expires_at = clock_timestamp() - interval '1 minute' WHERE id = $1`, [old]);
    expect((await pub('post', `/api/request/${old}/email`).send({ email: 'x@partner.test' })).status).toBe(410);
  });

  it('wrong codes count down; the right code after 5 wrong ones is refused; a code is valid once', async () => {
    const id = await newLink();
    const email = 'guess@partner.test';
    await pub('post', `/api/request/${id}/email`).send({ email });
    const code = lastCode(email)!;
    const wrong = code === '000000' ? '000001' : '000000';
    for (let i = 1; i <= 5; i++) {
      const r = await pub('post', `/api/request/${id}/verify`).send({ email, code: wrong });
      expect(r.status).toBe(422);
      expect(r.body.message).toBe(i < 5 ? `wrong code; ${5 - i} attempt(s) left` : 'wrong code; ask for a new one');
    }
    expect((await pub('post', `/api/request/${id}/verify`).send({ email, code })).status).toBe(410);
    // A fresh code works once.
    await pub('post', `/api/request/${id}/email`).send({ email });
    const c2 = lastCode(email)!;
    expect((await pub('post', `/api/request/${id}/verify`).send({ email, code: c2 })).status).toBe(200);
    expect((await pub('post', `/api/request/${id}/verify`).send({ email, code: c2 })).status).toBe(410);
  });

  it('codes per address are bounded (mail flood)', async () => {
    const id = await newLink();
    const email = 'flood@partner.test';
    for (let i = 0; i < 3; i++) expect((await pub('post', `/api/request/${id}/email`).send({ email })).status).toBe(204);
    expect((await pub('post', `/api/request/${id}/email`).send({ email })).status).toBe(429);
  });

  it('wrong codes per address are bounded over the link lifetime (brute force)', async () => {
    const id = await newLink();
    const email = 'brute@partner.test';
    for (let round = 0; round < 3; round++) {
      expect((await pub('post', `/api/request/${id}/email`).send({ email })).status).toBe(204);
      const code = lastCode(email)!;
      const wrong = code === '000000' ? '000001' : '000000';
      for (let i = 0; i < 5; i++) expect((await pub('post', `/api/request/${id}/verify`).send({ email, code: wrong })).status).toBe(422);
      // Move the codes out of the mail-flood window: only the lifetime bound is left.
      await ctx.owner.query(`UPDATE request_challenge SET created_at = created_at - interval '1 hour' WHERE request_id = $1`, [id]);
    }
    expect((await pub('post', `/api/request/${id}/email`).send({ email })).status).toBe(429);
    // Other addresses on the same link are not affected.
    expect((await pub('post', `/api/request/${id}/email`).send({ email: 'other@partner.test' })).status).toBe(204);
  });

  it('a token covers one upload of its own link only', async () => {
    const a = await newLink();
    const b = await newLink();
    const tk = await token(a);
    expect((await pub('post', `/api/request/${b}/uploads`).send(uploadBody(b, mina, tk.uploadToken))).status).toBe(410);
    expect((await pub('post', `/api/request/${a}/uploads`).send(uploadBody(a, mina, tk.uploadToken))).status).toBe(201);
    expect((await pub('post', `/api/request/${a}/uploads`).send(uploadBody(a, mina, tk.uploadToken))).status).toBe(410);
    expect((await pub('post', `/api/request/${a}/uploads`).send(uploadBody(a, mina, randomBytes(32).toString('base64url')))).status).toBe(410);
  });

  it('upload checks: signed by the declared key, sender id is the request id, only the member, label limits', async () => {
    const id = await newLink(mina, { maxUploads: 10 });
    const body = uploadBody(id, mina, (await token(id)).uploadToken);
    // sender key swapped after signing
    const swapped = { ...body, senderEdPk: b64(sodium.crypto_sign_keypair().publicKey) };
    expect((await pub('post', `/api/request/${id}/uploads`).send(swapped)).status).toBe(400);
    // sealed to someone else
    const toRauf = uploadBody(id, rauf, body.uploadToken);
    expect((await pub('post', `/api/request/${id}/uploads`).send(toRauf)).status).toBe(400);
    // more opens than the label allows
    const many = uploadBody(id, mina, body.uploadToken, { maxOpens: 6 });
    expect((await pub('post', `/api/request/${id}/uploads`).send(many)).status).toBe(400);
    // signed under another request id
    const otherId = uploadBody(randomUUID(), mina, body.uploadToken);
    expect((await pub('post', `/api/request/${id}/uploads`).send(otherId)).status).toBe(400);
    // a different label than the link's
    const lbl = uploadBody(id, mina, body.uploadToken, { label: 'internal' });
    expect((await pub('post', `/api/request/${id}/uploads`).send(lbl)).status).toBe(400);
    // the good one still works with the same token: refusals did not spend it
    expect((await pub('post', `/api/request/${id}/uploads`).send(body)).status).toBe(201);
  });

  it('the member cannot finish or re-target an upload through the member routes', async () => {
    const id = await newLink();
    const tk = await token(id);
    const body = uploadBody(id, mina, tk.uploadToken);
    expect((await pub('post', `/api/request/${id}/uploads`).send(body)).status).toBe(201);
    expect((await request(ctx.http).post(`/api/transfers/${body.transferId}/complete`).set(auth(mina))).status).toBe(404);
    expect((await request(ctx.http).post(`/api/transfers/${body.transferId}/upload-url`).set(auth(mina))).status).toBe(404);
    // complete with a token of another upload
    const other = await token(id);
    expect((await pub('post', `/api/request/${id}/uploads/${body.transferId}/complete`).send({ uploadToken: other.uploadToken })).status).toBe(410);
  });

  it('public routes: unknown 404, malformed 400, GET/HEAD on email 405, no database change', async () => {
    const id = await newLink();
    const before = await dbDigest(ctx);
    expect((await pub('get', `/api/request/${randomUUID()}`)).status).toBe(404);
    expect((await pub('post', `/api/request/${randomUUID()}/email`).send({ email: 'a@partner.test' })).status).toBe(404);
    expect((await pub('post', `/api/request/${id}/email`).send({ email: 'a@b.test\r\nBcc: x@y.test' })).status).toBe(400);
    expect((await pub('post', `/api/request/${id}/verify`).send({ email: 'a@partner.test', code: '12345' })).status).toBe(400);
    expect((await pub('get', `/api/request/${id}/email`)).status).toBe(405);
    expect((await request(ctx.http).head(`/api/request/${id}/email`)).status).toBe(405);
    expect((await pub('get', '/api/request/not-a-uuid')).status).toBe(400);
    expect(await dbDigest(ctx)).toEqual(before);
  });

  it('member route validation: expiry range, upload count, keys required', async () => {
    const bad = (b: object) => request(ctx.http).post('/api/requests').set(auth(mina)).send({ requestId: randomUUID(), label: 'internal', expiresAt: isoIn(3_600_000), maxUploads: 1, ...b });
    expect((await bad({ expiresAt: isoIn(-1000) })).status).toBe(400);
    expect((await bad({ expiresAt: isoIn(721 * 3_600_000) })).status).toBe(400);
    expect((await bad({ maxUploads: 21 })).status).toBe(400);
    expect((await bad({ label: 'secret' })).status).toBe(400);
  });

  it('codes and tokens never reach the logs; the database holds only hashes', async () => {
    const id = await newLink();
    const before = ctx.logs.length;
    const email = 'quiet@partner.test';
    await pub('post', `/api/request/${id}/email`).send({ email });
    const code = lastCode(email)!;
    const v = await pub('post', `/api/request/${id}/verify`).send({ email, code });
    const logged = ctx.logs.slice(before).join('\n');
    for (const s of [email, code, v.body.uploadToken]) expect(logged).not.toContain(s);
    const dump = JSON.stringify((await ctx.owner.query('SELECT * FROM request_challenge')).rows);
    expect(dump).not.toContain(v.body.uploadToken);
    expect(dump).not.toContain(`"${code}"`);
  });
});
