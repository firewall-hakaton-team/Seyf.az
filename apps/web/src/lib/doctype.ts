/**
 * Which files the sandboxed viewer can show (and watermark): PDF, DOCX, XLSX.
 *
 * `declaredKind` reads the name and MIME type the sender gave; `previewKind` also requires the bytes
 * to match (PDF magic; for DOCX/XLSX a well-formed ZIP central directory holding the main part).
 * Nothing is inflated here: the viewer frame does the full, limited parse and refuses what it cannot
 * read. A file declared as one of these types whose bytes do not match is never sent to the viewer.
 */
import { extensionOf } from './filename';

export type DocKind = 'pdf' | 'docx' | 'xlsx';

export const DOC_KIND_LABEL: Record<DocKind, string> = { pdf: 'PDF', docx: 'DOCX', xlsx: 'XLSX' };

const MIME: Record<string, DocKind> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
};

export function declaredKind(mimeType: string, name: string): DocKind | null {
  const mime = mimeType.toLowerCase().split(';')[0]?.trim() ?? '';
  const byMime = MIME[mime];
  if (byMime) return byMime;
  const ext = extensionOf(name);
  return ext === 'pdf' || ext === 'docx' || ext === 'xlsx' ? ext : null;
}

function isPdfBytes(b: Uint8Array): boolean {
  return b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d;
}

/** Entry names from the ZIP central directory, or null if the structure is not one we accept. */
export function zipEntryNames(b: Uint8Array, maxEntries = 5000): string[] | null {
  if (b.length < 22 || b[0] !== 0x50 || b[1] !== 0x4b || b[2] !== 0x03 || b[3] !== 0x04) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i--) {
    if (v.getUint32(i, true) === 0x06054b50 && i + 22 + v.getUint16(i + 20, true) === b.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = v.getUint16(eocd + 10, true);
  const cdSize = v.getUint32(eocd + 12, true);
  const cdOffset = v.getUint32(eocd + 16, true);
  if (v.getUint16(eocd + 4, true) !== 0 || v.getUint16(eocd + 6, true) !== 0 || v.getUint16(eocd + 8, true) !== count) return null;
  if (count === 0xffff || count > maxEntries || cdOffset + cdSize > eocd) return null;
  const dec = new TextDecoder('utf-8', { fatal: true });
  const names: string[] = [];
  let p = cdOffset;
  try {
    for (let i = 0; i < count; i++) {
      if (p + 46 > cdOffset + cdSize || v.getUint32(p, true) !== 0x02014b50) return null;
      if (v.getUint16(p + 8, true) & 0x1) return null; // encrypted entry
      const n = v.getUint16(p + 28, true);
      const end = p + 46 + n + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
      if (end > cdOffset + cdSize) return null;
      names.push(dec.decode(b.subarray(p + 46, p + 46 + n)));
      p = end;
    }
  } catch {
    return null;
  }
  return names;
}

/** The kind the viewer will show, or null: declared and actual content must agree. */
export function previewKind(bytes: Uint8Array, mimeType: string, name: string): DocKind | null {
  const declared = declaredKind(mimeType, name);
  if (declared === 'pdf') return isPdfBytes(bytes) ? 'pdf' : null;
  if (declared === 'docx' || declared === 'xlsx') {
    const names = zipEntryNames(bytes);
    if (!names) return null;
    const set = new Set(names.map((x) => x.toLowerCase()));
    if (set.size !== names.length || !set.has('[content_types].xml')) return null;
    return set.has(declared === 'docx' ? 'word/document.xml' : 'xl/workbook.xml') ? declared : null;
  }
  return null;
}
