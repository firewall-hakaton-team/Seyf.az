// Asserts the production builds of apps/web and apps/viewer meet the CSP and hygiene rules.
// Run after `npm run build -w @seyf/web` and `npm run build -w @seyf/viewer`.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..', '..');
const failures = [];
const files = (dir) => fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f))).filter((f) => fs.statSync(f).isFile());

function check(app, rules) {
  const dir = path.join(root, app, 'dist');
  if (!fs.existsSync(dir)) return failures.push(`${app}: dist missing`);
  const all = files(dir);
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) failures.push(`${app}: inline <script> in index.html`);
  if (/<style[\s>]/i.test(html) || /\sstyle=/i.test(html)) failures.push(`${app}: inline style in index.html`);
  if (all.some((f) => f.endsWith('.map'))) failures.push(`${app}: source map file shipped`);
  for (const f of all.filter((x) => /\.(js|mjs|css|html)$/.test(x))) {
    const s = fs.readFileSync(f, 'utf8');
    if (s.includes('sourceMappingURL')) failures.push(`${app}: sourceMappingURL in ${path.basename(f)}`);
    if (/serviceWorker\s*\.\s*register/.test(s)) failures.push(`${app}: service worker registration in ${path.basename(f)}`);
    for (const [re, why] of rules) if (re.test(s)) failures.push(`${app}: ${why} (${path.basename(f)})`);
  }
  console.log(`${app}: ${all.length} files checked`);
}

check('apps/web', [
  [/harness/i, 'test-harness code in a production build'],
  [/pdfjs|pdf\.worker|GlobalWorkerOptions/, 'pdf.js in the main app bundle'],
  [/dangerouslySetInnerHTML\s*:/, 'dangerouslySetInnerHTML usage'],
]);
check('apps/viewer', [
  [/quickjs/i, 'quickjs shipped'],
  [/pdf\.sandbox/, 'pdf.sandbox shipped'],
  [/pdf_viewer|viewer\.html/, 'Mozilla viewer shipped'],
]);

// pdf.js core keeps the AnnotationLayer/TextLayer class definitions in its single module (not
// tree-shakeable); what matters is that the viewer never uses them. Check our own source.
for (const f of files(path.join(root, 'apps/viewer/src'))) {
  const s = fs.readFileSync(f, 'utf8');
  if (/\b(AnnotationLayer|TextLayer|XfaLayer|AnnotationEditorLayer)\b/.test(s)) failures.push(`apps/viewer: ${path.basename(f)} uses a pdf.js DOM layer`);
  if (/pdf_viewer|pdf\.sandbox|quickjs/.test(s) && !f.endsWith('pdf.ts')) failures.push(`apps/viewer: ${path.basename(f)} imports a forbidden pdf.js module`);
}

if (failures.length) {
  console.error(failures.map((f) => `FAIL ${f}`).join('\n'));
  process.exit(1);
}
console.log('dist checks passed');
