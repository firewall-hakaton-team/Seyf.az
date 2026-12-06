/**
 * Seyf sandbox (bundled static triage). Internal network only: seyf-api is the one caller.
 * On a Windows host with DETONATE=wsb, runnable files are also detonated in Windows Sandbox
 * (./detonate.ts) and the dynamic findings join the static ones.
 * Files live in memory only and are dropped as soon as their verdict is computed. Results (no bytes)
 * are kept for RESULT_TTL_MS so the API can poll them. Nothing about a file is logged.
 *
 *   POST /submit        raw bytes, header X-Filename (URI-encoded), at most 50 MiB  -> 201 { id }
 *   GET  /result/:id    -> { status: 'pending' } | { status: 'done', verdict, findings, sha256, reputation? }
 *
 * With VT_API_KEY set, the file's SHA-256 (never the file) is looked up on VirusTotal (./reputation.ts).
 *   GET  /healthz       -> { ok: true }
 */
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { detonate, DYNAMIC_MALICIOUS, isRunnable, showEnabled, wsbEnabled, type DynamicFinding } from './detonate.ts';
import { lookupReputation, reputationEnabled, REPUTATION_MALICIOUS_AT, type Reputation } from './reputation.ts';
import { triage, type Finding, type Verdict } from './triage.ts';

export const MAX_BYTES = 50 * 1024 * 1024;
const RESULT_TTL_MS = 60 * 60 * 1000;
const MAX_RESULTS = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type AnyFinding = Finding | DynamicFinding | 'DYN_NOT_RUN' | 'REPUTATION_MALICIOUS' | 'REPUTATION_FLAGGED';
type Job =
  | { status: 'pending'; at: number }
  | { status: 'done'; at: number; verdict: Verdict; findings: AnyFinding[]; sha256: string; reputation: Reputation | null };

const RANK: Record<Verdict, number> = { clean: 0, suspicious: 1, malicious: 2 };

/** Engines that already know the file can only raise the verdict: many flags make it malicious, any flag suspicious. */
export function withReputation(r: { verdict: Verdict; findings: AnyFinding[] }, rep: Reputation | null): { verdict: Verdict; findings: AnyFinding[] } {
  if (rep?.status !== 'found') return r;
  const flagged = (rep.malicious ?? 0) + (rep.suspicious ?? 0);
  if (!flagged) return r;
  const many = (rep.malicious ?? 0) >= REPUTATION_MALICIOUS_AT;
  const floor: Verdict = many ? 'malicious' : 'suspicious';
  return {
    verdict: RANK[r.verdict] >= RANK[floor] ? r.verdict : floor,
    findings: [...r.findings, many ? 'REPUTATION_MALICIOUS' : 'REPUTATION_FLAGGED'],
  };
}

const RUN_SECONDS = Number(process.env.DETONATE_RUN_SECONDS ?? 30);
const BOOT_SECONDS = Number(process.env.DETONATE_BOOT_SECONDS ?? 120);

/** Static verdict, then dynamic evidence: persistence makes it malicious; anything it did beyond running makes it suspicious. */
export function combine(staticR: { verdict: Verdict; findings: Finding[] }, dyn: DynamicFinding[] | null): { verdict: Verdict; findings: AnyFinding[] } {
  if (dyn === null) return { verdict: staticR.verdict, findings: [...staticR.findings, 'DYN_NOT_RUN'] };
  const findings: AnyFinding[] = [...staticR.findings, ...dyn];
  const eicar = staticR.findings.includes('EICAR');
  const persists = dyn.some((d) => DYNAMIC_MALICIOUS.has(d));
  const verdict: Verdict = eicar || persists ? 'malicious' : findings.some((f) => f !== 'DYN_EXECUTED') ? 'suspicious' : 'clean';
  return { verdict, findings };
}

