import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { STORAGE_CHUNK_OVERHEAD, STORAGE_CHUNK_SIZE } from '../../contracts/src/index.js';
import {
  DRIVE_CHUNK_SIZE,
  decryptDriveChunk,
  decryptDriveName,
  driveChunkCount,
  driveNameHash,
  driveQueryTokens,
  driveSearchKey,
  driveSearchTokens,
  encryptDriveChunk,
  encryptDriveName,
  fromB64,
  generateDriveFileKey,
  openDriveFileKey,
  randomUuidV4,
  ready,
  sealDriveFileKey,
  toB64,
  uuidToBytes,
  type DriveSearchKey,
} from './index.js';
import { concat, u32be, utf8 } from './internal.js';
import { na } from './sodium.js';
import { expectFail, party } from './testkit.js';

await ready();

const s = na();

function tag(word: string, search: DriveSearchKey): string {
  return s.to_hex(s.crypto_generichash(16, utf8('seyf/v1/drive-token|' + word), search.key));
}

function expected(pairs: [string, number][], search: DriveSearchKey): string[] {
  return pairs.map(([w, n]) => `${tag(w, search)}:${n}`);
}

function sorted(a: string[]): string[] {
  return [...a].sort();
}

function flip(b: Uint8Array, i: number): Uint8Array {
  const c = b.slice();
  c[i] = c[i]! ^ 0x01;
  return c;
}

describe('drive search key', () => {
  const me = party();

  it('is the specified derivation from xSk', () => {
    const root = s.crypto_generichash(32, concat(utf8('seyf/v1/drive-search'), me.xSk), null);
    const key = s.crypto_kdf_derive_from_key(32, 1, 'seyfdrsk', root);
    expect(s.to_hex(driveSearchKey(me).key)).toBe(s.to_hex(key));
  });

  it('is stable for one identity and differs between identities', () => {
    expect(s.to_hex(driveSearchKey(me).key)).toBe(s.to_hex(driveSearchKey(me).key));
    expect(s.to_hex(driveSearchKey(party()).key)).not.toBe(s.to_hex(driveSearchKey(me).key));
  });

  it('rejects a malformed secret key', () => {
    expectFail(() => driveSearchKey({ xSk: new Uint8Array(31) }), 'BAD_INPUT');
  });
});

describe('drive file key', () => {
  it('is 32 random bytes', () => {
    const a = generateDriveFileKey();
    expect(a.length).toBe(32);
    expect(s.to_hex(a)).not.toBe(s.to_hex(generateDriveFileKey()));
  });
});

describe('sealed drive file key', () => {
  const me = party();
  const fileId = randomUuidV4();
  const K = generateDriveFileKey();
  const sealed = sealDriveFileKey(K, fileId, me.xPk);

  it('round-trips and is 97 bytes', () => {
    expect(fromB64(sealed).length).toBe(97);
    expect(s.to_hex(openDriveFileKey(sealed, fileId, me))).toBe(s.to_hex(K));
  });

  it('holds 0x02 ‖ file id ‖ K', () => {
    const pt = s.crypto_box_seal_open(fromB64(sealed), me.xPk, me.xSk);
    expect(pt.length).toBe(49);
    expect(pt[0]).toBe(0x02);
    expect(s.to_hex(pt.subarray(1, 17))).toBe(s.to_hex(uuidToBytes(fileId)));
    expect(s.to_hex(pt.subarray(17))).toBe(s.to_hex(K));
  });

  it('is bound to the file id', () => {
    expectFail(() => openDriveFileKey(sealed, randomUuidV4(), me), 'BAD_SEALED_KEY');
  });

  it('opens only for the owner', () => {
    expectFail(() => openDriveFileKey(sealed, fileId, party()), 'BAD_SEALED_KEY');
  });

  it('rejects a wrong version byte', () => {
    const forged = toB64(s.crypto_box_seal(concat(Uint8Array.of(0x01), uuidToBytes(fileId), K), me.xPk));
    expectFail(() => openDriveFileKey(forged, fileId, me), 'BAD_SEALED_KEY');
  });

  it('rejects damaged, truncated, extended and non-base64 input', () => {
    const raw = fromB64(sealed);
    expectFail(() => openDriveFileKey(toB64(flip(raw, 60)), fileId, me), 'BAD_SEALED_KEY');
    expectFail(() => openDriveFileKey(toB64(raw.subarray(0, 96)), fileId, me), 'BAD_SEALED_KEY');
    expectFail(() => openDriveFileKey(toB64(concat(raw, Uint8Array.of(0))), fileId, me), 'BAD_SEALED_KEY');
    expectFail(() => openDriveFileKey('not base64!', fileId, me), 'BAD_SEALED_KEY');
  });

  it('rejects malformed caller input', () => {
    expectFail(() => sealDriveFileKey(new Uint8Array(16), fileId, me.xPk), 'BAD_INPUT');
    expectFail(() => sealDriveFileKey(K, 'not-a-uuid', me.xPk), 'BAD_INPUT');
    expectFail(() => sealDriveFileKey(K, fileId.toUpperCase(), me.xPk), 'BAD_INPUT');
  });
});

