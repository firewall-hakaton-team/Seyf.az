#!/usr/bin/env node
// Attack: a signed-in user who is NOT a recipient tries to read and open
// someone else's transfer. Needs that third user's access token.
//   TOKEN=$(node tools/smoke/oidc-login.mjs kamran --print-token) \
//     node tools/attack/cross-user-open.mjs <transferId>
// Expected: GET /api/transfers/:id -> 404 (same as a missing id), POST open ->
// 410, download-url -> 410, revoke -> 404, and the recipients' counters unchanged.
import { randomUUID } from 'node:crypto';
import { ORIGINS, UUID_RE, psql, request } from '../lib/common.mjs';

const id = process.argv[2];
const token = process.env.TOKEN;
if (!id || !UUID_RE.test(id) || !token) {
  console.error('usage: TOKEN=<non-recipient access token> cross-user-open.mjs <transferId>');
  process.exit(2);
}
const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
const counters = () => psql('SELECT coalesce(string_agg(user_id || \':\' || opens_used || \':\' || (sealed_key IS NOT NULL), \',\' ORDER BY user_id), \'\') FROM recipient WHERE transfer_id = :\'tid\'::uuid;\n', { vars: { tid: id } }).out;

const before = counters();
const missing = randomUUID();
const cases = [
  ['GET', `/api/transfers/${id}`, undefined, 404],
  ['GET', `/api/transfers/${missing}`, undefined, 404],
  ['POST', `/api/transfers/${id}/open`, '{}', 410],
  ['POST', `/api/transfers/${missing}/open`, '{}', 410],
  ['POST', `/api/transfers/${id}/download-url`, '{}', 410],
  ['POST', `/api/transfers/${id}/complete`, '{}', 404],
  ['DELETE', `/api/transfers/${id}/recipients/${randomUUID()}`, undefined, 404],
];
let bad = 0;
const bodies = new Map();
for (const [method, path, body, want] of cases) {
  const res = await request(`${ORIGINS.app}${path}`, { method, headers: auth, body });
  const ok = res.status === want;
  if (!ok) bad++;
  bodies.set(`${method} ${want}`, (bodies.get(`${method} ${want}`) ?? new Set()).add(res.body.toString()));
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${method} ${path.replace(id, ':id').replace(missing, ':missing')} -> ${res.status} (want ${want})`);
}
for (const [k, set] of bodies) {
  if (set.size > 1) { bad++; console.log(`  FAIL  ${k}: response bodies differ between a real and a missing id`); }
}
const after = counters();
const same = before === after;
if (!same) bad++;
console.log(`  ${same ? 'PASS' : 'FAIL'}  recipient counters and sealed keys unchanged`);
process.exit(bad ? 1 : 0);
