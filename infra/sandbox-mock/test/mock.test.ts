import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { classify, createMock, filePart, MAX_BYTES } from '../server.ts';

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$' + 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
const creds = { user: 'seyf-test', password: 'pw-for-tests-only' };
const server = createMock(creds);
let base = '';
before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

async function session(): Promise<string> {
  const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: creds.user, password: creds.password }) });
  assert.equal(r.status, 200);
  const c = r.headers.get('set-cookie') ?? '';
  assert.match(c, /^session=[A-Za-z0-9_-]{43}; HttpOnly/);
  return c.split(';')[0] ?? '';
}
function upload(cookie: string, name: string, bytes: Buffer | string) {
  const fd = new FormData();
  fd.append('file', new Blob([typeof bytes === 'string' ? bytes : new Uint8Array(bytes)]), name);
  return fetch(`${base}/api/analyses`, { method: 'POST', headers: { cookie }, body: fd });
}

test('classify: EICAR malicious, MZ suspicious, anything else clean', () => {
  assert.equal(classify(Buffer.from(EICAR, 'latin1')).label, 'malicious');
  assert.equal(classify(Buffer.from('MZ\x90\x00', 'latin1')).label, 'suspicious');
  assert.deepEqual(classify(Buffer.from('%PDF-1.4 hello')), { label: 'clean', score: 0, reasons: [] });
});

test('without a session: 401 Sign in first; wrong credentials: 401', async () => {
  const r = await upload('', 'a.txt', 'x');
  assert.deepEqual([r.status, await r.json()], [401, { detail: 'Sign in first.' }]);
  const g = await fetch(`${base}/api/analyses/6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60`);
  assert.equal(g.status, 401);
  const bad = await fetch(`${base}/api/auth/login`, { method: 'POST', body: JSON.stringify({ username: creds.user, password: 'nope' }) });
  assert.equal(bad.status, 401);
  assert.equal(bad.headers.get('set-cookie'), null);
});

test('upload then poll: EICAR is malicious and complete at once, with the file sha256', async () => {
  const c = await session();
  const r = await upload(c, 'eicar.com.txt', EICAR);
  assert.equal(r.status, 201);
  const a = await r.json();
  assert.match(a.analysis_id, /^[0-9a-f-]{36}$/);
  assert.equal(a.status, 'complete');
  assert.equal(a.verdict.label, 'malicious');
  assert.equal(a.dynamic.status, 'skipped');
  assert.equal(a.file.sha256, createHash('sha256').update(EICAR).digest('hex'));
  assert.equal(a.file.name, 'eicar.com.txt');
  const g = await fetch(`${base}/api/analyses/${a.analysis_id}`, { headers: { cookie: c } });
  assert.deepEqual(await g.json(), a);
});

test('MZ header is suspicious; a clean PDF is clean', async () => {
  const c = await session();
  assert.equal((await (await upload(c, 'setup.exe', Buffer.from('MZ\x90\x00rest', 'latin1'))).json()).verdict.label, 'suspicious');
  assert.equal((await (await upload(c, 'report.pdf', '%PDF-1.4\n%%EOF')).json()).verdict.label, 'clean');
});

test('over 50 MiB is 413; no file part is 422; unknown id is 404; wrong method 405', async () => {
  const c = await session();
  assert.equal((await upload(c, 'big.bin', Buffer.alloc(MAX_BYTES + 1))).status, 413);
  const noFile = new FormData();
  noFile.append('other', 'x');
  assert.equal((await fetch(`${base}/api/analyses`, { method: 'POST', headers: { cookie: c }, body: noFile })).status, 422);
  assert.equal((await fetch(`${base}/api/analyses/6f1c2b3a-4d5e-4f60-8a71-9b2c3d4e5f60`, { headers: { cookie: c } })).status, 404);
  assert.equal((await fetch(`${base}/api/analyses`, { headers: { cookie: c } })).status, 405);
});

test('multipart parser: filename* and quoted boundary', () => {
  const body = Buffer.from('--b1\r\nContent-Disposition: form-data; name="file"; filename="x"; filename*=UTF-8\'\'hesabat-%C9%99.pdf\r\n\r\nDATA\r\n--b1--\r\n');
  const p = filePart('multipart/form-data; boundary="b1"', body);
  assert.equal(p?.filename, 'hesabat-ə.pdf');
  assert.equal(p?.data.toString(), 'DATA');
});
