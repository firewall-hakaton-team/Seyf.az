/**
 * Fingerprint QR codes (#30). The verify dialog shows the user's own fingerprint as a QR code; the other
 * person scans it with their camera instead of reading 32 characters aloud. Pure functions: no storage,
 * no network. The QR holds only public data (user id and key fingerprint), never a key or a secret.
 *
 * Payload: "SEYF-FP:1:" ‖ user id (UUID, lower case) ‖ ":" ‖ fingerprint (32 Crockford characters, no spaces).
 */
import qrcode from 'qrcode-generator';
import { normalizeFp } from './fpcompare';

const PREFIX = 'SEYF-FP:1:';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function fpQrPayload(userId: string, fpText: string): string {
  return `${PREFIX}${userId.toLowerCase()}:${normalizeFp(fpText)}`;
}

export type ParsedFpQr = { ok: true; userId: string; fp: string } | { ok: false };

/** Accepts only the exact payload shape above; anything else (a URL, another app's QR) is rejected. */
export function parseFpQr(text: string): ParsedFpQr {
  if (typeof text !== 'string' || !text.startsWith(PREFIX) || text.length > 200) return { ok: false };
  const rest = text.slice(PREFIX.length);
  const i = rest.lastIndexOf(':');
  if (i < 0) return { ok: false };
  const userId = rest.slice(0, i);
  const fp = rest.slice(i + 1);
  if (!UUID.test(userId) || !/^[0-9A-HJKMNP-TV-Z]{32}$/.test(fp)) return { ok: false };
  return { ok: true, userId, fp };
}

/** The QR module matrix (true = dark), error correction M, smallest version that fits. */
export function qrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

/** One SVG path for all dark modules, in module units: `M x y h1 v1 h-1 z` per module. */
export function qrPath(m: boolean[][], quiet = 4): string {
  let d = '';
  m.forEach((row, r) =>
    row.forEach((dark, c) => {
      if (dark) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
    }),
  );
  return d;
}
