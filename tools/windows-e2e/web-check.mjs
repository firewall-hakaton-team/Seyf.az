// Checks a path in Leyla's drive from the web side: lists and decrypts with @seyf/crypto, the code the web Explorer runs.
//
//   node tools/windows-e2e/web-check.mjs present "Projects/from-windows.txt" <sha256-hex>
//   node tools/windows-e2e/web-check.mjs absent  "Projects/from-windows.txt"
//
// Exit 0 when the expectation holds. Prints names and hashes only, never content.
import { client, drive, login, sha256, unlock } from './lib.mjs';

const [mode, rel, want] = process.argv.slice(2);
if (!['present', 'absent'].includes(mode) || !rel || (mode === 'present' && !/^[0-9a-f]{64}$/.test(want ?? ''))) {
  console.error('usage: web-check.mjs present <path> <sha256> | absent <path>');
  process.exit(2);
}
const user = process.env.SEYF_USER ?? 'leyla';
const api = client(await login(user));
const d = drive(api, await unlock(user, api));

const parts = rel.split(/[\\/]/).filter(Boolean);
let dirId;
let node = null;
for (const [i, name] of parts.entries()) {
  node = await d.find(dirId, name);
  if (!node || (i < parts.length - 1 && !node.isDir)) { node = null; break; }
  dirId = node.id;
}

if (mode === 'absent') {
  console.log(node ? `FAIL  ${rel} still exists` : `PASS  ${rel} is gone`);
  process.exit(node ? 1 : 0);
}
if (!node) {
  console.log(`FAIL  ${rel} not found`);
  process.exit(1);
}
const got = sha256(await d.get(node));
console.log(got === want ? `PASS  ${rel} decrypts in the web client (sha256 ${got})` : `FAIL  ${rel} sha256 ${got}, expected ${want}`);
process.exit(got === want ? 0 : 1);
