# Seyf: Plan

On-prem encrypted file exchange. Files are encrypted in a trusted client (the browser, or the Windows app for drive S:); the server stores only what it can't read.

**Deadline:** push by 13:00, Dec 6 · **Pitch:** 5 min + 5 min questions

## Build
1. Keycloak login
2. Key setup with recovery code
3. Encrypted upload and download
4. Per-recipient access and revoke
5. Expiring and one-time links
6. Audit log (hash chain)
7. Policy check and watermark, if time allows

**Stack:** NestJS · PostgreSQL · React + Vite · libsodium · Keycloak · RustFS · Caddy · Docker Compose
## Team
| Who | Does |
|---|---|
| Umud | Lead, UI |
| Nijat | Crypto |
| Aliyyiakbar | Backend |
| Artoghrul | Infra, security |

## Times
- **17:00** Checkpoint 1
- **02:00** No more crypto or access-control changes
- **11:00** Freeze
- **13:00** Push
