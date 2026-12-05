import { describe, expect, it } from 'vitest';
import kats from '../../../windows/Seyf.Core.Tests/kats.json';
import { exportKeys, importKeys, type KeyExportFile } from './keyexport';

const fromB64 = (t: string) => new Uint8Array(Buffer.from(t, 'base64'));
const id = kats.identity;
const keys = { userId: id.userId, edPk: fromB64(id.edPk), edSk: fromB64(id.edSk), xPk: fromB64(id.xPk), xSk: fromB64(id.xSk) };

describe('key export for Windows', { timeout: 60_000 }, () => {
  it('opens the known-answer file and restores the exact keys', async () => {
    const k = await importKeys(kats.keyExport.file as KeyExportFile, kats.keyExport.passphrase);
    expect(k.xSk).toEqual(keys.xSk);
    expect(k.edSk).toEqual(keys.edSk);
  });

  it('round-trips, and a wrong passphrase or a flipped byte fails', async () => {
    const f = await exportKeys(keys, 'a long enough passphrase');
    expect(f).toMatchObject({ v: 1, suite: 'seyf-key-export-v1', userId: id.userId, kdf: { alg: 'argon2id13', opslimit: 3, memlimit: 268435456 } });
    expect((await importKeys(f, 'a long enough passphrase')).xSk).toEqual(keys.xSk);
    await expect(importKeys(f, 'a long enough passphrasE')).rejects.toThrow(/Wrong passphrase/);
    const ct = fromB64(f.ct);
    ct[5] = (ct[5] ?? 0) ^ 1;
    await expect(importKeys({ ...f, ct: Buffer.from(ct).toString('base64') }, 'a long enough passphrase')).rejects.toThrow(/Wrong passphrase/);
    await expect(importKeys({ ...f, userId: '7a2d3c4b-5e6f-4a70-9b81-ac3d4e5f6071' }, 'a long enough passphrase')).rejects.toThrow();
  });

  it('refuses a short passphrase and weakened KDF parameters', async () => {
    await expect(exportKeys(keys, 'short')).rejects.toThrow(/at least 12/);
    const f = kats.keyExport.file as KeyExportFile;
    await expect(importKeys({ ...f, kdf: { ...f.kdf, memlimit: 8192 } }, kats.keyExport.passphrase)).rejects.toThrow(/too weak/);
  });
});
