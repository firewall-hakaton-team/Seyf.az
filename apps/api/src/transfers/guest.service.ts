/**
 * Guest links (docs/crypto-spec.md section 10): an external recipient without an account opens a transfer
 * with a link secret (in the URL fragment, never sent here) and an access code (read out by another channel).
 *
 * The server holds only the wrapped key and V = SHA3-256("seyf/v1/guest-verifier" ‖ P). The guest sends the
 * proof P; a match releases the wrapped key, which only the holder of the link secret AND the code can open.
 * Five wrong proofs lock the link. Wrong proofs are audited (bounded by the lock); refusals for state
 * (locked, revoked, expired, used up) are not, so an anonymous caller cannot grow the audit log without bound.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { LABEL_RULES, SIZES, type GuestDenialReason, type GuestLanding, type GuestOpenResponse, type Label } from '@seyf/contracts';
import { AuditService } from '../audit/audit.service.js';
import { decodeB64Strict } from '../platform/b64.js';
import { APP_CONFIG, type AppConfig } from '../platform/config.js';
import { Db } from '../platform/db.js';
import { gone, notFound, unprocessable, validation } from '../platform/errors.js';
import { ObjectStore } from '../platform/object-store.js';
import { watermarkCode } from './watermark.js';

const VERIFIER_LABEL = Buffer.from('seyf/v1/guest-verifier', 'utf8');

export function guestVerifier(proof: Buffer): Buffer {
  return createHash('sha3-256').update(VERIFIER_LABEL).update(proof).digest();
}

interface GuestStateRow {
  id: string;
  transfer_id: string;
  email: string;
  wrapped_key: Buffer | null;
  verifier: Buffer;
  max_opens: number;
  opens_used: number;
  failed_attempts: number;
  locked_at: Date | null;
  revoked_at: Date | null;
  completed_at: Date | null;
  deleted_at: Date | null;
  approval_state: string | null;
  expires_at: Date;
  label: Label;
  owner_email: string;
  owner_display_name: string;
  now: Date;
}

const STATE_SQL = `
  SELECT g.id, g.transfer_id, g.email, g.wrapped_key, g.verifier, g.max_opens, g.opens_used, g.failed_attempts,
         g.locked_at, g.revoked_at, t.completed_at, t.deleted_at, t.approval_state, t.expires_at, t.label,
         u.email AS owner_email, u.display_name AS owner_display_name, clock_timestamp() AS now
    FROM guest_link g
    JOIN transfer t ON t.id = g.transfer_id
    JOIN app_user u ON u.id = t.owner_id
   WHERE g.id = $1`;

/** Why a correct code would still not open the link now; null when it would. */
export function guestBlock(g: GuestStateRow): Exclude<GuestDenialReason, 'WRONG_CODE'> | null {
  if (g.locked_at) return 'LOCKED';
  if (g.revoked_at) return 'REVOKED';
  if (!g.completed_at || g.deleted_at || !g.wrapped_key) return 'NOT_AVAILABLE';
  if (g.approval_state !== null && g.approval_state !== 'approved') return 'NOT_AVAILABLE';
  if (g.expires_at.getTime() <= g.now.getTime()) return 'EXPIRED';
  if (g.opens_used >= g.max_opens) return 'EXHAUSTED';
  return null;
}

