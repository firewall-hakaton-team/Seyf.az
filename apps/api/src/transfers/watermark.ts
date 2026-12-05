import { createHmac } from 'node:crypto';
import { uuidToBytes } from '../platform/b64.js';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function crockfordBase32(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += CROCKFORD[(value << (5 - bits)) & 31];
  return out;
}

export const WATERMARK_CODE = /^[0-9A-HJKMNP-TV-Z]{10,32}$/;

/** Crockford base32 of HMAC-SHA256(key, transfer_id(16) ‖ recipient_id(16) ‖ open_seq u32 BE), truncated to 80 bits (16 chars). */
export function watermarkCode(key: Buffer, transferId: string, recipientId: string, openSeq: number): string {
  const seq = Buffer.alloc(4);
  seq.writeUInt32BE(openSeq);
  const mac = createHmac('sha256', key)
    .update(uuidToBytes(transferId))
    .update(uuidToBytes(recipientId))
    .update(seq)
    .digest();
  return crockfordBase32(mac.subarray(0, 10));
}
