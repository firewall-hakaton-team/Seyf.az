/**
 * @seyf/contracts — the frozen API contract shared by apps/api, apps/web and tools.
 *
 * Rules:
 * - Every binary field in JSON is standard base64 WITH padding (RFC 4648 §4), never base64url.
 * - Every id is a lowercase UUIDv4 string. User ids are Keycloak `sub` values.
 * - Timestamps are ISO-8601 UTC strings with a trailing "Z".
 * - All routes are under API_PREFIX. Authentication is `Authorization: Bearer <access token>`;
 *   the API sets no cookies.
 * - Changes to this file go through the lead.
 */

export const API_PREFIX = '/api';

/* ------------------------------------------------------------------ */
/* Sizes fixed by docs/crypto-spec.md (server validates exact lengths) */
/* ------------------------------------------------------------------ */

export const SIZES = {
  /** "seyf/v1/keyrecord\n"(18) + user_id(16) + ed_pk(32) + x_pk(32) + created_at u64(8) */
  KEY_RECORD: 106,
  SIGNATURE: 64,
  /** nonce(24) + xchacha20poly1305(64 bytes + 16 tag) */
  BACKUP: 104,
  /** crypto_box_seal over 65 bytes: 32 ephemeral pk + 65 + 16 MAC */
  SEALED_KEY: 113,
  /** manifest JSON bytes upper bound */
  MANIFEST_MAX: 16_384,
  /** metadata blob upper bound: nonce(24) + JSON + tag(16) */
  META_CT_MAX: 4_096,
  /** MVP single-PUT upload cap (ciphertext bytes) */
  OBJECT_MAX: 110 * 1024 * 1024,
  /** Files per transfer (crypto-spec section 13) */
  MAX_FILES: 10,
  /** Ciphertext bytes per transfer, all files together */
  TRANSFER_MAX: 250 * 1024 * 1024,
  MAX_RECIPIENTS: 50,
  /** Guest links per transfer (docs/crypto-spec.md section 10) */
  MAX_GUESTS: 10,
  /** nonce(24) + xchacha20poly1305(113 + 16 tag) */
  GUEST_WRAPPED_KEY: 153,
  /** SHA3-256 verifier the server stores; the proof the guest sends is also 32 bytes */
  GUEST_VERIFIER: 32,
  GUEST_PROOF: 32,
  /** Guardian recovery (docs/crypto-spec.md section 15): 5 guardians, any 3 restore */
  GUARDIANS: 5,
  GUARDIAN_THRESHOLD: 3,
  /** crypto_box_seal of a 66-byte share: sealed to a guardian, or re-sealed to a recovery request */
  GUARDIAN_SHARE: 114,
  RECOVERY_REQUEST_TTL_HOURS: 48,
  /** Wrong access codes before a guest link locks */
  GUEST_MAX_FAILED_ATTEMPTS: 5,
  RECEIPT: 152,
  /** File-request links (crypto-spec section 14) */
  MAX_REQUEST_UPLOADS: 20,
  REQUEST_MAX_HOURS: 720,
  REQUEST_SENDER_TAG: 32,
  /** E-mail code for an external uploader: 6 digits, valid 10 minutes, 5 tries */
  REQUEST_CODE_TTL_MINUTES: 10,
  REQUEST_CODE_MAX_ATTEMPTS: 5,
  /** An upload token is valid this long after the code is accepted and covers one upload */
  REQUEST_TOKEN_TTL_MINUTES: 30,
  CHUNK_SIZE: 65_536,
} as const;

/* ---------------- Sensitivity labels (re-checked by the API) ---------------- */

export const LABELS = ['public', 'internal', 'confidential', 'strictly-confidential'] as const;
export type Label = (typeof LABELS)[number];

export interface LabelRule {
  /** Longest allowed lifetime from creation, in hours */
  maxExpiryHours: number;
  /** Highest allowed max_opens per recipient */
  maxOpensMax: number;
  /** Viewer must draw the watermark */
  watermark: boolean;
  /** A 'flagged' policy verdict is allowed at this label without an override */
  acceptsFlagged: boolean;
  /** A 'not-scanned' verdict (the check could not read the file) is allowed at this label without an override */
  acceptsNotScanned: boolean;
  /** Guest links (external recipients without an account) are allowed at this label */
  allowsGuests: boolean;
  receiptRequired: boolean;
  requiresApproval: boolean;
}

