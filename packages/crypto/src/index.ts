/**
 * @seyf/crypto — the seyf-v1 suite (docs/crypto-spec.md), built only on libsodium-wrappers 0.8.4 (standard build).
 *
 * FROZEN PUBLIC INTERFACE. apps/web, tools and tests code against these signatures.
 * The implementation track replaces the bodies; it must not change names, parameters or return shapes
 * without the lead's approval.
 *
 * All functions except `ready()` are synchronous and require `await ready()` first.
 * Every verification failure throws `SeyfCryptoError` with a stable `code` and, for the recipient check, the `step` (1–9).
 * No function ever returns partial plaintext.
 */

import {
  BACKUP_LEN,
  FORMAT_VERSION,
  GUEST_CODE_BYTES,
  GUEST_PLAIN_LEN,
  GUEST_VERSION,
  GUEST_WRAPPED_LEN,
  KEY_RECORD_LEN,
  LABEL_GUEST_KEY,
  LABEL_GUEST_PROOF,
  LABEL_GUEST_VERIFIER,
  LABEL_GUEST_WRAP,
  LABEL_KEYRECORD,
  OBJECT_HEADER_LEN,
  OBJECT_MAGIC,
  SEALED_LEN,
  SEALED_PLAIN_LEN,
  STREAM_ABYTES,
  backupAad,
  bytesEqual,
  concat,
  crockfordDecode,
  crockfordEncode,
  GUARDIAN_SHARE_VERSION,
  LABEL_RECOVERY_REQUEST,
  RELEASED_SHARE_VERSION,
  SHARE_PLAIN_LEN,
  SHARE_SEALED_LEN,
  shamirCombine,
  shamirSplit,
  deriveSubkeys,
  fingerprintBytes,
  fromUtf8,
  group,
  H,
  Hk,
  keyCommit,
  keyRecordBytes,
  manifestSigningInput,
  readU64be,
  recoveryWrapKey,
  sealedPlaintext,
  serializeManifest,
  transferCtx,
  utf8,
  wipeSubkeys,
  type Subkeys,
} from './internal.js';
import { na, sodiumReady } from './sodium.js';

export type Bytes = Uint8Array;

export type SeyfErrorCode =
  | 'BAD_KEY_RECORD'
  | 'USER_ID_MISMATCH'
  | 'OWN_KEY_MISMATCH'
  | 'BAD_RECOVERY_CODE'
  | 'BAD_BACKUP'
  | 'BAD_SIGNATURE'
  | 'BAD_VERSION'
  | 'WRONG_TRANSFER'
  | 'NOT_A_RECIPIENT'
  | 'KEY_MISMATCH'
  | 'EXPIRED'
  | 'BAD_OBJECT'
  | 'BAD_SEALED_KEY'
  | 'BAD_COMMITMENT'
  | 'BAD_CIPHERTEXT'
  | 'BAD_ACCESS_CODE'
  | 'BAD_SHARE'
  | 'NOT_ENOUGH_SHARES'
  | 'BAD_INPUT';

export class SeyfCryptoError extends Error {
  constructor(
    public readonly code: SeyfErrorCode,
    message: string,
    public readonly step?: number,
  ) {
    super(message);
    this.name = 'SeyfCryptoError';
  }
}

export const SUITE = 'seyf-v1' as const;
export const CHUNK_SIZE = 65_536;

function fail(code: SeyfErrorCode, message: string, step?: number): never {
  throw new SeyfCryptoError(code, message, step);
}

/* ---------------- encoding helpers (standard base64 with padding) ---------------- */

const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export function toB64(b: Bytes): string {
  const s = na();
  return s.to_base64(b, s.base64_variants.ORIGINAL);
}

/** Strict: rejects whitespace, url-safe alphabet and bad padding. */
export function fromB64(s: string): Bytes {
  if (typeof s !== 'string' || !B64_RE.test(s)) fail('BAD_INPUT', 'malformed base64');
  const sodium = na();
  let out: Uint8Array;
  try {
    out = sodium.from_base64(s, sodium.base64_variants.ORIGINAL);
  } catch {
    fail('BAD_INPUT', 'malformed base64');
  }
  // reject non-canonical encodings (non-zero trailing bits), so every byte string has exactly one text form
  if (toB64(out) !== s) fail('BAD_INPUT', 'non-canonical base64');
  return out;
}

/** Lowercase canonical 8-4-4-4-12 form only (contracts: ids are lowercase). */
export function uuidToBytes(uuid: string): Bytes {
  if (typeof uuid !== 'string' || !UUID_RE.test(uuid)) fail('BAD_INPUT', 'malformed UUID');
  return na().from_hex(uuid.replace(/-/g, ''));
}

export function bytesToUuid(b: Bytes): string {
  if (!(b instanceof Uint8Array) || b.length !== 16) fail('BAD_INPUT', 'UUID must be 16 bytes');
  const h = na().to_hex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Random UUIDv4 from randombytes_buf (used for transfer ids) */
export function randomUuidV4(): string {
  const b = na().randombytes_buf(16);
  b[6] = (b[6]! & 0x0f) | 0x40; // version 4
  b[8] = (b[8]! & 0x3f) | 0x80; // RFC 4122 variant
  return bytesToUuid(b);
}

export async function ready(): Promise<void> {
  await sodiumReady();
}

function requireBytes(b: unknown, len: number, what: string): asserts b is Uint8Array {
  if (!(b instanceof Uint8Array) || b.length !== len) fail('BAD_INPUT', `${what} must be ${len} bytes`);
}

/* ---------------- 1. Identity keys ---------------- */

export interface IdentityKeys {
  userId: string;
  edPk: Bytes; // 32
  edSk: Bytes; // 64 (libsodium secret key; seed is the first 32 bytes)
  xPk: Bytes; // 32
  xSk: Bytes; // 32
}

export interface KeyRecord {
  userId: string;
  edPk: Bytes;
  xPk: Bytes;
  createdAt: bigint; // unix seconds
}

/** Generate both key pairs and the signed key record KR for `userId` (the token sub). */
export function generateIdentity(userId: string, createdAtUnixSeconds?: number): {
  keys: IdentityKeys;
  keyRecord: Bytes; // 106 bytes
  krSig: Bytes; // 64
} {
  const s = na();
  const uid = uuidToBytes(userId);
  const created = createdAtUnixSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(created) || created < 0) fail('BAD_INPUT', 'createdAt must be a non-negative integer');
  // §1: (ed_pk, ed_sk) = crypto_sign_keypair(); (x_pk, x_sk) = crypto_box_keypair()
  const ed = s.crypto_sign_keypair();
  const x = s.crypto_box_keypair();
  const keyRecord = keyRecordBytes(uid, ed.publicKey, x.publicKey, BigInt(created));
  const krSig = s.crypto_sign_detached(keyRecord, ed.privateKey);
  return {
    keys: { userId, edPk: ed.publicKey, edSk: ed.privateKey, xPk: x.publicKey, xSk: x.privateKey },
    keyRecord,
    krSig,
  };
}

