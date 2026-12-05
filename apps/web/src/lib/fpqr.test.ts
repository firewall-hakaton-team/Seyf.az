import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { fpQrPayload, parseFpQr, qrMatrix, qrPath } from './fpqr';

const USER = '3f2b8c1e-9a4d-4e6f-8b21-0c5d7e9fa123';
const FP = 'ABCDE FGHJK MNPQR STVWX YZ012 34567 89';

/** Render the matrix as RGBA pixels (scale px per module, 4-module quiet zone), as a camera frame would be. */
function render(m: boolean[][], scale = 4) {
  const n = m.length + 8;
  const w = n * scale;
  const px = new Uint8ClampedArray(w * w * 4).fill(255);
  m.forEach((row, r) =>
    row.forEach((dark, c) => {
      if (!dark) return;
      for (let y = 0; y < scale; y++)
        for (let x = 0; x < scale; x++) {
          const o = (((r + 4) * scale + y) * w + (c + 4) * scale + x) * 4;
          px[o] = px[o + 1] = px[o + 2] = 0;
        }
    }),
  );
  return { px, w };
}

describe('fingerprint QR (#30)', () => {
  it('payload is fixed-shape and holds no spaces', () => {
    expect(fpQrPayload(USER.toUpperCase(), FP)).toBe(`SEYF-FP:1:${USER}:ABCDEFGHJKMNPQRSTVWXYZ0123456789`);
  });

  it('parses its own payload and rejects anything else', () => {
    expect(parseFpQr(fpQrPayload(USER, FP))).toEqual({ ok: true, userId: USER, fp: 'ABCDEFGHJKMNPQRSTVWXYZ0123456789' });
    for (const bad of [
      'https://evil.example/',
      `SEYF-FP:2:${USER}:ABCDEFGHJKMNPQRSTVWXYZ0123456789`,
      `SEYF-FP:1:not-a-uuid:ABCDEFGHJKMNPQRSTVWXYZ0123456789`,
      `SEYF-FP:1:${USER}:ABCDEFGHJKMNPQRSTVWXYZ012345678`,
      `SEYF-FP:1:${USER}:ABCDEFGHJKMNPQRSTVWXYZ012345678U`,
      `SEYF-FP:1:${USER}`,
    ]) {
      expect(parseFpQr(bad).ok).toBe(false);
    }
  });

  it('a rendered QR decodes back to the exact payload', () => {
    const payload = fpQrPayload(USER, FP);
    const { px, w } = render(qrMatrix(payload));
    expect(jsQR(px, w, w)?.data).toBe(payload);
  });

  it('svg path has one square per dark module', () => {
    const m = qrMatrix(fpQrPayload(USER, FP));
    const dark = m.flat().filter(Boolean).length;
    expect(qrPath(m).match(/M/g)?.length).toBe(dark);
  });
});