export const LABEL_RULES: Record<Label, LabelRule> = {
  public: { maxExpiryHours: 720, maxOpensMax: 100, watermark: false, acceptsFlagged: false, acceptsNotScanned: false, allowsGuests: true, receiptRequired: false, requiresApproval: false },
  internal: { maxExpiryHours: 720, maxOpensMax: 20, watermark: false, acceptsFlagged: false, acceptsNotScanned: false, allowsGuests: true, receiptRequired: false, requiresApproval: false },
  confidential: { maxExpiryHours: 168, maxOpensMax: 5, watermark: true, acceptsFlagged: true, acceptsNotScanned: true, allowsGuests: true, receiptRequired: false, requiresApproval: false },
  'strictly-confidential': { maxExpiryHours: 24, maxOpensMax: 1, watermark: true, acceptsFlagged: true, acceptsNotScanned: true, allowsGuests: false, receiptRequired: true, requiresApproval: true },
};

export const APPROVAL_STATES = ['pending', 'approved', 'rejected'] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];

export const REJECT_REASONS = ['wrong-recipient', 'wrong-label', 'not-authorised', 'needs-more-information'] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

export interface TransferApproval {
  state: ApprovalState;
  decidedAt: string | null;
  reason: RejectReason | null;
}

/* ---------------- Policy verdict (computed in the browser, never trusted for security) ---------------- */

export const VERDICTS = ['clean', 'flagged', 'not-scanned'] as const;
export type Verdict = (typeof VERDICTS)[number];

/** Rule ids only. The matched text never leaves the sender's browser. */
export const POLICY_RULES = [
  'AZ_FIN',
  'AZ_VOEN',
  'AZ_IBAN',
  'PAYMENT_CARD',
  'AZ_PHONE',
  'SECRECY_MARKING',
] as const;
export type PolicyRule = (typeof POLICY_RULES)[number];

/** Fixed reasons for sending a flagged file below 'confidential'. */
export const OVERRIDE_REASONS = ['business-need-approved', 'false-positive', 'recipient-authorised'] as const;
export type OverrideReason = (typeof OVERRIDE_REASONS)[number];

/* ---------------- Roles (realm roles, read only from the verified token) ---------------- */

export const ROLES = { AUDITOR: 'seyf-auditor', ADMIN: 'seyf-admin', APPROVER: 'seyf-approver' } as const;

/* ---------------- Uniform errors ---------------- */

export interface ApiError {
  /** Stable machine code. Never includes stack traces, SQL or request bodies. */
  error:
    | 'UNAUTHENTICATED' // 401
    | 'FORBIDDEN' // 403 (role missing)
    | 'NOT_FOUND' // 404 (also used for "exists but not yours")
    | 'GONE' // 410 — the ONE uniform answer for every failed open
    | 'CONFLICT' // 409 (e.g. keys already registered)
    | 'VALIDATION' // 400
    | 'UNPROCESSABLE' // 422 (e.g. recipient has no keys)
    | 'TOO_MANY_REQUESTS' // 429
    | 'METHOD_NOT_ALLOWED' // 405
    | 'INTERNAL'; // 500
  message?: string;
}

/** Response header carrying the audit chain head on every authenticated response: "<seq>:<base64 hash>" */
export const AUDIT_HEAD_HEADER = 'x-seyf-audit-head';

/* ============================== Endpoints ============================== */

/** GET /api/healthz — public */
export interface HealthResponse {
  ok: true;
}

/** GET /api/me — the caller as the API sees them (upserted from the token on every call) */
export interface MeResponse {
  userId: string;
  email: string;
  displayName: string;
  roles: string[];
  hasKeys: boolean;
}

/** POST /api/keys — create-only; 409 if the caller already has keys. user id comes from the token. */
export interface RegisterKeysRequest {
  keyRecord: string; // b64, SIZES.KEY_RECORD bytes, its user_id must equal the token sub
  krSig: string; // b64, 64
  backup: string; // b64, 104
}
export interface RegisterKeysResponse {
  userId: string;
}

/** GET /api/keys/me — own record and backup (404 if none) */
export interface MyKeysResponse {
  keyRecord: string;
  krSig: string;
  backup: string;
}

/** A user's public key record as served by the directory. Clients MUST verify krSig and pin. */
export interface PublicKeyRecord {
  userId: string;
  email: string;
  displayName: string;
  keyRecord: string; // b64
  krSig: string; // b64
}

/** GET /api/users?search=<≥3 chars> — enrolled users only, max 20 results, no total count */
export type UserSearchResponse = PublicKeyRecord[];

/** GET /api/users/:userId/key — one user's record (404 if none). Used to fetch a sender's key. */
export type UserKeyResponse = PublicKeyRecord;

