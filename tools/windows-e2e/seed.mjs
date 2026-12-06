// Seeds Leyla's "My files" with the fixtures the Windows E2E expects (idempotent; run against the compose stack):
//
//   /Projects/  /Finance/Budget 2027.csv  /Design/Logo brief.txt  /Broken/Broken ciphertext.bin (tampered)
//   /Notes.md  /Annual report 2026.pdf
//
//   node tools/windows-e2e/seed.mjs
//
// Encrypted with @seyf/crypto exactly as the web app does. "Broken ciphertext.bin" has one flipped ciphertext byte, so
// every client must refuse to show any of it. Prints no secrets.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { client, drive, login, sha256, unlock } from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixture = (n) => new Uint8Array(fs.readFileSync(path.join(HERE, 'fixtures', n)));
const text = (s) => new TextEncoder().encode(s);
const BROKEN_MARKER = 'SEYF-BROKEN-PLAINTEXT-MUST-NOT-APPEAR';

const api = client(await login(process.env.SEYF_USER ?? 'leyla'));
const keys = await unlock(process.env.SEYF_USER ?? 'leyla', api);
const d = drive(api, keys);

const projects = await d.mkdir(undefined, 'Projects');
const finance = await d.mkdir(undefined, 'Finance');
const design = await d.mkdir(undefined, 'Design');
const broken = await d.mkdir(undefined, 'Broken');

// Leftovers from an earlier E2E run.
for (const n of ['from-windows.txt', 'from-windows renamed.txt']) {
  const f = await d.find(projects.id, n);
  if (f) await api.remove(f.id);
}

await d.put(undefined, 'Notes.md', fixture('Notes.md'), 'text/markdown');
await d.put(undefined, 'Annual report 2026.pdf', fixture('Annual report 2026.pdf'), 'application/pdf');
await d.put(finance.id, 'Budget 2027.csv', text('item,amount\nservers,1200\nlicences,800\n'), 'text/csv');
await d.put(design.id, 'Logo brief.txt', text('Logo: a quiet shield. Colours: teal on white.\n'), 'text/plain');
await d.put(broken.id, 'Broken ciphertext.bin', text(`${BROKEN_MARKER}\n`.repeat(64)), 'application/octet-stream', { tamper: true });

// Read back through the same path the web app uses.
const notes = await d.find(undefined, 'Notes.md');
if (sha256(await d.get(notes)) !== sha256(fixture('Notes.md'))) throw new Error('seed read-back mismatch');
let refused = false;
try {
  await d.get(await d.find(broken.id, 'Broken ciphertext.bin'));
} catch {
  refused = true;
}
if (!refused) throw new Error('tampered fixture decrypted; the seed is wrong');

console.log('seeded: Projects, Finance, Design, Broken, Notes.md, Annual report 2026.pdf (Broken ciphertext.bin fails closed)');
