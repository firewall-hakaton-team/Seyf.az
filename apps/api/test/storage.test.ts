import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { STORAGE_CHUNK_OVERHEAD, STORAGE_CHUNK_SIZE, STORAGE_CIPHER, type AppFile } from '@seyf/contracts';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auth,
  b64,
  buildTransfer,
  createTestApp,
  dbDigest,
  makeUser,
  newEnrolledUser,
  type TestCtx,
  type TestUser,
} from './helpers';

const hex = () => randomBytes(16).toString('hex');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const opaque = (n = 80) => b64(randomBytes(n));

function binary(res: request.Response, cb: (err: Error | null, body: unknown) => void) {
  const stream = res as unknown as NodeJS.ReadableStream;
  const parts: Buffer[] = [];
  stream.on('data', (d: Buffer) => parts.push(d));
  stream.on('end', () => cb(null, Buffer.concat(parts)));
}

interface FileOpts {
  parent?: string | null;
  size?: number;
  nameHash?: string;
  tokens?: string[];
  mime?: string;
}

describe('drive storage', () => {
  let ctx: TestCtx;
  let leyla: TestUser;
  let kamran: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    leyla = makeUser(ctx, 'leyla');
    kamran = makeUser(ctx, 'kamran');
  });
  afterAll(async () => {
    await ctx.close();
  });

  const createRaw = (u: TestUser, body: Record<string, unknown>) =>
    request(ctx.http).post('/api/storage').set(auth(u)).send({ id: randomUUID(), ...body });

  async function mkdir(u: TestUser, parent: string | null = null, nameHash = hex()): Promise<AppFile> {
    const r = await createRaw(u, { encryptedKey: opaque(), encryptedName: opaque(40), nameHash, mime: 'dir', fileId: parent });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body as AppFile;
  }

  async function mkfile(u: TestUser, o: FileOpts = {}): Promise<AppFile> {
    const size = o.size ?? 100;
    const r = await createRaw(u, {
      encryptedKey: opaque(),
      encryptedName: opaque(40),
      nameHash: o.nameHash ?? hex(),
      mime: o.mime ?? 'text/plain',
      size,
      chunks: size === 0 ? 1 : Math.ceil(size / STORAGE_CHUNK_SIZE),
      fileId: o.parent ?? null,
      ...(o.tokens ? { searchTokens: o.tokens } : {}),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body as AppFile;
  }

  const putChunk = (u: TestUser, id: string, idx: number | string, data: Buffer, checksum = sha(data)) =>
    request(ctx.http)
      .post(`/api/storage/${id}?chunk=${idx}&checksum=${checksum}`)
      .set(auth(u))
      .set('Content-Type', 'application/octet-stream')
      .send(data);

  const getChunk = (u: TestUser, id: string, idx: number) =>
    request(ctx.http).get(`/api/storage/${id}?chunk=${idx}`).set(auth(u)).buffer(true).parse(binary);

  const list = (u: TestUser, query: Record<string, string> = {}) =>
    request(ctx.http).get('/api/storage').query(query).set(auth(u));

  async function upload(u: TestUser, f: AppFile): Promise<Buffer[]> {
    const parts: Buffer[] = [];
    let left = f.size!;
    for (let i = 0; i < f.chunks!; i++) {
      const plain = Math.min(left, STORAGE_CHUNK_SIZE);
      left -= plain;
      const data = randomBytes(plain + STORAGE_CHUNK_OVERHEAD);
      parts.push(data);
      const r = await putChunk(u, f.id, i, data);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    return parts;
  }

  describe('create, list and breadcrumbs', () => {
    it('creates folders and files and lists them folders first with root-first parents', async () => {
      const u = makeUser(ctx, 'lister');
      const rootFile = await mkfile(u, { size: 10 });
      const a = await mkdir(u);
      const b = await mkdir(u, a.id);
      const c = await mkdir(u, b.id);
      const inC = await mkfile(u, { parent: c.id, size: 5 });

      expect(a).toMatchObject({ isOwner: true, mime: 'dir', size: null, chunks: null, chunksStored: null, fileId: null });
      expect(a.cipher).toBe(STORAGE_CIPHER);
      expect(rootFile).toMatchObject({ size: 10, chunks: 1, chunksStored: 0, finishedUploadAt: null, uploadedChunks: [] });

      const root = await list(u);
      expect(root.status).toBe(200);
      expect(root.body.parents).toEqual([]);
      expect(root.body.children.map((f: AppFile) => f.id)).toEqual([a.id, rootFile.id]);

      const deep = await list(u, { dirId: c.id });
      expect(deep.status).toBe(200);
      expect(deep.body.parents.map((f: AppFile) => f.id)).toEqual([a.id, b.id, c.id]);
      expect(deep.body.children.map((f: AppFile) => f.id)).toEqual([inC.id]);

      const dirsOnly = await list(u, { dirId: b.id, dirsOnly: 'true' });
      expect(dirsOnly.body.children.map((f: AppFile) => f.id)).toEqual([c.id]);
    });

    it('orders children by the requested column', async () => {
      const u = makeUser(ctx, 'orderer');
      const small = await mkfile(u, { size: 1 });
      const big = await mkfile(u, { size: 300 });
      const mid = await mkfile(u, { size: 20 });
      const dir = await mkdir(u);
      const desc = await list(u, { orderBy: 'size', order: 'desc' });
      expect(desc.body.children.map((f: AppFile) => f.id)).toEqual([dir.id, big.id, mid.id, small.id]);
      const asc = await list(u, { orderBy: 'size', order: 'asc' });
      expect(asc.body.children.map((f: AppFile) => f.id)).toEqual([dir.id, small.id, mid.id, big.id]);
      expect((await list(u, { orderBy: 'name' })).status).toBe(400);
      expect((await list(u, { order: 'up' })).status).toBe(400);
      expect((await list(u, { dirsOnly: 'yes' })).status).toBe(400);
    });

    it('refuses a duplicate name in the same folder with 409 and allows it elsewhere', async () => {
      const u = makeUser(ctx, 'dup');
      const dir = await mkdir(u);
      const nameHash = hex();
      await mkfile(u, { nameHash });
      const before = await dbDigest(ctx);
      const r = await createRaw(u, { encryptedKey: opaque(), encryptedName: opaque(), nameHash, mime: 'dir' });
      expect(r.status).toBe(409);
      expect(r.body.error).toBe('CONFLICT');
      expect(await dbDigest(ctx)).toEqual(before);
      await mkfile(u, { nameHash, parent: dir.id });
      await mkfile(kamran, { nameHash });
    });

    it('validates the create body', async () => {
      const u = makeUser(ctx, 'validator');
      const file = await mkfile(u);
      const base = { encryptedKey: opaque(), encryptedName: opaque(), nameHash: hex() };
      const before = await dbDigest(ctx);
      const bad: Record<string, unknown>[] = [
        { ...base, mime: 'dir', size: 1 },
        { ...base, mime: 'dir', chunks: 1 },
        { ...base, mime: 'text/plain', chunks: 1 },
        { ...base, mime: 'text/plain', size: 10 },
        { ...base, mime: 'text/plain', size: STORAGE_CHUNK_SIZE + 1, chunks: 1 },
        { ...base, mime: 'text/plain', size: 10, chunks: 3 },
        { ...base, mime: 'text/plain', size: -1, chunks: 1 },
        { ...base, mime: 'not a mime', size: 1, chunks: 1 },
        { ...base, encryptedKey: 'not base64!', mime: 'dir' },
        { ...base, encryptedName: '', mime: 'dir' },
        { ...base, nameHash: 'XYZ', mime: 'dir' },
        { ...base, mime: 'dir', fileId: 'not-a-uuid' },
        { ...base, mime: 'dir', fileModifiedAt: 'yesterday' },
        { ...base, mime: 'dir', searchTokens: ['nothex:1'] },
        { ...base, mime: 'dir', searchTokens: [`${hex()}`] },
        { ...base, mime: 'dir', extra: true },
      ];
      for (const b of bad) {
        const r = await createRaw(u, b);
        expect(r.status, JSON.stringify(b)).toBe(400);
      }
      const intoFile = await createRaw(u, { ...base, mime: 'dir', fileId: file.id });
      expect(intoFile.status).toBe(404);
      expect((await createRaw(u, { ...base, mime: 'dir', id: undefined })).status).toBe(400);
      expect((await createRaw(u, { ...base, mime: 'dir', id: 'not-a-uuid' })).status).toBe(400);
      const missing = await createRaw(u, { ...base, mime: 'dir', fileId: randomUUID() });
      expect(missing.status).toBe(404);
      expect(await dbDigest(ctx)).toEqual(before);
    });

    it('keeps the id chosen by the client and refuses a taken id', async () => {
      const id = randomUUID();
      const own = await createRaw(leyla, { id, encryptedKey: opaque(), encryptedName: opaque(), nameHash: hex(), mime: 'dir' });
      expect(own.status).toBe(201);
      expect(own.body.id).toBe(id);
      const before = await dbDigest(ctx);
      const clash = await createRaw(kamran, { id, encryptedKey: opaque(), encryptedName: opaque(), nameHash: hex(), mime: 'dir' });
      expect(clash.status).toBe(409);
      expect(await dbDigest(ctx)).toEqual(before);
    });
  });

  describe('chunked upload and download', () => {
    it('stores chunks, refuses bad ones without side effects, resumes and finalizes', async () => {
      const u = makeUser(ctx, 'uploader');
      const size = STORAGE_CHUNK_SIZE + 10;
      const f = await mkfile(u, { size, mime: 'application/octet-stream' });
      expect(f.chunks).toBe(2);
      const first = randomBytes(STORAGE_CHUNK_SIZE + STORAGE_CHUNK_OVERHEAD);
      const last = randomBytes(10 + STORAGE_CHUNK_OVERHEAD);

      const before = await dbDigest(ctx);
      const objects = ctx.store.objects.size;

      const mismatch = await putChunk(u, f.id, 1, last, sha(randomBytes(4)));
      expect(mismatch.status).toBe(400);
      expect(mismatch.body).toEqual({ error: 'VALIDATION', message: 'checksum mismatch' });

      const tooBigForLast = randomBytes(11 + STORAGE_CHUNK_OVERHEAD);
      expect((await putChunk(u, f.id, 1, tooBigForLast)).status).toBe(400);

      const overCap = randomBytes(STORAGE_CHUNK_SIZE + STORAGE_CHUNK_OVERHEAD + 1);
      const oc = await putChunk(u, f.id, 0, overCap);
      expect(oc.status).toBe(400);
      expect(oc.body.message).toBe('chunk size exceeds the maximum');

      const range = await putChunk(u, f.id, 2, last);
      expect(range.status).toBe(400);
      expect(range.body.message).toBe('chunk out of range');

      const empty = await putChunk(u, f.id, 0, Buffer.alloc(0));
      expect(empty.status).toBe(400);

      const json = await request(ctx.http)
        .post(`/api/storage/${f.id}?chunk=1&checksum=${sha(last)}`)
        .set(auth(u))
        .send({ data: 'x' });
      expect(json.status).toBe(400);

      for (const q of [`chunk=-1&checksum=${sha(last)}`, `chunk=01&checksum=${sha(last)}`, 'chunk=1', `checksum=${sha(last)}`]) {
        const r = await request(ctx.http)
          .post(`/api/storage/${f.id}?${q}`)
          .set(auth(u))
          .set('Content-Type', 'application/octet-stream')
          .send(last);
        expect(r.status, q).toBe(400);
      }

      expect(await dbDigest(ctx)).toEqual(before);
      expect(ctx.store.objects.size).toBe(objects);

      const one = await putChunk(u, f.id, 1, last);
      expect(one.status).toBe(200);
      expect(one.body).toMatchObject({ id: f.id, chunksStored: 1, finishedUploadAt: null, uploadedChunks: [1] });
      expect(ctx.store.objects.get(`drive/${f.id}/1`)?.equals(last)).toBe(true);

      const afterOne = await dbDigest(ctx);
      const dup = await putChunk(u, f.id, 1, last);
      expect(dup.status).toBe(409);
      expect(await dbDigest(ctx)).toEqual(afterOne);

      const meta = await request(ctx.http).get(`/api/storage/${f.id}/metadata`).set(auth(u));
      expect(meta.status).toBe(200);
      expect(meta.body).toMatchObject({ id: f.id, chunksStored: 1, uploadedChunks: [1] });

      const byName = await request(ctx.http).get(`/api/storage/${f.nameHash}/name-hash`).set(auth(u));
      expect(byName.status).toBe(200);
      expect(byName.body).toMatchObject({ id: f.id, uploadedChunks: [1] });

      const notStored = await getChunk(u, f.id, 0);
      expect(notStored.status).toBe(404);

      const done = await putChunk(u, f.id, 0, first);
      expect(done.status).toBe(200);
      expect(done.body).toMatchObject({ chunksStored: 2, uploadedChunks: [0, 1] });
      expect(typeof done.body.finishedUploadAt).toBe('string');

      const again = await putChunk(u, f.id, 0, first);
      expect(again.status).toBe(409);

      const d0 = await getChunk(u, f.id, 0);
      expect(d0.status).toBe(200);
      expect(d0.headers['content-type']).toBe('application/octet-stream');
      expect(d0.headers['cache-control']).toBe('no-store');
      expect(Buffer.compare(d0.body as Buffer, first)).toBe(0);
      const d1 = await getChunk(u, f.id, 1);
      expect(Buffer.compare(d1.body as Buffer, last)).toBe(0);
      expect((await getChunk(u, f.id, 2)).status).toBe(404);
      expect((await request(ctx.http).get(`/api/storage/${f.id}`).set(auth(u))).status).toBe(400);
    });

    it('finalizes exactly once under parallel chunk uploads and lets only one duplicate win', async () => {
      const u = makeUser(ctx, 'parallel');
      const f = await mkfile(u, { size: 2 * STORAGE_CHUNK_SIZE + 1 });
      const data = [
        randomBytes(STORAGE_CHUNK_SIZE + STORAGE_CHUNK_OVERHEAD),
        randomBytes(STORAGE_CHUNK_SIZE + STORAGE_CHUNK_OVERHEAD),
        randomBytes(1 + STORAGE_CHUNK_OVERHEAD),
      ];
      const rs = await Promise.all([
        putChunk(u, f.id, 0, data[0]!),
        putChunk(u, f.id, 1, data[1]!),
        putChunk(u, f.id, 2, data[2]!),
        putChunk(u, f.id, 2, data[2]!),
      ]);
      expect(rs.map((r) => r.status).sort()).toEqual([200, 200, 200, 409]);
      const meta = await request(ctx.http).get(`/api/storage/${f.id}/metadata`).set(auth(u));
      expect(meta.body).toMatchObject({ chunksStored: 3, uploadedChunks: [0, 1, 2] });
      expect(typeof meta.body.finishedUploadAt).toBe('string');
    });

    it('accepts an empty file as one overhead-only chunk', async () => {
      const u = makeUser(ctx, 'empty');
      const f = await mkfile(u, { size: 0 });
      expect(f.chunks).toBe(1);
      expect((await putChunk(u, f.id, 0, randomBytes(STORAGE_CHUNK_OVERHEAD + 1))).status).toBe(400);
      const r = await putChunk(u, f.id, 0, randomBytes(STORAGE_CHUNK_OVERHEAD));
      expect(r.status).toBe(200);
      expect(r.body.chunksStored).toBe(1);
    });

    it('refuses chunks for a folder and name-hash lookups that miss', async () => {
      const u = makeUser(ctx, 'folderchunk');
      const d = await mkdir(u);
      const before = await dbDigest(ctx);
      expect((await putChunk(u, d.id, 0, randomBytes(50))).status).toBe(400);
      expect((await getChunk(u, d.id, 0)).status).toBe(400);
      expect(await dbDigest(ctx)).toEqual(before);
      const f = await mkfile(u, { parent: d.id });
      expect((await request(ctx.http).get(`/api/storage/${f.nameHash}/name-hash`).set(auth(u))).status).toBe(404);
      const inDir = await request(ctx.http).get(`/api/storage/${f.nameHash}/name-hash`).query({ dirId: d.id }).set(auth(u));
      expect(inDir.status).toBe(200);
      expect(inDir.body.id).toBe(f.id);
    });
  });

  describe('rename and move', () => {
    it('renames, replaces search tokens and refuses a clash with 409', async () => {
      const u = makeUser(ctx, 'renamer');
      const tagOld = hex();
      const tagNew = hex();
      const a = await mkfile(u, { tokens: [`${tagOld}:3`] });
      const b = await mkfile(u);
      const newHash = hex();
      const name = opaque(48);
      const r = await request(ctx.http)
        .put(`/api/storage/${a.id}`)
        .set(auth(u))
        .send({ nameHash: newHash, encryptedName: name, searchTokens: [`${tagNew}:2`] });
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ id: a.id, nameHash: newHash, encryptedName: name, uploadedChunks: [] });

      const search = (tag: string) => request(ctx.http).post('/api/storage/search').set(auth(u)).send({ searchTokens: [tag] });
      expect((await search(tagOld)).body).toEqual([]);
      expect((await search(tagNew)).body.map((f: AppFile) => f.id)).toEqual([a.id]);

      const before = await dbDigest(ctx);
      const clash = await request(ctx.http)
        .put(`/api/storage/${b.id}`)
        .set(auth(u))
        .send({ nameHash: newHash, encryptedName: opaque() });
      expect(clash.status).toBe(409);
      expect((await request(ctx.http).put(`/api/storage/${b.id}`).set(auth(u)).send({ nameHash: hex() })).status).toBe(400);
      expect(await dbDigest(ctx)).toEqual(before);
      const same = await request(ctx.http)
        .put(`/api/storage/${b.id}`)
        .set(auth(u))
        .send({ nameHash: b.nameHash, encryptedName: opaque() });
      expect(same.status).toBe(200);
      expect(same.body.nameHash).toBe(b.nameHash);
    });

    it('moves files and folders, refusing cycles, clashes and foreign targets', async () => {
      const u = makeUser(ctx, 'mover');
      const a = await mkdir(u);
      const b = await mkdir(u, a.id);
      const c = await mkdir(u, b.id);
      const f = await mkfile(u);
      const move = (ids: string[], fileId: string | null, who: TestUser = u) =>
        request(ctx.http).post('/api/storage/move-many').set(auth(who)).send({ ids, fileId });

      const ok = await move([f.id], c.id);
      expect(ok.status).toBe(200);
      expect(ok.body).toEqual({ count: 1 });
      expect((await list(u, { dirId: c.id })).body.children.map((x: AppFile) => x.id)).toEqual([f.id]);

      const foreign = await mkdir(kamran);
      const before = await dbDigest(ctx);
      const self = await move([a.id], a.id);
      expect(self.status).toBe(400);
      const descendant = await move([a.id], c.id);
      expect(descendant.status).toBe(400);
      expect(descendant.body.message).toBe('cannot move a folder into its own subfolder');
      expect((await move([b.id], f.id)).status).toBe(404);
      expect((await move([b.id], foreign.id)).status).toBe(404);
      expect((await move([b.id, randomUUID()], null)).status).toBe(404);
      expect((await move([], null)).status).toBe(400);
      expect((await request(ctx.http).post('/api/storage/move-many').set(auth(u)).send({ ids: [b.id] })).status).toBe(400);

      const sameName = await mkfile(u, { nameHash: f.nameHash });
      const afterCreate = await dbDigest(ctx);
      expect((await move([sameName.id], c.id)).status).toBe(409);
      expect(await dbDigest(ctx)).toEqual(afterCreate);

      const delSame = await request(ctx.http).delete(`/api/storage/${sameName.id}`).set(auth(u));
      expect(delSame.status).toBe(200);
      expect(await dbDigest(ctx)).toEqual(before);

      const toRoot = await move([c.id], null);
      expect(toRoot.body).toEqual({ count: 1 });
      const deep = await list(u, { dirId: c.id });
      expect(deep.body.parents.map((x: AppFile) => x.id)).toEqual([c.id]);
    });
  });

  describe('delete', () => {
    it('deletes a folder recursively, rows and stored objects', async () => {
      const u = makeUser(ctx, 'deleter');
      const top = await mkdir(u);
      const sub = await mkdir(u, top.id);
      const f1 = await mkfile(u, { parent: sub.id, size: 30, tokens: [`${hex()}:1`] });
      const f2 = await mkfile(u, { parent: top.id, size: STORAGE_CHUNK_SIZE + 1 });
      const keep = await mkfile(u, { size: 5 });
      await upload(u, f1);
      await upload(u, f2);
      await upload(u, keep);
      const keys = [`drive/${f1.id}/0`, `drive/${f2.id}/0`, `drive/${f2.id}/1`];
      for (const k of keys) expect(ctx.store.objects.has(k)).toBe(true);

      const r = await request(ctx.http).delete(`/api/storage/${top.id}`).set(auth(u));
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ count: 4 });
      for (const k of keys) {
        expect(ctx.store.objects.has(k)).toBe(false);
        expect(ctx.store.deleted).toContain(k);
      }
      expect(ctx.store.objects.has(`drive/${keep.id}/0`)).toBe(true);
      const rows = await ctx.owner.query('SELECT count(*)::int AS n FROM drive_file WHERE owner_id = $1', [u.id]);
      expect(rows.rows[0].n).toBe(1);
      const left = await ctx.owner.query(
        'SELECT (SELECT count(*) FROM drive_chunk WHERE file_id = ANY($1::uuid[]))::int AS c, (SELECT count(*) FROM drive_token WHERE file_id = ANY($1::uuid[]))::int AS t',
        [[f1.id, f2.id]],
      );
      expect(left.rows[0]).toEqual({ c: 0, t: 0 });
      expect((await request(ctx.http).delete(`/api/storage/${top.id}`).set(auth(u))).status).toBe(404);
    });

    it('delete-many is all or nothing', async () => {
      const u = makeUser(ctx, 'bulk');
      const a = await mkfile(u);
      const b = await mkdir(u);
      const foreign = await mkfile(kamran);
      const before = await dbDigest(ctx);
      const refused = await request(ctx.http).post('/api/storage/delete-many').set(auth(u)).send({ ids: [a.id, foreign.id] });
      expect(refused.status).toBe(404);
      expect(await dbDigest(ctx)).toEqual(before);
      const r = await request(ctx.http).post('/api/storage/delete-many').set(auth(u)).send({ ids: [a.id, b.id, a.id] });
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ count: 2 });
    });
  });

  describe('stats and search', () => {
    it('reports per-mime usage, used space and quota', async () => {
      const u = makeUser(ctx, 'stats');
      await mkdir(u);
      await mkfile(u, { size: 100, mime: 'text/plain' });
      await mkfile(u, { size: 50, mime: 'text/plain' });
      await mkfile(u, { size: 7, mime: 'image/png' });
      const r = await request(ctx.http).post('/api/storage/stats').set(auth(u));
      expect(r.status).toBe(200);
      expect(r.body).toEqual({
        stats: [
          { mime: 'image/png', size: 7, count: 1 },
          { mime: 'text/plain', size: 150, count: 2 },
        ],
        usedSpace: 157,
        quota: ctx.config.userQuotaBytes,
      });
    });

    it('ranks matches by summed weight and only returns the caller\'s files', async () => {
      const u = makeUser(ctx, 'searcher');
      const t1 = hex();
      const t2 = hex();
      const t3 = hex();
      const dir = await mkdir(u, null);
      const two = await mkfile(u, { tokens: [`${t1}:1`, `${t2}:1`] });
      const heavy = await mkfile(u, { tokens: [`${t1}:5`] });
      await mkfile(u, { tokens: [`${t3}:9`] });
      const nested = await mkfile(u, { parent: dir.id, tokens: [`${t1}:1`] });
      await mkfile(kamran, { tokens: [`${t1}:50`] });

      const s = (body: Record<string, unknown>, who: TestUser = u) =>
        request(ctx.http).post('/api/storage/search').set(auth(who)).send(body);
      const r = await s({ searchTokens: [t1, t2] });
      expect(r.status).toBe(200);
      expect(r.body.map((f: AppFile) => f.id)).toEqual([heavy.id, two.id, nested.id]);
      expect((await s({ searchTokens: [t1, t2], limit: 1 })).body.map((f: AppFile) => f.id)).toEqual([heavy.id]);
      expect((await s({ searchTokens: [t1, t2], limit: 1, skip: 1 })).body.map((f: AppFile) => f.id)).toEqual([two.id]);
      expect((await s({ searchTokens: [t1], dirId: dir.id })).body.map((f: AppFile) => f.id)).toEqual([nested.id]);
      expect((await s({ searchTokens: [] })).body).toEqual([]);
      expect((await s({ searchTokens: [t2] }, kamran)).body).toEqual([]);
      expect((await s({ searchTokens: [t1], limit: 101 })).status).toBe(400);
      expect((await s({ searchTokens: [`${t1}:1`] })).status).toBe(400);
      expect((await s({})).status).toBe(400);
    });
  });

  describe('quota shared with transfers', () => {
    it('counts drive files and transfers against one quota', async () => {
      const sender = await newEnrolledUser(ctx, 'quota');
      const rcpt = await newEnrolledUser(ctx, 'quotarcpt');
      ctx.config.userQuotaBytes = 5000;
      try {
        const f = await mkfile(sender, { size: 3000 });
        const t1 = await request(ctx.http).post('/api/transfers').set(auth(sender)).send(buildTransfer(sender, [rcpt], { ctLen: 2001 }));
        expect(t1.status).toBe(422);
        const t2 = await request(ctx.http).post('/api/transfers').set(auth(sender)).send(buildTransfer(sender, [rcpt], { ctLen: 1500 }));
        expect(t2.status).toBe(201);

        const before = await dbDigest(ctx);
        const over = await createRaw(sender, {
          encryptedKey: opaque(),
          encryptedName: opaque(),
          nameHash: hex(),
          mime: 'text/plain',
          size: 501,
          chunks: 1,
        });
        expect(over.status).toBe(422);
        expect(over.body).toEqual({ error: 'UNPROCESSABLE', message: 'storage quota exceeded' });
        expect(await dbDigest(ctx)).toEqual(before);
        await mkdir(sender);
        await mkfile(sender, { size: 500 });

        const stats = await request(ctx.http).post('/api/storage/stats').set(auth(sender));
        expect(stats.body.usedSpace).toBe(5000);
        expect(stats.body.quota).toBe(5000);

        expect((await request(ctx.http).delete(`/api/storage/${f.id}`).set(auth(sender))).status).toBe(200);
        const t3 = await request(ctx.http).post('/api/transfers').set(auth(sender)).send(buildTransfer(sender, [rcpt], { ctLen: 3000 }));
        expect(t3.status).toBe(201);
      } finally {
        ctx.config.userQuotaBytes = 2 * 1024 * 1024 * 1024;
      }
    });
  });

  describe('isolation and malformed input', () => {
    it('answers another user with 404 on every route and changes nothing', async () => {
      const dir = await mkdir(leyla);
      const f = await mkfile(leyla, { parent: dir.id, size: 10 });
      const [part] = await upload(leyla, f);
      const before = await dbDigest(ctx);
      const objects = ctx.store.objects.size;
      const k = kamran;
      const calls = [
        request(ctx.http).get(`/api/storage/${f.id}/metadata`).set(auth(k)),
        request(ctx.http).get(`/api/storage/${dir.id}/metadata`).set(auth(k)),
        request(ctx.http).get(`/api/storage/${f.nameHash}/name-hash`).query({ dirId: dir.id }).set(auth(k)),
        request(ctx.http).get('/api/storage').query({ dirId: dir.id }).set(auth(k)),
        getChunk(k, f.id, 0),
        putChunk(k, f.id, 0, part!),
        request(ctx.http).put(`/api/storage/${f.id}`).set(auth(k)).send({ nameHash: hex(), encryptedName: opaque() }),
        request(ctx.http).delete(`/api/storage/${f.id}`).set(auth(k)),
        request(ctx.http).delete(`/api/storage/${dir.id}`).set(auth(k)),
        request(ctx.http).post('/api/storage/move-many').set(auth(k)).send({ ids: [f.id], fileId: null }),
        request(ctx.http).post('/api/storage/delete-many').set(auth(k)).send({ ids: [f.id] }),
        createRaw(k, { encryptedKey: opaque(), encryptedName: opaque(), nameHash: hex(), mime: 'dir', fileId: dir.id }),
      ];
      for (const [i, call] of calls.entries()) {
        const r = await call;
        expect(r.status, `call ${i}`).toBe(404);
        if (i !== 4) expect(r.body, `call ${i}`).toEqual({ error: 'NOT_FOUND' });
      }
      const missing = randomUUID();
      expect((await request(ctx.http).get(`/api/storage/${missing}/metadata`).set(auth(leyla))).status).toBe(404);
      expect((await getChunk(leyla, missing, 0)).status).toBe(404);
      expect(await dbDigest(ctx)).toEqual(before);
      expect(ctx.store.objects.size).toBe(objects);
    });

    it('refuses malformed ids with 400', async () => {
      const before = await dbDigest(ctx);
      const bad = ['not-a-uuid', randomUUID().toUpperCase(), '00000000-0000-1000-8000-000000000000'];
      for (const id of bad) {
        const rs = [
          await request(ctx.http).get(`/api/storage/${id}/metadata`).set(auth(leyla)),
          await getChunk(leyla, id as string, 0),
          await putChunk(leyla, id, 0, randomBytes(50)),
          await request(ctx.http).put(`/api/storage/${id}`).set(auth(leyla)).send({ nameHash: hex(), encryptedName: opaque() }),
          await request(ctx.http).delete(`/api/storage/${id}`).set(auth(leyla)),
          await list(leyla, { dirId: id }),
          await request(ctx.http).get(`/api/storage/${hex()}/name-hash`).query({ dirId: id }).set(auth(leyla)),
          await request(ctx.http).post('/api/storage/move-many').set(auth(leyla)).send({ ids: [id], fileId: null }),
          await request(ctx.http).post('/api/storage/move-many').set(auth(leyla)).send({ ids: [randomUUID()], fileId: id }),
          await request(ctx.http).post('/api/storage/delete-many').set(auth(leyla)).send({ ids: [id] }),
          await request(ctx.http).post('/api/storage/search').set(auth(leyla)).send({ searchTokens: [hex()], dirId: id }),
        ];
        for (const [i, r] of rs.entries()) {
          expect(r.status, `${id} call ${i}`).toBe(400);
        }
      }
      expect((await request(ctx.http).get('/api/storage/NOT-HEX/name-hash').set(auth(leyla))).status).toBe(400);
      expect(await dbDigest(ctx)).toEqual(before);
    });
  });
});