/** POST /api/admin/keys/:userId/reset — seyf-admin only; deletes the key record, nulls that user's sealed keys */
export interface ResetKeysResponse {
  userId: string;
}

/** GET /api/admin/overview — seyf-admin only. Metadata the server already holds; never names or keys. */
export interface AdminUserUsage {
  userId: string;
  email: string;
  displayName: string;
  enrolled: boolean;
  usedBytes: number; // ciphertext bytes in live (not deleted) transfers, counted against the quota
  liveTransfers: number;
}
export interface AdminLiveTransfer {
  transferId: string;
  ownerId: string;
  ownerEmail: string;
  label: Label;
  ctLen: number;
  createdAt: string;
  expiresAt: string;
  completed: boolean;
  recipients: number;
  opensUsed: number;
}
export interface AdminOverviewResponse {
  quotaBytes: number;
  totals: { users: number; enrolledUsers: number; liveTransfers: number; usedBytes: number };
  users: AdminUserUsage[]; // highest usage first, max 200
  transfers: AdminLiveTransfer[]; // newest first, max 200
}

/** DELETE /api/admin/transfers/:id — seyf-admin only; deletes now: sealed keys nulled, object removed by the
 *  sweep, audited as TRANSFER_DELETED with reason ADMIN. 404 if unknown or already deleted. */
export interface AdminDeleteTransferResponse {
  transferId: string;
}

/* ---------------- Transfers ---------------- */

export interface CreateTransferRequest {
  transferId: string; // UUIDv4 generated by the sender's client; must equal manifest.transfer_id
  manifest: string; // b64 of the exact manifest bytes (≤ SIZES.MANIFEST_MAX)
  manifestSig: string; // b64, 64
  metaCt: string; // b64, ≤ SIZES.META_CT_MAX
  ctLen: number; // ciphertext object length in bytes, ≤ SIZES.OBJECT_MAX per file and SIZES.TRANSFER_MAX in all; must equal manifest.ct_len
  label: Label; // must equal manifest.label
  expiresAt: string; // must equal manifest.expires_at and respect the label
  maxOpens: number; // must equal manifest.max_opens and respect the label
  verdict: Verdict;
  verdictRules: PolicyRule[]; // rule ids only
  override?: { reason: OverrideReason }; // required when verdict = 'flagged' or 'not-scanned' and the label does not accept it; 'false-positive' only for 'flagged'
  recipients: { userId: string; sealedKey: string /* b64, 113 */ }[]; // ids must equal manifest.recipients ids, same order
  requestReceipt?: boolean;
  /** Guest links (crypto-spec section 10), ≤ SIZES.MAX_GUESTS; not allowed at labels with allowsGuests = false.
   *  With at least one guest, `recipients` may be the sender alone. Each guest gets maxOpens opens. */
  guests?: CreateGuestLink[];
}
export interface CreateGuestLink {
  linkId: string; // UUIDv4 from the sender's client
  email: string; // the external address; shown to the sender and drawn in the watermark, never used to send mail
  wrappedKey: string; // b64, SIZES.GUEST_WRAPPED_KEY
  verifier: string; // b64, SIZES.GUEST_VERIFIER
}
export interface UploadTarget {
  url: string; // presigned PUT, ~300 s
  method: 'PUT';
  headers: Record<string, string>; // send exactly these: content-type, if-none-match (content-length is implied by the body)
}

export interface CreateTransferResponse {
  transferId: string;
  upload: UploadTarget;
}

/** POST /api/transfers/:id/upload-url — owner; transfer not completed, not deleted, object not yet stored.
 *  A fresh PUT target for retrying a failed upload. 404 if not yours; 409 if completed or already stored. */
export interface UploadUrlResponse {
  upload: UploadTarget;
}

/** POST /api/transfers/:id/complete — owner; checks object size == ctLen, records the ETag */
export interface CompleteTransferResponse {
  transferId: string;
  completedAt: string;
}

export interface InboxItem {
  transferId: string;
  senderId: string;
  senderEmail: string;
  senderDisplayName: string;
  label: Label;
  createdAt: string;
  expiresAt: string;
  maxOpens: number;
  opensUsed: number;
  revoked: boolean;
  approval: ApprovalState | null;
  /** true when the API would currently release the key (completed, not expired, not revoked, opens left) */
  openable: boolean;
  /** set when an external party uploaded this through one of your request links (crypto-spec section 14) */
  external?: ExternalSender;
}

