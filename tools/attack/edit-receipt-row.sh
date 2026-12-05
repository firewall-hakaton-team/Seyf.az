#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tid="${1:-}"
DB="${SEYF_DB:-seyf}"
[[ "$tid" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ ]] || { echo "usage: $0 <transferId>" >&2; exit 2; }

docker compose --project-directory "$ROOT" exec -T postgres \
  psql -X -v ON_ERROR_STOP=1 -U seyf_owner -d "$DB" -v tid="$tid" <<'SQL'
SELECT count(*) >= 1 AS found FROM receipt WHERE transfer_id = :'tid'::uuid \gset
\if :found
UPDATE receipt SET body = set_byte(body, 151, get_byte(body, 151) # 1) WHERE transfer_id = :'tid'::uuid;
\else
DO $$ BEGIN RAISE EXCEPTION 'no receipt for that transfer'; END $$;
\endif
SQL
echo "moved the signed open time of every receipt of transfer $tid by 1 ms; the sender's Sent page must now show the receipt as invalid"