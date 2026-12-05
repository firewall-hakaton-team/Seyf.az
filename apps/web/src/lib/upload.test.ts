import { describe, expect, it, vi } from 'vitest';
import { ApiError, UPLOAD_ATTEMPTS, uploadWithRetry } from './api';

const target = (n: number) => ({ url: `https://s3.test/put/${n}`, method: 'PUT' as const, headers: { 'if-none-match': '*' } });
const body = new Uint8Array([1, 2, 3]);
const noWait = async () => undefined;

describe('uploadWithRetry', () => {
  it('uploads once when the first attempt succeeds', async () => {
    const put = vi.fn().mockResolvedValue(undefined);
    const fresh = vi.fn();
    await uploadWithRetry('t', target(0), body, () => undefined, { put, fresh, wait: noWait });
    expect(put).toHaveBeenCalledTimes(1);
    expect(fresh).not.toHaveBeenCalled();
  });

  it('retries with a fresh URL after a failure', async () => {
    const put = vi.fn().mockRejectedValueOnce(new ApiError(0, 'NETWORK')).mockResolvedValueOnce(undefined);
    const fresh = vi.fn().mockResolvedValue({ upload: target(1) });
    await uploadWithRetry('t', target(0), body, () => undefined, { put, fresh, wait: noWait });
    expect(put.mock.calls.map((c) => c[0])).toEqual([target(0).url, target(1).url]);
  });

  it('treats 409 from the API as "already stored" and stops', async () => {
    const put = vi.fn().mockRejectedValue(new ApiError(0, 'NETWORK'));
    const fresh = vi.fn().mockRejectedValue(new ApiError(409, 'CONFLICT'));
    await expect(uploadWithRetry('t', target(0), body, () => undefined, { put, fresh, wait: noWait })).resolves.toBeUndefined();
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('gives up after the last attempt with the upload error', async () => {
    const err = new ApiError(0, 'NETWORK');
    const put = vi.fn().mockRejectedValue(err);
    const fresh = vi.fn().mockResolvedValue({ upload: target(1) });
    await expect(uploadWithRetry('t', target(0), body, () => undefined, { put, fresh, wait: noWait })).rejects.toBe(err);
    expect(put).toHaveBeenCalledTimes(UPLOAD_ATTEMPTS);
  });

  it('stops on other API errors (e.g. the transfer was deleted)', async () => {
    const put = vi.fn().mockRejectedValue(new ApiError(0, 'NETWORK'));
    const gone = new ApiError(404, 'NOT_FOUND');
    const fresh = vi.fn().mockRejectedValue(gone);
    await expect(uploadWithRetry('t', target(0), body, () => undefined, { put, fresh, wait: noWait })).rejects.toBe(gone);
  });

  it('resets progress at the start of each attempt', async () => {
    const seen: number[] = [];
    const put = vi.fn().mockRejectedValueOnce(new ApiError(0, 'NETWORK')).mockResolvedValueOnce(undefined);
    const fresh = vi.fn().mockResolvedValue({ upload: target(1) });
    await uploadWithRetry('t', target(0), body, (f) => seen.push(f), { put, fresh, wait: noWait });
    expect(seen).toEqual([0, 0]);
  });
});