/** The external uploader of a request-link transfer. The e-mail was checked with a one-time code by the server only. */
export interface ExternalSender {
  requestId: string;
  email: string;
}
/** GET /api/transfers/inbox */
export type InboxResponse = InboxItem[];

export interface SentRecipient {
  userId: string;
  email: string;
  displayName: string;
  maxOpens: number;
  opensUsed: number;
  lastOpenAt: string | null;
  revokedAt: string | null;
  receiptSigned: boolean;
}
export interface SentItem {
  transferId: string;
  label: Label;
  createdAt: string;
  expiresAt: string;
  completed: boolean;
  deleted: boolean; // ended by the sender, an admin, expiry or the sweep; no key is released any more
  verdict: Verdict;
  receiptRequested: boolean;
  approval: TransferApproval | null;
  recipients: SentRecipient[];
  guests: SentGuest[];
  /** leak canary (#68): null when none was armed; otherwise how often a copy called home from outside Seyf */
  canary: SentCanary | null;
}
export interface SentCanary {
  triggers: number;
  lastTriggerAt: string | null;
}
export interface SentGuest {
  linkId: string;
  email: string;
  maxOpens: number;
  opensUsed: number;
  lastOpenAt: string | null;
  revokedAt: string | null;
  lockedAt: string | null;
}
/** DELETE /api/transfers/:id/guests/:linkId — owner; ends one guest link (wrapped key erased), audited as GUEST_REVOKED → 204 */
/** DELETE /api/transfers/:id — owner only; ends the transfer now (sealed keys erased, object removed,
 *  audited as TRANSFER_DELETED with reason OWNER) → 204. Not yours, unknown or already deleted → 404. */

/** GET /api/transfers/sent */
export type SentResponse = SentItem[];

/** GET /api/transfers/:id — landing data, no side effects. Owner or named recipient; anyone else 404. */
export interface TransferLanding {
  transferId: string;
  role: 'owner' | 'recipient';
  senderId: string;
  senderEmail: string;
  senderDisplayName: string;
  label: Label;
  createdAt: string;
  expiresAt: string;
  completed: boolean;
  approval: ApprovalState | null;
  /** recipient view: own counters only; owner view: undefined */
  self?: { maxOpens: number; opensUsed: number; revoked: boolean; openable: boolean; receiptRequested: boolean };
  /** owner view only */
  recipients?: SentRecipient[];
  /** owner view only */
  guests?: SentGuest[];
  /** request-link upload: what the member's browser needs to check the one-time sender key (crypto-spec section 14) */
  external?: ExternalSender & { senderEdPk: string; senderTag: string; verdict: Verdict };
}

/**
 * POST /api/transfers/:id/open — the ONLY route that releases a key. Atomic, per recipient.
 * Any failure (not a recipient, revoked, expired, exhausted, incomplete, unknown id) → 410 { error: 'GONE' }.
 * GET/HEAD on this path → 405.
 */
export interface OpenTransferResponse {
  transferId: string;
  manifest: string; // b64, verbatim bytes as stored
  manifestSig: string; // b64
  metaCt: string; // b64
  sealedKey: string; // b64, 113 — the caller's own row only
  downloadUrl: string; // presigned GET, 60–120 s
  /** Server-issued watermark code for this open (≥ 8 chars, Crockford base32) */
  watermarkCode: string;
  /** Echo of what the label requires; the viewer draws the mark when true */
  watermarkRequired: boolean;
  receiptRequested: boolean;
}

export interface SubmitReceiptRequest {
  receipt: string;
  sig: string;
}

export interface TransferReceipt {
  userId: string;
  receipt: string;
  sig: string;
}

export interface TransferReceiptsResponse {
  manifest: string;
  manifestSig: string;
  receipts: TransferReceipt[];
}

/* ---------------- Guest links (public, no account; crypto-spec section 10) ---------------- */

/** GET /api/guest/:linkId — public, no side effects. Unknown link → 404. */
export interface GuestLanding {
  linkId: string;
  transferId: string;
  senderEmail: string;
  senderDisplayName: string;
  label: Label;
  expiresAt: string;
  maxOpens: number;
  opensUsed: number;
  /** true when a correct code would release the key now */
  openable: boolean;
  locked: boolean;
  attemptsLeft: number;
}

/** POST /api/guest/:linkId/open — public. The ONLY route that releases a guest's wrapped key.
 *  Wrong proof → 422 { error: 'UNPROCESSABLE', message: 'wrong access code' } and one attempt used;
 *  locked, revoked, expired, used up, deleted or incomplete → 410. GET/HEAD → 405. */