describe('encrypted drive names', () => {
  const fileId = randomUuidV4();
  const K = generateDriveFileKey();

  for (const name of ['report.pdf', 'Hesabat İyul 2026 — şəxsi.docx', 'x', '😀 emoji.txt', 'a'.repeat(1024)]) {
    it(`round-trips ${JSON.stringify(name.slice(0, 24))}`, () => {
      expect(decryptDriveName(encryptDriveName(name, K, fileId), K, fileId)).toBe(name);
    });
  }

  it('is the specified construction', () => {
    const blob = fromB64(encryptDriveName('plan.txt', K, fileId));
    const kn = s.crypto_kdf_derive_from_key(32, 2, 'seyfdrnm', K);
    const pt = s.crypto_aead_xchacha20poly1305_ietf_decrypt(null, blob.subarray(24), utf8('seyf/v1/drive-name|' + fileId), blob.subarray(0, 24), kn);
    expect(new TextDecoder().decode(pt)).toBe('plan.txt');
    expect(blob.length).toBe(24 + 8 + 16);
  });

  it('uses a fresh nonce every time', () => {
    expect(encryptDriveName('same', K, fileId)).not.toBe(encryptDriveName('same', K, fileId));
  });

  it('fails under another file id or key', () => {
    const enc = encryptDriveName('secret.txt', K, fileId);
    expectFail(() => decryptDriveName(enc, K, randomUuidV4()), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveName(enc, generateDriveFileKey(), fileId), 'BAD_CIPHERTEXT');
  });

  it('fails when damaged, truncated or extended', () => {
    const raw = fromB64(encryptDriveName('secret.txt', K, fileId));
    expectFail(() => decryptDriveName(toB64(flip(raw, 30)), K, fileId), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveName(toB64(raw.subarray(0, raw.length - 1)), K, fileId), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveName(toB64(concat(raw, Uint8Array.of(0))), K, fileId), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveName(toB64(raw.subarray(0, 40)), K, fileId), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveName('%%%', K, fileId), 'BAD_CIPHERTEXT');
  });

  it('rejects a decrypted name that is empty or too long', () => {
    const kn = s.crypto_kdf_derive_from_key(32, 2, 'seyfdrnm', K);
    const seal = (pt: Uint8Array): string => {
      const nonce = s.randombytes_buf(24);
      return toB64(concat(nonce, s.crypto_aead_xchacha20poly1305_ietf_encrypt(pt, utf8('seyf/v1/drive-name|' + fileId), null, nonce, kn)));
    };
    expectFail(() => decryptDriveName(seal(new Uint8Array(0)), K, fileId), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveName(seal(new Uint8Array(1025).fill(0x61)), K, fileId), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveName(seal(Uint8Array.of(0xff, 0xfe)), K, fileId), 'BAD_CIPHERTEXT');
  });

  it('refuses to encrypt an empty, oversized or malformed name', () => {
    expectFail(() => encryptDriveName('', K, fileId), 'BAD_INPUT');
    expectFail(() => encryptDriveName('a'.repeat(1025), K, fileId), 'BAD_INPUT');
    expectFail(() => encryptDriveName('ə'.repeat(513), K, fileId), 'BAD_INPUT');
    expectFail(() => encryptDriveName('bad\ud800name', K, fileId), 'BAD_INPUT');
    expectFail(() => encryptDriveName('ok', K, 'nope'), 'BAD_INPUT');
  });
});

describe('drive name hash', () => {
  const search = driveSearchKey(party());

  it('is the specified keyed hash', () => {
    const h = s.crypto_generichash(32, utf8('seyf/v1/drive-name-hash|report.pdf'), search.key);
    expect(driveNameHash('report.pdf', search)).toBe(s.to_hex(h));
  });

  it('is deterministic, case-sensitive and differs per key', () => {
    const a = driveNameHash('report.pdf', search);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(driveNameHash('report.pdf', search)).toBe(a);
    expect(driveNameHash('Report.pdf', search)).not.toBe(a);
    expect(driveNameHash('report.pdf', driveSearchKey(party()))).not.toBe(a);
  });

  it('rejects malformed input', () => {
    expectFail(() => driveNameHash('', search), 'BAD_INPUT');
    expectFail(() => driveNameHash('x', { key: new Uint8Array(8) }), 'BAD_INPUT');
  });
});