/** Parse and verify KR under the ed_pk inside it; require its user id === expectedUserId. Throws BAD_KEY_RECORD / BAD_SIGNATURE / USER_ID_MISMATCH. */
export function verifyKeyRecord(keyRecord: Bytes, krSig: Bytes, expectedUserId: string): KeyRecord {
  const s = na();
  const expected = uuidToBytes(expectedUserId);
  const label = utf8(LABEL_KEYRECORD);
  if (!(keyRecord instanceof Uint8Array) || keyRecord.length !== KEY_RECORD_LEN) fail('BAD_KEY_RECORD', 'key record has the wrong length');
  if (!bytesEqual(keyRecord.subarray(0, label.length), label)) fail('BAD_KEY_RECORD', 'key record label mismatch');
  let o = label.length;
  const uid = keyRecord.slice(o, (o += 16));
  const edPk = keyRecord.slice(o, (o += 32));
  const xPk = keyRecord.slice(o, (o += 32));
  const createdAt = readU64be(keyRecord, o);
  if (!(krSig instanceof Uint8Array) || krSig.length !== 64) fail('BAD_SIGNATURE', 'key record signature has the wrong length');
  if (!s.crypto_sign_verify_detached(krSig, keyRecord, edPk)) fail('BAD_SIGNATURE', 'key record signature does not verify');
  if (!bytesEqual(uid, expected)) fail('USER_ID_MISMATCH', 'key record belongs to a different user');
  return { userId: bytesToUuid(uid), edPk, xPk, createdAt };
}

/** fp = H("seyf/v1/fp" ‖ user_id ‖ ed_pk ‖ x_pk), 32 bytes */
export function fingerprint(userId: string, edPk: Bytes, xPk: Bytes): Bytes {
  requireBytes(edPk, 32, 'edPk');
  requireBytes(xPk, 32, 'xPk');
  return fingerprintBytes(uuidToBytes(userId), edPk, xPk);
}

/** First 20 bytes of fp as Crockford base32, in groups of 5 characters separated by spaces (e.g. "K3M9Q 7TXA2 …") */
export function formatFingerprint(fp: Bytes): string {
  requireBytes(fp, 32, 'fingerprint');
  return group(crockfordEncode(fp.subarray(0, 20)), 5, ' ');
}

/* ---------------- 2. Recovery backup ---------------- */

/** 16 random bytes; display = 26 Crockford base32 chars in groups of four separated by '-' */
export function generateRecoveryCode(): { code: Bytes; display: string } {
  const code = na().randombytes_buf(16);
  return { code, display: group(crockfordEncode(code), 4, '-') };
}

/** Case-insensitive; ignores spaces and dashes; maps I/L→1, O→0. Throws BAD_RECOVERY_CODE on wrong length/alphabet. */
export function parseRecoveryCode(display: string): Bytes {
  if (typeof display !== 'string') fail('BAD_RECOVERY_CODE', 'recovery code must be text');
  const norm = display.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  const code = crockfordDecode(norm, 16);
  if (!code) fail('BAD_RECOVERY_CODE', 'recovery code has the wrong length or characters');
  return code;
}

/** 104 bytes: nonce(24) ‖ xchacha20poly1305(x_sk ‖ ed_seed, aad = "seyf/v1/keybackup|<user_id>|<hex x_pk>|<hex ed_pk>") */
export function wrapBackup(keys: IdentityKeys, code: Bytes): Bytes {
  const s = na();
  if (!(code instanceof Uint8Array) || code.length !== 16) fail('BAD_RECOVERY_CODE', 'recovery code must be 16 bytes');
  checkIdentity(keys);
  const wk = recoveryWrapKey(code); // §2: wk = H_code("seyf/v1/recovery-wrap")
  const nonce = s.randombytes_buf(24);
  const aad = backupAad(keys.userId, keys.xPk, keys.edPk);
  const pt = concat(keys.xSk, keys.edSk.subarray(0, 32)); // x_sk(32) ‖ ed_seed(32)
  try {
    const ct = s.crypto_aead_xchacha20poly1305_ietf_encrypt(pt, aad, null, nonce, wk);
    return concat(nonce, ct);
  } finally {
    s.memzero(pt);
    s.memzero(wk);
  }
}

/**
 * Decrypt the backup and re-derive both public keys; require them to equal `record`.
 * Throws BAD_BACKUP ("wrong code or damaged backup") or OWN_KEY_MISMATCH. Never generates new keys.
 */
export function unwrapBackup(backup: Bytes, code: Bytes, record: KeyRecord): IdentityKeys {
  const s = na();
  if (!(code instanceof Uint8Array) || code.length !== 16) fail('BAD_RECOVERY_CODE', 'recovery code must be 16 bytes');
  requireBytes(record.edPk, 32, 'record.edPk');
  requireBytes(record.xPk, 32, 'record.xPk');
  uuidToBytes(record.userId);
  if (!(backup instanceof Uint8Array) || backup.length !== BACKUP_LEN) fail('BAD_BACKUP', 'wrong code or damaged backup');
  const wk = recoveryWrapKey(code);
  const aad = backupAad(record.userId, record.xPk, record.edPk);
  let pt: Uint8Array;
  try {
    pt = s.crypto_aead_xchacha20poly1305_ietf_decrypt(null, backup.subarray(24), aad, backup.subarray(0, 24), wk);
  } catch {
    fail('BAD_BACKUP', 'wrong code or damaged backup');
  } finally {
    s.memzero(wk);
  }
  try {
    if (pt.length !== 64) fail('BAD_BACKUP', 'wrong code or damaged backup');
    const xSk = pt.slice(0, 32);
    const ed = s.crypto_sign_seed_keypair(pt.subarray(32, 64));
    const xPk = s.crypto_scalarmult_base(xSk);
    // §2 recovery: both re-derived public keys must equal the ones in KR
    if (!bytesEqual(xPk, record.xPk) || !bytesEqual(ed.publicKey, record.edPk)) {
      s.memzero(xSk);
      s.memzero(ed.privateKey);
      fail('OWN_KEY_MISMATCH', 'recovered keys do not match the key record');
    }
    return { userId: record.userId, edPk: ed.publicKey, edSk: ed.privateKey, xPk, xSk };
  } finally {
    s.memzero(pt);
  }
}

