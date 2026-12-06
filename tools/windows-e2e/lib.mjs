// Helpers for the Windows E2E: sign a demo user in (real Keycloak, code + PKCE, as tools/smoke/oidc-login.mjs),
// unlock their keys with the recovery code saved by tools/e2e/live.mjs, and talk to /api/storage with the same crypto
// as the web app (@seyf/crypto). Secrets are read at run time only and never printed.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as c from '@seyf/crypto';
import { ORIGINS, ROOT, readEnv, request } from '../lib/common.mjs';

export const API = `${ORIGINS.app}/api`;
const ISSUER = `${ORIGINS.auth}/realms/seyf`;
const CODES_FILE = path.join(ROOT, 'infra/data/e2e-recovery-codes.json');
const b64u = (b) => Buffer.from(b).toString('base64url');

/** Access token for a demo user through the public seyf-web client (no direct grant exists). */
export async function login(user) {
  const jar = new Map();
  const keep = (res) => {
    for (const ck of [].concat(res.headers['set-cookie'] || [])) {
      const [pair] = ck.split(';');
      const i = pair.indexOf('=');
      jar.set(pair.slice(0, i).trim(), pair.slice(i + 1));
    }
  };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const redirect = `${ORIGINS.app}/callback`;
  const verifier = b64u(randomBytes(32));
  const state = b64u(randomBytes(16));
  const auth = new URL(`${ISSUER}/protocol/openid-connect/auth`);
  auth.search = new URLSearchParams({
    client_id: 'seyf-web', response_type: 'code', scope: 'openid', redirect_uri: redirect, state,
    nonce: b64u(randomBytes(16)), code_challenge: b64u(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256',
  }).toString();
  let res = await request(auth.href);
  keep(res);
  const html = res.body.toString();
  const action = (/<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(html) ?? /<form[^>]*action="([^"]+)"[^>]*id="kc-form-login"/.exec(html))?.[1];
  if (!action) throw new Error('login form not found');
  res = await request(action.replace(/&amp;/g, '&'), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookie() },
    body: new URLSearchParams({ username: user, password: readEnv().DEMO_USER_PASSWORD, credentialId: '' }).toString(),
  });
  const back = res.headers.location && new URL(res.headers.location);
  if (res.status !== 302 || !back || back.searchParams.get('state') !== state) throw new Error(`login failed for ${user} (HTTP ${res.status})`);
  res = await request(`${ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'seyf-web', code: back.searchParams.get('code'), redirect_uri: redirect, code_verifier: verifier }).toString(),
  });
  if (res.status !== 200) throw new Error(`token exchange failed (HTTP ${res.status})`);
  return JSON.parse(res.body.toString()).access_token;
}

/** JSON or binary call to the API. Throws with the status on any non-2xx. */
export function client(token) {
  const call = async (method, p, { json, bin, raw = false } = {}) => {
    const headers = { authorization: `Bearer ${token}`, accept: raw ? 'application/octet-stream' : 'application/json' };
    let body;
    if (json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
    if (bin !== undefined) { headers['content-type'] = 'application/octet-stream'; body = Buffer.from(bin); }
    const res = await request(`${API}${p}`, { method, headers, body });
    if (res.status < 200 || res.status > 299) {
      const err = new Error(`${method} ${p.split('?')[0]}: HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return raw ? new Uint8Array(res.body) : res.body.length ? JSON.parse(res.body.toString()) : null;
  };
  return {
    me: () => call('GET', '/me'),
    myKeys: () => call('GET', '/keys/me'),
    list: (dirId) => call('GET', `/storage${dirId ? `?dirId=${encodeURIComponent(dirId)}` : ''}`),
    create: (req) => call('POST', '/storage', { json: req }),
    chunk: (id, i, ct) => call('POST', `/storage/${id}?chunk=${i}&checksum=${createHash('sha256').update(ct).digest('hex')}`, { bin: ct }),
    download: (id, i) => call('GET', `/storage/${id}?chunk=${i}`, { raw: true }),
    remove: (id) => call('DELETE', `/storage/${id}`),
  };
}

