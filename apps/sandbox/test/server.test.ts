import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createSandbox, MAX_BYTES } from '../src/server.ts';
import { EICAR } from './zipkit.ts';

let base = '';
const server = createSandbox();
before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

async function result(id: string) {
  for (let i = 0; i < 50; i++) {
    const r = await (await fetch(`${base}/result/${id}`)).json();
    if (r.status === 'done') return r;
    await new Promise((s) => setTimeout(s, 20));
  }
  throw new Error('no result');
}

test('submit then poll: EICAR is malicious, with the sha256 of the bytes', async () => {
  const s = await fetch(`${base}/submit`, { method: 'POST', headers: { 'X-Filename': encodeURIComponent('eicar.com.txt') }, body: EICAR });
  assert.equal(s.status, 201);
  const { id } = await s.json();
  assert.match(id, /^[0-9a-f-]{36}$/);
  const r = await result(id);
  assert.deepEqual(r, {
    status: 'done',
    verdict: 'malicious',
    findings: ['EICAR'],
    sha256: (await import('node:crypto')).createHash('sha256').update(EICAR).digest('hex'),
  });
});

test('a URI-encoded file name with non-Latin letters is read', async () => {
  const s = await fetch(`${base}/submit`, { method: 'POST', headers: { 'X-Filename': encodeURIComponent('hesabat-ə.pdf.exe') }, body: 'x' });
  const r = await result((await s.json()).id);
  assert.deepEqual(r.findings, ['DOUBLE_EXTENSION']);
});

test('over 50 MiB is refused with 413 by Content-Length', async () => {
  const r = await fetch(`${base}/submit`, { method: 'POST', body: new Uint8Array(MAX_BYTES + 1) });
  assert.equal(r.status, 413);
});

test('empty body is 400; unknown or malformed result id is 404; wrong methods are 405', async () => {
  assert.equal((await fetch(`${base}/submit`, { method: 'POST', body: '' })).status, 400);
  assert.equal((await fetch(`${base}/result/6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60`)).status, 404);
  assert.equal((await fetch(`${base}/result/../../etc/passwd`)).status, 404);
  assert.equal((await fetch(`${base}/submit`)).status, 405);
  assert.equal((await fetch(`${base}/nope`)).status, 404);
});

test('healthz', async () => {
  const r = await fetch(`${base}/healthz`);
  assert.deepEqual([r.status, await r.json()], [200, { ok: true }]);
});
