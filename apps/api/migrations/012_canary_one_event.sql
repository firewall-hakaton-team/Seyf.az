-- 012_canary_one_event.sql — forward-only. One CANARY_TRIGGERED per opening of a file.
-- Word fetches the canary URL several times within a fraction of a second for one opening
-- (WebDAV discovery, OPTIONS, GET, HEAD). Hits within a minute of the last recorded one are the same opening.
ALTER TABLE transfer_canary ADD COLUMN last_trigger_at timestamptz;
GRANT UPDATE (last_trigger_at) ON transfer_canary TO seyf_api;
