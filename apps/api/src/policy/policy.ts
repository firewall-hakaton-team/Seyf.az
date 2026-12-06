/**
 * Every authorization decision and label rule, as pure functions over rows loaded from the
 * database and the verified principal. Nothing here reads a request body for authorization.
 * Every comparison rejects when either side is null or undefined (the `nil == nil` class).
 */
import {
  LABEL_RULES,
  ROLES,
  SIZES,
  STORAGE_DIR_MIME,
  type ApprovalState,
  type Label,
  type OverrideReason,
  type PolicyRule,
  type Verdict,
} from '@seyf/contracts';

export class PolicyDenied extends Error {
  constructor(
    readonly code: 'VALIDATION' | 'UNPROCESSABLE' | 'NOT_FOUND' | 'FORBIDDEN' | 'CONFLICT',
    message: string,
  ) {
    super(message);
    this.name = 'PolicyDenied';
  }
}

interface WithUserId {
  userId?: string | null;
}
interface WithRoles {
  roles?: readonly string[] | null;
}

/** Strict id equality: both sides must be non-empty strings. */
export function sameId(a: unknown, b: unknown): boolean {
  return typeof a === 'string' && typeof b === 'string' && a.length > 0 && b.length > 0 && a === b;
}

export function hasRole(p: WithRoles | null | undefined, role: string): boolean {
  if (!p || !Array.isArray(p.roles) || typeof role !== 'string' || role.length === 0) return false;
  return p.roles.includes(role);
}

export function requireRole(p: WithRoles | null | undefined, role: string): void {
  if (!hasRole(p, role)) throw new PolicyDenied('FORBIDDEN', 'role required');
}

export const requireAuditor = (p: WithRoles | null | undefined) => requireRole(p, ROLES.AUDITOR);
export const requireAdmin = (p: WithRoles | null | undefined) => requireRole(p, ROLES.ADMIN);
export const requireApprover = (p: WithRoles | null | undefined) => requireRole(p, ROLES.APPROVER);

export function canDecideApproval(
  p: { userId: string } | null | undefined,
  t: { owner_id: string; approval_state: string | null; completed_at: Date | null; deleted_at: Date | null; expires_at: Date } | null | undefined,
  now: Date,
): boolean {
  if (!p || !t || typeof p.userId !== 'string' || p.userId.length === 0) return false;
  return (
    t.approval_state === 'pending' &&
    t.owner_id !== p.userId &&
    t.completed_at !== null &&
    t.deleted_at === null &&
    t.expires_at.getTime() > now.getTime()
  );
}

export function requireUser(p: WithUserId | null | undefined): asserts p is { userId: string } {
  if (!p || typeof p.userId !== 'string' || p.userId.length === 0) throw new PolicyDenied('FORBIDDEN', 'no caller');
}

/* ---------------- Transfers ---------------- */

export interface TransferFacts {
  id?: string | null;
  owner_id?: string | null;
}
export interface RecipientFacts {
  transfer_id?: string | null;
  user_id?: string | null;
}

export function isOwner(p: WithUserId | null | undefined, t: TransferFacts | null | undefined): boolean {
  return !!t && sameId(p?.userId, t.owner_id);
}

/** Owner or named recipient may see landing data; anyone else gets the same answer as a missing id. */
export function landingRole(
  p: WithUserId | null | undefined,
  t: TransferFacts | null | undefined,
  recipients: readonly RecipientFacts[],
): 'owner' | 'recipient' | null {
  if (!t) return null;
  if (isOwner(p, t)) return 'owner';
  const mine = recipients.find((r) => sameId(r.user_id, p?.userId) && sameId(r.transfer_id, t.id));
  return mine ? 'recipient' : null;
}

/** Owner of the transfer AND the recipient row belongs to that very transfer. */
export function canRevoke(
  p: WithUserId | null | undefined,
  t: TransferFacts | null | undefined,
  r: RecipientFacts | null | undefined,
): boolean {
  return !!t && !!r && isOwner(p, t) && sameId(r.transfer_id, t.id);
}

