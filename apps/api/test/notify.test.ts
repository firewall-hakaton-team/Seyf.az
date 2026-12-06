import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { headerSafe, htmlBody } from '../src/platform/mailer';
import { loadConfig } from '../src/platform/config';
import { newTransferMessage } from '../src/transfers/notifications';
import { auth, buildTransfer, createTestApp, newEnrolledUser, objectKeyFromUrl, sendTransfer, type TestCtx, type TestUser } from './helpers';

describe('new-transfer notification mail', () => {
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
  beforeEach(() => {
    ctx.mailer.sent.length = 0;
    ctx.mailer.failNext = 0;
  });

  it('sends one content-free message per recipient after complete, none to the sender', async () => {
    const { transferId, body } = await sendTransfer(ctx, leyla, [rauf, kamran, leyla], { label: 'confidential', maxOpens: 2 });
    expect(ctx.mailer.sent.map((m) => m.to).sort()).toEqual([kamran.email, rauf.email].sort());
    for (const m of ctx.mailer.sent) {
      expect(m.subject).toMatch(/^New file from .+ in Seyf$/);
      expect(m.text).toContain(`https://seyf.test/t/${transferId}`);
      expect(m.text).toContain('Label: Confidential');
      expect(m.text).toContain(leyla.email);
      // nothing about the file: no size, no verdict, no metadata ciphertext, no manifest
      expect(m.text).not.toContain(String(body.ctLen));
      expect(m.text).not.toContain(body.metaCt);
      expect(m.text).not.toMatch(/verdict|AZ_|flagged|bytes/i);
    }
  });

  it('sends nothing before complete', async () => {
    const body = buildTransfer(leyla, [rauf]);
    const r = await request(ctx.http).post('/api/transfers').set(auth(leyla)).send(body);
    expect(r.status).toBe(201);
    ctx.store.put(objectKeyFromUrl(r.body.upload.url), Buffer.alloc(body.ctLen, 7));
    expect(ctx.mailer.sent).toHaveLength(0);
    const c = await request(ctx.http).post(`/api/transfers/${body.transferId}/complete`).set(auth(leyla));
    expect(c.status).toBe(200);
    expect(ctx.mailer.sent).toHaveLength(1);
  });

  it('a mail failure does not fail the transfer and logs a count only', async () => {
    ctx.mailer.failNext = 1;
    const before = ctx.logs.length;
    const { transferId } = await sendTransfer(ctx, leyla, [rauf, kamran]);
    expect(ctx.mailer.sent).toHaveLength(1);
    const logged = ctx.logs.slice(before).join('\n');
    expect(logged).toContain('notification delivery failed for 1 recipient(s)');
    for (const secret of [rauf.email, kamran.email, leyla.email, transferId]) expect(logged).not.toContain(secret);
  });
});

describe('notification message and config', () => {
  it('strips control characters from header values (no header injection)', () => {
    expect(headerSafe('Leyla\r\nBcc: attacker@example.com')).toBe('Leyla Bcc: attacker@example.com');
    const m = newTransferMessage(
      { id: '33333333-3333-4333-8333-333333333333', label: 'internal', expiresAt: new Date('2026-12-12T14:02:00Z'), senderName: 'Evil\r\nBcc: x@y', senderEmail: 'e@seyf.local' },
      'rauf@seyf.local',
      'https://seyf.localhost/',
    );
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.text).toContain('Available until: 2026-12-12 14:02 UTC');
    expect(m.text).toContain('https://seyf.localhost/t/33333333-3333-4333-8333-333333333333');
  });

  const base = {
    DATABASE_URL: 'postgres://u:p@h/db',
    OIDC_ISSUER: 'https://auth/realms/seyf',
    OIDC_JWKS_URL: 'http://kc/certs',
    OIDC_AUDIENCE: 'seyf-api',
    OIDC_AZP: 'seyf-web',
    S3_INTERNAL_ENDPOINT: 'http://store:9000',
    S3_PUBLIC_ENDPOINT: 'https://s3',
    S3_BUCKET: 'b',
    S3_ACCESS_KEY: 'access-key',
    S3_SECRET_KEY: 'secret-key-long',
    APP_ORIGIN: 'https://seyf.localhost',
    WATERMARK_KEY: Buffer.alloc(32, 1).toString('base64'),
    TRANSPARENCY_SIGNING_KEY: Buffer.alloc(32, 2).toString('base64'),
  };

  it('SMTP is off without SMTP_URL, on with smtp:// or smtps://', () => {
    expect(loadConfig(base).smtp).toBeNull();
    expect(loadConfig({ ...base, SMTP_URL: 'smtp://mail:1025' }).smtp).toEqual({ url: 'smtp://mail:1025', from: 'Seyf <no-reply@seyf.localhost>' });
    expect(loadConfig({ ...base, SMTP_URL: 'smtps://u:p@mail:465', MAIL_FROM: 'Bank <seyf@bank.az>' }).smtp?.from).toBe('Bank <seyf@bank.az>');
  });

  it('refuses a non-SMTP URL and a multi-line MAIL_FROM', () => {
    expect(() => loadConfig({ ...base, SMTP_URL: 'http://mail:1025' })).toThrow(/SMTP_URL/);
    expect(() => loadConfig({ ...base, SMTP_URL: 'smtp://mail:1025', MAIL_FROM: 'a\nBcc: b' })).toThrow(/MAIL_FROM/);
  });
});

describe('HTML alternative', () => {
  it('escapes everything, links only https URLs, and loads nothing remote', () => {
    const h = htmlBody('From: Evil <img src=x onerror=alert(1)>\nOpen: https://seyf.localhost/t/abc?x=1&y=2\nhttp://plain.example/');
    expect(h).toContain('Evil &lt;img src=x onerror=alert(1)&gt;<br>');
    expect(h).toContain('<a href="https://seyf.localhost/t/abc?x=1&amp;y=2">https://seyf.localhost/t/abc?x=1&amp;y=2</a>');
    expect(h).not.toContain('<a href="http://plain');
    expect(h).not.toMatch(/<(img|script|link|style|iframe)|<[^>]*\ssrc=|url\(/i);
  });

  it('cannot break out of a link with a quote', () => {
    expect(htmlBody('https://a.example/"onmouseover="x')).toContain('<a href="https://a.example/">https://a.example/</a>&quot;onmouseover=&quot;x');
  });
});
