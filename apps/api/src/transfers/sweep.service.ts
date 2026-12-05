import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { APP_CONFIG, type AppConfig } from '../platform/config.js';
import { Db } from '../platform/db.js';
import { ObjectStore } from '../platform/object-store.js';

/** A transfer whose every recipient is spent is deleted this long after its last open. */
export const LAST_OPEN_GRACE_MINUTES = 15;
/** An upload that never completed is deleted after this long. */
export const INCOMPLETE_MAX_MINUTES = 60;

export type DeletionReason = 'EXPIRED' | 'SPENT' | 'INCOMPLETE';

/**
 * The predicate is evaluated inside the UPDATE, so a candidate that changed after it was listed
 * is skipped. Deletion never happens inside the open transaction.
 */
const MARK_DELETED_SQL = `
WITH cand AS (
  SELECT t.id,
         CASE
           WHEN t.completed_at IS NULL AND t.created_at < clock_timestamp() - make_interval(mins => $2) THEN 'INCOMPLETE'
           WHEN t.expires_at <= clock_timestamp() THEN 'EXPIRED'
           WHEN t.completed_at IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM recipient r
                             WHERE r.transfer_id = t.id AND r.revoked_at IS NULL
                               AND r.sealed_key IS NOT NULL AND r.opens_used < r.max_opens)
            AND COALESCE((SELECT max(r.last_open_at) FROM recipient r WHERE r.transfer_id = t.id), '-infinity'::timestamptz)
                < clock_timestamp() - make_interval(mins => $3)
           THEN 'SPENT'
         END AS reason
    FROM transfer t
   WHERE t.id = $1 AND t.deleted_at IS NULL
)
UPDATE transfer t SET deleted_at = clock_timestamp()
  FROM cand
 WHERE t.id = cand.id AND cand.reason IS NOT NULL
RETURNING t.id, t.object_key, cand.reason`;

const CANDIDATES_SQL = `
SELECT t.id FROM transfer t
 WHERE t.deleted_at IS NULL
   AND (   t.expires_at <= clock_timestamp()
        OR (t.completed_at IS NULL AND t.created_at < clock_timestamp() - make_interval(mins => $1))
        OR (t.completed_at IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM recipient r
                             WHERE r.transfer_id = t.id AND r.revoked_at IS NULL
                               AND r.sealed_key IS NOT NULL AND r.opens_used < r.max_opens)
            AND COALESCE((SELECT max(r.last_open_at) FROM recipient r WHERE r.transfer_id = t.id), '-infinity'::timestamptz)
                < clock_timestamp() - make_interval(mins => $2)))
 ORDER BY t.expires_at
 LIMIT $3`;

export interface SweepResult {
  deleted: { transferId: string; reason: DeletionReason }[];
  objectsRemoved: number;
}

@Injectable()
export class SweepService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Sweep');
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly store: ObjectStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap() {
    if (this.config.sweepIntervalMs > 0) {
      this.timer = setInterval(() => void this.tick(), this.config.sweepIntervalMs);
      this.timer.unref();
    }
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const r = await this.sweep();
      if (r.deleted.length || r.objectsRemoved) {
        this.log.log(`swept ${r.deleted.length} transfers, removed ${r.objectsRemoved} objects`);
      }
    } catch (e) {
      this.log.error(`sweep failed (${(e as Error)?.name ?? 'Error'})`);
    } finally {
      this.running = false;
    }
  }

  /** One pass. Exported for tests and for an operator run. */
  async sweep(batch = 100): Promise<SweepResult> {
    const deleted: SweepResult['deleted'] = [];
    const cands = await this.db.query<{ id: string }>(CANDIDATES_SQL, [
      INCOMPLETE_MAX_MINUTES,
      LAST_OPEN_GRACE_MINUTES,
      batch,
    ]);
    for (const { id } of cands.rows) {
      const done = await this.db.tx(async (c) => {
        const m = await c.query<{ id: string; object_key: string; reason: DeletionReason }>(MARK_DELETED_SQL, [
          id,
          INCOMPLETE_MAX_MINUTES,
          LAST_OPEN_GRACE_MINUTES,
        ]);
        const row = m.rows[0];
        if (!row) return null;
        const n = await c.query('UPDATE recipient SET sealed_key = NULL WHERE transfer_id = $1 AND sealed_key IS NOT NULL', [
          id,
        ]);
        await c.query('UPDATE guest_link SET wrapped_key = NULL WHERE transfer_id = $1 AND wrapped_key IS NOT NULL', [id]);
        await this.audit.append(c, {
          actor: null,
          action: 'TRANSFER_DELETED',
          detail: { transferId: id, reason: row.reason, sealedKeysCleared: n.rowCount ?? 0 },
        });
        return row;
      });
      if (done) deleted.push({ transferId: done.id, reason: done.reason });
    }
    const objectsRemoved = await this.removeObjects(batch);
    return { deleted, objectsRemoved };
  }

  /** Objects are removed after the database commit; a failure is retried on the next pass. */
  private async removeObjects(batch: number): Promise<number> {
    const r = await this.db.query<{ id: string; object_key: string }>(
      `SELECT id, object_key FROM transfer WHERE deleted_at IS NOT NULL AND object_deleted_at IS NULL LIMIT $1`,
      [batch],
    );
    let n = 0;
    for (const row of r.rows) {
      try {
        await this.store.delete(row.object_key);
        await this.db.query('UPDATE transfer SET object_deleted_at = clock_timestamp() WHERE id = $1', [row.id]);
        n++;
      } catch {
        this.log.warn('object removal failed; will retry');
      }
    }
    return n;
  }
}
