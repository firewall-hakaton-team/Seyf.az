import { SeyfCryptoError, fromB64, toB64, uuidToBytes, type Bytes, type IdentityKeys, type SeyfErrorCode } from './index.js';
import { bytesEqual, concat, fromUtf8, hex, u32be, utf8 } from './internal.js';
import { na } from './sodium.js';

export const DRIVE_CHUNK_SIZE = 4 * 1024 * 1024;

export interface DriveSearchKey {
  key: Bytes;
}

const DRIVE_VERSION = 0x02;
const DRIVE_KEY_PLAIN_LEN = 1 + 16 + 32;
const DRIVE_KEY_SEALED_LEN = DRIVE_KEY_PLAIN_LEN + 48;
const NONCE_LEN = 24;
const TAG_LEN = 16;
const CHUNK_OVERHEAD = NONCE_LEN + TAG_LEN;
const NAME_MAX = 1024;
const MAX_U32 = 0xffffffff;

const LABEL_SEARCH = 'seyf/v1/drive-search';
const LABEL_NAME = 'seyf/v1/drive-name|';
const LABEL_NAME_HASH = 'seyf/v1/drive-name-hash|';
const LABEL_TOKEN = 'seyf/v1/drive-token|';
const LABEL_CHUNK = 'seyf/v1/drive-chunk';

const KDF_SEARCH = { id: 1, ctx: 'seyfdrsk' } as const;
const KDF_NAME = { id: 2, ctx: 'seyfdrnm' } as const;
const KDF_CHUNK = { id: 3, ctx: 'seyfdrch' } as const;

const WORD_CHAR = /^[\p{Alphabetic}\p{Nd}\p{Nl}\p{No}]$/u;
const LONE_SURROGATE = /\p{Cs}/u;

function fail(code: SeyfErrorCode, message: string): never {
  throw new SeyfCryptoError(code, message);
}

function requireKey(b: unknown, what: string): asserts b is Uint8Array {
  if (!(b instanceof Uint8Array) || b.length !== 32) fail('BAD_INPUT', `${what} must be 32 bytes`);
}

function requireSearch(search: DriveSearchKey): Uint8Array {
  if (typeof search !== 'object' || search === null) fail('BAD_INPUT', 'search key missing');
  requireKey(search.key, 'search key');
  return search.key;
}

function nameBytes(name: unknown): Uint8Array {
  if (typeof name !== 'string' || name.length === 0) fail('BAD_INPUT', 'name must be a non-empty string');
  if (LONE_SURROGATE.test(name)) fail('BAD_INPUT', 'name is not well-formed Unicode');
  const b = utf8(name);
  if (b.length > NAME_MAX) fail('BAD_INPUT', `name must be at most ${NAME_MAX} bytes`);
  return b;
}

function requireChunkPosition(index: unknown, total: unknown): asserts index is number {
  if (!Number.isSafeInteger(total) || (total as number) < 1 || (total as number) > MAX_U32) fail('BAD_INPUT', 'total must be a positive 32-bit integer');
  if (!Number.isSafeInteger(index) || (index as number) < 0 || (index as number) >= (total as number)) fail('BAD_INPUT', 'index must be below total');
}

function deriveFrom(K: Uint8Array, kdf: { id: number; ctx: string }): Uint8Array {
  return na().crypto_kdf_derive_from_key(32, kdf.id, kdf.ctx, K);
}

function chunkAd(fid: Uint8Array, index: number, total: number): Uint8Array {
  return concat(utf8(LABEL_CHUNK), fid, u32be(index), u32be(total));
}

