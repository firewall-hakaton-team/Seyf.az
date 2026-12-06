import { SIZES } from '@seyf/contracts';

export function downloadLimit(manifestBytes: Uint8Array): number {
  let ctLen: unknown;
  try {
    ctLen = (JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes)) as { ct_len?: unknown }).ct_len;
  } catch {
    return SIZES.TRANSFER_MAX;
  }
  if (typeof ctLen !== 'number' || !Number.isSafeInteger(ctLen) || ctLen < 0) return SIZES.TRANSFER_MAX;
  return Math.min(ctLen, SIZES.TRANSFER_MAX);
}