export function isNamedRecipient(
  p: WithUserId | null | undefined,
  t: TransferFacts | null | undefined,
  r: RecipientFacts | null | undefined,
): boolean {
  return !!t && !!r && sameId(r.user_id, p?.userId) && sameId(r.transfer_id, t.id);
}

export function requireFound(ok: boolean): void {
  if (!ok) throw new PolicyDenied('NOT_FOUND', 'not found');
}

/** Whether the API would release the key now (mirrors the open statement's WHERE clause). */
export function isOpenable(
  t: { completed_at: Date | null; expires_at: Date | null; deleted_at: Date | null; approval_state: ApprovalState | null },
  r: { revoked_at: Date | null; opens_used: number; max_opens: number; has_key: boolean },
  now: Date,
): boolean {
  return (
    t.completed_at !== null &&
    t.deleted_at === null &&
    (t.approval_state === null || t.approval_state === 'approved') &&
    t.expires_at !== null &&
    t.expires_at.getTime() > now.getTime() &&
    r.revoked_at === null &&
    r.has_key &&
    r.opens_used < r.max_opens
  );
}

export type OpenDenialReason =
  | 'UNKNOWN_TRANSFER'
  | 'NOT_RECIPIENT'
  | 'INCOMPLETE'
  | 'REJECTED'
  | 'DELETED'
  | 'AWAITING_APPROVAL'
  | 'REVOKED'
  | 'EXPIRED'
  | 'EXHAUSTED'
  | 'NO_KEY'
  | 'RACE';

export interface OpenFacts {
  transfer_exists: boolean;
  is_recipient: boolean;
  completed_at: Date | null;
  deleted_at: Date | null;
  approval_state: ApprovalState | null;
  expires_at: Date | null;
  revoked_at: Date | null;
  opens_used: number | null;
  max_opens: number | null;
  has_key: boolean | null;
  now: Date;
}

/** For the OPEN_DENIED audit event only; the caller always sees the same 410. */
export function openDenialReason(f: OpenFacts | null | undefined): OpenDenialReason {
  if (!f || !f.transfer_exists) return 'UNKNOWN_TRANSFER';
  if (!f.is_recipient) return 'NOT_RECIPIENT';
  if (f.completed_at === null) return 'INCOMPLETE';
  if (f.approval_state === 'rejected') return 'REJECTED';
  if (f.deleted_at !== null) return 'DELETED';
  if (f.approval_state === 'pending') return 'AWAITING_APPROVAL';
  if (f.revoked_at !== null) return 'REVOKED';
  if (f.expires_at === null || f.expires_at.getTime() <= f.now.getTime()) return 'EXPIRED';
  if (f.opens_used === null || f.max_opens === null || f.opens_used >= f.max_opens) return 'EXHAUSTED';
  if (!f.has_key) return 'NO_KEY';
  return 'RACE';
}

/* ---------------- Transfer creation: label rules and body/manifest consistency ---------------- */

export interface CreateTransferFacts {
  callerId: string;
  transferId: string;
  label: Label;
  expiresAt: Date;
  maxOpens: number;
  ctLen: number;
  verdict: Verdict;
  verdictRules: readonly PolicyRule[];
  override: { reason: OverrideReason } | undefined;
  recipientIds: readonly string[];
  /** guest link e-mails, in order (crypto-spec section 10) */
  guestEmails?: readonly string[];
}

export interface CreateTransferDecision {
  /** true when the send needed (and has) an override reason: audit POLICY_OVERRIDE */
  overrideUsed: boolean;
}

const deny = (m: string): never => {
  throw new PolicyDenied('VALIDATION', m);
};

