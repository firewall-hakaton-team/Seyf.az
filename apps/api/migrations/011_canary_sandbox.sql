-- 011_canary_sandbox.sql — forward-only. Leak canary (#68, crypto-spec section 16) and
-- recipient-consented sandbox detonation (#67).

-- One canary per transfer. The server keeps SHA-256(token) only; the token lives in the sender's file.
CREATE TABLE transfer_canary (
  transfer_id   uuid PRIMARY KEY REFERENCES transfer (id),
  token_hash    bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_mail_at  timestamptz                                           -- at most one mail to the sender per hour
);

-- A decrypted copy the recipient chose to send to the organisation's sandbox. Bytes are never stored here:
-- only their hash, size and the verdict.
CREATE TABLE sandbox_submission (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id  uuid NOT NULL REFERENCES transfer (id),
  user_id      uuid NOT NULL REFERENCES app_user (id),
  sandbox_ref  text NOT NULL CHECK (sandbox_ref ~ '^[A-Za-z0-9_-]{1,128}$'), -- the sandbox's own id, for polling
  sha256       bytea NOT NULL CHECK (octet_length(sha256) = 32),
  size         int  NOT NULL CHECK (size >= 1 AND size <= 52428800),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done')),
  verdict      text CHECK (verdict IS NULL OR verdict IN ('clean', 'suspicious', 'malicious')),
  findings     jsonb CHECK (findings IS NULL OR jsonb_typeof(findings) = 'array'),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  done_at      timestamptz,
  CHECK ((status = 'done') = (done_at IS NOT NULL)),
  CHECK ((status = 'done') = (verdict IS NOT NULL))
);
CREATE INDEX sandbox_submission_transfer ON sandbox_submission (transfer_id, user_id);

ALTER TABLE audit_event DROP CONSTRAINT audit_event_action_check;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_action_check CHECK (action IN (
  'KEY_REGISTERED', 'KEY_CHANGED', 'KEY_RESET', 'RECOVERY_USED', 'TRANSFER_CREATED',
  'TRANSFER_COMPLETED', 'POLICY_OVERRIDE', 'UNVERIFIED_RECIPIENT_OVERRIDE', 'OPEN_GRANTED',
  'OPEN_DENIED', 'DOWNLOAD_URL_ISSUED', 'RECIPIENT_REVOKED', 'TRANSFER_DELETED',
  'DECRYPT_FAILED', 'AUDIT_VERIFIED', 'WATERMARK_LOOKUP',
  'GUEST_OPEN_GRANTED', 'GUEST_OPEN_DENIED', 'GUEST_REVOKED', 'RECEIPT_SIGNED',
  'APPROVAL_REQUESTED', 'APPROVED', 'REJECTED',
  'REQUEST_LINK_CREATED', 'REQUEST_LINK_REVOKED', 'REQUEST_UPLOAD',
  'RECOVERY_SETUP', 'RECOVERY_REQUESTED', 'RECOVERY_APPROVED', 'RECOVERY_REFUSED', 'RECOVERY_RELEASED',
  'CANARY_ARMED', 'CANARY_TRIGGERED', 'SANDBOX_SUBMITTED', 'SANDBOX_RESULT'));

REVOKE ALL ON transfer_canary, sandbox_submission FROM PUBLIC;
GRANT SELECT, INSERT ON transfer_canary TO seyf_api;
GRANT UPDATE (last_mail_at) ON transfer_canary TO seyf_api;
GRANT SELECT, INSERT ON sandbox_submission TO seyf_api;
GRANT UPDATE (status, verdict, findings, done_at) ON sandbox_submission TO seyf_api;
