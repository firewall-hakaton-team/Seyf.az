import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  STORAGE_CHUNK_OVERHEAD,
  STORAGE_CHUNK_SIZE,
  STORAGE_CIPHER,
  STORAGE_DIR_MIME,
  type AppFile,
  type CountResponse,
  type StorageListResponse,
  type StorageStatsResponse,
} from '@seyf/contracts';
import type { Principal } from '../identity/principal.js';
import { decodeB64Strict } from '../platform/b64.js';
import { APP_CONFIG, type AppConfig } from '../platform/config.js';
import { Db } from '../platform/db.js';
import { conflict, notFound, unprocessable, validation } from '../platform/errors.js';
import { ObjectStore } from '../platform/object-store.js';
import { lockUserQuota, usedQuotaBytes } from '../platform/quota.js';
import { ownsDriveFile, ownsDriveFolder, requireFound, requireUser } from '../policy/policy.js';
import {
  ENCRYPTED_KEY_MAX,
  ENCRYPTED_NAME_MAX,
  SEARCH_LIMIT_MAX,
  type CreateStorageDto,
  type DeleteManyDto,
  type ListStorageQueryDto,
  type MoveManyDto,
  type RenameStorageDto,
  type StorageSearchDto,
} from './storage.dto.js';
import { StorageRepository, type ChunkRef, type DriveFileRow, type SearchToken } from './storage.repository.js';

export const MAX_CHUNK_PAYLOAD = STORAGE_CHUNK_SIZE + STORAGE_CHUNK_OVERHEAD;

export const chunkObjectKey = (fileId: string, idx: number) => `drive/${fileId}/${idx}`;

export function expectedChunks(size: number): number {
  return size === 0 ? 1 : Math.ceil(size / STORAGE_CHUNK_SIZE);
}

