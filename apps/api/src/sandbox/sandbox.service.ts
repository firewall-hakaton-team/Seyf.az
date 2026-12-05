/**
 * Recipient-consented sandbox detonation (#67). End-to-end encryption stays the default: the server never sees a
 * file unless a recipient who has opened it explicitly sends the decrypted bytes here, with the consent header.
 * The bytes go straight to the organisation's sandbox (SANDBOX_URL) and are wiped from memory; only their SHA-256,
 * size and the verdict are kept, and both steps are in the audit chain.
 */
import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  SANDBOX_CONSENT_VALUE,
  SANDBOX_MAX_BYTES,
  SANDBOX_VERDICTS,
  type SandboxResultResponse,
  type SandboxSubmitResponse,
  type SandboxVerdict,
} from '@seyf/contracts';
import { AuditService } from '../audit/audit.service.js';
import type { Principal } from '../identity/principal.js';
import { APP_CONFIG, type AppConfig } from '../platform/config.js';
import { Db } from '../platform/db.js';
import { conflict, notFound, unprocessable, validation } from '../platform/errors.js';
import type { HttpRequest } from '../platform/http.js';
import { requireUser } from '../policy/policy.js';
import { readChunkBody } from '../storage/chunk-body.js';

const SANDBOX_REF = /^[A-Za-z0-9_-]{1,128}$/;
const SANDBOX_TIMEOUT_MS = 30_000;
const MAX_FINDINGS = 20;
const FINDING_MAX = 200;

const unavailable = () => unprocessable('the sandbox is not available');

/** Printable ASCII only (a header value); the extension is what the sandbox needs. Never stored or logged. */
export function safeFilename(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[^\x20-\x7e]+/g, '_').replace(/[\\/]+/g, '_').trim().slice(-200);
  return s.length ? s : null;
}

interface SubmissionRow {
  id: string;
  sandbox_ref: string;
  sha256: Buffer;
  status: 'pending' | 'done';
  verdict: SandboxVerdict | null;
  findings: string[] | null;
}

@Injectable()
export class SandboxService {
  private readonly log = new Logger('Sandbox');

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async submit(p: Principal, transferId: string, req: HttpRequest): Promise<SandboxSubmitResponse> {
    requireUser(p);
    if (req.headers['x-seyf-consent'] !== SANDBOX_CONSENT_VALUE) throw validation(`the X-Seyf-Consent: ${SANDBOX_CONSENT_VALUE} header is required`);
    // Only a named recipient who was granted an open of this transfer; anyone else sees a missing id.
    const r = await this.db.query<{ opened: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM audit_event
                       WHERE action = 'OPEN_GRANTED' AND actor = $2 AND detail->>'transferId' = $3) AS opened
         FROM recipient WHERE transfer_id = $1 AND user_id = $2`,
      [transferId, p.userId, transferId],
    );
    if (!r.rows[0]) throw notFound();
    if (!r.rows[0].opened) throw conflict('open the transfer before sending it to the sandbox');
    const base = this.config.sandboxUrl;
    if (!base) throw unavailable();

    const bytes = await readChunkBody(req, SANDBOX_MAX_BYTES);
    try {
      if (bytes.length === 0) throw validation('no file data received');
      const sha256 = createHash('sha256').update(bytes).digest();
      const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
      const name = safeFilename(req.headers['x-filename']);
      if (name) headers['x-filename'] = name;
      const res = await this.call(`${base}/submit`, { method: 'POST', headers, body: bytes });
      const ref = (res as { id?: unknown } | null)?.id;
      if (typeof ref !== 'string' || !SANDBOX_REF.test(ref)) throw unavailable();

      return await this.db.tx(async (c) => {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO sandbox_submission (transfer_id, user_id, sandbox_ref, sha256, size) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [transferId, p.userId, ref, sha256, bytes.length],
        );
        await this.audit.append(c, {
          actor: p.userId,
          action: 'SANDBOX_SUBMITTED',
          detail: { transferId, sha256: sha256.toString('hex'), size: bytes.length },
        });
        return { submissionId: ins.rows[0]!.id };
      });
    } finally {
      bytes.fill(0);
    }
  }

  async result(p: Principal, transferId: string, submissionId: string): Promise<SandboxResultResponse> {
    requireUser(p);
    const r = await this.db.query<SubmissionRow>(
      `SELECT id, sandbox_ref, sha256, status, verdict, findings FROM sandbox_submission
        WHERE id = $1 AND transfer_id = $2 AND user_id = $3`,
      [submissionId, transferId, p.userId],
    );
    const row = r.rows[0];
    if (!row) throw notFound();
    if (row.status === 'done') return view(row);
    const base = this.config.sandboxUrl;
    if (!base) throw unavailable();

    const res = (await this.call(`${base}/result/${encodeURIComponent(row.sandbox_ref)}`, { method: 'GET' })) as Record<string, unknown> | null;
    if (res?.status === 'pending') return view(row);
    const verdict = res?.verdict;
    if (res?.status !== 'done' || !SANDBOX_VERDICTS.includes(verdict as SandboxVerdict)) throw unavailable();
    const findings = Array.isArray(res.findings)
      ? res.findings.filter((f): f is string => typeof f === 'string').slice(0, MAX_FINDINGS).map((f) => f.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, FINDING_MAX))
      : [];

    return this.db.tx(async (c) => {
      const u = await c.query<SubmissionRow>(
        `UPDATE sandbox_submission SET status = 'done', verdict = $2, findings = $3::jsonb, done_at = clock_timestamp()
          WHERE id = $1 AND status = 'pending'
          RETURNING id, sandbox_ref, sha256, status, verdict, findings`,
        [row.id, verdict, JSON.stringify(findings)],
      );
      // A concurrent poll stored it first: answer with what it stored, audit nothing more.
      if (u.rowCount !== 1) {
        const again = await c.query<SubmissionRow>('SELECT id, sandbox_ref, sha256, status, verdict, findings FROM sandbox_submission WHERE id = $1', [row.id]);
        return view(again.rows[0]!);
      }
      await this.audit.append(c, {
        actor: p.userId,
        action: 'SANDBOX_RESULT',
        // Audit detail holds scalars only: the finding names, comma-joined and capped.
        detail: { transferId, verdict: verdict as SandboxVerdict, findings: findings.join(', ').slice(0, 200) },
      });
      return view(u.rows[0]!);
    });
  }

  /** One JSON call to the sandbox. Any network, status or parse failure is "unavailable"; nothing is logged but a count. */
  private async call(url: string, init: RequestInit): Promise<unknown> {
    try {
      const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(SANDBOX_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`status ${res.status}`);
      return await res.json();
    } catch {
      this.log.warn('sandbox call failed');
      throw unavailable();
    }
  }
}

function view(row: SubmissionRow): SandboxResultResponse {
  return row.status === 'done'
    ? { status: 'done', verdict: row.verdict!, findings: row.findings ?? [], sha256: row.sha256.toString('hex') }
    : { status: 'pending', sha256: row.sha256.toString('hex') };
}
