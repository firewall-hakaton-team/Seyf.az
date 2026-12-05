import { SeyfCryptoError, bytesToUuid, fingerprint, fromB64, uuidToBytes, verifyKeyRecord, type Bytes, type IdentityKeys } from './index.js';
import { bytesEqual, concat, fromUtf8, manifestSigningInput, readU64be, u64be, utf8 } from './internal.js';
import { na } from './sodium.js';

export const LABEL_RECEIPT = 'seyf/v1/receipt\n';
export const RECEIPT_LEN = 16 + 16 + 16 + 64 + 32 + 8;
export const RECEIPT_SIG_LEN = 64;

export interface Receipt {
  transferId: string;
  recipientId: string;
  manifestHash: Bytes;
  edPk: Bytes;
  openedAt: Date;
}

const fail = (message: string): never => {
  throw new SeyfCryptoError('BAD_RECEIPT', message);
};

export function manifestHash(manifestBytes: Bytes): Bytes {
  if (!(manifestBytes instanceof Uint8Array) || manifestBytes.length === 0) throw new SeyfCryptoError('BAD_INPUT', 'manifest bytes required');
  return na().crypto_hash(manifestBytes);
}

export function signReceipt(
  keys: Pick<IdentityKeys, 'userId' | 'edPk' | 'edSk'>,
  transferId: string,
  manifestBytes: Bytes,
  openedAt: Date,
): { receipt: Bytes; sig: Bytes } {
  const ms = openedAt.getTime();
  if (!Number.isSafeInteger(ms) || ms < 0) throw new SeyfCryptoError('BAD_INPUT', 'openedAt must be a valid time');
  if (!(keys.edPk instanceof Uint8Array) || keys.edPk.length !== 32) throw new SeyfCryptoError('BAD_INPUT', 'edPk must be 32 bytes');
  const receipt = concat(
    utf8(LABEL_RECEIPT),
    uuidToBytes(transferId),
    uuidToBytes(keys.userId),
    manifestHash(manifestBytes),
    keys.edPk,
    u64be(BigInt(ms)),
  );
  return { receipt, sig: na().crypto_sign_detached(receipt, keys.edSk) };
}

export function parseReceipt(receipt: Bytes): Receipt {
  if (!(receipt instanceof Uint8Array) || receipt.length !== RECEIPT_LEN) fail('receipt has the wrong length');
  const label = utf8(LABEL_RECEIPT);
  if (!bytesEqual(receipt.subarray(0, 16), label)) fail('receipt label mismatch');
  return {
    transferId: bytesToUuid(receipt.slice(16, 32)),
    recipientId: bytesToUuid(receipt.slice(32, 48)),
    manifestHash: receipt.slice(48, 112),
    edPk: receipt.slice(112, 144),
    openedAt: new Date(Number(readU64be(receipt, 144))),
  };
}

export interface SentReceiptInput {
  transferId: string;
  recipientId: string;
  senderEdPk: Bytes;
  manifestBytes: Bytes;
  manifestSig: Bytes;
  recipientKeyRecord: Bytes;
  recipientKrSig: Bytes;
  receipt: Bytes;
  sig: Bytes;
}

export function verifySentReceipt(input: SentReceiptInput): Receipt {
  const s = na();
  if (!s.crypto_sign_verify_detached(input.manifestSig, manifestSigningInput(input.manifestBytes), input.senderEdPk)) {
    throw new SeyfCryptoError('BAD_SIGNATURE', 'the manifest is not signed by this sender');
  }
  let m: unknown;
  try {
    m = JSON.parse(fromUtf8(input.manifestBytes));
  } catch {
    throw new SeyfCryptoError('BAD_INPUT', 'manifest is not valid JSON');
  }
  const manifest = m as { transfer_id?: unknown; recipients?: unknown };
  if (manifest.transfer_id !== input.transferId) throw new SeyfCryptoError('WRONG_TRANSFER', 'manifest is for another transfer');
  const entry = Array.isArray(manifest.recipients)
    ? (manifest.recipients as { id?: unknown; x_fp?: unknown }[]).find((r) => r.id === input.recipientId)
    : undefined;
  if (!entry || typeof entry.x_fp !== 'string') throw new SeyfCryptoError('NOT_A_RECIPIENT', 'recipient is not in the manifest');
  const kr = verifyKeyRecord(input.recipientKeyRecord, input.recipientKrSig, input.recipientId);
  if (!bytesEqual(fingerprint(input.recipientId, kr.edPk, kr.xPk), fromB64(entry.x_fp))) {
    throw new SeyfCryptoError('KEY_MISMATCH', 'the recipient key differs from the one the file was sent to');
  }
  return verifyReceipt(input.receipt, input.sig, {
    transferId: input.transferId,
    recipientId: input.recipientId,
    manifestBytes: input.manifestBytes,
    edPk: kr.edPk,
  });
}

export function verifyReceipt(
  receipt: Bytes,
  sig: Bytes,
  expected: { transferId: string; recipientId: string; manifestBytes: Bytes; edPk: Bytes },
): Receipt {
  const r = parseReceipt(receipt);
  if (!(sig instanceof Uint8Array) || sig.length !== RECEIPT_SIG_LEN) fail('receipt signature has the wrong length');
  if (!bytesEqual(r.edPk, expected.edPk)) fail('receipt was signed with another key');
  if (!na().crypto_sign_verify_detached(sig, receipt, expected.edPk)) fail('receipt signature does not verify');
  if (r.transferId !== expected.transferId) fail('receipt is for another transfer');
  if (r.recipientId !== expected.recipientId) fail('receipt is for another recipient');
  if (!bytesEqual(r.manifestHash, manifestHash(expected.manifestBytes))) fail('receipt is for another manifest');
  return r;
}
