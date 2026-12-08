import assert from 'node:assert/strict';
import { test } from 'node:test';
import { triage } from '../src/triage.ts';
import { archiveReader, readEntry, listEntries, MAX_ENTRY_BYTES } from '../src/zip.ts';
import { EICAR, docx, rels, zip } from './zipkit.ts';

const t = (bytes: Buffer | string, name = 'file.bin') => triage(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, 'latin1'), name);

function pe(): Buffer {
  const b = Buffer.alloc(256);
  b.write('MZ', 0, 'latin1');
  b.writeUInt32LE(0x80, 0x3c);
  b.write('PE\0\0', 0x80, 'latin1');
  return b;
}

test('clean text, clean PDF and clean DOCX are clean', () => {
  assert.deepEqual(t('Quarterly report. Nothing to see.', 'report.txt'), { verdict: 'clean', findings: [] });
  assert.deepEqual(t('%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n%%EOF', 'report.pdf'), { verdict: 'clean', findings: [] });
  assert.deepEqual(t(docx(), 'contract.docx'), { verdict: 'clean', findings: [] });
  assert.deepEqual(t(docx({}, true), 'contract.docx'), { verdict: 'clean', findings: [] });
});

test('EICAR test string is malicious, also inside a zip', () => {
  assert.deepEqual(t(EICAR, 'eicar.com.txt'), { verdict: 'malicious', findings: ['EICAR'] });
  assert.deepEqual(t(zip({ 'eicar.com': EICAR }, true), 'eicar.zip').findings.includes('EICAR'), true);
  assert.equal(t(zip({ 'eicar.com': EICAR }, true), 'eicar.zip').verdict, 'malicious');
});

test('PE executable is malicious; MZ without a PE header is not', () => {
  assert.deepEqual(t(pe(), 'setup.bin'), { verdict: 'malicious', findings: ['EXECUTABLE_PE'] });
  assert.deepEqual(t('MZ just two letters', 'notes.txt'), { verdict: 'clean', findings: [] });
});

test('ELF executable is malicious', () => {
  assert.deepEqual(t(Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]), Buffer.alloc(64)]), 'tool'), { verdict: 'malicious', findings: ['EXECUTABLE_ELF'] });
});

test('Mach-O executable is malicious; a Java class file is not', () => {
  const macho = Buffer.alloc(64);
  macho.writeUInt32BE(0xcffaedfe, 0);
  assert.deepEqual(t(macho, 'app'), { verdict: 'malicious', findings: ['EXECUTABLE_MACHO'] });
  const java = Buffer.alloc(64);
  java.writeUInt32BE(0xcafebabe, 0);
  java.writeUInt32BE(0x00000041, 4); // minor 0, major 65: a class file
  assert.deepEqual(t(java, 'Main.class'), { verdict: 'clean', findings: [] });
});

test('executable inside a zip is malicious', () => {
  assert.equal(t(zip({ 'invoice.exe': pe() }, true), 'invoice.zip').verdict, 'malicious');
});

test('OOXML with vbaProject.bin (macros) is suspicious', () => {
  assert.deepEqual(t(docx({ 'word/vbaProject.bin': Buffer.alloc(32, 1) }), 'contract.docm'), { verdict: 'suspicious', findings: ['OOXML_MACROS'] });
});

test('OOXML external relationship (remote template) is suspicious; external hyperlinks are not', () => {
  const template = rels('<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="https://evil.example/t.dotm" TargetMode="External"/>');
  assert.deepEqual(t(docx({ 'word/_rels/settings.xml.rels': template }, true), 'contract.docx'), { verdict: 'suspicious', findings: ['OOXML_EXTERNAL_RELATIONSHIP'] });
  const link = rels('<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/>');
  assert.deepEqual(t(docx({ 'word/_rels/document.xml.rels': link }), 'contract.docx'), { verdict: 'clean', findings: [] });
});

test('PDF with /JavaScript, /OpenAction, /Launch, /EmbeddedFile is suspicious, each its own finding', () => {
  const pdf = (body: string) => `%PDF-1.7\n1 0 obj << ${body} >> endobj\n%%EOF`;
  assert.deepEqual(t(pdf('/S /JavaScript /JS (app.alert(1))'), 'a.pdf').findings, ['PDF_JAVASCRIPT']);
  assert.deepEqual(t(pdf('/OpenAction 5 0 R'), 'a.pdf').findings, ['PDF_OPEN_ACTION']);
  assert.deepEqual(t(pdf('/S /Launch /F (cmd.exe)'), 'a.pdf').findings, ['PDF_LAUNCH']);
  assert.deepEqual(t(pdf('/Names << /EmbeddedFiles 7 0 R >>'), 'a.pdf').findings, ['PDF_EMBEDDED_FILE']);
  assert.equal(t(pdf('/OpenAction 5 0 R'), 'a.pdf').verdict, 'suspicious');
});

