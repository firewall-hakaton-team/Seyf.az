#!/usr/bin/env bash
# Creates the demo users in realm "seyf" with kcadm inside the keycloak
# container (http://localhost:8080, never through the proxy), using the
# bootstrap admin from .env. Idempotent: existing users are updated, the
# password is reset to DEMO_USER_PASSWORD (non-temporary), roles are re-granted.
# Secrets travel on stdin into the container, never on a host command line.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

ADMIN_USER="$(env_get KC_BOOTSTRAP_ADMIN_USERNAME)"
ADMIN_PW="$(env_get KC_BOOTSTRAP_ADMIN_PASSWORD)"
DEMO_PW="$(env_get DEMO_USER_PASSWORD)"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WIN_CLIENT="$(node -e 'const r=require(process.argv[1]);process.stdout.write(JSON.stringify(r.clients.find((c)=>c.clientId==="seyf-windows")))' "$ROOT/infra/keycloak/realm-seyf.json")"

{
  printf 'ADMIN_USER=%s\nADMIN_PW=%s\nDEMO_PW=%s\nWIN_CLIENT=%s\n' \
    "$(shell_quote "$ADMIN_USER")" "$(shell_quote "$ADMIN_PW")" "$(shell_quote "$DEMO_PW")" "$(shell_quote "$WIN_CLIENT")"
  cat <<'INNER'
set -euo pipefail
K=/opt/keycloak/bin/kcadm.sh
CFG="$(mktemp /tmp/kcadm.XXXXXX)"
trap 'rm -f "$CFG"' EXIT
kc() { "$K" "$@" --config "$CFG"; }

kc config credentials --server http://localhost:8080 --realm master \
  --user "$ADMIN_USER" --password "$ADMIN_PW" >/dev/null

# username|first name|last name|realm role (or -)
USERS='leyla|Leyla|Aliyeva|-
rauf|Rauf|Huseynov|-
kamran|Kamran|Mammadov|-
nigar|Nigar|Hasanova|seyf-approver
audit|Aysel|Auditor|seyf-auditor
admin|Seyf|Administrator|seyf-admin'

printf '%s\n' "$USERS" | while IFS='|' read -r u first last role; do
  id="$(kc get users -r seyf -q username="$u" -q exact=true --fields id --format csv --noquotes)"
  if [ -z "$id" ]; then
    kc create users -r seyf -s username="$u" -s email="$u@seyf.local" \
      -s firstName="$first" -s lastName="$last" -s enabled=true -s emailVerified=true >/dev/null
    state=created
  else
    kc update "users/$id" -r seyf -s email="$u@seyf.local" -s firstName="$first" \
      -s lastName="$last" -s enabled=true -s emailVerified=true
    state=updated
  fi
  kc set-password -r seyf --username "$u" --new-password "$DEMO_PW"
  if [ "$role" != "-" ]; then
    kc add-roles -r seyf --uusername "$u" --rolename "$role"
  fi
  echo "  $u@seyf.local  $state${role:+, role $role}" | sed 's/, role -$//'
done

# Realms imported before the Windows client existed lack it; add it once (docs/windows-client.md).
if [ -z "$(kc get clients -r seyf -q clientId=seyf-windows --fields id --format csv --noquotes)" ]; then
  printf '%s' "$WIN_CLIENT" | kc create clients -r seyf -f - >/dev/null
  echo "  client seyf-windows created"
fi

# Realms imported before the Seyf sign-in theme (#75) still show Keycloak's own page; switch them once.
if [ "$(kc get realms/seyf --fields loginTheme --format csv --noquotes)" != "seyf" ]; then
  kc update realms/seyf -s loginTheme=seyf
  echo "  realm seyf: sign-in theme set"
fi
INNER
} | compose exec -T keycloak bash -s

echo "demo users ready in realm seyf (password: DEMO_USER_PASSWORD in .env)"