/** Re-derive public keys from the secret keys (used for own-key pinning on every unlock). */
export function derivePublic(keys: Pick<IdentityKeys, 'edSk' | 'xSk'>): { edPk: Bytes; xPk: Bytes } {
  const s = na();
  requireBytes(keys.edSk, 64, 'edSk');
  requireBytes(keys.xSk, 32, 'xSk');
  const ed = s.crypto_sign_seed_keypair(keys.edSk.subarray(0, 32));
  s.memzero(ed.privateKey);
  return { edPk: ed.publicKey, xPk: s.crypto_scalarmult_base(keys.xSk) };
}

/** Shape check plus: the public keys in `keys` must be the ones derived from its secret keys. */
function checkIdentity(keys: IdentityKeys): void {
  uuidToBytes(keys.userId);
  requireBytes(keys.edPk, 32, 'edPk');
  requireBytes(keys.xPk, 32, 'xPk');
  const d = derivePublic(keys);
  if (!bytesEqual(d.edPk, keys.edPk) || !bytesEqual(d.xPk, keys.xPk)) {
    fail('OWN_KEY_MISMATCH', 'public keys do not match the secret keys');
  }
}

/* ---------------- 3–7. Sending ---------------- */

export interface FileMeta {
  name: string;
  type: string;
  size: number;
}

export interface Manifest {
  v: 1;
  suite: 'seyf-v1';
  transfer_id: string;
  created_at: string;
  expires_at: string;
  max_opens: number;
  label: string;
  sender: { id: string; ed_pk: string /* b64 */ };
  recipients: { id: string; x_fp: string /* b64 of the 32-byte fingerprint */ }[];
  chunk_size: number;
  ct_len: number;
  ct_hash: string; // b64
  meta_hash: string; // b64
  key_commit: string; // b64
}

export interface RecipientPublic {
  userId: string;
  edPk: Bytes;
  xPk: Bytes;
}

export interface EncryptTransferInput {
  transferId: string; // from randomUuidV4()
  sender: IdentityKeys;
  createdAt: string; // ISO-8601 UTC "Z"
  expiresAt: string; // ISO-8601 UTC "Z"
  maxOpens: number;
  label: string;
  recipients: RecipientPublic[]; // verified + pinned by the caller (trust decision is the UI's, see sealFileKey rule)
  file: Bytes;
  meta: FileMeta;
  /** §10: external recipients without an account; one guest link each (link ids from randomUuidV4()) */
  guests?: { linkId: string }[];
}

export interface EncryptTransferOutput {
  object: Bytes; // "SEYF" ‖ 0x01 ‖ header(24) ‖ chunks
  ctLen: number;
  metaCt: Bytes;
  manifestBytes: Bytes; // canonical, fixed key order, no whitespace
  manifestSig: Bytes; // 64
  sealedKeys: { userId: string; sealedKey: Bytes /* 113 */ }[]; // same order as recipients
  /** §10: same order as input.guests; secret and code are shown to the sender once and never sent to the server */
  guestLinks: GuestLinkSecret[];
}

/** §10. `secret` (A, url-safe base64) goes in the link fragment; `code` (B) is read out by another channel.
 *  Only `wrappedKey` and `verifier` are sent to the server. */
export interface GuestLinkSecret {
  linkId: string;
  secret: string;
  code: string; // "XXXX-XXXX"
  wrappedKey: Bytes; // 153
  verifier: Bytes; // 32, SHA3-256
}

function isIsoUtc(s: unknown): s is string {
  return typeof s === 'string' && ISO_UTC_RE.test(s) && !Number.isNaN(Date.parse(s));
}

function isFileMeta(m: unknown): m is FileMeta {
  if (typeof m !== 'object' || m === null || Array.isArray(m)) return false;
  const r = m as Record<string, unknown>;
  return (
    Object.keys(r).length === 3 &&
    typeof r.name === 'string' &&
    typeof r.type === 'string' &&
    typeof r.size === 'number' &&
    Number.isSafeInteger(r.size) &&
    r.size >= 0
  );
}

/** JSON{name, type, size} in that fixed key order (§5). */
function serializeMeta(m: FileMeta): Uint8Array {
  return utf8('{"name":' + JSON.stringify(m.name) + ',"type":' + JSON.stringify(m.type) + ',"size":' + JSON.stringify(m.size) + '}');
}

/**
 * §6: the ONLY caller of crypto_box_seal. Seals 0x01 ‖ transfer_id ‖ recipient_id ‖ K (65 bytes → 113).
 * The trust decision (verified pin, or an explicit logged override) is taken by the UI before encryptTransfer.
 */
function sealFileKey(K: Uint8Array, transferId: Uint8Array, recipient: RecipientPublic): Uint8Array {
  const s = na();
  const pt = sealedPlaintext(transferId, uuidToBytes(recipient.userId), K);
  try {
    if (pt.length !== SEALED_PLAIN_LEN) fail('BAD_INPUT', 'sealed plaintext must be 65 bytes');
    const sealed = s.crypto_box_seal(pt, recipient.xPk);
    if (sealed.length !== SEALED_LEN) fail('BAD_INPUT', 'sealed key must be 113 bytes');
    return sealed;
  } finally {
    s.memzero(pt);
  }
}

/** §4: "SEYF" ‖ 0x01 ‖ header ‖ c_1 … c_n; TAG_FINAL on the last chunk; an empty file is one empty FINAL chunk. */
function encryptObject(file: Uint8Array, kFile: Uint8Array, ctx: Uint8Array): Uint8Array {
  const s = na();
  const { state, header } = s.crypto_secretstream_xchacha20poly1305_init_push(kFile);
  const n = Math.max(1, Math.ceil(file.length / CHUNK_SIZE));
  const out = new Uint8Array(OBJECT_HEADER_LEN + file.length + n * STREAM_ABYTES);
  out.set(utf8(OBJECT_MAGIC), 0);
  out[4] = FORMAT_VERSION;
  out.set(header, 5);
  let o = OBJECT_HEADER_LEN;
  for (let i = 0; i < n; i++) {
    const chunk = file.subarray(i * CHUNK_SIZE, Math.min(file.length, (i + 1) * CHUNK_SIZE));
    const tag =
      i === n - 1 ? s.crypto_secretstream_xchacha20poly1305_TAG_FINAL : s.crypto_secretstream_xchacha20poly1305_TAG_MESSAGE;
    const c = s.crypto_secretstream_xchacha20poly1305_push(state, chunk, ctx, tag);
    out.set(c, o);
    o += c.length;
  }
  if (o !== out.length) fail('BAD_INPUT', 'internal: object length mismatch');
  return out;
}

