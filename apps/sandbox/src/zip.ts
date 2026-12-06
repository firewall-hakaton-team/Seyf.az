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
/**
 * Bytes inflated for one whole archive. Without it, many entries pointing at the same compressed data
 * (an overlapping-entry zip bomb) are each re-inflated up to MAX_ENTRY_BYTES, so a small file keeps the
 * sandbox busy for minutes.
 */
export const MAX_ARCHIVE_INFLATE_BYTES = 32 * 1024 * 1024;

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

/** Where the entry's data lies in the archive (from its local header), or null when out of bounds. */
export function entryRange(b: Buffer, e: ZipEntry): { start: number; end: number } | null {
  const p = e.localOffset;
  if (p + 30 > b.length || b.readUInt32LE(p) !== LOC) return null;
  const start = p + 30 + b.readUInt16LE(p + 26) + b.readUInt16LE(p + 28);
  const end = start + e.compressedSize;
  if (end > b.length || e.compressedSize > b.length) return null;
  return { start, end };
}

/** The entry's bytes (stored or deflated), at most `limit` (MAX_ENTRY_BYTES); null when unreadable. */
export function readEntry(b: Buffer, e: ZipEntry, limit = MAX_ENTRY_BYTES): Buffer | null {
  const r = entryRange(b, e);
  if (!r || limit <= 0) return null;
  const max = Math.min(limit, MAX_ENTRY_BYTES);
  const raw = b.subarray(r.start, r.end);
  if (e.method === 0) return raw.subarray(0, max);
  if (e.method !== 8) return null;
  try {
    return inflateRawSync(raw, { maxOutputLength: max });
  } catch {
    return null;
  }
}

/**
 * Reads entries of one archive under a shared budget: at most MAX_ARCHIVE_INFLATE_BYTES in total, and an
 * entry whose data overlaps one already read is skipped (a normal archive never shares data between entries).
 */
export function archiveReader(b: Buffer): (e: ZipEntry) => Buffer | null {
  let budget = MAX_ARCHIVE_INFLATE_BYTES;
  const read: { start: number; end: number }[] = [];
  return (e) => {
    if (budget <= 0) return null;
    const r = entryRange(b, e);
    if (!r || read.some((x) => r.start < x.end && x.start < r.end)) return null;
    read.push(r);
    const out = readEntry(b, e, budget);
    // A refused entry (over the cap, or corrupt) may have been inflated up to the cap first: charge that.
    budget -= out ? out.length : Math.min(budget, MAX_ENTRY_BYTES);
    return out;
  };
}