describe('drive search tokens', () => {
  const search = driveSearchKey(party());

  it('indexes Azerbaijani dotted capital I as a plain i', () => {
    expect(sorted(driveSearchTokens('İstanbul İş.pdf', search))).toEqual(sorted(expected([['istanbul', 1], ['iş', 1], ['pdf', 1]], search)));
    expect(driveQueryTokens('istanbul', search)[0]).toBe(driveSearchTokens('İstanbul', search)[0]!.split(':')[0]);
  });

  it('splits "Hello, world!" into two whole words', () => {
    expect(sorted(driveSearchTokens('Hello, world!', search))).toEqual(sorted(expected([['world', 1], ['hello', 1]], search)));
  });

  it('splits a file name into its parts', () => {
    expect(sorted(driveSearchTokens('IMG_0179.mov', search))).toEqual(sorted(expected([['0179', 1], ['img', 1], ['mov', 1]], search)));
  });

  it('drops one-character fragments and punctuation', () => {
    expect(sorted(driveSearchTokens('a b, c! Ć-x9 šuma', search))).toEqual(sorted(expected([['x9', 1], ['šuma', 1]], search)));
  });

  it('accumulates weight for repeated words, case-insensitively', () => {
    expect(driveSearchTokens('note Note NOTE plan', search)).toEqual(expected([['note', 3], ['plan', 1]], search));
  });

  it('folds case', () => {
    expect(driveSearchTokens('Berlin Meetup', search)).toEqual(driveSearchTokens('berlin meetup', search));
  });

  it('keeps weights for every token', () => {
    const t = driveSearchTokens('invoice invoice draft', search);
    expect(t).toEqual(expected([['invoice', 2], ['draft', 1]], search));
    for (const x of t) expect(x).toMatch(/^[0-9a-f]{32}:\d+$/);
  });

  it('tags the same word differently under different keys', () => {
    expect(driveSearchTokens('invoice', search)).not.toEqual(driveSearchTokens('invoice', driveSearchKey(party())));
  });

  it('treats letters and digits of any script as word characters', () => {
    expect(sorted(driveSearchTokens('Müqavilə_№12 ٣٤ Ⅻx', search))).toEqual(sorted(expected([['müqavilə', 1], ['12', 1], ['٣٤', 1], ['ⅻx', 1]], search)));
  });

  it('is deduplicated and ordered by weight, then tag', () => {
    const t = driveSearchTokens('beta alpha gamma beta delta alpha beta', search);
    expect(new Set(t).size).toBe(t.length);
    const parsed = t.map((x) => x.split(':')).map(([h, w]) => ({ h: h!, w: Number(w) }));
    expect(parsed.map((p) => p.w)).toEqual([3, 2, 1, 1]);
    expect(parsed.slice(2).map((p) => p.h)).toEqual(parsed.slice(2).map((p) => p.h).sort());
    expect(driveSearchTokens('beta alpha gamma beta delta alpha beta', search)).toEqual(t);
  });

  it('returns nothing for a name without words', () => {
    expect(driveSearchTokens('-_-.!', search)).toEqual([]);
  });

  it('rejects an empty or oversized name', () => {
    expectFail(() => driveSearchTokens('', search), 'BAD_INPUT');
    expectFail(() => driveSearchTokens('a'.repeat(1025), search), 'BAD_INPUT');
  });
});

describe('drive query tokens', () => {
  const search = driveSearchKey(party());

  it('are the bare tags of the same words', () => {
    const stored = driveSearchTokens('Annual Report 2026 final.pdf', search).map((t) => t.split(':')[0]);
    const q = driveQueryTokens('report 2026', search);
    expect(q).toEqual(sorted([tag('report', search), tag('2026', search)]));
    for (const t of q) expect(stored).toContain(t);
  });

  it('match regardless of case and punctuation', () => {
    expect(driveQueryTokens('REPORT, final!', search)).toEqual(driveQueryTokens('final report', search));
  });

  it('are deduplicated', () => {
    expect(driveQueryTokens('plan plan Plan', search)).toEqual([tag('plan', search)]);
  });

  it('are empty for an empty query', () => {
    expect(driveQueryTokens('', search)).toEqual([]);
    expect(driveQueryTokens('a', search)).toEqual([]);
  });
});

