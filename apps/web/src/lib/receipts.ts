import type { TransferReceiptsResponse, UserKeyResponse } from '@seyf/contracts';
import { fromB64, SeyfCryptoError, verifySentReceipt, type Bytes } from '@seyf/crypto';
import { api } from './api';

export type ReceiptCheck =
  | { state: 'verified'; openedAt: Date }
  | { state: 'key-changed' }
  | { state: 'invalid'; reason: string };

export interface ReceiptDeps {
  receipts: (transferId: string) => Promise<TransferReceiptsResponse>;
  userKey: (userId: string) => Promise<UserKeyResponse>;
}

const defaults: ReceiptDeps = { receipts: api.receipts, userKey: api.userKey };

export async function checkReceipts(transferId: string, ownEdPk: Bytes, deps: ReceiptDeps = defaults): Promise<Map<string, ReceiptCheck>> {
  const res = await deps.receipts(transferId);
  const manifestBytes = fromB64(res.manifest);
  const manifestSig = fromB64(res.manifestSig);
  const out = new Map<string, ReceiptCheck>();
  for (const r of res.receipts) {
    try {
      const key = await deps.userKey(r.userId);
      const verified = verifySentReceipt({
        transferId,
        recipientId: r.userId,
        senderEdPk: ownEdPk,
        manifestBytes,
        manifestSig,
        recipientKeyRecord: fromB64(key.keyRecord),
        recipientKrSig: fromB64(key.krSig),
        receipt: fromB64(r.receipt),
        sig: fromB64(r.sig),
      });
      out.set(r.userId, { state: 'verified', openedAt: verified.openedAt });
    } catch (e) {
      if (e instanceof SeyfCryptoError && e.code === 'KEY_MISMATCH') out.set(r.userId, { state: 'key-changed' });
      else out.set(r.userId, { state: 'invalid', reason: e instanceof SeyfCryptoError ? e.code : 'UNVERIFIABLE' });
    }
  }
  return out;
}
