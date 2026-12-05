import { useSyncExternalStore } from 'react';
import { STORAGE_CIPHER, STORAGE_DIR_MIME, type AppFile, type StorageStatsResponse } from '@seyf/contracts';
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
  generateDriveFileKey,
  openDriveFileKey,
  randomUuidV4,
  sealDriveFileKey,
  type Bytes,
  type DriveSearchKey,
  type IdentityKeys,
} from '@seyf/crypto';
import { api, ApiError } from './api';
import { rankByName } from './drive';
import { sanitizeFileName } from './filename';
import { onWipe } from './wipe';

export interface DriveItem extends AppFile {
  name: string;
  key: Bytes | null;
}

export class DriveError extends Error {
  override name = 'DriveError';
}

const searchKeys = new WeakMap<IdentityKeys, DriveSearchKey>();

function searchKeyFor(keys: IdentityKeys): DriveSearchKey {
  let k = searchKeys.get(keys);
  if (!k) {
    k = driveSearchKey(keys);
    searchKeys.set(keys, k);
  }
  return k;
}

export function openItem(file: AppFile, keys: IdentityKeys): DriveItem {
  try {
    const key = openDriveFileKey(file.encryptedKey, file.id, keys);
    return { ...file, key, name: decryptDriveName(file.encryptedName, key, file.id) };
  } catch {
    return { ...file, key: null, name: '' };
  }
}

function nameFields(name: string, key: Bytes, id: string, keys: IdentityKeys) {
  const search = searchKeyFor(keys);
  return {
    encryptedName: encryptDriveName(name, key, id),
    nameHash: driveNameHash(name, search),
    searchTokens: driveSearchTokens(name, search),
  };
}

export function isFinished(file: AppFile): boolean {
  return file.mime === STORAGE_DIR_MIME || file.finishedUploadAt !== null;
}

export function driveErrorMessage(e: unknown, action: string): string {
  if (e instanceof DriveError) return e.message;
  if (e instanceof ApiError) {
    if (e.status === 409) return 'An item with this name already exists in this folder.';
    if (e.status === 422) return 'Your storage quota is full.';
    if (e.status === 404) return 'That item no longer exists.';
    if (e.status === 0) return `${action} failed: the server could not be reached.`;
    return `${action} failed (${e.code}).`;
  }
  return `${action} failed.`;
}

function isNotFound(e: unknown): boolean {
  return e instanceof ApiError && e.status === 404;
}

export async function listDir(keys: IdentityKeys, dirId: string | null): Promise<{ parents: DriveItem[]; children: DriveItem[] }> {
  const r = await api.storageList({ dirId });
  return { parents: r.parents.map((f) => openItem(f, keys)), children: r.children.map((f) => openItem(f, keys)) };
}

export async function listDirs(keys: IdentityKeys, dirId: string | null): Promise<{ parents: DriveItem[]; children: DriveItem[] }> {
  const r = await api.storageList({ dirId, dirsOnly: true });
  return { parents: r.parents.map((f) => openItem(f, keys)), children: r.children.filter((f) => f.mime === STORAGE_DIR_MIME).map((f) => openItem(f, keys)) };
}

export async function createDir(keys: IdentityKeys, name: string, parentId: string | null): Promise<DriveItem> {
  const id = randomUuidV4();
  const key = generateDriveFileKey();
  const file = await api.storageCreate({
    id,
    encryptedKey: sealDriveFileKey(key, id, keys.xPk),
    ...nameFields(name, key, id, keys),
    mime: STORAGE_DIR_MIME,
    fileId: parentId,
    fileModifiedAt: new Date().toISOString(),
  });
  if (file.id !== id) throw new DriveError('The server stored the folder under a different id, so its name could not be opened.');
  return { ...file, key, name };
}

export async function renameItem(keys: IdentityKeys, item: DriveItem, name: string): Promise<DriveItem> {
  if (!item.key) throw new DriveError('This item cannot be renamed because its key could not be opened.');
  const file = await api.storageRename(item.id, nameFields(name, item.key, item.id, keys));
  return { ...file, key: item.key, name };
}

export async function moveItems(items: readonly DriveItem[], targetId: string | null): Promise<number> {
  return (await api.storageMoveMany({ ids: items.map((i) => i.id), fileId: targetId })).count;
}

export async function deleteItems(ids: readonly string[]): Promise<number> {
  if (ids.length === 1) return (await api.storageDelete(ids[0] as string)).count;
  return (await api.storageDeleteMany({ ids: [...ids] })).count;
}