export function maxChunkLength(size: number, chunks: number, idx: number): number {
  const plain = idx < chunks - 1 ? STORAGE_CHUNK_SIZE : size - (chunks - 1) * STORAGE_CHUNK_SIZE;
  return plain + STORAGE_CHUNK_OVERHEAD;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

const pgCode = (e: unknown) => (e as { code?: unknown })?.code;

function toAppFile(r: DriveFileRow, uploadedChunks?: number[]): AppFile {
  const out: AppFile = {
    id: r.id,
    isOwner: true,
    encryptedKey: r.encrypted_key,
    encryptedName: r.encrypted_name,
    nameHash: r.name_hash,
    mime: r.mime,
    size: r.size,
    chunks: r.chunks,
    chunksStored: r.chunks_stored,
    fileId: r.parent_id,
    cipher: r.cipher,
    sha256: r.sha256,
    fileModifiedAt: r.file_modified_at.toISOString(),
    createdAt: r.created_at.toISOString(),
    finishedUploadAt: iso(r.finished_upload_at),
  };
  if (uploadedChunks) out.uploadedChunks = uploadedChunks;
  return out;
}

function parseTokens(wire: string[] | undefined): SearchToken[] | null {
  if (wire === undefined) return null;
  return wire.map((w) => {
    const [tag, weight] = w.split(':');
    return { tag: tag!, weight: Number(weight) };
  });
}

function checkOpaque(value: string, field: string, max: number): void {
  const bytes = decodeB64Strict(value);
  if (!bytes || bytes.length < 1 || bytes.length > max) throw validation(`${field} must be standard base64, 1..${max} bytes`);
}

@Injectable()
export class StorageService {
  private readonly log = new Logger('Storage');

  constructor(
    private readonly db: Db,
    private readonly repo: StorageRepository,
    private readonly store: ObjectStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async create(p: Principal, body: CreateStorageDto): Promise<AppFile> {
    requireUser(p);
    const isDir = body.mime === STORAGE_DIR_MIME;
    if (isDir) {
      if (body.size !== undefined) throw validation('size is not allowed for a folder');
      if (body.chunks !== undefined) throw validation('chunks is not allowed for a folder');
      if (body.sha256 !== undefined) throw validation('sha256 is not allowed for a folder');
    } else {
      if (body.size === undefined) throw validation('size is required');
      if (body.chunks === undefined) throw validation('chunks is required');
      if (body.chunks !== expectedChunks(body.size)) throw validation('chunks does not match size');
    }
    checkOpaque(body.encryptedKey, 'encryptedKey', ENCRYPTED_KEY_MAX);
    checkOpaque(body.encryptedName, 'encryptedName', ENCRYPTED_NAME_MAX);
    const tokens = parseTokens(body.searchTokens);
    const fileModifiedAt = body.fileModifiedAt ? new Date(body.fileModifiedAt) : new Date();
    if (!Number.isFinite(fileModifiedAt.getTime())) throw validation('fileModifiedAt is invalid');
    const parentId = body.fileId ?? null;
    const size = isDir ? 0 : body.size!;

    try {
      return await this.db.tx(async (c) => {
        await this.repo.lockTree(c, p.userId);
        if (parentId !== null) requireFound(ownsDriveFolder(p, await this.repo.byId(c, parentId)));
        if (await this.repo.byName(c, p.userId, parentId, body.nameHash)) throw conflict('file or folder already exists');
        if (!isDir) {
          await lockUserQuota(c, p.userId);
          if ((await usedQuotaBytes(c, p.userId)) + size > this.config.userQuotaBytes) {
            throw unprocessable('storage quota exceeded');
          }
        }
        const row = await this.repo.insert(c, {
          id: body.id,
          ownerId: p.userId,
          parentId,
          encryptedKey: body.encryptedKey,
          encryptedName: body.encryptedName,
          nameHash: body.nameHash,
          mime: body.mime,
          size: isDir ? null : size,
          chunks: isDir ? null : body.chunks!,
          cipher: STORAGE_CIPHER,
          sha256: isDir ? null : (body.sha256 ?? null),
          fileModifiedAt,
        });
        if (tokens) await this.repo.replaceTokens(c, row.id, tokens);
        return toAppFile(row, isDir ? undefined : []);
      });
    } catch (e) {
      if (pgCode(e) === '23505') throw conflict('file or folder already exists');
      if (pgCode(e) === '23503') throw notFound();
      throw e;
    }
  }

  async list(p: Principal, q: ListStorageQueryDto): Promise<StorageListResponse> {
    requireUser(p);
    const dirId = q.dirId ?? null;
    let parents: DriveFileRow[] = [];
    if (dirId !== null) {
      parents = await this.repo.ancestors(this.db, p.userId, dirId);
      requireFound(parents.length > 0 && parents.every((r) => ownsDriveFolder(p, r)));
    }
    const children = await this.repo.children(
      this.db,
      p.userId,
      dirId,
      q.dirsOnly === 'true',
      q.orderBy ?? 'created_at',
      q.order ?? 'asc',
    );
    return {
      parents: parents.map((r) => toAppFile(r)),
      children: children.filter((r) => ownsDriveFile(p, r)).map((r) => toAppFile(r)),
    };
  }

  async metadata(p: Principal, id: string): Promise<AppFile> {
    requireUser(p);
    const row = await this.repo.byId(this.db, id);
    requireFound(ownsDriveFile(p, row));
    return this.withChunks(row!);
  }

  async byNameHash(p: Principal, nameHash: string, dirId: string | undefined): Promise<AppFile> {
    requireUser(p);
    const row = await this.repo.byName(this.db, p.userId, dirId ?? null, nameHash);
    requireFound(ownsDriveFile(p, row));
    return this.withChunks(row!);
  }

  async uploadChunk(p: Principal, id: string, chunk: string, checksum: string, data: Buffer): Promise<AppFile> {
    requireUser(p);
    if (data.length === 0) throw validation('no file data received');
    if (data.length > MAX_CHUNK_PAYLOAD) throw validation('chunk size exceeds the maximum');
    if (createHash('sha256').update(data).digest('hex') !== checksum.toLowerCase()) throw validation('checksum mismatch');

    const row = await this.repo.byId(this.db, id);
    requireFound(ownsDriveFile(p, row));
    const file = row!;
    if (file.mime === STORAGE_DIR_MIME || file.chunks === null || file.size === null) {
      throw validation('a folder has no chunks');
    }
    const idx = Number(chunk);
    if (!Number.isSafeInteger(idx) || idx < 0 || idx >= file.chunks) throw validation('chunk out of range');
    if (data.length > maxChunkLength(file.size, file.chunks, idx)) throw validation('chunk size exceeds the maximum');

    let updated: DriveFileRow;
    try {
      updated = await this.db.tx(async (c) => {
        if (!(await this.repo.insertChunk(c, file.id, idx, data.length))) throw conflict('chunk already exists');
        await this.store.putObject(chunkObjectKey(file.id, idx), data);
        const next = await this.repo.countStoredChunk(c, p.userId, file.id);
        if (!next) throw conflict('chunk already exists');
        return next;
      });
    } catch (e) {
      if (pgCode(e) === '23503') throw notFound();
      throw e;
    }
    return toAppFile(updated, await this.repo.uploadedChunks(this.db, file.id));
  }

  async downloadChunk(p: Principal, id: string, chunk: string): Promise<Buffer> {
    requireUser(p);
    const row = await this.repo.byId(this.db, id);
    requireFound(ownsDriveFile(p, row));
    if (row!.mime === STORAGE_DIR_MIME) throw validation('a folder has no chunks');
    const idx = Number(chunk);
    if (!(await this.repo.hasChunk(this.db, id, idx))) throw notFound();
    const data = await this.store.getObject(chunkObjectKey(id, idx));
    if (!data) throw notFound();
    return data;
  }

  async rename(p: Principal, id: string, body: RenameStorageDto): Promise<AppFile> {
    requireUser(p);
    checkOpaque(body.encryptedName, 'encryptedName', ENCRYPTED_NAME_MAX);
    const tokens = parseTokens(body.searchTokens);
    const row = await this.repo.byId(this.db, id);
    requireFound(ownsDriveFile(p, row));
    try {
      const updated = await this.db.tx(async (c) => {
        const clash = await this.repo.byName(c, p.userId, row!.parent_id, body.nameHash);
        if (clash && clash.id !== id) throw conflict('file or folder already exists');
        const r = await this.repo.rename(c, p.userId, id, body.nameHash, body.encryptedName);
        if (!r) throw notFound();
        if (tokens) await this.repo.replaceTokens(c, id, tokens);
        return r;
      });
      return this.withChunks(updated);
    } catch (e) {
      if (pgCode(e) === '23505') throw conflict('file or folder already exists');
      throw e;
    }
  }

  async moveMany(p: Principal, body: MoveManyDto): Promise<CountResponse> {
    requireUser(p);
    const ids = [...new Set(body.ids)];
    const target = body.fileId;
    if (target !== null && ids.includes(target)) throw validation('cannot move a folder into itself');
    try {
      const count = await this.db.tx(async (c) => {
        await this.repo.lockTree(c, p.userId);
        const rows = await this.repo.byIds(c, ids);
        requireFound(rows.length === ids.length && rows.every((r) => ownsDriveFile(p, r)));
        if (target !== null) {
          const chain = await this.repo.ancestors(c, p.userId, target);
          requireFound(chain.length > 0 && chain.every((r) => ownsDriveFolder(p, r)));
          const above = new Set(chain.map((r) => r.id));
          if (ids.some((i) => above.has(i))) throw validation('cannot move a folder into its own subfolder');
        }
        return this.repo.move(c, p.userId, ids, target);
      });
      return { count };
    } catch (e) {
      if (pgCode(e) === '23505') throw conflict('file or folder already exists');
      throw e;
    }
  }

  async remove(p: Principal, id: string): Promise<CountResponse> {
    return this.deleteMany(p, { ids: [id] });
  }

  async deleteMany(p: Principal, body: DeleteManyDto): Promise<CountResponse> {
    requireUser(p);
    const ids = [...new Set(body.ids)];
    const out = await this.db.tx(async (c) => {
      await this.repo.lockTree(c, p.userId);
      const rows = await this.repo.byIds(c, ids);
      requireFound(rows.length === ids.length && rows.every((r) => ownsDriveFile(p, r)));
      const all = await this.repo.subtree(c, p.userId, ids);
      await this.repo.lockRows(c, p.userId, all);
      return this.repo.deleteRows(c, p.userId, all);
    });
    await this.removeObjects(out.chunks);
    return { count: out.count };
  }

  async stats(p: Principal): Promise<StorageStatsResponse> {
    requireUser(p);
    const rows = await this.repo.stats(this.db, p.userId);
    return {
      stats: rows.map((r) => ({ mime: r.mime, size: Number(r.size), count: r.count })),
      usedSpace: await usedQuotaBytes(this.db, p.userId),
      quota: this.config.userQuotaBytes,
    };
  }

  async search(p: Principal, body: StorageSearchDto): Promise<AppFile[]> {
    requireUser(p);
    const tags = [...new Set(body.searchTokens)];
    if (tags.length === 0) return [];
    const rows = await this.repo.search(
      this.db,
      p.userId,
      tags,
      body.dirId ?? null,
      body.limit ?? SEARCH_LIMIT_MAX,
      body.skip ?? 0,
    );
    return rows.filter((r) => ownsDriveFile(p, r)).map((r) => toAppFile(r));
  }

  private async withChunks(row: DriveFileRow): Promise<AppFile> {
    if (row.mime === STORAGE_DIR_MIME) return toAppFile(row);
    return toAppFile(row, await this.repo.uploadedChunks(this.db, row.id));
  }

  private async removeObjects(chunks: ChunkRef[]): Promise<void> {
    let failed = 0;
    for (const ch of chunks) {
      try {
        await this.store.delete(chunkObjectKey(ch.file_id, ch.idx));
      } catch {
        failed++;
      }
    }
    if (failed > 0) this.log.warn(`drive object removal failed for ${failed} objects`);
  }
}
