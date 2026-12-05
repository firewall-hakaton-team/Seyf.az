import { describe, expect, it } from 'vitest';
import { readOffice, sniffOffice, walkXml, decodeEntities } from './office';
import { scanFile } from './scan';
import { ZipArchive, crc32 } from './zip';

/* ---------------- a tiny ZIP writer (test only) ---------------- */

interface ZipFile {
  name: string;
  data: string | Uint8Array;
  store?: boolean;
  /** lie about the uncompressed size in both headers */
  declaredSize?: number;
  encrypted?: boolean;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate-raw');
  const out = new Response(new Blob([new Uint8Array(data)]).stream().pipeThrough(cs));
  return new Uint8Array(await out.arrayBuffer());
}

async function makeZip(files: ZipFile[]): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const raw = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const body = f.store ? raw : await deflateRaw(raw);
    const name = enc.encode(f.name);
    const size = f.declaredSize ?? raw.length;
    const crc = crc32(raw);
    const flags = f.encrypted ? 1 : 0;
    const method = f.store ? 0 : 8;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, flags, true);
    lh.setUint16(8, method, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, body.length, true);
    lh.setUint32(22, size, true);
    lh.setUint16(26, name.length, true);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, flags, true);
    ch.setUint16(10, method, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, body.length, true);
    ch.setUint32(24, size, true);
    ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    local.push(new Uint8Array(lh.buffer), name, body);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + body.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, files.length, true);
  eocd.setUint16(10, files.length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);
  const parts = [...local, ...central, new Uint8Array(eocd.buffer)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const CT = { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>' };
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function docxXml(paras: string[]): string {
  const ps = paras.map((p) => `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t xml:space="preserve">${p}</w:t></w:r></w:p>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${W}><w:body>${ps}</w:body></w:document>`;
}

async function docx(paras: string[], extra: ZipFile[] = []): Promise<Uint8Array> {
  return makeZip([CT, { name: 'word/document.xml', data: docxXml(paras) }, ...extra]);
}

async function xlsx(sheet: string, shared: string[], extra: ZipFile[] = []): Promise<Uint8Array> {
  const sst = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}">${shared.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`;
  const wb = `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Hesablar" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const rels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
  const ws = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheet}</sheetData></worksheet>`;
  return makeZip([
    CT,
    { name: 'xl/workbook.xml', data: wb },
    { name: 'xl/_rels/workbook.xml.rels', data: rels },
    { name: 'xl/sharedStrings.xml', data: sst },
    { name: 'xl/worksheets/sheet1.xml', data: ws },
    ...extra,
  ]);
}

const IBAN = 'AZ21NABZ00000000137010001944';
const buf = (u: Uint8Array) => u.slice().buffer;
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/* ---------------- tests ---------------- */

describe('XML tokenizer', () => {
  it('decodes entities and CDATA, refuses DOCTYPE and malformed markup', () => {
    expect(decodeEntities('a &amp; b &lt;c&gt; &#65;&#x42; &bogus;')).toBe('a & b <c> AB &bogus;');
    let text = '';
    walkXml('<a><![CDATA[x<y]]>&quot;z&quot;<!-- c --></a>', { text: (t) => (text += t) });
    expect(text).toBe('x<y"z"');
    expect(() => walkXml('<!DOCTYPE x [<!ENTITY a "b">]><x/>', {})).toThrow();
    expect(() => walkXml('<a>< b</a>', {})).toThrow();
  });
});

describe('DOCX', () => {
  it('flags an IBAN in the body', async () => {
    const r = await scanFile(buf(await docx(['Ödəniş məlumatı', `Hesab: ${IBAN}`])), 'x.docx', DOCX_MIME);
    expect(r.verdict).toBe('flagged');
    expect(r.rules).toContain('AZ_IBAN');
  });
  it('a clean document is clean', async () => {
    const r = await scanFile(buf(await docx(['Görüş qeydləri', 'Sabah saat 10:00.'])), 'notes.docx', DOCX_MIME);
    expect(r).toEqual({ verdict: 'clean', rules: [], counts: {} });
  });
  it('detects by content, not name, and reads text split across runs, footers and tables', async () => {
    const split = `<w:document ${W}><w:body><w:p><w:r><w:t>AZ21 NABZ 0000</w:t></w:r><w:r><w:t xml:space="preserve"> 0000 1370 1000 1944</w:t></w:r></w:p></w:body></w:document>`;
    const bytes = await makeZip([CT, { name: 'word/document.xml', data: split }]);
    expect((await scanFile(buf(bytes), 'renamed.bin', 'application/octet-stream')).rules).toEqual(['AZ_IBAN']);

    const footer = `<w:ftr ${W}><w:p><w:r><w:t>MƏXFİ</w:t></w:r></w:p></w:ftr>`;
    const withFooter = await docx(['Hesabat'], [{ name: 'word/footer1.xml', data: footer }]);
    expect((await scanFile(buf(withFooter), 'x.docx', DOCX_MIME)).rules).toContain('SECRECY_MARKING');

    const table = `<w:document ${W}><w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
    const doc = await readOffice(await makeZip([CT, { name: 'word/document.xml', data: table }]));
    expect(doc?.kind === 'docx' && doc.paragraphs.map((p) => p.text)).toEqual(['A  |  B']);
  });
  it('tab stop definitions are not text; paragraphs keep their order', async () => {
    const doc = await readOffice(await docx(['one', 'two']));
    expect(doc?.kind === 'docx' && doc.paragraphs.map((p) => p.text)).toEqual(['one', 'two']);
  });
  it('an embedded object makes a clean result "not scanned"', async () => {
    const r = await scanFile(buf(await docx(['ok'], [{ name: 'word/embeddings/oleObject1.bin', data: 'x', store: true }])), 'x.docx', DOCX_MIME);
    expect(r.verdict).toBe('not-scanned');
  });
});

describe('XLSX', () => {
  it('flags an IBAN in a shared string, an inline string, or a numeric-looking cell', async () => {
    const viaShared = await xlsx('<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>', ['Hesab', IBAN]);
    expect((await scanFile(buf(viaShared), 'a.xlsx', XLSX_MIME)).rules).toEqual(['AZ_IBAN']);
    const viaInline = await xlsx(`<row r="2"><c r="C2" t="inlineStr"><is><t>${IBAN}</t></is></c></row>`, []);
    expect((await scanFile(buf(viaInline), 'a.xlsx', XLSX_MIME)).rules).toEqual(['AZ_IBAN']);
  });
  it('a clean workbook is clean, and cells come back with positions', async () => {
    const bytes = await xlsx('<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42.5</v></c><c r="D1" t="b"><v>1</v></c></row>', ['Məbləğ']);
    expect((await scanFile(buf(bytes), 'a.xlsx', XLSX_MIME)).verdict).toBe('clean');
    const doc = await readOffice(bytes);
    expect(doc?.kind).toBe('xlsx');
    if (doc?.kind !== 'xlsx') return;
    expect(doc.sheets[0]?.name).toBe('Hesablar');
    expect(doc.sheets[0]?.cells).toEqual([
      { row: 1, col: 1, text: 'Məbləğ' },
      { row: 1, col: 2, text: '42.5' },
      { row: 1, col: 4, text: 'TRUE' },
    ]);
  });
  it('a FIN next to its label in the same row is flagged', async () => {
    const bytes = await xlsx('<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>', ['FİN', '5ZK8L2M']);
    expect((await scanFile(buf(bytes), 'a.xlsx', XLSX_MIME)).rules).toContain('AZ_FIN');
  });
});

describe('malformed and hostile packages → not scanned, never clean', () => {
  it('a plain zip, a truncated docx, bad XML, an encrypted entry', async () => {
    const plain = await makeZip([{ name: 'readme.txt', data: IBAN }]);
    expect((await scanFile(buf(plain), 'a.zip', 'application/zip')).verdict).toBe('not-scanned');

    const good = await docx(['hello']);
    expect((await scanFile(buf(good.slice(0, good.length - 30)), 'x.docx', DOCX_MIME)).verdict).toBe('not-scanned');

    const badXml = await makeZip([CT, { name: 'word/document.xml', data: `<w:document ${W}><w:body><w:p>< oops` }]);
    expect((await scanFile(buf(badXml), 'x.docx', DOCX_MIME)).verdict).toBe('not-scanned');

    const enc = await makeZip([CT, { name: 'word/document.xml', data: docxXml(['x']), encrypted: true }]);
    expect((await scanFile(buf(enc), 'x.docx', DOCX_MIME)).verdict).toBe('not-scanned');
    expect(sniffOffice(enc)).toBeNull();
  });
  it('a corrupted payload fails the CRC check', async () => {
    const z = await docx(['hello world'], []);
    const stored = await makeZip([CT, { name: 'word/document.xml', data: docxXml(['hello world']), store: true }]);
    const i = new TextDecoder('latin1').decode(stored).indexOf('hello world');
    stored[i] = 0x48; // 'h' → 'H'
    expect((await scanFile(buf(stored), 'x.docx', DOCX_MIME)).verdict).toBe('not-scanned');
    expect((await scanFile(buf(z), 'x.docx', DOCX_MIME)).verdict).toBe('clean');
  });
  it('zip bomb: a part over the size limit is refused, also when its header lies', async () => {
    const big = new Uint8Array(4 * 1024 * 1024).fill(0x20); // 4 MiB of spaces, deflates to a few KiB
    const limits = { maxEntries: 100, maxPartBytes: 1024 * 1024, maxTotalBytes: 2 * 1024 * 1024 };

    const honest = await makeZip([CT, { name: 'word/document.xml', data: big }]);
    expect(honest.length).toBeLessThan(64 * 1024);
    await expect(readOffice(honest, limits)).rejects.toThrow('too-large');

    const lying = await makeZip([CT, { name: 'word/document.xml', data: big, declaredSize: 1000 }]);
    await expect(readOffice(lying, limits)).rejects.toThrow('too-large');
    // through the scan entry point (default limits): the lying header still ends in not-scanned
    expect((await scanFile(buf(lying), 'x.docx', DOCX_MIME)).verdict).toBe('not-scanned');
  });
  it('too many entries and duplicate names are refused', async () => {
    const many = await makeZip([CT, { name: 'word/document.xml', data: docxXml(['x']) }, ...Array.from({ length: 20 }, (_, i) => ({ name: `f${i}`, data: '', store: true }))]);
    expect(() => ZipArchive.open(many, { maxEntries: 10, maxPartBytes: 1e6, maxTotalBytes: 1e6 })).toThrow('too-many-entries');
    const dup = await makeZip([CT, { name: 'word/document.xml', data: docxXml(['a']) }, { name: 'WORD/document.xml', data: docxXml([IBAN]) }]);
    expect(() => ZipArchive.open(dup)).toThrow('duplicate-entry');
    expect((await scanFile(buf(dup), 'x.docx', DOCX_MIME)).verdict).toBe('not-scanned');
  });
});
