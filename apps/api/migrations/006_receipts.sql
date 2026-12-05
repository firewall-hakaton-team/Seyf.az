ALTER TABLE transfer ADD COLUMN receipt_requested boolean NOT NULL DEFAULT false;

CREATE TABLE receipt (
  transfer_id uuid NOT NULL,
  user_id     uuid NOT NULL,
  body        bytea NOT NULL CHECK (octet_length(body) = 152),
  sig         bytea NOT NULL CHECK (octet_length(sig) = 64),
  created_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (transfer_id, user_id),
  FOREIGN KEY (transfer_id, user_id) REFERENCES recipient (transfer_id, user_id)
);

ALTER TABLE audit_event DROP CONSTRAINT audit_event_action_check;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_action_check CHECK (action IN (
  'KEY_REGISTERED', 'KEY_CHANGED', 'KEY_RESET', 'RECOVERY_USED', 'TRANSFER_CREATED',
  'TRANSFER_COMPLETED', 'POLICY_OVERRIDE', 'UNVERIFIED_RECIPIENT_OVERRIDE', 'OPEN_GRANTED',
  'OPEN_DENIED', 'DOWNLOAD_URL_ISSUED', 'RECIPIENT_REVOKED', 'TRANSFER_DELETED',
  'DECRYPT_FAILED', 'AUDIT_VERIFIED', 'WATERMARK_LOOKUP',
  'GUEST_OPEN_GRANTED', 'GUEST_OPEN_DENIED', 'GUEST_REVOKED', 'RECEIPT_SIGNED'));

REVOKE ALL ON receipt FROM PUBLIC;
GRANT SELECT, INSERT ON receipt TO seyf_api;
