import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  SIZES,
  type GuardianSetup,
  type PendingRecoveryItem,
  type RecoveryRequestStatus,
  type ReleasedSharesResponse,
} from '@seyf/contracts';
import type { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service.js';
import type { Principal } from '../identity/principal.js';
import { decodeB64Strict } from '../platform/b64.js';
import { APP_CONFIG, type AppConfig } from '../platform/config.js';
import { Db } from '../platform/db.js';
import { conflict, gone, notFound, validation } from '../platform/errors.js';
import { Mailer } from '../platform/mailer.js';
import {
  canReleaseShares,
  checkGuardianSet,
  isRecoveryGuardian,
  isRecoveryOpen,
  isRecoveryOwner,
  requireFound,
  requireUser,
} from '../policy/policy.js';
import type { ApproveRecoveryDto, CreateRecoveryDto, SetGuardiansDto } from './recovery.dto.js';

interface RequestRow {
  id: string;
  setup_id: string;
  owner_id: string;
  request_pk: Buffer;
  created_at: Date;
  expires_at: Date;
  released_at: Date | null;
  closed_at: Date | null;
  now: Date;
}

const REQUEST_SELECT = `SELECT id, setup_id, owner_id, request_pk, created_at, expires_at, released_at, closed_at,
                               clock_timestamp() AS now
                          FROM recovery_request`;

/**
 * Guardian recovery (docs/crypto-spec.md section 15). The server stores and relays opaque sealed bytes:
 * the guardian backup (wrapped under a code no one stores) and shares sealed to guardians or to a request key.
 * It can open none of them. It releases the backup and the re-sealed shares only to the owner, only for an
 * open request, and only with at least SIZES.GUARDIAN_THRESHOLD approvals.
 */
@Injectable()
export class RecoveryService {
  private readonly log = new Logger('Recovery');

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly mailer: Mailer,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async setGuardians(p: Principal, body: SetGuardiansDto): Promise<void> {
    requireUser(p);
    const guardianIds = body.shares.map((s) => s.guardianId);
    checkGuardianSet(p.userId, guardianIds);
    const backup = decodeB64Strict(body.guardianBackup);
    if (!backup || backup.length !== SIZES.BACKUP) throw validation(`guardianBackup must be ${SIZES.BACKUP} bytes of standard base64`);
    const shares = body.shares.map((s) => {
      const b = decodeB64Strict(s.sealedShare);
      if (!b || b.length !== SIZES.GUARDIAN_SHARE) throw validation(`sealedShare must be ${SIZES.GUARDIAN_SHARE} bytes of standard base64`);
      return { guardianId: s.guardianId, sealed: b };
    });

    await this.db.tx(async (c) => {
      await lockOwner(c, p.userId);
      const own = await c.query('SELECT 1 FROM user_key WHERE user_id = $1', [p.userId]);
      if (own.rowCount !== 1) throw validation('register your keys first');
      const keyed = await c.query<{ n: number }>('SELECT count(*)::int AS n FROM user_key WHERE user_id = ANY($1::uuid[])', [guardianIds]);
      if (keyed.rows[0]?.n !== SIZES.GUARDIANS) throw validation('every guardian needs registered keys');

      const old = await liveSetup(c, p.userId);
      if (old) await retireSetup(c, old, 'replaced');
      const ins = await c.query(
        `INSERT INTO recovery_setup (id, owner_id, guardian_backup) VALUES ($1, $2, $3)
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [body.setupId, p.userId, backup],
      );
      if (ins.rowCount !== 1) throw conflict('setupId already used');
      for (const s of shares) {
        await c.query('INSERT INTO recovery_share (setup_id, guardian_id, sealed_share) VALUES ($1, $2, $3)', [body.setupId, s.guardianId, s.sealed]);
      }
      await this.audit.append(c, { actor: p.userId, action: 'RECOVERY_SETUP', detail: { setupId: body.setupId, state: 'set' } });
    });
  }

  async getGuardians(p: Principal): Promise<GuardianSetup> {
    requireUser(p);
    const s = await this.db.query<{ id: string; created_at: Date }>(
      'SELECT id, created_at FROM recovery_setup WHERE owner_id = $1 AND removed_at IS NULL',
      [p.userId],
    );
    const setup = s.rows[0];
    if (!setup) throw notFound();
    const g = await this.db.query<{ id: string; email: string; display_name: string }>(
      `SELECT u.id, u.email, u.display_name FROM recovery_share rs JOIN app_user u ON u.id = rs.guardian_id
        WHERE rs.setup_id = $1 ORDER BY u.email`,
      [setup.id],
    );
    return {
      setupId: setup.id,
      threshold: SIZES.GUARDIAN_THRESHOLD,
      createdAt: setup.created_at.toISOString(),
      guardians: g.rows.map((r) => ({ userId: r.id, email: r.email, displayName: r.display_name })),
    };
  }

  async removeGuardians(p: Principal): Promise<void> {
    requireUser(p);
    await this.db.tx(async (c) => {
      await lockOwner(c, p.userId);
      const old = await liveSetup(c, p.userId);
      if (!old) throw notFound();
      await retireSetup(c, old, 'removed');
      await this.audit.append(c, { actor: p.userId, action: 'RECOVERY_SETUP', detail: { setupId: old, state: 'removed' } });
    });
  }

  async createRequest(p: Principal, body: CreateRecoveryDto): Promise<RecoveryRequestStatus> {
    requireUser(p);
    const pk = decodeB64Strict(body.requestPk);
    if (!pk || pk.length !== 32) throw validation('requestPk must be 32 bytes of standard base64');
    const setupId = await this.db.tx(async (c) => {
      await lockOwner(c, p.userId);
      const setup = await liveSetup(c, p.userId);
      if (!setup) throw notFound();
      const open = await c.query(
        'SELECT 1 FROM recovery_request WHERE owner_id = $1 AND closed_at IS NULL AND expires_at > clock_timestamp()',
        [p.userId],
      );
      if ((open.rowCount ?? 0) > 0) throw conflict('a recovery request is already open');
      const ins = await c.query(
        `INSERT INTO recovery_request (id, setup_id, owner_id, request_pk, expires_at)
         VALUES ($1, $2, $3, $4, clock_timestamp() + make_interval(hours => $5))
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [body.requestId, setup, p.userId, pk, SIZES.RECOVERY_REQUEST_TTL_HOURS],
      );
      if (ins.rowCount !== 1) throw conflict('requestId already used');
      await this.audit.append(c, { actor: p.userId, action: 'RECOVERY_REQUESTED', detail: { requestId: body.requestId, setupId: setup } });
      return setup;
    });
    await this.notifyGuardians(p, setupId);
    const r = await this.loadRequest(body.requestId);
    return this.status(r!);
  }

  async mine(p: Principal): Promise<RecoveryRequestStatus> {
    requireUser(p);
    const r = await this.db.query<RequestRow>(
      `${REQUEST_SELECT} WHERE owner_id = $1 AND closed_at IS NULL AND expires_at > clock_timestamp()
        ORDER BY created_at DESC LIMIT 1`,
      [p.userId],
    );
    const row = r.rows[0];
    if (!row) throw notFound();
    return this.status(row);
  }

  async cancel(p: Principal, requestId: string): Promise<void> {
    requireUser(p);
    await this.db.tx(async (c) => {
      const r = (await c.query<RequestRow>(`${REQUEST_SELECT} WHERE id = $1 FOR UPDATE`, [requestId])).rows[0];
      requireFound(isRecoveryOwner(p, r));
      if (!isRecoveryOpen(r, r!.now)) throw gone();
      await c.query(
        "UPDATE recovery_request SET closed_at = clock_timestamp(), close_reason = 'cancelled' WHERE id = $1 AND closed_at IS NULL",
        [requestId],
      );
      await c.query('UPDATE recovery_approval SET released_share = NULL WHERE request_id = $1 AND released_share IS NOT NULL', [requestId]);
    });
  }

  async pending(p: Principal): Promise<PendingRecoveryItem[]> {
    requireUser(p);
    const r = await this.db.query<{
      id: string;
      request_pk: Buffer;
      owner_id: string;
      email: string;
      display_name: string;
      setup_id: string;
      sealed_share: Buffer;
      created_at: Date;
      expires_at: Date;
    }>(
      `SELECT r.id, r.request_pk, r.owner_id, u.email, u.display_name, r.setup_id, s.sealed_share, r.created_at, r.expires_at
         FROM recovery_request r
         JOIN recovery_share s ON s.setup_id = r.setup_id AND s.guardian_id = $1
         JOIN app_user u ON u.id = r.owner_id
        WHERE r.closed_at IS NULL AND r.expires_at > clock_timestamp() AND r.owner_id <> $1
          AND NOT EXISTS (SELECT 1 FROM recovery_approval a WHERE a.request_id = r.id AND a.guardian_id = $1)
        ORDER BY r.created_at
        LIMIT 100`,
      [p.userId],
    );
    return r.rows.map((x) => ({
      requestId: x.id,
      requestPk: x.request_pk.toString('base64'),
      ownerId: x.owner_id,
      ownerEmail: x.email,
      ownerDisplayName: x.display_name,
      setupId: x.setup_id,
      sealedShare: x.sealed_share.toString('base64'),
      createdAt: x.created_at.toISOString(),
      expiresAt: x.expires_at.toISOString(),
    }));
  }

  approve(p: Principal, requestId: string, body: ApproveRecoveryDto): Promise<void> {
    requireUser(p);
    const share = decodeB64Strict(body.releasedShare);
    if (!share || share.length !== SIZES.GUARDIAN_SHARE) throw validation(`releasedShare must be ${SIZES.GUARDIAN_SHARE} bytes of standard base64`);
    return this.answer(p, requestId, 'approved', share);
  }

  refuse(p: Principal, requestId: string): Promise<void> {
    requireUser(p);
    return this.answer(p, requestId, 'refused', null);
  }

  async shares(p: Principal, requestId: string): Promise<ReleasedSharesResponse> {
    requireUser(p);
    return this.db.tx(async (c) => {
      const r = (await c.query<RequestRow>(`${REQUEST_SELECT} WHERE id = $1 FOR UPDATE`, [requestId])).rows[0];
      requireFound(isRecoveryOwner(p, r));
      if (!isRecoveryOpen(r, r!.now)) throw gone();
      const a = await c.query<{ released_share: Buffer }>(
        `SELECT released_share FROM recovery_approval
          WHERE request_id = $1 AND decision = 'approved' AND released_share IS NOT NULL
          ORDER BY decided_at`,
        [requestId],
      );
      if (!canReleaseShares(a.rows.length)) throw conflict('not enough approvals');
      const s = await c.query<{ guardian_backup: Buffer }>(
        'SELECT guardian_backup FROM recovery_setup WHERE id = $1 AND owner_id = $2 AND removed_at IS NULL',
        [r!.setup_id, p.userId],
      );
      const backup = s.rows[0]?.guardian_backup;
      if (!backup) throw gone();
      if (r!.released_at === null) {
        await c.query('UPDATE recovery_request SET released_at = clock_timestamp() WHERE id = $1', [requestId]);
        await this.audit.append(c, { actor: p.userId, action: 'RECOVERY_RELEASED', detail: { requestId, setupId: r!.setup_id } });
      }
      return {
        setupId: r!.setup_id,
        guardianBackup: backup.toString('base64'),
        releasedShares: a.rows.map((x) => x.released_share.toString('base64')),
      };
    });
  }

  /** 404 unless the caller holds a share of the request's setup; 409 if already answered; 410 unless open. */
  private async answer(p: Principal, requestId: string, decision: 'approved' | 'refused', share: Buffer | null) {
    await this.db.tx(async (c) => {
      const r = (await c.query<RequestRow>(`${REQUEST_SELECT} WHERE id = $1 FOR UPDATE`, [requestId])).rows[0];
      const s = r
        ? (await c.query<{ guardian_id: string }>('SELECT guardian_id FROM recovery_share WHERE setup_id = $1 AND guardian_id = $2', [r.setup_id, p.userId])).rows[0]
        : undefined;
      requireFound(isRecoveryGuardian(p, r, s));
      const prior = await c.query('SELECT 1 FROM recovery_approval WHERE request_id = $1 AND guardian_id = $2', [requestId, p.userId]);
      if ((prior.rowCount ?? 0) > 0) throw conflict('already answered');
      if (!isRecoveryOpen(r, r!.now)) throw gone();
      await c.query(
        'INSERT INTO recovery_approval (request_id, guardian_id, decision, released_share) VALUES ($1, $2, $3, $4)',
        [requestId, p.userId, decision, share],
      );
      await this.audit.append(c, {
        actor: p.userId,
        action: decision === 'approved' ? 'RECOVERY_APPROVED' : 'RECOVERY_REFUSED',
        detail: { requestId, setupId: r!.setup_id },
      });
    });
  }

  private async loadRequest(id: string): Promise<RequestRow | undefined> {
    return (await this.db.query<RequestRow>(`${REQUEST_SELECT} WHERE id = $1`, [id])).rows[0];
  }

  private async status(r: RequestRow): Promise<RecoveryRequestStatus> {
    const a = await this.db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM recovery_approval WHERE request_id = $1 AND decision = 'approved'",
      [r.id],
    );
    const approvals = a.rows[0]?.n ?? 0;
    return {
      requestId: r.id,
      requestPk: r.request_pk.toString('base64'),
      createdAt: r.created_at.toISOString(),
      expiresAt: r.expires_at.toISOString(),
      threshold: SIZES.GUARDIAN_THRESHOLD,
      approvals,
      released: canReleaseShares(approvals),
    };
  }

  /** Content-free mail: who asks, and that the code must be compared before approving. */
  private async notifyGuardians(p: Principal, setupId: string): Promise<void> {
    if (!this.mailer.enabled) return;
    let failed = 0;
    try {
      const g = await this.db.query<{ email: string }>(
        'SELECT u.email FROM recovery_share rs JOIN app_user u ON u.id = rs.guardian_id WHERE rs.setup_id = $1',
        [setupId],
      );
      for (const row of g.rows) {
        try {
          await this.mailer.send({
            to: row.email,
            subject: 'A colleague asked you to help restore their Seyf keys',
            text: [
              `${p.displayName} <${p.email}> asked to restore their Seyf keys on a new device. You are one of their guardians.`,
              '',
              `Open Seyf to see the request: ${this.config.appOrigin}/`,
              'Approve only after you compare the request code with them by phone or in person.',
              'If you did not expect this, refuse it and tell your security team.',
            ].join('\n'),
          });
        } catch {
          failed++;
        }
      }
    } catch {
      this.log.warn('recovery notification lookup failed');
    }
    if (failed > 0) this.log.warn(`recovery notification failed for ${failed} guardian(s)`);
  }
}

