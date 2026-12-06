#!/usr/bin/env bash
# One command: secrets, build, start, wait for health, seed users, print URLs.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

if [[ ! -f "$ROOT/.env" ]]; then
  "$ROOT/infra/scripts/gen-env.sh"
else
  # An older .env may lack variables added since; append only those, never touch existing values.
  "$ROOT/infra/scripts/gen-env.sh" --add-missing
fi

# Optional: SEYF_HTTP_PORT in the environment or in .env (compose reads it there too) moves the HTTP redirect off 80.
SEYF_HTTP_PORT=${SEYF_HTTP_PORT:-$(sed -n 's/^SEYF_HTTP_PORT=//p' "$ROOT/.env" | tail -1)}
for port in 443 "${SEYF_HTTP_PORT:-80}"; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1 && \
     ! compose ps --status running caddy 2>/dev/null | grep -q caddy; then
    echo "port $port is already in use on this machine; stop that service first" >&2
    exit 1
  fi
done

compose up -d --build --wait --wait-timeout 420
"$ROOT/infra/scripts/seed-users.sh"
"$ROOT/infra/scripts/trust-local-ca.sh" >/dev/null

cat <<MSG

Seyf is up.
  App      https://seyf.localhost
  Auth     https://seyf.localhost/auth/realms/seyf/account
  Store    https://s3.seyf.localhost   (presigned URLs only)
  Viewer   https://view.seyf.localhost (framed by the app only)
  Mail     https://mail.seyf.localhost (demo mail catcher; user demo, password MAIL_UI_PASSWORD in .env)

Demo users: leyla, rauf, kamran, audit, admin (@seyf.local), password = DEMO_USER_PASSWORD in .env
Trust the local CA once:  infra/scripts/trust-local-ca.sh   (prints the sudo command)
Checks:                    node tools/security-check/run.mjs
                           node tools/blindness/run.mjs <canary>
Stop (keep data):          docker compose down
MSG