describe('drive chunks', () => {
  const MiB4 = 4 * 1024 * 1024;

  it('matches the storage contract', () => {
    expect(DRIVE_CHUNK_SIZE).toBe(STORAGE_CHUNK_SIZE);
    expect(DRIVE_CHUNK_SIZE).toBe(MiB4);
    const c = encryptDriveChunk(new Uint8Array(10), generateDriveFileKey(), randomUuidV4(), 0, 1);
    expect(c.length - 10).toBe(STORAGE_CHUNK_OVERHEAD);
    expect(STORAGE_CHUNK_OVERHEAD).toBe(40);
  });

  it('counts chunks at the edges', () => {
    expect(driveChunkCount(0)).toBe(1);
    expect(driveChunkCount(1)).toBe(1);
    expect(driveChunkCount(MiB4)).toBe(1);
    expect(driveChunkCount(MiB4 + 1)).toBe(2);
    expect(driveChunkCount(3 * MiB4)).toBe(3);
    expectFail(() => driveChunkCount(-1), 'BAD_INPUT');
    expectFail(() => driveChunkCount(1.5), 'BAD_INPUT');
  });

  const fileId = randomUuidV4();
  const K = generateDriveFileKey();

  for (const size of [0, 1, 1000, MiB4]) {
    it(`round-trips a ${size}-byte chunk with 40 bytes of overhead`, () => {
      const plain = new Uint8Array(randomBytes(size));
      const c = encryptDriveChunk(plain, K, fileId, 0, 1);
      expect(c.length).toBe(size + 40);
      expect(Buffer.from(decryptDriveChunk(c, K, fileId, 0, 1)).equals(Buffer.from(plain))).toBe(true);
    });
  }

  it('round-trips a multi-chunk file', () => {
    const file = new Uint8Array(randomBytes(MiB4 + 5));
    const total = driveChunkCount(file.length);
    const parts = Array.from({ length: total }, (_, i) =>
      encryptDriveChunk(file.subarray(i * MiB4, (i + 1) * MiB4), K, fileId, i, total),
    );
    const back = concat(...parts.map((c, i) => decryptDriveChunk(c, K, fileId, i, total)));
    expect(Buffer.from(back).equals(Buffer.from(file))).toBe(true);
  });

  it('is the specified construction', () => {
    const c = encryptDriveChunk(utf8('hello'), K, fileId, 2, 5);
    const kc = s.crypto_kdf_derive_from_key(32, 3, 'seyfdrch', K);
    const ad = concat(utf8('seyf/v1/drive-chunk'), uuidToBytes(fileId), u32be(2), u32be(5));
    const pt = s.crypto_aead_xchacha20poly1305_ietf_decrypt(null, c.subarray(24), ad, c.subarray(0, 24), kc);
    expect(new TextDecoder().decode(pt)).toBe('hello');
  });

  const plain = new Uint8Array(randomBytes(4096));
  const c0 = encryptDriveChunk(plain, K, fileId, 0, 3);
  const c1 = encryptDriveChunk(plain, K, fileId, 1, 3);

  it('fails under another file id or key', () => {
    expectFail(() => decryptDriveChunk(c0, K, randomUuidV4(), 0, 3), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveChunk(c0, generateDriveFileKey(), fileId, 0, 3), 'BAD_CIPHERTEXT');
  });

  it('fails when chunks are swapped or the total changes', () => {
    expectFail(() => decryptDriveChunk(c0, K, fileId, 1, 3), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveChunk(c1, K, fileId, 0, 3), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveChunk(c0, K, fileId, 0, 2), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveChunk(c0, K, fileId, 0, 4), 'BAD_CIPHERTEXT');
  });

  it('fails when damaged, truncated or extended', () => {
    expectFail(() => decryptDriveChunk(flip(c0, 100), K, fileId, 0, 3), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveChunk(flip(c0, 3), K, fileId, 0, 3), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveChunk(c0.subarray(0, c0.length - 1), K, fileId, 0, 3), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveChunk(concat(c0, Uint8Array.of(0)), K, fileId, 0, 3), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveChunk(c0.subarray(0, 39), K, fileId, 0, 3), 'BAD_CIPHERTEXT');
    expectFail(() => decryptDriveChunk(new Uint8Array(MiB4 + 41), K, fileId, 0, 3), 'BAD_CIPHERTEXT');
  });

  it('rejects a bad position or an oversized chunk', () => {
    expectFail(() => encryptDriveChunk(plain, K, fileId, 3, 3), 'BAD_INPUT');
    expectFail(() => encryptDriveChunk(plain, K, fileId, -1, 3), 'BAD_INPUT');
    expectFail(() => encryptDriveChunk(plain, K, fileId, 0, 0), 'BAD_INPUT');
    expectFail(() => encryptDriveChunk(plain, K, fileId, 0, 2 ** 32), 'BAD_INPUT');
    expectFail(() => encryptDriveChunk(new Uint8Array(MiB4 + 1), K, fileId, 0, 1), 'BAD_INPUT');
    expectFail(() => decryptDriveChunk(c0, K, fileId, 3, 3), 'BAD_INPUT');
  });
});
