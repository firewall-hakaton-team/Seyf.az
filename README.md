<div align="center">

# 🔐 Seyf

**Encrypted file exchange that runs on your own servers.**
*Seyf (S-E-Y-F): Azerbaijani for "a safe".*

Built at **FireWall 26** · Baku · 5–6 December 2026 · Task **C2**

![status](https://img.shields.io/badge/status-in%20development-orange)
![encryption](https://img.shields.io/badge/encryption-in%20the%20browser-blue)
![deploy](https://img.shields.io/badge/deploy-on--prem-green)

</div>

---

## The problem
Sensitive documents leave organisations as e-mail attachments and messenger messages. Nobody can say who opened them, how many times, or where they are stored.

## What Seyf does
- **Encrypts in the sender's browser.** The server stores ciphertext and sealed keys only.
- **One key per file, sealed to each recipient.** Only the people you choose can open it.
- **Expiring and one-time links**, enforced by the server.
- **Tamper-evident audit log.** Editing a past entry breaks the chain.
- **Policy check before sending.** Flags Azerbaijani identifiers (FIN, IBAN) on the sender's device, before encryption.
- **Watermarked viewer.** The recipient sees their name on the document.
- **Runs on your infrastructure** with your own identity system (Keycloak).

## How the key reaches the recipient
```
Sender's browser                     Server                     Recipient's browser
────────────────                     ──────                     ───────────────────
file ──encrypt(K)──► ciphertext ──────► object store ──────────► decrypt(K) ──► file
K ──seal(recipient public key)──► sealed key ──► database ──► open with private key ──► K
sign(manifest) ─────────────────────────────────────────────► verify sender signature
```
The server never holds `K` or any usable private key. It still sees metadata: who sent to whom, when, and the file size.

## Architecture
| Component | Technology |
|---|---|
| Web app | React + Vite (strict CSP) |
| Encryption | libsodium, in trusted clients only (browser; Windows app for drive S:) |
| API | NestJS + PostgreSQL |
| Identity | Keycloak (OIDC + PKCE) |
| Object store | RustFS (S3-compatible) |
| Edge | Caddy (HTTPS + HSTS, four origins) |
| Delivery | Docker Compose, one command |

## Quick start

Requirements: Docker Desktop (Compose v2.24+), Node 24+, ports 443 and 80 free on 127.0.0.1.
`*.localhost` names resolve to loopback in Chrome, curl and Node, so no `/etc/hosts` edits are needed.

```sh
npm ci --ignore-scripts          # once, for the tools in tools/
infra/scripts/up.sh              # .env (if missing) -> build -> start -> wait healthy -> seed users -> URLs
infra/scripts/trust-local-ca.sh  # prints the command that trusts Caddy's local CA on this OS (run it yourself)
```

On Windows, run the scripts from Git Bash. If you cloned before `.gitattributes` existed, refresh the line endings once:
`git rm -r --cached . && git reset --hard` (this discards uncommitted changes).

| Origin | What |
|---|---|
| https://seyf.localhost | the app; `/api/*` goes to the API |
| https://seyf.localhost/auth | Keycloak, realm `seyf` only (`/auth/admin` and `/auth/realms/master` are 404). Same origin as the app, so an installed app (iOS home screen) keeps sign-in inside itself. `auth.seyf.localhost` redirects here. |
| https://s3.seyf.localhost | object store, presigned URLs only; every response is forced to `octet-stream`, `attachment`, `nosniff`, `CSP: sandbox` |
| https://view.seyf.localhost | sandboxed document viewer, framed by the app only |
| https://mail.seyf.localhost | demo mail catcher: the content-free "new file" mail lands here (user `demo`, password `MAIL_UI_PASSWORD` in `.env`) |

Demo users: `leyla`, `rauf`, `kamran`, `audit` (role `seyf-auditor`), `admin` (role `seyf-admin`), all `@seyf.local`, password `DEMO_USER_PASSWORD` from `.env`.

### What runs

`compose.yaml` (project `seyf`): `postgres`, `keycloak` (production `start --optimized`, realm imported from `infra/keycloak/realm-seyf.json`), `store` (RustFS), `api-migrate` (one-shot, `node dist/migrate.js` as `seyf_owner`), `api` (runtime role `seyf_api`), `caddy` (builds `apps/web` and `apps/viewer`, serves the four origins), `mail` (Mailpit, local demo mail catcher on the internal network; its UI is served at `mail.seyf.localhost`).
Only Caddy is published, on `127.0.0.1:443/80`; everything else is on the `internal` network (`internal: true`).
Every container is non-root, `read_only`, `cap_drop: [ALL]`, `no-new-privileges`; images are pinned by digest.
Secrets come only from `.env` (`infra/scripts/gen-env.sh`, mode 600); Compose refuses to start without it.
The API creates the bucket `seyf-objects` and its CORS rule (app origin only) at boot; there is no init container.

### Operator commands

```sh
infra/scripts/seed-users.sh                     # (re)create demo users, idempotent
node tools/security-check/run.mjs               # route walk, headers, store, Keycloak exposure, DB roles, .env; non-zero on failure
node tools/security-check/run.mjs --static      # only the checks that need no running stack
node tools/blindness/run.mjs <canary>           # canary must not appear in objects, store volume, pg_dump or logs
node tools/blindness/run.mjs <canary> --negative-control   # proves the search finds a planted canary
node tools/smoke/oidc-login.mjs leyla           # real PKCE login through the proxy; checks iss/aud/azp/roles
node tools/smoke/store-presign.mjs              # presigned PUT/GET through Caddy, write-once, forced headers
npx playwright install chromium                 # once, the browser for the end-to-end test
node tools/e2e/live.mjs                         # real logins, send, one-time open, audit, blindness; or set SEYF_BROWSER_CHANNEL=chrome|msedge
TOKEN=$(node tools/smoke/oidc-login.mjs kamran --print-token)   # a token for tools/attack (see tools/attack/README.md)
docker compose down                             # stop, keep data
docker compose down -v                          # stop and DELETE all data (then gen-env.sh --force for new secrets)
```

### Server deployment

`main` deploys itself: `.github/workflows/deploy.yml` runs the tests while it builds the three images (domain from the repository variable `SEYF_DOMAIN`) and pushes them to GHCR with layer caching, then sends the image digests over SSH to `infra/deploy/receive.sh`, the forced command of the deploy key. The server pulls only changed layers with the run's short-lived token. On the server (`/opt/seyf`) the script starts the new release with `infra/deploy/compose.prod.yaml`, waits for every health check, and rolls back to the previous release if one fails. Secrets live only in `/opt/seyf/shared/.env` on the server. Behind the host's own TLS proxy, Seyf's Caddy serves the five origins over HTTP on a private network (`SEYF_SCHEME=http://`, `SEYF_TLS=proxy`), with memory caps and the highest `oom_score_adj` on every container.

There are no demo-mode or tamper endpoints: attacks (byte flip in the store, audit row edit, open replay, cross-user open) run from `tools/attack/` with operator credentials.

## Security
- Authentication on every non-public endpoint (global guard, deny by default)
- Authorization checked on the server for every request
- Validated input, parameterized SQL only
- No secrets in the repository; no sensitive data in logs
- Dependency and image scanning in CI
- Threat model: [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md)

Known limits are stated in the threat model, not hidden.

## Docs
| Document | What it is |
|---|---|
| [`docs/plan.md`](docs/plan.md) | Build plan |
| [`docs/crypto-spec.md`](docs/crypto-spec.md) | Protocol `seyf-v1`: byte formats, the nine-step recipient check, audit hash |
| [`docs/BUILD-CONVENTIONS.md`](docs/BUILD-CONVENTIONS.md) | Origins, environment variables, Keycloak realm, database roles |
| [`docs/windows-client.md`](docs/windows-client.md) | Seyf for Windows: My files as drive `S:` (setup, security, tests) |
| [`packages/contracts/src/index.ts`](packages/contracts/src/index.ts) | API contract: routes, bodies, sizes, labels, error codes |
| [`AGENTS.md`](AGENTS.md) | Security invariants every change must keep |

## Team
| Name | Role |
|---|---|
| Umud | Team lead, full-stack |
| Nijat | Frontend and UX |
| Aliyyiakbar | Backend |
| Artoghrul | Platform, security and compliance |