/** Steps 3–7 of the spec. The file key K and subkeys never leave this function. */
export function encryptTransfer(input: EncryptTransferInput): EncryptTransferOutput {
  const s = na();
  const { sender, recipients, file, meta } = input;

  // input validation (the caller's job, but cheap to re-check)
  const tid = uuidToBytes(input.transferId);
  checkIdentity(sender);
  const sid = uuidToBytes(sender.userId);
  if (!isIsoUtc(input.createdAt) || !isIsoUtc(input.expiresAt)) fail('BAD_INPUT', 'timestamps must be ISO-8601 UTC with Z');
  if (!Number.isSafeInteger(input.maxOpens) || input.maxOpens < 1) fail('BAD_INPUT', 'maxOpens must be a positive integer');
  if (typeof input.label !== 'string') fail('BAD_INPUT', 'label must be a string');
  if (!(file instanceof Uint8Array)) fail('BAD_INPUT', 'file must be bytes');
  if (!isFileMeta({ name: meta?.name, type: meta?.type, size: meta?.size })) fail('BAD_INPUT', 'bad file metadata');
  if (meta.size !== file.length) fail('BAD_INPUT', 'meta.size must equal the file length');
  if (!Array.isArray(recipients) || recipients.length === 0) fail('BAD_INPUT', 'at least one recipient');
  const guests = input.guests ?? [];
  if (!Array.isArray(guests)) fail('BAD_INPUT', 'guests must be a list');
  const seenGuests = new Set<string>();
  for (const g of guests) {
    uuidToBytes(g.linkId);
    if (seenGuests.has(g.linkId)) fail('BAD_INPUT', 'duplicate guest link id');
    seenGuests.add(g.linkId);
  }
  const seen = new Set<string>();
  for (const r of recipients) {
    uuidToBytes(r.userId);
    requireBytes(r.edPk, 32, 'recipient edPk');
    requireBytes(r.xPk, 32, 'recipient xPk');
    if (seen.has(r.userId)) fail('BAD_INPUT', 'duplicate recipient');
    seen.add(r.userId);
  }

  // §3: K and subkeys
  const K = s.randombytes_buf(32);
  const sub = deriveSubkeys(K);
  const ctx = transferCtx(tid, sid, sender.edPk, CHUNK_SIZE);
  try {
    const commit = keyCommit(sub.kCom, ctx);

    // §4: file object
    const object = encryptObject(file, sub.kFile, ctx);

    // §5: metadata blob = mnonce ‖ AEAD(meta, ad = ctx)
    const mnonce = s.randombytes_buf(24);
    const metaCt = concat(mnonce, s.crypto_aead_xchacha20poly1305_ietf_encrypt(serializeMeta(meta), ctx, null, mnonce, sub.kMeta));

    // §6: one sealed key per recipient
    const sealedKeys = recipients.map((r) => ({ userId: r.userId, sealedKey: sealFileKey(K, tid, r) }));

    // §7: manifest in fixed key order, signed with the domain label
    const manifest: Manifest = {
      v: 1,
      suite: SUITE,
      transfer_id: input.transferId,
      created_at: input.createdAt,
      expires_at: input.expiresAt,
      max_opens: input.maxOpens,
      label: input.label,
      sender: { id: sender.userId, ed_pk: toB64(sender.edPk) },
      recipients: recipients.map((r) => ({ id: r.userId, x_fp: toB64(fingerprint(r.userId, r.edPk, r.xPk)) })),
      chunk_size: CHUNK_SIZE,
      ct_len: object.length,
      ct_hash: toB64(H(object)),
      meta_hash: toB64(H(metaCt)),
      key_commit: toB64(commit),
    };
    const manifestBytes = serializeManifest(manifest);
    const manifestSig = s.crypto_sign_detached(manifestSigningInput(manifestBytes), sender.edSk);

    // §10: one wrapped key per guest link
    const guestLinks = guests.map((g) => makeGuestLink(K, tid, sid, sender.edPk, g.linkId));

    return { object, ctLen: object.length, metaCt, manifestBytes, manifestSig, sealedKeys, guestLinks };
  } finally {
    s.memzero(K);
    wipeSubkeys(sub);
  }
}

/* ---------------- 8. The nine-step recipient check ---------------- */

export interface OpenTransferInput {
  /** the transfer id the user asked to open (from the route) */
  requestedTransferId: string;
  self: IdentityKeys;
  /** the sender's Ed25519 public key from the LOCAL pin (or first-contact record), never from the manifest */
  pinnedSenderId: string;
  pinnedSenderEdPk: Bytes;
  manifestBytes: Bytes;
  manifestSig: Bytes;
  object: Bytes;
  metaCt: Bytes;
  sealedKey: Bytes;
  /** local clock, for the advisory expiry check */
  now?: Date;
}

export interface OpenTransferOutput {
  manifest: Manifest;
  meta: FileMeta;
  file: Bytes;
}

const MANIFEST_KEYS = 'v,suite,transfer_id,created_at,expires_at,max_opens,label,sender,recipients,chunk_size,ct_len,ct_hash,meta_hash,key_commit';

