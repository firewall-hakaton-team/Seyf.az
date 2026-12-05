import { Injectable, Logger } from '@nestjs/common';
import type { ApprovalsResponse, Label, OverrideReason, PolicyRule, RejectReason, Verdict } from '@seyf/contracts';
import type { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service.js';
import type { Principal } from '../identity/principal.js';
import { Db } from '../platform/db.js';
import { notFound } from '../platform/errors.js';
import { ObjectStore } from '../platform/object-store.js';
import { canDecideApproval, requireApprover, requireFound, requireUser } from '../policy/policy.js';
import { markTransferDeleted, removeObjectAfterCommit } from './deletion.js';
import { TransferNotifications, type CompletedTransfer } from './notifications.js';

interface PendingRow {
  id: string;
  owner_id: string;
  label: Label;
  ct_len: number;
  verdict: Verdict;
  verdict_rules: PolicyRule[];
  max_opens: number;
  override_reason: OverrideReason | null;
  created_at: Date;
  expires_at: Date;
  completed_at: Date | null;
  deleted_at: Date | null;
  approval_state: string | null;
  owner_email: string;
  owner_display_name: string;
}

const PENDING_SELECT = `
  SELECT t.id, t.owner_id, t.label, t.ct_len, t.verdict, t.verdict_rules, t.override_reason, t.created_at,
         (SELECT max(r.max_opens) FROM recipient r WHERE r.transfer_id = t.id) AS max_opens,
         t.expires_at, t.completed_at, t.deleted_at, t.approval_state,
         u.email AS owner_email, u.display_name AS owner_display_name
    FROM transfer t JOIN app_user u ON u.id = t.owner_id`;

@Injectable()
export class ApprovalsService {
  private readonly log = new Logger('Approvals');

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly store: ObjectStore,
    private readonly notifications: TransferNotifications,
  ) {}

  async pending(p: Principal): Promise<ApprovalsResponse> {
    requireUser(p);
    requireApprover(p);
    const ts = await this.db.query<PendingRow>(
      `${PENDING_SELECT}
        WHERE t.approval_state = 'pending' AND t.completed_at IS NOT NULL AND t.deleted_at IS NULL
          AND t.expires_at > clock_timestamp() AND t.owner_id <> $1
        ORDER BY t.created_at
        LIMIT 200`,
      [p.userId],
    );
    if (ts.rows.length === 0) return [];
    const rs = await this.db.query<{ transfer_id: string; user_id: string; email: string; display_name: string }>(
      `SELECT r.transfer_id, r.user_id, u.email, u.display_name
         FROM recipient r JOIN app_user u ON u.id = r.user_id
        WHERE r.transfer_id = ANY($1::uuid[])
        ORDER BY r.transfer_id, r.position`,
      [ts.rows.map((t) => t.id)],
    );
    return ts.rows.map((t) => ({
      transferId: t.id,
      label: t.label,
      senderId: t.owner_id,
      senderEmail: t.owner_email,
      senderDisplayName: t.owner_display_name,
      createdAt: t.created_at.toISOString(),
      expiresAt: t.expires_at.toISOString(),
      ctLen: t.ct_len,
      maxOpens: t.max_opens,
      verdict: t.verdict,
      verdictRules: t.verdict_rules,
      overrideReason: t.override_reason,
      recipients: rs.rows
        .filter((r) => r.transfer_id === t.id)
        .map((r) => ({ userId: r.user_id, email: r.email, displayName: r.display_name })),
    }));
  }

  async approve(p: Principal, transferId: string): Promise<void> {
    requireUser(p);
    requireApprover(p);
    const t = await this.decidable(p, transferId);
    const done = await this.db.tx(async (c) => {
      if (!(await this.decide(c, p, transferId, 'approved', null))) return false;
      await this.audit.append(c, { actor: p.userId, action: 'APPROVED', detail: { transferId } });
      return true;
    });
    if (!done) throw notFound();
    await this.notifications.transferCompleted(mailFacts(t), t.owner_id);
  }

  async reject(p: Principal, transferId: string, reason: RejectReason): Promise<void> {
    requireUser(p);
    requireApprover(p);
    await this.decidable(p, transferId);
    const objectKey = await this.db.tx(async (c) => {
      if (!(await this.decide(c, p, transferId, 'rejected', reason))) return null;
      await this.audit.append(c, { actor: p.userId, action: 'REJECTED', detail: { transferId, reason } });
      return markTransferDeleted(c, this.audit, { transferId, actor: p.userId, reason: 'REJECTED' });
    });
    if (!objectKey) throw notFound();
    await removeObjectAfterCommit(this.db, this.store, this.log, transferId, objectKey);
  }

  private async decidable(p: Principal, transferId: string): Promise<PendingRow> {
    const r = await this.db.query<PendingRow>(`${PENDING_SELECT} WHERE t.id = $1`, [transferId]);
    const t = r.rows[0];
    requireFound(canDecideApproval(p, t, new Date()));
    return t!;
  }

  private async decide(c: PoolClient, p: Principal, transferId: string, state: 'approved' | 'rejected', reason: RejectReason | null) {
    const u = await c.query(
      `UPDATE transfer SET approval_state = $3, decided_by = $2, decided_at = clock_timestamp(), reject_reason = $4
        WHERE id = $1 AND approval_state = 'pending' AND owner_id <> $2
          AND completed_at IS NOT NULL AND deleted_at IS NULL AND expires_at > clock_timestamp()`,
      [transferId, p.userId, state, reason],
    );
    return u.rowCount === 1;
  }
}

function mailFacts(t: PendingRow): CompletedTransfer {
  return { id: t.id, label: t.label, expiresAt: t.expires_at, senderName: t.owner_display_name, senderEmail: t.owner_email };
}
