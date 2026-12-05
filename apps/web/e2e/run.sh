#!/bin/sh
# Browser verification of apps/web + apps/viewer under the production CSPs (adapted to local ports).
# Not part of any production build. Needs: npx playwright install chromium.
#   1) harness build (auth bypassed) → full send/open/scan/render/tamper/key-swap/audit suite
#   2) production-mode build + mock OIDC → real sign-in path, memory-only tokens, 401 wipe
set -e
cd "$(dirname "$0")/../../.."
OUT="${TMPDIR:-/tmp}/seyf-e2e"; rm -rf "$OUT"; mkdir -p "$OUT/shots"
LOCAL="VITE_APP_ORIGIN=http://127.0.0.1:5173 VITE_VIEWER_ORIGIN=http://127.0.0.1:5174 VITE_OIDC_AUTHORITY=http://127.0.0.1:5177/realms/seyf"
(cd apps/web && env $LOCAL SEYF_HARNESS_OUT="$OUT/web-harness" npx vite build --mode harness >/dev/null)
(cd apps/web && env $LOCAL npx vite build --outDir "$OUT/web-localprod" --emptyOutDir >/dev/null)
(cd apps/viewer && VITE_APP_ORIGIN=http://127.0.0.1:5173 npx vite build --outDir "$OUT/viewer" --emptyOutDir >/dev/null)
export SEYF_SHOTS="$OUT/shots/"
node apps/web/e2e/server.mjs "$OUT/web-harness" "$OUT/viewer" & PID=$!; sleep 1
node apps/web/e2e/e2e.mjs || true; kill $PID; sleep 0.5
node apps/web/e2e/server.mjs "$OUT/web-localprod" "$OUT/viewer" & PID=$!; sleep 1
node apps/web/e2e/oidc.mjs || true; kill $PID
echo "screenshots: $OUT/shots"
