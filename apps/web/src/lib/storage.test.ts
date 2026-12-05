import { describe, expect, it, vi } from 'vitest';
import type { AppFile } from '@seyf/contracts';
import { ApiError } from './api';
import {
  CHUNK_ATTEMPTS,
  CHUNK_SLOTS,
  DownloadQueue,
  UploadQueue,
  runPool,
  type DownloadDeps,
  type DownloadSource,
  type UploadDeps,
  type UploadSource,
  type UploadTarget,
} from './storage';

const flush = async (rounds = 20) => {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0));
};

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const CHUNK = 10;

function appFile(over: Partial<AppFile> = {}): AppFile {
  return {
    id: 'f1',
    isOwner: true,
    encryptedKey: 'k',
    encryptedName: 'n',
    nameHash: 'h',
    mime: 'application/octet-stream',
    size: 0,
    chunks: 0,
    chunksStored: 0,
    fileId: null,
    cipher: 'seyf-drive-v1',
    sha256: null,
    fileModifiedAt: '2026-01-01T00:00:00Z',
    createdAt: '2026-01-01T00:00:00Z',
    finishedUploadAt: null,
    ...over,
  };
}

function source(name: string, chunks: number): UploadSource {
  return { blob: new Blob([]), name, size: chunks * CHUNK, type: '', lastModified: 0, dirId: null };
}

interface Harness {
  deps: UploadDeps;
  sent: { file: string; index: number }[];
  maxInFlight: () => number;
  removed: string[];
}

function harness(opts: {
  uploaded?: Record<string, number[]>;
  send?: (file: string, index: number, n: number) => Promise<AppFile | void>;
  finishedOnMetadata?: boolean;
  prepare?: UploadDeps['prepare'];
} = {}): Harness {
  const sent: { file: string; index: number }[] = [];
  const removed: string[] = [];
  let inFlight = 0;
  let max = 0;
  const counts = new Map<string, number>();
  const deps: UploadDeps = {
    chunkCount: (size) => Math.ceil(size / CHUNK),
    wait: vi.fn(async () => undefined),
    metadata: vi.fn(async (id: string) => appFile({ id, finishedUploadAt: opts.finishedOnMetadata === false ? null : '2026-01-02T00:00:00Z' })),
    remove: vi.fn(async (id: string) => {
      removed.push(id);
    }),
    prepare:
      opts.prepare ??
      (async (src): Promise<UploadTarget> => {
        const id = `id-${src.name}`;
        const chunks = Math.ceil(src.size / CHUNK);
        return {
          created: !opts.uploaded?.[src.name],
          file: appFile({ id, size: src.size, chunks, uploadedChunks: opts.uploaded?.[src.name] ?? [] }),
          send: async (index) => {
            const n = (counts.get(`${id}:${index}`) ?? 0) + 1;
            counts.set(`${id}:${index}`, n);
            inFlight++;
            max = Math.max(max, inFlight);
            try {
              const r = opts.send ? await opts.send(id, index, n) : await new Promise<void>((res) => setTimeout(res, 1));
              sent.push({ file: id, index });
              return r ?? appFile({ id, chunks, size: src.size });
            } finally {
              inFlight--;
            }
          },
        };
      }),
  };
  return { deps, sent, maxInFlight: () => max, removed };
}

describe('runPool', () => {
  it('never runs more than the limit at once and propagates the first error', async () => {
    let active = 0;
    let peak = 0;
    const seen: number[] = [];
    await runPool([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 1));
      seen.push(n);
      active--;
    });
    expect(peak).toBe(3);
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);

    const started: number[] = [];
    const boom = new Error('boom');
    await expect(
      runPool([1, 2, 3, 4], 1, async (n) => {
        started.push(n);
        if (n === 2) throw boom;
      }),
    ).rejects.toBe(boom);
    expect(started).toEqual([1, 2]);
  });
});

