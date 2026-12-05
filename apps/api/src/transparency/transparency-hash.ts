import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from 'node:crypto';
import canonicalize from 'canonicalize';
import { ed25519Verify } from '../platform/ed25519.js';

export const TRANSPARENCY_GENESIS = Buffer.alloc(32);
const DOMAIN = Buffer.from('seyf-transparency-v1\n', 'utf8');

export interface TransparencyBody {
  seq: number;
  ts: string; // ISO-8601 UTC, milliseconds
  userId: string;
  kind: 'REGISTERED' | 'RESET';
  krHash: string | null; // base64 SHA-256 of the key record
}

/** hash_n = SHA-256("seyf-transparency-v1\n" ‖ prev_hash_n ‖ JCS(entry_n)); the browser computes the same. */
export function transparencyHash(prev: Buffer, e: TransparencyBody): Buffer {
  if (prev.length !== 32) throw new Error('prev_hash must be 32 bytes');
  const jcs = canonicalize({ seq: e.seq, ts: e.ts, userId: e.userId, kind: e.kind, krHash: e.krHash });
  if (typeof jcs !== 'string') throw new Error('entry not canonicalizable');
  return createHash('sha256').update(DOMAIN).update(prev).update(Buffer.from(jcs, 'utf8')).digest();
}

export const sha256 = (b: Uint8Array): Buffer => createHash('sha256').update(b).digest();

/** The server's log key from a 32-byte Ed25519 seed. */
export class TransparencySigner {
  private readonly priv: KeyObject;
  readonly publicKey: Buffer;

  constructor(seed: Buffer) {
    if (seed.length !== 32) throw new Error('TRANSPARENCY_SIGNING_KEY must decode to 32 bytes');
    const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
    this.priv = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
    const jwk = createPublicKey(this.priv).export({ format: 'jwk' }) as { x: string };
    this.publicKey = Buffer.from(jwk.x, 'base64url');
  }

  sign(hash: Buffer): Buffer {
    return sign(null, hash, this.priv);
  }

  verify(hash: Buffer, sig: Buffer): boolean {
    return ed25519Verify(this.publicKey, hash, sig);
  }
}
