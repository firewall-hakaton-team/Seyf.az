-- 013_sandbox_reputation.sql — forward-only. What antivirus engines already know about a submitted file,
-- looked up by its SHA-256 only (the file is never uploaded). Counts, a family label and a link; no bytes.
ALTER TABLE sandbox_submission ADD COLUMN reputation jsonb;
GRANT UPDATE (reputation) ON sandbox_submission TO seyf_api;
