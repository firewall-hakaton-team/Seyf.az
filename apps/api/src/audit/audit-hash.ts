import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';

export const GENESIS_PREV_HASH = Buffer.alloc(32);
const DOMAIN = Buffer.from('seyf-audit-v1\n', 'utf8');

export type DetailValue = string | number | boolean | null;

/** Every stored column of audit_event except `hash` (prev_hash enters the hash as raw bytes). */
export interface AuditEventBody {
  seq: number;
  /** ISO-8601 UTC with milliseconds: YYYY-MM-DDTHH:mm:ss.sssZ */
  ts: string;
  actor: string | null;
  action: string;
  detail: Record<string, DetailValue>;
}

/** Fixed UTC timestamp format used in the hash; stored timestamps are millisecond-precise. */
export function formatAuditTs(d: Date): string {
  return d.toISOString();
}

/**
 * hash_n = SHA-256("seyf-audit-v1\n" ‖ prev_hash_n (32 raw bytes) ‖ JCS(event_n)).
 * The ONLY function that builds an audit hash; the writer and the verifier both call it.
 */
export function auditHash(prevHash: Buffer, event: AuditEventBody): Buffer {
  if (prevHash.length !== 32) throw new Error('prev_hash must be 32 bytes');
  const jcs = canonicalize({
    seq: event.seq,
    ts: event.ts,
    actor: event.actor,
    action: event.action,
    detail: event.detail,
  });
  if (typeof jcs !== 'string') throw new Error('event not canonicalizable');
  return createHash('sha256').update(DOMAIN).update(prevHash).update(Buffer.from(jcs, 'utf8')).digest();
}

export interface StoredAuditRow {
  seq: number;
  ts: Date;
  actor: string | null;
  action: string;
  detail: Record<string, DetailValue>;
  prev_hash: Buffer;
  hash: Buffer;
}

export type ChainBreak = { seq: number; reason: 'HASH_MISMATCH' | 'LINK_MISMATCH' | 'SEQ_GAP' };

/** Incremental chain verifier: feed rows in ascending seq order. */
export class ChainVerifier {
  private expectedSeq = 1;
  private prev: Buffer = GENESIS_PREV_HASH;
  checked = 0;
  broken: ChainBreak | null = null;
  lastHash: Buffer | null = null;

  push(row: StoredAuditRow): boolean {
    if (this.broken) return false;
    if (row.seq !== this.expectedSeq) {
      this.broken = { seq: this.expectedSeq, reason: 'SEQ_GAP' };
      return false;
    }
    if (!Buffer.isBuffer(row.prev_hash) || !row.prev_hash.equals(this.prev)) {
      this.broken = { seq: row.seq, reason: 'LINK_MISMATCH' };
      return false;
    }
    const h = auditHash(row.prev_hash, {
      seq: row.seq,
      ts: formatAuditTs(row.ts),
      actor: row.actor,
      action: row.action,
      detail: row.detail,
    });
    if (!Buffer.isBuffer(row.hash) || !h.equals(row.hash)) {
      this.broken = { seq: row.seq, reason: 'HASH_MISMATCH' };
      return false;
    }
    this.prev = row.hash;
    this.lastHash = row.hash;
    this.expectedSeq++;
    this.checked++;
    return true;
  }
}