export interface GuestOpenRequest {
  proof: string; // b64, SIZES.GUEST_PROOF
}
export interface GuestOpenResponse {
  transferId: string;
  manifest: string;
  manifestSig: string;
  metaCt: string;
  wrappedKey: string; // b64, SIZES.GUEST_WRAPPED_KEY
  downloadUrl: string;
  watermarkCode: string;
  watermarkRequired: boolean;
  /** the address the sender entered; drawn in the watermark */
  guestEmail: string;
}

/* ---------------- File-request links (crypto-spec section 14) ---------------- */

/** POST /api/requests — member. The link fragment (fingerprint ‖ R) is made in the browser and never sent. */
export interface CreateRequestLinkRequest {
  requestId: string; // UUIDv4 from the client
  label: Label;
  expiresAt: string; // ≤ SIZES.REQUEST_MAX_HOURS ahead
  maxUploads: number; // 1..SIZES.MAX_REQUEST_UPLOADS
}

export interface RequestUploadSummary {
  transferId: string;
  email: string;
  createdAt: string;
  completed: boolean;
}

/** GET /api/requests — the caller's request links, newest first */
export interface RequestLinkItem {
  requestId: string;
  label: Label;
  createdAt: string;
  expiresAt: string;
  maxUploads: number;
  uploadsUsed: number;
  revokedAt: string | null;
  /** true while uploads are accepted */
  open: boolean;
  uploads: RequestUploadSummary[];
}
export type RequestLinkListResponse = RequestLinkItem[];

/** GET /api/request/:requestId — public, no side effects. Unknown → 404. */
export interface RequestLanding {
  requestId: string;
  memberId: string;
  memberEmail: string;
  memberDisplayName: string;
  /** the member's signed key record; the uploader checks it against the fingerprint in the link */
  memberKeyRecord: string;
  memberKrSig: string;
  label: Label;
  expiresAt: string;
  open: boolean;
}

/** POST /api/request/:requestId/email — public. Always 204 for an open link (no hint whether mail went out). */
export interface RequestEmailRequest {
  email: string;
}

/** POST /api/request/:requestId/verify — public. Wrong code → 422; expired or used up → 410. */
export interface RequestVerifyRequest {
  email: string;
  code: string; // 6 digits
}
export interface RequestVerifyResponse {
  uploadToken: string; // b64url, 32 bytes; one upload
  expiresAt: string;
}

/** POST /api/request/:requestId/uploads — public, needs the upload token. Same checks as a transfer create;
 *  the only recipient is the member and the manifest sender id is the request id. */
export interface RequestUploadRequest {
  uploadToken: string;
  transferId: string;
  manifest: string;
  manifestSig: string;
  metaCt: string;
  ctLen: number;
  expiresAt: string;
  maxOpens: number;
  verdict: Verdict;
  verdictRules: PolicyRule[];
  sealedKey: string; // b64, SIZES.SEALED_KEY
  senderEdPk: string; // b64, 32
  senderTag: string; // b64, SIZES.REQUEST_SENDER_TAG
}

/** POST /api/request/:requestId/uploads/:transferId/complete — public, same token */
export interface RequestCompleteRequest {
  uploadToken: string;
}

export const GUEST_DENIAL_REASONS = ['WRONG_CODE', 'LOCKED', 'REVOKED', 'EXPIRED', 'EXHAUSTED', 'NOT_AVAILABLE'] as const;
export type GuestDenialReason = (typeof GUEST_DENIAL_REASONS)[number];

export interface ApprovalItem {
  transferId: string;
  label: Label;
  senderId: string;
  senderEmail: string;
  senderDisplayName: string;
  createdAt: string;
  expiresAt: string;
  ctLen: number;
  maxOpens: number;
  verdict: Verdict;
  verdictRules: PolicyRule[];
  overrideReason: OverrideReason | null;
  recipients: { userId: string; email: string; displayName: string }[];
}

export type ApprovalsResponse = ApprovalItem[];

export interface RejectTransferRequest {
  reason: RejectReason;
}

/** POST /api/transfers/:id/download-url — fresh URL within 10 minutes of the caller's own last open; no key release, no counter change. Else 410. */
export interface DownloadUrlResponse {
  downloadUrl: string;
}

/** DELETE /api/transfers/:id/recipients/:userId — owner; recipient row must belong to this transfer (else 404) → 204 */

