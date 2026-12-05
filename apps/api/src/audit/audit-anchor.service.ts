/**
 * External anchoring of the audit chain head (issue #28). Every interval, if the head moved, its
 * sequence and hash are written once to the anchor store and, when configured, mailed to the
 * compliance mailbox. Anchoring itself writes no audit event, so it never moves the head.
 * An operator who rebuilds the chain afterwards cannot change these copies: the stored hash at an
 * anchored sequence then differs, and the auditor page says so.
 */
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { AuditAnchor, AuditAnchorsResponse } from '@seyf/contracts';
import type { Principal } from '../identity/principal.js';
import { AnchorStore } from '../platform/anchor-store.js';
import { APP_CONFIG, type AppConfig } from '../platform/config.js';
import { Mailer } from '../platform/mailer.js';
import { requireAuditor } from '../policy/policy.js';
import { AuditService } from './audit.service.js';

interface AnchorBody {
  v: 1;
  chain: 'seyf-audit-v1';
  seq: number;
  hash: string;
  at: string;
}

const LIST_LIMIT = 50;

@Injectable()
export class AuditAnchorService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('AuditAnchor');
  private timer: NodeJS.Timeout | null = null;
  private lastSeq = 0;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
    private readonly store: AnchorStore,
    private readonly mailer: Mailer,
  ) {}

  onModuleInit(): void {
    const ms = this.config.anchor.intervalMs;
    if (ms > 0) {
      this.timer = setInterval(() => void this.anchorIfMoved().catch((e) => this.log.warn(`anchor failed (${(e as Error)?.name ?? 'Error'})`)), ms);
      this.timer.unref();
    }
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Anchors the current head unless it was already anchored. Returns the anchored sequence, or null. */
  async anchorIfMoved(): Promise<number | null> {
    const head = await this.audit.head();
    if (!head || head.seq <= this.lastSeq) return null;
    const hash = head.hash.toString('base64');
    const body: AnchorBody = { v: 1, chain: 'seyf-audit-v1', seq: head.seq, hash, at: new Date().toISOString() };
    const key = `audit/${String(head.seq).padStart(12, '0')}-${head.hash.subarray(0, 8).toString('hex')}.json`;
    const written = await this.store.put(key, Buffer.from(JSON.stringify(body)));
    this.lastSeq = head.seq;
    if (written && this.config.anchor.mailTo && this.mailer.enabled) {
      await this.mailer
        .send({
          to: this.config.anchor.mailTo,
          subject: `Seyf audit anchor #${head.seq}`,
          text: `Audit chain head at ${body.at}\n\nsequence: ${head.seq}\nhash (SHA-256, base64): ${hash}\n\nKeep this message. If the audit log is ever rebuilt, the hash stored at this sequence will no longer match it.\n`,
        })
        .catch((e) => this.log.warn(`anchor mail failed (${(e as Error)?.name ?? 'Error'})`));
    }
    return head.seq;
  }

  async list(p: Principal): Promise<AuditAnchorsResponse> {
    requireAuditor(p);
    const anchors: AuditAnchor[] = [];
    for (const { body } of await this.store.list(LIST_LIMIT)) {
      let a: AnchorBody;
      try {
        a = JSON.parse(body.toString('utf8')) as AnchorBody;
      } catch {
        continue;
      }
      if (a?.v !== 1 || !Number.isSafeInteger(a.seq) || typeof a.hash !== 'string') continue;
      const stored = await this.audit.hashAt(a.seq);
      const status: AuditAnchor['status'] = !stored ? 'missing' : stored.hash.toString('base64') === a.hash ? 'match' : 'mismatch';
      anchors.push({ seq: a.seq, hash: a.hash, at: a.at, status });
    }
    anchors.sort((x, y) => y.seq - x.seq);
    return { anchors, intervalSeconds: Math.round(this.config.anchor.intervalMs / 1000) };
  }

  async anchorNow(p: Principal): Promise<AuditAnchorsResponse> {
    requireAuditor(p);
    this.lastSeq = 0; // an explicit request always writes the current head (write-once keeps it idempotent)
    await this.anchorIfMoved();
    return this.list(p);
  }
}
