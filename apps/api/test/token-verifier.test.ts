import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRemoteJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JoseTokenVerifier } from '../src/identity/token-verifier';

const ISSUER = 'https://auth.seyf.localhost/realms/seyf';

describe('JoseTokenVerifier against a local JWKS (A9)', () => {
  let server: Server;
  let verifier: JoseTokenVerifier;
  let privateKey: CryptoKey;
  let otherKey: CryptoKey;
  const kid = 'test-kid';
  const sub = randomUUID();

  beforeAll(async () => {
    const kp = await generateKeyPair('RS256', { extractable: true });
    privateKey = kp.privateKey;
    otherKey = (await generateKeyPair('RS256')).privateKey;
    const jwk = { ...(await exportJWK(kp.publicKey)), kid, alg: 'RS256', use: 'sig' };
    server = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ keys: [jwk] }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    verifier = new JoseTokenVerifier({
      issuer: ISSUER,
      audience: 'seyf-api',
      azp: ['seyf-web', 'seyf-windows'],
      jwks: createRemoteJWKSet(new URL(`http://127.0.0.1:${port}/certs`)),
    });
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const good: JWTPayload = {
    iss: ISSUER,
    aud: ['seyf-api', 'account'],
    azp: 'seyf-web',
    sub,
    typ: 'Bearer',
    email: 'leyla@seyf.local',
    name: 'Leyla',
    realm_access: { roles: ['seyf-auditor', 7, 'default-roles-seyf'] },
  };

  async function sign(payload: JWTPayload, opts: { key?: CryptoKey; exp?: string | number; iat?: number } = {}) {
    let j = new SignJWT(payload).setProtectedHeader({ alg: 'RS256', kid, typ: 'JWT' });
    j = opts.iat !== undefined ? j.setIssuedAt(opts.iat) : j.setIssuedAt();
    j = j.setExpirationTime(opts.exp ?? '5m');
    return j.sign(opts.key ?? privateKey);
  }

  it('accepts a valid access token and reads roles only from realm_access.roles', async () => {
    const c = await verifier.verify(await sign(good));
    expect(c).toEqual({ sub, email: 'leyla@seyf.local', displayName: 'Leyla', roles: ['seyf-auditor', 'default-roles-seyf'] });
  });

  it('ignores roles outside realm_access', async () => {
    const c = await verifier.verify(
      await sign({ ...good, realm_access: undefined, roles: ['seyf-admin'], resource_access: { 'seyf-web': { roles: ['seyf-admin'] } } }),
    );
    expect(c.roles).toEqual([]);
  });

  const rejects = async (token: string) => {
    await expect(verifier.verify(token)).rejects.toThrow();
  };

  it('rejects a wrong issuer', async () => rejects(await sign({ ...good, iss: 'https://auth.seyf.localhost/realms/other' })));
  it('rejects an issuer that differs only by a trailing slash', async () => rejects(await sign({ ...good, iss: ISSUER + '/' })));
  it('rejects a wrong audience', async () => rejects(await sign({ ...good, aud: 'account' })));
  it('accepts the desktop client (seyf-windows) from the allow-list', async () => {
    expect((await verifier.verify(await sign({ ...good, azp: 'seyf-windows' }))).sub).toBe(sub);
  });
  it('rejects a wrong azp (token from a second client)', async () => rejects(await sign({ ...good, azp: 'other-client' })));
  it('rejects a missing azp', async () => rejects(await sign({ ...good, azp: undefined })));
  it('rejects an expired token', async () => {
    const now = Math.floor(Date.now() / 1000);
    await rejects(await sign(good, { iat: now - 600, exp: now - 60 }));
  });
  it('rejects alg: none', async () => {
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    await rejects(`${enc({ alg: 'none', typ: 'JWT' })}.${enc({ ...good, iat: now, exp: now + 300 })}.`);
  });
  it('rejects an HS256 token (algorithm confusion)', async () => {
    const secret = new TextEncoder().encode('x'.repeat(64));
    const t = await new SignJWT(good).setProtectedHeader({ alg: 'HS256', kid }).setIssuedAt().setExpirationTime('5m').sign(secret);
    await rejects(t);
  });
  it('rejects an ID token used as a bearer token', async () => {
    // Keycloak ID token: aud = client id, typ = ID
    await rejects(await sign({ ...good, aud: 'seyf-web', typ: 'ID' }));
    // even if an audience mapper leaked seyf-api into it, typ still rejects it
    await rejects(await sign({ ...good, typ: 'ID' }));
  });
  it('rejects a token signed by an unknown key', async () => rejects(await sign(good, { key: otherKey })));
  it('rejects a token without sub or with a non-UUID sub', async () => {
    await rejects(await sign({ ...good, sub: undefined }));
    await rejects(await sign({ ...good, sub: 'service-account-x' }));
  });
  it('rejects a tampered payload', async () => {
    const t = await sign(good);
    const [h, , s] = t.split('.');
    const p = Buffer.from(JSON.stringify({ ...good, sub: randomUUID(), exp: Math.floor(Date.now() / 1000) + 300 })).toString('base64url');
    await rejects(`${h}.${p}.${s}`);
  });
});
