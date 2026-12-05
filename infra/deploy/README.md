# Server deploy

CI (`.github/workflows/deploy.yml`) builds the images, pushes them to GHCR and hands the server a small
bundle over SSH. `receive.sh` (installed by hand, root-owned, at `/opt/seyf/bin/receive.sh`) pulls the
images by digest, points `/opt/seyf/live` at the new release, runs `docker compose up --wait`, and rolls
back to the previous release if health checks fail. The newest 5 releases are kept.

- **Only changed services restart.** Compose always runs through the fixed `/opt/seyf/live` link, and
  images are built reproducibly, so a service whose image and config did not change keeps running.
- **Bind-mounted config is not a deploy trigger.** An edit that only touches `infra/keycloak/realm-seyf.json`
  or `infra/postgres/init` does not recreate anything. Keycloak skips an existing realm on import and the
  init scripts only run on an empty volume anyway: apply realm changes with `kcadm`, not by a deploy.
- **Old releases may still be mounted.** A container that was not recreated keeps the mounts of the release
  it started in. When that release leaves the newest-5 window its files are deleted; the container keeps
  running, and its next restart resolves `/opt/seyf/live` again.
- **No build attestations.** `provenance: false` and `sbom: false` are deliberate: attestations change on
  every build and would defeat stable image ids.
- After editing `receive.sh`, reinstall it as root: `install -o root -g root -m 755 receive.sh /opt/seyf/bin/`.