function isObj(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function isB64Of(x: unknown, len: number): x is string {
  if (typeof x !== 'string') return false;
  try {
    return fromB64(x).length === len;
  } catch {
    return false;
  }
}

/** Step 2 schema: every field present with the right type, and the bytes are the canonical serialization. */
function validateManifest(m: Record<string, unknown>, bytes: Uint8Array): Manifest {
  const bad: (why: string) => never = (why) => fail('BAD_VERSION', `manifest malformed: ${why}`, 2);
  if (Object.keys(m).join(',') !== MANIFEST_KEYS) bad('unexpected keys');
  if (typeof m.transfer_id !== 'string' || !UUID_RE.test(m.transfer_id)) bad('transfer_id');
  if (!isIsoUtc(m.created_at) || !isIsoUtc(m.expires_at)) bad('timestamps');
  if (!Number.isSafeInteger(m.max_opens) || (m.max_opens as number) < 1) bad('max_opens');
  if (typeof m.label !== 'string') bad('label');
  const snd = m.sender;
  if (!isObj(snd) || Object.keys(snd).join(',') !== 'id,ed_pk' || typeof snd.id !== 'string' || !UUID_RE.test(snd.id) || !isB64Of(snd.ed_pk, 32)) bad('sender');
  if (!Array.isArray(m.recipients) || m.recipients.length === 0) bad('recipients');
  const ids = new Set<string>();
  for (const r of m.recipients as unknown[]) {
    if (!isObj(r) || Object.keys(r).join(',') !== 'id,x_fp' || typeof r.id !== 'string' || !UUID_RE.test(r.id) || !isB64Of(r.x_fp, 32)) bad('recipient');
    const rr = r as { id: string };
    if (ids.has(rr.id)) bad('duplicate recipient');
    ids.add(rr.id);
  }
  if (m.chunk_size !== CHUNK_SIZE) bad('chunk_size');
  if (!Number.isSafeInteger(m.ct_len) || (m.ct_len as number) < 0) bad('ct_len');
  if (!isB64Of(m.ct_hash, 32) || !isB64Of(m.meta_hash, 32) || !isB64Of(m.key_commit, 32)) bad('hashes');
  const manifest = m as unknown as Manifest;
  // only one byte string is valid for a given manifest
  if (!bytesEqual(serializeManifest(manifest), bytes)) bad('not in canonical form');
  return manifest;
}

/** Step 9 (object part): secretstream pull with ad = ctx; TAG_FINAL on the last chunk and nothing after it. */
function decryptObject(object: Uint8Array, kFile: Uint8Array, ctx: Uint8Array): Uint8Array {
  const s = na();
  const bad: (why: string) => never = (why) => fail('BAD_CIPHERTEXT', `file ciphertext rejected: ${why}`, 9);
  if (object.length < OBJECT_HEADER_LEN + STREAM_ABYTES) bad('too short');
  if (!bytesEqual(object.subarray(0, 4), utf8(OBJECT_MAGIC)) || object[4] !== FORMAT_VERSION) bad('bad object header');
  const body = object.length - OBJECT_HEADER_LEN;
  const nChunks = Math.ceil(body / (CHUNK_SIZE + STREAM_ABYTES));
  // every chunk, including the last, must hold at least the 17-byte tag; checked before any output is sized
  if (body - (nChunks - 1) * (CHUNK_SIZE + STREAM_ABYTES) < STREAM_ABYTES) bad('truncated chunk');
  const out = new Uint8Array(body - nChunks * STREAM_ABYTES);
  let state;
  try {
    state = s.crypto_secretstream_xchacha20poly1305_init_pull(object.subarray(5, OBJECT_HEADER_LEN), kFile);
  } catch {
    bad('bad stream header');
  }
  let o = OBJECT_HEADER_LEN;
  let w = 0;
  let sawFinal = false;
  try {
    for (let i = 0; o < object.length; i++) {
      if (sawFinal) bad('bytes after the final chunk');
      const end = Math.min(object.length, o + CHUNK_SIZE + STREAM_ABYTES);
      const c = object.subarray(o, end);
      if (c.length < STREAM_ABYTES) bad('truncated chunk');
      let r: { message: Uint8Array; tag: number } | false;
      try {
        r = s.crypto_secretstream_xchacha20poly1305_pull(state, c, ctx);
      } catch {
        r = false;
      }
      if (!r) bad(`chunk ${i} does not authenticate`);
      if (r.tag === s.crypto_secretstream_xchacha20poly1305_TAG_FINAL) {
        sawFinal = true;
        // canonical form: an empty FINAL chunk only for an empty file
        if (r.message.length === 0 && i > 0) bad('empty final chunk after data');
      } else if (r.tag !== s.crypto_secretstream_xchacha20poly1305_TAG_MESSAGE) {
        bad('unexpected chunk tag');
      }
      out.set(r.message, w);
      w += r.message.length;
      s.memzero(r.message);
      o = end;
    }
    if (!sawFinal) bad('stream ends without the final tag');
    if (w !== out.length) bad('length mismatch');
    return out;
  } catch (e) {
    s.memzero(out); // never hand out partial plaintext
    throw e;
  }
}

/**
 * Runs steps 1–9 in order. Any failure throws SeyfCryptoError(code, msg, step) and returns no plaintext.
 * Codes by step: 1 BAD_SIGNATURE, 2 BAD_VERSION, 3 WRONG_TRANSFER, 4 NOT_A_RECIPIENT | KEY_MISMATCH,
 * 5 EXPIRED, 6 BAD_OBJECT, 7 BAD_SEALED_KEY, 8 BAD_COMMITMENT, 9 BAD_CIPHERTEXT.
 */
export function openTransfer(input: OpenTransferInput): OpenTransferOutput {
  const s = na();
  const { self } = input;

  // caller inputs (not attacker-controlled): malformed → BAD_INPUT, no step
  const requestedTid = uuidToBytes(input.requestedTransferId);
  const pinnedSid = uuidToBytes(input.pinnedSenderId);
  requireBytes(input.pinnedSenderEdPk, 32, 'pinnedSenderEdPk');
  const selfUid = uuidToBytes(self.userId);
  // own public keys are derived locally from the secret keys, never taken from anywhere else
  const own = derivePublic(self);
  requireAllBytes(input);
  if (!(input.sealedKey instanceof Uint8Array)) fail('BAD_INPUT', 'sealedKey must be bytes');

  // Steps 1–3
  const manifest = checkManifest(input.manifestBytes, input.manifestSig, input.pinnedSenderId, input.pinnedSenderEdPk, input.requestedTransferId);

  // Step 4: own id in recipients, with x_fp equal to the locally computed own fingerprint
  const mine = manifest.recipients.find((r) => r.id === self.userId);
  if (!mine) fail('NOT_A_RECIPIENT', 'you are not a recipient of this transfer', 4);
  if (!bytesEqual(fromB64(mine.x_fp), fingerprintBytes(selfUid, own.edPk, own.xPk))) {
    fail('KEY_MISMATCH', 'the transfer was sealed to a different key for you', 4);
  }

  // Steps 5–6
  checkExpiryAndObject(manifest, input.object, input.metaCt, input.now);

  // Step 7: open the sealed key; 65 bytes, version 0x01, transfer id and own id inside
  if (input.sealedKey.length !== SEALED_LEN) fail('BAD_SEALED_KEY', 'sealed key has the wrong length', 7);
  let sp: Uint8Array;
  try {
    sp = s.crypto_box_seal_open(input.sealedKey, own.xPk, self.xSk);
  } catch {
    fail('BAD_SEALED_KEY', 'sealed key does not open', 7);
  }
  let K: Uint8Array;
  try {
    if (
      sp.length !== SEALED_PLAIN_LEN ||
      sp[0] !== FORMAT_VERSION ||
      !bytesEqual(sp.subarray(1, 17), requestedTid) ||
      !bytesEqual(sp.subarray(17, 33), selfUid)
    ) {
      fail('BAD_SEALED_KEY', 'sealed key is not bound to this transfer and recipient', 7);
    }
    K = sp.slice(33, 65);
  } finally {
    s.memzero(sp);
  }

  try {
    // Steps 8–9
    return decryptWithKey(K, manifest, pinnedSid, input.metaCt, input.object);
  } finally {
    s.memzero(K);
  }
}

function requireAllBytes(input: { manifestBytes: Bytes; manifestSig: Bytes; object: Bytes; metaCt: Bytes }): void {
  for (const [name, b] of [['manifestBytes', input.manifestBytes], ['manifestSig', input.manifestSig], ['object', input.object], ['metaCt', input.metaCt]] as const) {
    if (!(b instanceof Uint8Array)) fail('BAD_INPUT', `${name} must be bytes`);
  }
}

/** Steps 1–3: signature over the stored bytes with the trusted sender key; sender in the manifest is that sender;
 *  version, schema and canonical form; the transfer asked for. */
function checkManifest(manifestBytes: Bytes, manifestSig: Bytes, senderId: string, senderEdPk: Bytes, requestedTransferId: string): Manifest {
  const s = na();
  if (manifestSig.length !== 64 || !s.crypto_sign_verify_detached(manifestSig, manifestSigningInput(manifestBytes), senderEdPk)) {
    fail('BAD_SIGNATURE', 'manifest signature does not verify under the pinned sender key', 1);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromUtf8(manifestBytes));
  } catch {
    fail('BAD_VERSION', 'manifest is not valid UTF-8 JSON', 2);
  }
  if (!isObj(parsed)) fail('BAD_VERSION', 'manifest is not an object', 2);
  const psnd = parsed.sender;
  if (!isObj(psnd) || psnd.id !== senderId || psnd.ed_pk !== toB64(senderEdPk)) {
    fail('BAD_SIGNATURE', 'manifest sender is not the pinned sender', 1);
  }
  if (parsed.v !== 1 || parsed.suite !== SUITE) fail('BAD_VERSION', 'unsupported manifest version or suite', 2);
  const manifest = validateManifest(parsed, manifestBytes);
  if (manifest.transfer_id !== requestedTransferId) fail('WRONG_TRANSFER', 'manifest is for a different transfer', 3);
  return manifest;
}

