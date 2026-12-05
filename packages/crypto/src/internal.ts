/**
 * Deterministic building blocks of seyf-v1 (docs/crypto-spec.md). Not part of the public interface:
 * index.ts uses them, and the known-answer tests pin them. Inputs here are already validated bytes.
 */
import type { Manifest } from './index.js';
import { na } from './sodium.js';

/* ---------------- domain-separation labels (frozen) ---------------- */

export const LABEL_KEYRECORD = 'seyf/v1/keyrecord\n'; // §1
export const LABEL_FP = 'seyf/v1/fp'; // §1
export const LABEL_RECOVERY_WRAP = 'seyf/v1/recovery-wrap'; // §2
export const LABEL_KEYBACKUP = 'seyf/v1/keybackup|'; // §2
export const LABEL_CTX = 'seyf/v1/ctx'; // §3
export const LABEL_KEY_COMMIT = 'seyf/v1/key-commit'; // §3
export const LABEL_MANIFEST = 'seyf/v1/manifest\n'; // §7
export const LABEL_GUEST_PROOF = 'seyf/v1/guest-proof'; // §10
export const LABEL_GUEST_VERIFIER = 'seyf/v1/guest-verifier'; // §10
export const LABEL_GUEST_WRAP = 'seyf/v1/guest-wrap'; // §10
export const LABEL_GUEST_KEY = 'seyf/v1/guest-key|'; // §10 (associated data)
export const GUEST_VERSION = 0x02;
export const GUEST_PLAIN_LEN = 1 + 16 + 16 + 16 + 32 + 32; // 113
export const GUEST_WRAPPED_LEN = 24 + GUEST_PLAIN_LEN + 16; // 153
export const GUEST_CODE_BYTES = 5; // 8 Crockford base32 characters
export const LABEL_REQUEST_SECRET = 'seyf/v1/request-secret'; // §14
export const LABEL_REQUEST_SENDER = 'seyf/v1/request-sender'; // §14
export const REQUEST_FRAGMENT_BYTES = 64; // fingerprint(32) ‖ R(32)
export const OBJECT_MAGIC = 'SEYF'; // §4

export const FORMAT_VERSION = 0x01;
export const KDF_FILE = { id: 1, ctx: 'seyffile' } as const; // §3
export const KDF_META = { id: 2, ctx: 'seyfmeta' } as const;
export const KDF_COMM = { id: 3, ctx: 'seyfcomm' } as const;
export const MULTI_VERSION = 0x02;
export const KDF_PART_BASE = 16;
export const MAX_PARTS = 10;

export const KEY_RECORD_LEN = 18 + 16 + 32 + 32 + 8; // 106
export const SEALED_PLAIN_LEN = 1 + 16 + 16 + 32; // 65
export const SEALED_LEN = SEALED_PLAIN_LEN + 48; // 113 (crypto_box_SEALBYTES = 48)
export const BACKUP_LEN = 24 + 64 + 16; // 104
export const OBJECT_HEADER_LEN = 4 + 1 + 24; // "SEYF" ‖ 0x01 ‖ secretstream header
export const STREAM_ABYTES = 17; // crypto_secretstream_xchacha20poly1305_ABYTES

/* ---------------- byte helpers ---------------- */

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function utf8(s: string): Uint8Array {
  return enc.encode(s);
}

/** Strict UTF-8 decode; throws on malformed input. */
export function fromUtf8(b: Uint8Array): string {
  return dec.decode(b);
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function u32be(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, false);
  return b;
}

export function u64be(n: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, false);
  return b;
}

export function readU64be(b: Uint8Array, offset: number): bigint {
  return new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(offset, false);
}

/** Constant-time equality for equal lengths; different lengths are simply unequal. */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && na().memcmp(a, b);
}

export function hex(b: Uint8Array): string {
  return na().to_hex(b);
}

/** H(x) = BLAKE2b-256 */
export function H(x: Uint8Array): Uint8Array {
  return na().crypto_generichash(32, x, null);
}

/** H_k(x) = keyed BLAKE2b-256 */
export function Hk(k: Uint8Array, x: Uint8Array): Uint8Array {
  return na().crypto_generichash(32, x, k);
}

/* ---------------- Crockford base32 (display only) ---------------- */

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function crockfordEncode(b: Uint8Array): string {
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const byte of b) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += CROCKFORD[(acc >> bits) & 31];
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += CROCKFORD[(acc << (5 - bits)) & 31];
  return out;
}

