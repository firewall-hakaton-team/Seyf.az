#!/usr/bin/env bash
# Copies Caddy's local root certificate out of the running caddy container to
# infra/data/caddy-local-root.crt (git-ignored) and prints the command that
# trusts it on macOS. This script never runs sudo itself.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

OUT_DIR="$ROOT/infra/data"
OUT="$OUT_DIR/caddy-local-root.crt"
mkdir -p "$OUT_DIR"

# Caddy creates the CA on first TLS use; touch the app origin once if needed.
for _ in $(seq 1 20); do
  if compose exec -T caddy test -s /data/caddy/pki/authorities/local/root.crt 2>/dev/null; then break; fi
  curl -sk -o /dev/null https://seyf.localhost/ || true
  sleep 1
done
compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > "$OUT"
chmod 644 "$OUT"

echo "Caddy local root CA written to: $OUT"
openssl x509 -in "$OUT" -noout -subject -enddate -fingerprint -sha256 | sed 's/^/  /'
cat <<MSG

Trust it on this Mac (Chrome, Safari and curl use the System keychain):

  sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "$OUT"

Remove it again after the demo:

  sudo security delete-certificate -c "$(openssl x509 -in "$OUT" -noout -subject -nameopt multiline | sed -n 's/^ *commonName *= *//p')" /Library/Keychains/System.keychain

Firefox keeps its own store: Settings > Privacy & Security > Certificates > Import.
Node tools in tools/ read this file themselves; no system trust is needed for them.
The CA lives in the caddy-data volume: 'docker compose down -v' creates a new one.
MSG
