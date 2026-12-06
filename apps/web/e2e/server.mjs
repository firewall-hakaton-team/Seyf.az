// Local test rig: app origin (static + mock API), viewer origin (static), mock object store,
// plus a negative-control app origin whose CSP lacks 'wasm-unsafe-eval'.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const [webDir, viewerDir] = process.argv.slice(2).map((d) => path.resolve(d));
const APP = 'http://127.0.0.1:5173', VIEW = 'http://127.0.0.1:5174', S3 = 'http://127.0.0.1:5175', AUTH = 'http://127.0.0.1:5177';
const appCsp = (wasm = true) => `default-src 'none'; script-src 'self'${wasm ? " 'wasm-unsafe-eval'" : ''}; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; manifest-src 'self'; connect-src 'self' ${S3} ${AUTH}; frame-src ${VIEW}; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; require-trusted-types-for 'script'; trusted-types 'none'`;
const viewCsp = `sandbox allow-scripts; default-src 'none'; script-src 'self'; style-src 'self'; img-src blob: data:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'none'; form-action 'none'; frame-ancestors ${APP}`;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.json': 'application/json' };

function serveStatic(dir, req, res, headers, spa) {
  const u = new URL(req.url, 'http://x');
  let p = path.normalize(path.join(dir, decodeURIComponent(u.pathname)));
  if (!p.startsWith(dir)) { res.writeHead(403); return res.end(); }
  if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) p = spa || u.pathname === '/' ? path.join(dir, 'index.html') : null;
  if (!p) { res.writeHead(404, headers); return res.end('not found'); }
  res.writeHead(200, { ...headers, 'Content-Type': MIME[path.extname(p)] ?? 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
  fs.createReadStream(p).pipe(res);
}

/* ---------------- mock API ---------------- */
const USERS = {
  '6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60': { email: 'leyla@seyf.local', displayName: 'Leyla Məmmədova', roles: ['seyf-auditor'] },
  '7a2d3c4b-5e6f-4a70-9b81-ac3d4e5f6071': { email: 'rauf@seyf.local', displayName: 'Rauf Əliyev', roles: [] },
  '8b3e4d5c-6f70-4b81-8c92-bd4e5f607182': { email: 'kamran@seyf.local', displayName: 'Kamran Hüseynov', roles: [] },
  // guardians (#38)
  '9c4f5e6d-7081-4c92-9da3-ce5f60718293': { email: 'aysel@seyf.local', displayName: 'Aysel Quliyeva', roles: [] },
  'a15f6e7d-8192-4da3-8eb4-df60718293a4': { email: 'tural@seyf.local', displayName: 'Tural Nəsirov', roles: [] },
  'b2607f8e-92a3-4eb4-9fc5-e0718293a4b5': { email: 'nigar@seyf.local', displayName: 'Nigar Həsənova', roles: [] },
  'c3718091-a3b4-4fc5-a0d6-f18293a4b5c6': { email: 'elnur@seyf.local', displayName: 'Elnur Babayev', roles: [] },
  'd48291a2-b4c5-40d6-b1e7-0293a4b5c6d7': { email: 'sevda@seyf.local', displayName: 'Sevda Kərimova', roles: [] },
};
const anchors = []; const keys = new Map();
/* key transparency log (#27): same hashing and signing as the API */
const ktKey = crypto.generateKeyPairSync('ed25519'); const ktPub = Buffer.from(ktKey.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
const kt = [];
const jcs = (v) => v === null || typeof v !== 'object' ? JSON.stringify(v) : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${jcs(v[k])}`).join(',')}}`;
function ktAppend(userId, kind, keyRecordB64) {
  const prev = kt.length ? Buffer.from(kt[kt.length - 1].hash, 'base64') : Buffer.alloc(32);
  const e = { seq: kt.length + 1, ts: new Date().toISOString(), userId, kind, krHash: keyRecordB64 ? crypto.createHash('sha256').update(Buffer.from(keyRecordB64, 'base64')).digest('base64') : null };
  const hash = crypto.createHash('sha256').update('seyf-transparency-v1\n').update(prev).update(jcs(e)).digest();
  kt.push({ ...e, prevHash: prev.toString('base64'), hash: hash.toString('base64'), sig: crypto.sign(null, hash, ktKey.privateKey).toString('base64') });
} const transfers = new Map(); const objects = new Map(); const audit = []; const wm = new Map();
const setups = new Map(); // owner -> { id, backup, shares: Map(guardian -> sealed), createdAt }  (guardian recovery, #38)
const recReqs = new Map(); // requestId -> { owner, setupId, pk, createdAt, expiresAt, closed, answers: Map(guardian -> { decision, share }) }
const requestLinks = new Map(); // requestId -> { owner, label, maxUploads, uploadsUsed, createdAt, expiresAt, revokedAt }
const requestChallenges = new Map(); // `${requestId}|${email}` -> { code, attempts, token, transferId }
let lastRequestCode = null;
const guestLinks = new Map(); // linkId -> { transferId, email, wrappedKey, verifier, maxOpens, opensUsed, failed, lockedAt, lastOpenAt, revokedAt }
const LABEL_RULES = { public: { maxExpiryHours: 720, maxOpensMax: 100, watermark: false, acceptsFlagged: false, acceptsNotScanned: false }, internal: { maxExpiryHours: 720, maxOpensMax: 20, watermark: false, acceptsFlagged: false, acceptsNotScanned: false }, confidential: { maxExpiryHours: 168, maxOpensMax: 5, watermark: true, acceptsFlagged: true, acceptsNotScanned: true }, 'strictly-confidential': { maxExpiryHours: 24, maxOpensMax: 1, watermark: true, acceptsFlagged: true, acceptsNotScanned: true } };
export const log = [];
let force401 = false; let oidcUser = '6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60'; const codes = new Map(); export const authHits = [];

function append(actor, action, detail) {
  const prev = audit.length ? audit[audit.length - 1].hashRaw : Buffer.alloc(32);
  const ev = { seq: audit.length + 1, ts: new Date().toISOString(), actor, action, detail };
  const hashRaw = crypto.createHash('sha256').update('seyf-audit-v1\n').update(prev).update(JSON.stringify(ev)).digest();
  audit.push({ ...ev, prevHash: prev.toString('base64'), hash: hashRaw.toString('base64'), hashRaw });
}
append(null, 'AUDIT_VERIFIED', { boot: true });

/* Demo data for looking at the UI (SEYF_DEMO=1). List views only: the transfers have no ciphertext, so they
   cannot be opened. Not part of any product build; this file is the test rig. */
function seedDemo() {
  const LEYLA = '6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60', RAUF = '7a2d3c4b-5e6f-4a70-9b81-ac3d4e5f6071', KAMRAN = '8b3e4d5c-6f70-4b81-8c92-bd4e5f607182';
  const H = 3_600_000, now = Date.now(), iso = (h) => new Date(now + h * H).toISOString();
  const mk = (owner, label, ago, exp, rcpt, o = {}) => {
    const id = crypto.randomUUID();
    transfers.set(id, { owner, label, createdAt: iso(-ago), expiresAt: iso(exp), completed: o.completed ?? true, verdict: o.verdict ?? 'clean', ctLen: 1024, recipients: rcpt.map(([userId, maxOpens, opensUsed, revoked]) => ({ userId, maxOpens, opensUsed, lastOpenAt: opensUsed ? iso(-ago / 2) : null, revokedAt: revoked ? iso(-1) : null, sealedKey: 'AA==' })) });
    append(owner, 'TRANSFER_CREATED', { transferId: id, label, verdict: o.verdict ?? 'clean' });
    append(owner, 'TRANSFER_COMPLETED', { transferId: id });
    for (const [userId, , used] of rcpt) for (let i = 0; i < used; i++) append(userId, 'OPEN_GRANTED', { transferId: id });
    return id;
  };
  // to Leyla (inbox): a spread of ages, labels, expiries and open counts
  mk(RAUF, 'internal', 2, 20, [[LEYLA, 3, 0]]);
  mk(KAMRAN, 'confidential', 5, 4, [[LEYLA, 2, 0]]);
  mk(RAUF, 'public', 26, 90, [[LEYLA, 10, 3]]);
  mk(KAMRAN, 'internal', 50, 70, [[LEYLA, 5, 2]]);
  mk(RAUF, 'strictly-confidential', 52, 10, [[LEYLA, 1, 0]]);
  mk(KAMRAN, 'confidential', 75, 100, [[LEYLA, 5, 5]]);
  mk(RAUF, 'internal', 100, 48, [[LEYLA, 4, 1]]);
  mk(KAMRAN, 'public', 130, 300, [[LEYLA, 20, 6]]);
  mk(RAUF, 'confidential', 150, -2, [[LEYLA, 5, 1]]);
  mk(KAMRAN, 'internal', 160, 60, [[LEYLA, 3, 0, true]]);
  // from Leyla (sent)
  mk(LEYLA, 'internal', 3, 72, [[RAUF, 3, 1], [KAMRAN, 3, 0]]);
  mk(LEYLA, 'confidential', 20, 120, [[RAUF, 2, 2]], { verdict: 'flagged' });
  mk(LEYLA, 'public', 60, 200, [[KAMRAN, 10, 4]]);
  mk(LEYLA, 'strictly-confidential', 90, 20, [[RAUF, 1, 0]], { verdict: 'not-scanned' });
  mk(LEYLA, 'internal', 120, 40, [[KAMRAN, 3, 0, true]], { completed: true });
  // file-request links
  for (const [label, ago, exp, max, used, revoked] of [['internal', 10, 140, 5, 2, false], ['confidential', 40, 60, 3, 0, false], ['public', 200, -20, 4, 4, false], ['internal', 30, 90, 2, 0, true]]) {
    requestLinks.set(crypto.randomUUID(), { owner: LEYLA, label, maxUploads: max, uploadsUsed: used, createdAt: iso(-ago), expiresAt: iso(exp), revokedAt: revoked ? iso(-3) : null });
  }
}
if (process.env.SEYF_DEMO === '1') seedDemo();

const pub = (id) => { const u = USERS[id]; const k = keys.get(id); return { userId: id, email: u.email, displayName: u.displayName, keyRecord: k.keyRecord, krSig: k.krSig }; };
const reqItem = (id) => { const l = requestLinks.get(id); return { requestId: id, label: l.label, createdAt: l.createdAt, expiresAt: l.expiresAt, maxUploads: l.maxUploads, uploadsUsed: l.uploadsUsed, revokedAt: l.revokedAt, open: !l.revokedAt && new Date(l.expiresAt) > new Date() && l.uploadsUsed < l.maxUploads, uploads: [...transfers].filter(([, t]) => t.request?.requestId === id).map(([tid, t]) => ({ transferId: tid, email: t.request.email, createdAt: t.createdAt, completed: t.completed })) }; };
function body(req) { return new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => { try { r(c.length ? JSON.parse(Buffer.concat(c).toString()) : undefined); } catch { r(undefined); } }); }); }

