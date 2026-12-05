import { beforeAll, describe, expect, it } from 'vitest';
import { fromB64, ready, transparencyEntryHash, verifyTransparencySig } from './index.js';

// Vector computed by the API (apps/api/src/transparency/transparency-hash.ts, seed = 32 × 0x07).
const V = {
  prev: new Uint8Array(32).fill(9),
  entry: { seq: 3, ts: '2026-12-05T15:40:01.123Z', userId: '7a2d3c4b-5e6f-4a70-9b81-ac3d4e5f6071', kind: 'REGISTERED' as const, krHash: 'BQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQU=' },
  hash: 'RQ9kGLvu2yiyaNlAmgoVI+h2tlNRc+z35CBj8UXJzqs=',
  pk: '6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0iw=',
  sig: 'kT+tTTZN4VUe9EvRiL8hf74+wL0gaiBmy04MlW98xwCppY0lb0nqrMqPD89NPuHqQYO8wodvrR+IWl1uMggxCg==',
};

describe('key transparency hashing (#27)', () => {
  beforeAll(ready);
  it('matches the API byte for byte', async () => {
    const h = await transparencyEntryHash(V.prev, V.entry);
    expect(Buffer.from(h).toString('base64')).toBe(V.hash);
    expect(verifyTransparencySig(fromB64(V.pk), h, fromB64(V.sig))).toBe(true);
  });
  it('any changed field changes the hash and breaks the signature', async () => {
    const h = await transparencyEntryHash(V.prev, { ...V.entry, krHash: 'AAAA' + V.entry.krHash.slice(4) });
    expect(Buffer.from(h).toString('base64')).not.toBe(V.hash);
    expect(verifyTransparencySig(fromB64(V.pk), h, fromB64(V.sig))).toBe(false);
  });
});
