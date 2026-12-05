# syntax=docker/dockerfile:1
# Seyf API image. Build context = repository root:
#   docker build -f apps/api/Dockerfile -t seyf-api:local .
# Runs the API by default; the same image runs migrations:
#   docker run --rm -e DATABASE_OWNER_URL=... seyf-api:local node dist/migrate.js

ARG NODE_IMAGE=node:24-alpine

# ---------- deps: full install (dev deps included) for the two workspaces we build ----------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# Every workspace manifest, so npm ci can check the lockfile; only two workspaces are installed.
COPY packages/contracts/package.json packages/contracts/
COPY packages/crypto/package.json packages/crypto/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/viewer/package.json apps/viewer/
COPY tools/package.json tools/
RUN npm ci --ignore-scripts --no-audit --no-fund -w @seyf/contracts -w @seyf/api

# ---------- build ----------
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/contracts/tsconfig.json packages/contracts/tsconfig.cjs.json packages/contracts/
COPY packages/contracts/src packages/contracts/src
COPY apps/api/tsconfig.json apps/api/tsconfig.build.json apps/api/
COPY apps/api/src apps/api/src
RUN npm run build -w @seyf/contracts && npm run build -w @seyf/api

# ---------- runtime: production deps only, non-root ----------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/crypto/package.json packages/crypto/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/viewer/package.json apps/viewer/
COPY tools/package.json tools/
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund -w @seyf/contracts -w @seyf/api \
 && npm cache clean --force \
 && rm -rf packages/crypto apps/web apps/viewer tools
COPY --from=build /app/packages/contracts/dist packages/contracts/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY apps/api/migrations apps/api/migrations
WORKDIR /app/apps/api
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
