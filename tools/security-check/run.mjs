#!/usr/bin/env node
// Seyf security self-check. Exits non-zero on any failure.
//   node tools/security-check/run.mjs            (stack must be up)
//   node tools/security-check/run.mjs --static   (only the checks that need no running stack)
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, ORIGINS, BUCKET, readEnv, compose, psql, request, s3Client, reporter } from '../lib/common.mjs';
import { publicRouteChecks } from './public-routes.mjs';

const staticOnly = process.argv.includes('--static');
const r = reporter('Seyf security self-check' + (staticOnly ? ' (static)' : ''));

const guard = async (name, fn) => {
  try { await fn(); } catch (e) { r.fail(`${name}: ${e.message}`); }
};

/* ------------------------------------------------------------ static */
r.section('Secrets and configuration files');
await guard('.env', async () => {
  const path = join(ROOT, '.env');
  if (process.platform === 'win32') {
    r.skip('.env has mode 600 (no POSIX modes on NTFS)');
  } else {
    const mode = statSync(path).mode & 0o777;
    r.check(mode === 0o600, '.env has mode 600', mode.toString(8));
  }
  const env = readEnv();
  const expected = readFileSync(join(ROOT, '.env.example'), 'utf8')
    .split('\n').map((l) => /^([A-Z][A-Z0-9_]*)=/.exec(l)?.[1]).filter(Boolean);
  const missing = expected.filter((k) => !env[k]);
  r.check(missing.length === 0, 'every variable in .env.example has a value in .env', missing.join(', '));
  const banned = new Set(['', 'admin', 'administrator', 'password', 'changeme', 'change-me', 'secret', 'postgres',
    'keycloak', 'rustfsadmin', 'minioadmin', 'minio', 'root', 'test', 'demo', 'seyf', '123456', 'letmein']);
  const weak = Object.entries(env).filter(([k, v]) => banned.has(v.toLowerCase())
    || (k !== 'KC_BOOTSTRAP_ADMIN_USERNAME' && k !== 'S3_ACCESS_KEY' && v.length < 16));
  r.check(weak.length === 0, 'no default or short credentials in .env', weak.map(([k]) => k).join(', '));
  r.check(!/^(admin|root|keycloak)$/i.test(env.KC_BOOTSTRAP_ADMIN_USERNAME || ''),
    'Keycloak bootstrap admin is not a guessable name');
  r.check(env.S3_ACCESS_KEY !== 'rustfsadmin' && env.S3_SECRET_KEY !== 'rustfsadmin', 'store credentials are not rustfsadmin');
});
await guard('git', async () => {
  const g = spawnSync('git', ['-C', ROOT, 'ls-files', '--', '.env', 'infra/data'], { encoding: 'utf8' });
  r.check(g.status === 0 && g.stdout.trim() === '', '.env and infra/data are not tracked by git', g.stdout.trim());
});
await guard('realm file', async () => {
  const text = readFileSync(join(ROOT, 'infra/keycloak/realm-seyf.json'), 'utf8');
  const count = text.split('\n').filter((l) => /"privateKey"|"secret"|"credentials"/.test(l)).length;
  r.check(count === 0, `realm file grep "privateKey|secret|credentials" count is 0`, String(count));
  const realm = JSON.parse(text);
  r.check(!('users' in realm), 'realm file contains no users');
  const web = realm.clients.find((c) => c.clientId === 'seyf-web');
  r.check(web && web.publicClient === true && web.directAccessGrantsEnabled === false && web.implicitFlowEnabled === false
    && web.fullScopeAllowed === false && web.attributes['pkce.code.challenge.method'] === 'S256',
  'seyf-web: public, code flow only, PKCE S256, fullScopeAllowed false');
  r.check(web?.protocolMappers?.some((m) => m.protocolMapper === 'oidc-audience-mapper'
    && m.config['included.custom.audience'] === 'seyf-api'), 'seyf-web has the seyf-api audience mapper');
});
await guard('compose', async () => {
  const c = compose(['config', '--format', 'json']);
  if (c.status !== 0) throw new Error(c.stderr.trim().split('\n').pop());
  const cfg = JSON.parse(c.stdout.toString());
  const published = [];
  for (const [name, svc] of Object.entries(cfg.services)) {
    for (const p of svc.ports || []) published.push(`${name}:${p.host_ip || '0.0.0.0'}:${p.published}`);
    r.check(svc.read_only === true && (svc.cap_drop || []).includes('ALL')
      && (svc.security_opt || []).includes('no-new-privileges:true'),
    `${name}: read_only, cap_drop ALL, no-new-privileges`);
    r.check(!(svc.cap_add && svc.cap_add.length), `${name}: no added capabilities`, String(svc.cap_add));
    const nets = Object.keys(svc.networks || {});
    r.check(name === 'caddy' ? nets.sort().join() === 'edge,internal' : nets.join() === 'internal',
      `${name}: networks ${nets.join(',')}`);
  }
  r.check(published.sort().join(' ') === 'caddy:127.0.0.1:443 caddy:127.0.0.1:80',
    'only caddy publishes, on 127.0.0.1:443 and 127.0.0.1:80', published.join(' '));
  r.check(cfg.networks?.internal?.internal === true, 'network "internal" has internal: true');
});