/** Steps 5–6: advisory expiry by the local clock; object length and hash; metadata hash. */
function checkExpiryAndObject(manifest: Manifest, object: Bytes, metaCt: Bytes, now: Date | undefined): void {
  if (Date.parse(manifest.expires_at) <= (now ?? new Date()).getTime()) fail('EXPIRED', 'transfer has expired', 5);
  if (object.length !== manifest.ct_len) fail('BAD_OBJECT', 'object length does not match the manifest', 6);
  if (!bytesEqual(H(object), fromB64(manifest.ct_hash))) fail('BAD_OBJECT', 'object hash does not match the manifest', 6);
  if (!bytesEqual(H(metaCt), fromB64(manifest.meta_hash))) fail('BAD_OBJECT', 'metadata hash does not match the manifest', 6);
}

/** Steps 8–9 with the file key K (the caller wipes K). Plaintext only after the final tag. */
function decryptWithKey(K: Uint8Array, manifest: Manifest, senderIdBytes: Uint8Array, metaCt: Bytes, object: Bytes): OpenTransferOutput {
  const s = na();
  let sub: Subkeys | undefined;
  try {
    // Step 8: subkeys and ctx from the verified manifest fields; recompute key_commit
    sub = deriveSubkeys(K);
    const ctx = transferCtx(uuidToBytes(manifest.transfer_id), senderIdBytes, fromB64(manifest.sender.ed_pk), manifest.chunk_size);
    if (!bytesEqual(keyCommit(sub.kCom, ctx), fromB64(manifest.key_commit))) {
      fail('BAD_COMMITMENT', 'key commitment does not match', 8);
    }

    // Step 9: metadata, then every chunk; plaintext only after the final tag
    const mc = metaCt;
    if (mc.length < 24 + 16) fail('BAD_CIPHERTEXT', 'metadata ciphertext too short', 9);
    let metaPt: Uint8Array;
    try {
      metaPt = s.crypto_aead_xchacha20poly1305_ietf_decrypt(null, mc.subarray(24), ctx, mc.subarray(0, 24), sub.kMeta);
    } catch {
      fail('BAD_CIPHERTEXT', 'metadata does not decrypt', 9);
    }
    let meta: unknown;
    try {
      meta = JSON.parse(fromUtf8(metaPt));
    } catch {
      fail('BAD_CIPHERTEXT', 'metadata is not valid JSON', 9);
    } finally {
      s.memzero(metaPt);
    }
    if (!isFileMeta(meta)) fail('BAD_CIPHERTEXT', 'metadata has the wrong shape', 9);
    const file = decryptObject(object, sub.kFile, ctx);
    if (file.length !== meta.size) {
      s.memzero(file);
      fail('BAD_CIPHERTEXT', 'file length does not match the metadata', 9);
    }
    return { manifest, meta: { name: meta.name, type: meta.type, size: meta.size }, file };
  } finally {
    if (sub) wipeSubkeys(sub);
  }
}

/* ---------------- 10. Guest links ---------------- */

/** "XXXX-XXXX"; case-insensitive on input, I/L→1, O→0. */
function parseGuestCode(display: string): Uint8Array {
  if (typeof display !== 'string') fail('BAD_ACCESS_CODE', 'access code must be text');
  const norm = display.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  const b = crockfordDecode(norm, GUEST_CODE_BYTES);
  if (!b) fail('BAD_ACCESS_CODE', 'access code has the wrong length or characters');
  return b;
}

function parseGuestSecret(secret: string): Uint8Array {
  const s = na();
  if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(secret)) fail('BAD_INPUT', 'link secret is malformed');
  let a: Uint8Array;
  try {
    a = s.from_base64(secret, s.base64_variants.URLSAFE_NO_PADDING);
  } catch {
    fail('BAD_INPUT', 'link secret is malformed');
  }
  if (a.length !== 32) fail('BAD_INPUT', 'link secret is malformed');
  return a;
}

function guestKeys(A: Uint8Array, linkId: Uint8Array, B: Uint8Array): { P: Uint8Array; W: Uint8Array } {
  return {
    P: Hk(A, concat(utf8(LABEL_GUEST_PROOF), linkId, B)),
    W: Hk(A, concat(utf8(LABEL_GUEST_WRAP), linkId, B)),
  };
}

function guestVerifierOf(P: Uint8Array): Uint8Array {
  return na().crypto_hash_sha3256(concat(utf8(LABEL_GUEST_VERIFIER), P));
}

function guestAad(linkId: string): Uint8Array {
  return utf8(LABEL_GUEST_KEY + linkId);
}

/** §10: the only place that wraps K for a guest. */
function makeGuestLink(K: Uint8Array, tid: Uint8Array, sid: Uint8Array, senderEdPk: Uint8Array, linkId: string): GuestLinkSecret {
  const s = na();
  const lid = uuidToBytes(linkId);
  const A = s.randombytes_buf(32);
  const B = s.randombytes_buf(GUEST_CODE_BYTES);
  const { P, W } = guestKeys(A, lid, B);
  const plain = concat(Uint8Array.of(GUEST_VERSION), tid, lid, sid, senderEdPk, K);
  try {
    if (plain.length !== GUEST_PLAIN_LEN) fail('BAD_INPUT', 'internal: guest plaintext length');
    const nonce = s.randombytes_buf(24);
    const wrappedKey = concat(nonce, s.crypto_aead_xchacha20poly1305_ietf_encrypt(plain, guestAad(linkId), null, nonce, W));
    if (wrappedKey.length !== GUEST_WRAPPED_LEN) fail('BAD_INPUT', 'internal: wrapped key length');
    return {
      linkId,
      secret: s.to_base64(A, s.base64_variants.URLSAFE_NO_PADDING),
      code: group(crockfordEncode(B), 4, '-'),
      wrappedKey,
      verifier: guestVerifierOf(P),
    };
  } finally {
    s.memzero(plain);
    s.memzero(W);
    s.memzero(A);
    s.memzero(B);
  }
}

