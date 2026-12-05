-- 005_guest_links.sql — forward-only. Guest links for external recipients without an account
-- (docs/crypto-spec.md section 10). The server stores the wrapped key and a verifier; never the
-- link secret, the access code or anything derived from them that opens the key.

CREATE TABLE guest_link (
  id              uuid PRIMARY KEY,                                  -- UUIDv4 from the sender's client
  transfer_id     uuid NOT NULL REFERENCES transfer (id),
  position        int  NOT NULL CHECK (position >= 0),
  email           text NOT NULL CHECK (octet_length(email) BETWEEN 3 AND 320),
  wrapped_key     bytea CHECK (wrapped_key IS NULL OR octet_length(wrapped_key) = 153), -- NULL after revoke or deletion
  verifier        bytea NOT NULL CHECK (octet_length(verifier) = 32),
  max_opens       int  NOT NULL CHECK (max_opens >= 1),
  opens_used      int  NOT NULL DEFAULT 0 CHECK (opens_used >= 0 AND opens_used <= max_opens),
  failed_attempts int  NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_at       timestamptz,
  last_open_at    timestamptz,
  revoked_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (transfer_id, position)
);
CREATE UNIQUE INDEX guest_link_transfer_email ON guest_link (transfer_id, lower(email));

-- A watermark code belongs to a member recipient or to a guest link, never both.
ALTER TABLE watermark_code ALTER COLUMN recipient_id DROP NOT NULL;
ALTER TABLE watermark_code ADD COLUMN guest_link_id uuid REFERENCES guest_link (id);
ALTER TABLE watermark_code ADD CONSTRAINT watermark_code_one_holder
  CHECK ((recipient_id IS NULL) <> (guest_link_id IS NULL));
CREATE UNIQUE INDEX watermark_code_guest_seq ON watermark_code (transfer_id, guest_link_id, open_seq)
  WHERE guest_link_id IS NOT NULL;

ALTER TABLE audit_event DROP CONSTRAINT audit_event_action_check;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_action_check CHECK (action IN (
  'KEY_REGISTERED', 'KEY_CHANGED', 'KEY_RESET', 'RECOVERY_USED', 'TRANSFER_CREATED',
  'TRANSFER_COMPLETED', 'POLICY_OVERRIDE', 'UNVERIFIED_RECIPIENT_OVERRIDE', 'OPEN_GRANTED',
  'OPEN_DENIED', 'DOWNLOAD_URL_ISSUED', 'RECIPIENT_REVOKED', 'TRANSFER_DELETED',
  'DECRYPT_FAILED', 'AUDIT_VERIFIED', 'WATERMARK_LOOKUP',
  'GUEST_OPEN_GRANTED', 'GUEST_OPEN_DENIED', 'GUEST_REVOKED'));

REVOKE ALL ON guest_link FROM PUBLIC;
GRANT SELECT, INSERT ON guest_link TO seyf_api;
GRANT UPDATE (wrapped_key, opens_used, failed_attempts, locked_at, last_open_at, revoked_at) ON guest_link TO seyf_api;
