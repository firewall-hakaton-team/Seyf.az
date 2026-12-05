import { describe, expect, it } from 'vitest';
import { declaredKind, previewKind, zipEntryNames } from './doctype';

/** Stored-only ZIP with empty entries: enough for the central-directory check. */
function zip(names: string[], { encrypt = false } = {}): Uint8Array {
  const enc = new TextEncoder();
  const local: number[] = [];
  const central: number[] = [];
  const le = (n: number, bytes: number) => Array.from({ length: bytes }, (_, i) => (n >>> (8 * i)) & 0xff);
  for (const name of names) {
    const nb = [...enc.encode(name)];
    const off = local.length;
    local.push(...le(0x04034b50, 4), ...le(20, 2), ...le(0, 2), ...le(0, 2), ...le(0, 4), ...le(0, 4), ...le(0, 4), ...le(0, 4), ...le(nb.length, 2), ...le(0, 2), ...nb);
    central.push(...le(0x02014b50, 4), ...le(20, 2), ...le(20, 2), ...le(encrypt ? 1 : 0, 2), ...le(0, 2), ...le(0, 4), ...le(0, 4), ...le(0, 4), ...le(0, 4), ...le(nb.length, 2), ...le(0, 2), ...le(0, 2), ...le(0, 2), ...le(0, 2), ...le(0, 4), ...le(off, 4), ...nb);
  }
  const eocd = [...le(0x06054b50, 4), ...le(0, 2), ...le(0, 2), ...le(names.length, 2), ...le(names.length, 2), ...le(central.length, 4), ...le(local.length, 4), ...le(0, 2)];
  return new Uint8Array([...local, ...central, ...eocd]);
}

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

describe('declaredKind', () => {
  it('uses the MIME type, then the extension', () => {
    expect(declaredKind(DOCX, 'a')).toBe('docx');
    expect(declaredKind('', 'Hesabat.XLSX')).toBe('xlsx');
    expect(declaredKind('application/pdf', 'x')).toBe('pdf');
    expect(declaredKind('application/zip', 'a.zip')).toBeNull();
  });
});

describe('previewKind', () => {
  it('accepts a DOCX/XLSX only when the package holds the main part', () => {
    expect(previewKind(zip(['[Content_Types].xml', 'word/document.xml']), DOCX, 'a.docx')).toBe('docx');
    expect(previewKind(zip(['[Content_Types].xml', 'xl/workbook.xml']), XLSX, 'a.xlsx')).toBe('xlsx');
    // declared DOCX but the content is a workbook, a plain zip, or not a zip at all
    expect(previewKind(zip(['[Content_Types].xml', 'xl/workbook.xml']), DOCX, 'a.docx')).toBeNull();
    expect(previewKind(zip(['readme.txt']), DOCX, 'a.docx')).toBeNull();
    expect(previewKind(new TextEncoder().encode('%PDF-1.4 not a docx'), DOCX, 'a.docx')).toBeNull();
    // encrypted entries, duplicate names
    expect(previewKind(zip(['[Content_Types].xml', 'word/document.xml'], { encrypt: true }), DOCX, 'a.docx')).toBeNull();
    expect(previewKind(zip(['[Content_Types].xml', 'word/document.xml', 'WORD/document.xml']), DOCX, 'a.docx')).toBeNull();
  });
  it('keeps the PDF rule: magic bytes and a PDF declaration', () => {
    expect(previewKind(new TextEncoder().encode('%PDF-1.7\n'), 'application/pdf', 'a.pdf')).toBe('pdf');
    expect(previewKind(new TextEncoder().encode('hello'), 'application/pdf', 'a.pdf')).toBeNull();
    expect(previewKind(new TextEncoder().encode('%PDF-1.7\n'), 'text/plain', 'a.txt')).toBeNull();
  });
  it('rejects truncated archives', () => {
    const z = zip(['[Content_Types].xml', 'word/document.xml']);
    expect(zipEntryNames(z.slice(0, z.length - 5))).toBeNull();
  });
});
