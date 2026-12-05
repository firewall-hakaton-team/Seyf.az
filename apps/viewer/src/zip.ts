/**
 * Minimal, defensive ZIP reader for OOXML packages (DOCX, XLSX). No dependency: inflation uses the
 * platform DecompressionStream('deflate-raw'), which needs no network, no eval and no worker, so it
 * runs under the viewer CSP unchanged.
 *
 * Refuses rather than guesses: ZIP64, multi-disk, encrypted entries, methods other than stored/deflate,
 * duplicate names, overlapping or out-of-range offsets, CRC mismatches and anything over the limits
 * (entry count, per-part and total uncompressed bytes; checked against the declared size up front and
 * against the real output while inflating, so a lying header cannot get past them).
 */

export class ZipError extends Error {
  override name = 'ZipError';
}

export interface ZipLimits {
  maxEntries: number;
  /** largest single part we inflate */
  maxPartBytes: number;
  /** total bytes inflated from one package */
  maxTotalBytes: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxEntries: 5_000,
  maxPartBytes: 64 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
};

export interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = (CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8)) >>> 0;
  return (c ^ 0xffffffff) >>> 0;
}

export class ZipArchive {
  private readonly byName = new Map<string, ZipEntry>();
  private used = 0;

  private constructor(
    private readonly bytes: Uint8Array,
    readonly entries: readonly ZipEntry[],
    private readonly limits: ZipLimits,
  ) {
    for (const e of entries) this.byName.set(e.name.toLowerCase(), e);
  }

  /** Parse the central directory. Throws ZipError on anything unexpected. */
  static open(bytes: Uint8Array, limits: ZipLimits = DEFAULT_ZIP_LIMITS): ZipArchive {
    if (!isZip(bytes)) throw new ZipError('not-zip');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = (o: number) => view.getUint16(o, true);
    const u32 = (o: number) => view.getUint32(o, true);

    // End of central directory: last 22 bytes plus at most a 64 KiB comment.
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
      if (u32(i) === SIG_EOCD && i + 22 + u16(i + 20) === bytes.length) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new ZipError('no-eocd');
    const disk = u16(eocd + 4);
    const cdDisk = u16(eocd + 6);
    const countHere = u16(eocd + 8);
    const count = u16(eocd + 10);
    const cdSize = u32(eocd + 12);
    const cdOffset = u32(eocd + 16);
    if (disk !== 0 || cdDisk !== 0 || countHere !== count) throw new ZipError('multi-disk');
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipError('zip64');
    if (count > limits.maxEntries) throw new ZipError('too-many-entries');
    if (cdOffset + cdSize > eocd) throw new ZipError('bad-central-directory');

    const names = new TextDecoder('utf-8', { fatal: true });
    const entries: ZipEntry[] = [];
    const seen = new Set<string>();
    let p = cdOffset;
    for (let i = 0; i < count; i++) {
      if (p + 46 > cdOffset + cdSize || u32(p) !== SIG_CENTRAL) throw new ZipError('bad-central-entry');
      const flags = u16(p + 8);
      const method = u16(p + 10);
      const crc = u32(p + 16);
      const compressedSize = u32(p + 20);
      const size = u32(p + 24);
      const nameLen = u16(p + 28);
      const extraLen = u16(p + 30);
      const commentLen = u16(p + 32);
      const localOffset = u32(p + 42);
      const end = p + 46 + nameLen + extraLen + commentLen;
      if (end > cdOffset + cdSize) throw new ZipError('bad-central-entry');
      if (flags & 0x1) throw new ZipError('encrypted');
      if (method !== 0 && method !== 8) throw new ZipError('unsupported-method');
      if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) throw new ZipError('zip64');
      if (localOffset + 30 + compressedSize > cdOffset) throw new ZipError('bad-offset');
      let name: string;
      try {
        name = names.decode(bytes.subarray(p + 46, p + 46 + nameLen));
      } catch {
        throw new ZipError('bad-name');
      }
      const key = name.toLowerCase();
      if (seen.has(key)) throw new ZipError('duplicate-entry');
      seen.add(key);
      entries.push({ name, method, crc, compressedSize, size, localOffset });
      p = end;
    }
    return new ZipArchive(bytes, entries, limits);
  }

  has(name: string): boolean {
    return this.byName.has(name.toLowerCase());
  }

  /** Inflate one entry, enforcing the limits and the CRC. */
  async read(name: string): Promise<Uint8Array> {
    const e = this.byName.get(name.toLowerCase());
    if (!e) throw new ZipError('missing-entry');
    if (e.size > this.limits.maxPartBytes || this.used + e.size > this.limits.maxTotalBytes) throw new ZipError('too-large');
    const view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    const o = e.localOffset;
    if (o + 30 > this.bytes.length || view.getUint32(o, true) !== SIG_LOCAL) throw new ZipError('bad-local-header');
    if (view.getUint16(o + 6, true) & 0x1) throw new ZipError('encrypted');
    const start = o + 30 + view.getUint16(o + 26, true) + view.getUint16(o + 28, true);
    const end = start + e.compressedSize;
    if (end > this.bytes.length) throw new ZipError('bad-offset');
    const raw = this.bytes.subarray(start, end);

    let out: Uint8Array;
    if (e.method === 0) {
      if (e.compressedSize !== e.size) throw new ZipError('size-mismatch');
      out = raw.slice();
    } else {
      out = await inflateRaw(raw, e.size);
    }
    if (out.length !== e.size) throw new ZipError('size-mismatch');
    if (crc32(out) !== e.crc) throw new ZipError('crc-mismatch');
    this.used += out.length;
    return out;
  }

  async readText(name: string): Promise<string> {
    return decodeXmlBytes(await this.read(name));
  }
}

/** Inflate, refusing to produce more than `limit` bytes whatever the stream would yield. */
async function inflateRaw(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  const input = new Uint8Array(data); // own ArrayBuffer for the stream
  const written = writer
    .write(input)
    .then(() => writer.close())
    .catch(() => undefined);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) throw new ZipError('too-large');
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    await written;
    throw err instanceof ZipError ? err : new ZipError('inflate-failed');
  }
  await written;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/** XML parts are UTF-8 unless a BOM says UTF-16. */
export function decodeXmlBytes(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  return new TextDecoder('utf-8').decode(bytes);
}
