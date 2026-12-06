# Build conventions shared by all tracks

These names are fixed so the four tracks fit together without talking. Change only through the lead.

## Origins (local demo)

| Origin | Caddy site | Upstream |
|---|---|---|
| `https://seyf.localhost` | static SPA from `/srv/app`; `/api/*` → `api:3000`; `/auth/realms/seyf/*` and `/auth/resources/*` → Keycloak (prefix stripped) | `apps/web/dist` |
| `https://s3.seyf.localhost` | object store | `store:9000` (RustFS) |
| `https://auth.seyf.localhost` | redirect (308) to `https://seyf.localhost/auth/…` | – |
| `https://view.seyf.localhost` | viewer frame from `/srv/viewer` | `apps/viewer/dist` |
| `https://mail.seyf.localhost` | demo mail catcher UI (Mailpit, basic auth `demo` / `MAIL_UI_PASSWORD`) | `mail:8025` |

Caddy publishes `127.0.0.1:443` and `127.0.0.1:80` only. Every other service is on the Compose network `internal` (`internal: true`); Caddy is on `internal` and `edge`.

## Keycloak

- Realm `seyf`; public client `seyf-web`; redirect `https://seyf.localhost/callback`; post-logout `https://seyf.localhost/`; PKCE S256; audience mapper adds `seyf-api`.
- Realm roles `seyf-auditor`, `seyf-admin`, mapped into the client scope so they appear in `realm_access.roles`.
- Issuer (public): `https://seyf.localhost/auth/realms/seyf` (`KC_HOSTNAME` carries the `/auth` prefix; Keycloak itself serves at its root). JWKS (internal): `http://keycloak:8080/realms/seyf/protocol/openid-connect/certs`.
- Demo users (created by `infra/scripts/seed-users.sh`, password from `DEMO_USER_PASSWORD`): `leyla@seyf.local` (sender), `rauf@seyf.local` (recipient), `kamran@seyf.local` (third user), `audit@seyf.local` (has `seyf-auditor`), `nigar@seyf.local` (has `seyf-approver`), `admin@seyf.local` (has `seyf-admin`). Usernames equal the e-mail local part (`leyla`, `rauf`, `kamran`, `nigar`, `audit`, `admin`).

## API environment (apps/api reads exactly these)

| Variable | Example | Notes |
|---|---|---|
| `PORT` | `3000` | |
| `DATABASE_URL` | `postgres://seyf_api:…@postgres:5432/seyf` | non-owner role, runtime |
| `DATABASE_OWNER_URL` | `postgres://seyf_owner:…@postgres:5432/seyf` | migrations only (`node dist/migrate.js`) |
| `OIDC_ISSUER` | `https://seyf.localhost/auth/realms/seyf` | compared exactly |
| `OIDC_JWKS_URL` | `http://keycloak:8080/realms/seyf/protocol/openid-connect/certs` | |
| `OIDC_AUDIENCE` | `seyf-api` | |
| `OIDC_AZP` | `seyf-web` | |
| `S3_INTERNAL_ENDPOINT` | `http://store:9000` | HEAD, DELETE, bucket setup |
| `S3_PUBLIC_ENDPOINT` | `https://s3.seyf.localhost` | used ONLY for presigning (it is inside the signature) |
| `S3_BUCKET` | `seyf-objects` | |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | from `.env` | API refuses to boot if they equal `rustfsadmin` |
| `APP_ORIGIN` | `https://seyf.localhost` | bucket CORS |
| `WATERMARK_KEY` | 32+ random bytes, base64 | HMAC key for watermark codes |
| `NODE_ENV` | `production` | |
| `SMTP_URL` | `smtp://mail:1025` | optional; unset turns notification mail off. `smtp:` or `smtps:`, credentials in the URL |
| `MAIL_FROM` | `Seyf <no-reply@seyf.localhost>` | optional; one line, at most 200 characters |

## Postgres

- One server, two databases: `seyf` (roles `seyf_owner` owns schema, `seyf_api` runtime) and `keycloak` (role `keycloak`).
- `infra/postgres/init/` creates roles and databases from the passwords in the environment.
- Migrations: plain `.sql` files in `apps/api/migrations/`, applied in order by `apps/api/src/migrate.ts` as `seyf_owner`, which then grants the runtime role only what it needs.

## Web build (apps/web, apps/viewer)

- Build the shared packages first, once after `npm ci` and after changing them: `npm run build -w @seyf/contracts -w @seyf/crypto` (as CI does). The apps import their compiled output, so without it `tsc` fails with TS2307 on `@seyf/contracts`. `npm run build` at the root does everything in workspace order.
- `npm run build -w @seyf/web` → `apps/web/dist`; `npm run build -w @seyf/viewer` → `apps/viewer/dist`.
- Build-time constants (Vite `import.meta.env`, with these defaults): `VITE_OIDC_AUTHORITY=https://seyf.localhost/auth/realms/seyf`, `VITE_OIDC_CLIENT_ID=seyf-web`, `VITE_APP_ORIGIN=https://seyf.localhost`, `VITE_VIEWER_ORIGIN=https://view.seyf.localhost`.
- No inline scripts, no `eval`, no service worker, no source maps in production, no third-party CDN, fonts self-hosted.

## Images

- `apps/api/Dockerfile`: multi-stage, `node:24-alpine` (or current LTS), `USER node`, `npm ci --ignore-scripts`, built from the repository root as context.
- `infra/caddy/Dockerfile`: stage 1 builds web and viewer from the repository root; stage 2 `caddy:2.11.9-alpine` copies `dist` folders to `/srv/app` and `/srv/viewer` with the Caddyfile.
