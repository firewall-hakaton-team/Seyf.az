CREATE TABLE drive_file (
  id                 uuid PRIMARY KEY,
  owner_id           uuid NOT NULL REFERENCES app_user (id),
  parent_id          uuid,
  encrypted_key      text NOT NULL CHECK (octet_length(encrypted_key) BETWEEN 4 AND 1368),
  encrypted_name     text NOT NULL CHECK (octet_length(encrypted_name) BETWEEN 4 AND 5464),
  name_hash          text NOT NULL CHECK (name_hash ~ '^[0-9a-f]{16,128}$'),
  mime               text NOT NULL CHECK (octet_length(mime) BETWEEN 1 AND 255),
  size               bigint,
  chunks             int,
  chunks_stored      int,
  cipher             text NOT NULL CHECK (octet_length(cipher) BETWEEN 1 AND 64),
  sha256             text CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{32,128}$'),
  file_modified_at   timestamptz NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_upload_at timestamptz,
  UNIQUE (id, owner_id),
  UNIQUE NULLS NOT DISTINCT (owner_id, parent_id, name_hash),
  FOREIGN KEY (parent_id, owner_id) REFERENCES drive_file (id, owner_id),
  CHECK (parent_id IS NULL OR parent_id <> id),
  CHECK (
    (mime = 'dir' AND size IS NULL AND chunks IS NULL AND chunks_stored IS NULL
                  AND finished_upload_at IS NULL AND sha256 IS NULL)
    OR
    (mime <> 'dir' AND size IS NOT NULL AND size >= 0 AND chunks IS NOT NULL AND chunks >= 1
                   AND chunks_stored IS NOT NULL AND chunks_stored BETWEEN 0 AND chunks
                   AND ((finished_upload_at IS NULL) = (chunks_stored < chunks)))
  )
);
CREATE INDEX drive_file_parent ON drive_file (owner_id, parent_id);
CREATE INDEX drive_file_child ON drive_file (parent_id) WHERE parent_id IS NOT NULL;

CREATE TABLE drive_chunk (
  file_id    uuid NOT NULL REFERENCES drive_file (id),
  idx        int  NOT NULL CHECK (idx >= 0),
  size       int  NOT NULL CHECK (size >= 1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (file_id, idx)
);

CREATE TABLE drive_token (
  file_id uuid NOT NULL REFERENCES drive_file (id),
  tag     text NOT NULL CHECK (tag ~ '^[0-9a-f]{16,128}$'),
  weight  int  NOT NULL CHECK (weight BETWEEN 1 AND 10000),
  PRIMARY KEY (file_id, tag)
);
CREATE INDEX drive_token_tag ON drive_token (tag);

REVOKE ALL ON drive_file, drive_chunk, drive_token FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON drive_file TO seyf_api;
GRANT UPDATE (parent_id, encrypted_name, name_hash, chunks_stored, file_modified_at, finished_upload_at) ON drive_file TO seyf_api;
GRANT SELECT, INSERT, DELETE ON drive_chunk TO seyf_api;
GRANT SELECT, INSERT, DELETE ON drive_token TO seyf_api;
