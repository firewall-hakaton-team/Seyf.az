#!/usr/bin/env bash
# Attack: replay the one-time open. Needs a recipient's access token.
#   TOKEN=$(node tools/smoke/oidc-login.mjs rauf --print-token) \
#     tools/attack/replay-open.sh <transferId>
# Expected (max_opens = 1): first POST 200 (or 410 if already opened), every
# later POST 410 GONE with no key; GET and HEAD 405; nothing changes on refusal.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
id="${1:-}"
[[ "$id" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ ]] || { echo "usage: TOKEN=... $0 <transferId>" >&2; exit 2; }
: "${TOKEN:?set TOKEN to an access token of the recipient}"
CA="$ROOT/infra/data/caddy-local-root.crt"
[[ -s "$CA" ]] || "$ROOT/infra/scripts/trust-local-ca.sh" >/dev/null
URL="https://seyf.localhost/api/transfers/$id/open"

# The token goes in a header file, never on the command line.
hdr="$(mktemp)"; trap 'rm -f "$hdr"' EXIT
printf 'Authorization: Bearer %s\n' "$TOKEN" > "$hdr"

call() { curl -sS --cacert "$CA" -o /dev/null -w '%{http_code}' -H @"$hdr" "$@"; }
fail=0
EMPTY_JSON='{}'
for i in 1 2 3; do
  code="$(call -X POST -H 'content-type: application/json' --data "$EMPTY_JSON" "$URL")"
  echo "POST open #$i -> $code"
  if (( i > 1 )) && [[ "$code" != 410 ]]; then fail=1; fi
done
for m in GET HEAD; do
  if [[ $m == HEAD ]]; then code="$(call -I "$URL")"; else code="$(call "$URL")"; fi
  echo "$m open -> $code"
  [[ "$code" == 405 ]] || fail=1
done
(( fail == 0 )) && echo "PASS: no replay" || { echo "FAIL: replay or wrong method handling"; exit 1; }
