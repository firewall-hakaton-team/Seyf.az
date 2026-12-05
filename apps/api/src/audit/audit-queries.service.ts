import { Injectable } from '@nestjs/common';
import type {
  AuditHeadResponse,
  AuditListResponse,
  AuditVerifyResponse,
  WatermarkLookupResponse,
} from '@seyf/contracts';
import type { Principal } from '../identity/principal.js';
import { Db } from '../platform/db.js';
import { notFound, validation } from '../platform/errors.js';
import { requireAuditor, requireUser } from '../policy/policy.js';
import { WATERMARK_CODE } from '../transfers/watermark.js';
import { AUDIT_LOCK_KEY, AuditService } from './audit.service.js';

const headOut = (h: { seq: number; hash: Buffer } | null) => (h ? { seq: h.seq, hash: h.hash.toString('base64') } : null);

@Injectable()
export class AuditQueriesService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async list(p: Principal, beforeSeq: number | undefined, limit: number | undefined): Promise<AuditListResponse> {
    requireAuditor(p);
    const events = await this.audit.list(beforeSeq, limit ?? 50);
    return { events, head: headOut(await this.audit.head()), people: await this.people(events) };
  }

  /** Directory names for the user ids an auditor sees on this page. The stored log is unchanged. */
  private async people(events: AuditListResponse['events']): Promise<AuditListResponse['people']> {
    const ids = new Set<string>();
    for (const e of events) {
      if (e.actor) ids.add(e.actor);
      for (const k of ['userId', 'recipientId'] as const) {
        const v = e.detail[k];
        if (typeof v === 'string') ids.add(v);
      }
    }
    if (ids.size === 0) return {};
    const r = await this.db.query<{ id: string; email: string; display_name: string }>(
      'SELECT id, email, display_name FROM app_user WHERE id = ANY($1::uuid[])',
      [[...ids]],
    );
    const out: AuditListResponse['people'] = {};
    for (const row of r.rows) out[row.id] = { email: row.email, displayName: row.display_name };
    return out;
  }

  /** Recomputes the whole chain under the audit lock, then records AUDIT_VERIFIED in the same transaction. */
  async verify(p: Principal): Promise<AuditVerifyResponse> {
    requireAuditor(p);
    return this.db.tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock($1)', [AUDIT_LOCK_KEY]);
      const v = await this.audit.verifyChain(c);
      const head = await this.audit.head(c);
      const out: AuditVerifyResponse = { ok: v.broken === null, checked: v.checked, head: headOut(head) };
      if (v.broken) {
        out.brokenAt = v.broken.seq;
        out.reason = v.broken.reason;
      }
      await this.audit.append(c, {
        actor: p.userId,
        action: 'AUDIT_VERIFIED',
        detail: {
          ok: out.ok,
          checked: out.checked,
          headSeq: head?.seq ?? 0,
          brokenAt: out.brokenAt ?? null,
          reason: out.reason ?? null,
        },
      });
      return out;
    });
  }

  async hashAt(p: Principal, seq: number): Promise<AuditHeadResponse> {
    requireUser(p);
    const h = await this.audit.hashAt(seq);
    if (!h) throw notFound();
    return { seq: h.seq, hash: h.hash.toString('base64') };
  }

  async watermark(p: Principal, rawCode: string): Promise<WatermarkLookupResponse> {
    requireAuditor(p);
    const code = rawCode.toUpperCase();
    if (!WATERMARK_CODE.test(code)) throw validation('malformed watermark code');
    const found = await this.db.tx(async (c) => {
      // A code belongs to a member (recipient_id) or to a guest link (guest_link_id), never both.
      const r = await c.query<{ code: string; transfer_id: string; recipient_id: string; email: string; guest: boolean; issued_at: Date }>(
        `SELECT w.code, w.transfer_id, coalesce(w.recipient_id, w.guest_link_id) AS recipient_id,
                coalesce(u.email, g.email) AS email, (w.guest_link_id IS NOT NULL) AS guest, w.issued_at
           FROM watermark_code w
           LEFT JOIN app_user u ON u.id = w.recipient_id
           LEFT JOIN guest_link g ON g.id = w.guest_link_id
          WHERE w.code = $1`,
        [code],
      );
      const row = r.rows[0] ?? null;
      await this.audit.append(c, {
        actor: p.userId,
        action: 'WATERMARK_LOOKUP',
        detail: { code, found: row !== null, transferId: row?.transfer_id ?? null },
      });
      return row;
    });
    if (!found) throw notFound();
    return {
      code: found.code,
      transferId: found.transfer_id,
      recipientId: found.recipient_id,
      recipientEmail: found.email,
      guest: found.guest,
      issuedAt: found.issued_at.toISOString(),
    };
  }
}