/** Decodes exactly `byteLen` bytes; returns null on wrong length, bad alphabet or non-zero padding bits. */
export function crockfordDecode(s: string, byteLen: number): Uint8Array | null {
  if (s.length !== Math.ceil((byteLen * 8) / 5)) return null;
  const out = new Uint8Array(byteLen);
  let acc = 0;
  let bits = 0;
  let o = 0;
  for (const ch of s) {
    const v = CROCKFORD.indexOf(ch);
    if (v < 0) return null;
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      if (o < byteLen) out[o++] = (acc >> bits) & 0xff;
      acc &= (1 << bits) - 1;
    }
  }
  if (o !== byteLen || acc !== 0) return null; // leftover padding bits must be zero
  return out;
}

export function group(s: string, size: number, sep: string): string {
  const parts: string[] = [];
  for (let i = 0; i < s.length; i += size) parts.push(s.slice(i, i + size));
  return parts.join(sep);
}

/* ---------------- §1 identity ---------------- */

/** KR = "seyf/v1/keyrecord\n" ‖ user_id(16) ‖ ed_pk(32) ‖ x_pk(32) ‖ created_at(u64 BE) */
export function keyRecordBytes(userId: Uint8Array, edPk: Uint8Array, xPk: Uint8Array, createdAt: bigint): Uint8Array {
  return concat(utf8(LABEL_KEYRECORD), userId, edPk, xPk, u64be(createdAt));
}

/** fp = H("seyf/v1/fp" ‖ user_id ‖ ed_pk ‖ x_pk) */
export function fingerprintBytes(userId: Uint8Array, edPk: Uint8Array, xPk: Uint8Array): Uint8Array {
  return H(concat(utf8(LABEL_FP), userId, edPk, xPk));
}

/* ---------------- §2 recovery ---------------- */

/** wk = H_code("seyf/v1/recovery-wrap") — the 16-byte code is the BLAKE2b key */
export function recoveryWrapKey(code: Uint8Array): Uint8Array {
  return Hk(code, utf8(LABEL_RECOVERY_WRAP));
}

/** aad = "seyf/v1/keybackup|" ‖ user_id_text ‖ "|" ‖ hex(x_pk) ‖ "|" ‖ hex(ed_pk) */
export function backupAad(userIdText: string, xPk: Uint8Array, edPk: Uint8Array): Uint8Array {
  return utf8(LABEL_KEYBACKUP + userIdText + '|' + hex(xPk) + '|' + hex(edPk));
}

/* ---------------- §3 per-transfer keys ---------------- */

export interface Subkeys {
  kFile: Uint8Array;
  kMeta: Uint8Array;
  kCom: Uint8Array;
}

export function deriveSubkeys(K: Uint8Array): Subkeys {
  const s = na();
  return {
    kFile: s.crypto_kdf_derive_from_key(32, KDF_FILE.id, KDF_FILE.ctx, K),
    kMeta: s.crypto_kdf_derive_from_key(32, KDF_META.id, KDF_META.ctx, K),
    kCom: s.crypto_kdf_derive_from_key(32, KDF_COMM.id, KDF_COMM.ctx, K),
  };
}

export function wipeSubkeys(k: Subkeys): void {
  const s = na();
  s.memzero(k.kFile);
  s.memzero(k.kMeta);
  s.memzero(k.kCom);
}

/** ctx = H("seyf/v1/ctx" ‖ 0x01 ‖ transfer_id(16) ‖ sender_id(16) ‖ sender_ed_pk(32) ‖ chunk_size(u32 BE)) */
export function transferCtx(transferId: Uint8Array, senderId: Uint8Array, senderEdPk: Uint8Array, chunkSize: number, version = FORMAT_VERSION): Uint8Array {
  return H(concat(utf8(LABEL_CTX), Uint8Array.of(version), transferId, senderId, senderEdPk, u32be(chunkSize)));
}

export function partKey(K: Uint8Array, index: number): Uint8Array {
  return na().crypto_kdf_derive_from_key(32, KDF_PART_BASE + index, KDF_FILE.ctx, K);
}

/** key_commit = H_{K_com}("seyf/v1/key-commit" ‖ ctx) */
export function keyCommit(kCom: Uint8Array, ctx: Uint8Array): Uint8Array {
  return Hk(kCom, concat(utf8(LABEL_KEY_COMMIT), ctx));
}

/* ---------------- §6 sealed key ---------------- */

/** 0x01 ‖ transfer_id(16) ‖ recipient_id(16) ‖ K(32) = 65 bytes */
export function sealedPlaintext(transferId: Uint8Array, recipientId: Uint8Array, K: Uint8Array): Uint8Array {
  return concat(Uint8Array.of(FORMAT_VERSION), transferId, recipientId, K);
}

