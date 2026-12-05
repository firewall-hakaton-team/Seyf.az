#!/usr/bin/env node
// Presigned PUT/GET through Caddy with the Host header untouched, signed the
// way the API signs (ContentType + ContentLength + If-None-Match bound into the
// signature), plus the forced response headers on the store origin.
//
//   node tools/smoke/store-presign.mjs [--create-bucket]
//
// --create-bucket creates S3_BUCKET with the app-origin CORS rule when it is
// missing (normally the API does this at boot). The test object is deleted.
import { randomBytes, randomUUID } from 'node:crypto';
import { BUCKET, ORIGINS, request, s3Client, reporter } from '../lib/common.mjs';

const r = reporter('Store through https://s3.seyf.localhost');
const { CreateBucketCommand, HeadBucketCommand, PutBucketCorsCommand, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand } =
  await import('@aws-sdk/client-s3');
const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner');
const s3 = await s3Client();

let exists = true;
try { await s3.send(new HeadBucketCommand({ Bucket: BUCKET })); } catch { exists = false; }
if (!exists) {
  if (!process.argv.includes('--create-bucket')) { r.fail(`bucket ${BUCKET} missing (run with --create-bucket, or boot the API)`); r.done(); }
  await s3.send(new CreateBucketCommand({ Bucket: BUCKET }));
  await s3.send(new PutBucketCorsCommand({ Bucket: BUCKET, CORSConfiguration: { CORSRules: [{
    AllowedOrigins: [ORIGINS.app], AllowedMethods: ['GET', 'PUT', 'HEAD'],
    AllowedHeaders: ['content-type', 'content-length', 'if-none-match', 'x-amz-*'],
    ExposeHeaders: ['ETag'], MaxAgeSeconds: 600 }] } }));
  r.info(`created bucket ${BUCKET} with CORS for ${ORIGINS.app}`);
}

const Key = randomUUID();
const body = randomBytes(4096);
try {
  const putUrl = await getSignedUrl(s3, new PutObjectCommand({
    Bucket: BUCKET, Key, ContentType: 'application/octet-stream', ContentLength: body.length, IfNoneMatch: '*',
  }), {
    expiresIn: 300,
    signableHeaders: new Set(['content-type', 'content-length', 'if-none-match']),
    unhoistableHeaders: new Set(['content-type', 'content-length', 'if-none-match']),
  });
  r.check(putUrl.startsWith(`${ORIGINS.store}/${BUCKET}/`), 'presigned URL is path-style on the public store origin');
  const hdrs = { 'content-type': 'application/octet-stream', 'content-length': String(body.length), 'if-none-match': '*' };

  // CORS preflight the browser will send
  const pre = await request(putUrl, { method: 'OPTIONS', headers: {
    origin: ORIGINS.app, 'access-control-request-method': 'PUT', 'access-control-request-headers': 'content-type,if-none-match' } });
  r.check(pre.status === 200 && pre.headers['access-control-allow-origin'] === ORIGINS.app,
    'CORS preflight allows exactly the app origin', `${pre.status} ${pre.headers['access-control-allow-origin']}`);
  const preBad = await request(putUrl, { method: 'OPTIONS', headers: {
    origin: 'https://evil.example', 'access-control-request-method': 'PUT' } });
  r.check(!preBad.headers['access-control-allow-origin'], 'CORS preflight from another origin gets no allow-origin',
    String(preBad.headers['access-control-allow-origin']));

  let res = await request(putUrl, { method: 'PUT', headers: { ...hdrs, origin: ORIGINS.app }, body });
  r.check(res.status === 200, 'presigned PUT succeeds through Caddy (Host untouched)', `${res.status} ${res.body.toString().slice(0, 200)}`);
  r.check(!!res.headers.etag, 'ETag is returned', String(res.headers.etag));
  r.check(res.headers['access-control-expose-headers']?.toLowerCase().includes('etag') ?? false, 'ETag is exposed to the app via CORS',
    String(res.headers['access-control-expose-headers']));

  res = await request(putUrl, { method: 'PUT', headers: hdrs, body });
  r.check(res.status === 412, 'second PUT on the same URL is refused (write-once, 412)', String(res.status));

  res = await request(putUrl, { method: 'PUT', headers: { ...hdrs, 'content-length': '10' }, body: body.subarray(0, 10) });
  r.check(res.status === 403, 'PUT with a different size is refused (size is signed)', String(res.status));

  res = await request(putUrl, { method: 'PUT', headers: { ...hdrs, 'content-type': 'text/html' }, body });
  r.check(res.status === 403, 'PUT with a different content type is refused (type is signed)', String(res.status));

  const getUrl = await getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key }), { expiresIn: 90 });
  res = await request(getUrl, { headers: { origin: ORIGINS.app } });
  r.check(res.status === 200 && Buffer.compare(res.body, body) === 0, 'presigned GET returns the exact bytes', String(res.status));
  const h = res.headers;
  r.check(h['content-type'] === 'application/octet-stream', 'forced Content-Type: application/octet-stream', h['content-type']);
  r.check(h['content-disposition'] === 'attachment', 'forced Content-Disposition: attachment', h['content-disposition']);
  r.check(h['x-content-type-options'] === 'nosniff', 'X-Content-Type-Options: nosniff', h['x-content-type-options']);
  r.check(h['content-security-policy'] === "sandbox; default-src 'none'", "Content-Security-Policy: sandbox; default-src 'none'", h['content-security-policy']);
  r.check(!h.server && !h.via, 'no Server or Via banner', `${h.server} ${h.via}`);
  r.check(/max-age=31536000/.test(h['strict-transport-security'] ?? ''), 'HSTS present');
  r.check(h['access-control-allow-origin'] === ORIGINS.app, 'GET carries CORS for the app origin', String(h['access-control-allow-origin']));

  const tampered = getUrl.replace(/X-Amz-Signature=([0-9a-f])/, (_, c) => `X-Amz-Signature=${c === '0' ? '1' : '0'}`);
  res = await request(tampered);
  r.check(res.status === 403, 'GET with a tampered signature is refused', String(res.status));
  res = await request(`${ORIGINS.store}/${BUCKET}/${Key}`);
  r.check(res.status === 403, 'unsigned GET of an existing object is refused', String(res.status));
} finally {
  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key }));
  let gone = false;
  try { await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key })); } catch { gone = true; }
  r.check(gone, 'test object deleted');
}
r.done();
