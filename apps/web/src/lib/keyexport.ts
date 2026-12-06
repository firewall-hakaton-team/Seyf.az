/**
 * "Export for Windows": the identity keys, wrapped under a passphrase, for the desktop app (docs/windows-client-plan.md §4).
 * A key-transport format, not part of seyf-v1. Argon2id needs the libsodium "sumo" build, loaded only on this screen.
 *
 *   key = crypto_pwhash(32, NFC(passphrase), salt(16), opslimit, memlimit, ARGON2ID13)
 *   ct  = XChaCha20-Poly1305-IETF(x_sk ‖ ed_seed, aad = "seyf/v1/key-export|" ‖ user_id ‖ "|" ‖ hex(x_pk) ‖ "|" ‖ hex(ed_pk), nonce(24))
 */
import type { IdentityKeys } from '@seyf/crypto';

export const KEY_EXPORT_SUITE = 'seyf-key-export-v1';
export const KEY_EXPORT_OPSLIMIT = 3;
export const KEY_EXPORT_MEMLIMIT = 256 * 1024 * 1024;
export const KEY_EXPORT_MIN_PASSPHRASE = 12;
const LABEL = 'seyf/v1/key-export|';

export interface KeyExportFile {
  v: 1;
  suite: typeof KEY_EXPORT_SUITE;
  userId: string;
  edPk: string;
  xPk: string;
  kdf: { alg: 'argon2id13'; opslimit: number; memlimit: number };
  salt: string;
  nonce: string;
  ct: string;
}

type Sodium = typeof import('libsodium-wrappers-sumo');

let sumo: Promise<Sodium> | null = null;
export function loadSumo(): Promise<Sodium> {
  sumo ??= import('libsodium-wrappers-sumo').then(async (m) => {
    const s = (m.default ?? m) as Sodium;
    await s.ready;
    return s;
  });
  return sumo;
}

function aad(s: Sodium, userId: string, xPk: Uint8Array, edPk: Uint8Array): Uint8Array {
  return s.from_string(`${LABEL}${userId}|${s.to_hex(xPk)}|${s.to_hex(edPk)}`);
}

function derive(s: Sodium, passphrase: string, salt: Uint8Array, opslimit: number, memlimit: number): Uint8Array {
  const pw = s.from_string(passphrase.normalize('NFC'));
  try {
    return s.crypto_pwhash(32, pw, salt, opslimit, memlimit, s.crypto_pwhash_ALG_ARGON2ID13);
  } finally {
    s.memzero(pw);
  }
}

const b64 = (s: Sodium, b: Uint8Array) => s.to_base64(b, s.base64_variants.ORIGINAL);
const unb64 = (s: Sodium, t: string) => s.from_base64(t, s.base64_variants.ORIGINAL);

export async function exportKeys(keys: IdentityKeys, passphrase: string): Promise<KeyExportFile> {
  if ([...passphrase].length < KEY_EXPORT_MIN_PASSPHRASE) throw new Error(`The passphrase needs at least ${KEY_EXPORT_MIN_PASSPHRASE} characters.`);
  const s = await loadSumo();
  const salt = s.randombytes_buf(s.crypto_pwhash_SALTBYTES);
  const nonce = s.randombytes_buf(24);
  const key = derive(s, passphrase, salt, KEY_EXPORT_OPSLIMIT, KEY_EXPORT_MEMLIMIT);
  const pt = new Uint8Array(64);
  pt.set(keys.xSk, 0);
  pt.set(keys.edSk.subarray(0, 32), 32);
  try {
    const ct = s.crypto_aead_xchacha20poly1305_ietf_encrypt(pt, aad(s, keys.userId, keys.xPk, keys.edPk), null, nonce, key);
    return {
      v: 1,
      suite: KEY_EXPORT_SUITE,
      userId: keys.userId,
      edPk: b64(s, keys.edPk),
      xPk: b64(s, keys.xPk),
      kdf: { alg: 'argon2id13', opslimit: KEY_EXPORT_OPSLIMIT, memlimit: KEY_EXPORT_MEMLIMIT },
      salt: b64(s, salt),
      nonce: b64(s, nonce),
      ct: b64(s, ct),
    };
  } finally {
    s.memzero(pt);
    s.memzero(key);
  }
}

/** Inverse of exportKeys; used by tests. Re-derives both public keys and requires them to match the file. */
export async function importKeys(f: KeyExportFile, passphrase: string): Promise<IdentityKeys> {
  const s = await loadSumo();
  if (f.v !== 1 || f.suite !== KEY_EXPORT_SUITE || f.kdf.alg !== 'argon2id13') throw new Error('Not a Seyf key export.');
  if (f.kdf.opslimit < KEY_EXPORT_OPSLIMIT || f.kdf.memlimit < KEY_EXPORT_MEMLIMIT) throw new Error('The key export is too weak.');
  const edPk = unb64(s, f.edPk);
  const xPk = unb64(s, f.xPk);
  const key = derive(s, passphrase, unb64(s, f.salt), f.kdf.opslimit, f.kdf.memlimit);
  let pt: Uint8Array;
  try {
    pt = s.crypto_aead_xchacha20poly1305_ietf_decrypt(null, unb64(s, f.ct), aad(s, f.userId, xPk, edPk), unb64(s, f.nonce), key);
  } catch {
    throw new Error('Wrong passphrase or damaged file.');
  } finally {
    s.memzero(key);
  }
  const xSk = pt.slice(0, 32);
  const ed = s.crypto_sign_seed_keypair(pt.subarray(32, 64));
  s.memzero(pt);
  if (s.to_hex(s.crypto_scalarmult_base(xSk)) !== s.to_hex(xPk) || s.to_hex(ed.publicKey) !== s.to_hex(edPk)) throw new Error('The keys do not match the file.');
  return { userId: f.userId, edPk: ed.publicKey, edSk: ed.privateKey, xPk, xSk };
}

export function keyExportFileName(email: string): string {
  return `${email.replace(/[^A-Za-z0-9._-]/g, '_')}.seyfkey`;
}
