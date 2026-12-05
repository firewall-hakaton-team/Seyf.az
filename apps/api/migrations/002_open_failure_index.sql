-- 002_open_failure_index.sql — forward-only.
-- Backs the failed-open lockout: counts a caller's recent OPEN_DENIED events without a table scan.
CREATE INDEX audit_event_open_denied ON audit_event (actor, ts) WHERE action = 'OPEN_DENIED';