export function storageStats(): Promise<StorageStatsResponse> {
  return api.storageStats();
}

export async function searchDrive(keys: IdentityKeys, query: string, limit = 50): Promise<DriveItem[]> {
  const searchTokens = driveQueryTokens(query, searchKeyFor(keys));
  if (searchTokens.length === 0) return [];
  const found = await api.storageSearch({ searchTokens, limit, skip: 0 });
  return rankByName(
    query,
    found.map((f) => openItem(f, keys)).filter((i) => i.key !== null),
  );
}

type Listener = () => void;

class Observable<T> {
  private listeners = new Set<Listener>();
  private snapshot: readonly T[] = [];

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSnapshot = (): readonly T[] => this.snapshot;

  protected publish(next: readonly T[]): void {
    this.snapshot = next;
    for (const fn of [...this.listeners]) fn();
  }

  protected clearListeners(): void {
    this.listeners.clear();
  }
}

export function useQueue<T>(q: { subscribe: (fn: Listener) => () => void; getSnapshot: () => readonly T[] }): readonly T[] {
  return useSyncExternalStore(q.subscribe, q.getSnapshot);
}

export const CHUNK_SLOTS = 4;
export const CHUNK_ATTEMPTS = 4;

export function isRetryable(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  return e.status === 0 || e.status === 400 || e.status === 408 || e.status === 429 || e.status >= 500;
}

function isAborted(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'AbortError';
}

