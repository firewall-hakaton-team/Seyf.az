/**
 * Leak canary (crypto-spec section 16). The sender's browser puts a canary URL into a DOCX before encryption and
 * registers SHA-256(token) here. When a decrypted copy is opened outside Seyf, Word fetches the URL: the event goes
 * into the audit chain (once per opening: Word's burst of requests within a minute is one event) and the sender
 * gets one content-free mail per hour at most.
 *
 * The public route is no oracle: known, unknown and malformed tokens get the same response, after the same lookup;
 * the audit write and the mail happen after the response, off the request's timing.
 */
import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Principal } from '../identity/principal.js';
import { APP_CONFIG, type AppConfig } from '../platform/config.js';
import { Db } from '../platform/db.js';
import { conflict, validation } from '../platform/errors.js';
import { Mailer, type MailMessage } from '../platform/mailer.js';
import { isOwner, requireFound, requireUser } from '../policy/policy.js';

export const CANARY_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const TOKEN_HASH = /^[A-Za-z0-9_-]{43}$/;
export const CANARY_MAIL_INTERVAL_MS = 60 * 60 * 1000;
/** Hits closer than this to the last recorded one belong to the same opening (Word sends a burst). */
export const CANARY_OPEN_WINDOW_MS = 60 * 1000;
const USER_AGENT_MAX = 200;

export function canaryMessage(to: string, appOrigin: string): MailMessage {
  return {
    to,
    subject: 'Seyf: a file you sent was opened outside Seyf',
    text: [
      'A file you sent with Seyf was opened outside Seyf. See your audit log.',
      '',
      `${appOrigin.replace(/\/+$/, '')}/audit`,
    ].join('\n'),
  };
}

/** Printable ASCII only, at most 200 characters: a header value, never markup or control bytes. */
export function safeUserAgent(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[^\x20-\x7e]+/g, ' ').trim().slice(0, USER_AGENT_MAX);
  return s.length ? s : null;
}

export interface CanaryHit {
  ip: string | null;
  userAgent: string | null;
}

@Injectable()
export class CanaryService {
  private readonly log = new Logger('Canary');
  /** Background trigger work still running (tests wait for it; shutdown does not lose it silently). */
  readonly pending = new Set<Promise<void>>();

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly mailer: Mailer,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async arm(p: Principal, transferId: string, tokenHash: string): Promise<void> {
    requireUser(p);
    const hash = TOKEN_HASH.test(tokenHash) ? Buffer.from(tokenHash, 'base64url') : null;
    if (!hash || hash.length !== 32) throw validation('tokenHash must be base64url of 32 bytes');
    await this.db.tx(async (c) => {
      const t = await c.query<{ id: string; owner_id: string; deleted_at: Date | null }>(
        'SELECT id, owner_id, deleted_at FROM transfer WHERE id = $1 FOR UPDATE',
        [transferId],
      );
      const row = t.rows[0];
      requireFound(isOwner(p, row) && row!.deleted_at === null);
      const ins = await c.query(
        'INSERT INTO transfer_canary (transfer_id, token_hash) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [transferId, hash],
      );
      if (ins.rowCount !== 1) throw conflict('a canary is already armed for this transfer');
      await this.audit.append(c, { actor: p.userId, action: 'CANARY_ARMED', detail: { transferId } });
    });
  }

  /** Same work for every token up to the lookup; a match continues in the background. Never throws. */
  async hit(token: string, who: CanaryHit): Promise<void> {
    const hash = createHash('sha256').update(CANARY_TOKEN.test(token) ? token : `invalid:${token}`).digest();
    let transferId: string | undefined;
    try {
      const r = await this.db.query<{ transfer_id: string }>('SELECT transfer_id FROM transfer_canary WHERE token_hash = $1', [hash]);
      transferId = r.rows[0]?.transfer_id;
    } catch {
      this.log.warn('canary lookup failed');
      return;
    }
    if (!transferId || !CANARY_TOKEN.test(token)) return;
    const job = this.trigger(transferId, who).finally(() => this.pending.delete(job));
    this.pending.add(job);
  }

  private async trigger(transferId: string, who: CanaryHit): Promise<void> {
    let mailTo: string | null = null;
    try {
      await this.db.tx(async (c) => {
        const r = await c.query<{ email: string; due: boolean; fresh: boolean }>(
          `SELECT u.email,
                  (k.last_mail_at IS NULL OR k.last_mail_at <= clock_timestamp() - make_interval(secs => $2::double precision / 1000)) AS due,
                  (k.last_trigger_at IS NULL OR k.last_trigger_at <= clock_timestamp() - make_interval(secs => $3::double precision / 1000)) AS fresh
             FROM transfer_canary k
             JOIN transfer t ON t.id = k.transfer_id
             JOIN app_user u ON u.id = t.owner_id
            WHERE k.transfer_id = $1
              FOR UPDATE OF k`,
          [transferId, CANARY_MAIL_INTERVAL_MS, CANARY_OPEN_WINDOW_MS],
        );
        const row = r.rows[0];
        // the rest of a burst for an opening already recorded: nothing to add
        if (!row || !row.fresh) return;
        await c.query('UPDATE transfer_canary SET last_trigger_at = clock_timestamp() WHERE transfer_id = $1', [transferId]);
        if (row.due && this.mailer.enabled) {
          await c.query('UPDATE transfer_canary SET last_mail_at = clock_timestamp() WHERE transfer_id = $1', [transferId]);
          mailTo = row.email;
        }
        await this.audit.append(c, {
          actor: null,
          action: 'CANARY_TRIGGERED',
          detail: { transferId, ip: who.ip, userAgent: who.userAgent },
        });
      });
    } catch {
      this.log.warn('canary trigger could not be recorded');
      return;
    }
    if (mailTo) {
      try {
        await this.mailer.send(canaryMessage(mailTo, this.config.appOrigin));
      } catch {
        this.log.warn('canary notification delivery failed');
      }
    }
  }
}
