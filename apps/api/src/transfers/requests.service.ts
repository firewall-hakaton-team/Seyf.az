/**
 * File-request links (docs/crypto-spec.md section 14): a member asks an external party without an
 * account for a file. The link fragment (member fingerprint ‖ R) never reaches the server. The
 * uploader's e-mail is checked with a one-time code; a verified address gets a token for one upload.
 *
 * An upload is an ordinary transfer owned by and sealed to the member, signed by a one-time key
 * that the uploader binds to the link with a tag only the member can check. The server can neither
 * read the file nor make the member accept a file it injected itself.
 *
 * Refusals for state on public routes are not audited (an anonymous caller cannot grow the log);
 * a link's creation, revocation and every accepted upload are.
 */
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  LABEL_RULES,
  SIZES,
  type CompleteTransferResponse,
  type CreateTransferResponse,
  type Label,
  type RequestLanding,
  type RequestLinkItem,
  type RequestLinkListResponse,
  type RequestVerifyResponse,
} from '@seyf/contracts';
import type { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service.js';
import type { Principal } from '../identity/principal.js';
import { decodeB64Strict } from '../platform/b64.js';
import { APP_CONFIG, type AppConfig } from '../platform/config.js';
import { Db } from '../platform/db.js';
import { ed25519Verify } from '../platform/ed25519.js';
import { conflict, gone, notFound, tooManyRequests, unprocessable, validation } from '../platform/errors.js';
import { headerSafe, Mailer } from '../platform/mailer.js';
import { ObjectStore } from '../platform/object-store.js';
import { lockUserQuota, usedQuotaBytes } from '../platform/quota.js';
import { checkManifestMatchesBody, requireUser } from '../policy/policy.js';
import { MANIFEST_SIG_LABEL, parseManifest } from './manifest.js';
import type { CreateRequestLinkDto, RequestUploadDto } from './requests.dto.js';

/** Codes a single address may ask for per link within the code lifetime (mail flood bound). */
export const REQUEST_CODES_PER_WINDOW = 3;
/**
 * Wrong codes an address may type on one link over the link's whole lifetime. The per-window bound alone
 * still allows 15 guesses every 10 minutes, which over a 30-day link adds up to a real chance of guessing
 * a 6-digit code and posing as that address. With this cap the odds stay near 1 in 70,000.
 */
export const REQUEST_CODE_FAILED_PER_ADDRESS = 15;

interface LinkRow {
  id: string;
  owner_id: string;
  label: Label;
  max_uploads: number;
  uploads_used: number;
  created_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
  now: Date;
}

const LINK_SELECT = `SELECT id, owner_id, label, max_uploads, uploads_used, created_at, expires_at, revoked_at, clock_timestamp() AS now FROM request_link`;

const isOpen = (l: LinkRow) => !l.revoked_at && l.expires_at.getTime() > l.now.getTime() && l.uploads_used < l.max_uploads;

const sha = (...parts: (string | Buffer)[]) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest();
};
const codeHash = (challengeId: string, code: string) => sha('seyf/v1/request-code\n', challengeId, '\n', code);
const tokenHash = (token: string) => sha('seyf/v1/request-token\n', token);

const uploadTarget = (url: string) => ({
  url,
  method: 'PUT' as const,
  headers: { 'content-type': 'application/octet-stream', 'if-none-match': '*' },
});

@Injectable()
export class RequestsService {
  private readonly log = new Logger('Requests');

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly store: ObjectStore,
    private readonly mailer: Mailer,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /* ------------------------------ member ------------------------------ */

