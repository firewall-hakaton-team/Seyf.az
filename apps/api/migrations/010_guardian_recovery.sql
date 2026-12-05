-- 010_guardian_recovery.sql — forward-only. Guardian recovery (docs/crypto-spec.md section 15).
-- The server keeps the guardian backup and the sealed shares as opaque bytes. It holds no share in the
-- clear, no guardian code and no request private key, so nothing here can rebuild a key.

-- One setup per member is live at a time. Replacing or removing a setup wipes its backup and shares.
CREATE TABLE recovery_setup (
  id               uuid PRIMARY KEY,                                  -- UUIDv4 from the owner's client
  owner_id         uuid NOT NULL REFERENCES app_user (id),
  guardian_backup  bytea CHECK (guardian_backup IS NULL OR octet_length(guardian_backup) = 104),
  created_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_at       timestamptz,
  CHECK ((removed_at IS NULL) = (guardian_backup IS NOT NULL))
);
CREATE UNIQUE INDEX recovery_setup_live ON recovery_setup (owner_id) WHERE removed_at IS NULL;

-- One sealed share per guardian (crypto_box_seal to the guardian's x_pk). Deleted with the setup.
CREATE TABLE recovery_share (
  setup_id      uuid NOT NULL REFERENCES recovery_setup (id),
  guardian_id   uuid NOT NULL REFERENCES app_user (id),
  sealed_share  bytea NOT NULL CHECK (octet_length(sealed_share) = 114),
  PRIMARY KEY (setup_id, guardian_id)
);
CREATE INDEX recovery_share_guardian ON recovery_share (guardian_id);

-- A request from a new device: a one-time X25519 public key. Open while closed_at is NULL and not expired.
CREATE TABLE recovery_request (
  id            uuid PRIMARY KEY,                                     -- UUIDv4 from the new device
  setup_id      uuid NOT NULL REFERENCES recovery_setup (id),
  owner_id      uuid NOT NULL REFERENCES app_user (id),
  request_pk    bytea NOT NULL CHECK (octet_length(request_pk) = 32),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at    timestamptz NOT NULL,
  released_at   timestamptz,
  closed_at     timestamptz,
  close_reason  text CHECK (close_reason IN ('cancelled', 'replaced', 'removed')),
  CHECK ((closed_at IS NULL) = (close_reason IS NULL)),
  CHECK (expires_at > created_at)
);
CREATE INDEX recovery_request_owner ON recovery_request (owner_id, created_at DESC);
CREATE INDEX recovery_request_setup ON recovery_request (setup_id);

-- One answer per guardian per request. An approval carries the share re-sealed to request_pk.
CREATE TABLE recovery_approval (
  request_id      uuid NOT NULL REFERENCES recovery_request (id),
  guardian_id     uuid NOT NULL REFERENCES app_user (id),
  decision        text NOT NULL CHECK (decision IN ('approved', 'refused')),
  released_share  bytea CHECK (released_share IS NULL OR octet_length(released_share) = 114),
  decided_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (request_id, guardian_id),
  CHECK (decision = 'approved' OR released_share IS NULL)
);

ALTER TABLE audit_event DROP CONSTRAINT audit_event_action_check;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_action_check CHECK (action IN (
  'KEY_REGISTERED', 'KEY_CHANGED', 'KEY_RESET', 'RECOVERY_USED', 'TRANSFER_CREATED',
  'TRANSFER_COMPLETED', 'POLICY_OVERRIDE', 'UNVERIFIED_RECIPIENT_OVERRIDE', 'OPEN_GRANTED',
  'OPEN_DENIED', 'DOWNLOAD_URL_ISSUED', 'RECIPIENT_REVOKED', 'TRANSFER_DELETED',
  'DECRYPT_FAILED', 'AUDIT_VERIFIED', 'WATERMARK_LOOKUP',
  'GUEST_OPEN_GRANTED', 'GUEST_OPEN_DENIED', 'GUEST_REVOKED', 'RECEIPT_SIGNED',
  'APPROVAL_REQUESTED', 'APPROVED', 'REJECTED',
  'REQUEST_LINK_CREATED', 'REQUEST_LINK_REVOKED', 'REQUEST_UPLOAD',
  'RECOVERY_SETUP', 'RECOVERY_REQUESTED', 'RECOVERY_APPROVED', 'RECOVERY_REFUSED', 'RECOVERY_RELEASED'));

REVOKE ALL ON recovery_setup, recovery_share, recovery_request, recovery_approval FROM PUBLIC;
GRANT SELECT, INSERT ON recovery_setup TO seyf_api;
GRANT UPDATE (guardian_backup, removed_at) ON recovery_setup TO seyf_api;
GRANT SELECT, INSERT, DELETE ON recovery_share TO seyf_api;
GRANT SELECT, INSERT ON recovery_request TO seyf_api;
GRANT UPDATE (released_at, closed_at, close_reason) ON recovery_request TO seyf_api;
GRANT SELECT, INSERT ON recovery_approval TO seyf_api;
GRANT UPDATE (released_share) ON recovery_approval TO seyf_api;
