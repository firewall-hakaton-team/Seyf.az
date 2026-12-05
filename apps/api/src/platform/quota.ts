import type { Queryable } from './db.js';

export const QUOTA_LOCK_CLASS = 4242002;

export async function lockUserQuota(c: Queryable, userId: string): Promise<void> {
  await c.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [QUOTA_LOCK_CLASS, userId]);
}

export async function usedQuotaBytes(c: Queryable, userId: string): Promise<number> {
  const r = await c.query<{ used: string }>(
    `SELECT ((SELECT coalesce(sum(ct_len), 0) FROM transfer WHERE owner_id = $1 AND deleted_at IS NULL)
           + (SELECT coalesce(sum(size), 0) FROM drive_file WHERE owner_id = $1))::text AS used`,
    [userId],
  );
  return Number(r.rows[0]!.used);
}
