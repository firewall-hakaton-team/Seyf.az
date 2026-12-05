/**
 * Key transparency log (#27). Every key registration and reset is appended here, in the same
 * transaction as the key change, under its own advisory lock, chained by hash and signed with the
 * server's log key. Browsers sync the log, verify chain and signatures against the log key they
 * pinned, and accept a directory key only if it is the newest logged key for that user.
 */
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { TransparencyEntry, TransparencyResponse } from '@seyf/contracts';
import type { PoolClient } from 'pg';
import type { Principal } from '../identity/principal.js';
import { APP_CONFIG, type AppConfig } from '../platform/config.js';
import { Db } from '../platform/db.js';
import { requireUser } from '../policy/policy.js';
import { sha256, transparencyHash, TransparencySigner, TRANSPARENCY_GENESIS, type TransparencyBody } from './transparency-hash.js';

export const TRANSPARENCY_LOCK_KEY = 4242002;
const PAGE_MAX = 1000;

interface Row {
  seq: string;
  ts: Date;
  user_id: string;
  kind: 'REGISTERED' | 'RESET';
  kr_hash: Buffer | null;
  prev_hash: Buffer;
  hash: Buffer;
  sig: Buffer;
}

const toEntry = (r: Row): TransparencyEntry => ({
  seq: Number(r.seq),
  ts: r.ts.toISOString(),
  userId: r.user_id,
  kind: r.kind,
  krHash: r.kr_hash ? r.kr_hash.toString('base64') : null,
  prevHash: r.prev_hash.toString('base64'),
  hash: r.hash.toString('base64'),
  sig: r.sig.toString('base64'),
});

@Injectable()
export class TransparencyService implements OnModuleInit {
  private readonly log = new Logger('Transparency');
  readonly signer: TransparencySigner;

  constructor(
    private readonly db: Db,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.signer = new TransparencySigner(config.transparencyKey);
  }

  /** Keys registered before the log existed get a REGISTERED entry, once, at boot. */
  async onModuleInit(): Promise<void> {
    try {
      const n = await this.db.tx(async (c) => {
        await c.query('SELECT pg_advisory_xact_lock($1)', [TRANSPARENCY_LOCK_KEY]);
        const missing = await c.query<{ user_id: string; key_record: Buffer }>(
          `SELECT k.user_id, k.key_record FROM user_key k
            WHERE NOT EXISTS (SELECT 1 FROM key_transparency t WHERE t.user_id = k.user_id) ORDER BY k.user_id`,
        );
        for (const r of missing.rows) await this.appendLocked(c, r.user_id, 'REGISTERED', r.key_record);
        return missing.rowCount ?? 0;
      });
      if (n > 0) this.log.log(`logged ${n} existing key(s)`);
    } catch (e) {
      this.log.warn(`backfill skipped (${(e as Error)?.name ?? 'Error'})`);
    }
  }

  /** Appends in the caller's transaction. keyRecord is null for RESET. */
  async append(c: PoolClient, userId: string, kind: 'REGISTERED' | 'RESET', keyRecord: Buffer | null): Promise<void> {
    await c.query('SELECT pg_advisory_xact_lock($1)', [TRANSPARENCY_LOCK_KEY]);
    await this.appendLocked(c, userId, kind, keyRecord);
  }

  private async appendLocked(c: PoolClient, userId: string, kind: 'REGISTERED' | 'RESET', keyRecord: Buffer | null): Promise<void> {
    const head = await c.query<{ seq: string; hash: Buffer }>('SELECT seq, hash FROM key_transparency ORDER BY seq DESC LIMIT 1');
    const seq = head.rows[0] ? Number(head.rows[0].seq) + 1 : 1;
    const prev = head.rows[0]?.hash ?? TRANSPARENCY_GENESIS;
    const ts = new Date();
    const krHash = keyRecord ? sha256(keyRecord) : null;
    const body: TransparencyBody = { seq, ts: ts.toISOString(), userId, kind, krHash: krHash ? krHash.toString('base64') : null };
    const hash = transparencyHash(prev, body);
    const sig = this.signer.sign(hash);
    await c.query(
      `INSERT INTO key_transparency (seq, ts, user_id, kind, kr_hash, prev_hash, hash, sig) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [seq, ts, userId, kind, krHash, prev, hash, sig],
    );
  }

  async list(p: Principal, after: number, limit: number | undefined): Promise<TransparencyResponse> {
    requireUser(p);
    const n = Math.min(limit ?? PAGE_MAX, PAGE_MAX);
    const r = await this.db.query<Row>(
      'SELECT seq, ts, user_id, kind, kr_hash, prev_hash, hash, sig FROM key_transparency WHERE seq > $1 ORDER BY seq LIMIT $2',
      [after, n],
    );
    const head = await this.db.query<{ seq: string; hash: Buffer }>('SELECT seq, hash FROM key_transparency ORDER BY seq DESC LIMIT 1');
    return {
      publicKey: this.signer.publicKey.toString('base64'),
      entries: r.rows.map(toEntry),
      head: head.rows[0] ? { seq: Number(head.rows[0].seq), hash: head.rows[0].hash.toString('base64') } : null,
    };
  }
}