export async function runPool<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failure: { error: unknown } | null = null;
  const worker = async () => {
    while (!failure && next < items.length) {
      const item = items[next++] as T;
      try {
        await work(item);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  if (failure) throw (failure as { error: unknown }).error;
}

export interface UploadSource {
  blob: Blob;
  name: string;
  size: number;
  type: string;
  lastModified: number;
  dirId: string | null;
}

export interface UploadTarget {
  file: AppFile;
  created: boolean;
  send: (index: number, signal: AbortSignal) => Promise<AppFile>;
}

export interface UploadDeps {
  prepare: (source: UploadSource, resumeId: string | null, signal: AbortSignal) => Promise<UploadTarget>;
  metadata: (id: string) => Promise<AppFile>;
  remove: (id: string) => Promise<void>;
  chunkCount: (size: number) => number;
  wait: (ms: number) => Promise<void>;
}

export type UploadState = 'waiting' | 'preparing' | 'uploading' | 'verifying' | 'done' | 'failed' | 'cancelled';

export interface UploadTask {
  id: string;
  name: string;
  size: number;
  dirId: string | null;
  state: UploadState;
  stored: number;
  chunks: number;
  fileId: string | null;
  error: string | null;
}

interface UploadEntry extends UploadTask {
  source: UploadSource;
  controller: AbortController;
  serverFinished: boolean;
}

const ACTIVE_UPLOAD: ReadonlySet<UploadState> = new Set(['preparing', 'uploading', 'verifying']);

export class UploadQueue extends Observable<UploadTask> {
  private entries: UploadEntry[] = [];
  private treeListeners = new Set<(dirId: string | null) => void>();
  private seq = 0;

  constructor(private readonly deps: UploadDeps) {
    super();
  }

  onTreeChange(fn: (dirId: string | null) => void): () => void {
    this.treeListeners.add(fn);
    return () => {
      this.treeListeners.delete(fn);
    };
  }

  add(sources: readonly UploadSource[]): void {
    for (const source of sources) {
      this.entries.push({
        id: `u${++this.seq}`,
        name: source.name,
        size: source.size,
        dirId: source.dirId,
        state: 'waiting',
        stored: 0,
        chunks: this.deps.chunkCount(source.size),
        fileId: null,
        error: null,
        source,
        controller: new AbortController(),
        serverFinished: false,
      });
    }
    this.emit();
    this.pump();
  }

  retry(id: string): void {
    const e = this.entries.find((x) => x.id === id);
    if (!e || e.state !== 'failed') return;
    e.state = 'waiting';
    e.error = null;
    e.controller = new AbortController();
    this.emit();
    this.pump();
  }

  async cancel(id: string): Promise<void> {
    const e = this.entries.find((x) => x.id === id);
    if (!e || e.state === 'done' || e.state === 'cancelled') return;
    e.state = 'cancelled';
    e.controller.abort();
    this.emit();
    this.pump();
    if (e.fileId) await this.discard(e, e.fileId);
  }

  clearFinished(): void {
    this.entries = this.entries.filter((e) => e.state !== 'done' && e.state !== 'cancelled');
    this.emit();
  }

  dispose(): void {
    for (const e of this.entries) {
      if (e.state !== 'done' && e.state !== 'failed') e.state = 'cancelled';
      e.controller.abort();
    }
    this.entries = [];
    this.treeListeners.clear();
    this.clearListeners();
  }

  private weight(e: UploadEntry): number {
    return Math.min(Math.max(e.chunks - e.stored, 1), CHUNK_SLOTS);
  }

  private pump(): void {
    let used = this.entries.filter((e) => ACTIVE_UPLOAD.has(e.state)).reduce((n, e) => n + this.weight(e), 0);
    for (const e of this.entries) {
      if (e.state !== 'waiting') continue;
      const w = this.weight(e);
      if (used + w > CHUNK_SLOTS) break;
      used += w;
      e.state = 'preparing';
      void this.run(e, w);
    }
    this.emit();
  }

  private async discard(e: UploadEntry, fileId: string): Promise<void> {
    if (e.serverFinished) return;
    try {
      const current = await this.deps.metadata(fileId);
      if (current.finishedUploadAt) return;
      await this.deps.remove(fileId);
    } catch {
      return;
    }
    this.tree(e.dirId);
  }

  private async run(e: UploadEntry, slots: number): Promise<void> {
    const signal = e.controller.signal;
    const live = () => e.state !== 'cancelled' && !signal.aborted;
    try {
      const target = await this.deps.prepare(e.source, e.fileId, signal);
      if (!live()) {
        if (e.state === 'cancelled' && !e.fileId) {
          e.serverFinished = target.file.finishedUploadAt !== null;
          await this.discard(e, target.file.id);
        }
        return;
      }
      e.fileId = target.file.id;
      e.chunks = target.file.chunks ?? e.chunks;
      e.serverFinished = target.file.finishedUploadAt !== null;
      const stored = new Set((target.file.uploadedChunks ?? []).filter((i) => Number.isInteger(i) && i >= 0 && i < e.chunks));
      e.stored = stored.size;
      if (target.created) this.tree(e.dirId);
      if (e.serverFinished) {
        e.state = 'done';
        return;
      }
      e.state = 'uploading';
      this.emit();

      const missing = Array.from({ length: e.chunks }, (_, i) => i).filter((i) => !stored.has(i));
      await runPool(missing, slots, async (index) => {
        const res = await this.sendChunk(e, target, index, signal);
        if (!live()) return;
        stored.add(index);
        e.stored = Math.min(e.chunks, Math.max(stored.size, res?.chunksStored ?? 0));
        if (res?.finishedUploadAt) e.serverFinished = true;
        this.emit();
      });
      if (!live()) return;

      if (!e.serverFinished) {
        e.state = 'verifying';
        this.emit();
        const current = await this.deps.metadata(e.fileId);
        if (!live()) return;
        e.serverFinished = current.finishedUploadAt !== null;
        if (!e.serverFinished) throw new DriveError('The server has not confirmed every chunk of this file yet.');
      }
      e.state = 'done';
      e.stored = e.chunks;
      this.tree(e.dirId);
    } catch (err) {
      if (!live()) return;
      e.state = 'failed';
      e.error = isAborted(err) ? 'Stopped.' : driveErrorMessage(err, 'Uploading');
    } finally {
      this.emit();
      this.pump();
    }
  }

  private async sendChunk(e: UploadEntry, target: UploadTarget, index: number, signal: AbortSignal): Promise<AppFile | null> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await target.send(index, signal);
      } catch (err) {
        if (e.state === 'cancelled' || signal.aborted) throw err;
        if (err instanceof ApiError && err.status === 409) return null;
        if (!isRetryable(err) || attempt >= CHUNK_ATTEMPTS) throw err;
        await this.deps.wait(1000 * 2 ** (attempt - 1));
      }
    }
  }

  private tree(dirId: string | null): void {
    for (const fn of [...this.treeListeners]) fn(dirId);
  }

  private emit(): void {
    this.publish(
      this.entries.map(({ id, name, size, dirId, state, stored, chunks, fileId, error }) => ({ id, name, size, dirId, state, stored, chunks, fileId, error })),
    );
  }
}

export interface DownloadSource {
  fileId: string;
  name: string;
  size: number;
  chunks: number;
  open: (index: number, cipher: Bytes) => Bytes;
}