/** POST /api/transfers/:id/events — named recipient; client-reported failure → 204 */
export const CLIENT_EVENT_REASONS = [
  'BAD_SIGNATURE',
  'BAD_VERSION',
  'WRONG_TRANSFER',
  'NOT_A_RECIPIENT',
  'KEY_MISMATCH',
  'EXPIRED',
  'BAD_OBJECT',
  'BAD_SEALED_KEY',
  'BAD_COMMITMENT',
  'BAD_CIPHERTEXT',
  'SENDER_KEY_CHANGED',
] as const;
export type ClientEventReason = (typeof CLIENT_EVENT_REASONS)[number];
export interface ClientEventRequest {
  type: 'DECRYPT_FAILED';
  reason: ClientEventReason;
}

/* ---------------- Guardian recovery (docs/crypto-spec.md section 15) ---------------- */
// The server stores and relays sealed shares only. It never holds a share in the clear, the guardian code G,
// or a request's private key. Every route below needs a signed-in member.

/** PUT /api/recovery/guardians — replaces any earlier setup (and cancels its open request). 400 unless exactly
 *  SIZES.GUARDIANS distinct guardians, none the caller, each with registered keys. 204. */
export interface SetGuardiansRequest {
  setupId: string; // UUIDv4 from the client
  guardianBackup: string; // b64, SIZES.BACKUP (104): §2 backup wrapped under G
  shares: { guardianId: string; sealedShare: string /* b64, SIZES.GUARDIAN_SHARE */ }[];
}

/** GET /api/recovery/guardians — the caller's own setup; 404 if none. */
export interface GuardianSetup {
  setupId: string;
  threshold: number;
  createdAt: string;
  guardians: { userId: string; email: string; displayName: string }[];
}

/** DELETE /api/recovery/guardians — removes the setup and its shares. 204. */

/** POST /api/recovery/requests — from the new device. 404 if the caller has no setup; 409 if one is open. 201 → RecoveryRequestStatus.
 *  The server notifies the guardians (content-free mail). */
export interface CreateRecoveryRequest {
  requestId: string; // UUIDv4 from the client
  requestPk: string; // b64, 32: one-time X25519 public key; its private half never leaves the new device
}

/** GET /api/recovery/requests/mine — the caller's open request; 404 if none. */
export interface RecoveryRequestStatus {
  requestId: string;
  requestPk: string;
  createdAt: string;
  expiresAt: string; // createdAt + SIZES.RECOVERY_REQUEST_TTL_HOURS
  threshold: number;
  approvals: number;
  /** true once approvals >= threshold */
  released: boolean;
}

/** DELETE /api/recovery/requests/:requestId — the owner cancels. 204. */

/** GET /api/recovery/requests/pending — open requests where the caller is a guardian and has not answered. */
export interface PendingRecoveryItem {
  requestId: string;
  requestPk: string;
  ownerId: string;
  ownerEmail: string;
  ownerDisplayName: string;
  setupId: string;
  /** this guardian's share, as stored at setup */
  sealedShare: string;
  createdAt: string;
  expiresAt: string;
}

/** POST /api/recovery/requests/:requestId/approve — guardian only (else 404); once per guardian (409); open request only (410). 204. */
export interface ApproveRecoveryRequest {
  releasedShare: string; // b64, SIZES.GUARDIAN_SHARE: the share re-sealed to requestPk
}

/** POST /api/recovery/requests/:requestId/refuse — guardian only. 204. Refusals are audited, not counted. */

/** GET /api/recovery/requests/:requestId/shares — owner only; 409 until approvals >= threshold; 410 if expired or cancelled. */
export interface ReleasedSharesResponse {
  setupId: string;
  guardianBackup: string;
  releasedShares: string[];
}

/* ---------------- Leak canary (crypto-spec section 16) ---------------- */

/** POST /api/transfers/:id/canary — sender only, once per transfer (409 on a second call); 204.
 *  tokenHash = base64url(SHA-256(token)), 32 bytes, no padding. The token itself never reaches the server
 *  until a stray copy of the file fetches GET /api/canary/<token>. */
export interface ArmCanaryRequest {
  tokenHash: string;
}

/* ---------------- Sandbox detonation (#67) ---------------- */

/** POST /api/transfers/:id/sandbox needs this header with the value 'detonate': the recipient's explicit consent. */
export const SANDBOX_CONSENT_HEADER = 'x-seyf-consent';
export const SANDBOX_CONSENT_VALUE = 'detonate';
export const SANDBOX_MAX_BYTES = 50 * 1024 * 1024;
export const SANDBOX_VERDICTS = ['clean', 'suspicious', 'malicious'] as const;
export type SandboxVerdict = (typeof SANDBOX_VERDICTS)[number];

