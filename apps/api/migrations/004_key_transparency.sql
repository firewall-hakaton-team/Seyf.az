-- Key transparency log (#27): every key registration and reset, append-only and hash-chained,
-- each entry signed by the server. Browsers verify the chain and accept a directory key only if it
-- is the newest logged key for that user, so a key swapped in user_key without an entry is refused.
CREATE TABLE key_transparency (
  seq       bigint PRIMARY KEY CHECK (seq >= 1),
  ts        timestamptz NOT NULL,
  user_id   uuid NOT NULL REFERENCES app_user (id),
  kind      text NOT NULL CHECK (kind IN ('REGISTERED', 'RESET')),
  kr_hash   bytea CHECK (kr_hash IS NULL OR octet_length(kr_hash) = 32), -- SHA-256 of the key record; NULL for RESET
  prev_hash bytea NOT NULL UNIQUE CHECK (octet_length(prev_hash) = 32),
  hash      bytea NOT NULL UNIQUE CHECK (octet_length(hash) = 32),
  sig       bytea NOT NULL CHECK (octet_length(sig) = 64),
  CHECK ((kind = 'REGISTERED') = (kr_hash IS NOT NULL))
);
CREATE INDEX key_transparency_user ON key_transparency (user_id, seq);

CREATE FUNCTION key_transparency_append_only() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'key_transparency is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END
$$;
CREATE TRIGGER key_transparency_no_update_delete
  BEFORE UPDATE OR DELETE ON key_transparency
  FOR EACH ROW EXECUTE FUNCTION key_transparency_append_only();
CREATE TRIGGER key_transparency_no_truncate
  BEFORE TRUNCATE ON key_transparency
  FOR EACH STATEMENT EXECUTE FUNCTION key_transparency_append_only();

REVOKE ALL ON key_transparency FROM PUBLIC;
GRANT SELECT, INSERT ON key_transparency TO seyf_api;
