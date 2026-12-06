import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auth, createTestApp, dbDigest, makeUser, type TestCtx } from './helpers';

/** The only routes that may answer without a token, with the status they give to a random id and an empty body.
 *  The guest routes are public by design (crypto-spec section 10): an unknown link is 404, a missing proof is 400,
 *  and GET/HEAD on /open are 405. None of them changes the database. */
const PUBLIC_ALLOWLIST = new Map<string, number>([
  ['GET /api/healthz', 200],
  ['GET /api/guest/:linkId', 404],
  ['POST /api/guest/:linkId/open', 400],
  ['GET /api/guest/:linkId/open', 405],
  ['HEAD /api/guest/:linkId/open', 405],
  // File-request links (crypto-spec section 14): unknown link 404, missing body 400, scanners 405.
  ['GET /api/request/:id', 404],
  ['POST /api/request/:id/email', 400],
  ['POST /api/request/:id/verify', 400],
  ['POST /api/request/:id/uploads', 400],
  ['POST /api/request/:id/uploads/:transferId/complete', 400],
  ['GET /api/request/:id/email', 405],
  ['HEAD /api/request/:id/email', 405],
  // Leak canary (crypto-spec section 16): 200 and an empty body for every token, known or not.
  ['GET /api/canary/:token', 200],
  ['HEAD /api/canary/:token', 200],
  ['GET /api/canary', 200],
  ['HEAD /api/canary', 200],
]);

/** Every route the frozen contract defines (plus 405 handlers on /open and the 404 catch-all). */
const CONTRACT_ROUTES = [
  'GET /api/healthz',
  'GET /api/me',
  'POST /api/keys',
  'GET /api/keys/me',
  'GET /api/users',
  'GET /api/users/:userId/key',
  'POST /api/admin/keys/:userId/reset',
  'GET /api/admin/overview',
  'DELETE /api/admin/transfers/:id',
  'POST /api/transfers',
  'GET /api/transfers/inbox',
  'GET /api/transfers/sent',
  'GET /api/transfers/:id',
  'POST /api/transfers/:id/complete',
  'POST /api/transfers/:id/upload-url',
  'POST /api/transfers/:id/open',
  'GET /api/transfers/:id/open',
  'HEAD /api/transfers/:id/open',
  'POST /api/transfers/:id/download-url',
  'DELETE /api/transfers/:id',
  'DELETE /api/transfers/:id/recipients/:userId',
  'DELETE /api/transfers/:id/guests/:linkId',
  'GET /api/guest/:linkId',
  'POST /api/guest/:linkId/open',
  'GET /api/guest/:linkId/open',
  'HEAD /api/guest/:linkId/open',
  'POST /api/requests',
  'GET /api/requests',
  'DELETE /api/requests/:id',
  'GET /api/request/:id',
  'POST /api/request/:id/email',
  'POST /api/request/:id/verify',
  'POST /api/request/:id/uploads',
  'POST /api/request/:id/uploads/:transferId/complete',
  'GET /api/request/:id/email',
  'HEAD /api/request/:id/email',
  'POST /api/transfers/:id/events',
  'POST /api/transfers/:id/receipt',
  'GET /api/transfers/:id/receipts',
  'POST /api/transfers/:id/canary',
  'POST /api/transfers/:id/sandbox',
  'GET /api/transfers/:id/sandbox/:submissionId',
  'GET /api/canary/:token',
  'HEAD /api/canary/:token',
  'OPTIONS /api/canary/:token',
  'PROPFIND /api/canary/:token',
  'GET /api/canary',
  'HEAD /api/canary',
  'OPTIONS /api/canary',
  'PROPFIND /api/canary',
  'GET /api/approvals',
  'POST /api/approvals/:id/approve',
  'POST /api/approvals/:id/reject',
  'PUT /api/recovery/guardians',
  'GET /api/recovery/guardians',
  'DELETE /api/recovery/guardians',
  'POST /api/recovery/requests',
  'GET /api/recovery/requests/mine',
  'GET /api/recovery/requests/pending',
  'DELETE /api/recovery/requests/:requestId',
  'POST /api/recovery/requests/:requestId/approve',
  'POST /api/recovery/requests/:requestId/refuse',
  'GET /api/recovery/requests/:requestId/shares',
  'GET /api/audit',
  'GET /api/audit/verify',
  'GET /api/audit/head',
  'GET /api/audit/anchors',
  'POST /api/audit/anchors',
  'GET /api/transparency',
  'GET /api/watermark/:code',
  'POST /api/storage',
  'GET /api/storage',
  'POST /api/storage/move-many',
  'POST /api/storage/delete-many',
  'POST /api/storage/stats',
  'POST /api/storage/search',
  'GET /api/storage/:id/metadata',
  'GET /api/storage/:nameHash/name-hash',
  'POST /api/storage/:id',
  'GET /api/storage/:id',
  'PUT /api/storage/:id',
  'DELETE /api/storage/:id',
];

interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
}