/** POST /api/transfers/:id/sandbox — raw decrypted bytes (application/octet-stream, ≤ 50 MiB), optional X-Filename.
 *  Only a named recipient who has opened the transfer (OPEN_GRANTED). */
export interface SandboxSubmitResponse {
  submissionId: string;
}

/** What antivirus engines already know about the exact bytes. Looked up by SHA-256 only; the file is never uploaded. */
export interface SandboxReputation {
  source: 'virustotal';
  /** found: engines have seen it; not-found: nobody uploaded it; unavailable: the lookup failed */
  status: 'found' | 'not-found' | 'unavailable';
  malicious?: number;
  suspicious?: number;
  /** engines that gave a verdict */
  engines?: number;
  label?: string | null;
  scannedAt?: string | null;
  /** https://www.virustotal.com/gui/file/<sha256> */
  link?: string;
}

/** GET /api/transfers/:id/sandbox/:submissionId — the submitter only. */
export interface SandboxResultResponse {
  status: 'pending' | 'done';
  verdict?: SandboxVerdict;
  findings?: string[];
  /** hex SHA-256 of the bytes that were submitted */
  sha256: string;
  /** null when the organisation has not turned reputation lookups on */
  reputation?: SandboxReputation | null;
  /** when the submission was made and when the verdict came back (ISO 8601) */
  submittedAt?: string;
  doneAt?: string | null;
}

/* ---------------- Audit ---------------- */

