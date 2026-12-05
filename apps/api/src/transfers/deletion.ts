import type { Logger } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { AuditService } from '../audit/audit.service.js';
import type { Db } from '../platform/db.js';
import type { ObjectStore } from '../platform/object-store.js';

export type ManualDeletionReason = 'ADMIN' | 'OWNER' | 'REJECTED';

/**
 * Marks a live transfer deleted and nulls every sealed key in the caller's transaction, audited as
 * TRANSFER_DELETED. With ownerId set, only that owner's transfer matches. Returns the object key,
 * or null when nothing matched (unknown, not owned, or already deleted).
 */
export async function markTransferDeleted(
  c: PoolClient,
  audit: AuditService,
  input: { transferId: string; actor: string; reason: ManualDeletionReason; ownerId?: string },
): Promise<string | null> {
  const m = await c.query<{ object_key: string }>(
    `UPDATE transfer SET deleted_at = clock_timestamp()
      WHERE id = $1 AND deleted_at IS NULL AND ($2::uuid IS NULL OR owner_id = $2)
      RETURNING object_key`,
    [input.transferId, input.ownerId ?? null],
  );
  const row = m.rows[0];
  if (!row) return null;
  const n = await c.query('UPDATE recipient SET sealed_key = NULL WHERE transfer_id = $1 AND sealed_key IS NOT NULL', [
    input.transferId,
  ]);
  await c.query('UPDATE guest_link SET wrapped_key = NULL WHERE transfer_id = $1 AND wrapped_key IS NOT NULL', [input.transferId]);
  await audit.append(c, {
    actor: input.actor,
    action: 'TRANSFER_DELETED',
    detail: { transferId: input.transferId, reason: input.reason, sealedKeysCleared: n.rowCount ?? 0 },
  });
  return row.object_key;
}

/** After the commit: remove the ciphertext. A failure is left to the sweep, which retries. */
export async function removeObjectAfterCommit(
  db: Db,
  store: ObjectStore,
  log: Logger,
  transferId: string,
  objectKey: string,
): Promise<void> {
  try {
    await store.delete(objectKey);
    await db.query('UPDATE transfer SET object_deleted_at = clock_timestamp() WHERE id = $1', [transferId]);
  } catch {
    log.warn('object removal after delete failed; the sweep will retry');
  }
}