const drive = new Map(); // drive items: id -> record (owner, encrypted name/key, chunks)
async function api(req, res) {
  const head = audit[audit.length - 1];
  const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'x-seyf-audit-head': `${head.seq}:${head.hash}` }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
  // Guest links: public, no token (crypto-spec section 10).
  {
    const gu = new URL(req.url, 'http://x'); const gp = gu.pathname.replace(/^\/api/, ''); let g;
    if ((g = /^\/guest\/([^/]+)(\/open)?$/.exec(gp))) {
      log.push(`${req.method} ${gp}`);
      const gl = guestLinks.get(g[1]); if (!gl) return send(404, { error: 'NOT_FOUND' });
      const t = transfers.get(gl.transferId); const s = USERS[t.owner];
      const blocked = gl.lockedAt || gl.revokedAt || !t.completed || !gl.wrappedKey || new Date(t.expiresAt) <= new Date() || gl.opensUsed >= gl.maxOpens;
      if (req.method === 'GET' && !g[2]) return send(200, { linkId: g[1], transferId: gl.transferId, senderEmail: s.email, senderDisplayName: s.displayName, label: t.label, expiresAt: t.expiresAt, maxOpens: gl.maxOpens, opensUsed: gl.opensUsed, openable: !blocked, locked: !!gl.lockedAt, attemptsLeft: Math.max(0, 5 - gl.failed) });
      if (req.method !== 'POST' || !g[2]) return send(405, { error: 'METHOD_NOT_ALLOWED' });
      const b = await body(req); const proof = Buffer.from(b?.proof ?? '', 'base64'); if (proof.length !== 32) return send(400, { error: 'VALIDATION' });
      if (blocked) return send(410, { error: 'GONE' });
      const v = crypto.createHash('sha3-256').update('seyf/v1/guest-verifier').update(proof).digest().toString('base64');
      if (v !== gl.verifier) {
        gl.failed++; if (gl.failed >= 5) gl.lockedAt = new Date().toISOString();
        append(null, 'GUEST_OPEN_DENIED', { transferId: gl.transferId, linkId: g[1], reason: gl.lockedAt ? 'LOCKED' : 'WRONG_CODE', attempts: gl.failed });
        return send(422, { error: 'UNPROCESSABLE', message: gl.lockedAt ? 'wrong access code; the link is now locked' : `wrong access code; ${5 - gl.failed} attempt(s) left` });
      }
      gl.opensUsed++; gl.lastOpenAt = new Date().toISOString();
      const code = Array.from(crypto.randomBytes(10), (x) => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[x & 31]).join('');
      wm.set(code, { code, transferId: gl.transferId, recipientId: g[1], recipientEmail: gl.email, guest: true, issuedAt: gl.lastOpenAt });
      append(null, 'GUEST_OPEN_GRANTED', { transferId: gl.transferId, linkId: g[1], openSeq: gl.opensUsed, watermarkCode: code });
      return send(200, { transferId: gl.transferId, manifest: t.manifest, manifestSig: t.manifestSig, metaCt: t.metaCt, wrappedKey: gl.wrappedKey, downloadUrl: `${S3}/seyf-objects/${gl.transferId}?X-Amz-Signature=guest`, watermarkCode: code, watermarkRequired: LABEL_RULES[t.label].watermark, guestEmail: gl.email });
    }
  }
  // File-request links: public, no token (crypto-spec section 14).
  {
    const ru = new URL(req.url, 'http://x'); const rp = ru.pathname.replace(/^\/api/, ''); let q;
    if ((q = /^\/request\/([^/]+)(\/email|\/verify|\/uploads|\/uploads\/([^/]+)\/complete)?$/.exec(rp))) {
      log.push(`${req.method} ${rp}`);
      const rl = requestLinks.get(q[1]); if (!rl) return send(404, { error: 'NOT_FOUND' });
      const open = !rl.revokedAt && new Date(rl.expiresAt) > new Date() && rl.uploadsUsed < rl.maxUploads;
      if (req.method === 'GET' && !q[2]) { const o = USERS[rl.owner]; const k = keys.get(rl.owner); return send(200, { requestId: q[1], memberId: rl.owner, memberEmail: o.email, memberDisplayName: o.displayName, memberKeyRecord: k.keyRecord, memberKrSig: k.krSig, label: rl.label, expiresAt: rl.expiresAt, open }); }
      if (req.method !== 'POST' || !q[2]) return send(405, { error: 'METHOD_NOT_ALLOWED' });
      const b = (await body(req)) ?? {};
      if (q[2] === '/email') { if (!open) return send(410, { error: 'GONE' }); const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0'); lastRequestCode = code; requestChallenges.set(`${q[1]}|${String(b.email).toLowerCase()}`, { code, attempts: 0, token: null, email: b.email }); return send(204); }
      if (q[2] === '/verify') {
        const ch = requestChallenges.get(`${q[1]}|${String(b.email).toLowerCase()}`); if (!ch || !open || ch.attempts >= 5) return send(410, { error: 'GONE' });
        if (ch.code !== b.code) { ch.attempts++; return send(422, { error: 'UNPROCESSABLE', message: ch.attempts >= 5 ? 'wrong code; ask for a new one' : `wrong code; ${5 - ch.attempts} attempt(s) left` }); }
        ch.token = crypto.randomBytes(32).toString('base64url'); ch.attempts = 5; return send(200, { uploadToken: ch.token, expiresAt: new Date(Date.now() + 1_800_000).toISOString() });
      }
      const ch = [...requestChallenges.values()].find((c) => c.token && c.token === b.uploadToken);
      if (q[2] === '/uploads') {
        if (!ch || ch.transferId || !open) return send(410, { error: 'GONE' });
        const man = JSON.parse(Buffer.from(b.manifest, 'base64').toString());
        if (man.transfer_id !== b.transferId || man.sender.id !== q[1] || man.ct_len !== b.ctLen || man.label !== rl.label || man.sender.ed_pk !== b.senderEdPk) return send(400, { error: 'VALIDATION', message: 'manifest mismatch' });
        ch.transferId = b.transferId; rl.uploadsUsed++;
        transfers.set(b.transferId, { ...b, label: rl.label, owner: rl.owner, createdAt: man.created_at, completed: false, request: { requestId: q[1], email: ch.email, senderEdPk: b.senderEdPk, senderTag: b.senderTag, verdict: b.verdict }, recipients: [{ userId: rl.owner, sealedKey: b.sealedKey, maxOpens: b.maxOpens, opensUsed: 0, lastOpenAt: null, revokedAt: null }] });
        append(null, 'REQUEST_UPLOAD', { requestId: q[1], transferId: b.transferId, verdict: b.verdict });
        return send(201, { transferId: b.transferId, upload: { url: `${S3}/seyf-objects/${b.transferId}?X-Amz-Signature=request`, method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'if-none-match': '*' } } });
      }
      const t = transfers.get(q[3]); if (!ch || ch.transferId !== q[3] || !t) return send(410, { error: 'GONE' });
      const o = objects.get(q[3]); if (!o || o.length !== t.ctLen) return send(409, { error: 'CONFLICT' });
      t.completed = true; append(null, 'TRANSFER_COMPLETED', { transferId: q[3] }); return send(200, { transferId: q[3], completedAt: new Date().toISOString() });
    }
  }
  const tok = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  let me = tok.startsWith('harness:') ? tok.slice(8) : null;
  if (!me && tok.split('.').length === 3) { try { me = JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString()).sub; } catch {} }
  if (force401) { force401 = false; return send(401, { error: 'UNAUTHENTICATED' }); }
  if (!me || !USERS[me]) return send(401, { error: 'UNAUTHENTICATED' });
  const u = new URL(req.url, 'http://x'); const p = u.pathname.replace(/^\/api/, ''); const m = req.method;
  log.push(`${m} ${p}`);
  let r;
  if (m === 'GET' && p === '/me') return send(200, { userId: me, ...USERS[me], hasKeys: keys.has(me) });
  /* drive (My files): in-memory, ciphertext only, same shapes as the API */
  if (p === '/storage' || p.startsWith('/storage/')) {
    const mine = (id) => { const f = drive.get(id); return f && f.owner === me ? f : null; };
    const pubF = (f) => { const { owner, chunkData, searchTokens, ...rest } = f; return { ...rest, chunksStored: chunkData.size, uploadedChunks: [...chunkData.keys()].sort((a, b) => a - b) }; };
    const parentsOf = (id) => { const out = []; let c = id ? mine(id) : null; while (c) { out.unshift(pubF(c)); c = c.fileId ? mine(c.fileId) : null; } return out; };
    if (m === 'POST' && p === '/storage') { const b = await body(req); if (drive.has(b.id)) return send(409, { error: 'CONFLICT' }); if ([...drive.values()].some((f) => f.owner === me && f.fileId === (b.fileId ?? null) && f.nameHash === b.nameHash)) return send(409, { error: 'CONFLICT' }); const now = new Date().toISOString(); const isDir = b.mime === 'dir'; const f = { id: b.id, owner: me, isOwner: true, encryptedKey: b.encryptedKey, encryptedName: b.encryptedName, nameHash: b.nameHash, searchTokens: b.searchTokens ?? [], mime: b.mime, size: isDir ? null : b.size ?? 0, chunks: isDir ? null : b.chunks ?? 0, fileId: b.fileId ?? null, cipher: 'seyf-drive-v1', sha256: b.sha256 ?? null, fileModifiedAt: b.fileModifiedAt ?? now, createdAt: now, finishedUploadAt: isDir ? now : null, chunkData: new Map() }; drive.set(b.id, f); return send(201, pubF(f)); }
    if (m === 'GET' && p === '/storage') { const dirId = u.searchParams.get('dirId') || null; const dirsOnly = u.searchParams.get('dirsOnly') === 'true'; const kids = [...drive.values()].filter((f) => f.owner === me && f.fileId === dirId && (!dirsOnly || f.mime === 'dir')).map(pubF); return send(200, { parents: parentsOf(dirId), children: kids }); }
    if (m === 'POST' && p === '/storage/stats') { const all = [...drive.values()].filter((f) => f.owner === me && f.mime !== 'dir'); const by = new Map(); for (const f of all) { const e = by.get(f.mime) ?? { mime: f.mime, size: 0, count: 0 }; e.size += f.size ?? 0; e.count++; by.set(f.mime, e); } return send(200, { stats: [...by.values()], usedSpace: all.reduce((a, f) => a + (f.size ?? 0), 0), quota: 5 * 1024 ** 3 }); }
    if (m === 'POST' && p === '/storage/search') { const b = await body(req); const hits = [...drive.values()].filter((f) => f.owner === me && b.searchTokens.every((t) => f.searchTokens.includes(t))).map(pubF); return send(200, hits.slice(0, b.limit ?? 50)); }
    if (m === 'POST' && p === '/storage/move-many') { const b = await body(req); let n = 0; for (const id of b.ids) { const f = mine(id); if (f) { f.fileId = b.fileId ?? null; n++; } } return send(200, { count: n }); }
    if (m === 'POST' && p === '/storage/delete-many') { const b = await body(req); let n = 0; const del = (id) => { for (const k of [...drive.values()].filter((x) => x.fileId === id)) del(k.id); if (drive.delete(id)) n++; }; for (const id of b.ids) if (mine(id)) del(id); return send(200, { count: n }); }
    let d;
    if (m === 'GET' && (d = /^\/storage\/([^/]+)\/name-hash$/.exec(p))) { const dirId = u.searchParams.get('dirId') || null; const f = [...drive.values()].find((x) => x.owner === me && x.fileId === dirId && x.nameHash === d[1]); return f ? send(200, pubF(f)) : send(404, { error: 'NOT_FOUND' }); }
    if (m === 'GET' && (d = /^\/storage\/([^/]+)\/metadata$/.exec(p))) { const f = mine(d[1]); return f ? send(200, pubF(f)) : send(404, { error: 'NOT_FOUND' }); }
    if ((d = /^\/storage\/([^/]+)$/.exec(p))) {
      const f = mine(d[1]); if (!f) return send(404, { error: 'NOT_FOUND' });
      const chunk = u.searchParams.get('chunk');
      if (m === 'POST' && chunk !== null) { const c = []; for await (const x of req) c.push(x); const buf = Buffer.concat(c); if (crypto.createHash('sha256').update(buf).digest('hex') !== u.searchParams.get('checksum')) return send(400, { error: 'VALIDATION' }); f.chunkData.set(Number(chunk), buf); if (f.chunkData.size === f.chunks) f.finishedUploadAt = new Date().toISOString(); return send(200, pubF(f)); }
      if (m === 'GET' && chunk !== null) { const buf = f.chunkData.get(Number(chunk)); if (!buf) return send(404, { error: 'NOT_FOUND' }); res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }); return res.end(buf); }
      if (m === 'PUT') { const b = await body(req); Object.assign(f, { nameHash: b.nameHash, encryptedName: b.encryptedName, searchTokens: b.searchTokens ?? f.searchTokens }); return send(200, pubF(f)); }
      if (m === 'DELETE') { let n = 0; const del = (id) => { for (const k of [...drive.values()].filter((x) => x.fileId === id)) del(k.id); if (drive.delete(id)) n++; }; del(f.id); return send(200, { count: n }); }
    }
    return send(404, { error: 'NOT_FOUND' });
  }
  if (m === 'POST' && p === '/keys') { if (keys.has(me)) return send(409, { error: 'CONFLICT' }); keys.set(me, await body(req)); ktAppend(me, 'REGISTERED', keys.get(me).keyRecord); append(me, 'KEY_REGISTERED', { userId: me }); return send(201, { userId: me }); }
  if (m === 'GET' && p === '/keys/me') return keys.has(me) ? send(200, keys.get(me)) : send(404, { error: 'NOT_FOUND' });
  if (m === 'GET' && p === '/users') { const q = (u.searchParams.get('search') ?? '').toLowerCase(); if (q.length < 3) return send(400, { error: 'VALIDATION' }); return send(200, [...keys.keys()].filter((id) => USERS[id].email.includes(q) || USERS[id].displayName.toLowerCase().includes(q)).map(pub)); }
  if (m === 'GET' && (r = /^\/users\/([^/]+)\/key$/.exec(p))) return keys.has(r[1]) ? send(200, pub(r[1])) : send(404, { error: 'NOT_FOUND' });
  /* guardian recovery (#38), same rules as the API */
  if (p === '/recovery/guardians' && m === 'PUT') { const b = await body(req); const ids = b.shares.map((x) => x.guardianId); if (ids.length !== 5 || new Set(ids).size !== 5 || ids.includes(me) || !ids.every((g) => keys.has(g))) return send(400, { error: 'VALIDATION' }); for (const [id, q] of recReqs) if (q.owner === me && !q.closed) q.closed = 'replaced'; setups.set(me, { id: b.setupId, backup: b.guardianBackup, shares: new Map(b.shares.map((x) => [x.guardianId, x.sealedShare])), createdAt: new Date().toISOString() }); append(me, 'RECOVERY_SETUP', { setupId: b.setupId, state: 'set' }); return send(204); }
  if (p === '/recovery/guardians' && m === 'GET') { const st = setups.get(me); if (!st) return send(404, { error: 'NOT_FOUND' }); return send(200, { setupId: st.id, threshold: 3, createdAt: st.createdAt, guardians: [...st.shares.keys()].map((g) => ({ userId: g, email: USERS[g].email, displayName: USERS[g].displayName })) }); }
  if (p === '/recovery/guardians' && m === 'DELETE') { if (!setups.delete(me)) return send(404, { error: 'NOT_FOUND' }); return send(204); }
  const openReq = (q) => q && !q.closed && new Date(q.expiresAt) > new Date();
  const approvalsOf = (q) => [...q.answers.values()].filter((a) => a.decision === 'approved').length;
  const recStatus = (id, q) => ({ requestId: id, requestPk: q.pk, createdAt: q.createdAt, expiresAt: q.expiresAt, threshold: 3, approvals: approvalsOf(q), released: approvalsOf(q) >= 3 });
  if (p === '/recovery/requests' && m === 'POST') { const b = await body(req); const st = setups.get(me); if (!st) return send(404, { error: 'NOT_FOUND' }); if ([...recReqs.values()].some((q) => q.owner === me && openReq(q))) return send(409, { error: 'CONFLICT' }); const now = Date.now(); recReqs.set(b.requestId, { owner: me, setupId: st.id, pk: b.requestPk, createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 48 * 3600e3).toISOString(), closed: null, answers: new Map() }); append(me, 'RECOVERY_REQUESTED', { requestId: b.requestId, setupId: st.id }); return send(201, recStatus(b.requestId, recReqs.get(b.requestId))); }
  if (p === '/recovery/requests/mine' && m === 'GET') { const e = [...recReqs].find(([, q]) => q.owner === me && openReq(q)); return e ? send(200, recStatus(e[0], e[1])) : send(404, { error: 'NOT_FOUND' }); }
  if (p === '/recovery/requests/pending' && m === 'GET') return send(200, [...recReqs].filter(([, q]) => openReq(q) && q.owner !== me && setups.get(q.owner)?.id === q.setupId && setups.get(q.owner).shares.has(me) && !q.answers.has(me)).map(([id, q]) => ({ requestId: id, requestPk: q.pk, ownerId: q.owner, ownerEmail: USERS[q.owner].email, ownerDisplayName: USERS[q.owner].displayName, setupId: q.setupId, sealedShare: setups.get(q.owner).shares.get(me), createdAt: q.createdAt, expiresAt: q.expiresAt })));
  if ((r = /^\/recovery\/requests\/([^/]+)(?:\/(approve|refuse|shares))?$/.exec(p))) {
    const q = recReqs.get(r[1]);
    if (!r[2] && m === 'DELETE') { if (!q || q.owner !== me) return send(404, { error: 'NOT_FOUND' }); if (!openReq(q)) return send(410, { error: 'GONE' }); q.closed = 'cancelled'; return send(204); }
    if (r[2] === 'shares' && m === 'GET') { if (!q || q.owner !== me) return send(404, { error: 'NOT_FOUND' }); if (!openReq(q)) return send(410, { error: 'GONE' }); if (approvalsOf(q) < 3) return send(409, { error: 'CONFLICT', message: 'not enough approvals' }); append(me, 'RECOVERY_RELEASED', { requestId: r[1], setupId: q.setupId }); return send(200, { setupId: q.setupId, guardianBackup: setups.get(me).backup, releasedShares: [...q.answers.values()].filter((a) => a.share).map((a) => a.share) }); }
    if ((r[2] === 'approve' || r[2] === 'refuse') && m === 'POST') { const b = await body(req); if (!q || q.owner === me || setups.get(q.owner)?.id !== q.setupId || !setups.get(q.owner).shares.has(me)) return send(404, { error: 'NOT_FOUND' }); if (q.answers.has(me)) return send(409, { error: 'CONFLICT' }); if (!openReq(q)) return send(410, { error: 'GONE' }); q.answers.set(me, { decision: r[2] === 'approve' ? 'approved' : 'refused', share: r[2] === 'approve' ? b.releasedShare : null }); append(me, r[2] === 'approve' ? 'RECOVERY_APPROVED' : 'RECOVERY_REFUSED', { requestId: r[1], setupId: q.setupId }); return send(204); }
  }
  if (m === 'POST' && p === '/requests') { const b = await body(req); requestLinks.set(b.requestId, { owner: me, label: b.label, maxUploads: b.maxUploads, uploadsUsed: 0, createdAt: new Date().toISOString(), expiresAt: b.expiresAt, revokedAt: null }); append(me, 'REQUEST_LINK_CREATED', { requestId: b.requestId, label: b.label, maxUploads: b.maxUploads }); return send(201, reqItem(b.requestId)); }
  if (m === 'GET' && p === '/requests') return send(200, [...requestLinks].filter(([, l]) => l.owner === me).map(([id]) => reqItem(id)));
  if (m === 'DELETE' && (r = /^\/requests\/([^/]+)$/.exec(p))) { const l = requestLinks.get(r[1]); if (!l || l.owner !== me) return send(404, { error: 'NOT_FOUND' }); l.revokedAt = new Date().toISOString(); append(me, 'REQUEST_LINK_REVOKED', { requestId: r[1] }); return send(204); }
  if (m === 'POST' && p === '/transfers') {
    const b = await body(req); const man = JSON.parse(Buffer.from(b.manifest, 'base64').toString());
    if (man.transfer_id !== b.transferId || man.sender.id !== me || man.ct_len !== b.ctLen || man.label !== b.label) return send(400, { error: 'VALIDATION', message: 'manifest mismatch' });
    if (b.verdict === 'flagged' && !LABEL_RULES[b.label].acceptsFlagged && !b.override) return send(400, { error: 'VALIDATION', message: 'override required' });
    if (b.verdict === 'not-scanned' && !LABEL_RULES[b.label].acceptsNotScanned && !b.override) return send(400, { error: 'VALIDATION', message: 'override required' });
    if (b.guests?.length && b.label === 'strictly-confidential') return send(400, { error: 'VALIDATION', message: 'this label does not allow guest links' });
    for (const gq of b.guests ?? []) guestLinks.set(gq.linkId, { transferId: b.transferId, email: gq.email, wrappedKey: gq.wrappedKey, verifier: gq.verifier, maxOpens: b.maxOpens, opensUsed: 0, failed: 0, lockedAt: null, lastOpenAt: null, revokedAt: null });
    transfers.set(b.transferId, { ...b, owner: me, createdAt: man.created_at, completed: false, recipients: b.recipients.map((x) => ({ ...x, maxOpens: b.maxOpens, opensUsed: 0, lastOpenAt: null, revokedAt: null })) });
    append(me, 'TRANSFER_CREATED', { transferId: b.transferId, label: b.label, verdict: b.verdict });
    if (b.override) append(me, 'POLICY_OVERRIDE', { transferId: b.transferId, reason: b.override.reason });
    return send(201, { transferId: b.transferId, upload: { url: `${S3}/seyf-objects/${b.transferId}?X-Amz-Signature=fake`, method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'if-none-match': '*' } } });
  }
  if (m === 'POST' && (r = /^\/transfers\/([^/]+)\/complete$/.exec(p))) { const t = transfers.get(r[1]); if (!t || t.owner !== me) return send(404, { error: 'NOT_FOUND' }); const o = objects.get(r[1]); if (!o || o.length !== t.ctLen) return send(409, { error: 'CONFLICT' }); t.completed = true; append(me, 'TRANSFER_COMPLETED', { transferId: r[1] }); return send(200, { transferId: r[1], completedAt: new Date().toISOString() }); }
  const view = (id, t) => { const s = USERS[t.owner]; return { transferId: id, senderId: t.owner, senderEmail: s.email, senderDisplayName: s.displayName, label: t.label, createdAt: t.createdAt, expiresAt: t.expiresAt, ...(t.request ? { external: { requestId: t.request.requestId, email: t.request.email } } : {}) }; };
  const openable = (t, rr) => t.completed && !rr.revokedAt && new Date(t.expiresAt) > new Date() && rr.opensUsed < rr.maxOpens;
  if (m === 'GET' && p === '/transfers/inbox') return send(200, [...transfers].filter(([, t]) => t.owner !== me || t.request).flatMap(([id, t]) => t.recipients.filter((x) => x.userId === me).map((rr) => ({ ...view(id, t), maxOpens: rr.maxOpens, opensUsed: rr.opensUsed, revoked: !!rr.revokedAt, openable: openable(t, rr) }))));
  if (m === 'GET' && p === '/transfers/sent') return send(200, [...transfers].filter(([, t]) => t.owner === me && !t.request).map(([id, t]) => ({ transferId: id, label: t.label, createdAt: t.createdAt, expiresAt: t.expiresAt, completed: t.completed, verdict: t.verdict, recipients: t.recipients.map((x) => ({ userId: x.userId, email: USERS[x.userId].email, displayName: USERS[x.userId].displayName, maxOpens: x.maxOpens, opensUsed: x.opensUsed, lastOpenAt: x.lastOpenAt, revokedAt: x.revokedAt })), guests: [...guestLinks].filter(([, gl]) => gl.transferId === id).map(([linkId, gl]) => ({ linkId, email: gl.email, maxOpens: gl.maxOpens, opensUsed: gl.opensUsed, lastOpenAt: gl.lastOpenAt, revokedAt: gl.revokedAt, lockedAt: gl.lockedAt })) })));
  if ((r = /^\/transfers\/([^/]+)(\/.*)?$/.exec(p))) {
    const id = r[1]; const sub = r[2] ?? ''; const t = transfers.get(id); const rr = t?.recipients.find((x) => x.userId === me);
    if (!t || (t.owner !== me && !rr)) return send(sub === '/open' || sub === '/download-url' ? 410 : 404, { error: sub === '/open' || sub === '/download-url' ? 'GONE' : 'NOT_FOUND' });
    if (m === 'GET' && sub === '') return send(200, { ...view(id, t), role: t.owner === me && !t.request ? 'owner' : 'recipient', completed: t.completed, ...(t.request ? { external: { ...t.request } } : {}), ...(rr ? { self: { maxOpens: rr.maxOpens, opensUsed: rr.opensUsed, revoked: !!rr.revokedAt, openable: openable(t, rr) } } : { recipients: [] }) });
    if (m === 'POST' && sub === '/open') {
      if (!rr || !openable(t, rr)) { append(me, 'OPEN_DENIED', { transferId: id }); return send(410, { error: 'GONE' }); }
      rr.opensUsed++; rr.lastOpenAt = new Date().toISOString();
      const code = Array.from(crypto.randomBytes(10), (b) => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[b & 31]).join('');
      wm.set(code, { code, transferId: id, recipientId: me, recipientEmail: USERS[me].email, issuedAt: rr.lastOpenAt });
      append(me, 'OPEN_GRANTED', { transferId: id });
      return send(200, { transferId: id, manifest: t.manifest, manifestSig: t.manifestSig, metaCt: t.metaCt, sealedKey: rr.sealedKey, downloadUrl: `${S3}/seyf-objects/${id}?X-Amz-Signature=get`, watermarkCode: code, watermarkRequired: LABEL_RULES[t.label].watermark });
    }
    if (m === 'POST' && sub === '/download-url') return send(200, { downloadUrl: `${S3}/seyf-objects/${id}?X-Amz-Signature=get2` });
    if (m === 'POST' && sub === '/events') { const b = await body(req); append(me, 'DECRYPT_FAILED', { transferId: id, reason: b?.reason ?? null }); return send(204); }
    if (m === 'DELETE' && (r = /^\/guests\/([^/]+)$/.exec(sub))) { const gl = guestLinks.get(r[1]); if (t.owner !== me || !gl || gl.transferId !== id) return send(404, { error: 'NOT_FOUND' }); gl.revokedAt = new Date().toISOString(); gl.wrappedKey = null; append(me, 'GUEST_REVOKED', { transferId: id, linkId: r[1] }); return send(204); }
    if (m === 'DELETE' && (r = /^\/recipients\/([^/]+)$/.exec(sub))) { const x = t.recipients.find((y) => y.userId === r[1]); if (t.owner !== me || !x) return send(404, { error: 'NOT_FOUND' }); x.revokedAt = new Date().toISOString(); append(me, 'RECIPIENT_REVOKED', { transferId: id, userId: r[1] }); return send(204); }
  }
  if (m === 'GET' && p === '/audit') { const before = Number(u.searchParams.get('beforeSeq') ?? Infinity); const lim = Number(u.searchParams.get('limit') ?? 50); const ev = audit.filter((e) => e.seq < before).reverse().slice(0, lim).map(({ hashRaw, ...e }) => e); const people = {}; for (const e of ev) for (const id of [e.actor, e.detail?.userId, e.detail?.recipientId]) if (id && USERS[id]) people[id] = { email: USERS[id].email, displayName: USERS[id].displayName }; return send(200, { events: ev, head: { seq: head.seq, hash: head.hash }, people }); }
  if (m === 'GET' && p === '/transparency') { const after = Number(u.searchParams.get('after') ?? 0); const last = kt[kt.length - 1]; return send(200, { publicKey: ktPub, entries: kt.filter((e) => e.seq > after).slice(0, 1000), head: last ? { seq: last.seq, hash: last.hash } : null }); }
  if (p === '/audit/anchors' && (m === 'GET' || m === 'POST')) {
    if (m === 'POST' && !anchors.some((x) => x.seq === head.seq)) anchors.push({ seq: head.seq, hash: head.hash, at: new Date().toISOString() });
    const out = anchors.map((x) => { const e = audit[x.seq - 1]; return { ...x, status: !e ? 'missing' : e.hash === x.hash ? 'match' : 'mismatch' }; }).sort((x, y) => y.seq - x.seq);
    return send(m === 'POST' ? 201 : 200, { anchors: out, intervalSeconds: 600 });
  }
  if (m === 'GET' && p === '/audit/verify') return send(200, { ok: true, checked: audit.length, head: { seq: head.seq, hash: head.hash } });
  if (m === 'GET' && p === '/audit/head') { const e = audit[Number(u.searchParams.get('seq')) - 1]; return e ? send(200, { seq: e.seq, hash: e.hash }) : send(404, { error: 'NOT_FOUND' }); }
  if (m === 'GET' && (r = /^\/watermark\/([^/]+)$/.exec(p))) { append(me, 'WATERMARK_LOOKUP', { code: r[1] }); return wm.has(r[1]) ? send(200, wm.get(r[1])) : send(404, { error: 'NOT_FOUND' }); }
  return send(404, { error: 'NOT_FOUND' });
}