if (staticOnly) r.done();

/* ------------------------------------------------------------ API route walk */
r.section('API route walk without a token (https://seyf.localhost/api)');
const id = randomUUID();
const uid = randomUUID();
const PROTECTED = [
  ['GET', '/api/me'],
  ['POST', '/api/keys'],
  ['GET', '/api/keys/me'],
  ['GET', '/api/users?search=abc'],
  ['GET', `/api/users/${uid}/key`],
  ['POST', `/api/admin/keys/${uid}/reset`],
  ['POST', '/api/transfers'],
  ['GET', '/api/transfers/inbox'],
  ['GET', '/api/transfers/sent'],
  ['GET', `/api/transfers/${id}`],
  ['POST', `/api/transfers/${id}/complete`],
  ['POST', `/api/transfers/${id}/open`],
  ['POST', `/api/transfers/${id}/download-url`],
  ['DELETE', `/api/transfers/${id}/recipients/${uid}`],
  ['POST', `/api/transfers/${id}/events`],
  ['GET', '/api/audit'],
  ['GET', '/api/audit/verify'],
  ['GET', '/api/audit/head?seq=1'],
  ['GET', '/api/watermark/ABCDEFGH'],
];
const json = { 'content-type': 'application/json' };
await guard('route walk', async () => {
  const h = await request(`${ORIGINS.app}/api/healthz`);
  r.check(h.status === 200, 'GET /api/healthz is 200 (public)', String(h.status));
  r.check(String(h.headers['cache-control']).includes('no-store'), '/api responses carry Cache-Control: no-store',
    String(h.headers['cache-control']));
  for (const [method, path] of PROTECTED) {
    const res = await request(`${ORIGINS.app}${path}`, { method, headers: json, body: method === 'GET' ? undefined : '{}' });
    r.check(res.status === 401, `${method} ${path.replace(id, ':id').replace(uid, ':userId')} -> 401`, String(res.status));
  }
  // Forged tokens are refused the same way
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: 'https://auth.seyf.localhost/realms/seyf', aud: 'seyf-api', azp: 'seyf-web', sub: uid, iat: now, exp: now + 300 };
  const forged = {
    'alg none': `${b64u({ alg: 'none', typ: 'JWT' })}.${b64u(claims)}.`,
    'garbage': 'x.y.z',
    'HS256 self-signed': `${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u(claims)}.${Buffer.alloc(32).toString('base64url')}`,
  };
  for (const [name, tok] of Object.entries(forged)) {
    const res = await request(`${ORIGINS.app}/api/me`, { headers: { authorization: `Bearer ${tok}` } });
    r.check(res.status === 401, `GET /api/me with a ${name} token -> 401`, String(res.status));
  }
  for (const method of ['GET', 'HEAD']) {
    const res = await request(`${ORIGINS.app}/api/transfers/${id}/open`, { method });
    r.check(res.status === 405 || res.status === 401, `${method} /api/transfers/:id/open -> 405 or 401`, String(res.status));
  }
  for (const path of ['/api/admin/xray', '/api/demo', '/api/demo-mode', '/api/debug', '/api/tamper', '/api/dev', '/api/swagger', '/api/docs', '/api/docs-json', '/api/openapi.json']) {
    const res = await request(`${ORIGINS.app}${path}`);
    r.check(res.status === 401 || res.status === 404, `no demo/debug route at ${path}`, String(res.status));
  }
});

