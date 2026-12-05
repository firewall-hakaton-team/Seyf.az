-- 001_init.sql — Seyf schema, forward-only.
-- Applied by `node dist/migrate.js` as seyf_owner (DATABASE_OWNER_URL). The runtime role
-- seyf_api receives only the privileges listed at the bottom.

CREATE TABLE app_user (
  id           uuid PRIMARY KEY,                                   -- Keycloak sub
  email        text NOT NULL CHECK (octet_length(email) <= 320),
  display_name text NOT NULL CHECK (octet_length(display_name) <= 400),
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at   timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX app_user_email_lower ON app_user (lower(email));

CREATE TABLE user_key (
  user_id    uuid PRIMARY KEY REFERENCES app_user (id),
  key_record bytea NOT NULL CHECK (octet_length(key_record) = 106), -- KR, verbatim
  kr_sig     bytea NOT NULL CHECK (octet_length(kr_sig) = 64),
  backup     bytea NOT NULL CHECK (octet_length(backup) = 104),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE transfer (
  id                uuid PRIMARY KEY,                               -- UUIDv4 from the sender's client
  owner_id          uuid NOT NULL REFERENCES app_user (id),
  object_key        uuid NOT NULL UNIQUE,                           -- random, never derived from input
  manifest          bytea NOT NULL CHECK (octet_length(manifest) BETWEEN 2 AND 16384),
  manifest_sig      bytea NOT NULL CHECK (octet_length(manifest_sig) = 64),
  meta_ct           bytea NOT NULL CHECK (octet_length(meta_ct) BETWEEN 40 AND 4096),
  ct_len            bigint NOT NULL CHECK (ct_len >= 0 AND ct_len <= 115343360),
  label             text NOT NULL CHECK (label IN ('public', 'internal', 'confidential', 'strictly-confidential')),
  verdict           text NOT NULL CHECK (verdict IN ('clean', 'flagged', 'not-scanned')),
  verdict_rules     text[] NOT NULL DEFAULT '{}',
  override_reason   text CHECK (override_reason IS NULL
                                OR override_reason IN ('business-need-approved', 'false-positive', 'recipient-authorised')),
  created_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at        timestamptz NOT NULL,
  completed_at      timestamptz,
  etag              text,
  deleted_at        timestamptz,                                    -- sweep: sealed keys nulled
  object_deleted_at timestamptz                                     -- sweep: object removed from the store
);
CREATE INDEX transfer_owner ON transfer (owner_id, created_at DESC);
CREATE INDEX transfer_sweep ON transfer (expires_at) WHERE deleted_at IS NULL;

CREATE TABLE recipient (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id  uuid NOT NULL REFERENCES transfer (id),
  user_id      uuid NOT NULL REFERENCES app_user (id),
  position     int  NOT NULL CHECK (position >= 0),
  sealed_key   bytea CHECK (sealed_key IS NULL OR octet_length(sealed_key) = 113), -- NULL after revoke, reset or deletion
  max_opens    int  NOT NULL CHECK (max_opens >= 1),
  opens_used   int  NOT NULL DEFAULT 0 CHECK (opens_used >= 0 AND opens_used <= max_opens),
  last_open_at timestamptz,
  revoked_at   timestamptz,
  UNIQUE (transfer_id, user_id),
  UNIQUE (transfer_id, position)
);
CREATE INDEX recipient_user ON recipient (user_id);

CREATE TABLE audit_event (
  seq       bigint PRIMARY KEY CHECK (seq >= 1),                    -- head + 1 under the advisory lock; not a sequence
  ts        timestamptz NOT NULL,                                   -- millisecond precision, hashed as ISO-8601 UTC
  actor     uuid,
  action    text NOT NULL CHECK (action IN (
              'KEY_REGISTERED', 'KEY_CHANGED', 'KEY_RESET', 'RECOVERY_USED', 'TRANSFER_CREATED',
              'TRANSFER_COMPLETED', 'POLICY_OVERRIDE', 'UNVERIFIED_RECIPIENT_OVERRIDE', 'OPEN_GRANTED',
              'OPEN_DENIED', 'DOWNLOAD_URL_ISSUED', 'RECIPIENT_REVOKED', 'TRANSFER_DELETED',
              'DECRYPT_FAILED', 'AUDIT_VERIFIED', 'WATERMARK_LOOKUP')),
  detail    jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object'), -- ids and enums only
  prev_hash bytea NOT NULL UNIQUE CHECK (octet_length(prev_hash) = 32),
  hash      bytea NOT NULL UNIQUE CHECK (octet_length(hash) = 32)
);

CREATE TABLE watermark_code (
  code         text PRIMARY KEY CHECK (code ~ '^[0-9A-HJKMNP-TV-Z]{10,32}$'),
  transfer_id  uuid NOT NULL REFERENCES transfer (id),
  recipient_id uuid NOT NULL REFERENCES app_user (id),
  open_seq     int  NOT NULL CHECK (open_seq >= 1),
  issued_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (transfer_id, recipient_id, open_seq)
);

-- The audit log is append-only, even for a role that somehow gained UPDATE/DELETE.
CREATE FUNCTION audit_event_append_only() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_event is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER audit_event_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_event
  FOR EACH ROW EXECUTE FUNCTION audit_event_append_only();
CREATE TRIGGER audit_event_no_truncate
  BEFORE TRUNCATE ON audit_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit_event_append_only();

-- Runtime role: least privilege.
REVOKE ALL ON app_user, user_key, transfer, recipient, audit_event, watermark_code FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO seyf_api;
GRANT SELECT, INSERT, UPDATE         ON app_user       TO seyf_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON user_key       TO seyf_api;
GRANT SELECT, INSERT, UPDATE         ON transfer       TO seyf_api;
GRANT SELECT, INSERT, UPDATE         ON recipient      TO seyf_api;
GRANT SELECT, INSERT                 ON audit_event    TO seyf_api;
GRANT SELECT, INSERT                 ON watermark_code TO seyf_api;