function compareCodePoints(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

function tokenize(input: string): { word: string; weight: number }[] {
  const counts = new Map<string, number>();
  const take = (word: string[]): void => {
    if (word.length < 2) return;
    const w = word.join('').toLowerCase();
    counts.set(w, (counts.get(w) ?? 0) + 1);
  };
  let word: string[] = [];
  for (const ch of input.toLowerCase().normalize('NFD').replace(/\u0307/gu, '').normalize('NFC')) {
    if (WORD_CHAR.test(ch)) {
      word.push(ch);
    } else {
      take(word);
      word = [];
    }
  }
  take(word);
  return [...counts.entries()]
    .map(([w, weight]) => ({ word: w, weight }))
    .sort((a, b) => b.weight - a.weight || compareCodePoints(b.word, a.word));
}

function tagTokens(input: string, key: Uint8Array): { tag: string; weight: number }[] {
  const s = na();
  const byTag = new Map<string, number>();
  for (const { word, weight } of tokenize(input)) {
    const tag = hex(s.crypto_generichash(16, utf8(LABEL_TOKEN + word), key));
    if (!byTag.has(tag)) byTag.set(tag, weight);
  }
  return [...byTag.entries()]
    .map(([tag, weight]) => ({ tag, weight }))
    .sort((a, b) => b.weight - a.weight || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
}

export function driveSearchKey(keys: Pick<IdentityKeys, 'xSk'>): DriveSearchKey {
  const s = na();
  requireKey(keys?.xSk, 'xSk');
  const input = concat(utf8(LABEL_SEARCH), keys.xSk);
  const root = s.crypto_generichash(32, input, null);
  try {
    return { key: deriveFrom(root, KDF_SEARCH) };
  } finally {
    s.memzero(input);
    s.memzero(root);
  }
}

export function generateDriveFileKey(): Bytes {
  return na().randombytes_buf(32);
}

export function sealDriveFileKey(fileKey: Bytes, fileId: string, ownXPk: Bytes): string {
  const s = na();
  requireKey(fileKey, 'file key');
  requireKey(ownXPk, 'xPk');
  const pt = concat(Uint8Array.of(DRIVE_VERSION), uuidToBytes(fileId), fileKey);
  try {
    const sealed = s.crypto_box_seal(pt, ownXPk);
    if (sealed.length !== DRIVE_KEY_SEALED_LEN) fail('BAD_INPUT', 'internal: sealed drive key length');
    return toB64(sealed);
  } finally {
    s.memzero(pt);
  }
}

export function openDriveFileKey(encryptedKey: string, fileId: string, keys: Pick<IdentityKeys, 'xPk' | 'xSk'>): Bytes {
  const s = na();
  const fid = uuidToBytes(fileId);
  requireKey(keys?.xPk, 'xPk');
  requireKey(keys.xSk, 'xSk');
  let sealed: Uint8Array;
  try {
    sealed = fromB64(encryptedKey);
  } catch {
    fail('BAD_SEALED_KEY', 'drive key is not valid base64');
  }
  if (sealed.length !== DRIVE_KEY_SEALED_LEN) fail('BAD_SEALED_KEY', 'drive key has the wrong length');
  let pt: Uint8Array;
  try {
    pt = s.crypto_box_seal_open(sealed, keys.xPk, keys.xSk);
  } catch {
    fail('BAD_SEALED_KEY', 'drive key does not open');
  }
  try {
    if (pt.length !== DRIVE_KEY_PLAIN_LEN || pt[0] !== DRIVE_VERSION || !bytesEqual(pt.subarray(1, 17), fid)) {
      fail('BAD_SEALED_KEY', 'drive key is not bound to this file');
    }
    return pt.slice(17, DRIVE_KEY_PLAIN_LEN);
  } finally {
    s.memzero(pt);
  }
}

export function encryptDriveName(name: string, fileKey: Bytes, fileId: string): string {
  const s = na();
  const pt = nameBytes(name);
  requireKey(fileKey, 'file key');
  uuidToBytes(fileId);
  const kn = deriveFrom(fileKey, KDF_NAME);
  try {
    const nonce = s.randombytes_buf(NONCE_LEN);
    const ct = s.crypto_aead_xchacha20poly1305_ietf_encrypt(pt, utf8(LABEL_NAME + fileId), null, nonce, kn);
    return toB64(concat(nonce, ct));
  } finally {
    s.memzero(kn);
    s.memzero(pt);
  }
}

export function decryptDriveName(encryptedName: string, fileKey: Bytes, fileId: string): string {
  const s = na();
  requireKey(fileKey, 'file key');
  uuidToBytes(fileId);
  let blob: Uint8Array;
  try {
    blob = fromB64(encryptedName);
  } catch {
    fail('BAD_CIPHERTEXT', 'name is not valid base64');
  }
  if (blob.length < NONCE_LEN + TAG_LEN + 1 || blob.length > NONCE_LEN + TAG_LEN + NAME_MAX) {
    fail('BAD_CIPHERTEXT', 'name ciphertext has the wrong length');
  }
  const kn = deriveFrom(fileKey, KDF_NAME);
  let pt: Uint8Array;
  try {
    pt = s.crypto_aead_xchacha20poly1305_ietf_decrypt(null, blob.subarray(NONCE_LEN), utf8(LABEL_NAME + fileId), blob.subarray(0, NONCE_LEN), kn);
  } catch {
    fail('BAD_CIPHERTEXT', 'name does not decrypt');
  } finally {
    s.memzero(kn);
  }
  try {
    return fromUtf8(pt);
  } catch {
    fail('BAD_CIPHERTEXT', 'name is not valid UTF-8');
  } finally {
    s.memzero(pt);
  }
}

export function driveNameHash(name: string, search: DriveSearchKey): string {
  const key = requireSearch(search);
  nameBytes(name);
  const input = utf8(LABEL_NAME_HASH + name);
  return hex(na().crypto_generichash(32, input, key));
}

export function driveSearchTokens(name: string, search: DriveSearchKey): string[] {
  const key = requireSearch(search);
  nameBytes(name);
  return tagTokens(name, key).map((t) => `${t.tag}:${t.weight}`);
}

export function driveQueryTokens(query: string, search: DriveSearchKey): string[] {
  const key = requireSearch(search);
  if (typeof query !== 'string') fail('BAD_INPUT', 'query must be a string');
  return tagTokens(query, key).map((t) => t.tag);
}

export function driveChunkCount(size: number): number {
  if (!Number.isSafeInteger(size) || size < 0) fail('BAD_INPUT', 'size must be a non-negative integer');
  return Math.max(1, Math.ceil(size / DRIVE_CHUNK_SIZE));
}

export function encryptDriveChunk(plain: Bytes, fileKey: Bytes, fileId: string, index: number, total: number): Bytes {
  const s = na();
  if (!(plain instanceof Uint8Array)) fail('BAD_INPUT', 'chunk must be bytes');
  if (plain.length > DRIVE_CHUNK_SIZE) fail('BAD_INPUT', `chunk must be at most ${DRIVE_CHUNK_SIZE} bytes`);
  requireKey(fileKey, 'file key');
  const fid = uuidToBytes(fileId);
  requireChunkPosition(index, total);
  const kc = deriveFrom(fileKey, KDF_CHUNK);
  try {
    const nonce = s.randombytes_buf(NONCE_LEN);
    const ct = s.crypto_aead_xchacha20poly1305_ietf_encrypt(plain, chunkAd(fid, index, total), null, nonce, kc);
    const out = concat(nonce, ct);
    if (out.length !== plain.length + CHUNK_OVERHEAD) fail('BAD_INPUT', 'internal: chunk length mismatch');
    return out;
  } finally {
    s.memzero(kc);
  }
}

export function decryptDriveChunk(cipher: Bytes, fileKey: Bytes, fileId: string, index: number, total: number): Bytes {
  const s = na();
  if (!(cipher instanceof Uint8Array)) fail('BAD_INPUT', 'chunk must be bytes');
  requireKey(fileKey, 'file key');
  const fid = uuidToBytes(fileId);
  requireChunkPosition(index, total);
  if (cipher.length < CHUNK_OVERHEAD || cipher.length > DRIVE_CHUNK_SIZE + CHUNK_OVERHEAD) {
    fail('BAD_CIPHERTEXT', 'chunk ciphertext has the wrong length');
  }
  const kc = deriveFrom(fileKey, KDF_CHUNK);
  try {
    return s.crypto_aead_xchacha20poly1305_ietf_decrypt(null, cipher.subarray(NONCE_LEN), chunkAd(fid, index, total), cipher.subarray(0, NONCE_LEN), kc);
  } catch {
    fail('BAD_CIPHERTEXT', `chunk ${index} does not authenticate`);
  } finally {
    s.memzero(kc);
  }
}
