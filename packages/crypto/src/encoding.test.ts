import { describe, expect, it } from 'vitest';
import { SIZES } from '../../contracts/src/index.js';
import {
  bytesToUuid,
  CHUNK_SIZE,
  derivePublic,
  fingerprint,
  formatFingerprint,
  fromB64,
  generateIdentity,
  peekManifestSender,
  randomUuidV4,
  ready,
  toB64,
  uuidToBytes,
  verifyKeyRecord,
} from './index.js';
import { crockfordDecode, crockfordEncode } from './internal.js';
import { expectFail, party, send } from './testkit.js';

await ready();

describe('base64 (strict standard with padding)', () => {
  it('round-trips', () => {
    for (let n = 0; n < 40; n++) {
      const b = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 0xff);
      expect(fromB64(toB64(b))).toEqual(b);
    }
    expect(toB64(Uint8Array.of(0xfb, 0xff))).toBe('+/8=');
  });
  it('rejects whitespace, url-safe alphabet, missing or extra padding, non-canonical bits', () => {
    for (const bad of ['QUJD ', ' QUJD', 'QU JD', 'QUJD\n', '-_8=', '+_8=', 'QQ', 'QQ=', 'QQ===', 'QUI', 'QR==', 'Q===', '====', 'QUJD=']) {
      expectFail(() => fromB64(bad), 'BAD_INPUT');
    }
  });
});

describe('UUIDs', () => {
  it('converts both ways', () => {
    const u = '0123abcd-4567-4890-abcd-ef0123456789';
    expect(bytesToUuid(uuidToBytes(u))).toBe(u);
    expect(uuidToBytes(u).length).toBe(16);
  });
  it('rejects non-UUID strings', () => {
    for (const bad of ['', 'x', '0123abcd45674890abcdef0123456789', '0123abcd-4567-4890-abcd-ef012345678', '0123abcd-4567-4890-abcd-ef01234567890', 'g123abcd-4567-4890-abcd-ef0123456789', '{0123abcd-4567-4890-abcd-ef0123456789}', '0123ABCD-4567-4890-ABCD-EF0123456789']) {
      expectFail(() => uuidToBytes(bad), 'BAD_INPUT');
    }
  });
  it('randomUuidV4 sets version and variant', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const u = randomUuidV4();
      expect(u).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      seen.add(u);
    }
    expect(seen.size).toBe(200);
  });
});

describe('Crockford base32', () => {
  it('encodes 16 bytes as 26 chars and 20 bytes as 32', () => {
    expect(crockfordEncode(new Uint8Array(16)).length).toBe(26);
    expect(crockfordEncode(new Uint8Array(20)).length).toBe(32);
    expect(crockfordEncode(Uint8Array.of(0xff))).toBe('ZW');
    const b = Uint8Array.from({ length: 16 }, (_, i) => i * 17);
    expect(crockfordDecode(crockfordEncode(b), 16)).toEqual(b);
  });
  it('rejects non-zero padding bits', () => {
    expect(crockfordDecode('ZZ', 1)).toBeNull();
  });
});

describe('sizes match @seyf/contracts', () => {
  it('KEY_RECORD, SIGNATURE, SEALED_KEY, CHUNK_SIZE', () => {
    const { keyRecord, krSig } = generateIdentity(randomUuidV4());
    expect(keyRecord.length).toBe(SIZES.KEY_RECORD);
    expect(krSig.length).toBe(SIZES.SIGNATURE);
    expect(CHUNK_SIZE).toBe(SIZES.CHUNK_SIZE);
    const t = send(party(), [party()], new Uint8Array(10));
    expect(t.out.sealedKeys[0]!.sealedKey.length).toBe(SIZES.SEALED_KEY);
    expect(t.out.manifestSig.length).toBe(SIZES.SIGNATURE);
  });
});

describe('identity and key record (§1)', () => {
  const uid = randomUuidV4();
  const { keys, keyRecord, krSig } = generateIdentity(uid, 1_800_000_000);

  it('verifies and parses', () => {
    const r = verifyKeyRecord(keyRecord, krSig, uid);
    expect(r).toEqual({ userId: uid, edPk: keys.edPk, xPk: keys.xPk, createdAt: 1_800_000_000n });
    expect(keys.edSk.length).toBe(64);
    expect(derivePublic(keys)).toEqual({ edPk: keys.edPk, xPk: keys.xPk });
  });
  it('rejects tamper, wrong signature, wrong user, wrong length', () => {
    const t = keyRecord.slice();
    t[60] = t[60]! ^ 1;
    expectFail(() => verifyKeyRecord(t, krSig, uid), 'BAD_SIGNATURE');
    expectFail(() => verifyKeyRecord(keyRecord, party().edSk.subarray(0, 64), uid), 'BAD_SIGNATURE');
    expectFail(() => verifyKeyRecord(keyRecord, krSig, randomUuidV4()), 'USER_ID_MISMATCH');
    expectFail(() => verifyKeyRecord(keyRecord.subarray(0, 105), krSig, uid), 'BAD_KEY_RECORD');
    const l = keyRecord.slice();
    l[0] = l[0]! ^ 1;
    expectFail(() => verifyKeyRecord(l, krSig, uid), 'BAD_KEY_RECORD');
  });
  it("A's genuine record under B's name is refused", () => {
    expectFail(() => verifyKeyRecord(keyRecord, krSig, randomUuidV4()), 'USER_ID_MISMATCH');
  });
  it('fingerprint covers user id and both keys', () => {
    const fp = fingerprint(uid, keys.edPk, keys.xPk);
    const other = party();
    expect(fingerprint(randomUuidV4(), keys.edPk, keys.xPk)).not.toEqual(fp);
    expect(fingerprint(uid, other.edPk, keys.xPk)).not.toEqual(fp);
    expect(fingerprint(uid, keys.edPk, other.xPk)).not.toEqual(fp);
    expect(formatFingerprint(fp)).toMatch(/^([0-9A-HJKMNP-TV-Z]{5} ){6}[0-9A-HJKMNP-TV-Z]{2}$/);
  });
});

describe('peekManifestSender', () => {
  it('reads the sender without verifying', () => {
    const sender = party();
    const t = send(sender, [party()], new Uint8Array(1));
    expect(peekManifestSender(t.out.manifestBytes)).toEqual({ id: sender.userId, ed_pk: toB64(sender.edPk) });
    expectFail(() => peekManifestSender(new Uint8Array([0xff])), 'BAD_INPUT');
  });
});