function appServer(wasm) {
  return (req, res) => {
    if (req.url.startsWith('/api/')) return void api(req, res).catch((e) => { res.writeHead(500); res.end(String(e)); });
    serveStatic(webDir, req, res, { 'Content-Security-Policy': appCsp(wasm), 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Opener-Policy': 'same-origin' }, true);
  };
}
http.createServer(appServer(true)).listen(5173, '127.0.0.1');
http.createServer(appServer(false)).listen(5176, '127.0.0.1');
http.createServer((req, res) => serveStatic(viewerDir, req, res, { 'Content-Security-Policy': viewCsp, 'Access-Control-Allow-Origin': '*', 'Referrer-Policy': 'no-referrer' }, false)).listen(5174, '127.0.0.1');
http.createServer((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': APP, 'Access-Control-Allow-Methods': 'GET, PUT, HEAD', 'Access-Control-Allow-Headers': 'content-type, if-none-match', 'Access-Control-Expose-Headers': 'ETag', 'Vary': 'Origin' };
  const id = new URL(req.url, 'http://x').pathname.split('/').pop();
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  if (req.method === 'PUT') { if (objects.has(id) && req.headers['if-none-match'] === '*') { res.writeHead(412, cors); return res.end(); } const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => { objects.set(id, Buffer.concat(c)); log.push(`S3 PUT ${id} ${req.headers['content-type']} ${Buffer.concat(c).length}`); res.writeHead(200, { ...cors, ETag: '"x"' }); res.end(); }); return; }
  if (req.method === 'GET' && objects.has(id)) { const o = objects.get(id); res.writeHead(200, { ...cors, 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment', 'Content-Length': o.length }); return res.end(o); }
  res.writeHead(404, cors); res.end();
}).listen(5175, '127.0.0.1');
// mock OIDC provider (Keycloak stand-in) on the "auth" origin
const ISS = `${AUTH}/realms/seyf`;
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload) => `${b64u({ alg: 'RS256', typ: 'JWT', kid: 'mock' })}.${b64u(payload)}.${Buffer.from('not-a-real-signature').toString('base64url')}`;
http.createServer((req, res) => {
  const u = new URL(req.url, AUTH); const cors = { 'Access-Control-Allow-Origin': APP, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  if (req.method === 'OPTIONS') { res.writeHead(204, { ...cors, 'Access-Control-Allow-Headers': 'content-type, authorization', 'Access-Control-Allow-Methods': 'GET, POST' }); return res.end(); }
  if (u.pathname === '/realms/seyf/.well-known/openid-configuration') { res.writeHead(200, cors); return res.end(JSON.stringify({ issuer: ISS, authorization_endpoint: `${ISS}/protocol/openid-connect/auth`, token_endpoint: `${ISS}/protocol/openid-connect/token`, end_session_endpoint: `${ISS}/protocol/openid-connect/logout`, jwks_uri: `${ISS}/protocol/openid-connect/certs`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] })); }
  if (u.pathname.endsWith('/openid-connect/auth')) {
    authHits.push({ pkce: u.searchParams.get('code_challenge_method'), response_type: u.searchParams.get('response_type'), scope: u.searchParams.get('scope'), client_id: u.searchParams.get('client_id'), redirect_uri: u.searchParams.get('redirect_uri'), prompt: u.searchParams.get('prompt') });
    // the IdP's own single-sign-on session is a cookie on its origin; prompt=none only answers from it
    const sso = /(?:^|; )mock_sso=1/.test(req.headers.cookie ?? '');
    if (u.searchParams.get('prompt') === 'none' && !sso) { res.writeHead(302, { Location: `${u.searchParams.get('redirect_uri')}?state=${encodeURIComponent(u.searchParams.get('state'))}&error=login_required` }); return res.end(); }
    const code = crypto.randomBytes(16).toString('hex'); codes.set(code, { sub: oidcUser, challenge: u.searchParams.get('code_challenge'), nonce: u.searchParams.get('nonce') });
    res.writeHead(302, { 'Set-Cookie': 'mock_sso=1; Path=/realms; HttpOnly; SameSite=Lax', Location: `${u.searchParams.get('redirect_uri')}?state=${encodeURIComponent(u.searchParams.get('state'))}&session_state=s&code=${code}` }); return res.end();
  }
  if (u.pathname.endsWith('/openid-connect/token') && req.method === 'POST') {
    const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => {
      const f = new URLSearchParams(Buffer.concat(c).toString()); const rec = codes.get(f.get('code')); codes.delete(f.get('code'));
      const ok = rec && crypto.createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') === rec.challenge;
      if (!ok) { res.writeHead(400, cors); return res.end(JSON.stringify({ error: 'invalid_grant' })); }
      const now = Math.floor(Date.now() / 1000); const U = USERS[rec.sub];
      const at = jwt({ iss: ISS, sub: rec.sub, aud: ['seyf-api'], azp: 'seyf-web', exp: now + 300, iat: now, realm_access: { roles: U.roles } });
      const idt = jwt({ iss: ISS, sub: rec.sub, aud: 'seyf-web', azp: 'seyf-web', exp: now + 300, iat: now, email: U.email, name: U.displayName, ...(rec.nonce ? { nonce: rec.nonce } : {}) });
      res.writeHead(200, cors); res.end(JSON.stringify({ access_token: at, id_token: idt, token_type: 'Bearer', expires_in: 300, refresh_token: 'rt-' + crypto.randomBytes(8).toString('hex'), scope: 'openid profile email' }));
    }); return;
  }
  if (u.pathname.endsWith('/openid-connect/logout')) { res.writeHead(302, { 'Set-Cookie': 'mock_sso=; Path=/realms; Max-Age=0', Location: u.searchParams.get('post_logout_redirect_uri') ?? APP }); return res.end(); }
  res.writeHead(404, cors); res.end('{}');
}).listen(5177, '127.0.0.1');
// test hooks
http.createServer(async (req, res) => { if (req.url === '/log') { res.end(JSON.stringify(log)); } else if (req.url.startsWith('/tamper/')) { const id = req.url.split('/')[2]; const o = objects.get(id); if (o) { o[o.length - 5] ^= 1; } res.end('ok'); } else if (req.url.startsWith('/rewrite-audit')) { for (const e of audit) e.hash = crypto.createHash('sha256').update('forged' + e.seq).digest('base64'); res.end('ok'); }
  else if (req.url.startsWith('/set-user/')) { oidcUser = req.url.split('/')[2]; res.end('ok'); }
  else if (req.url === '/force-401') { force401 = true; res.end('ok'); }
  else if (req.url === '/auth-hits') { res.end(JSON.stringify(authHits)); }
  else if (req.url === '/request-code') { res.end(String(lastRequestCode)); }
  else if (req.url === '/wm') { res.end(JSON.stringify([...wm.keys()])); }
  else if (req.url.startsWith('/mint-key/')) { const id = req.url.split('/')[2]; const c = await import('@seyf/crypto'); await c.ready(); const g = c.generateIdentity(id); keys.set(id, { keyRecord: c.toB64(g.keyRecord), krSig: c.toB64(g.krSig), backup: '' }); ktAppend(id, 'REGISTERED', c.toB64(g.keyRecord)); const k = g.keys; res.end(JSON.stringify({ userId: id, edPk: c.toB64(k.edPk), edSk: c.toB64(k.edSk), xPk: c.toB64(k.xPk), xSk: c.toB64(k.xSk) })); }
  else if (req.url.startsWith('/swap-key/')) { const id = req.url.split('/')[2]; const c = await import('@seyf/crypto'); await c.ready(); const g = c.generateIdentity(id); const k = keys.get(id); keys.set(id, { ...k, keyRecord: c.toB64(g.keyRecord), krSig: c.toB64(g.krSig) }); if (!req.url.includes('unlogged')) ktAppend(id, 'REGISTERED', c.toB64(g.keyRecord)); res.end('swapped'); } else res.end('?'); }).listen(5178, '127.0.0.1');
console.log('rig up');