export interface DownloadDeps {
  fetchChunk: (fileId: string, index: number, signal: AbortSignal) => Promise<Bytes>;
  save: (name: string, parts: Bytes[]) => void;
  wait: (ms: number) => Promise<void>;
}

export type DownloadState = 'waiting' | 'downloading' | 'done' | 'failed' | 'cancelled';

export interface DownloadTask {
  id: string;
  fileId: string;
  name: string;
  size: number;
  state: DownloadState;
  received: number;
  error: string | null;
}

interface DownloadEntry extends DownloadTask {
  source: DownloadSource;
  controller: AbortController;
}

export const FILES_DOWNLOADING_AT_ONCE = 1;

export class DownloadQueue extends Observable<DownloadTask> {
  private entries: DownloadEntry[] = [];
  private seq = 0;

  constructor(private readonly deps: DownloadDeps) {
    super();
  }

  add(source: DownloadSource): void {
    this.entries.push({
      id: `d${++this.seq}`,
      fileId: source.fileId,
      name: source.name,
      size: source.size,
      state: 'waiting',
      received: 0,
      error: null,
      source,
      controller: new AbortController(),
    });
    this.pump();
  }

  retry(id: string): void {
    const e = this.entries.find((x) => x.id === id);
    if (!e || e.state !== 'failed') return;
    e.state = 'waiting';
    e.received = 0;
    e.error = null;
    e.controller = new AbortController();
    this.pump();
  }

  cancel(id: string): void {
    const e = this.entries.find((x) => x.id === id);
    if (!e || e.state === 'done' || e.state === 'cancelled') return;
    e.state = 'cancelled';
    e.controller.abort();
    this.pump();
  }

  clearFinished(): void {
    this.entries = this.entries.filter((e) => e.state !== 'done' && e.state !== 'cancelled');
    this.emit();
  }

  dispose(): void {
    for (const e of this.entries) e.controller.abort();
    this.entries = [];
    this.clearListeners();
  }

  private pump(): void {
    let running = this.entries.filter((e) => e.state === 'downloading').length;
    for (const e of this.entries) {
      if (running >= FILES_DOWNLOADING_AT_ONCE) break;
      if (e.state !== 'waiting') continue;
      running++;
      e.state = 'downloading';
      void this.run(e);
    }
    this.emit();
  }

  private async run(e: DownloadEntry): Promise<void> {
    const signal = e.controller.signal;
    const live = () => e.state === 'downloading' && !signal.aborted;
    try {
      const parts: Bytes[] = [];
      let received = 0;
      for (let index = 0; index < e.source.chunks; index++) {
        const cipher = await this.fetchChunk(e, index, signal);
        if (!live()) return;
        let plain: Bytes;
        try {
          plain = e.source.open(index, cipher);
        } catch {
          throw new DriveError('This file could not be decrypted. It may be damaged or was changed on the server.');
        }
        parts.push(plain);
        received += plain.length;
        e.received = Math.min(received, e.size);
        this.emit();
      }
      if (received !== e.size) throw new DriveError('The downloaded file does not have the size recorded for it.');
      this.deps.save(e.name, parts);
      e.state = 'done';
    } catch (err) {
      if (!live()) return;
      e.state = 'failed';
      e.error = driveErrorMessage(err, 'Downloading');
    } finally {
      this.pump();
    }
  }

  private async fetchChunk(e: DownloadEntry, index: number, signal: AbortSignal): Promise<Bytes> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.deps.fetchChunk(e.source.fileId, index, signal);
      } catch (err) {
        if (e.state !== 'downloading' || signal.aborted) throw err;
        if (!isRetryable(err) || attempt >= CHUNK_ATTEMPTS) throw err;
        await this.deps.wait(1000 * 2 ** (attempt - 1));
      }
    }
  }

  private emit(): void {
    this.publish(this.entries.map(({ id, fileId, name, size, state, received, error }) => ({ id, fileId, name, size, state, received, error })));
  }
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function sha256Hex(data: Bytes): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function readSlice(blob: Blob, index: number): Promise<Bytes> {
  return new Uint8Array(await blob.slice(index * DRIVE_CHUNK_SIZE, (index + 1) * DRIVE_CHUNK_SIZE).arrayBuffer());
}

function chunkSender(id: string, key: Bytes, total: number, blob: Blob) {
  return async (index: number, signal: AbortSignal): Promise<AppFile> => {
    const cipher = encryptDriveChunk(await readSlice(blob, index), key, id, index, total);
    return api.storageUploadChunk(id, index, await sha256Hex(cipher), cipher, signal);
  };
}