/* ------------------------------------------------------------ headers */
r.section('Response headers on the four origins and the demo mail UI');
const TARGETS = [
  ['app /', `${ORIGINS.app}/`],
  ['app /api/healthz', `${ORIGINS.app}/api/healthz`],
  ['store /', `${ORIGINS.store}/`],
  ['auth discovery', `${ORIGINS.auth}/realms/seyf/.well-known/openid-configuration`],
  ['auth 404', `${ORIGINS.auth}/admin/`],
  ['viewer /', `${ORIGINS.view}/`],
  ['mail / (no credentials)', `${ORIGINS.mail}/`],
];
for (const [name, url] of TARGETS) {
  await guard(name, async () => {
    const res = await request(url);
    const h = res.headers;
    const hsts = /max-age=(\d+)/.exec(h['strict-transport-security'] || '');
    const csp = String(h['content-security-policy'] || '');
    const problems = [];
    if (!hsts || Number(hsts[1]) < 31536000) problems.push('HSTS');
    if (h['x-content-type-options'] !== 'nosniff') problems.push('nosniff');
    if (!csp) problems.push('CSP');
    if (!h['x-frame-options'] && !/frame-ancestors/.test(csp)) problems.push('frame policy');
    if (!h['referrer-policy']) problems.push('Referrer-Policy');
    if (h.server) problems.push(`Server: ${h.server}`);
    if (h['x-powered-by']) problems.push(`X-Powered-By: ${h['x-powered-by']}`);
    if (h.via) problems.push(`Via: ${h.via}`);
    r.check(problems.length === 0, `${name} (${res.status}): HSTS, nosniff, CSP, frame and referrer policy, no banner`, `missing/bad: ${problems.join(', ')}`);
    if (name === 'app /') {
      r.check(/script-src 'self' 'wasm-unsafe-eval';/.test(csp) && !/unsafe-inline|unsafe-eval'/.test(csp.replace("'wasm-unsafe-eval'", '')),
        "app CSP: script-src 'self' 'wasm-unsafe-eval', no unsafe-inline/unsafe-eval");
      r.check(/frame-ancestors 'none'/.test(csp) && /require-trusted-types-for 'script'/.test(csp), 'app CSP: frame-ancestors none, Trusted Types required');
    }
    if (name === 'viewer /') {
      r.check(/(^|;\s*)sandbox allow-scripts(;|$)/.test(csp) && /connect-src 'none'/.test(csp) && /frame-ancestors https:\/\/seyf\.localhost/.test(csp),
        "viewer CSP: sandbox allow-scripts, connect-src 'none', framed only by the app");
      r.check(h['access-control-allow-origin'] === '*', 'viewer assets: Access-Control-Allow-Origin: *');
    }
    if (name === 'store /') {
      r.check(h['content-type'] === 'application/octet-stream' && h['content-disposition'] === 'attachment'
        && /^sandbox/.test(csp), 'store: forced octet-stream, attachment, CSP sandbox', `${h['content-type']} | ${h['content-disposition']} | ${csp}`);
    }
    if (name === 'mail / (no credentials)') {
      r.check(res.status === 401, 'mail catcher UI asks for credentials', `HTTP ${res.status}`);
    }
    if (name === 'auth discovery') {
      const issuer = res.status === 200 ? JSON.parse(res.body.toString()).issuer : `HTTP ${res.status}`;
      r.check(issuer === 'https://auth.seyf.localhost/realms/seyf', 'discovery issuer is https://auth.seyf.localhost/realms/seyf', issuer);
    }
  });
}
await guard('http redirect', async () => {
  const res = await new Promise((ok, ko) => {
    http.get({ host: '127.0.0.1', port: 80, path: '/', headers: { host: 'seyf.localhost' } }, (x) => { x.resume(); ok(x); }).on('error', ko);
  });
  r.check([301, 302, 307, 308].includes(res.statusCode) && String(res.headers.location).startsWith('https://seyf.localhost'),
    'port 80 only redirects to https', `${res.statusCode} ${res.headers.location}`);
});

/* ------------------------------------------------------------ Keycloak exposure */
r.section('Keycloak through the proxy');
await guard('keycloak paths', async () => {
  for (const path of ['/admin/', '/admin/master/console/', '/admin/realms/seyf/users', '/realms/master/.well-known/openid-configuration',
    '/realms/master/protocol/openid-connect/token', '/metrics', '/health', '/health/ready', '/realms/seyf/../master/.well-known/openid-configuration',
    '/realms/seyf/%2e%2e/master/.well-known/openid-configuration', '/resources/../admin/']) {
    const res = await request(`${ORIGINS.auth}${path}`);
    const leaks = /realms\/master|"status"\s*:\s*"UP"|keycloak-admin|jvm_/.test(res.body.toString());
    r.check(res.status >= 400 && !leaks, `auth ${path} is not served`, `${res.status}${leaks ? ', body leaks' : ''}`);
  }
  const ok = await request(`${ORIGINS.auth}/realms/seyf/protocol/openid-connect/certs`);
  r.check(ok.status === 200, 'auth /realms/seyf/.../certs is served (sanity)', String(ok.status));
});