  async create(p: Principal, b: CreateRequestLinkDto): Promise<RequestLinkItem> {
    requireUser(p);
    const exp = new Date(b.expiresAt).getTime();
    const now = Date.now();
    if (!Number.isFinite(exp) || exp <= now) throw validation('expiresAt must be in the future');
    if (exp > now + SIZES.REQUEST_MAX_HOURS * 3_600_000) throw validation('expiresAt exceeds the maximum');
    await this.db.tx(async (c) => {
      const k = await c.query('SELECT 1 FROM user_key WHERE user_id = $1', [p.userId]);
      if (k.rowCount !== 1) throw unprocessable('register your keys first');
      const ins = await c.query(
        `INSERT INTO request_link (id, owner_id, label, max_uploads, expires_at) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO NOTHING`,
        [b.requestId, p.userId, b.label, b.maxUploads, new Date(exp)],
      );
      if (ins.rowCount !== 1) throw conflict('request id already exists');
      await this.audit.append(c, {
        actor: p.userId,
        action: 'REQUEST_LINK_CREATED',
        detail: { requestId: b.requestId, label: b.label, maxUploads: b.maxUploads },
      });
    });
    const item = (await this.list(p)).find((x) => x.requestId === b.requestId);
    return item!;
  }

  async list(p: Principal): Promise<RequestLinkListResponse> {
    requireUser(p);
    const links = (await this.db.query<LinkRow>(`${LINK_SELECT} WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 200`, [p.userId])).rows;
    if (!links.length) return [];
    const ups = await this.db.query<{ id: string; request_id: string; external_email: string; created_at: Date; completed_at: Date | null }>(
      `SELECT id, request_id, external_email, created_at, completed_at FROM transfer
        WHERE request_id = ANY($1::uuid[]) AND owner_id = $2 AND deleted_at IS NULL ORDER BY created_at`,
      [links.map((l) => l.id), p.userId],
    );
    return links.map((l) => ({
      requestId: l.id,
      label: l.label,
      createdAt: l.created_at.toISOString(),
      expiresAt: l.expires_at.toISOString(),
      maxUploads: l.max_uploads,
      uploadsUsed: l.uploads_used,
      revokedAt: l.revoked_at ? l.revoked_at.toISOString() : null,
      open: isOpen(l),
      uploads: ups.rows
        .filter((u) => u.request_id === l.id)
        .map((u) => ({ transferId: u.id, email: u.external_email, createdAt: u.created_at.toISOString(), completed: u.completed_at !== null })),
    }));
  }

  /** Ends a link: no further codes or uploads. Files already uploaded stay in the inbox. Not yours: 404. */
  async revoke(p: Principal, requestId: string): Promise<void> {
    requireUser(p);
    const found = await this.db.tx(async (c) => {
      const r = await c.query<{ revoked_at: Date | null }>('SELECT revoked_at FROM request_link WHERE id = $1 AND owner_id = $2 FOR UPDATE', [
        requestId,
        p.userId,
      ]);
      if (r.rowCount !== 1) return false;
      if (r.rows[0]!.revoked_at) return true;
      await c.query('UPDATE request_link SET revoked_at = clock_timestamp() WHERE id = $1', [requestId]);
      await this.audit.append(c, { actor: p.userId, action: 'REQUEST_LINK_REVOKED', detail: { requestId } });
      return true;
    });
    if (!found) throw notFound();
  }

  /* ------------------------------ public ------------------------------ */

  async landing(requestId: string): Promise<RequestLanding> {
    const r = await this.db.query<LinkRow & { email: string; display_name: string; key_record: Buffer | null; kr_sig: Buffer | null }>(
      `SELECT l.id, l.owner_id, l.label, l.max_uploads, l.uploads_used, l.created_at, l.expires_at, l.revoked_at, clock_timestamp() AS now,
              u.email, u.display_name, k.key_record, k.kr_sig
         FROM request_link l JOIN app_user u ON u.id = l.owner_id LEFT JOIN user_key k ON k.user_id = l.owner_id
        WHERE l.id = $1`,
      [requestId],
    );
    const l = r.rows[0];
    if (!l || !l.key_record || !l.kr_sig) throw notFound();
    return {
      requestId: l.id,
      memberId: l.owner_id,
      memberEmail: l.email,
      memberDisplayName: l.display_name,
      memberKeyRecord: l.key_record.toString('base64'),
      memberKrSig: l.kr_sig.toString('base64'),
      label: l.label,
      expiresAt: l.expires_at.toISOString(),
      open: isOpen(l),
    };
  }

