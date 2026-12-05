/**
 * A tiny MalSpectre-compatible mock (#67), for CI and the live e2e when MalSpectre is not running.
 * Only the routes Seyf uses, with MalSpectre's shapes:
 *
 *   POST /api/auth/login {username, password}  -> 200, sets the session cookie; 401 on wrong credentials
 *   POST /api/analyses  multipart, field "file", <= 50 MiB  -> 201 analysis JSON (413 above)
 *   GET  /api/analyses/:analysis_id                         -> the same JSON; 404 unknown
 *   GET  /healthz                                           -> { ok: true }  (container healthcheck)
 *
 * Without a session cookie the analysis routes answer 401 {"detail":"Sign in first."}.
 * Verdict: EICAR test string -> malicious, MZ header -> suspicious, else clean; status "complete" at once.
 * Files stay in memory for the request only; results keep no bytes. Nothing about a file is logged.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export const MAX_BYTES = 50 * 1024 * 1024;
const MAX_RESULTS = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// The standard anti-malware test string (eicar.org), split so this file is not flagged itself.
const EICAR = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$' + 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*', 'latin1');

export type Label = 'malicious' | 'suspicious' | 'clean';

export interface Analysis {
  analysis_id: string;
  status: 'complete';
  created_at: string;
  file: { name: string; size: number; sha256: string };
  verdict: { label: Label; score: number; reasons: string[] };
  dynamic: { status: 'skipped' };
}

export function classify(b: Buffer): { label: Label; score: number; reasons: string[] } {
  if (b.includes(EICAR)) return { label: 'malicious', score: 100, reasons: ['EICAR test file'] };
  if (b.length >= 2 && b[0] === 0x4d && b[1] === 0x5a) return { label: 'suspicious', score: 60, reasons: ['Windows executable header (MZ)'] };
  return { label: 'clean', score: 0, reasons: [] };
}

export function createMock(creds: { user: string; password: string }): Server {
  const sessions = new Set<string>();
  const analyses = new Map<string, Analysis>();

  return createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://mock').pathname;
    if (path === '/healthz' && req.method === 'GET') return json(res, 200, { ok: true });
    if (path === '/api/auth/login') {
      if (req.method !== 'POST') return json(res, 405, { detail: 'Method not allowed.' });
      return void login(req, res, creds, sessions);
    }
    const signedIn = sessions.has(cookie(req, 'session') ?? '');
    if (path === '/api/analyses') {
      if (req.method !== 'POST') return json(res, 405, { detail: 'Method not allowed.' });
      if (!signedIn) return unauthorized(res, req);
      return void submit(req, res, analyses);
    }
    const m = /^\/api\/analyses\/([^/]+)$/.exec(path);
    if (m) {
      if (req.method !== 'GET') return json(res, 405, { detail: 'Method not allowed.' });
      if (!signedIn) return unauthorized(res, req);
      const a = UUID.test(m[1] ?? '') ? analyses.get(m[1] ?? '') : undefined;
      return a ? json(res, 200, a) : json(res, 404, { detail: 'Not found.' });
    }
    json(res, 404, { detail: 'Not found.' });
  });
}

async function login(req: IncomingMessage, res: ServerResponse, creds: { user: string; password: string }, sessions: Set<string>) {
  const body = await readAll(req, 16 * 1024);
  let u = '';
  let p = '';
  try {
    const j = JSON.parse(body?.toString('utf8') ?? '') as { username?: unknown; password?: unknown };
    u = typeof j.username === 'string' ? j.username : '';
    p = typeof j.password === 'string' ? j.password : '';
  } catch {}
  if (!creds.user || !creds.password || !same(u, creds.user) || !same(p, creds.password)) {
    return json(res, 401, { detail: 'Invalid username or password.' });
  }
  const sid = randomBytes(32).toString('base64url');
  sessions.add(sid);
  if (sessions.size > 100) sessions.delete(sessions.values().next().value as string);
  res.setHeader('Set-Cookie', `session=${sid}; HttpOnly; Path=/; SameSite=Strict`);
  json(res, 200, { username: creds.user });
}

async function submit(req: IncomingMessage, res: ServerResponse, analyses: Map<string, Analysis>) {
  const declared = Number(req.headers['content-length'] ?? NaN);
  if (Number.isFinite(declared) && declared > MAX_BYTES + 64 * 1024) {
    req.resume();
    return json(res, 413, { detail: 'File too large.' });
  }
  const body = await readAll(req, MAX_BYTES + 64 * 1024);
  if (!body) return json(res, 413, { detail: 'File too large.' });
  const part = filePart(String(req.headers['content-type'] ?? ''), body);
  if (!part) return json(res, 422, { detail: 'A file is required.' });
  if (part.data.length > MAX_BYTES) return json(res, 413, { detail: 'File too large.' });
  const a: Analysis = {
    analysis_id: randomUUID(),
    status: 'complete',
    created_at: new Date().toISOString(),
    file: { name: part.filename, size: part.data.length, sha256: createHash('sha256').update(part.data).digest('hex') },
    verdict: classify(part.data),
    dynamic: { status: 'skipped' },
  };
  part.data.fill(0);
  analyses.set(a.analysis_id, a);
  while (analyses.size > MAX_RESULTS) analyses.delete(analyses.keys().next().value as string);
  json(res, 201, a);
}

/** The "file" part of a multipart/form-data body, or null. */
export function filePart(contentType: string, body: Buffer): { filename: string; data: Buffer } | null {
  const m = /multipart\/form-data;.*boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(contentType);
  const boundary = m?.[1] ?? m?.[2];
  if (!boundary) return null;
  const delim = Buffer.from(`--${boundary}`);
  let pos = body.indexOf(delim);
  while (pos >= 0) {
    const start = pos + delim.length;
    if (body.subarray(start, start + 2).toString() === '--') return null; // closing delimiter
    const headEnd = body.indexOf('\r\n\r\n', start);
    if (headEnd < 0) return null;
    const head = body.subarray(start, headEnd).toString('utf8');
    const next = body.indexOf(Buffer.concat([Buffer.from('\r\n'), delim]), headEnd + 4);
    if (next < 0) return null;
    if (/name="file"/i.test(head)) {
      const fn = /filename\*=UTF-8''([^;\r\n]+)/i.exec(head)?.[1];
      let filename = /filename="([^"]*)"/i.exec(head)?.[1] ?? '';
      if (fn) {
        try {
          filename = decodeURIComponent(fn);
        } catch {}
      }
      return { filename: filename.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255), data: body.subarray(headEnd + 4, next) };
    }
    pos = next + 2;
  }
  return null;
}

async function readAll(req: IncomingMessage, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > limit) {
      req.destroy();
      return null;
    }
    chunks.push(c);
  }
  return Buffer.concat(chunks, size);
}

function cookie(req: IncomingMessage, name: string): string | undefined {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return undefined;
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function unauthorized(res: ServerResponse, req: IncomingMessage) {
  req.resume();
  json(res, 401, { detail: 'Sign in first.' });
}

function json(res: ServerResponse, status: number, body: unknown) {
  if (res.headersSent) return;
  const s = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s), 'Cache-Control': 'no-store' });
  res.end(s);
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 8000);
  const server = createMock({ user: process.env.MALSPECTRE_USER ?? '', password: process.env.MALSPECTRE_PASSWORD ?? '' });
  server.requestTimeout = 120_000;
  server.listen(port, () => process.stdout.write(`MalSpectre mock listening on ${port}\n`));
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
