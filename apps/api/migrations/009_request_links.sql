-- 009_request_links.sql — forward-only. File-request links: an external party without an account
-- uploads a file encrypted to a member (docs/crypto-spec.md section 14). The server stores no link
-- secret; it checks the uploader's e-mail with a one-time code and hands out a one-upload token.

CREATE TABLE request_link (
  id            uuid PRIMARY KEY,                                   -- UUIDv4 from the member's client
  owner_id      uuid NOT NULL REFERENCES app_user (id),
  label         text NOT NULL CHECK (label IN ('public', 'internal', 'confidential', 'strictly-confidential')),
  max_uploads   int  NOT NULL CHECK (max_uploads BETWEEN 1 AND 20),
  uploads_used  int  NOT NULL DEFAULT 0 CHECK (uploads_used >= 0 AND uploads_used <= max_uploads),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz
);
CREATE INDEX request_link_owner ON request_link (owner_id, created_at DESC);

-- One e-mail check: a hashed 6-digit code, then a hashed one-upload token. Nothing here opens a file.
CREATE TABLE request_challenge (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id       uuid NOT NULL REFERENCES request_link (id),
  email            text NOT NULL CHECK (octet_length(email) BETWEEN 3 AND 320),
  code_hash        bytea NOT NULL CHECK (octet_length(code_hash) = 32),
  code_expires_at  timestamptz NOT NULL,
  attempts         int  NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  token_hash       bytea UNIQUE CHECK (token_hash IS NULL OR octet_length(token_hash) = 32),
  token_expires_at timestamptz,
  transfer_id      uuid REFERENCES transfer (id),                     -- set when the token is spent
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX request_challenge_lookup ON request_challenge (request_id, lower(email), created_at DESC);

-- A request upload is a transfer owned by (and sealed to) the member, signed by a one-time key.
ALTER TABLE transfer ADD COLUMN request_id uuid REFERENCES request_link (id);
ALTER TABLE transfer ADD COLUMN external_email text CHECK (external_email IS NULL OR octet_length(external_email) BETWEEN 3 AND 320);
ALTER TABLE transfer ADD COLUMN sender_ed_pk bytea CHECK (sender_ed_pk IS NULL OR octet_length(sender_ed_pk) = 32);
ALTER TABLE transfer ADD COLUMN sender_tag bytea CHECK (sender_tag IS NULL OR octet_length(sender_tag) = 32);
ALTER TABLE transfer ADD CONSTRAINT transfer_request_fields CHECK (
  (request_id IS NULL AND external_email IS NULL AND sender_ed_pk IS NULL AND sender_tag IS NULL)
  OR (request_id IS NOT NULL AND external_email IS NOT NULL AND sender_ed_pk IS NOT NULL AND sender_tag IS NOT NULL));
CREATE INDEX transfer_request ON transfer (request_id) WHERE request_id IS NOT NULL;

ALTER TABLE audit_event DROP CONSTRAINT audit_event_action_check;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_action_check CHECK (action IN (
  'KEY_REGISTERED', 'KEY_CHANGED', 'KEY_RESET', 'RECOVERY_USED', 'TRANSFER_CREATED',
  'TRANSFER_COMPLETED', 'POLICY_OVERRIDE', 'UNVERIFIED_RECIPIENT_OVERRIDE', 'OPEN_GRANTED',
  'OPEN_DENIED', 'DOWNLOAD_URL_ISSUED', 'RECIPIENT_REVOKED', 'TRANSFER_DELETED',
  'DECRYPT_FAILED', 'AUDIT_VERIFIED', 'WATERMARK_LOOKUP',
  'GUEST_OPEN_GRANTED', 'GUEST_OPEN_DENIED', 'GUEST_REVOKED', 'RECEIPT_SIGNED',
  'APPROVAL_REQUESTED', 'APPROVED', 'REJECTED',
  'REQUEST_LINK_CREATED', 'REQUEST_LINK_REVOKED', 'REQUEST_UPLOAD'));

REVOKE ALL ON request_link, request_challenge FROM PUBLIC;
GRANT SELECT, INSERT ON request_link TO seyf_api;
GRANT UPDATE (uploads_used, revoked_at) ON request_link TO seyf_api;
GRANT SELECT, INSERT ON request_challenge TO seyf_api;
GRANT UPDATE (attempts, token_hash, token_expires_at, transfer_id) ON request_challenge TO seyf_api;
