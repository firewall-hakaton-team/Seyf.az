#!/usr/bin/env node
// Blindness test: the server side must never hold a canary that only the
// browser saw. Searches, for the canary in plain text, base64 (all three
// alignments, standard and url-safe) and hex (both cases):
//   1. every object in every bucket, fetched with the S3 API and operator credentials
//   2. the raw object-store data volume (read-only mount, no network)
//   3. a pg_dump of database seyf
//   4. the logs of every service (docker compose logs)
//   5. every notification mail held by the demo mail catcher (raw RFC 822 source)
//
//   node tools/blindness/run.mjs <canary>               (or CANARY=... env)
//   node tools/blindness/run.mjs <canary> --negative-control
//        plants the canary in a test object first and expects to FIND it
//        (proves the search works), then deletes the object.
// Exit code: 0 = canary absent (or, in negative-control mode, found); 1 otherwise.
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { BUCKET, DB, ORIGINS, compose, readEnv, request, s3Client } from '../lib/common.mjs';

const args = process.argv.slice(2);
const negative = args.includes('--negative-control');
const canary = args.find((a) => !a.startsWith('--')) ?? process.env.CANARY;
if (!canary || Buffer.byteLength(canary) < 12) {
  console.error('usage: run.mjs <canary of at least 12 bytes> [--negative-control]   (or CANARY env)');
  process.exit(2);
}

/** Every byte pattern under which the canary could be stored. */
function patterns(text) {
  const raw = Buffer.from(text, 'utf8');
  const out = new Map();
  const add = (label, s) => { if (s.length >= 8 && !out.has(s)) out.set(s, label); };
  add('plain', text);
  add('hex', raw.toString('hex'));
  add('HEX', raw.toString('hex').toUpperCase());
  for (let k = 0; k < 3; k++) {
    const part = raw.subarray(k);
    const whole = Math.floor(part.length / 3) * 4; // characters that do not depend on what follows
    add(`base64@${k}`, part.toString('base64').slice(0, whole));
    add(`base64url@${k}`, part.toString('base64url').slice(0, whole));
  }
  return [...out.entries()].map(([needle, label]) => ({ label, needle: Buffer.from(needle, 'latin1') }));
}
const PATTERNS = patterns(canary);
const hits = [];
function scan(where, buf) {
  for (const { label, needle } of PATTERNS) if (buf.indexOf(needle) !== -1) hits.push(`${where} [${label}]`);
}

console.log(`Blindness test${negative ? ' (NEGATIVE CONTROL)' : ''}: ${PATTERNS.length} encodings of a ${Buffer.byteLength(canary)}-byte canary`);

const s3 = await s3Client();
const { ListBucketsCommand, ListObjectsV2Command, GetObjectCommand, PutObjectCommand, DeleteObjectCommand, CreateBucketCommand } = await import('@aws-sdk/client-s3');

let plantedKey;
if (negative) {
  plantedKey = `blindness-negative-control/${randomUUID()}`;
  try { await s3.send(new CreateBucketCommand({ Bucket: BUCKET })); } catch { /* exists */ }
  await s3.send(new PutObjectCommand({
    Bucket: BUCKET, Key: plantedKey, ContentType: 'application/octet-stream',
    Body: Buffer.concat([Buffer.from('padding-'), Buffer.from(canary), Buffer.from('-padding')]),
  }));
  console.log(`  planted the canary in s3://${BUCKET}/${plantedKey}`);
}

