#!/usr/bin/env bash
# Attack: a database administrator rewrites history. As the owner role (or a
# superuser), disable the audit trigger, change one row's detail, re-enable.
# Expected: GET /api/audit/verify (as audit@seyf.local) reports the chain
# broken at this seq; clients that remembered a later head also notice.
#
#   tools/attack/edit-audit-row.sh <seq>
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
seq="${1:-}"
DB="${SEYF_DB:-seyf}"
[[ "$seq" =~ ^[0-9]+$ ]] || { echo "usage: $0 <seq (integer)>" >&2; exit 2; }

docker compose --project-directory "$ROOT" exec -T postgres \
  psql -X -v ON_ERROR_STOP=1 -U seyf_owner -d "$DB" -v seq="$seq" <<'SQL'
SELECT count(*) = 1 AS found FROM audit_event WHERE seq = :'seq'::bigint \gset
\if :found
BEGIN;
SELECT seq, action, detail FROM audit_event WHERE seq = :'seq'::bigint;
ALTER TABLE audit_event DISABLE TRIGGER USER;
UPDATE audit_event
   SET detail = jsonb_set(detail, '{tampered}', 'true'::jsonb, true)
 WHERE seq = :'seq'::bigint;
ALTER TABLE audit_event ENABLE TRIGGER USER;
SELECT seq, action, detail FROM audit_event WHERE seq = :'seq'::bigint;
COMMIT;
\else
DO $$ BEGIN RAISE EXCEPTION 'no audit_event row with that seq'; END $$;
\endif
SQL
echo "edited audit_event seq=$seq in database $DB; now run the auditor's chain verification"