async function lockOwner(c: PoolClient, userId: string): Promise<void> {
  await c.query('SELECT id FROM app_user WHERE id = $1 FOR UPDATE', [userId]);
}

async function liveSetup(c: PoolClient, ownerId: string): Promise<string | null> {
  const r = await c.query<{ id: string }>('SELECT id FROM recovery_setup WHERE owner_id = $1 AND removed_at IS NULL FOR UPDATE', [ownerId]);
  return r.rows[0]?.id ?? null;
}

/** Close the setup's open requests, wipe their released shares, the sealed shares and the backup. */
async function retireSetup(c: PoolClient, setupId: string, reason: 'replaced' | 'removed'): Promise<void> {
  await c.query(
    'UPDATE recovery_request SET closed_at = clock_timestamp(), close_reason = $2 WHERE setup_id = $1 AND closed_at IS NULL',
    [setupId, reason],
  );
  await c.query(
    'UPDATE recovery_approval SET released_share = NULL WHERE released_share IS NOT NULL AND request_id IN (SELECT id FROM recovery_request WHERE setup_id = $1)',
    [setupId],
  );
  await c.query('DELETE FROM recovery_share WHERE setup_id = $1', [setupId]);
  await c.query('UPDATE recovery_setup SET guardian_backup = NULL, removed_at = clock_timestamp() WHERE id = $1', [setupId]);
}

