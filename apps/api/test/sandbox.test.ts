import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auditCount, auth, createTestApp, dbDigest, newEnrolledUser, sendTransfer, type TestCtx, type TestUser } from './helpers';
import { cleanReputation } from '../src/sandbox/sandbox.service';

/** Stand-in for the organisation's sandbox (the API in issue #67): records what it receives, answers as told. */
class FakeSandbox {
  received: { body: Buffer; filename: string | undefined; type: string | undefined }[] = [];
  results = new Map<string, unknown>();
  submitReply: unknown = null;
  private next = 0;
  private server = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (p: Buffer) => parts.push(p));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && req.url === '/submit') {
        this.received.push({ body: Buffer.concat(parts), filename: req.headers['x-filename'] as string | undefined, type: req.headers['content-type'] });
        const id = `sb_${++this.next}`;
        this.results.set(id, { status: 'pending' });
        res.end(JSON.stringify(this.submitReply ?? { id }));
        return;
      }
      const m = /^\/result\/([A-Za-z0-9_-]+)$/.exec(req.url ?? '');
      if (req.method === 'GET' && m && this.results.has(m[1]!)) {
        res.end(JSON.stringify(this.results.get(m[1]!)));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  url = '';
  async start() {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop() {
    return new Promise<void>((r) => this.server.close(() => r()));
  }
}

describe('recipient-consented sandbox detonation (#67)', () => {
  let ctx: TestCtx;
  let sb: FakeSandbox;
  let leyla: TestUser;
  let rauf: TestUser;
  let kamran: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    sb = new FakeSandbox();
    await sb.start();
    leyla = await newEnrolledUser(ctx, 'leyla');
    rauf = await newEnrolledUser(ctx, 'rauf');
    kamran = await newEnrolledUser(ctx, 'kamran');
  });
  afterAll(async () => {
    await sb.stop();
    await ctx.close();
  });
  beforeEach(() => {
    ctx.config.sandboxUrl = sb.url;
    sb.submitReply = null;
  });

  const submit = (u: TestUser, id: string, body: Buffer, headers: Record<string, string> = { 'X-Seyf-Consent': 'detonate' }) =>
    request(ctx.http).post(`/api/transfers/${id}/sandbox`).set(auth(u)).set('Content-Type', 'application/octet-stream').set(headers).send(body);
  const poll = (u: TestUser, id: string, sub: string) => request(ctx.http).get(`/api/transfers/${id}/sandbox/${sub}`).set(auth(u));

  /** A transfer to `who` and kamran that `who` (rauf by default) has opened. */
  async function opened(who: TestUser = rauf) {
    const t = await sendTransfer(ctx, leyla, [who, kamran]);
    const r = await request(ctx.http).post(`/api/transfers/${t.transferId}/open`).set(auth(who));
    expect(r.status).toBe(200);
    return t;
  }

  it('an opened recipient submits with consent: bytes reach the sandbox, only hash and size are kept and audited', async () => {
    const t = await opened();
    const file = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');
    const r = await submit(rauf, t.transferId, file, { 'X-Seyf-Consent': 'detonate', 'X-Filename': 'invoice.pdf.exe' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.submissionId).toMatch(/^[0-9a-f-]{36}$/);

    const got = sb.received.at(-1)!;
    expect(got.body.equals(file)).toBe(true);
    expect(got.filename).toBe('invoice.pdf.exe');
    expect(got.type).toBe('application/octet-stream');

    const sha = createHash('sha256').update(file).digest('hex');
    const ev = await ctx.owner.query("SELECT actor, detail FROM audit_event WHERE action = 'SANDBOX_SUBMITTED' AND detail->>'transferId' = $1", [t.transferId]);
    expect(ev.rows).toHaveLength(1);
    expect(ev.rows[0].actor).toBe(rauf.id);
    expect(ev.rows[0].detail).toEqual({ transferId: t.transferId, sha256: sha, size: file.length });

    // The database holds no byte of the file and no file name.
    const row = await ctx.owner.query('SELECT * FROM sandbox_submission WHERE id = $1', [r.body.submissionId]);
    const dump = JSON.stringify(row.rows[0]);
    expect(dump).not.toContain('EICAR');
    expect(dump).not.toContain('invoice');
  });

  it('without the consent header nothing is sent (400)', async () => {
    const t = await opened();
    const n = sb.received.length;
    const before = await dbDigest(ctx);
    for (const h of [{}, { 'X-Seyf-Consent': 'yes' }, { 'X-Seyf-Consent': 'DETONATE' }] as Record<string, string>[]) {
      const r = await submit(rauf, t.transferId, Buffer.from('data'), h);
      expect(r.status, JSON.stringify(h)).toBe(400);
    }
    expect(sb.received.length).toBe(n);
    expect(await dbDigest(ctx)).toEqual(before);
  });

  it('only a recipient with OPEN_GRANTED: sender and stranger 404, unopened recipient 409, nothing sent', async () => {
    const t = await opened(); // rauf opened, kamran did not
    const stranger = await newEnrolledUser(ctx, 'stranger');
    const n = sb.received.length;
    const before = await dbDigest(ctx);
    expect((await submit(leyla, t.transferId, Buffer.from('x'))).status).toBe(404);
    expect((await submit(stranger, t.transferId, Buffer.from('x'))).status).toBe(404);
    expect((await submit(kamran, t.transferId, Buffer.from('x'))).status).toBe(409);
    expect((await submit(rauf, '6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60', Buffer.from('x'))).status).toBe(404);
    expect(sb.received.length).toBe(n);
    expect(await dbDigest(ctx)).toEqual(before);
  });

  it('rejects an empty body, a non-octet-stream body and more than 50 MiB', async () => {
    const t = await opened();
    const n = sb.received.length;
    expect((await submit(rauf, t.transferId, Buffer.alloc(0))).status).toBe(400);
    const json = await request(ctx.http).post(`/api/transfers/${t.transferId}/sandbox`).set(auth(rauf)).set('X-Seyf-Consent', 'detonate').send({ a: 1 });
    expect(json.status).toBe(400);
    expect((await submit(rauf, t.transferId, Buffer.alloc(50 * 1024 * 1024 + 1))).status).toBe(400);
    expect(sb.received.length).toBe(n);
    expect(await auditCount(ctx, 'SANDBOX_SUBMITTED', t.transferId)).toBe(0);
  });

  it('polls pending, then stores the verdict and audits SANDBOX_RESULT exactly once', async () => {
    const t = await opened();
    const s = await submit(rauf, t.transferId, randomBytes(1000));
    const sub = s.body.submissionId as string;
    const ref = [...sb.results.keys()].at(-1)!;

    const p1 = await poll(rauf, t.transferId, sub);
    expect(p1.status).toBe(200);
    expect(p1.body.status).toBe('pending');
    expect(await auditCount(ctx, 'SANDBOX_RESULT', t.transferId)).toBe(0);

    sb.results.set(ref, { status: 'done', verdict: 'malicious', findings: ['eicar', 'pe-executable'], sha256: 'ignored' });
    const p2 = await poll(rauf, t.transferId, sub);
    expect(p2.body).toMatchObject({ status: 'done', verdict: 'malicious', findings: ['eicar', 'pe-executable'] });
    sb.results.set(ref, { status: 'done', verdict: 'clean', findings: [] }); // the stored verdict wins from now on
    const p3 = await poll(rauf, t.transferId, sub);
    expect(p3.body).toEqual(p2.body);

    const ev = await ctx.owner.query("SELECT detail FROM audit_event WHERE action = 'SANDBOX_RESULT' AND detail->>'transferId' = $1", [t.transferId]);
    expect(ev.rows).toHaveLength(1);
    expect(ev.rows[0].detail).toEqual({ transferId: t.transferId, verdict: 'malicious', findings: 'eicar, pe-executable' });
  });

  it('keeps a reputation answer to known fields: counts, a clean label and a link rebuilt from the hash', async () => {
    // its own user: the submit route allows 10 a minute per user
    const nigar = await newEnrolledUser(ctx, 'nigar');
    const t = await opened(nigar);
    const file = randomBytes(500);
    const sha = createHash('sha256').update(file).digest('hex');
    const sub = (await submit(nigar, t.transferId, file)).body.submissionId as string;
    sb.results.set([...sb.results.keys()].at(-1)!, {
      status: 'done',
      verdict: 'malicious',
      findings: ['REPUTATION_MALICIOUS'],
      reputation: {
        source: 'virustotal',
        status: 'found',
        malicious: 61,
        suspicious: -3,
        engines: 72.5,
        label: 'trojan.x\u0000<script>',
        scannedAt: '2025-12-06T00:00:00Z',
        link: 'https://evil.example/phish',
        extra: 'dropped',
      },
    });
    const p = await poll(nigar, t.transferId, sub);
    expect(p.body.reputation).toEqual({
      source: 'virustotal',
      status: 'found',
      malicious: 61,
      suspicious: 0,
      engines: 0,
      label: 'trojan.x <script>',
      scannedAt: '2025-12-06T00:00:00.000Z',
      link: `https://www.virustotal.com/gui/file/${sha}`,
    });
    expect(typeof p.body.submittedAt).toBe('string');
    expect(typeof p.body.doneAt).toBe('string');
    // stored: a later poll answers the same from the database
    expect((await poll(nigar, t.transferId, sub)).body).toEqual(p.body);

  });

  it('another user cannot poll a submission (404)', async () => {
    const t = await opened();
    const sub = (await submit(rauf, t.transferId, randomBytes(10))).body.submissionId as string;
    expect((await poll(kamran, t.transferId, sub)).status).toBe(404);
    expect((await poll(leyla, t.transferId, sub)).status).toBe(404);
  });

  it('an unconfigured, failing or nonsense sandbox is 422 and records nothing', async () => {
    // Its own recipient: submits are rate limited per user (10 a minute).
    const vusal = await newEnrolledUser(ctx, 'vusal');
    const t = await opened(vusal);
    const before = await dbDigest(ctx);
    ctx.config.sandboxUrl = null;
    expect((await submit(vusal, t.transferId, Buffer.from('x'))).status).toBe(422);
    ctx.config.sandboxUrl = 'http://127.0.0.1:1';
    expect((await submit(vusal, t.transferId, Buffer.from('x'))).status).toBe(422);
    ctx.config.sandboxUrl = sb.url;
    sb.submitReply = { id: '../../etc' };
    expect((await submit(vusal, t.transferId, Buffer.from('x'))).status).toBe(422);
    expect(await dbDigest(ctx)).toEqual(before);

    sb.submitReply = null;
    const sub = (await submit(vusal, t.transferId, Buffer.from('x'))).body.submissionId as string;
    sb.results.set([...sb.results.keys()].at(-1)!, { status: 'done', verdict: 'harmless' });
    expect((await poll(vusal, t.transferId, sub)).status).toBe(422);
    expect(await auditCount(ctx, 'SANDBOX_RESULT', t.transferId)).toBe(0);
  });
});

describe('cleanReputation', () => {
  const sha = 'b'.repeat(64);
  it('drops anything that is not a known reputation answer', () => {
    expect(cleanReputation(null, sha)).toBeNull();
    expect(cleanReputation('found', sha)).toBeNull();
    expect(cleanReputation({ source: 'other', status: 'found' }, sha)).toBeNull();
    expect(cleanReputation({ source: 'virustotal', status: 'weird' }, sha)).toBeNull();
  });
  it('not seen keeps a link, unavailable none', () => {
    expect(cleanReputation({ source: 'virustotal', status: 'not-found', link: 'https://evil.example' }, sha)).toEqual({
      source: 'virustotal',
      status: 'not-found',
      link: `https://www.virustotal.com/gui/file/${sha}`,
    });
    expect(cleanReputation({ source: 'virustotal', status: 'unavailable' }, sha)).toEqual({ source: 'virustotal', status: 'unavailable' });
  });
});
