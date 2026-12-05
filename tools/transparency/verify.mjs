#!/usr/bin/env node
// Verify the whole key transparency log (#27) offline: sequence, links, hashes and server signatures.
//
//   node tools/transparency/verify.mjs                      # read the log from the running stack
//   node tools/transparency/verify.mjs --export log.json    # also save it, to verify elsewhere later
//   node tools/transparency/verify.mjs --file log.json --public-key <b64>
//
// The public key defaults to the one derived from TRANSPARENCY_SIGNING_KEY in .env. Exit code 0 when
// every entry verifies, 1 at the first entry that does not (its seq is printed).
import { createHash, createPrivateKey, createPublicKey, verify } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const jcs = (v) =>
  v === null || typeof v !== 'object'
    ? JSON.stringify(v)
    : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${jcs(v[k])}`).join(',')}}`;
const DOMAIN = Buffer.from('seyf-transparency-v1\n');
export const entryHash = (prev, e) =>
  createHash('sha256').update(DOMAIN).update(prev).update(Buffer.from(jcs({ seq: e.seq, ts: e.ts, userId: e.userId, kind: e.kind, krHash: e.krHash }))).digest();

function publicKeyFromSeed(seedB64) {
  const seed = Buffer.from(seedB64, 'base64');
  const priv = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
  return createPublicKey(priv);
}
const keyFromRaw = (b64) => createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(b64, 'base64').toString('base64url') }, format: 'jwk' });

export function verifyLog(entries, pubKey) {
  let prev = Buffer.alloc(32);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.seq !== i + 1) return { ok: false, seq: e.seq, reason: 'SEQ_GAP' };
    if (e.prevHash !== prev.toString('base64')) return { ok: false, seq: e.seq, reason: 'LINK_MISMATCH' };
    const h = entryHash(prev, e);
    if (h.toString('base64') !== e.hash) return { ok: false, seq: e.seq, reason: 'HASH_MISMATCH' };
    if (!verify(null, h, pubKey, Buffer.from(e.sig, 'base64'))) return { ok: false, seq: e.seq, reason: 'BAD_SIGNATURE' };
    prev = h;
  }
  return { ok: true, checked: entries.length };
}

async function fromDatabase() {
  const { psql } = await import('../lib/common.mjs');
  const out = psql(
    `SELECT coalesce(json_agg(json_build_object(
        'seq', seq, 'ts', to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'userId', user_id, 'kind', kind,
        'krHash', CASE WHEN kr_hash IS NULL THEN NULL ELSE encode(kr_hash, 'base64') END,
        'prevHash', encode(prev_hash, 'base64'), 'hash', encode(hash, 'base64'), 'sig', replace(encode(sig, 'base64'), E'\\n', '')
      ) ORDER BY seq), '[]') FROM key_transparency;`,
    { user: 'seyf_owner' },
  );
  return JSON.parse(out.trim());
}

// Run as a script (not imported). pathToFileURL gives file:///C:/... on Windows and encodes spaces.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const file = opt('--file');
  const entries = file ? JSON.parse(readFileSync(file, 'utf8')) : await fromDatabase();
  if (opt('--export')) writeFileSync(opt('--export'), JSON.stringify(entries, null, 1));
  let pub;
  if (opt('--public-key')) pub = keyFromRaw(opt('--public-key'));
  else {
    const { readEnv } = await import('../lib/common.mjs');
    pub = publicKeyFromSeed(readEnv().TRANSPARENCY_SIGNING_KEY);
  }
  const r = verifyLog(entries, pub);
  if (r.ok) console.log(`key transparency log verified: ${r.checked} entries`);
  else console.log(`key transparency log BROKEN at entry ${r.seq} (${r.reason})`);
  process.exit(r.ok ? 0 : 1);
}