try {
  // 1. S3 API: every object in every bucket
  let objects = 0;
  const buckets = (await s3.send(new ListBucketsCommand({}))).Buckets ?? [];
  for (const { Name } of buckets) {
    let token;
    do {
      const page = await s3.send(new ListObjectsV2Command({ Bucket: Name, ContinuationToken: token }));
      for (const o of page.Contents ?? []) {
        const res = await s3.send(new GetObjectCommand({ Bucket: Name, Key: o.Key }));
        scan(`s3://${Name}/${o.Key}`, Buffer.from(await res.Body.transformToByteArray()));
        objects++;
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }
  console.log(`  searched ${objects} objects in ${buckets.length} buckets through the S3 API`);

  // 2. Raw store volume, mounted read-only into a throw-away container with no network
  const vol = `${process.env.COMPOSE_PROJECT_NAME || 'seyf'}_store-data`; // the stack under test, not always the default project
  // Reuses the pinned Postgres image (already present) for its grep; no extra pull.
  const pgImage = 'postgres:18.7-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71';
  const grepArgs = ['run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
    '--user', '10001:10001', '-v', `${vol}:/vol:ro`, '--entrypoint', 'grep', pgImage, '-r', '-a', '-l', '-F'];
  for (const { needle } of PATTERNS) grepArgs.push('-e', needle.toString('latin1'));
  grepArgs.push('/vol');
  const g = spawnSync('docker', grepArgs, { encoding: 'utf8' });
  if (g.status === 0) for (const f of g.stdout.trim().split('\n')) hits.push(`volume ${vol}:${f.replace('/vol', '')}`);
  else if (g.status !== 1) throw new Error(`volume scan failed: ${g.stderr.trim()}`);
  console.log(`  searched the raw volume ${vol}`);

  // 3. pg_dump of database seyf (bytea is dumped as hex, which the hex patterns cover)
  const dump = compose(['exec', '-T', 'postgres', 'pg_dump', '-U', 'postgres', '--no-owner', DB]);
  if (dump.status !== 0) throw new Error(`pg_dump failed: ${dump.stderr.trim()}`);
  scan(`pg_dump ${DB}`, dump.stdout);
  console.log(`  searched a ${dump.stdout.length}-byte pg_dump of ${DB}`);

  // 4. Logs of every service, including stopped one-shot containers
  const logs = compose(['logs', '--no-color', '--timestamps']);
  if (logs.status !== 0) throw new Error(`docker compose logs failed: ${logs.stderr.trim()}`);
  for (const line of logs.stdout.toString('latin1').split('\n')) {
    scan(`log of ${line.split(/\s+\|/)[0].trim()}`, Buffer.from(line, 'latin1'));
  }
  console.log(`  searched ${logs.stdout.length} bytes of service logs`);

  // 5. Notification mail: the raw source of every message the demo mail catcher holds
  const mailPass = readEnv().MAIL_UI_PASSWORD;
  if (mailPass) {
    const authz = { authorization: `Basic ${Buffer.from(`demo:${mailPass}`).toString('base64')}` };
    const list = await request(`${ORIGINS.mail}/api/v1/messages?limit=1000`, { headers: authz });
    if (list.status !== 200) throw new Error(`mail catcher list failed: HTTP ${list.status}`);
    const messages = JSON.parse(list.body.toString()).messages ?? [];
    for (const m of messages) {
      const raw = await request(`${ORIGINS.mail}/api/v1/message/${encodeURIComponent(m.ID)}/raw`, { headers: authz });
      if (raw.status !== 200) throw new Error(`mail catcher raw failed: HTTP ${raw.status}`);
      scan(`mail ${m.ID}`, raw.body);
    }
    console.log(`  searched ${messages.length} notification mail(s) in the mail catcher`);
  } else {
    console.log('  no MAIL_UI_PASSWORD in .env: mail catcher not searched');
  }
} finally {
  if (plantedKey) {
    await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: plantedKey }));
    console.log(`  removed the planted object`);
  }
}

const unique = [...new Set(hits)];
if (negative) {
  const found = unique.some((h) => plantedKey && h.includes(plantedKey));
  console.log(found ? `\nPASS  negative control: the planted canary was found:\n  ${unique.join('\n  ')}`
    : '\nFAIL  negative control: the planted canary was NOT found; the search is broken');
  process.exit(found ? 0 : 1);
}
if (unique.length) {
  console.log(`\nFAIL  the canary was found in ${unique.length} place(s):\n  ${unique.join('\n  ')}`);
  process.exit(1);
}
console.log('\nPASS  the canary was not found in objects, the store volume, the database, any log or any mail');
