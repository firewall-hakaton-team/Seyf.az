import { createHash } from 'node:crypto';
import { SIZES } from '@seyf/contracts';
import { bytesToUuid } from '../platform/b64.js';

export const RECEIPT_LABEL = Buffer.from('seyf/v1/receipt\n', 'utf8');
export const RECEIPT_CLOCK_SKEW_MS = 5 * 60_000;

export interface ParsedReceipt {
  transferId: string;
  recipientId: string;
  manifestHash: Buffer;
  edPk: Buffer;
  openedAt: Date;
}

export function parseReceipt(b: Buffer): ParsedReceipt | null {
  if (b.length !== SIZES.RECEIPT || !b.subarray(0, 16).equals(RECEIPT_LABEL)) return null;
  const ms = b.readBigUInt64BE(144);
  if (ms > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return {
    transferId: bytesToUuid(b.subarray(16, 32)),
    recipientId: bytesToUuid(b.subarray(32, 48)),
    manifestHash: Buffer.from(b.subarray(48, 112)),
    edPk: Buffer.from(b.subarray(112, 144)),
    openedAt: new Date(Number(ms)),
  };
}

export function manifestHash(manifest: Buffer): Buffer {
  return createHash('sha512').update(manifest).digest();
}