export const AUDIT_ACTIONS = [
  'KEY_REGISTERED',
  'KEY_CHANGED',
  'KEY_RESET',
  'RECOVERY_USED',
  'TRANSFER_CREATED',
  'TRANSFER_COMPLETED',
  'POLICY_OVERRIDE',
  'UNVERIFIED_RECIPIENT_OVERRIDE',
  'OPEN_GRANTED',
  'OPEN_DENIED',
  'DOWNLOAD_URL_ISSUED',
  'RECIPIENT_REVOKED',
  'TRANSFER_DELETED',
  'DECRYPT_FAILED',
  'AUDIT_VERIFIED',
  'WATERMARK_LOOKUP',
  'GUEST_OPEN_GRANTED',
  'GUEST_OPEN_DENIED',
  'GUEST_REVOKED',
  'RECEIPT_SIGNED',
  'APPROVAL_REQUESTED',
  'APPROVED',
  'REJECTED',
  'REQUEST_LINK_CREATED',
  'REQUEST_LINK_REVOKED',
  'REQUEST_UPLOAD',
  'RECOVERY_SETUP',
  'RECOVERY_REQUESTED',
  'RECOVERY_APPROVED',
  'RECOVERY_REFUSED',
  'RECOVERY_RELEASED',
  'CANARY_ARMED',
  'CANARY_TRIGGERED',
  'SANDBOX_SUBMITTED',
  'SANDBOX_RESULT',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditEvent {
  seq: number;
  ts: string;
  actor: string | null;
  action: AuditAction;
  /** ids and enums only — never names, file names, tokens, URLs or matched text */
  detail: Record<string, string | number | boolean | null>;
  prevHash: string; // b64, 32
  hash: string; // b64, 32
}

/** GET /api/audit?beforeSeq=&limit=(≤200) — seyf-auditor */
export interface AuditListResponse {
  events: AuditEvent[];
  head: { seq: number; hash: string } | null;
  /** Display names for the user ids on this page (actor, userId, recipientId), read from the directory at
   *  query time. Not part of the hashed log, which keeps ids only. */
  people: Record<string, { email: string; displayName: string }>;
}

/** GET /api/audit/verify — seyf-auditor; recomputes the whole chain */
export interface AuditVerifyResponse {
  ok: boolean;
  checked: number;
  head: { seq: number; hash: string } | null;
  /** first sequence number whose stored hash or link does not verify */
  brokenAt?: number;
  reason?: 'HASH_MISMATCH' | 'LINK_MISMATCH' | 'SEQ_GAP';
}

/**
 * Key transparency log (#27). GET /api/transparency?after=&limit= (any signed-in user).
 * hash_n = SHA-256("seyf-transparency-v1\n" ‖ prev_hash_n ‖ JCS({seq, ts, userId, kind, krHash}));
 * sig = Ed25519(server log key, hash_n). krHash is SHA-256 of the 106-byte key record (b64), null for RESET.
 */
export interface TransparencyEntry {
  seq: number;
  ts: string;
  userId: string;
  kind: 'REGISTERED' | 'RESET';
  krHash: string | null;
  prevHash: string;
  hash: string;
  sig: string;
}
export interface TransparencyResponse {
  /** the server's log key (b64, 32); clients pin it on first sync */
  publicKey: string;
  entries: TransparencyEntry[];
  head: { seq: number; hash: string } | null;
}

/**
 * External anchors of the audit chain head: write-once copies outside the database (a separate
 * bucket, optionally a mail to the compliance mailbox). A chain rebuilt after an anchor no longer
 * matches it. GET /api/audit/anchors lists them with their status; POST anchors the current head.
 * Both seyf-auditor.
 */
export interface AuditAnchor {
  seq: number;
  hash: string; // b64, 32
  at: string; // ISO-8601, when the anchor was written
  /** match: the stored hash at seq is the anchored one; mismatch: it differs (history rewritten);
   *  missing: the chain no longer reaches seq (truncated) */
  status: 'match' | 'mismatch' | 'missing';
}
export interface AuditAnchorsResponse {
  anchors: AuditAnchor[];
  /** seconds between automatic anchors; 0 when only manual anchoring is on */
  intervalSeconds: number;
}

/** GET /api/audit/head?seq=N — any signed-in user; the stored hash at seq N (404 if none) */
export interface AuditHeadResponse {
  seq: number;
  hash: string;
}

/** GET /api/watermark/:code — seyf-auditor; rate-limited and logged */
export interface WatermarkLookupResponse {
  code: string;
  transferId: string;
  /** member user id, or the guest link id when `guest` is true */
  recipientId: string;
  recipientEmail: string;
  guest: boolean;
  issuedAt: string;
}

/* ---------------- Viewer frame protocol (app origin ⇄ view origin, over a MessageChannel) ---------------- */

/** First message from the app to the frame (targetOrigin '*', because the frame origin is opaque): carries only the port. */
export const VIEWER_HANDSHAKE = 'seyf-viewer-port';

export type ViewerRequest =
  | {
      kind: 'render';
      /** decrypted PDF bytes, sent as a transferable */
      data: ArrayBuffer;
      watermark: { enabled: boolean; text: string; code: string };
    }
  | {
      kind: 'scan';
      /** plaintext file bytes for the policy check, sent as a transferable */
      data: ArrayBuffer;
      fileName: string;
      mimeType: string;
    };

export type ViewerResponse =
  | { kind: 'ready' }
  | { kind: 'rendered'; pages: number }
  | { kind: 'scanned'; verdict: Verdict; rules: PolicyRule[]; counts: Partial<Record<PolicyRule, number>> }
  | { kind: 'error'; message: string };

/* ---------------- Storage (drive) ---------------- */

export const STORAGE_CHUNK_SIZE = 4 * 1024 * 1024;
export const STORAGE_CHUNK_OVERHEAD = 40;
export const STORAGE_DIR_MIME = 'dir';
export const STORAGE_CIPHER = 'seyf-drive-v1';

export interface AppFile {
  id: string;
  isOwner: boolean;
  encryptedKey: string;
  encryptedName: string;
  nameHash: string;
  mime: string;
  size: number | null;
  chunks: number | null;
  chunksStored: number | null;
  fileId: string | null;
  cipher: string;
  sha256: string | null;
  fileModifiedAt: string;
  createdAt: string;
  finishedUploadAt: string | null;
  uploadedChunks?: number[];
}

export interface CreateStorageRequest {
  id: string;
  encryptedKey: string;
  nameHash: string;
  encryptedName: string;
  searchTokens?: string[];
  mime: string;
  size?: number;
  chunks?: number;
  fileId?: string | null;
  fileModifiedAt?: string;
  sha256?: string;
}

export type StorageOrder = 'asc' | 'desc';
export type StorageOrderBy = 'name_hash' | 'size' | 'created_at' | 'file_modified_at' | 'mime';

export interface StorageListResponse {
  parents: AppFile[];
  children: AppFile[];
}

export interface RenameStorageRequest {
  nameHash: string;
  encryptedName: string;
  searchTokens?: string[];
}

export interface MoveManyRequest {
  ids: string[];
  fileId: string | null;
}

export interface DeleteManyRequest {
  ids: string[];
}

export interface CountResponse {
  count: number;
}

export interface StorageStatsEntry {
  mime: string;
  size: number;
  count: number;
}

export interface StorageStatsResponse {
  stats: StorageStatsEntry[];
  usedSpace: number;
  quota: number;
}

export interface StorageSearchRequest {
  dirId?: string | null;
  searchTokens: string[];
  limit?: number;
  skip?: number;
}