/** §10: the proof P the guest sends to open. Throws BAD_ACCESS_CODE for a malformed code. */
export function guestProof(linkId: string, secret: string, code: string): Bytes {
  const A = parseGuestSecret(secret);
  const B = parseGuestCode(code);
  const { P, W } = guestKeys(A, uuidToBytes(linkId), B);
  na().memzero(W);
  return P;
}

/** §10: V = SHA3-256("seyf/v1/guest-verifier" ‖ P), as the server computes it. */
export function guestVerifier(proof: Bytes): Bytes {
  requireBytes(proof, 32, 'proof');
  return guestVerifierOf(proof);
}

export interface OpenGuestTransferInput {
  requestedTransferId: string;
  linkId: string;
  secret: string; // from the URL fragment
  code: string; // typed by the guest
  manifestBytes: Bytes;
  manifestSig: Bytes;
  object: Bytes;
  metaCt: Bytes;
  wrappedKey: Bytes;
  now?: Date;
}

export interface OpenGuestTransferOutput extends OpenTransferOutput {
  /** the sender as bound inside the wrapped key (not taken from the server) */
  sender: { id: string; edPk: Bytes };
}

/**
 * §10 guest check: G1 unwrap (reported as step 7), then steps 1–3, 5–6, 8–9 of the recipient check.
 * Any failure throws SeyfCryptoError and returns no plaintext.
 */
export function openGuestTransfer(input: OpenGuestTransferInput): OpenGuestTransferOutput {
  const s = na();
  const tid = uuidToBytes(input.requestedTransferId);
  const lid = uuidToBytes(input.linkId);
  const A = parseGuestSecret(input.secret);
  const B = parseGuestCode(input.code);
  requireAllBytes(input);
  if (!(input.wrappedKey instanceof Uint8Array)) fail('BAD_INPUT', 'wrappedKey must be bytes');

  // G1: unwrap; version, transfer id and link id inside
  const { P, W } = guestKeys(A, lid, B);
  s.memzero(P);
  s.memzero(A);
  if (input.wrappedKey.length !== GUEST_WRAPPED_LEN) {
    s.memzero(W);
    fail('BAD_SEALED_KEY', 'wrapped key has the wrong length', 7);
  }
  let gp: Uint8Array;
  try {
    gp = s.crypto_aead_xchacha20poly1305_ietf_decrypt(null, input.wrappedKey.subarray(24), guestAad(input.linkId), input.wrappedKey.subarray(0, 24), W);
  } catch {
    fail('BAD_SEALED_KEY', 'wrapped key does not open with this link and code', 7);
  } finally {
    s.memzero(W);
  }
  let K: Uint8Array;
  let senderId: Uint8Array;
  let senderEdPk: Uint8Array;
  try {
    if (gp.length !== GUEST_PLAIN_LEN || gp[0] !== GUEST_VERSION || !bytesEqual(gp.subarray(1, 17), tid) || !bytesEqual(gp.subarray(17, 33), lid)) {
      fail('BAD_SEALED_KEY', 'wrapped key is not bound to this transfer and link', 7);
    }
    senderId = gp.slice(33, 49);
    senderEdPk = gp.slice(49, 81);
    K = gp.slice(81, 113);
  } finally {
    s.memzero(gp);
  }
  try {
    const manifest = checkManifest(input.manifestBytes, input.manifestSig, bytesToUuid(senderId), senderEdPk, input.requestedTransferId);
    checkExpiryAndObject(manifest, input.object, input.metaCt, input.now);
    const out = decryptWithKey(K, manifest, senderId, input.metaCt, input.object);
    return { ...out, sender: { id: bytesToUuid(senderId), edPk: senderEdPk } };
  } finally {
    s.memzero(K);
  }
}

/* ---------------- §12 Guardian recovery (Shamir 3-of-5) ---------------- */

export const GUARDIAN_COUNT = 5;
export const GUARDIAN_THRESHOLD = 3;

export interface GuardianSetupInput {
  self: IdentityKeys;
  /** UUIDv4 from this client; a new setup replaces the old one */
  setupId: string;
  /** exactly five distinct colleagues, not the user, keys already checked by the UI (pinned or verified) */
  guardians: RecipientPublic[];
}

export interface GuardianSetupOutput {
  /** §2 backup of the identity keys, wrapped under the guardian code G instead of the recovery code (104 bytes) */
  guardianBackup: Bytes;
  /** same order as input.guardians; 114 bytes each */
  shares: { guardianId: string; sealedShare: Bytes }[];
}

function sharePlain(version: number, a: Bytes, b: Bytes, c: Bytes, x: number, y: Bytes): Bytes {
  const pt = new Uint8Array(SHARE_PLAIN_LEN);
  pt[0] = version;
  pt.set(a, 1);
  pt.set(b, 17);
  pt.set(c, 33);
  pt[49] = x;
  pt.set(y, 50);
  return pt;
}

/**
 * §12 setup. A fresh 16-byte guardian code G wraps a second copy of the key backup; G is split 3-of-5 and each
 * share is sealed to one guardian with the owner, setup and guardian ids inside. G never leaves this function.
 */
export function setupGuardians(input: GuardianSetupInput): GuardianSetupOutput {
  checkIdentity(input.self);
  const s = na();
  const g = input.guardians;
  if (!Array.isArray(g) || g.length !== GUARDIAN_COUNT) fail('BAD_INPUT', `exactly ${GUARDIAN_COUNT} guardians are needed`);
  const ids = new Set(g.map((x) => x.userId));
  if (ids.size !== GUARDIAN_COUNT || ids.has(input.self.userId)) fail('BAD_INPUT', 'guardians must be distinct and must not include the user');
  const setup = uuidToBytes(input.setupId);
  const owner = uuidToBytes(input.self.userId);
  const G = s.randombytes_buf(16);
  try {
    const guardianBackup = wrapBackup(input.self, G);
    const parts = shamirSplit(G, GUARDIAN_COUNT, GUARDIAN_THRESHOLD);
    const shares = g.map((r, i) => {
      requireBytes(r.xPk, 32, 'guardian.xPk');
      const part = parts[i]!;
      const pt = sharePlain(GUARDIAN_SHARE_VERSION, setup, owner, uuidToBytes(r.userId), part.x, part.y);
      try {
        return { guardianId: r.userId, sealedShare: s.crypto_box_seal(pt, r.xPk) };
      } finally {
        s.memzero(pt);
        s.memzero(part.y);
      }
    });
    return { guardianBackup, shares };
  } finally {
    s.memzero(G);
  }
}