export function checkCreateTransfer(f: CreateTransferFacts, now: Date): CreateTransferDecision {
  if (!sameId(f.callerId, f.callerId)) deny('no caller');
  const rule = LABEL_RULES[f.label];
  if (!rule) deny('unknown label');

  // Expiry: in the future and within the label's maximum lifetime.
  const exp = f.expiresAt.getTime();
  if (!Number.isFinite(exp)) deny('expiresAt invalid');
  if (exp <= now.getTime()) deny('expiresAt must be in the future');
  if (exp > now.getTime() + rule.maxExpiryHours * 3_600_000) deny('expiresAt exceeds the label maximum');

  if (!Number.isInteger(f.maxOpens) || f.maxOpens < 1) deny('maxOpens must be at least 1');
  if (f.maxOpens > rule.maxOpensMax) deny('maxOpens exceeds the label maximum');

  if (!Number.isSafeInteger(f.ctLen) || f.ctLen < 0 || f.ctLen > SIZES.TRANSFER_MAX) deny('ctLen out of range');

  // Guest links: allowed by the label, at most MAX, one per address.
  const guests = f.guestEmails ?? [];
  if (guests.length > SIZES.MAX_GUESTS) deny('guest count out of range');
  if (guests.length > 0 && !rule.allowsGuests) deny('this label does not allow guest links');
  if (new Set(guests.map((e) => e.toLowerCase())).size !== guests.length) deny('duplicate guest');

  // Recipients: 1..MAX, unique, not only the sender (unless guests carry the transfer; crypto-spec section 10).
  const ids = f.recipientIds;
  if (ids.length < 1 || ids.length > SIZES.MAX_RECIPIENTS) deny('recipient count out of range');
  if (new Set(ids).size !== ids.length) deny('duplicate recipient');
  if (guests.length === 0 && ids.every((id) => sameId(id, f.callerId))) deny('a transfer needs a recipient other than the sender');

  // Verdict consistency: rule ids only with 'flagged', and 'flagged' needs at least one rule.
  if (new Set(f.verdictRules).size !== f.verdictRules.length) deny('duplicate verdict rule');
  if (f.verdict === 'flagged' && f.verdictRules.length === 0) deny('flagged verdict needs rule ids');
  if (f.verdict !== 'flagged' && f.verdictRules.length > 0) deny('rule ids only accompany a flagged verdict');
  if (f.override !== undefined && f.verdict === 'clean') deny('override only applies to a flagged or not-scanned verdict');

  let overrideUsed = false;
  if (f.verdict === 'flagged') {
    if (rule.acceptsFlagged) overrideUsed = f.override !== undefined;
    else if (f.override === undefined) deny('a flagged file needs a higher label or an override reason');
    else overrideUsed = true;
  } else if (f.verdict === 'not-scanned') {
    // Nothing was detected, so "false positive" cannot be the reason; the file was simply not read.
    if (f.override?.reason === 'false-positive') deny('false-positive does not apply to a file that was not scanned');
    if (rule.acceptsNotScanned) overrideUsed = f.override !== undefined;
    else if (f.override === undefined) deny('a file the policy check could not read needs a higher label or an override reason');
    else overrideUsed = true;
  }
  return { overrideUsed };
}

/** Manifest hygiene (crypto-spec section 9). The server cannot verify content; it checks the fields match. */
export interface ManifestRecipient {
  id: string;
  x_fp: string;
}
export interface Manifest {
  v: number;
  suite: string;
  transfer_id: string;
  created_at: string;
  expires_at: string;
  max_opens: number;
  label: string;
  sender: { id: string; ed_pk: string };
  recipients: ManifestRecipient[];
  chunk_size: number;
  ct_len: number;
  parts?: number[];
  ct_hash: string;
  meta_hash: string;
  key_commit: string;
}

export const MANIFEST_KEYS = [
  'v',
  'suite',
  'transfer_id',
  'created_at',
  'expires_at',
  'max_opens',
  'label',
  'sender',
  'recipients',
  'chunk_size',
  'ct_len',
  'ct_hash',
  'meta_hash',
  'key_commit',
] as const;

export const MANIFEST_KEYS_MULTI = [...MANIFEST_KEYS.slice(0, 11), 'parts', ...MANIFEST_KEYS.slice(11)] as const;

export function manifestKeys(v: unknown): readonly string[] {
  return v === 2 ? MANIFEST_KEYS_MULTI : MANIFEST_KEYS;
}

export interface ManifestBodyFacts {
  callerId: string;
  transferId: string;
  label: string;
  expiresAt: string;
  maxOpens: number;
  ctLen: number;
  recipientIds: readonly string[];
}