test('PDF names hidden with #xx escapes are still found', () => {
  assert.deepEqual(t('%PDF-1.7\n<< /S /J#61vaScript /JS (x) >>', 'a.pdf').findings, ['PDF_JAVASCRIPT']);
});

test('script extensions are suspicious', () => {
  for (const ext of ['js', 'vbs', 'ps1', 'bat', 'hta', 'lnk']) {
    assert.deepEqual(t('echo hello', `run.${ext}`), { verdict: 'suspicious', findings: ['SCRIPT_EXTENSION'] }, ext);
  }
  assert.deepEqual(t('echo hello', 'RUN.PS1'), { verdict: 'suspicious', findings: ['SCRIPT_EXTENSION'] });
  assert.deepEqual(t('plain', 'notes.txt'), { verdict: 'clean', findings: [] });
});

test('double extensions are suspicious, padded ones too', () => {
  assert.deepEqual(t('x', 'invoice.pdf.exe').findings, ['DOUBLE_EXTENSION']);
  assert.deepEqual(t('x', 'salary.xlsx.js').findings, ['SCRIPT_EXTENSION', 'DOUBLE_EXTENSION']);
  assert.deepEqual(t('x', 'scan.pdf      .scr').findings, ['DOUBLE_EXTENSION']);
  assert.deepEqual(t('x', 'report.final.pdf'), { verdict: 'clean', findings: [] });
});

test('zip reader caps inflation (zip bomb) and survives garbage', () => {
  const bomb = zip({ 'big.txt': Buffer.alloc(MAX_ENTRY_BYTES + 1024 * 1024, 0x41) }, true);
  const [e] = listEntries(bomb) ?? [];
  assert.ok(e);
  assert.equal(readEntry(bomb, e), null); // over the cap: refused, not inflated
  assert.equal(listEntries(Buffer.from('PK\u0003\u0004 not really a zip')), null);
  assert.deepEqual(t(Buffer.from('PK\u0003\u0004 not really a zip', 'latin1'), 'x.zip'), { verdict: 'clean', findings: [] });
});

/** One deflated entry, then `n` central-directory records that all point at its data (overlapping entries). */
function overlapping(n: number): Buffer {
  const one = zip({ 'a.bin': Buffer.alloc(MAX_ENTRY_BYTES - 1024, 0) }, true);
  const cdAt = one.readUInt32LE(one.length - 22 + 16);
  const cen = one.subarray(cdAt, one.length - 22);
  const records = Array.from({ length: n }, () => cen);
  const cd = Buffer.concat(records);
  const end = Buffer.from(one.subarray(one.length - 22));
  end.writeUInt16LE(n, 8);
  end.writeUInt16LE(n, 10);
  end.writeUInt32LE(cd.length, 12);
  return Buffer.concat([one.subarray(0, cdAt), cd, end]);
}

test('overlapping entries are inflated once, and an archive has one inflation budget', () => {
  const b = overlapping(2000);
  assert.ok(b.length < 200 * 1024, 'the attack file is small');
  const entries = listEntries(b) ?? [];
  assert.equal(entries.length, 2000);
  const read = archiveReader(b);
  assert.ok(read(entries[0]!));
  assert.equal(read(entries[1]!), null); // same data: skipped
  const started = Date.now();
  assert.deepEqual(t(b, 'x.zip').verdict, 'clean');
  assert.ok(Date.now() - started < 3000, `triage took ${Date.now() - started} ms`);
});

test('separate entries that each blow the cap use up the budget instead of the CPU', () => {
  const big = Buffer.alloc(MAX_ENTRY_BYTES + 1024, 0);
  const files: Record<string, Buffer> = {};
  for (let i = 0; i < 40; i++) files[`f${i}.bin`] = big;
  const b = zip(files, true);
  const read = archiveReader(b);
  let tried = 0;
  for (const e of listEntries(b) ?? []) {
    const started = Date.now();
    read(e);
    if (Date.now() - started > 5) tried++;
  }
  assert.ok(tried <= 3, `inflated ${tried} entries`);
});
