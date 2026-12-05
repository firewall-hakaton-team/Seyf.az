import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CHUNK_SIZE, openTransfer, ready, toB64 } from './index.js';
import { H } from './internal.js';
import { expectFail, openInput, party, resign, send } from './testkit.js';

await ready(); // describe bodies below run at collection time

const SIZES = [0, 1, 65_535, 65_536, 65_537, 131_072, 5 * 1024 * 1024];
const ABYTES = 17;

/** Length of the last chunk's ciphertext for a plaintext of n bytes. */
function lastChunkCt(n: number): number {
  if (n === 0) return ABYTES;
  const r = n % CHUNK_SIZE;
  return (r === 0 ? CHUNK_SIZE : r) + ABYTES;
}

describe('round trip and stream framing (spec §4, step 9)', () => {
  for (const size of SIZES) {
    describe(`size ${size}`, () => {
      const sender = party();
      const rcpt = party();
      const file = new Uint8Array(randomBytes(size));
      const t = send(sender, [rcpt], file);

      it('round-trips', () => {
        const nChunks = Math.max(1, Math.ceil(size / CHUNK_SIZE));
        expect(t.out.object.length).toBe(29 + size + nChunks * ABYTES);
        expect(t.out.ctLen).toBe(t.out.object.length);
        const r = openTransfer(openInput(t, rcpt));
        expect(r.file.length).toBe(size);
        expect(Buffer.from(r.file).equals(Buffer.from(file))).toBe(true);
        expect(r.meta).toEqual({ name: 'f.bin', type: 'application/octet-stream', size });
        expect(r.manifest.transfer_id).toBe(t.transferId);
      });

      const truncated = t.out.object.subarray(0, t.out.object.length - lastChunkCt(size));
      const appended = new Uint8Array([...t.out.object, 0x00]);

      it('truncated by one chunk (server-side) fails at step 6', () => {
        expectFail(() => openTransfer(openInput(t, rcpt, { object: truncated })), 'BAD_OBJECT', 6);
      });

      it('truncated by one chunk and re-signed by the sender fails at step 9', () => {
        const m = resign(t, (x) => ({ ...x, ct_len: truncated.length, ct_hash: toB64(H(truncated)) }));
        expectFail(() => openTransfer(openInput(t, rcpt, { ...m, object: truncated })), 'BAD_CIPHERTEXT', 9);
      });

      it('one byte appended (server-side) fails at step 6', () => {
        expectFail(() => openTransfer(openInput(t, rcpt, { object: appended })), 'BAD_OBJECT', 6);
      });

      it('one byte appended and re-signed by the sender fails at step 9', () => {
        const m = resign(t, (x) => ({ ...x, ct_len: appended.length, ct_hash: toB64(H(appended)) }));
        expectFail(() => openTransfer(openInput(t, rcpt, { ...m, object: appended })), 'BAD_CIPHERTEXT', 9);
      });
    });
  }

  it('a flipped ciphertext bit with a matching signed hash fails at step 9', () => {
    const sender = party();
    const rcpt = party();
    const t = send(sender, [rcpt], new Uint8Array(randomBytes(100_000)));
    const bad = t.out.object.slice();
    bad[40] = bad[40]! ^ 1;
    const m = resign(t, (x) => ({ ...x, ct_hash: toB64(H(bad)) }));
    expectFail(() => openTransfer(openInput(t, rcpt, { ...m, object: bad })), 'BAD_CIPHERTEXT', 9);
  });

  it('every recipient of a multi-recipient transfer can open it', () => {
    const sender = party();
    const rs = [party(), party(), party()];
    const file = new Uint8Array(randomBytes(70_000));
    const t = send(sender, rs, file);
    expect(t.out.sealedKeys.map((k) => k.userId)).toEqual(rs.map((r) => r.userId));
    for (const r of rs) expect(Buffer.from(openTransfer(openInput(t, r)).file).equals(Buffer.from(file))).toBe(true);
  });
});
