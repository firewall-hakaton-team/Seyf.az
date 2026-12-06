import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decodeB64Strict } from '../src/platform/b64';
import { ConfigError, loadConfig } from '../src/platform/config';
import { S3ObjectStore } from '../src/platform/object-store';
import { toApiError } from '../src/platform/exception.filter';
import { crockfordBase32, watermarkCode } from '../src/transfers/watermark';

const env = (): NodeJS.ProcessEnv => ({
  PORT: '3000',
  DATABASE_URL: 'postgres://seyf_api:x@postgres:5432/seyf',
  OIDC_ISSUER: 'https://auth.seyf.localhost/realms/seyf',
  OIDC_JWKS_URL: 'http://keycloak:8080/realms/seyf/protocol/openid-connect/certs',
  OIDC_AUDIENCE: 'seyf-api',
  OIDC_AZP: 'seyf-web',
  S3_INTERNAL_ENDPOINT: 'http://store:9000',
  S3_PUBLIC_ENDPOINT: 'https://s3.seyf.localhost',
  S3_BUCKET: 'seyf-objects',
  S3_ACCESS_KEY: 'seyf-access-key',
  S3_SECRET_KEY: 'seyf-secret-key-0123456789',
  APP_ORIGIN: 'https://seyf.localhost',
  WATERMARK_KEY: randomBytes(32).toString('base64'),
  TRANSPARENCY_SIGNING_KEY: randomBytes(32).toString('base64'),
  NODE_ENV: 'production',
});

describe('configuration', () => {
  it('loads a complete environment', () => {
    const c = loadConfig(env());
    expect(c.s3.publicEndpoint).toBe('https://s3.seyf.localhost');
    expect(c.watermarkKey.length).toBe(32);
  });
  it('reads OIDC_AZP as an allow-list of client ids', () => {
    expect(loadConfig(env()).oidc.azp).toEqual(['seyf-web']);
    expect(loadConfig({ ...env(), OIDC_AZP: 'seyf-web, seyf-windows' }).oidc.azp).toEqual(['seyf-web', 'seyf-windows']);
    expect(() => loadConfig({ ...env(), OIDC_AZP: 'seyf-web,' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...env(), OIDC_AZP: 'seyf web' })).toThrow(ConfigError);
  });
  it('refuses to boot with the RustFS default credentials', () => {
    expect(() => loadConfig({ ...env(), S3_ACCESS_KEY: 'rustfsadmin' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...env(), S3_SECRET_KEY: 'rustfsadmin' })).toThrow(ConfigError);
  });
  it('refuses to boot when any required variable is missing or empty', () => {
    for (const k of Object.keys(env()).filter((k) => k !== 'PORT' && k !== 'NODE_ENV')) {
      const e = env();
      delete e[k];
      expect(() => loadConfig(e), k).toThrow(ConfigError);
      expect(() => loadConfig({ ...env(), [k]: '  ' }), k).toThrow(ConfigError);
    }
  });
  it('requires a watermark key of at least 32 bytes', () => {
    expect(() => loadConfig({ ...env(), WATERMARK_KEY: randomBytes(16).toString('base64') })).toThrow(ConfigError);
  });
});

describe('presigned URLs (plan section 3, tested configuration)', () => {
  const store = new S3ObjectStore(loadConfig(env()));
  it('PUT: public endpoint, path style, 300 s, content-type/content-length/if-none-match signed, no checksum', async () => {
    const url = new URL(await store.presignPut('0b7e8a53-4c3c-4c62-9a0c-3d3b8a1f2a10', 1234));
    expect(url.origin).toBe('https://s3.seyf.localhost');
    expect(url.pathname).toBe('/seyf-objects/0b7e8a53-4c3c-4c62-9a0c-3d3b8a1f2a10');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host;if-none-match');
    expect(url.searchParams.has('x-amz-checksum-crc32')).toBe(false);
    expect(url.searchParams.has('x-amz-sdk-checksum-algorithm')).toBe(false);
    // the bound headers are NOT hoisted into the query string
    expect(url.searchParams.has('Content-Length')).toBe(false);
    expect(url.searchParams.has('If-None-Match')).toBe(false);
  });
  it('GET: 90 s', async () => {
    const url = new URL(await store.presignGet('0b7e8a53-4c3c-4c62-9a0c-3d3b8a1f2a10'));
    expect(url.origin).toBe('https://s3.seyf.localhost');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('90');
  });
});

describe('strict base64', () => {
  it('accepts only canonical, padded, standard base64', () => {
    expect(decodeB64Strict('AAEC')?.equals(Buffer.from([0, 1, 2]))).toBe(true);
    expect(decodeB64Strict('AAE=')).not.toBeNull();
    for (const bad of ['AAE', 'AAE==', 'AA E=', 'AAE=\n', '-_8=', 'AAF=', null, 5, 'A===']) {
      expect(decodeB64Strict(bad), String(bad)).toBeNull();
    }
  });
});

describe('watermark codes', () => {
  it('Crockford base32, 16 characters, deterministic per open sequence', () => {
    expect(crockfordBase32(Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff]))).toBe('ZZZZZZZZ');
    expect(crockfordBase32(Buffer.alloc(5))).toBe('00000000');
    const k = randomBytes(32);
    const a = watermarkCode(k, '0b7e8a53-4c3c-4c62-9a0c-3d3b8a1f2a10', '1b7e8a53-4c3c-4c62-9a0c-3d3b8a1f2a10', 1);
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{16}$/);
    expect(watermarkCode(k, '0b7e8a53-4c3c-4c62-9a0c-3d3b8a1f2a10', '1b7e8a53-4c3c-4c62-9a0c-3d3b8a1f2a10', 1)).toBe(a);
    expect(watermarkCode(k, '0b7e8a53-4c3c-4c62-9a0c-3d3b8a1f2a10', '1b7e8a53-4c3c-4c62-9a0c-3d3b8a1f2a10', 2)).not.toBe(a);
  });
});

describe('error mapping', () => {
  it('unknown errors become INTERNAL with no detail', () => {
    expect(toApiError(new Error('SELECT secret FROM x'))).toEqual({ status: 500, body: { error: 'INTERNAL' } });
    expect(toApiError({ code: '23505', detail: 'Key (id)=(x) already exists' })).toEqual({ status: 500, body: { error: 'INTERNAL' } });
  });
});