  /** Sends a 6-digit code to the address. Unknown link 404, closed link 410, otherwise 204 whether or not mail went out. */
  async sendCode(requestId: string, email: string): Promise<void> {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const out = await this.db.tx(async (c) => {
      const l = (await c.query<LinkRow>(`${LINK_SELECT} WHERE id = $1 FOR UPDATE`, [requestId])).rows[0];
      if (!l) return 'unknown' as const;
      if (!isOpen(l)) return 'closed' as const;
      const recent = await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM request_challenge
          WHERE request_id = $1 AND lower(email) = lower($2) AND created_at > clock_timestamp() - make_interval(mins => $3)`,
        [requestId, email, SIZES.REQUEST_CODE_TTL_MINUTES],
      );
      if (recent.rows[0]!.n >= REQUEST_CODES_PER_WINDOW) return 'busy' as const;
      const failed = await c.query<{ n: number }>(
        `SELECT coalesce(sum(attempts), 0)::int AS n FROM request_challenge WHERE request_id = $1 AND lower(email) = lower($2)`,
        [requestId, email],
      );
      if (failed.rows[0]!.n >= REQUEST_CODE_FAILED_PER_ADDRESS) return 'busy' as const;
      const id = randomUUID();
      await c.query(
        `INSERT INTO request_challenge (id, request_id, email, code_hash, code_expires_at)
         VALUES ($1, $2, $3, $4, clock_timestamp() + make_interval(mins => $5))`,
        [id, requestId, email, codeHash(id, code), SIZES.REQUEST_CODE_TTL_MINUTES],
      );
      return 'ok' as const;
    });
    if (out === 'unknown') throw notFound();
    if (out === 'closed') throw gone();
    if (out === 'busy') throw tooManyRequests();
    if (!this.mailer.enabled) return;
    try {
      await this.mailer.send({
        to: email,
        subject: 'Your Seyf upload code',
        text: [
          `Your code: ${code}`,
          '',
          `It is valid for ${SIZES.REQUEST_CODE_TTL_MINUTES} minutes. Type it on the upload page in your browser.`,
          'If you did not ask for it, ignore this message.',
        ].join('\n'),
      });
    } catch {
      this.log.warn('request code delivery failed');
    }
  }

  async verify(requestId: string, email: string, code: string): Promise<RequestVerifyResponse> {
    const token = randomBytes(32).toString('base64url');
    const out = await this.db.tx(async (c) => {
      const l = (await c.query<LinkRow>(`${LINK_SELECT} WHERE id = $1`, [requestId])).rows[0];
      if (!l) return { k: 'unknown' as const };
      if (!isOpen(l)) return { k: 'closed' as const };
      const ch = (
        await c.query<{ id: string; code_hash: Buffer; attempts: number; expired: boolean; used: boolean }>(
          `SELECT id, code_hash, attempts, code_expires_at <= clock_timestamp() AS expired, token_hash IS NOT NULL AS used
             FROM request_challenge WHERE request_id = $1 AND lower(email) = lower($2)
            ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [requestId, email],
        )
      ).rows[0];
      if (!ch || ch.expired || ch.used || ch.attempts >= SIZES.REQUEST_CODE_MAX_ATTEMPTS) return { k: 'closed' as const };
      if (!timingSafeEqual(codeHash(ch.id, code), ch.code_hash)) {
        const attempts = ch.attempts + 1;
        await c.query('UPDATE request_challenge SET attempts = $2 WHERE id = $1', [ch.id, attempts]);
        return { k: 'wrong' as const, left: SIZES.REQUEST_CODE_MAX_ATTEMPTS - attempts };
      }
      const r = await c.query<{ token_expires_at: Date }>(
        `UPDATE request_challenge SET token_hash = $2, token_expires_at = clock_timestamp() + make_interval(mins => $3)
          WHERE id = $1 RETURNING token_expires_at`,
        [ch.id, tokenHash(token), SIZES.REQUEST_TOKEN_TTL_MINUTES],
      );
      return { k: 'ok' as const, expiresAt: r.rows[0]!.token_expires_at };
    });
    switch (out.k) {
      case 'unknown':
        throw notFound();
      case 'closed':
        throw gone();
      case 'wrong':
        throw unprocessable(out.left > 0 ? `wrong code; ${out.left} attempt(s) left` : 'wrong code; ask for a new one');
      case 'ok':
        return { uploadToken: token, expiresAt: out.expiresAt.toISOString() };
    }
  }

  /** The token's challenge, locked. Only a live, unspent token of this link qualifies. */
  private async challengeFor(c: PoolClient, requestId: string, token: string, spent: boolean) {
    const r = await c.query<{ id: string; email: string; transfer_id: string | null }>(
      `SELECT id, email, transfer_id FROM request_challenge
        WHERE token_hash = $1 AND request_id = $2 AND token_expires_at > clock_timestamp()
          AND ${spent ? 'transfer_id IS NOT NULL' : 'transfer_id IS NULL'}
        FOR UPDATE`,
      [tokenHash(token), requestId],
    );
    return r.rows[0] ?? null;
  }

  async upload(requestId: string, b: RequestUploadDto): Promise<CreateTransferResponse> {
    const manifest = decodeB64Strict(b.manifest);
    if (!manifest || manifest.length > SIZES.MANIFEST_MAX) throw validation('manifest must be standard base64, at most 16 KiB');
    const manifestSig = decodeB64Strict(b.manifestSig);
    if (!manifestSig || manifestSig.length !== SIZES.SIGNATURE) throw validation('manifestSig must be 64 bytes');
    const metaCt = decodeB64Strict(b.metaCt);
    if (!metaCt || metaCt.length < 40 || metaCt.length > SIZES.META_CT_MAX) throw validation('metaCt length out of range');
    const sealed = decodeB64Strict(b.sealedKey);
    if (!sealed || sealed.length !== SIZES.SEALED_KEY) throw validation('sealedKey must be 113 bytes');
    const senderEdPk = decodeB64Strict(b.senderEdPk);
    if (!senderEdPk || senderEdPk.length !== 32) throw validation('senderEdPk must be 32 bytes');
    const senderTag = decodeB64Strict(b.senderTag);
    if (!senderTag || senderTag.length !== SIZES.REQUEST_SENDER_TAG) throw validation('senderTag must be 32 bytes');
    const parsed = parseManifest(manifest);
    if (!senderEdPk.equals(decodeB64Strict(parsed.sender.ed_pk) ?? Buffer.alloc(0))) throw validation('manifest sender key does not match');
    if (!ed25519Verify(senderEdPk, Buffer.concat([MANIFEST_SIG_LABEL, manifest]), manifestSig)) throw validation('manifest signature does not verify');

    const objectKey = randomUUID();
    const out = await this.db.tx(async (c) => {
      const ch = await this.challengeFor(c, requestId, b.uploadToken, false);
      if (!ch) return { k: 'denied' as const };
      const l = (await c.query<LinkRow>(`${LINK_SELECT} WHERE id = $1 FOR UPDATE`, [requestId])).rows[0];
      if (!l || !isOpen(l)) return { k: 'denied' as const };

      const rule = LABEL_RULES[l.label];
      const exp = new Date(b.expiresAt).getTime();
      if (!Number.isFinite(exp) || exp <= l.now.getTime() || exp > l.now.getTime() + rule.maxExpiryHours * 3_600_000) {
        throw validation('expiresAt out of range for the label');
      }
      if (b.maxOpens > rule.maxOpensMax) throw validation('maxOpens exceeds the label maximum');
      checkManifestMatchesBody(parsed, {
        callerId: requestId,
        transferId: b.transferId,
        label: l.label,
        expiresAt: b.expiresAt,
        maxOpens: b.maxOpens,
        ctLen: b.ctLen,
        recipientIds: [l.owner_id],
      });

      await lockUserQuota(c, l.owner_id);
      if ((await usedQuotaBytes(c, l.owner_id)) + b.ctLen > this.config.userQuotaBytes) throw unprocessable('the recipient has no storage left');

      const ins = await c.query(
        `INSERT INTO transfer (id, owner_id, object_key, manifest, manifest_sig, meta_ct, ct_len, label, verdict, verdict_rules,
                               expires_at, request_id, external_email, sender_ed_pk, sender_tag)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text[], $11, $12, $13, $14, $15)
         ON CONFLICT (id) DO NOTHING`,
        [b.transferId, l.owner_id, objectKey, manifest, manifestSig, metaCt, b.ctLen, l.label, b.verdict, b.verdictRules, new Date(exp), requestId, ch.email, senderEdPk, senderTag],
      );
      if (ins.rowCount !== 1) throw conflict('transfer id already exists');
      await c.query(`INSERT INTO recipient (transfer_id, user_id, position, sealed_key, max_opens) VALUES ($1, $2, 0, $3, $4)`, [
        b.transferId,
        l.owner_id,
        sealed,
        b.maxOpens,
      ]);
      await c.query('UPDATE request_link SET uploads_used = uploads_used + 1 WHERE id = $1', [requestId]);
      await c.query('UPDATE request_challenge SET transfer_id = $2 WHERE id = $1', [ch.id, b.transferId]);
      const url = await this.store.presignPut(objectKey, b.ctLen);
      await this.audit.append(c, {
        actor: null,
        action: 'REQUEST_UPLOAD',
        detail: { requestId, transferId: b.transferId, label: l.label, verdict: b.verdict, rules: b.verdictRules.join(',') },
      });
      return { k: 'ok' as const, url };
    });
    if (out.k === 'denied') throw gone();
    return { transferId: b.transferId, upload: uploadTarget(out.url) };
  }

  async complete(requestId: string, transferId: string, token: string): Promise<CompleteTransferResponse> {
    const t = await this.db.tx(async (c) => {
      const ch = await this.challengeFor(c, requestId, token, true);
      if (!ch || ch.transfer_id !== transferId) return null;
      const r = await c.query<{ object_key: string; ct_len: string; completed_at: Date | null; owner_email: string; label: Label; expires_at: Date }>(
        `SELECT t.object_key, t.ct_len, t.completed_at, u.email AS owner_email, t.label, t.expires_at
           FROM transfer t JOIN app_user u ON u.id = t.owner_id
          WHERE t.id = $1 AND t.request_id = $2 AND t.deleted_at IS NULL`,
        [transferId, requestId],
      );
      return r.rows[0] ? { ...r.rows[0], email: ch.email } : null;
    });
    if (!t) throw gone();
    if (t.completed_at) throw conflict('upload already completed');
    const head = await this.store.head(t.object_key);
    if (!head) throw validation('object not uploaded');
    if (head.size !== Number(t.ct_len)) {
      await this.store.delete(t.object_key);
      throw validation('object size does not equal ctLen');
    }
    const completedAt = await this.db.tx(async (c) => {
      const r = await c.query<{ completed_at: Date }>(
        `UPDATE transfer SET completed_at = clock_timestamp(), etag = $2
          WHERE id = $1 AND completed_at IS NULL AND deleted_at IS NULL RETURNING completed_at`,
        [transferId, head.etag],
      );
      if (!r.rows[0]) return null;
      await this.audit.append(c, { actor: null, action: 'TRANSFER_COMPLETED', detail: { transferId, ctLen: Number(t.ct_len) } });
      return r.rows[0].completed_at;
    });
    if (!completedAt) throw conflict('upload already completed');
    await this.notifyMember(transferId, t.owner_email, t.email, t.label, t.expires_at);
    return { transferId, completedAt: completedAt.toISOString() };
  }

  /** Content-free, best effort: the member learns that a file arrived and from which address. */
  private async notifyMember(transferId: string, to: string, from: string, label: Label, expiresAt: Date): Promise<void> {
    if (!this.mailer.enabled) return;
    try {
      await this.mailer.send({
        to,
        subject: 'New file from an external sender in Seyf',
        text: [
          `${headerSafe(from, 320)} uploaded a file to you through your Seyf request link.`,
          'The address was checked with a one-time code; the person behind it was not.',
          '',
          `Label: ${label}`,
          `Available until: ${expiresAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
          '',
          `Open it in Seyf: ${this.config.appOrigin.replace(/\/+$/, '')}/t/${transferId}`,
        ].join('\n'),
      });
    } catch {
      this.log.warn('request notification delivery failed');
    }
  }
}
