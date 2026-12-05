import { Injectable } from '@nestjs/common';
import type { StorageOrder, StorageOrderBy } from '@seyf/contracts';
import type { Queryable } from '../platform/db.js';

export const DRIVE_TREE_LOCK_CLASS = 4242003;
export const MAX_TREE_DEPTH = 10_000;

export interface DriveFileRow {
  id: string;
  owner_id: string;
  parent_id: string | null;
  encrypted_key: string;
  encrypted_name: string;
  name_hash: string;
  mime: string;
  size: number | null;
  chunks: number | null;
  chunks_stored: number | null;
  cipher: string;
  sha256: string | null;
  file_modified_at: Date;
  created_at: Date;
  finished_upload_at: Date | null;
}

export interface NewDriveFile {
  id: string;
  ownerId: string;
  parentId: string | null;
  encryptedKey: string;
  encryptedName: string;
  nameHash: string;
  mime: string;
  size: number | null;
  chunks: number | null;
  cipher: string;
  sha256: string | null;
  fileModifiedAt: Date;
}

export interface SearchToken {
  tag: string;
  weight: number;
}

export interface StatsRow {
  mime: string;
  size: number;
  count: number;
}

export interface ChunkRef {
  file_id: string;
  idx: number;
}

const COLUMNS = `id, owner_id, parent_id, encrypted_key, encrypted_name, name_hash, mime, size, chunks, chunks_stored,
  cipher, sha256, file_modified_at, created_at, finished_upload_at`;

const F_COLUMNS = `f.id, f.owner_id, f.parent_id, f.encrypted_key, f.encrypted_name, f.name_hash, f.mime, f.size, f.chunks,
  f.chunks_stored, f.cipher, f.sha256, f.file_modified_at, f.created_at, f.finished_upload_at`;

const CHILDREN_SQL = `
SELECT ${COLUMNS}
  FROM drive_file
 WHERE owner_id = $1
   AND (($2::uuid IS NULL AND parent_id IS NULL) OR parent_id = $2::uuid)
   AND (NOT $3::boolean OR mime = 'dir')
 ORDER BY (mime = 'dir') DESC,
          CASE WHEN $4::text = 'name_hash' AND $5::text = 'asc' THEN name_hash END ASC,
          CASE WHEN $4::text = 'name_hash' AND $5::text = 'desc' THEN name_hash END DESC,
          CASE WHEN $4::text = 'size' AND $5::text = 'asc' THEN size END ASC,
          CASE WHEN $4::text = 'size' AND $5::text = 'desc' THEN size END DESC,
          CASE WHEN $4::text = 'created_at' AND $5::text = 'asc' THEN created_at END ASC,
          CASE WHEN $4::text = 'created_at' AND $5::text = 'desc' THEN created_at END DESC,
          CASE WHEN $4::text = 'file_modified_at' AND $5::text = 'asc' THEN file_modified_at END ASC,
          CASE WHEN $4::text = 'file_modified_at' AND $5::text = 'desc' THEN file_modified_at END DESC,
          CASE WHEN $4::text = 'mime' AND $5::text = 'asc' THEN mime END ASC,
          CASE WHEN $4::text = 'mime' AND $5::text = 'desc' THEN mime END DESC,
          created_at ASC, id ASC`;

const ANCESTORS_SQL = `
WITH RECURSIVE tree AS (
  SELECT ${F_COLUMNS}, 0 AS depth
    FROM drive_file f
   WHERE f.id = $1 AND f.owner_id = $2 AND f.mime = 'dir'
  UNION ALL
  SELECT ${F_COLUMNS}, t.depth + 1
    FROM drive_file f
    JOIN tree t ON f.id = t.parent_id
   WHERE f.owner_id = $2 AND t.depth < $3
)
SELECT ${COLUMNS} FROM tree ORDER BY depth DESC`;

const SUBTREE_SQL = `
WITH RECURSIVE tree AS (
  SELECT id FROM drive_file WHERE id = ANY($1::uuid[]) AND owner_id = $2
  UNION
  SELECT c.id FROM drive_file c JOIN tree t ON c.parent_id = t.id WHERE c.owner_id = $2
)
SELECT id FROM tree`;