/** The user's identity keys from the saved recovery code, checked against the signed key record. */
export async function unlock(user, api) {
  await c.ready();
  const codes = fs.existsSync(CODES_FILE) ? JSON.parse(fs.readFileSync(CODES_FILE, 'utf8')) : {};
  const code = process.env.SEYF_RECOVERY_CODE ?? codes[user];
  if (!code) throw new Error(`no recovery code for ${user}: run node tools/e2e/live.mjs once, or set SEYF_RECOVERY_CODE`);
  const me = await api.me();
  const k = await api.myKeys();
  const record = c.verifyKeyRecord(c.fromB64(k.keyRecord), c.fromB64(k.krSig), me.userId);
  return c.unwrapBackup(c.fromB64(k.backup), c.parseRecoveryCode(code), record);
}

/** A drive session: decrypted listing, upload and download, exactly as apps/web does it. */
export function drive(api, keys) {
  const search = c.driveSearchKey(keys);
  const decode = (f) => {
    try {
      const key = c.openDriveFileKey(f.encryptedKey, f.id, keys);
      return { ...f, key, name: c.decryptDriveName(f.encryptedName, key, f.id), isDir: f.mime === 'dir' };
    } catch {
      return { ...f, key: null, name: null, isDir: f.mime === 'dir' };
    }
  };
  const self = {
    async children(dirId) {
      return (await api.list(dirId)).children.map(decode);
    },
    async find(dirId, name) {
      return (await self.children(dirId)).find((f) => f.name === name) ?? null;
    },
    async mkdir(dirId, name) {
      const existing = await self.find(dirId, name);
      if (existing) return existing;
      const id = c.randomUuidV4();
      const key = c.generateDriveFileKey();
      await api.create({ id, encryptedKey: c.sealDriveFileKey(key, id, keys.xPk), nameHash: c.driveNameHash(name, search),
        encryptedName: c.encryptDriveName(name, key, id), searchTokens: c.driveSearchTokens(name, search), mime: 'dir', fileId: dirId });
      return self.find(dirId, name);
    },
    /** Upload plaintext. `tamper` flips one ciphertext byte of chunk 0 before upload (the server cannot tell). */
    async put(dirId, name, plain, mime = 'application/octet-stream', { tamper = false } = {}) {
      const old = await self.find(dirId, name);
      if (old) await api.remove(old.id);
      const id = c.randomUuidV4();
      const key = c.generateDriveFileKey();
      const total = c.driveChunkCount(plain.length);
      await api.create({ id, encryptedKey: c.sealDriveFileKey(key, id, keys.xPk), nameHash: c.driveNameHash(name, search),
        encryptedName: c.encryptDriveName(name, key, id), searchTokens: c.driveSearchTokens(name, search), mime,
        size: plain.length, chunks: total, fileId: dirId, fileModifiedAt: new Date('2026-11-20T09:30:00Z').toISOString() });
      for (let i = 0; i < total; i++) {
        const ct = c.encryptDriveChunk(plain.subarray(i * c.DRIVE_CHUNK_SIZE, (i + 1) * c.DRIVE_CHUNK_SIZE), key, id, i, total);
        if (tamper && i === 0) ct[ct.length - 20] ^= 0x01;
        await api.chunk(id, i, ct);
      }
      return id;
    },
    async get(f) {
      const out = [];
      for (let i = 0; i < (f.chunks ?? 1); i++) out.push(c.decryptDriveChunk(await api.download(f.id, i), f.key, f.id, i, f.chunks));
      return Buffer.concat(out).subarray(0, f.size ?? 0);
    },
  };
  return self;
}

export const sha256 = (b) => createHash('sha256').update(b).digest('hex');
