import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  AdminDeleteTransferResponse,
  AdminLiveTransfer,
  AdminOverviewResponse,
  AdminUserUsage,
  Label,
  ResetKeysResponse,
} from '@seyf/contracts';
import { AuditService } from '../audit/audit.service.js';
import type { Principal } from '../identity/principal.js';
import { APP_CONFIG, type AppConfig } from '../platform/config.js';
import { Db } from '../platform/db.js';
import { notFound } from '../platform/errors.js';
import { ObjectStore } from '../platform/object-store.js';
import { requireAdmin } from '../policy/policy.js';

const LIST_LIMIT = 200;

@Injectable()
export class AdminService {
  private readonly log = new Logger('Admin');

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly store: ObjectStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Deletes the user's key record and nulls every sealed key addressed to them; audited as KEY_RESET. */
  async resetKeys(p: Principal, userId: string): Promise<ResetKeysResponse> {
    requireAdmin(p);
    const ok = await this.db.tx(async (c) => {
      const d = await c.query('DELETE FROM user_key WHERE user_id = $1 RETURNING user_id', [userId]);
      if (d.rowCount !== 1) return false;
      const n = await c.query('UPDATE recipient SET sealed_key = NULL WHERE user_id = $1 AND sealed_key IS NOT NULL', [
        userId,
      ]);
      await this.audit.append(c, {
        actor: p.userId,
        action: 'KEY_RESET',
        detail: { userId, sealedKeysCleared: n.rowCount ?? 0 },
      });
      return true;
    });
    if (!ok) throw notFound();
    return { userId };
  }

  /** Usage and live transfers: only metadata the server holds anyway (no names, no keys, no content). */
  async overview(p: Principal): Promise<AdminOverviewResponse> {
    requireAdmin(p);
    const totals = await this.db.query<{ users: number; enrolled: number; live: number; used: number }>(
      `SELECT (SELECT count(*) FROM app_user)::int AS users,
              (SELECT count(*) FROM user_key)::int AS enrolled,
              (SELECT count(*) FROM transfer WHERE deleted_at IS NULL)::int AS live,
              (SELECT coalesce(sum(ct_len), 0) FROM transfer WHERE deleted_at IS NULL)::bigint AS used`,
    );
    const users = await this.db.query<{
      id: string;
      email: string;
      display_name: string;
      enrolled: boolean;
      used: number;
      live: number;
    }>(
      `SELECT u.id, u.email, u.display_name, (k.user_id IS NOT NULL) AS enrolled,
              coalesce(sum(t.ct_len), 0)::bigint AS used, count(t.id)::int AS live
         FROM app_user u
         LEFT JOIN user_key k ON k.user_id = u.id
         LEFT JOIN transfer t ON t.owner_id = u.id AND t.deleted_at IS NULL
        GROUP BY u.id, k.user_id
        ORDER BY used DESC, u.email
        LIMIT $1`,
      [LIST_LIMIT],
    );
    const transfers = await this.db.query<{
      id: string;
      owner_id: string;
      owner_email: string;
      label: Label;
      ct_len: number;
      created_at: Date;
      expires_at: Date;
      completed_at: Date | null;
      recipients: number;
      opens_used: number;
    }>(
      `SELECT t.id, t.owner_id, u.email AS owner_email, t.label, t.ct_len, t.created_at, t.expires_at, t.completed_at,
              (SELECT count(*) FROM recipient r WHERE r.transfer_id = t.id)::int AS recipients,
              (SELECT coalesce(sum(r.opens_used), 0) FROM recipient r WHERE r.transfer_id = t.id)::int AS opens_used
         FROM transfer t JOIN app_user u ON u.id = t.owner_id
        WHERE t.deleted_at IS NULL
        ORDER BY t.created_at DESC
        LIMIT $1`,
      [LIST_LIMIT],
    );
    const t = totals.rows[0]!;
    return {
      quotaBytes: this.config.userQuotaBytes,
      totals: { users: t.users, enrolledUsers: t.enrolled, liveTransfers: t.live, usedBytes: t.used },
      users: users.rows.map(
        (u): AdminUserUsage => ({
          userId: u.id,
          email: u.email,
          displayName: u.display_name,
          enrolled: u.enrolled,
          usedBytes: u.used,
          liveTransfers: u.live,
        }),
      ),
      transfers: transfers.rows.map(
        (r): AdminLiveTransfer => ({
          transferId: r.id,
          ownerId: r.owner_id,
          ownerEmail: r.owner_email,
          label: r.label,
          ctLen: r.ct_len,
          createdAt: r.created_at.toISOString(),
          expiresAt: r.expires_at.toISOString(),
          completed: r.completed_at !== null,
          recipients: r.recipients,
          opensUsed: r.opens_used,
        }),
      ),
    };
  }

  /**
   * Deletes a transfer now, the same way the sweep does: marked deleted and every sealed key nulled in
   * one audited transaction, so no further open can succeed. The object is removed after the commit;
   * if that fails the sweep retries it.
   */
  async deleteTransfer(p: Principal, transferId: string): Promise<AdminDeleteTransferResponse> {
    requireAdmin(p);
    const objectKey = await this.db.tx(async (c) => {
      const m = await c.query<{ object_key: string }>(
        'UPDATE transfer SET deleted_at = clock_timestamp() WHERE id = $1 AND deleted_at IS NULL RETURNING object_key',
        [transferId],
      );
      const row = m.rows[0];
      if (!row) return null;
      const n = await c.query('UPDATE recipient SET sealed_key = NULL WHERE transfer_id = $1 AND sealed_key IS NOT NULL', [
        transferId,
      ]);
      await this.audit.append(c, {
        actor: p.userId,
        action: 'TRANSFER_DELETED',
        detail: { transferId, reason: 'ADMIN', sealedKeysCleared: n.rowCount ?? 0 },
      });
      return row.object_key;
    });
    if (!objectKey) throw notFound();
    try {
      await this.store.delete(objectKey);
      await this.db.query('UPDATE transfer SET object_deleted_at = clock_timestamp() WHERE id = $1', [transferId]);
    } catch {
      this.log.warn('object removal after admin delete failed; the sweep will retry');
    }
    return { transferId };
  }
}