function registeredRoutes(ctx: TestCtx): { method: string; path: string }[] {
  const express = ctx.app.getHttpAdapter().getInstance() as { router: { stack: Layer[] } };
  const out: { method: string; path: string }[] = [];
  for (const layer of express.router.stack) {
    if (!layer.route) continue;
    for (const [m, on] of Object.entries(layer.route.methods)) {
      if (on && m !== '_all') out.push({ method: m.toUpperCase(), path: layer.route.path });
      if (on && m === '_all') out.push({ method: 'ALL', path: layer.route.path });
    }
  }
  return out;
}

const fill = (p: string) =>
  p
    .replace(/:code/g, 'ABCDEFGHJK')
    .replace(/:[A-Za-z]+/g, () => randomUUID())
    .replace(/\{\*path\}/g, 'anything/at/all');

describe('route walk (A1, A14)', () => {
  let ctx: TestCtx;
  beforeAll(async () => {
    ctx = await createTestApp();
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('registers exactly the contract routes plus the catch-all, catch-all last', () => {
    const routes = registeredRoutes(ctx);
    const isFallback = (p: string) => p === '/api' || p.includes('{*path}');
    const names = routes.filter((r) => !isFallback(r.path)).map((r) => `${r.method} ${r.path}`);
    expect(new Set(names)).toEqual(new Set(CONTRACT_ROUTES));
    // The catch-all routes come after every real route.
    const firstFallback = routes.findIndex((r) => isFallback(r.path));
    expect(routes.slice(firstFallback).every((r) => isFallback(r.path))).toBe(true);
  });

  it('every route except the public allowlist returns 401 without a token, and changes nothing', async () => {
    const before = await dbDigest(ctx);
    const walk = registeredRoutes(ctx).filter(
      (r) => ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(r.method) || r.method === 'ALL',
    );
    expect(walk.length).toBeGreaterThan(CONTRACT_ROUTES.length);
    for (const r of walk) {
      const methods = r.method === 'ALL' ? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] : [r.method];
      for (const m of methods) {
        if (m === 'OPTIONS') continue;
        const name = `${m} ${r.path}`;
        const res = await request(ctx.http)[m.toLowerCase() as 'get'](fill(r.path)).send(m === 'GET' || m === 'HEAD' ? undefined : {});
        if (PUBLIC_ALLOWLIST.has(name)) {
          expect(res.status, name).toBe(PUBLIC_ALLOWLIST.get(name));
        } else {
          expect(res.status, name).toBe(401);
          if (m !== 'HEAD') expect(res.body, name).toEqual({ error: 'UNAUTHENTICATED' });
          expect(res.headers['x-seyf-audit-head'], name).toBeUndefined();
        }
        expect(res.headers['cache-control'], name).toBe('no-store');
      }
    }
    expect(await dbDigest(ctx)).toEqual(before);
  });

  it('suffixes, trailing slashes, case and unknown paths are 401 without a token', async () => {
    const id = randomUUID();
    const paths = [
      `/api/transfers/${id}/open.json`,
      `/api/transfers/${id}/open/`,
      `/api/transfers/${id}/open;x=1`,
      `/api/transfers/${id}/open%2Ejson`,
      `/api/transfers/${id}.json`,
      `/api/transfers/${id}/`,
      '/api/me/',
      '/API/me',
      '/api/me.json',
      '/api/healthz/../me',
      '/api/audit/verify/',
      '/api/nope',
      '/api',
      '/api/',
    ];
    for (const p of paths) {
      for (const m of ['get', 'post'] as const) {
        const res = await request(ctx.http)[m](p);
        expect(res.status, `${m} ${p}`).toBe(401);
      }
    }
  });

  it('rejects malformed authorization headers', async () => {
    const u = makeUser(ctx, 'walker');
    const bad = ['', 'Bearer', 'Bearer ', `Basic ${u.token}`, `bearer ${u.token}`, `Bearer ${u.token} x`, `Bearer garbage`, `Bearer ${u.token}x`];
    for (const h of bad) {
      const res = await request(ctx.http).get('/api/me').set('Authorization', h);
      expect(res.status, h).toBe(401);
    }
    const ok = await request(ctx.http).get('/api/me').set(auth(u));
    expect(ok.status).toBe(200);
  });

  it('a signed-in caller gets 404 for unknown paths and suffix variants', async () => {
    const u = makeUser(ctx, 'walker2');
    const id = randomUUID();
    for (const p of [`/api/transfers/${id}/open.json`, '/api/nope', `/api/transfers/${id}.json`]) {
      const res = await request(ctx.http).post(p).set(auth(u));
      expect(res.status, p).toBe(404);
      expect(res.body).toEqual({ error: 'NOT_FOUND' });
    }
  });

  it('healthz is public, sets no-store and no audit header', async () => {
    const res = await request(ctx.http).get('/api/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-seyf-audit-head']).toBeUndefined();
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('does not answer CORS preflights', async () => {
    const res = await request(ctx.http)
      .options('/api/me')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'GET');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});
