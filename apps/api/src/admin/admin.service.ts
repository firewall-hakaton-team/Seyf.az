import { Injectable } from '@nestjs/common';
import type { ResetKeysResponse } from '@seyf/contracts';
import { AuditService } from '../audit/audit.service.js';
import type { Principal } from '../identity/principal.js';
import { Db } from '../platform/db.js';
import { notFound } from '../platform/errors.js';
import { requireAdmin } from '../policy/policy.js';

@Injectable()
export class AdminService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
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
}