const SEARCH_SQL = `
SELECT ${F_COLUMNS}
  FROM drive_file f
  JOIN drive_token t ON t.file_id = f.id
 WHERE f.owner_id = $1
   AND t.tag = ANY($2::text[])
   AND ($3::uuid IS NULL OR f.parent_id = $3::uuid)
 GROUP BY f.id
 ORDER BY sum(t.weight) DESC, count(*) DESC, f.created_at DESC, f.id ASC
 LIMIT $4 OFFSET $5`;

@Injectable()
export class StorageRepository {
  async lockTree(c: Queryable, ownerId: string): Promise<void> {
    await c.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [DRIVE_TREE_LOCK_CLASS, ownerId]);
  }

  async byId(q: Queryable, id: string): Promise<DriveFileRow | null> {
    const r = await q.query<DriveFileRow>(`SELECT ${COLUMNS} FROM drive_file WHERE id = $1`, [id]);
    return r.rows[0] ?? null;
  }

  async byIds(q: Queryable, ids: string[]): Promise<DriveFileRow[]> {
    const r = await q.query<DriveFileRow>(`SELECT ${COLUMNS} FROM drive_file WHERE id = ANY($1::uuid[])`, [ids]);
    return r.rows;
  }

  async byName(q: Queryable, ownerId: string, parentId: string | null, nameHash: string): Promise<DriveFileRow | null> {
    const r = await q.query<DriveFileRow>(
      `SELECT ${COLUMNS} FROM drive_file
        WHERE owner_id = $1 AND name_hash = $3
          AND (($2::uuid IS NULL AND parent_id IS NULL) OR parent_id = $2::uuid)`,
      [ownerId, parentId, nameHash],
    );
    return r.rows[0] ?? null;
  }

  async children(
    q: Queryable,
    ownerId: string,
    parentId: string | null,
    dirsOnly: boolean,
    orderBy: StorageOrderBy,
    order: StorageOrder,
  ): Promise<DriveFileRow[]> {
    const r = await q.query<DriveFileRow>(CHILDREN_SQL, [ownerId, parentId, dirsOnly, orderBy, order]);
    return r.rows;
  }

  async ancestors(q: Queryable, ownerId: string, dirId: string): Promise<DriveFileRow[]> {
    const r = await q.query<DriveFileRow>(ANCESTORS_SQL, [dirId, ownerId, MAX_TREE_DEPTH]);
    return r.rows;
  }

  async subtree(q: Queryable, ownerId: string, rootIds: string[]): Promise<string[]> {
    const r = await q.query<{ id: string }>(SUBTREE_SQL, [rootIds, ownerId]);
    return r.rows.map((x) => x.id);
  }

  async uploadedChunks(q: Queryable, fileId: string): Promise<number[]> {
    const r = await q.query<{ idx: number }>('SELECT idx FROM drive_chunk WHERE file_id = $1 ORDER BY idx', [fileId]);
    return r.rows.map((x) => x.idx);
  }

  async hasChunk(q: Queryable, fileId: string, idx: number): Promise<boolean> {
    const r = await q.query('SELECT 1 FROM drive_chunk WHERE file_id = $1 AND idx = $2', [fileId, idx]);
    return r.rowCount === 1;
  }

  async insert(c: Queryable, f: NewDriveFile): Promise<DriveFileRow> {
    const isFile = f.chunks !== null;
    const r = await c.query<DriveFileRow>(
      `INSERT INTO drive_file (id, owner_id, parent_id, encrypted_key, encrypted_name, name_hash, mime, size, chunks,
                               chunks_stored, cipher, sha256, file_modified_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING ${COLUMNS}`,
      [
        f.id,
        f.ownerId,
        f.parentId,
        f.encryptedKey,
        f.encryptedName,
        f.nameHash,
        f.mime,
        f.size,
        f.chunks,
        isFile ? 0 : null,
        f.cipher,
        f.sha256,
        f.fileModifiedAt,
      ],
    );
    return r.rows[0]!;
  }

  async replaceTokens(c: Queryable, fileId: string, tokens: SearchToken[]): Promise<void> {
    await c.query('DELETE FROM drive_token WHERE file_id = $1', [fileId]);
    if (tokens.length === 0) return;
    await c.query(
      `INSERT INTO drive_token (file_id, tag, weight)
       SELECT $1, u.tag, least(sum(u.weight), 10000)::int
         FROM unnest($2::text[], $3::int[]) AS u(tag, weight)
        GROUP BY u.tag`,
      [fileId, tokens.map((t) => t.tag), tokens.map((t) => t.weight)],
    );
  }

  async rename(c: Queryable, ownerId: string, id: string, nameHash: string, encryptedName: string): Promise<DriveFileRow | null> {
    const r = await c.query<DriveFileRow>(
      `UPDATE drive_file SET name_hash = $3, encrypted_name = $4, file_modified_at = clock_timestamp()
        WHERE id = $1 AND owner_id = $2
        RETURNING ${COLUMNS}`,
      [id, ownerId, nameHash, encryptedName],
    );
    return r.rows[0] ?? null;
  }

  async insertChunk(c: Queryable, fileId: string, idx: number, size: number): Promise<boolean> {
    const r = await c.query(
      `INSERT INTO drive_chunk (file_id, idx, size) VALUES ($1, $2, $3)
       ON CONFLICT (file_id, idx) DO NOTHING RETURNING idx`,
      [fileId, idx, size],
    );
    return r.rowCount === 1;
  }

  async countStoredChunk(c: Queryable, ownerId: string, fileId: string): Promise<DriveFileRow | null> {
    const r = await c.query<DriveFileRow>(
      `UPDATE drive_file
          SET chunks_stored = chunks_stored + 1,
              finished_upload_at = CASE WHEN chunks_stored + 1 = chunks THEN clock_timestamp() ELSE finished_upload_at END
        WHERE id = $1 AND owner_id = $2 AND mime <> 'dir' AND chunks_stored < chunks
        RETURNING ${COLUMNS}`,
      [fileId, ownerId],
    );
    return r.rows[0] ?? null;
  }

  async move(c: Queryable, ownerId: string, ids: string[], parentId: string | null): Promise<number> {
    const r = await c.query('UPDATE drive_file SET parent_id = $3 WHERE owner_id = $1 AND id = ANY($2::uuid[])', [
      ownerId,
      ids,
      parentId,
    ]);
    return r.rowCount ?? 0;
  }

  async lockRows(c: Queryable, ownerId: string, ids: string[]): Promise<void> {
    await c.query('SELECT id FROM drive_file WHERE owner_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE', [
      ownerId,
      ids,
    ]);
  }

  async deleteRows(c: Queryable, ownerId: string, ids: string[]): Promise<{ count: number; chunks: ChunkRef[] }> {
    await c.query('DELETE FROM drive_token WHERE file_id = ANY($1::uuid[])', [ids]);
    const ch = await c.query<ChunkRef>('DELETE FROM drive_chunk WHERE file_id = ANY($1::uuid[]) RETURNING file_id, idx', [
      ids,
    ]);
    const f = await c.query('DELETE FROM drive_file WHERE owner_id = $1 AND id = ANY($2::uuid[])', [ownerId, ids]);
    return { count: f.rowCount ?? 0, chunks: ch.rows };
  }

  async stats(q: Queryable, ownerId: string): Promise<StatsRow[]> {
    const r = await q.query<StatsRow>(
      `SELECT mime, coalesce(sum(size), 0)::bigint AS size, count(*)::int AS count
         FROM drive_file
        WHERE owner_id = $1 AND mime <> 'dir'
        GROUP BY mime
        ORDER BY mime`,
      [ownerId],
    );
    return r.rows;
  }

  async search(
    q: Queryable,
    ownerId: string,
    tags: string[],
    dirId: string | null,
    limit: number,
    skip: number,
  ): Promise<DriveFileRow[]> {
    const r = await q.query<DriveFileRow>(SEARCH_SQL, [ownerId, tags, dirId, limit, skip]);
    return r.rows;
  }
}