export function checkManifestMatchesBody(m: Manifest, b: ManifestBodyFacts): void {
  if (m.v !== 1 && m.v !== 2) deny('manifest version');
  if (m.suite !== 'seyf-v1') deny('manifest suite');
  if (!sameId(m.transfer_id, b.transferId)) deny('manifest transfer_id');
  if (!sameId(m.sender?.id, b.callerId)) deny('manifest sender');
  if (m.label !== b.label) deny('manifest label');
  if (typeof m.expires_at !== 'string' || m.expires_at !== b.expiresAt) deny('manifest expires_at');
  if (m.max_opens !== b.maxOpens) deny('manifest max_opens');
  if (m.ct_len !== b.ctLen) deny('manifest ct_len');
  if (m.v === 1 && m.ct_len > SIZES.OBJECT_MAX) deny('ctLen out of range');
  if (m.v === 2) {
    const parts = Array.isArray(m.parts) ? m.parts : [];
    if (parts.length < 2 || parts.length > SIZES.MAX_FILES) deny('manifest parts');
    let sum = 0;
    for (const n of parts) {
      if (!Number.isSafeInteger(n) || n < 1 || n > SIZES.OBJECT_MAX) deny('manifest part size');
      sum += n;
    }
    if (sum !== m.ct_len) deny('manifest parts');
  }
  if (m.chunk_size !== SIZES.CHUNK_SIZE) deny('manifest chunk_size');
  if (!Array.isArray(m.recipients) || m.recipients.length !== b.recipientIds.length) deny('manifest recipients');
  m.recipients.forEach((r, i) => {
    if (!sameId(r?.id, b.recipientIds[i])) deny('manifest recipients');
  });
}

export interface DriveFileFacts {
  owner_id?: string | null;
  mime?: string | null;
}

export function ownsDriveFile(p: WithUserId | null | undefined, f: DriveFileFacts | null | undefined): boolean {
  return !!f && sameId(p?.userId, f.owner_id);
}

export function ownsDriveFolder(p: WithUserId | null | undefined, f: DriveFileFacts | null | undefined): boolean {
  return ownsDriveFile(p, f) && f!.mime === STORAGE_DIR_MIME;
}

/* ---------------- Guardian recovery (crypto-spec section 15) ---------------- */

/** Exactly SIZES.GUARDIANS distinct guardians, none the caller. Key checks happen against the database. */
export function checkGuardianSet(callerId: string, guardianIds: readonly string[]): void {
  if (guardianIds.length !== SIZES.GUARDIANS) deny(`exactly ${SIZES.GUARDIANS} guardians`);
  if (new Set(guardianIds).size !== guardianIds.length) deny('duplicate guardian');
  if (guardianIds.some((g) => sameId(g, callerId))) deny('you cannot be your own guardian');
}

export interface RecoveryRequestFacts {
  owner_id?: string | null;
  closed_at?: Date | null;
  expires_at?: Date | null;
}

export function isRecoveryOwner(p: WithUserId | null | undefined, r: RecoveryRequestFacts | null | undefined): boolean {
  return !!r && sameId(p?.userId, r.owner_id);
}

/** A guardian of a request is the holder of a share in that request's setup; the owner never is. */
export function isRecoveryGuardian(
  p: WithUserId | null | undefined,
  r: RecoveryRequestFacts | null | undefined,
  share: { guardian_id?: string | null } | null | undefined,
): boolean {
  return !!r && !!share && sameId(p?.userId, share.guardian_id) && !sameId(p?.userId, r.owner_id);
}

export function isRecoveryOpen(r: RecoveryRequestFacts | null | undefined, now: Date): boolean {
  return !!r && (r.closed_at ?? null) === null && !!r.expires_at && r.expires_at.getTime() > now.getTime();
}

/** Shares are released only at or above the threshold. Two approvals release nothing. */
export function canReleaseShares(approvals: number): boolean {
  return Number.isInteger(approvals) && approvals >= SIZES.GUARDIAN_THRESHOLD;
}