@Injectable()
export class GuestService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly store: ObjectStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async landing(linkId: string): Promise<GuestLanding> {
    const g = (await this.db.query<GuestStateRow>(STATE_SQL, [linkId])).rows[0];
    if (!g) throw notFound();
    return {
      linkId: g.id,
      transferId: g.transfer_id,
      senderEmail: g.owner_email,
      senderDisplayName: g.owner_display_name,
      label: g.label,
      expiresAt: g.expires_at.toISOString(),
      maxOpens: g.max_opens,
      opensUsed: g.opens_used,
      openable: guestBlock(g) === null,
      locked: g.locked_at !== null,
      attemptsLeft: Math.max(0, SIZES.GUEST_MAX_FAILED_ATTEMPTS - g.failed_attempts),
    };
  }

  async open(linkId: string, proofB64: string): Promise<GuestOpenResponse> {
    const proof = decodeB64Strict(proofB64);
    if (!proof || proof.length !== SIZES.GUEST_PROOF) throw validation('proof must be 32 bytes');

    const out = await this.db.tx(async (c) => {
      const r = await c.query<GuestStateRow>(`${STATE_SQL} FOR UPDATE OF g`, [linkId]);
      const g = r.rows[0];
      if (!g) return { k: 'unknown' as const };
      const block = guestBlock(g);
      if (block) return { k: 'blocked' as const };

      if (!timingSafeEqual(guestVerifier(proof), g.verifier)) {
        const attempts = g.failed_attempts + 1;
        const lock = attempts >= SIZES.GUEST_MAX_FAILED_ATTEMPTS;
        await c.query(
          `UPDATE guest_link SET failed_attempts = $2, locked_at = CASE WHEN $3 THEN clock_timestamp() ELSE locked_at END WHERE id = $1`,
          [linkId, attempts, lock],
        );
        await this.audit.append(c, {
          actor: null,
          action: 'GUEST_OPEN_DENIED',
          detail: { transferId: g.transfer_id, linkId, reason: lock ? 'LOCKED' : 'WRONG_CODE', attempts },
        });
        return { k: 'wrong' as const, left: SIZES.GUEST_MAX_FAILED_ATTEMPTS - attempts };
      }

      // The same conditions as the check above, re-stated in the UPDATE so the row cannot change in between.
      const u = await c.query<{ opens_used: number; manifest: Buffer; manifest_sig: Buffer; meta_ct: Buffer; object_key: string }>(
        `UPDATE guest_link g SET opens_used = g.opens_used + 1, last_open_at = clock_timestamp()
           FROM transfer t
          WHERE g.transfer_id = t.id AND g.id = $1
            AND t.completed_at IS NOT NULL AND t.deleted_at IS NULL AND t.expires_at > clock_timestamp()
            AND (t.approval_state IS NULL OR t.approval_state = 'approved')
            AND g.revoked_at IS NULL AND g.locked_at IS NULL AND g.wrapped_key IS NOT NULL AND g.opens_used < g.max_opens
        RETURNING g.opens_used, t.manifest, t.manifest_sig, t.meta_ct, t.object_key`,
        [linkId],
      );
      const row = u.rows[0];
      if (!row) return { k: 'blocked' as const };
      const code = watermarkCode(this.config.watermarkKey, g.transfer_id, linkId, row.opens_used);
      await c.query(`INSERT INTO watermark_code (code, transfer_id, guest_link_id, open_seq) VALUES ($1, $2, $3, $4)`, [
        code,
        g.transfer_id,
        linkId,
        row.opens_used,
      ]);
      const downloadUrl = await this.store.presignGet(row.object_key);
      await this.audit.append(c, {
        actor: null,
        action: 'GUEST_OPEN_GRANTED',
        detail: { transferId: g.transfer_id, linkId, openSeq: row.opens_used, watermarkCode: code },
      });
      const response: GuestOpenResponse = {
        transferId: g.transfer_id,
        manifest: row.manifest.toString('base64'),
        manifestSig: row.manifest_sig.toString('base64'),
        metaCt: row.meta_ct.toString('base64'),
        wrappedKey: g.wrapped_key!.toString('base64'),
        downloadUrl,
        watermarkCode: code,
        watermarkRequired: LABEL_RULES[g.label].watermark,
        guestEmail: g.email,
      };
      return { k: 'ok' as const, response };
    });

    switch (out.k) {
      case 'unknown':
        throw notFound();
      case 'blocked':
        throw gone();
      case 'wrong':
        throw unprocessable(out.left > 0 ? `wrong access code; ${out.left} attempt(s) left` : 'wrong access code; the link is now locked');
      case 'ok':
        return out.response;
    }
  }
}
