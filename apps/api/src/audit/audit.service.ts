import { Injectable, Logger } from '@nestjs/common';
import { AUDIT_ACTIONS, type AuditAction, type AuditEvent } from '@seyf/contracts';
import type { PoolClient } from 'pg';
import { Db, type Queryable } from '../platform/db.js';
import {
  auditHash,
  ChainVerifier,
  formatAuditTs,
  GENESIS_PREV_HASH,
  type DetailValue,
  type StoredAuditRow,
} from './audit-hash.js';

/** Fixed advisory-lock key: every audited transaction serialises on it. */
export const AUDIT_LOCK_KEY = 4242001;

export interface AppendInput {
  actor: string | null;
  action: AuditAction;
  detail: Record<string, DetailValue>;
}

export interface AuditHead {
  seq: number;
  hash: Buffer;
}

const ACTIONS = new Set<string>(AUDIT_ACTIONS);

function assertDetail(detail: Record<string, unknown>): asserts detail is Record<string, DetailValue> {
  for (const [k, v] of Object.entries(detail)) {
    if (!/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(k)) throw new Error('audit detail key not allowed');
    const ok =
      v === null ||
      typeof v === 'boolean' ||
      (typeof v === 'number' && Number.isSafeInteger(v)) ||
      (typeof v === 'string' && v.length <= 200);
    if (!ok) throw new Error('audit detail value not allowed');
  }
}

export function rowToEvent(r: StoredAuditRow): AuditEvent {
  return {
    seq: r.seq,
    ts: formatAuditTs(r.ts),
    actor: r.actor,
    action: r.action as AuditAction,
    detail: r.detail,
    prevHash: r.prev_hash.toString('base64'),
    hash: r.hash.toString('base64'),
  };
}

@Injectable()
export class AuditService {
  private readonly log = new Logger('Audit');
  /** Write the head to stdout every N events (an outside-the-database anchor). */
  static readonly HEAD_LOG_EVERY = 50;

  constructor(private readonly db: Db) {}

  /**
   * THE ONLY WRITER of audit_event. Must be called inside the business transaction (`client`),
   * as its last statement, so the event commits or rolls back with the change it records.
   */
  async append(client: PoolClient, input: AppendInput): Promise<AuditHead> {
    if (!ACTIONS.has(input.action)) throw new Error('unknown audit action');
    assertDetail(input.detail);
    await client.query('SELECT pg_advisory_xact_lock($1)', [AUDIT_LOCK_KEY]);
    const head = await client.query<{ seq: number; hash: Buffer }>(
      'SELECT seq, hash FROM audit_event ORDER BY seq DESC LIMIT 1',
    );
    const prevSeq = head.rows[0]?.seq ?? 0;
    const prevHash = head.rows[0]?.hash ?? GENESIS_PREV_HASH;
    const tsRow = await client.query<{ ts: Date }>(
      "SELECT date_trunc('milliseconds', clock_timestamp()) AS ts",
    );
    const ts = formatAuditTs(tsRow.rows[0]!.ts);
    const seq = prevSeq + 1;
    const hash = auditHash(prevHash, { seq, ts, actor: input.actor, action: input.action, detail: input.detail });
    await client.query(
      `INSERT INTO audit_event (seq, ts, actor, action, detail, prev_hash, hash)
       VALUES ($1, $2::timestamptz, $3, $4, $5::jsonb, $6, $7)`,
      [seq, ts, input.actor, input.action, JSON.stringify(input.detail), prevHash, hash],
    );
    if (seq % AuditService.HEAD_LOG_EVERY === 0) {
      this.log.log(`audit head ${seq}:${hash.toString('base64')}`);
    }
    return { seq, hash };
  }

  async head(q: Queryable = this.db): Promise<AuditHead | null> {
    const r = await q.query<{ seq: number; hash: Buffer }>(
      'SELECT seq, hash FROM audit_event ORDER BY seq DESC LIMIT 1',
    );
    const row = r.rows[0];
    return row ? { seq: row.seq, hash: row.hash } : null;
  }

  async hashAt(seq: number): Promise<AuditHead | null> {
    const r = await this.db.query<{ seq: number; hash: Buffer }>('SELECT seq, hash FROM audit_event WHERE seq = $1', [seq]);
    const row = r.rows[0];
    return row ? { seq: row.seq, hash: row.hash } : null;
  }

  async list(beforeSeq: number | undefined, limit: number): Promise<AuditEvent[]> {
    const r = await this.db.query<StoredAuditRow>(
      `SELECT seq, ts, actor, action, detail, prev_hash, hash FROM audit_event
        WHERE ($1::bigint IS NULL OR seq < $1::bigint)
        ORDER BY seq DESC LIMIT $2`,
      [beforeSeq ?? null, limit],
    );
    return r.rows.map(rowToEvent);
  }

  /** Recomputes the whole chain in ascending order, in pages, with the same hash function as append. */
  async verifyChain(q: Queryable): Promise<ChainVerifier> {
    const v = new ChainVerifier();
    let after = 0;
    for (;;) {
      const r = await q.query<StoredAuditRow>(
        `SELECT seq, ts, actor, action, detail, prev_hash, hash FROM audit_event
          WHERE seq > $1 ORDER BY seq ASC LIMIT 1000`,
        [after],
      );
      if (r.rows.length === 0) break;
      for (const row of r.rows) {
        if (!v.push(row)) return v;
        after = row.seq;
      }
    }
    return v;
  }
}
