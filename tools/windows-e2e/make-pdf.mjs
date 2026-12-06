// Writes fixtures/Annual report 2026.pdf: a small, valid, deterministic one-page PDF (no dates, no random ids).
//   node tools/windows-e2e/make-pdf.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const lines = ['Annual report 2026', 'Revenue: 4.2m AZN', 'Prepared for the Seyf Windows E2E'];
const esc = (l) => l.replace(/[()\\]/g, '\\$&');
const content = 'BT /F1 16 Tf 72 720 Td ' + lines.map((l, i) => `${i ? '0 -26 Td ' : ''}(${esc(l)}) Tj `).join('') + 'ET';
const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
let out = '%PDF-1.4\n';
const offs = [];
objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
const x = out.length;
out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') +
  `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
fs.writeFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'Annual report 2026.pdf'), Buffer.from(out, 'latin1'));