describe('UploadQueue', () => {
  it('uploads every chunk of a large file with bounded concurrency and finishes on the server’s word', async () => {
    const h = harness();
    const q = new UploadQueue(h.deps);
    q.add([source('big', 10)]);
    await flush(60);
    const [t] = q.getSnapshot();
    expect(t?.state).toBe('done');
    expect(t?.stored).toBe(10);
    expect(h.sent.map((s) => s.index).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(h.maxInFlight()).toBe(CHUNK_SLOTS);
    expect(h.deps.metadata).toHaveBeenCalledWith('id-big');
  });

  it('runs small files side by side within the chunk budget and keeps strict order behind a large one', async () => {
    const gates = new Map<string, ReturnType<typeof deferred<void>>>();
    const h = harness({
      send: async (file, index) => {
        const d = deferred<void>();
        gates.set(`${file}:${index}`, d);
        await d.promise;
      },
    });
    const q = new UploadQueue(h.deps);
    q.add([source('big', 8), source('s1', 1), source('s2', 1)]);
    await flush();
    expect(q.getSnapshot().map((t) => t.state)).toEqual(['uploading', 'waiting', 'waiting']);
    for (const [k, d] of [...gates]) if (k.startsWith('id-big')) d.resolve();
    await flush();
    for (const [k, d] of [...gates]) if (k.startsWith('id-big')) d.resolve();
    await flush();
    expect(q.getSnapshot()[0]?.state).toBe('done');
    expect(q.getSnapshot().slice(1).map((t) => t.state)).toEqual(['uploading', 'uploading']);
    for (const d of gates.values()) d.resolve();
    await flush();
    expect(q.getSnapshot().map((t) => t.state)).toEqual(['done', 'done', 'done']);
  });

  it('limits how many single-chunk files start together', async () => {
    const gate = deferred<void>();
    const h = harness({ send: async () => gate.promise });
    const q = new UploadQueue(h.deps);
    q.add(Array.from({ length: CHUNK_SLOTS + 2 }, (_, i) => source(`f${i}`, 1)));
    await flush();
    const states = q.getSnapshot().map((t) => t.state);
    expect(states.filter((s) => s === 'uploading')).toHaveLength(CHUNK_SLOTS);
    expect(states.filter((s) => s === 'waiting')).toHaveLength(2);
    gate.resolve();
    await flush(40);
    expect(q.getSnapshot().every((t) => t.state === 'done')).toBe(true);
  });

  it('resumes by real chunk index, sending only the missing ones', async () => {
    const h = harness({ uploaded: { part: [0, 2, 4] } });
    const q = new UploadQueue(h.deps);
    q.add([source('part', 6)]);
    await flush(40);
    expect(h.sent.map((s) => s.index).sort((a, b) => a - b)).toEqual([1, 3, 5]);
    expect(q.getSnapshot()[0]).toMatchObject({ state: 'done', stored: 6, chunks: 6 });
  });

  it('retries transient chunk failures with backoff', async () => {
    const h = harness({
      send: async (_f, _i, n) => {
        if (n < 3) throw new ApiError(0, 'NETWORK');
      },
    });
    const q = new UploadQueue(h.deps);
    q.add([source('flaky', 1)]);
    await flush(40);
    expect(q.getSnapshot()[0]?.state).toBe('done');
    expect(vi.mocked(h.deps.wait).mock.calls.map((c) => c[0])).toEqual([1000, 2000]);
  });

  it('gives up after the last attempt and does not retry refusals', async () => {
    const h = harness({
      send: async () => {
        throw new ApiError(503, 'INTERNAL');
      },
    });
    const q = new UploadQueue(h.deps);
    q.add([source('down', 1)]);
    await flush(40);
    expect(q.getSnapshot()[0]?.state).toBe('failed');
    expect(h.deps.wait).toHaveBeenCalledTimes(CHUNK_ATTEMPTS - 1);

    const quota = harness({
      send: async () => {
        throw new ApiError(422, 'UNPROCESSABLE');
      },
    });
    const q2 = new UploadQueue(quota.deps);
    q2.add([source('full', 1)]);
    await flush(40);
    expect(q2.getSnapshot()[0]).toMatchObject({ state: 'failed', error: 'Your storage quota is full.' });
    expect(quota.deps.wait).not.toHaveBeenCalled();
  });

  it('treats a chunk the server already holds as stored', async () => {
    const h = harness({
      send: async (_f, index) => {
        if (index === 0) throw new ApiError(409, 'CONFLICT');
      },
    });
    const q = new UploadQueue(h.deps);
    q.add([source('dup', 2)]);
    await flush(40);
    expect(q.getSnapshot()[0]).toMatchObject({ state: 'done', stored: 2 });
  });

  it('is not done until the server reports finishedUploadAt', async () => {
    const h = harness({ finishedOnMetadata: false });
    const q = new UploadQueue(h.deps);
    q.add([source('pending', 2)]);
    await flush(40);
    expect(q.getSnapshot()[0]?.state).toBe('failed');

    const early = harness({ send: async (id) => appFile({ id, finishedUploadAt: '2026-01-02T00:00:00Z' }) });
    const q2 = new UploadQueue(early.deps);
    q2.add([source('one', 1)]);
    await flush(40);
    expect(q2.getSnapshot()[0]?.state).toBe('done');
    expect(early.deps.metadata).not.toHaveBeenCalled();
  });

  it('resumes a failed upload from its server id on retry', async () => {
    let fail = true;
    const prepare = vi.fn(async (src: UploadSource, resumeId: string | null): Promise<UploadTarget> => ({
      created: resumeId === null,
      file: appFile({ id: 'srv', size: src.size, chunks: 3, uploadedChunks: resumeId ? [0, 1] : [] }),
      send: async (index) => {
        if (fail && index === 2) throw new ApiError(422, 'UNPROCESSABLE');
        return appFile({ id: 'srv', chunks: 3 });
      },
    }));
    const h = harness({ prepare });
    const q = new UploadQueue(h.deps);
    q.add([source('r', 3)]);
    await flush(40);
    const failed = q.getSnapshot()[0];
    expect(failed?.state).toBe('failed');
    fail = false;
    q.retry(failed?.id as string);
    await flush(40);
    expect(prepare.mock.calls[1]?.[1]).toBe('srv');
    expect(q.getSnapshot()[0]?.state).toBe('done');
  });

  it('cancels: ignores late progress and deletes the unfinished file', async () => {
    const gate = deferred<void>();
    const h = harness({ send: async () => gate.promise, finishedOnMetadata: false });
    const q = new UploadQueue(h.deps);
    q.add([source('c', 3)]);
    await flush();
    const t = q.getSnapshot()[0];
    expect(t?.state).toBe('uploading');
    await q.cancel(t?.id as string);
    expect(h.removed).toEqual(['id-c']);
    gate.resolve();
    await flush();
    expect(q.getSnapshot()[0]).toMatchObject({ state: 'cancelled', stored: 0 });
  });

  it('does not delete a file the server has already finished', async () => {
    const gate = deferred<void>();
    const h = harness({ send: async () => gate.promise, finishedOnMetadata: true });
    const q = new UploadQueue(h.deps);
    q.add([source('fin', 1)]);
    await flush();
    await q.cancel(q.getSnapshot()[0]?.id as string);
    expect(h.removed).toEqual([]);
  });

  it('removes a file created after the user cancelled during preparation', async () => {
    const ready = deferred<UploadTarget>();
    const send = vi.fn();
    const h = harness({ prepare: () => ready.promise, finishedOnMetadata: false });
    const q = new UploadQueue(h.deps);
    q.add([source('p', 2)]);
    await flush();
    expect(q.getSnapshot()[0]?.state).toBe('preparing');
    await q.cancel(q.getSnapshot()[0]?.id as string);
    ready.resolve({ created: true, file: appFile({ id: 'late', chunks: 2, size: 20 }), send });
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(h.removed).toEqual(['late']);
    expect(q.getSnapshot()[0]?.state).toBe('cancelled');
  });

  it('announces folder changes when a file is created and when it finishes', async () => {
    const h = harness();
    const q = new UploadQueue(h.deps);
    const seen: (string | null)[] = [];
    q.onTreeChange((d) => seen.push(d));
    q.add([source('t', 1)]);
    await flush(40);
    expect(seen).toEqual([null, null]);
    q.clearFinished();
    expect(q.getSnapshot()).toEqual([]);
  });
});

describe('DownloadQueue', () => {
  function dsource(over: Partial<DownloadSource> = {}): DownloadSource {
    return { fileId: 'f', name: 'a.bin', size: 6, chunks: 3, open: (_i, c) => c.map((b) => b + 1), ...over };
  }

  function ddeps(fetchChunk: DownloadDeps['fetchChunk']): DownloadDeps & { saved: { name: string; parts: Uint8Array[] }[] } {
    const saved: { name: string; parts: Uint8Array[] }[] = [];
    return { fetchChunk, save: (name, parts) => saved.push({ name, parts }), wait: vi.fn(async () => undefined), saved };
  }

  it('fetches and decrypts chunk by chunk, in order, and saves once', async () => {
    const order: number[] = [];
    const d = ddeps(async (_id, i) => {
      order.push(i);
      return new Uint8Array([i * 10, i * 10]);
    });
    const q = new DownloadQueue(d);
    q.add(dsource());
    await flush();
    expect(order).toEqual([0, 1, 2]);
    expect(d.saved).toHaveLength(1);
    expect(d.saved[0]?.parts.map((p) => [...p])).toEqual([
      [1, 1],
      [11, 11],
      [21, 21],
    ]);
    expect(q.getSnapshot()[0]).toMatchObject({ state: 'done', received: 6 });
  });

  it('retries transient failures and rejects a size mismatch', async () => {
    let n = 0;
    const d = ddeps(async () => {
      if (++n === 1) throw new ApiError(0, 'NETWORK');
      return new Uint8Array(2);
    });
    const q = new DownloadQueue(d);
    q.add(dsource());
    await flush();
    expect(q.getSnapshot()[0]?.state).toBe('done');

    const short = ddeps(async () => new Uint8Array(1));
    const q2 = new DownloadQueue(short);
    q2.add(dsource());
    await flush();
    expect(q2.getSnapshot()[0]?.state).toBe('failed');
    expect(short.saved).toHaveLength(0);
  });

  it('fails when a chunk does not decrypt', async () => {
    const d = ddeps(async () => new Uint8Array(2));
    const q = new DownloadQueue(d);
    q.add(
      dsource({
        open: () => {
          throw new Error('bad tag');
        },
      }),
    );
    await flush();
    expect(q.getSnapshot()[0]?.state).toBe('failed');
    expect(d.saved).toHaveLength(0);
  });

  it('downloads one file at a time and ignores a cancelled one', async () => {
    const gates: ReturnType<typeof deferred<Uint8Array>>[] = [];
    const d = ddeps(() => {
      const g = deferred<Uint8Array>();
      gates.push(g);
      return g.promise;
    });
    const q = new DownloadQueue(d);
    q.add(dsource({ fileId: 'a', chunks: 1, size: 2 }));
    q.add(dsource({ fileId: 'b', chunks: 1, size: 2 }));
    await flush();
    expect(q.getSnapshot().map((t) => t.state)).toEqual(['downloading', 'waiting']);
    q.cancel(q.getSnapshot()[0]?.id as string);
    await flush();
    expect(q.getSnapshot().map((t) => t.state)).toEqual(['cancelled', 'downloading']);
    gates[0]?.resolve(new Uint8Array(2));
    gates[1]?.resolve(new Uint8Array(2));
    await flush();
    expect(q.getSnapshot().map((t) => t.state)).toEqual(['cancelled', 'done']);
    expect(q.getSnapshot()[0]?.received).toBe(0);
    expect(d.saved).toHaveLength(1);
  });
});