/* ------------------------------------------------------------ store */
r.section('Object store');
await guard('store', async () => {
  const probeKey = `security-check/${randomUUID()}`;
  const list = await request(`${ORIGINS.store}/${BUCKET}?list-type=2`);
  r.check(list.status === 403, 'unsigned LIST is refused', String(list.status));
  const put = await request(`${ORIGINS.store}/${BUCKET}/${probeKey}`, { method: 'PUT', body: 'probe', headers: { 'content-type': 'application/octet-stream' } });
  r.check(put.status === 403, 'unsigned PUT is refused', String(put.status));
  const get = await request(`${ORIGINS.store}/${BUCKET}/${probeKey}`);
  r.check(get.status === 403 || get.status === 404, 'unsigned GET is refused', String(get.status));
  const anon = await request(`${ORIGINS.store}/`);
  r.check(anon.status === 403, 'unsigned ListBuckets is refused', String(anon.status));

  const { ListBucketsCommand, GetBucketVersioningCommand, HeadObjectCommand, GetObjectLockConfigurationCommand } = await import('@aws-sdk/client-s3');
  for (const [ak, sk] of [['rustfsadmin', 'rustfsadmin'], ['minioadmin', 'minioadmin']]) {
    const s3bad = await s3Client({ accessKeyId: ak, secretAccessKey: sk });
    let accepted = true;
    try { await s3bad.send(new ListBucketsCommand({})); } catch { accepted = false; }
    r.check(!accepted, `store refuses ${ak}/${sk}`);
  }
  const s3 = await s3Client();
  const buckets = (await s3.send(new ListBucketsCommand({}))).Buckets?.map((b) => b.Name) || [];
  if (!buckets.includes(BUCKET)) {
    r.fail(`bucket ${BUCKET} does not exist yet (the API creates it at boot)`);
  } else {
    const v = await s3.send(new GetBucketVersioningCommand({ Bucket: BUCKET }));
    r.check(v.Status !== 'Enabled' && v.Status !== 'Suspended', `bucket ${BUCKET}: versioning never enabled`, String(v.Status));
    let lock = false;
    try { lock = !!(await s3.send(new GetObjectLockConfigurationCommand({ Bucket: BUCKET }))).ObjectLockConfiguration; } catch { lock = false; }
    r.check(!lock, `bucket ${BUCKET}: no object lock (deletion must work)`);
    let leaked = true;
    try { await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: probeKey })); } catch { leaked = false; }
    r.check(!leaked, 'the unsigned PUT stored nothing');
  }
});

/* ------------------------------------------------------------ database */
r.section('Database roles');
await guard('db', async () => {
  const exists = psql("SELECT to_regclass('public.audit_event') IS NOT NULL;");
  if (!exists.ok) throw new Error(exists.err);
  if (exists.out !== 't') { r.fail('table audit_event does not exist (migrations not applied?)'); return; }
  for (const stmt of ['UPDATE audit_event SET detail = detail WHERE false', 'DELETE FROM audit_event WHERE false', 'TRUNCATE audit_event']) {
    const res = psql(`BEGIN;\n${stmt};\nROLLBACK;\n`, { user: 'seyf_api' });
    r.check(!res.ok && /permission denied/.test(res.err), `seyf_api cannot: ${stmt.split(' ').slice(0, 2).join(' ')}`, res.ok ? 'statement succeeded' : res.err);
  }
  const owner = psql("SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'audit_event';");
  r.check(owner.out === 'seyf_owner', 'audit_event is owned by seyf_owner', owner.out);
  const notOwner = psql("SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tableowner = 'seyf_api';");
  r.check(notOwner.out === '0', 'seyf_api owns no tables', notOwner.out);
  const trig = psql("SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.audit_event'::regclass AND NOT tgisinternal AND tgenabled <> 'D';");
  r.check(Number(trig.out) >= 1, 'audit_event has an enabled trigger refusing UPDATE/DELETE', trig.out);
  const su = psql("SELECT string_agg(rolname, ',') FROM pg_roles WHERE rolname IN ('seyf_api','seyf_owner','keycloak') AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls);");
  r.check(su.out === '', 'application roles have no superuser/createrole/createdb/bypassrls', su.out);
});

/* ------------------------------------------------------- public routes */
await publicRouteChecks(r, guard);

r.done();
