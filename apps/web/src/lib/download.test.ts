import { SIZES } from '@seyf/contracts';
import { describe, expect, it } from 'vitest';
import { downloadLimit } from './download';

const manifest = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
const MiB = 1024 * 1024;

describe('downloadLimit', () => {
  it('uses the manifest ct_len, so a multi-file object above 110 MiB can be downloaded', () => {
    expect(SIZES.OBJECT_MAX).toBeLessThan(180 * MiB);
    expect(downloadLimit(manifest({ v: 2, ct_len: 180 * MiB, parts: [90 * MiB, 90 * MiB] }))).toBe(180 * MiB);
  });

  it('allows no more than the manifest declares for a small transfer', () => {
    expect(downloadLimit(manifest({ v: 1, ct_len: 4096 }))).toBe(4096);
  });

  it('never exceeds TRANSFER_MAX', () => {
    expect(downloadLimit(manifest({ v: 2, ct_len: SIZES.TRANSFER_MAX + 1 }))).toBe(SIZES.TRANSFER_MAX);
    expect(downloadLimit(manifest({ v: 2, ct_len: Number.MAX_SAFE_INTEGER }))).toBe(SIZES.TRANSFER_MAX);
  });

  it('falls back to TRANSFER_MAX when the manifest is unreadable, so the nine-step check reports it', () => {
    expect(downloadLimit(new Uint8Array([0xff, 0xfe]))).toBe(SIZES.TRANSFER_MAX);
    expect(downloadLimit(manifest([]))).toBe(SIZES.TRANSFER_MAX);
    for (const ct_len of [undefined, null, -1, 1.5, '1000', Number.MAX_SAFE_INTEGER + 2]) {
      expect(downloadLimit(manifest({ v: 1, ct_len }))).toBe(SIZES.TRANSFER_MAX);
    }
  });
});
