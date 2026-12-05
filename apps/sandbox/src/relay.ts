/**
 * Relay to a Windows Sandbox detonator on the Docker host (#67). Windows Sandbox can only run on the
 * host, but seyf-api sits on internal-only networks and must stay there. This relay takes the
 * sandbox's place on the `sandbox` network (alias seyf-sandbox) and forwards the three sandbox routes,
 * and nothing else, to one fixed upstream: UPSTREAM, e.g. http://host.docker.internal:8090.
 * Bytes pass through in memory and are not logged. See docs/windows-sandbox.md.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { MAX_BYTES } from './server.ts';

const UPSTREAM = (process.env.UPSTREAM ?? '').replace(/\/+$/, '');
const ROUTE = /^\/(submit|healthz|result\/[0-9a-f-]{36})$/;

async function body(req: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    n += c.length;
    if (n > MAX_BYTES) return null;
    chunks.push(c);
  }
  return Buffer.concat(chunks, n);
}

function send(res: ServerResponse, status: number, text: string) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(text);
}

export function createRelay(upstream: string) {
  return createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://relay').pathname;
    if (!ROUTE.test(path)) return send(res, 404, '{"error":"NOT_FOUND"}');
    const post = path === '/submit';
    if (req.method !== (post ? 'POST' : 'GET')) return send(res, 405, '{"error":"METHOD_NOT_ALLOWED"}');
    let data: Buffer | null = null;
    if (post) {
      data = await body(req).catch(() => null);
      if (!data) return send(res, 413, '{"error":"TOO_LARGE"}');
    }
    try {
      const headers: Record<string, string> = {};
      if (post) {
        headers['content-type'] = 'application/octet-stream';
        const name = req.headers['x-filename'];
        if (typeof name === 'string') headers['x-filename'] = name;
      }
      const r = await fetch(`${upstream}${path}`, { method: req.method, headers, body: data ? (data as Uint8Array<ArrayBuffer>) : undefined, redirect: 'error', signal: AbortSignal.timeout(30_000) });
      send(res, r.status, await r.text());
    } catch {
      send(res, 502, '{"error":"UPSTREAM"}');
    } finally {
      data?.fill(0);
    }
  });
}

if (import.meta.main) {
  if (!/^https?:\/\/[^/]+$/.test(UPSTREAM)) {
    process.stderr.write('UPSTREAM must be http(s)://host:port\n');
    process.exit(1);
  }
  const server = createRelay(UPSTREAM);
  server.listen(Number(process.env.PORT ?? 8080), () => process.stdout.write('sandbox relay ready\n'));
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
