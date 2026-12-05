#!/usr/bin/env node
// Attack: an operator with database access rewrites history AND rebuilds the hash chain so that it
// verifies again. Changes one event's detail, then recomputes every hash from the start.
// Expected: GET /api/audit/verify says the chain is intact (that is the point of the attack), but
// every external anchor written before the rebuild no longer matches (auditor page, #28).
//
//   node tools/attack/rebuild-audit-chain.mjs <seq>
import { createHash } from 'node:crypto';
import { psql } from '../lib/common.mjs';

const seq = Number(process.argv[2]);
if (!Number.isSafeInteger(seq) || seq < 1) {
  console.error('usage: node tools/attack/rebuild-audit-chain.mjs <seq>');
  process.exit(2);
}

// JCS (RFC 8785) for the audit event shape: objects with sorted keys, scalar values.
const jcs = (v) =>
  v === null || typeof v !== 'object'
    ? JSON.stringify(v)
    : Array.isArray(v)
      ? `[${v.map(jcs).join(',')}]`
      : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${jcs(v[k])}`).join(',')}}`;
const DOMAIN = Buffer.from('seyf-audit-v1\n');
const hashOf = (prev, e) =>
  createHash('sha256').update(DOMAIN).update(prev).update(Buffer.from(jcs({ seq: e.seq, ts: e.ts, actor: e.actor, action: e.action, detail: e.detail }))).digest();

const rows = JSON.parse(
  psql(
    `SELECT coalesce(json_agg(t ORDER BY t.seq), '[]') FROM (
       SELECT seq, to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ts, actor, action, detail
       FROM audit_event) t;`,
    { user: 'seyf_owner' },
  ).trim(),
);
const target = rows.find((r) => r.seq === seq);
if (!target) {
  console.error(`no audit event with seq ${seq}`);
  process.exit(1);
}
target.detail = { ...target.detail, rewritten: true };

let prev = Buffer.alloc(32);
const updates = [];
for (const r of rows) {
  const h = hashOf(prev, r);
  updates.push(`(${r.seq}, '${JSON.stringify(r.detail).replace(/'/g, "''")}'::jsonb, '\\x${prev.toString('hex')}'::bytea, '\\x${h.toString('hex')}'::bytea)`);
  prev = h;
}
psql(
  `BEGIN;
   ALTER TABLE audit_event DISABLE TRIGGER USER;
   UPDATE audit_event a SET detail = v.detail, prev_hash = v.prev_hash, hash = v.hash
     FROM (VALUES ${updates.join(',\n')}) AS v(seq, detail, prev_hash, hash) WHERE a.seq = v.seq;
   ALTER TABLE audit_event ENABLE TRIGGER USER;
   COMMIT;`,
  { user: 'seyf_owner' },
);
console.log(`rewrote event ${seq} and rebuilt ${rows.length} hashes. /api/audit/verify now passes; earlier anchors do not match.`);
