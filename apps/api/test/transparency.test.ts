import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ed25519Verify } from '../src/platform/ed25519';
import { transparencyHash, TRANSPARENCY_GENESIS } from '../src/transparency/transparency-hash';
import { auth, createTestApp, makeUser, newEnrolledUser, type TestCtx, type TestUser } from './helpers';

interface Entry { seq: number; ts: string; userId: string; kind: 'REGISTERED' | 'RESET'; krHash: string | null; prevHash: string; hash: string; sig: string }

async function all(ctx: TestCtx, u: TestUser): Promise<{ publicKey: string; entries: Entry[] }> {
  const r = await request(ctx.http).get('/api/transparency').query({ after: 0 }).set(auth(u));
  expect(r.status).toBe(200);
  return r.body;
}

describe('key transparency log (#27)', () => {
  let ctx: TestCtx;
  let alice: TestUser;
  let admin: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    alice = await newEnrolledUser(ctx, 'kt-alice');
    admin = await newEnrolledUser(ctx, 'kt-admin', ['seyf-admin']);
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('needs a signed-in user', async () => {
    expect((await request(ctx.http).get('/api/transparency')).status).toBe(401);
  });

  it('logs each registration with the hash of the key record; chain and signatures verify', async () => {
    const { publicKey, entries } = await all(ctx, alice);
    const row = (await ctx.owner.query('SELECT key_record FROM user_key WHERE user_id = $1', [alice.id])).rows[0] as { key_record: Buffer };
    const mine = entries.filter((e) => e.userId === alice.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ kind: 'REGISTERED', krHash: createHash('sha256').update(row.key_record).digest('base64') });
    let prev: Buffer = TRANSPARENCY_GENESIS;
    for (const e of entries) {
      expect(e.prevHash).toBe(prev.toString('base64'));
      const h = transparencyHash(prev, { seq: e.seq, ts: e.ts, userId: e.userId, kind: e.kind, krHash: e.krHash });
      expect(h.toString('base64')).toBe(e.hash);
      expect(ed25519Verify(Buffer.from(publicKey, 'base64'), h, Buffer.from(e.sig, 'base64'))).toBe(true);
      prev = h;
    }
  });

  it('an admin key reset is logged as RESET, and a new registration after it as REGISTERED', async () => {
    const bob = await newEnrolledUser(ctx, 'kt-bob');
    expect((await request(ctx.http).post(`/api/admin/keys/${bob.id}/reset`).set(auth(admin))).status).toBe(200);
    const kinds = (await all(ctx, alice)).entries.filter((e) => e.userId === bob.id).map((e) => e.kind);
    expect(kinds).toEqual(['REGISTERED', 'RESET']);
  });

  it('a key swapped in user_key without the API leaves the log unchanged, so it is not the logged key', async () => {
    const before = await all(ctx, alice);
    const fake = makeUser(ctx, 'kt-fake');
    const forged = randomBytes(106);
    await ctx.owner.query('UPDATE user_key SET key_record = $2 WHERE user_id = $1', [alice.id, forged]);
    const after = await all(ctx, alice);
    expect(after.entries).toEqual(before.entries);
    const latest = after.entries.filter((e) => e.userId === alice.id).at(-1)!;
    expect(latest.krHash).not.toBe(createHash('sha256').update(forged).digest('base64'));
    expect(fake.id).toBeTruthy();
  });

  it('is append-only for the runtime role and, by trigger, for the owner', async () => {
    await expect(ctx.api.query('UPDATE key_transparency SET kind = kind')).rejects.toThrow();
    await expect(ctx.api.query('DELETE FROM key_transparency')).rejects.toThrow();
    await expect(ctx.owner.query('UPDATE key_transparency SET kind = kind')).rejects.toThrow(/append-only/);
  });
});

describe('offline verifier (tools/transparency/verify.mjs)', () => {
  it('passes on the real log and fails on an edited copy', async () => {
    const { spawnSync } = await import('node:child_process');
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join, resolve } = await import('node:path');
    const ctx = await createTestApp();
    try {
      const u = await newEnrolledUser(ctx, 'kt-offline');
      const r = await request(ctx.http).get('/api/transparency').query({ after: 0 }).set(auth(u));
      const dir = mkdtempSync(join(tmpdir(), 'kt-'));
      const tool = resolve(__dirname, '../../../tools/transparency/verify.mjs');
      const run = (entries: unknown) => {
        const f = join(dir, `log-${Math.random()}.json`);
        writeFileSync(f, JSON.stringify(entries));
        return spawnSync(process.execPath, [tool, '--file', f, '--public-key', r.body.publicKey], { encoding: 'utf8' });
      };
      const clean = run(r.body.entries);
      expect(clean.status, clean.stderr).toBe(0);
      // The tool must actually have run (a script that never reaches its main block also exits 0).
      expect(clean.stdout).toMatch(/key transparency log verified: \d+ entries/);
      const edited = structuredClone(r.body.entries) as Entry[];
      // Give the first entry to someone else: a fresh id always differs from the logged one.
      const other = randomUUID();
      expect(other).not.toBe(edited[0]!.userId);
      edited[0]!.userId = other;
      const bad = run(edited);
      expect(bad.status).toBe(1);
      expect(bad.stdout).toMatch(/BROKEN at entry 1/);
    } finally {
      await ctx.close();
    }
  });
});
