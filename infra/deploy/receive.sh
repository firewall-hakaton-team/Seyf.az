#!/usr/bin/env bash
# Runs on the server as the forced command of the CI deploy key (authorized_keys command="...").
# stdin: a gzipped tar with images.env (the three image digests in GHCR plus this CI run's
# short-lived registry token) and files.tar (compose files and infra/ from the commit). Pulls the
# images (only changed layers), unpacks a new release, starts it, waits for every service to be
# healthy, and rolls back to the previous release if it is not.
# Installed by hand at /opt/seyf/bin/receive.sh (root-owned, so CI cannot change it); reinstall after edits.
set -euo pipefail
BASE=/opt/seyf
REL="$(date -u +%Y%m%d%H%M%S)"
DIR="$BASE/releases/$REL"
log() { echo "[seyf-deploy] $*"; }

mkdir -p "$DIR"
trap 'rm -rf "$DIR"' ERR
tar -xz -C "$DIR"
tagof() { case "$1" in seyf/keycloak) echo 26.8.2-local ;; *) echo local ;; esac; }
# Read the manifest without evaluating it.
val() { grep -E "^$1=" "$DIR/images.env" | head -n1 | cut -d= -f2- || true; }
IMAGES="seyf/api seyf/caddy seyf/keycloak"
PAIRS="seyf/api:IMAGE_API seyf/caddy:IMAGE_CADDY seyf/keycloak:IMAGE_KEYCLOAK"
# Optional images: present only in bundles from commits that have the service.
if [[ -n "$(val IMAGE_SANDBOX)" ]]; then IMAGES="$IMAGES seyf/sandbox"; PAIRS="$PAIRS seyf/sandbox:IMAGE_SANDBOX"; fi
for pair in $PAIRS; do
  k="${pair#*:}"
  [[ "$(val "$k")" =~ ^ghcr\.io/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$ ]] || { log "bad image reference for $k"; rm -rf "$DIR"; exit 1; }
done
# A throwaway registry login: the token expires when the CI run ends and is deleted here anyway.
export DOCKER_CONFIG="$(mktemp -d)"
trap 'rm -rf "$DOCKER_CONFIG"; rm -rf "$DIR"' ERR
val REGISTRY_TOKEN | docker login ghcr.io -u "$(val REGISTRY_USER)" --password-stdin >/dev/null
for pair in $PAIRS; do
  ref="$(val "${pair#*:}")"
  docker pull -q "$ref" >/dev/null
  docker tag "$ref" "${pair%%:*}:$(tagof "${pair%%:*}")"
done
docker logout ghcr.io >/dev/null 2>&1 || true
rm -rf "$DOCKER_CONFIG"; unset DOCKER_CONFIG
trap 'rm -rf "$DIR"' ERR
rm -f "$DIR/images.env"
log "images pulled"
# Keep each release's images under its own tag, so a rollback starts the old code, not the new.
for i in $IMAGES; do docker tag "$i:$(tagof "$i")" "$i:rel-$REL"; done
# An older release may lack an optional image (it had no such service): skip what it does not have.
use_release() { for i in $IMAGES; do docker image inspect "$i:rel-$1" >/dev/null 2>&1 && docker tag "$i:rel-$1" "$i:$(tagof "$i")"; done; return 0; }
tar -xf "$DIR/files.tar" -C "$DIR" && rm -f "$DIR/files.tar"
ln -sf "$BASE/shared/.env" "$DIR/.env"

DOMAIN="$(grep -E '^SEYF_DOMAIN=' "$BASE/shared/.env" | cut -d= -f2-)"
APP_HOST="$(grep -E '^SEYF_APP_HOST=' "$BASE/shared/.env" | cut -d= -f2- || true)"
# The realm file is imported on first start only; render its app URL (the app host, else the domain).
sed -i "s#https://seyf.localhost#https://${APP_HOST:-$DOMAIN}#g" "$DIR/infra/keycloak/realm-seyf.json"

PREV="$(readlink -f "$BASE/current" 2>/dev/null || true)"
# Compose always runs through the fixed link $BASE/live, never a release path: bind-mount sources then
# stay the same between releases, so services whose image and config did not change keep running.
LIVE="$BASE/live"
up() {
  ln -sfn "$1" "$LIVE"
  docker compose --project-directory "$LIVE" -f "$LIVE/compose.yaml" -f "$LIVE/infra/deploy/compose.prod.yaml" \
    up -d --no-build --remove-orphans --wait --wait-timeout 300
}

trap - ERR
log "starting release $REL"
if up "$DIR"; then
  ln -sfn "$DIR" "$BASE/current"
  if [ -f "$BASE/shared/.needs-seed" ]; then
    (cd "$DIR" && bash infra/scripts/seed-users.sh) && rm -f "$BASE/shared/.needs-seed"
  fi
  log "release $REL is live"
  for old in $(ls -1dt "$BASE"/releases/* | tail -n +6); do
    for i in $IMAGES; do docker rmi "$i:rel-$(basename "$old")" >/dev/null 2>&1 || true; done
    rm -rf "$old" 2>/dev/null || log "could not remove $(basename "$old"); remove it as root"
  done
  docker image prune -f >/dev/null || true
else
  log "release $REL failed its health checks"
  docker compose --project-directory "$LIVE" -f "$LIVE/compose.yaml" -f "$LIVE/infra/deploy/compose.prod.yaml" ps -a || true
  if [ -n "$PREV" ] && [ -d "$PREV" ]; then
    log "rolling back to $(basename "$PREV")"
    use_release "$(basename "$PREV")" && up "$PREV" || true
  else
    # Nothing to roll back to: stop the failed release, or its restarting containers keep
    # recreating bind-mount paths (as root) inside the folder removed below.
    docker compose --project-directory "$LIVE" -f "$LIVE/compose.yaml" -f "$LIVE/infra/deploy/compose.prod.yaml" down || true
  fi
  for i in $IMAGES; do docker rmi "$i:rel-$REL" >/dev/null 2>&1 || true; done
  rm -rf "$DIR"
  exit 1
fi
