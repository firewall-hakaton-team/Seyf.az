// Shared helpers for the operator tools: .env, docker compose, Caddy's local CA,
// HTTPS to the *.seyf.localhost origins, and an S3 client with operator
// credentials that reaches the store through Caddy (the store has no host port).
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import https from 'node:https';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const ORIGINS = {
  app: 'https://seyf.localhost',
  store: 'https://s3.seyf.localhost',
  auth: 'https://auth.seyf.localhost',
  view: 'https://view.seyf.localhost',
  mail: 'https://mail.seyf.localhost',
};
export const BUCKET = process.env.S3_BUCKET || 'seyf-objects';

/** Parse .env without evaluating anything. */
export function readEnv(path = join(ROOT, '.env')) {
  if (!existsSync(path)) throw new Error(`${path} not found: run infra/scripts/gen-env.sh`);
  const env = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

/** docker compose <args>; returns { status, stdout (Buffer), stderr (string) }. */
export function compose(args, { input, maxBuffer = 1 << 30 } = {}) {
  const r = spawnSync('docker', ['compose', '--project-directory', ROOT, ...args], {
    input,
    maxBuffer,
    cwd: ROOT,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr.toString() };
}

/** psql inside the postgres container over the local socket. SQL goes on stdin. */
export const DB = process.env.SEYF_DB || 'seyf';
export function psql(sql, { user = 'postgres', db = DB, vars = {} } = {}) {
  const args = ['exec', '-T', 'postgres', 'psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', db];
  for (const [k, v] of Object.entries(vars)) args.push('-v', `${k}=${v}`);
  const r = compose(args, { input: sql });
  return { ok: r.status === 0, out: r.stdout.toString().trim(), err: r.stderr.trim() };
}

let caCache;
/** Caddy's local root CA (PEM); cached in infra/data/caddy-local-root.crt. */
export function caddyCA() {
  if (caCache) return caCache;
  const file = join(ROOT, 'infra/data/caddy-local-root.crt');
  const r = compose(['exec', '-T', 'caddy', 'cat', '/data/caddy/pki/authorities/local/root.crt']);
  if (r.status === 0 && r.stdout.length > 0) {
    caCache = r.stdout.toString();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, caCache);
  } else if (existsSync(file)) {
    caCache = readFileSync(file, 'utf8');
  } else {
    throw new Error('cannot read Caddy local CA: is the caddy container running?');
  }
  return caCache;
}

// *.localhost always resolves to IPv4 loopback here (Caddy publishes 127.0.0.1 only).
function lookup(hostname, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    return options && options.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4);
  }
  return cb(new Error(`refusing to resolve ${hostname}: tools talk to *.localhost only`));
}

let agentCache;
export function httpsAgent() {
  if (!agentCache) agentCache = new https.Agent({ ca: caddyCA(), lookup, keepAlive: false, minVersion: 'TLSv1.2' });
  return agentCache;
}

/**
 * Minimal HTTPS client: never follows redirects.
 * @returns {Promise<{status:number, headers:Record<string,string|string[]>, body:Buffer}>}
 */
export function request(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolveP, reject) => {
    const req = https.request(url, { method, headers, agent: httpsAgent(), timeout: 15000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolveP({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`timeout: ${method} ${url}`)));
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/** S3 client through Caddy (https://s3.seyf.localhost), path-style, SigV4. */
export async function s3Client({ accessKeyId, secretAccessKey } = {}) {
  const { S3Client } = await import('@aws-sdk/client-s3');
  const { NodeHttpHandler } = await import('@smithy/node-http-handler');
  if (!accessKeyId) {
    const env = readEnv();
    accessKeyId = env.S3_ACCESS_KEY;
    secretAccessKey = env.S3_SECRET_KEY;
  }
  return new S3Client({
    endpoint: ORIGINS.store,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 1,
    requestHandler: new NodeHttpHandler({ httpsAgent: httpsAgent(), connectionTimeout: 5000, requestTimeout: 30000 }),
  });
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Tiny reporter: ok()/fail()/done() with a non-zero exit on any failure. */
export function reporter(title) {
  let failures = 0;
  let passes = 0;
  let skipped = 0;
  console.log(`\n${title}`);
  return {
    ok(msg) { passes++; console.log(`  PASS  ${msg}`); },
    fail(msg) { failures++; console.log(`  FAIL  ${msg}`); },
    check(cond, msg, detail = '') { cond ? this.ok(msg) : this.fail(detail ? `${msg} (${detail})` : msg); return cond; },
    skip(msg) { skipped++; console.log(`  SKIP  ${msg}`); },
    info(msg) { console.log(`  ....  ${msg}`); },
    section(name) { console.log(`\n- ${name}`); },
    done() {
      console.log(`\n${passes} passed, ${failures} failed${skipped ? `, ${skipped} skipped` : ''}`);
      process.exit(failures ? 1 : 0);
    },
    get failures() { return failures; },
  };
}
