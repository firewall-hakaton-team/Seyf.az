# Edge image: builds the web app and the viewer from the repository root
# (docker compose sets context: .), then serves them with Caddy as a non-root
# user. Build: docker compose build caddy
#
# Stage 1: static bundles
FROM node:24-alpine AS web
WORKDIR /src
# Manifests first so the dependency layer is cached across source edits.
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/crypto/package.json packages/crypto/
COPY apps/web/package.json apps/web/
COPY apps/viewer/package.json apps/viewer/
COPY apps/api/package.json apps/api/
COPY tools/package.json tools/
# Optional deps are kept: Vite 8 (rolldown) needs its platform binding. This stage is build-only.
RUN npm ci --ignore-scripts --no-audit --no-fund \
      -w @seyf/contracts -w @seyf/crypto -w @seyf/web -w @seyf/viewer
COPY packages/contracts packages/contracts
COPY packages/crypto packages/crypto
COPY apps/web apps/web
COPY apps/viewer apps/viewer
# Shared crypto test vectors: apps/web/src/lib/keyexport.test.ts imports them and the build type-checks every file in src.
COPY apps/windows/Seyf.Core.Tests/kats.json apps/windows/Seyf.Core.Tests/kats.json
ARG SEYF_DOMAIN=seyf.localhost
# The app's own host; empty means the domain itself.
ARG SEYF_APP_HOST=
ENV NODE_ENV=production \
    VITE_OIDC_AUTHORITY="https://${SEYF_APP_HOST:-$SEYF_DOMAIN}/auth/realms/seyf" \
    VITE_OIDC_CLIENT_ID=seyf-web \
    VITE_VIEWER_ORIGIN=https://view.${SEYF_DOMAIN}
RUN export VITE_APP_ORIGIN="https://${SEYF_APP_HOST:-$SEYF_DOMAIN}" \
 && npm run build -w @seyf/contracts \
 && npm run build -w @seyf/crypto \
 && npm run build -w @seyf/web \
 && npm run build -w @seyf/viewer \
 && if find apps/web/dist apps/viewer/dist -name '*.map' | grep -q .; then \
      echo 'source maps found in a production bundle' >&2; exit 1; fi

# Stage 2: Caddy, pinned by digest
FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
RUN addgroup -S -g 10080 caddy \
 && adduser -S -D -H -u 10080 -G caddy -h /data caddy \
 && mkdir -p /data/caddy /config/caddy /srv/app /srv/viewer /srv/landing \
 && chown -R caddy:caddy /data /config
COPY infra/caddy/Caddyfile /etc/caddy/Caddyfile
COPY --from=web /src/apps/web/dist/ /srv/app/
COPY --from=web /src/apps/viewer/dist/ /srv/viewer/
# The landing page; its sign-in link points to the app host.
ARG SEYF_DOMAIN=seyf.localhost
ARG SEYF_APP_HOST=
COPY landing/index.html /srv/landing/index.html
RUN sed -i "s#https://seyf.localhost#https://${SEYF_APP_HOST:-$SEYF_DOMAIN}#g" /srv/landing/index.html
# Validate with throw-away storage so no CA key is ever baked into a layer.
RUN XDG_DATA_HOME=/tmp/v XDG_CONFIG_HOME=/tmp/v caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile \
 && rm -rf /tmp/v
USER caddy
# Binding 80/443 as non-root uses the per-container sysctl
# net.ipv4.ip_unprivileged_port_start=0 set in compose.yaml (no capabilities).
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=6 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8081/healthz"]
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
