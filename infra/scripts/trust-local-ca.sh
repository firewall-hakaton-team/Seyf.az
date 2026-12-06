#!/usr/bin/env bash
# Copies Caddy's local root certificate out of the running caddy container to
# infra/data/caddy-local-root.crt (git-ignored) and prints the command that
# trusts it on this OS (macOS, Windows, Linux). This script never runs sudo itself.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

OUT_DIR="$ROOT/infra/data"
OUT="$OUT_DIR/caddy-local-root.crt"
mkdir -p "$OUT_DIR"

# Git Bash on Windows rewrites arguments that look like paths (/data/... becomes C:/Program Files/Git/data/...).
# The paths below are inside the Linux container, so turn that off for these calls.
export MSYS_NO_PATHCONV=1

# Caddy creates the CA on first TLS use; touch the app origin once if needed.
for _ in $(seq 1 20); do
  if compose exec -T caddy test -s /data/caddy/pki/authorities/local/root.crt 2>/dev/null; then break; fi
  curl -sk -o /dev/null https://seyf.localhost/ || true
  sleep 1
done
compose exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > "$OUT.tmp" || true
if ! [ -s "$OUT.tmp" ]; then
  rm -f "$OUT.tmp"
  echo "could not read Caddy's root certificate (is the caddy container running?)" >&2
  exit 1
fi
mv "$OUT.tmp" "$OUT"
chmod 644 "$OUT"
# Back on for the host tools below (openssl needs /c/... converted to C:/...).
unset MSYS_NO_PATHCONV

echo "Caddy local root CA written to: $OUT"
openssl x509 -in "$OUT" -noout -subject -enddate -fingerprint -sha256 | sed 's/^/  /'
CN="$(openssl x509 -in "$OUT" -noout -subject -nameopt multiline | sed -n 's/^ *commonName *= *//p')"
THUMB="$(openssl x509 -in "$OUT" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g')"

case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*)
    WIN_OUT="$(cygpath -w "$OUT" 2>/dev/null || printf '%s' "$OUT")"
    cat <<MSG

Trust it for your Windows user (Chrome and Edge use this store; no admin rights needed). In PowerShell:

  Import-Certificate -FilePath "$WIN_OUT" -CertStoreLocation Cert:\\CurrentUser\\Root

Remove it again after the demo:

  Remove-Item Cert:\\CurrentUser\\Root\\$THUMB
MSG
    ;;
  Darwin)
    cat <<MSG

Trust it on this Mac (Chrome, Safari and curl use the System keychain):

  sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "$OUT"

Remove it again after the demo:

  sudo security delete-certificate -c "$CN" /Library/Keychains/System.keychain
MSG
    ;;
  *)
    cat <<MSG

Trust it on this Linux machine (Debian/Ubuntu; Chrome also needs it in its NSS store):

  sudo cp "$OUT" /usr/local/share/ca-certificates/seyf-local-root.crt && sudo update-ca-certificates
  certutil -d sql:\$HOME/.pki/nssdb -A -t C,, -n seyf-local-root -i "$OUT"

Remove it again after the demo:

  sudo rm /usr/local/share/ca-certificates/seyf-local-root.crt && sudo update-ca-certificates --fresh
  certutil -d sql:\$HOME/.pki/nssdb -D -n seyf-local-root
MSG
    ;;
esac

cat <<MSG

Firefox keeps its own store: Settings > Privacy & Security > Certificates > Import.
Node tools in tools/ read this file themselves; no system trust is needed for them.
The CA lives in the caddy-data volume: 'docker compose down -v' creates a new one.
MSG
