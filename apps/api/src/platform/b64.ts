/** Strict standard base64 with padding (RFC 4648 §4): no whitespace, no url-safe alphabet, exact padding. */
const B64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function decodeB64Strict(s: unknown): Buffer | null {
  if (typeof s !== 'string' || !B64.test(s)) return null;
  const buf = Buffer.from(s, 'base64');
  // Reject non-canonical encodings (non-zero trailing bits).
  if (buf.toString('base64') !== s) return null;
  return buf;
}

export function toB64(b: Uint8Array): string {
  return Buffer.from(b).toString('base64');
}

export const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isUuidV4(s: unknown): s is string {
  return typeof s === 'string' && UUID_V4.test(s);
}

export function uuidToBytes(u: string): Buffer {
  return Buffer.from(u.replace(/-/g, ''), 'hex');
}

export function bytesToUuid(b: Uint8Array): string {
  const h = Buffer.from(b).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