/* ---------------- §7 manifest ---------------- */

const q = (v: unknown): string => JSON.stringify(v);

/** Manifest bytes: fixed key order, no whitespace, UTF-8. Built by concatenation, never from object key order. */
export function serializeManifest(m: Manifest): Uint8Array {
  const recipients = m.recipients.map((r) => '{"id":' + q(r.id) + ',"x_fp":' + q(r.x_fp) + '}').join(',');
  const json =
    '{"v":' + q(m.v) +
    ',"suite":' + q(m.suite) +
    ',"transfer_id":' + q(m.transfer_id) +
    ',"created_at":' + q(m.created_at) +
    ',"expires_at":' + q(m.expires_at) +
    ',"max_opens":' + q(m.max_opens) +
    ',"label":' + q(m.label) +
    ',"sender":{"id":' + q(m.sender.id) + ',"ed_pk":' + q(m.sender.ed_pk) + '}' +
    ',"recipients":[' + recipients + ']' +
    ',"chunk_size":' + q(m.chunk_size) +
    ',"ct_len":' + q(m.ct_len) +
    (m.v === 2 ? ',"parts":[' + (m.parts ?? []).map((p) => q(p)).join(',') + ']' : '') +
    ',"ct_hash":' + q(m.ct_hash) +
    ',"meta_hash":' + q(m.meta_hash) +
    ',"key_commit":' + q(m.key_commit) +
    '}';
  return utf8(json);
}

/** The signed message: "seyf/v1/manifest\n" ‖ manifest_bytes */
export function manifestSigningInput(manifestBytes: Uint8Array): Uint8Array {
  return concat(utf8(LABEL_MANIFEST), manifestBytes);
}

/* ---------------- §15 Shamir secret sharing over GF(2^8) ---------------- */

export const LABEL_RECOVERY_REQUEST = 'seyf/v1/recovery-request'; // §15 (short code)
export const GUARDIAN_SHARE_VERSION = 0x03; // share sealed to a guardian
export const RELEASED_SHARE_VERSION = 0x04; // share re-sealed to a recovery request
export const SHARE_PLAIN_LEN = 1 + 16 + 16 + 16 + 1 + 16; // 66
export const SHARE_SEALED_LEN = SHARE_PLAIN_LEN + 48; // 114

/** Multiplication in GF(2^8) with the AES polynomial x^8 + x^4 + x^3 + x + 1; no data-dependent branches. */
export function gfMul(a: number, b: number): number {
  let p = 0;
  for (let i = 0; i < 8; i++) {
    p ^= -(b & 1) & a;
    const hi = -((a >> 7) & 1) & 0x1b;
    a = ((a << 1) ^ hi) & 0xff;
    b >>= 1;
  }
  return p & 0xff;
}

/** a^254 = a^-1 for a != 0. */
export function gfInv(a: number): number {
  let r = 1;
  let x = a;
  for (let e = 254; e > 0; e >>= 1) {
    if (e & 1) r = gfMul(r, x);
    x = gfMul(x, x);
  }
  return r;
}

/** Split `secret` into n shares with x = 1..n; any `t` rebuild it, fewer reveal nothing. */
export function shamirSplit(secret: Uint8Array, n: number, t: number): { x: number; y: Uint8Array }[] {
  const s = na();
  const coeffs = s.randombytes_buf(secret.length * (t - 1));
  const shares = Array.from({ length: n }, (_, i) => ({ x: i + 1, y: new Uint8Array(secret.length) }));
  for (let b = 0; b < secret.length; b++) {
    for (const sh of shares) {
      // Horner: a_{t-1} x^{t-1} + … + a_1 x + secret
      let acc = 0;
      for (let k = t - 2; k >= 0; k--) acc = gfMul(acc ^ coeffs[b * (t - 1) + k]!, sh.x);
      sh.y[b] = acc ^ secret[b]!;
    }
  }
  s.memzero(coeffs);
  return shares;
}

/** Lagrange interpolation at 0. Shares must have distinct, non-zero x. */
export function shamirCombine(shares: { x: number; y: Uint8Array }[]): Uint8Array {
  const len = shares[0]!.y.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < shares.length; i++) {
    let li = 1;
    for (let j = 0; j < shares.length; j++) {
      if (i === j) continue;
      li = gfMul(li, gfMul(shares[j]!.x, gfInv(shares[j]!.x ^ shares[i]!.x)));
    }
    for (let b = 0; b < len; b++) out[b] = out[b]! ^ gfMul(shares[i]!.y[b]!, li);
  }
  return out;
}
