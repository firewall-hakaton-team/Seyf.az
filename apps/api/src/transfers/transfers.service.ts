import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  LABEL_RULES,
  SIZES,
  type ApprovalState,
  type CompleteTransferResponse,
  type CreateTransferResponse,
  type DownloadUrlResponse,
  type InboxResponse,
  type Label,
  type OpenTransferResponse,
  type RejectReason,
  type SentGuest,
  type SentRecipient,
  type SentResponse,
  type TransferLanding,
  type TransferReceiptsResponse,
  type UploadTarget,
  type UploadUrlResponse,
  type Verdict,
} from '@seyf/contracts';
import type { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service.js';
import type { Principal } from '../identity/principal.js';
import { parseKeyRecord } from '../keys/key-record.js';
import { decodeB64Strict } from '../platform/b64.js';
import { APP_CONFIG, type AppConfig } from '../platform/config.js';
import { Db } from '../platform/db.js';
import { ed25519Verify } from '../platform/ed25519.js';
import { conflict, gone, notFound, tooManyRequests, unprocessable, validation } from '../platform/errors.js';
import { ObjectStore } from '../platform/object-store.js';
import { lockUserQuota, usedQuotaBytes } from '../platform/quota.js';
import {
  canRevoke,
  checkCreateTransfer,
  checkManifestMatchesBody,
  isNamedRecipient,
  isOpenable,
  isOwner,
  landingRole,
  openDenialReason,
  requireFound,
  requireUser,
  type OpenFacts,
} from '../policy/policy.js';
import { markTransferDeleted, removeObjectAfterCommit } from './deletion.js';
import { MANIFEST_SIG_LABEL, parseManifest } from './manifest.js';
import { TransferNotifications } from './notifications.js';
import { RECEIPT_CLOCK_SKEW_MS, manifestHash, parseReceipt } from './receipt.js';
import type { ClientEventDto, CreateTransferDto, SubmitReceiptDto } from './transfers.dto.js';
import { watermarkCode } from './watermark.js';

/** The one statement that releases a key (plan section 4, "The atomic open"), plus two narrowing
 *  conditions: a transfer swept by the deletion job and a sealed key nulled by revoke/reset never open. */
export const OPEN_SQL = `
UPDATE recipient r
   SET opens_used = r.opens_used + 1,
       last_open_at = clock_timestamp()
  FROM transfer t
 WHERE r.transfer_id = t.id
   AND t.id        = $1
   AND r.user_id   = $2
   AND t.completed_at IS NOT NULL
   AND t.deleted_at   IS NULL
   AND (t.approval_state IS NULL OR t.approval_state = 'approved')
   AND r.revoked_at   IS NULL
   AND r.sealed_key   IS NOT NULL
   AND t.expires_at   IS NOT NULL
   AND t.expires_at   > clock_timestamp()
   AND r.opens_used   < r.max_opens
RETURNING r.id, r.sealed_key, r.opens_used, t.manifest, t.manifest_sig, t.meta_ct, t.object_key, t.label, t.receipt_requested`;

/** Re-download window after the caller's own last open. */
export const DOWNLOAD_WINDOW_MINUTES = 10;

/** Advisory-lock class for per-user quota reservation (two-key space, apart from the audit lock). */
export { QUOTA_LOCK_CLASS } from '../platform/quota.js';

/** Failed opens a user may make in the window before every open is refused with 429.
 *  Only failures count, so normal use never locks anyone out and a success says nothing. */
export const OPEN_FAILURE_LIMIT = 20;
export const OPEN_FAILURE_WINDOW_MINUTES = 5;

interface TransferRow {
  id: string;
  owner_id: string;
  object_key: string;
  ct_len: number;
  label: Label;
  verdict: Verdict;
  created_at: Date;
  expires_at: Date;
  completed_at: Date | null;
  deleted_at: Date | null;
  receipt_requested: boolean;
  approval_state: ApprovalState | null;
  decided_at: Date | null;
  reject_reason: RejectReason | null;
  owner_email: string;
  owner_display_name: string;
  request_id: string | null;
  external_email: string | null;
  sender_ed_pk: Buffer | null;
  sender_tag: Buffer | null;
}

interface RecipientRow {
  transfer_id: string;
  user_id: string;
  email: string;
  display_name: string;
  max_opens: number;
  opens_used: number;
  last_open_at: Date | null;
  revoked_at: Date | null;
  has_key: boolean;
  receipt_signed: boolean;
}

interface GuestRow {
  id: string;
  transfer_id: string;
  email: string;
  max_opens: number;
  opens_used: number;
  last_open_at: Date | null;
  revoked_at: Date | null;
  locked_at: Date | null;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function sentGuest(g: GuestRow): SentGuest {
  return {
    linkId: g.id,
    email: g.email,
    maxOpens: g.max_opens,
    opensUsed: g.opens_used,
    lastOpenAt: iso(g.last_open_at),
    revokedAt: iso(g.revoked_at),
    lockedAt: iso(g.locked_at),
  };
}

const GUEST_SELECT = `
  SELECT g.id, g.transfer_id, g.email, g.max_opens, g.opens_used, g.last_open_at, g.revoked_at, g.locked_at
    FROM guest_link g`;

const uploadTarget = (url: string): UploadTarget => ({
  url,
  method: 'PUT',
  headers: { 'content-type': 'application/octet-stream', 'if-none-match': '*' },
});

function sentRecipient(r: RecipientRow): SentRecipient {
  return {
    userId: r.user_id,
    email: r.email,
    displayName: r.display_name,
    maxOpens: r.max_opens,
    opensUsed: r.opens_used,
    lastOpenAt: iso(r.last_open_at),
    revokedAt: iso(r.revoked_at),
    receiptSigned: r.receipt_signed,
  };
}

const TRANSFER_SELECT = `
  SELECT t.id, t.owner_id, t.object_key, t.ct_len, t.label, t.verdict, t.created_at, t.expires_at,
         t.completed_at, t.deleted_at, t.receipt_requested, t.approval_state, t.decided_at, t.reject_reason,
         u.email AS owner_email, u.display_name AS owner_display_name,
         t.request_id, t.external_email, t.sender_ed_pk, t.sender_tag
    FROM transfer t JOIN app_user u ON u.id = t.owner_id`;

const RECIPIENT_SELECT = `
  SELECT r.transfer_id, r.user_id, u.email, u.display_name, r.max_opens, r.opens_used,
         r.last_open_at, r.revoked_at, (r.sealed_key IS NOT NULL) AS has_key,
         (rc.transfer_id IS NOT NULL) AS receipt_signed
    FROM recipient r JOIN app_user u ON u.id = r.user_id
    LEFT JOIN receipt rc ON rc.transfer_id = r.transfer_id AND rc.user_id = r.user_id`;

@Injectable()
export class TransfersService {
  private readonly log = new Logger('Transfers');

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly store: ObjectStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly notifications: TransferNotifications,
  ) {}

  /* ------------------------------ create ------------------------------ */

  async create(p: Principal, body: CreateTransferDto): Promise<CreateTransferResponse> {
    requireUser(p);
    const recipientIds = body.recipients.map((r) => r.userId);
    const guests = body.guests ?? [];
    const expiresAt = new Date(body.expiresAt);
    const decision = checkCreateTransfer(
      {
        callerId: p.userId,
        transferId: body.transferId,
        label: body.label,
        expiresAt,
        maxOpens: body.maxOpens,
        ctLen: body.ctLen,
        verdict: body.verdict,
        verdictRules: body.verdictRules,
        override: body.override,
        recipientIds,
        guestEmails: guests.map((g) => g.email),
      },
      new Date(),
    );

    const manifest = decodeB64Strict(body.manifest);
    if (!manifest || manifest.length > SIZES.MANIFEST_MAX) throw validation('manifest must be standard base64, at most 16 KiB');
    const manifestSig = decodeB64Strict(body.manifestSig);
    if (!manifestSig || manifestSig.length !== SIZES.SIGNATURE) throw validation('manifestSig must be 64 bytes');
    const metaCt = decodeB64Strict(body.metaCt);
    if (!metaCt || metaCt.length < 40 || metaCt.length > SIZES.META_CT_MAX) throw validation('metaCt length out of range');
    const sealed = body.recipients.map((r) => decodeB64Strict(r.sealedKey));
    if (sealed.some((s) => !s || s.length !== SIZES.SEALED_KEY)) throw validation('sealedKey must be 113 bytes');
    const wrapped = guests.map((g) => decodeB64Strict(g.wrappedKey));
    if (wrapped.some((w) => !w || w.length !== SIZES.GUEST_WRAPPED_KEY)) throw validation('wrappedKey must be 153 bytes');
    const verifiers = guests.map((g) => decodeB64Strict(g.verifier));
    if (verifiers.some((v) => !v || v.length !== SIZES.GUEST_VERIFIER)) throw validation('verifier must be 32 bytes');
    if (new Set(guests.map((g) => g.linkId)).size !== guests.length) throw validation('duplicate guest link id');

    const parsed = parseManifest(manifest);
    checkManifestMatchesBody(parsed, {
      callerId: p.userId,
      transferId: body.transferId,
      label: body.label,
      expiresAt: body.expiresAt,
      maxOpens: body.maxOpens,
      ctLen: body.ctLen,
      recipientIds,
    });

    const objectKey = randomUUID();
    const result = await this.db.tx(async (c) => {
      // The sender must be enrolled and the manifest must be signed by the sender's registered key.
      const sk = await c.query<{ key_record: Buffer }>('SELECT key_record FROM user_key WHERE user_id = $1', [p.userId]);
      const senderKr = sk.rows[0] ? parseKeyRecord(sk.rows[0].key_record) : null;
      if (!senderKr) throw unprocessable('sender has no registered keys');
      if (!senderKr.edPk.equals(decodeB64Strict(parsed.sender.ed_pk) ?? Buffer.alloc(0))) {
        throw validation('manifest sender key does not match the registered key');
      }
      if (!ed25519Verify(senderKr.edPk, Buffer.concat([MANIFEST_SIG_LABEL, manifest]), manifestSig)) {
        throw validation('manifest signature does not verify');
      }

      // Every recipient must already have keys. The server never creates keys.
      const rk = await c.query<{ user_id: string }>('SELECT user_id FROM user_key WHERE user_id = ANY($1::uuid[])', [
        recipientIds,
      ]);
      if (rk.rows.length !== recipientIds.length) throw unprocessable('every recipient must have registered keys');

      // Quota is reserved now, from the declared size, so parallel creates cannot overshoot it:
      // the per-user lock serialises them and the sum includes every live transfer, finished or not.
      await lockUserQuota(c, p.userId);
      if ((await usedQuotaBytes(c, p.userId)) + body.ctLen > this.config.userQuotaBytes) {
        throw unprocessable('storage quota exceeded');
      }

      const ins = await c.query(
        `INSERT INTO transfer (id, owner_id, object_key, manifest, manifest_sig, meta_ct, ct_len, label, verdict,
                               verdict_rules, override_reason, expires_at, receipt_requested, approval_state)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text[], $11, $12, $13, $14)
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [
          body.transferId,
          p.userId,
          objectKey,
          manifest,
          manifestSig,
          metaCt,
          body.ctLen,
          body.label,
          body.verdict,
          body.verdictRules,
          decision.overrideUsed ? body.override!.reason : null,
          expiresAt,
          body.requestReceipt === true || LABEL_RULES[body.label].receiptRequired,
          LABEL_RULES[body.label].requiresApproval ? 'pending' : null,
        ],
      );
      if (ins.rowCount !== 1) return { conflict: true as const };

      await c.query(
        `INSERT INTO recipient (transfer_id, user_id, position, sealed_key, max_opens)
         SELECT $1, u.user_id, u.pos - 1, u.sealed_key, $4
           FROM unnest($2::uuid[], $3::bytea[]) WITH ORDINALITY AS u(user_id, sealed_key, pos)`,
        [body.transferId, recipientIds, sealed, body.maxOpens],
      );
      if (guests.length > 0) {
        const g = await c.query(
          `INSERT INTO guest_link (id, transfer_id, position, email, wrapped_key, verifier, max_opens)
           SELECT u.link_id, $1, u.pos - 1, u.email, u.wrapped_key, u.verifier, $6
             FROM unnest($2::uuid[], $3::text[], $4::bytea[], $5::bytea[]) WITH ORDINALITY AS u(link_id, email, wrapped_key, verifier, pos)
           ON CONFLICT (id) DO NOTHING`,
          [body.transferId, guests.map((x) => x.linkId), guests.map((x) => x.email), wrapped, verifiers, body.maxOpens],
        );
        if (g.rowCount !== guests.length) throw conflict('guest link id already exists');
      }

      const url = await this.store.presignPut(objectKey, body.ctLen);

      if (decision.overrideUsed) {
        await this.audit.append(c, {
          actor: p.userId,
          action: 'POLICY_OVERRIDE',
          detail: {
            transferId: body.transferId,
            label: body.label,
            reason: body.override!.reason,
            verdict: body.verdict,
            rules: body.verdictRules.join(','),
          },
        });
      }
      await this.audit.append(c, {
        actor: p.userId,
        action: 'TRANSFER_CREATED',
        detail: {
          transferId: body.transferId,
          label: body.label,
          verdict: body.verdict,
          recipients: recipientIds.length,
          guests: guests.length,
          maxOpens: body.maxOpens,
        },
      });
      return { conflict: false as const, url };
    });
    if (result.conflict) throw conflict('transfer id already exists');

    return { transferId: body.transferId, upload: uploadTarget(result.url) };
  }

  /* ------------------------------ upload retry ------------------------------ */

  /**
   * A fresh PUT target for a transfer whose upload failed. The PUT is write-once, so a retry can
   * never overwrite stored ciphertext: once the object exists the client must call /complete instead.
   */
  async uploadUrl(p: Principal, transferId: string): Promise<UploadUrlResponse> {
    requireUser(p);
    const t = await this.loadTransfer(this.db, transferId);
    requireFound(isOwner(p, t) && !t!.request_id); // a request upload is finished by its uploader only
    if (t!.deleted_at) throw notFound();
    if (t!.completed_at) throw conflict('transfer already completed');
    if (await this.store.head(t!.object_key)) throw conflict('object already stored; complete the transfer');
    return { upload: uploadTarget(await this.store.presignPut(t!.object_key, t!.ct_len)) };
  }

  /* ------------------------------ complete ------------------------------ */

  async complete(p: Principal, transferId: string): Promise<CompleteTransferResponse> {
    requireUser(p);
    const t = await this.loadTransfer(this.db, transferId);
    requireFound(isOwner(p, t) && !t!.request_id); // a request upload is finished by its uploader only
    if (t!.deleted_at) throw notFound();
    if (t!.completed_at) throw conflict('transfer already completed');

    const head = await this.store.head(t!.object_key);
    if (!head) throw validation('object not uploaded');
    if (head.size !== t!.ct_len) {
      await this.store.delete(t!.object_key);
      throw validation('object size does not equal ctLen');
    }

    const completedAt = await this.db.tx(async (c) => {
      const r = await c.query<{ completed_at: Date }>(
        `UPDATE transfer SET completed_at = clock_timestamp(), etag = $3
          WHERE id = $1 AND owner_id = $2 AND completed_at IS NULL AND deleted_at IS NULL
          RETURNING completed_at`,
        [transferId, p.userId, head.etag],
      );
      const row = r.rows[0];
      if (!row) return null;
      await this.audit.append(c, {
        actor: p.userId,
        action: 'TRANSFER_COMPLETED',
        detail: { transferId, ctLen: t!.ct_len },
      });
      if (t!.approval_state === 'pending') {
        await this.audit.append(c, {
          actor: p.userId,
          action: 'APPROVAL_REQUESTED',
          detail: { transferId, label: t!.label },
        });
      }
      return row.completed_at;
    });
    if (!completedAt) throw conflict('transfer already completed');
    const mail = { id: transferId, label: t!.label, expiresAt: t!.expires_at, senderName: t!.owner_display_name, senderEmail: t!.owner_email };
    if (t!.approval_state === 'pending') await this.notifications.approvalRequested(mail, p.userId);
    else await this.notifications.transferCompleted(mail, p.userId);
    return { transferId, completedAt: completedAt.toISOString() };
  }

  /* ------------------------------ open ------------------------------ */

  async open(p: Principal, transferId: string): Promise<OpenTransferResponse> {
    requireUser(p);
    // Read-only check before anything changes: a locked-out caller leaves no trace and consumes nothing.
    const failures = await this.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_event
        WHERE action = 'OPEN_DENIED' AND actor = $1
          AND ts > clock_timestamp() - make_interval(mins => $2)`,
      [p.userId, OPEN_FAILURE_WINDOW_MINUTES],
    );
    if (failures.rows[0]!.n >= OPEN_FAILURE_LIMIT) throw tooManyRequests();

    const out = await this.db.tx(async (c) => {
      const r = await c.query<{
        id: string;
        sealed_key: Buffer;
        opens_used: number;
        manifest: Buffer;
        manifest_sig: Buffer;
        meta_ct: Buffer;
        object_key: string;
        label: Label;
        receipt_requested: boolean;
      }>(OPEN_SQL, [transferId, p.userId]);
      const row = r.rows[0];
      if (r.rowCount === 1 && row) {
        const code = watermarkCode(this.config.watermarkKey, transferId, p.userId, row.opens_used);
        await c.query(
          `INSERT INTO watermark_code (code, transfer_id, recipient_id, open_seq) VALUES ($1, $2, $3, $4)`,
          [code, transferId, p.userId, row.opens_used],
        );
        const downloadUrl = await this.store.presignGet(row.object_key);
        await this.audit.append(c, {
          actor: p.userId,
          action: 'OPEN_GRANTED',
          detail: { transferId, recipientId: p.userId, openSeq: row.opens_used, watermarkCode: code },
        });
        const response: OpenTransferResponse = {
          transferId,
          manifest: row.manifest.toString('base64'),
          manifestSig: row.manifest_sig.toString('base64'),
          metaCt: row.meta_ct.toString('base64'),
          sealedKey: row.sealed_key.toString('base64'),
          downloadUrl,
          watermarkCode: code,
          watermarkRequired: LABEL_RULES[row.label].watermark,
          receiptRequested: row.receipt_requested,
        };
        return response;
      }
      const reason = openDenialReason(await this.openFacts(c, transferId, p.userId));
      await this.audit.append(c, { actor: p.userId, action: 'OPEN_DENIED', detail: { transferId, reason } });
      return null;
    });
    if (!out) throw gone();
    return out;
  }

  private async openFacts(c: PoolClient, transferId: string, userId: string): Promise<OpenFacts> {
    const r = await c.query<{
      completed_at: Date | null;
      deleted_at: Date | null;
      approval_state: ApprovalState | null;
      expires_at: Date | null;
      is_recipient: boolean;
      revoked_at: Date | null;
      opens_used: number | null;
      max_opens: number | null;
      has_key: boolean | null;
      now: Date;
    }>(
      `SELECT t.completed_at, t.deleted_at, t.approval_state, t.expires_at, (r.id IS NOT NULL) AS is_recipient, r.revoked_at,
              r.opens_used, r.max_opens, (r.sealed_key IS NOT NULL) AS has_key, clock_timestamp() AS now
         FROM transfer t LEFT JOIN recipient r ON r.transfer_id = t.id AND r.user_id = $2
        WHERE t.id = $1`,
      [transferId, userId],
    );
    const row = r.rows[0];
    if (!row) {
      return {
        transfer_exists: false,
        is_recipient: false,
        completed_at: null,
        deleted_at: null,
        approval_state: null,
        expires_at: null,
        revoked_at: null,
        opens_used: null,
        max_opens: null,
        has_key: null,
        now: new Date(),
      };
    }
    return { transfer_exists: true, ...row };
  }

  /* ------------------------------ download-url ------------------------------ */

  async downloadUrl(p: Principal, transferId: string): Promise<DownloadUrlResponse> {
    requireUser(p);
    const out = await this.db.tx(async (c) => {
      const r = await c.query<{ object_key: string; opens_used: number }>(
        `SELECT t.object_key, r.opens_used
           FROM recipient r JOIN transfer t ON t.id = r.transfer_id
          WHERE t.id = $1 AND r.user_id = $2
            AND t.completed_at IS NOT NULL AND t.deleted_at IS NULL
            AND r.revoked_at IS NULL
            AND r.last_open_at IS NOT NULL
            AND r.last_open_at > clock_timestamp() - make_interval(mins => $3)`,
        [transferId, p.userId, DOWNLOAD_WINDOW_MINUTES],
      );
      const row = r.rows[0];
      if (!row) return null;
      const url = await this.store.presignGet(row.object_key);
      await this.audit.append(c, {
        actor: p.userId,
        action: 'DOWNLOAD_URL_ISSUED',
        detail: { transferId, recipientId: p.userId, openSeq: row.opens_used },
      });
      return url;
    });
    if (!out) throw gone();
    return { downloadUrl: out };
  }

  /* ------------------------------ revoke ------------------------------ */

  async revoke(p: Principal, transferId: string, recipientUserId: string): Promise<void> {
    requireUser(p);
    const t = await this.loadTransfer(this.db, transferId);
    const rr = await this.db.query<{ transfer_id: string; user_id: string }>(
      'SELECT transfer_id, user_id FROM recipient WHERE transfer_id = $1 AND user_id = $2',
      [transferId, recipientUserId],
    );
    requireFound(canRevoke(p, t, rr.rows[0]));

    await this.db.tx(async (c) => {
      const u = await c.query(
        `UPDATE recipient r SET revoked_at = clock_timestamp(), sealed_key = NULL
           FROM transfer t
          WHERE r.transfer_id = t.id AND t.id = $1 AND t.owner_id = $2 AND r.user_id = $3 AND r.revoked_at IS NULL`,
        [transferId, p.userId, recipientUserId],
      );
      if (u.rowCount !== 1) return; // already revoked: idempotent, nothing to record
      await this.audit.append(c, {
        actor: p.userId,
        action: 'RECIPIENT_REVOKED',
        detail: { transferId, recipientId: recipientUserId },
      });
    });
  }

  /** The sender ends one guest link: its wrapped key is erased. Not yours or unknown: 404. */
  async revokeGuest(p: Principal, transferId: string, linkId: string): Promise<void> {
    requireUser(p);
    const t = await this.loadTransfer(this.db, transferId);
    requireFound(isOwner(p, t));
    const g = await this.db.query<{ transfer_id: string }>('SELECT transfer_id FROM guest_link WHERE id = $1 AND transfer_id = $2', [
      linkId,
      transferId,
    ]);
    requireFound(g.rows.length === 1);
    await this.db.tx(async (c) => {
      const u = await c.query(
        `UPDATE guest_link g SET revoked_at = clock_timestamp(), wrapped_key = NULL
           FROM transfer t
          WHERE g.transfer_id = t.id AND t.id = $1 AND t.owner_id = $2 AND g.id = $3 AND g.revoked_at IS NULL`,
        [transferId, p.userId, linkId],
      );
      if (u.rowCount !== 1) return;
      await this.audit.append(c, { actor: p.userId, action: 'GUEST_REVOKED', detail: { transferId, linkId } });
    });
  }

  /* ------------------------------ owner delete ------------------------------ */

  /** The sender ends a transfer early: every recipient loses access at once and the quota is freed.
   *  Not yours, unknown or already deleted: 404, uniformly. */
  async remove(p: Principal, transferId: string): Promise<void> {
    requireUser(p);
    const objectKey = await this.db.tx((c) =>
      markTransferDeleted(c, this.audit, { transferId, actor: p.userId, reason: 'OWNER', ownerId: p.userId }),
    );
    if (!objectKey) throw notFound();
    await removeObjectAfterCommit(this.db, this.store, this.log, transferId, objectKey);
  }

  /* ------------------------------ signed receipts ------------------------------ */

  async submitReceipt(p: Principal, transferId: string, body: SubmitReceiptDto): Promise<void> {
    requireUser(p);
    const receipt = decodeB64Strict(body.receipt);
    if (!receipt || receipt.length !== SIZES.RECEIPT) throw validation('receipt must be 152 bytes');
    const sig = decodeB64Strict(body.sig);
    if (!sig || sig.length !== SIZES.SIGNATURE) throw validation('sig must be 64 bytes');
    const parsed = parseReceipt(receipt);
    if (!parsed) throw validation('receipt is malformed');

    const t = await this.loadTransfer(this.db, transferId);
    const rr = await this.db.query<{ transfer_id: string; user_id: string }>(
      'SELECT transfer_id, user_id FROM recipient WHERE transfer_id = $1 AND user_id = $2',
      [transferId, p.userId],
    );
    requireFound(isNamedRecipient(p, t, rr.rows[0]));
    if (parsed.transferId !== transferId || parsed.recipientId !== p.userId) {
      throw validation('receipt is for another transfer or recipient');
    }

    await this.db.tx(async (c) => {
      const r = await c.query<{ opens_used: number; manifest: Buffer; receipt_requested: boolean; created_at: Date; now: Date }>(
        `SELECT r.opens_used, t.manifest, t.receipt_requested, t.created_at, clock_timestamp() AS now
           FROM recipient r JOIN transfer t ON t.id = r.transfer_id
          WHERE r.transfer_id = $1 AND r.user_id = $2
            FOR UPDATE OF r`,
        [transferId, p.userId],
      );
      const row = r.rows[0];
      if (!row) throw notFound();
      if (!row.receipt_requested) throw conflict('no receipt was requested for this transfer');
      if (row.opens_used < 1) throw conflict('the transfer has not been opened');
      if (!manifestHash(row.manifest).equals(parsed.manifestHash)) throw validation('receipt is for another manifest');

      const k = await c.query<{ key_record: Buffer }>('SELECT key_record FROM user_key WHERE user_id = $1', [p.userId]);
      const kr = k.rows[0] ? parseKeyRecord(k.rows[0].key_record) : null;
      if (!kr || !kr.edPk.equals(parsed.edPk)) throw validation('receipt key is not the registered key');
      if (!ed25519Verify(kr.edPk, receipt, sig)) throw validation('receipt signature does not verify');

      const at = parsed.openedAt.getTime();
      if (at < row.created_at.getTime() - RECEIPT_CLOCK_SKEW_MS || at > row.now.getTime() + RECEIPT_CLOCK_SKEW_MS) {
        throw validation('receipt time is out of range');
      }

      const ins = await c.query(
        `INSERT INTO receipt (transfer_id, user_id, body, sig) VALUES ($1, $2, $3, $4)
         ON CONFLICT (transfer_id, user_id) DO NOTHING`,
        [transferId, p.userId, receipt, sig],
      );
      if (ins.rowCount !== 1) throw conflict('a receipt was already recorded');
      await this.audit.append(c, { actor: p.userId, action: 'RECEIPT_SIGNED', detail: { transferId, recipientId: p.userId } });
    });
  }

  async receipts(p: Principal, transferId: string): Promise<TransferReceiptsResponse> {
    requireUser(p);
    const t = await this.loadTransfer(this.db, transferId);
    requireFound(isOwner(p, t));
    const m = await this.db.query<{ manifest: Buffer; manifest_sig: Buffer }>(
      'SELECT manifest, manifest_sig FROM transfer WHERE id = $1',
      [transferId],
    );
    const rs = await this.db.query<{ user_id: string; body: Buffer; sig: Buffer }>(
      'SELECT rc.user_id, rc.body, rc.sig FROM receipt rc JOIN recipient r ON r.transfer_id = rc.transfer_id AND r.user_id = rc.user_id WHERE rc.transfer_id = $1 ORDER BY r.position',
      [transferId],
    );
    return {
      manifest: m.rows[0]!.manifest.toString('base64'),
      manifestSig: m.rows[0]!.manifest_sig.toString('base64'),
      receipts: rs.rows.map((r) => ({ userId: r.user_id, receipt: r.body.toString('base64'), sig: r.sig.toString('base64') })),
    };
  }

  /* ------------------------------ client events ------------------------------ */

  async clientEvent(p: Principal, transferId: string, body: ClientEventDto): Promise<void> {
    requireUser(p);
    const t = await this.loadTransfer(this.db, transferId);
    const rr = await this.db.query<{ transfer_id: string; user_id: string }>(
      'SELECT transfer_id, user_id FROM recipient WHERE transfer_id = $1 AND user_id = $2',
      [transferId, p.userId],
    );
    requireFound(isNamedRecipient(p, t, rr.rows[0]));
    await this.db.tx(async (c) => {
      await this.audit.append(c, {
        actor: p.userId,
        action: 'DECRYPT_FAILED',
        detail: { transferId, reason: body.reason, source: 'client-reported' },
      });
    });
  }

  /* ------------------------------ reads (no side effects) ------------------------------ */

  async landing(p: Principal, transferId: string): Promise<TransferLanding> {
    requireUser(p);
    const t = await this.loadTransfer(this.db, transferId);
    const recipients = t
      ? (await this.db.query<RecipientRow>(`${RECIPIENT_SELECT} WHERE r.transfer_id = $1 ORDER BY r.position`, [transferId]))
          .rows
      : [];
    // A request upload is owned by the member it was sealed to: they see it as its recipient.
    const role = t?.request_id && isOwner(p, t) ? 'recipient' : landingRole(p, t, recipients);
    requireFound(role !== null);
    const tr = t!;
    const base = {
      transferId: tr.id,
      role: role!,
      senderId: tr.owner_id,
      senderEmail: tr.owner_email,
      senderDisplayName: tr.owner_display_name,
      label: tr.label,
      createdAt: tr.created_at.toISOString(),
      expiresAt: tr.expires_at.toISOString(),
      completed: tr.completed_at !== null,
      approval: tr.approval_state,
    };
    if (role === 'owner') {
      const guests = (await this.db.query<GuestRow>(`${GUEST_SELECT} WHERE g.transfer_id = $1 ORDER BY g.position`, [transferId])).rows;
      return { ...base, recipients: recipients.map(sentRecipient), guests: guests.map(sentGuest) };
    }
    const mine = recipients.find((r) => r.user_id === p.userId)!;
    return {
      ...base,
      ...(tr.request_id
        ? {
            external: {
              requestId: tr.request_id,
              email: tr.external_email!,
              senderEdPk: tr.sender_ed_pk!.toString('base64'),
              senderTag: tr.sender_tag!.toString('base64'),
              verdict: tr.verdict,
            },
          }
        : {}),
      self: {
        maxOpens: mine.max_opens,
        opensUsed: mine.opens_used,
        revoked: mine.revoked_at !== null,
        openable: isOpenable(tr, mine, new Date()),
        receiptRequested: tr.receipt_requested,
      },
    };
  }

  async inbox(p: Principal): Promise<InboxResponse> {
    requireUser(p);
    const r = await this.db.query<
      TransferRow & {
        max_opens: number;
        opens_used: number;
        revoked_at: Date | null;
        has_key: boolean;
      }
    >(
      `SELECT t.id, t.owner_id, t.object_key, t.ct_len, t.label, t.verdict, t.created_at, t.expires_at,
              t.completed_at, t.deleted_at, t.receipt_requested, t.approval_state, t.decided_at, t.reject_reason,
              u.email AS owner_email, u.display_name AS owner_display_name,
              t.request_id, t.external_email, t.sender_ed_pk, t.sender_tag,
              r.max_opens, r.opens_used, r.revoked_at, (r.sealed_key IS NOT NULL) AS has_key
         FROM recipient r
         JOIN transfer t ON t.id = r.transfer_id
         JOIN app_user u ON u.id = t.owner_id
        WHERE r.user_id = $1 AND t.completed_at IS NOT NULL
          -- a guest-only transfer lists its sender as the recipient; not an inbox item. A request upload is.
          AND (t.owner_id <> $1 OR t.request_id IS NOT NULL)
        ORDER BY t.created_at DESC
        LIMIT 200`,
      [p.userId],
    );
    const now = new Date();
    return r.rows.map((row) => ({
      transferId: row.id,
      senderId: row.owner_id,
      senderEmail: row.owner_email,
      senderDisplayName: row.owner_display_name,
      label: row.label,
      createdAt: row.created_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
      maxOpens: row.max_opens,
      opensUsed: row.opens_used,
      revoked: row.revoked_at !== null,
      approval: row.approval_state,
      openable: isOpenable(row, row, now),
      ...(row.request_id ? { external: { requestId: row.request_id, email: row.external_email! } } : {}),
    }));
  }

  async sent(p: Principal): Promise<SentResponse> {
    requireUser(p);
    const ts = await this.db.query<TransferRow>(
      `${TRANSFER_SELECT} WHERE t.owner_id = $1 AND t.request_id IS NULL ORDER BY t.created_at DESC LIMIT 200`,
      [p.userId],
    );
    if (ts.rows.length === 0) return [];
    const ids = ts.rows.map((t) => t.id);
    const rs = await this.db.query<RecipientRow>(
      `${RECIPIENT_SELECT} WHERE r.transfer_id = ANY($1::uuid[]) ORDER BY r.transfer_id, r.position`,
      [ids],
    );
    const byTransfer = new Map<string, RecipientRow[]>();
    for (const r of rs.rows) {
      const list = byTransfer.get(r.transfer_id) ?? [];
      list.push(r);
      byTransfer.set(r.transfer_id, list);
    }
    const gs = await this.db.query<GuestRow>(`${GUEST_SELECT} WHERE g.transfer_id = ANY($1::uuid[]) ORDER BY g.transfer_id, g.position`, [ids]);
    const guestsBy = new Map<string, GuestRow[]>();
    for (const g of gs.rows) {
      const list = guestsBy.get(g.transfer_id) ?? [];
      list.push(g);
      guestsBy.set(g.transfer_id, list);
    }
    // Leak canary (#68): armed transfers, and how often a copy was opened outside Seyf.
    const cs = await this.db.query<{ transfer_id: string; triggers: number; last_at: Date | null }>(
      `SELECT k.transfer_id,
              (SELECT count(*)::int FROM audit_event e WHERE e.action = 'CANARY_TRIGGERED' AND e.detail->>'transferId' = k.transfer_id::text) AS triggers,
              (SELECT max(e.ts) FROM audit_event e WHERE e.action = 'CANARY_TRIGGERED' AND e.detail->>'transferId' = k.transfer_id::text) AS last_at
         FROM transfer_canary k WHERE k.transfer_id = ANY($1::uuid[])`,
      [ids],
    );
    const canaryBy = new Map(cs.rows.map((c) => [c.transfer_id, { triggers: c.triggers, lastTriggerAt: iso(c.last_at) }]));
    return ts.rows
      .filter((t) => isOwner(p, t))
      .map((t) => ({
        transferId: t.id,
        label: t.label,
        createdAt: t.created_at.toISOString(),
        expiresAt: t.expires_at.toISOString(),
        completed: t.completed_at !== null,
        deleted: t.deleted_at !== null,
        verdict: t.verdict,
        receiptRequested: t.receipt_requested,
        approval: t.approval_state ? { state: t.approval_state, decidedAt: iso(t.decided_at), reason: t.reject_reason } : null,
        recipients: (byTransfer.get(t.id) ?? []).map(sentRecipient),
        guests: (guestsBy.get(t.id) ?? []).map(sentGuest),
        canary: canaryBy.get(t.id) ?? null,
      }));
  }

  private async loadTransfer(q: Pick<Db, 'query'>, id: string): Promise<TransferRow | null> {
    const r = await q.query<TransferRow>(`${TRANSFER_SELECT} WHERE t.id = $1`, [id]);
    return r.rows[0] ?? null;
  }
}