export function createSandbox(): Server {
  const jobs = new Map<string, Job>();

  const prune = () => {
    const now = Date.now();
    for (const [id, j] of jobs) if (now - j.at > RESULT_TTL_MS) jobs.delete(id);
    while (jobs.size > MAX_RESULTS) jobs.delete(jobs.keys().next().value as string);
  };

  return createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://sandbox');
    if (url.pathname === '/healthz' && req.method === 'GET') return json(res, 200, { ok: true });
    if (url.pathname === '/submit') {
      if (req.method !== 'POST') return json(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      return void submit(req, res, jobs, prune);
    }
    const m = /^\/result\/([^/]+)$/.exec(url.pathname);
    if (m) {
      if (req.method !== 'GET') return json(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      const id = m[1] ?? '';
      const j = UUID.test(id) ? jobs.get(id) : undefined;
      if (!j) return json(res, 404, { error: 'NOT_FOUND' });
      if (j.status === 'pending') return json(res, 200, { status: 'pending' });
      return json(res, 200, { status: 'done', verdict: j.verdict, findings: j.findings, sha256: j.sha256, ...(j.reputation ? { reputation: j.reputation } : {}) });
    }
    json(res, 404, { error: 'NOT_FOUND' });
  });
}

async function submit(req: IncomingMessage, res: ServerResponse, jobs: Map<string, Job>, prune: () => void) {
  const declared = Number(req.headers['content-length'] ?? NaN);
  if (Number.isFinite(declared) && declared > MAX_BYTES) {
    req.resume();
    return json(res, 413, { error: 'TOO_LARGE' });
  }
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const c of req as AsyncIterable<Buffer>) {
      size += c.length;
      if (size > MAX_BYTES) {
        req.destroy();
        return json(res, 413, { error: 'TOO_LARGE' });
      }
      chunks.push(c);
    }
  } catch {
    return;
  }
  if (size === 0) return json(res, 400, { error: 'EMPTY' });
  const filename = fileName(req.headers['x-filename']);
  const id = randomUUID();
  prune();
  jobs.set(id, { status: 'pending', at: Date.now() });
  json(res, 201, { id });
  // Triage after answering; the bytes go out of scope with this closure.
  setImmediate(async () => {
    const bytes = Buffer.concat(chunks, size);
    chunks.length = 0;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    // the lookup runs while the file is analysed; only the hash leaves
    const reputation = lookupReputation(sha256);
    let r: { verdict: Verdict; findings: AnyFinding[] };
    try {
      const st = triage(bytes, filename);
      r = wsbEnabled() && isRunnable(bytes, filename) && !st.findings.includes('EICAR')
        ? combine(st, await detonate(bytes, filename, { runSeconds: RUN_SECONDS, bootSeconds: BOOT_SECONDS, show: showEnabled() }))
        : st;
    } catch {
      r = { verdict: 'suspicious', findings: [] };
    }
    bytes.fill(0);
    const rep = await reputation;
    r = withReputation(r, rep);
    jobs.set(id, { status: 'done', at: Date.now(), verdict: r.verdict, findings: r.findings, sha256, reputation: rep });
  });
}

function fileName(h: string | string[] | undefined): string {
  const v = Array.isArray(h) ? h[0] : h;
  if (!v) return '';
  let s = v;
  try {
    s = decodeURIComponent(v);
  } catch {}
  return s.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255);
}

function json(res: ServerResponse, status: number, body: unknown) {
  const s = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s), 'Cache-Control': 'no-store' });
  res.end(s);
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 8080);
  const server = createSandbox();
  server.requestTimeout = 120_000;
  const host = process.env.HOST ?? '0.0.0.0';
  server.listen(port, host, () => process.stdout.write(`sandbox listening on ${host}:${port}${wsbEnabled() ? ` (Windows Sandbox detonation on${showEnabled() ? ', window shown' : ''})` : ''}${reputationEnabled() ? ', VirusTotal lookups on' : ''}\n`));
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