/** One-time X25519 key pair for a recovery request, made on the new device. Keep `sk` in memory only. */
export function recoveryRequestKeys(): { pk: Bytes; sk: Bytes } {
  const k = na().crypto_box_keypair();
  return { pk: k.publicKey, sk: k.privateKey };
}

/**
 * §12 short code, 8 Crockford characters "XXXX-XXXX". The new device shows it; each guardian computes it from
 * what the server relays and compares it with the person by phone or in person. A server-made request key gives
 * a different code.
 */
export function recoveryRequestCode(requestId: string, requestPk: Bytes): string {
  requireBytes(requestPk, 32, 'requestPk');
  const h = H(concat(utf8(LABEL_RECOVERY_REQUEST), uuidToBytes(requestId), requestPk));
  return group(crockfordEncode(h.subarray(0, 5)), 4, '-');
}

export interface ApproveRecoveryInput {
  /** the guardian's own keys */
  self: IdentityKeys;
  ownerId: string;
  setupId: string;
  requestId: string;
  requestPk: Bytes;
  sealedShare: Bytes;
}

/** §12 guardian side: open the share, check it belongs to this owner, setup and guardian, re-seal it to the request key. */
export function approveRecovery(input: ApproveRecoveryInput): Bytes {
  checkIdentity(input.self);
  requireBytes(input.requestPk, 32, 'requestPk');
  const s = na();
  if (!(input.sealedShare instanceof Uint8Array) || input.sealedShare.length !== SHARE_SEALED_LEN) fail('BAD_SHARE', 'share has the wrong size');
  let pt: Bytes;
  try {
    pt = s.crypto_box_seal_open(input.sealedShare, input.self.xPk, input.self.xSk);
  } catch {
    fail('BAD_SHARE', 'this share is not sealed to you');
  }
  try {
    if (
      pt.length !== SHARE_PLAIN_LEN ||
      pt[0] !== GUARDIAN_SHARE_VERSION ||
      !bytesEqual(pt.subarray(1, 17), uuidToBytes(input.setupId)) ||
      !bytesEqual(pt.subarray(17, 33), uuidToBytes(input.ownerId)) ||
      !bytesEqual(pt.subarray(33, 49), uuidToBytes(input.self.userId)) ||
      pt[49] === 0
    ) {
      fail('BAD_SHARE', 'the share does not belong to this person or setup');
    }
    const out = sharePlain(RELEASED_SHARE_VERSION, uuidToBytes(input.requestId), pt.subarray(1, 17), pt.subarray(17, 33), pt[49]!, pt.subarray(50, 66));
    try {
      return s.crypto_box_seal(out, input.requestPk);
    } finally {
      s.memzero(out);
    }
  } finally {
    s.memzero(pt);
  }
}

export interface RecoverWithGuardiansInput {
  requestId: string;
  requestPk: Bytes;
  requestSk: Bytes;
  setupId: string;
  /** the user's own key record, already verified (§1) */
  record: KeyRecord;
  guardianBackup: Bytes;
  releasedShares: Bytes[];
}

/**
 * §12 new device: open the re-sealed shares, keep the valid distinct ones, rebuild G from any three and unwrap the
 * guardian backup (§2 check: both public keys must equal the record). A wrong or forged share only makes one
 * combination fail; another is tried. Fewer than three valid shares: NOT_ENOUGH_SHARES.
 */
export function recoverWithGuardians(input: RecoverWithGuardiansInput): IdentityKeys {
  const s = na();
  requireBytes(input.requestPk, 32, 'requestPk');
  requireBytes(input.requestSk, 32, 'requestSk');
  const req = uuidToBytes(input.requestId);
  const setup = uuidToBytes(input.setupId);
  const owner = uuidToBytes(input.record.userId);
  const byX = new Map<number, Bytes>();
  for (const sealed of input.releasedShares) {
    if (!(sealed instanceof Uint8Array) || sealed.length !== SHARE_SEALED_LEN) continue;
    let pt: Bytes;
    try {
      pt = s.crypto_box_seal_open(sealed, input.requestPk, input.requestSk);
    } catch {
      continue;
    }
    if (
      pt.length === SHARE_PLAIN_LEN &&
      pt[0] === RELEASED_SHARE_VERSION &&
      bytesEqual(pt.subarray(1, 17), req) &&
      bytesEqual(pt.subarray(17, 33), setup) &&
      bytesEqual(pt.subarray(33, 49), owner) &&
      pt[49]! >= 1 &&
      pt[49]! <= GUARDIAN_COUNT &&
      !byX.has(pt[49]!)
    ) {
      byX.set(pt[49]!, pt.slice(50, 66));
    }
    s.memzero(pt);
  }
  const xs = [...byX.keys()];
  try {
    if (xs.length < GUARDIAN_THRESHOLD) fail('NOT_ENOUGH_SHARES', `${xs.length} valid share(s); ${GUARDIAN_THRESHOLD} are needed`);
    for (let a = 0; a < xs.length; a++)
      for (let b = a + 1; b < xs.length; b++)
        for (let c = b + 1; c < xs.length; c++) {
          const G = shamirCombine([xs[a]!, xs[b]!, xs[c]!].map((x) => ({ x, y: byX.get(x)! })));
          try {
            return unwrapBackup(input.guardianBackup, G, input.record);
          } catch (e) {
            if (!(e instanceof SeyfCryptoError) || e.code !== 'BAD_BACKUP') throw e;
          } finally {
            s.memzero(G);
          }
        }
    return fail('BAD_BACKUP', 'the shares do not rebuild the guardian code');
  } finally {
    for (const y of byX.values()) s.memzero(y);
  }
}

/** Parse manifest bytes WITHOUT trusting them — only for showing "who sent this" before a pin exists. Do not use for decisions. */
export function peekManifestSender(manifestBytes: Bytes): { id: string; ed_pk: string } {
  let m: unknown;
  try {
    m = JSON.parse(fromUtf8(manifestBytes));
  } catch {
    fail('BAD_INPUT', 'manifest is not valid UTF-8 JSON');
  }
  if (!isObj(m) || !isObj(m.sender) || typeof m.sender.id !== 'string' || typeof m.sender.ed_pk !== 'string') {
    fail('BAD_INPUT', 'manifest has no sender');
  }
  return { id: m.sender.id, ed_pk: m.sender.ed_pk };
}

export * from './drive.js';
export * from './transparency.js';