async function existingByName(keys: IdentityKeys, name: string, dirId: string | null): Promise<AppFile | null> {
  try {
    return await api.storageByNameHash(driveNameHash(name, searchKeyFor(keys)), dirId);
  } catch (e) {
    if (isNotFound(e)) return null;
    throw e;
  }
}

async function metadataOrNull(id: string): Promise<AppFile | null> {
  try {
    return await api.storageMetadata(id);
  } catch (e) {
    if (isNotFound(e)) return null;
    throw e;
  }
}

export function driveUploadDeps(keys: IdentityKeys): UploadDeps {
  return {
    chunkCount: driveChunkCount,
    wait,
    metadata: (id) => api.storageMetadata(id),
    remove: async (id) => {
      await api.storageDelete(id);
    },
    prepare: async (source, resumeId) => {
      const total = driveChunkCount(source.size);
      const found = (resumeId ? await metadataOrNull(resumeId) : null) ?? (await existingByName(keys, source.name, source.dirId));
      if (found) {
        if (found.mime === STORAGE_DIR_MIME || found.finishedUploadAt) throw new DriveError('An item with this name already exists in this folder.');
        if (found.size !== source.size || found.chunks !== total) throw new DriveError('An unfinished upload with this name but a different size is in this folder. Delete it first.');
        if (found.cipher !== STORAGE_CIPHER) throw new DriveError('The unfinished upload with this name uses an unsupported format.');
        const current = found.uploadedChunks ? found : await api.storageMetadata(found.id);
        const key = openDriveFileKey(current.encryptedKey, current.id, keys);
        return { file: current, created: false, send: chunkSender(current.id, key, total, source.blob) };
      }
      const id = randomUuidV4();
      const key = generateDriveFileKey();
      const file = await api.storageCreate({
        id,
        encryptedKey: sealDriveFileKey(key, id, keys.xPk),
        ...nameFields(source.name, key, id, keys),
        mime: source.type || 'application/octet-stream',
        size: source.size,
        chunks: total,
        fileId: source.dirId,
        fileModifiedAt: new Date(source.lastModified > 0 ? source.lastModified : Date.now()).toISOString(),
      });
      if (file.id !== id) throw new DriveError('The server stored the file under a different id, so its key could not be bound to it.');
      return { file, created: true, send: chunkSender(id, key, total, source.blob) };
    },
  };
}

export const BLOB_URL_LIFETIME_MS = 60_000;

export function saveBlob(name: string, parts: Bytes[]): void {
  const url = URL.createObjectURL(new Blob(parts as Uint8Array<ArrayBuffer>[], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = sanitizeFileName(name);
  a.rel = 'noopener';
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), BLOB_URL_LIFETIME_MS);
}

export function downloadSource(item: DriveItem): DownloadSource {
  const key = item.key;
  if (!key) throw new DriveError('This file cannot be downloaded because its key could not be opened.');
  if (item.mime === STORAGE_DIR_MIME) throw new DriveError('Folders cannot be downloaded.');
  if (!item.finishedUploadAt) throw new DriveError('This file has not finished uploading.');
  if (item.cipher !== STORAGE_CIPHER) throw new DriveError('This file uses an unsupported format.');
  const size = item.size ?? 0;
  const chunks = driveChunkCount(size);
  if (item.chunks !== null && item.chunks !== chunks) throw new DriveError('The server describes this file with an unexpected number of chunks.');
  return {
    fileId: item.id,
    name: item.name,
    size,
    chunks,
    open: (index, cipher) => decryptDriveChunk(cipher, key, item.id, index, chunks),
  };
}

export interface DriveTransfers {
  uploads: UploadQueue;
  downloads: DownloadQueue;
}

let current: { keys: IdentityKeys; transfers: DriveTransfers } | null = null;

export function driveTransfers(keys: IdentityKeys): DriveTransfers {
  if (current?.keys === keys) return current.transfers;
  current?.transfers.uploads.dispose();
  current?.transfers.downloads.dispose();
  const transfers: DriveTransfers = {
    uploads: new UploadQueue(driveUploadDeps(keys)),
    downloads: new DownloadQueue({ fetchChunk: (id, index, signal) => api.storageDownloadChunk(id, index, signal), save: saveBlob, wait }),
  };
  current = { keys, transfers };
  const off = onWipe(() => {
    off();
    if (current?.transfers !== transfers) return;
    transfers.uploads.dispose();
    transfers.downloads.dispose();
    current = null;
  });
  return transfers;
}
