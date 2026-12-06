/**
 * A minimal ZIP reader for triage: lists entries from the central directory and inflates small ones.
 * Never trusts sizes in the archive: every read is bounds-checked and inflation is capped.
 */
import { inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

const EOCD = 0x06054b50;
const CEN = 0x02014b50;
const LOC = 0x04034b50;
const MAX_ENTRIES = 10_000;
/** No single entry is read past this many bytes, whatever the archive claims (zip bombs). */
export const MAX_ENTRY_BYTES = 16 * 1024 * 1024;

export function isZip(b: Uint8Array): boolean {
  return b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
}

/** Entries from the central directory, or null when the archive cannot be read. */
export function listEntries(b: Buffer): ZipEntry[] | null {
  const from = Math.max(0, b.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = b.length - 22; i >= from; i--) {
    if (b.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  if (count > MAX_ENTRIES || p >= b.length) return null;
  const out: ZipEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== CEN) return null;
    const nameLen = b.readUInt16LE(p + 28);
    const extraLen = b.readUInt16LE(p + 30);
    const commentLen = b.readUInt16LE(p + 32);
    if (p + 46 + nameLen > b.length) return null;
    out.push({
      method: b.readUInt16LE(p + 10),
      compressedSize: b.readUInt32LE(p + 20),
      size: b.readUInt32LE(p + 24),
      localOffset: b.readUInt32LE(p + 42),
      name: b.subarray(p + 46, p + 46 + nameLen).toString('utf8'),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** The entry's bytes (stored or deflated), at most MAX_ENTRY_BYTES; null when unreadable. */
export function readEntry(b: Buffer, e: ZipEntry): Buffer | null {
  const p = e.localOffset;
  if (p + 30 > b.length || b.readUInt32LE(p) !== LOC) return null;
  const start = p + 30 + b.readUInt16LE(p + 26) + b.readUInt16LE(p + 28);
  const end = start + e.compressedSize;
  if (end > b.length || e.compressedSize > b.length) return null;
  const raw = b.subarray(start, end);
  if (e.method === 0) return raw.subarray(0, MAX_ENTRY_BYTES);
  if (e.method !== 8) return null;
  try {
    return inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES });
  } catch {
    return null;
  }
}
