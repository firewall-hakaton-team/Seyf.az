/**
 * Key transparency log, client side (#27). Same hashing as the API:
 * hash_n = SHA-256("seyf-transparency-v1\n" ‖ prev_hash_n ‖ JCS({seq, ts, userId, kind, krHash})),
 * sig_n = Ed25519(server log key, hash_n).
 */
import { na } from './sodium.js';

export interface TransparencyFields {
  seq: number;
  ts: string;
  userId: string;
  kind: 'REGISTERED' | 'RESET';
  krHash: string | null;
}

const DOMAIN = new TextEncoder().encode('seyf-transparency-v1\n');

/** RFC 8785 for this flat shape: sorted keys, JSON strings, integers, null. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') {
    if (typeof v === 'number' && !Number.isSafeInteger(v)) throw new Error('only integers are canonicalised here');
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(',')}}`;
}

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', data as BufferSource));
}

export async function transparencyEntryHash(prev: Uint8Array, e: TransparencyFields): Promise<Uint8Array> {
  if (prev.length !== 32) throw new Error('prev hash must be 32 bytes');
  const body = new TextEncoder().encode(canonicalJson({ seq: e.seq, ts: e.ts, userId: e.userId, kind: e.kind, krHash: e.krHash }));
  const buf = new Uint8Array(DOMAIN.length + 32 + body.length);
  buf.set(DOMAIN, 0);
  buf.set(prev, DOMAIN.length);
  buf.set(body, DOMAIN.length + 32);
  return sha256(buf);
}

export function verifyTransparencySig(publicKey: Uint8Array, hash: Uint8Array, sig: Uint8Array): boolean {
  if (publicKey.length !== 32 || sig.length !== 64) return false;
  try {
    return na().crypto_sign_verify_detached(sig, hash, publicKey);
  } catch {
    return false;
  }
}
