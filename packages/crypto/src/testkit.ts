/** Test-only helpers (excluded from the build). */
import { expect } from 'vitest';
import {
  encryptTransfer,
  fromB64,
  generateIdentity,
  openTransfer,
  randomUuidV4,
  SeyfCryptoError,
  type EncryptTransferOutput,
  type IdentityKeys,
  type Manifest,
  type OpenTransferInput,
  type SeyfErrorCode,
} from './index.js';
import { fromUtf8, manifestSigningInput, serializeManifest } from './internal.js';
import { na } from './sodium.js';

export function party(): IdentityKeys {
  return generateIdentity(randomUuidV4()).keys;
}

export interface Sent {
  transferId: string;
  sender: IdentityKeys;
  out: EncryptTransferOutput;
}

export function send(sender: IdentityKeys, recipients: IdentityKeys[], file: Uint8Array, opts: { expiresAt?: string } = {}): Sent {
  const transferId = randomUuidV4();
  const out = encryptTransfer({
    transferId,
    sender,
    createdAt: '2026-12-05T14:00:00Z',
    expiresAt: opts.expiresAt ?? '2099-01-01T00:00:00Z',
    maxOpens: 1,
    label: 'confidential',
    recipients: recipients.map((r) => ({ userId: r.userId, edPk: r.edPk, xPk: r.xPk })),
    file,
    meta: { name: 'f.bin', type: 'application/octet-stream', size: file.length },
  });
  return { transferId, sender, out };
}

export function openInput(t: Sent, self: IdentityKeys, over: Partial<OpenTransferInput> = {}): OpenTransferInput {
  const idx = t.out.sealedKeys.findIndex((k) => k.userId === self.userId);
  return {
    requestedTransferId: t.transferId,
    self,
    pinnedSenderId: t.sender.userId,
    pinnedSenderEdPk: t.sender.edPk,
    manifestBytes: t.out.manifestBytes,
    manifestSig: t.out.manifestSig,
    object: t.out.object,
    metaCt: t.out.metaCt,
    sealedKey: idx >= 0 ? t.out.sealedKeys[idx]!.sealedKey : t.out.sealedKeys[0]!.sealedKey,
    now: new Date('2026-12-05T15:00:00Z'),
    ...over,
  };
}

export function parseManifest(bytes: Uint8Array): Manifest {
  return JSON.parse(fromUtf8(bytes)) as Manifest;
}

/** The (real) sender edits its own manifest and signs it again: returns new manifest bytes + signature. */
export function resign(
  t: Sent,
  edit: (m: Manifest) => Manifest | Record<string, unknown>,
  serialize: (m: Manifest) => Uint8Array = serializeManifest,
  signer: Uint8Array = t.sender.edSk,
): { manifestBytes: Uint8Array; manifestSig: Uint8Array } {
  const m = edit(parseManifest(t.out.manifestBytes)) as Manifest;
  const manifestBytes = serialize(m);
  const manifestSig = na().crypto_sign_detached(manifestSigningInput(manifestBytes), signer);
  return { manifestBytes, manifestSig };
}

export function expectFail(fn: () => unknown, code: SeyfErrorCode, step?: number): SeyfCryptoError {
  let caught: unknown;
  let result: unknown;
  try {
    result = fn();
  } catch (e) {
    caught = e;
  }
  expect(result, 'no output may be returned').toBeUndefined();
  expect(caught).toBeInstanceOf(SeyfCryptoError);
  const err = caught as SeyfCryptoError;
  expect({ code: err.code, step: err.step }).toEqual({ code, step });
  return err;
}

export const b64ToBytes = fromB64;
export const open = openTransfer;
