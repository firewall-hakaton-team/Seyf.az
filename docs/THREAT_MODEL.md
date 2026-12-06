# Seyf threat model

Scope: Seyf as deployed by `compose.yaml` on one organisation's own host, with the organisation's Keycloak. Method: assets → actors → trust boundaries → STRIDE per component → residual risks. Crypto details are in [`crypto-spec.md`](crypto-spec.md).

## 1. Assets

| Asset | Where it exists |
|---|---|
| File plaintext and file name | Trusted clients only: the sender's and recipient's browser, or the signed Windows app's memory (drive `S:`) |
| File key `K` | Trusted clients only (browser, Windows app memory); on the server only inside sealed boxes |
| Private keys (`x_sk`, `ed_sk`) | Browser memory, or the Windows app (memory; at rest under DPAPI CurrentUser); server holds a backup encrypted under a 128-bit recovery code |
| Recovery code | The user (paper or password manager); never stored by Seyf |
| Ciphertext, sealed keys, signed manifests | Object store (RustFS) and PostgreSQL |
| Metadata: who sent to whom, when, size, label, opens | PostgreSQL (the server must know this to enforce access) |
| Audit history | PostgreSQL `audit_event`, append-only, hash-chained |
| Service secrets (DB passwords, S3 keys, watermark key, transparency signing key) | `.env` on the host, generated, mode 600; never in the repository |

## 2. Actors

| Actor | Assumed capability |
|---|---|
| Outside attacker | Reaches the HTTPS origins; no account |
| Authenticated insider | Valid Keycloak account, normal role; tries to read others' transfers |
| Recipient | Legitimately opens a file; may try to open more than allowed or leak it |
| Guest | External address without an account; holds a guest link and a code (crypto-spec §10) |
| Curious or compromised server | Reads the database, object store and logs; may modify stored data |
| Malicious server operator | Also controls the code the server delivers to browsers |
| Network attacker | On the path between browser and server |

## 3. Trust boundaries

```
Browser (trusted client) ──────TLS──► Caddy ──► API ──► PostgreSQL
Windows app, drive S: (trusted) ─TLS──►  │            └─► RustFS (presigned URLs only)
        └──TLS (presigned PUT/GET)───────►┘ Keycloak (OIDC + PKCE; clients seyf-web, seyf-windows)
```

- Plaintext and private keys exist only in trusted clients (the web app and the signed desktop app), never on the server. They never cross into the server side. The server is trusted for **availability and access enforcement**, not for **confidentiality**.
- Only Caddy is published (127.0.0.1:443/80). PostgreSQL, Keycloak internals, RustFS and the API are on an internal Docker network.
- Four separate origins (app, auth, store, viewer); the document viewer is sandboxed and framed only by the app.

## 4. STRIDE

| # | Threat | Mitigation | Evidence |
|---|---|---|---|
| **S1** | Call the API as someone else | Every route behind one global guard verifying the Keycloak JWT (issuer, audience, `azp`, signature via JWKS); deny by default | `apps/api/src/identity/auth.guard.ts`; route-walk test: every non-public route → 401 |
| S2 | Server swaps a recipient's public key to read the file | Key records signed by the owner; fingerprints over user id + both keys; contacts pinned in the browser; a changed key blocks sending until acknowledged | crypto-spec §1, §6; `packages/crypto` tests |
| S2b | Server hands out a fake key at first contact, before any pin exists | Key transparency log: every registration and reset is appended, hash-chained and signed by the server; browsers verify the chain against the log key they pinned and accept a directory key only if it is the newest logged key for that user. A key swapped in the database without an entry is refused; a forged entry for a user shows up in that user's own key history and blocks their device | `transparency.service.ts`; `transparency.test.ts`; `apps/web/src/lib/transparency.ts`; `tools/transparency/verify.mjs` (offline check) |
| S3 | Forged transfer "from" a colleague | Sender signs the manifest; recipient verifies against the pinned sender key before decrypting (step 1 of 9) | crypto-spec §7–8 |
| **T1** | Modify ciphertext, truncate or swap objects | Ciphertext hash and length in the signed manifest; secretstream with final-tag check; key commitment | crypto-spec §4, §8; crypto tests for truncation and appended bytes |
| T2 | Swap one recipient's sealed key for another's | Transfer id and recipient id sealed inside the key box and checked on open | crypto-spec §6; open tests |
| T3 | Edit or delete audit history | Hash chain (SHA-256 over JCS); `UPDATE/DELETE/TRUNCATE` refused by trigger and by role grants; head anchored in clients | `apps/api/migrations/001_init.sql`; `audit.test.ts`; `tools/attack/edit-audit-row.sh` |
| T3b | Rebuild the whole audit chain so it verifies again | Head anchored outside the database every 10 minutes, write-once (separate bucket, plus a mail to the compliance mailbox); the auditor page compares the chain with every anchor | `audit-anchor.service.ts`; `audit-anchor.test.ts`; `tools/attack/rebuild-audit-chain.mjs` |
| T4 | Overwrite an uploaded object | Presigned PUT is write-once (`If-None-Match: *`) and size-bound; size checked at `/complete`; re-issued upload URL refused once stored | `object-store.ts`; `upload-url.test.ts` |
| **R1** | Deny having opened or sent a file | Every open, denial, revoke, delete and override written to the audit chain in the same transaction as the change | `audit.service.ts`; tests assert one audit row per action |
| R2 | Deny leaking an opened document | Per-open watermark code tied to recipient and open number; auditor lookup | `watermark.ts`; viewer watermark |
| **I1** | Server, backup or storage breach reads files | Only ciphertext and sealed keys stored; file names inside encrypted metadata | Blindness test `tools/blindness/run.mjs` (canary string absent from store, DB and logs) |
| I2 | Read another user's transfer (IDOR) | Authorisation reads the database by verified `sub`; not yours = 404, same as missing | `policy.ts`; refusal tests assert database unchanged |
| I3 | Secrets or keys in logs | Logger writes no bodies, tokens, URLs, keys or file names; audit detail holds ids and enums only | `logger.ts`; blindness test greps logs |
| I4 | Sniff traffic | HTTPS on every origin (Caddy, TLS 1.2+ with the organisation's CA) with HSTS; presigned URLs expire in 90–300 s | `infra/caddy/Caddyfile` |
| I5 | Link scanners or prefetch consume a one-time link | Keys released only by `POST …/open`; `GET`/`HEAD` → 405 | `transfers.controller.ts`; open tests |
| I6 | Sensitive data sent by mistake | Pre-send policy check in the browser (FIN, VÖEN, IBAN, card, phone); only the verdict reaches the server; override needs a fixed reason and is audited | `apps/viewer/src/detectors.ts` (21 tests) |
| **D1** | Fill storage | Per-user quota reserved at create under a per-user lock; 64 kB JSON limit; abandoned uploads swept after 60 min | `limits.test.ts`; `sweep.service.ts` |
| D2 | Flood the API or guess transfers | Per-user rate limits; lockout after 20 failed opens in 5 min (failures only) | `limits.test.ts` |
| **E1** | Normal user uses admin or auditor functions | Roles read only from the verified token; checked in the service on every call | `admin.test.ts`, `audit.test.ts` (403, database unchanged) |
| E2 | Exceed `max_opens` with parallel requests | One atomic `UPDATE … RETURNING` bound to transfer, caller, completion, revocation, expiry and counter | `open.test.ts` (parallel opens → exactly one success) |
| E3 | SQL injection | Parameterised SQL only; DTO validation with whitelisting; UUID pipes | `transfers.dto.ts`; malformed input → 400 tests |
| **G1** | Guess a guest's access code online | Code is 40 bits; 5 wrong proofs lock the link; `POST /api/guest/:id/open` limited to 10/min per client address; wrong codes audited (bounded by the lock) | `guest.service.ts`; `guest.test.ts` (lock after 5, 429 after 10) |
| G2 | Server or mail system reads a guest's file | Link secret only in the URL fragment (never sent), code by another channel; server holds the wrapped key and a SHA3-256 verifier of the proof only | crypto-spec §10; web e2e (secret and code absent from every request); live blindness test for the link secret |
| G3 | Server shows a guest a forged sender | Sender id and signing key are inside the wrapped key; the manifest signature is checked against them, not against server data | `guest.test.ts` in `packages/crypto` |
| G4 | Anonymous caller floods the audit log | State refusals (locked, revoked, expired, used up) are not audited; wrong codes stop at the lock | `guest.test.ts` (audit count unchanged) |
| F1 | Server reads a file uploaded through a file request | Sealed to the member's X25519 key in the uploader's browser; the server never has `x_sk` | crypto-spec §14; web e2e (file text absent from every request); live blindness test |
| F2 | Server injects a fake upload into a member's inbox | Upload is valid only with `tag = H_R(...)`; `R` comes from the member's `x_sk` and lives only in the link fragment | `request.test.ts` in `packages/crypto` (forged R refused at step 1) |
| F3 | Server swaps the member's key on the landing page | Fragment carries the member's fingerprint; the uploader's browser refuses a key that does not match (`KEY_MISMATCH`) | `request.test.ts` (key swap) |
| F4 | Anonymous caller spams uploads or mail | E-mail code before any upload; per-link upload limit; 3 codes per address per window; per-IP throttling on every public route; codes and tokens stored as SHA-256 only | `requests.test.ts` in `apps/api` |
| E4 | Runtime role abuses the database | API runs as `seyf_api` with least privilege; migrations as a separate owner role | `001_init.sql` grants |

### Windows client (drive `S:`)

The desktop app is a second trusted client with the same crypto (`seyf-drive-v1`). Full analysis: [`windows-client-plan.md`](windows-client-plan.md) §5.

| # | Threat | Mitigation |
|---|---|---|
| W1 | Keys at rest on the PC are copied | DPAPI (CurrentUser) with app entropy; idle auto-lock and lock/unmount wipe keys and cached plaintext from memory |
| W2 | Plaintext left on disk | WinFsp serves reads from memory; no disk cache and no temp files written by Seyf; WER crash dumps excluded |
| W3 | Tokens stolen from the PC | Refresh token in Windows Credential Manager, access token in memory only; sign-out deletes both |
| W4 | Loopback redirect hijacked | PKCE S256 and `state`; fixed port bound to 127.0.0.1; one callback then the listener closes |
| W5 | Key bootstrap leaks keys | Recovery code or a passphrase-wrapped `.seyfkey` (Argon2id 256 MiB); public keys checked against the signed key record and the local pin; never generates keys or resets the account |
| W6 | Corrupted or swapped ciphertext | Every chunk authenticates against file id, index and count; a failure returns an I/O error and no bytes |

## 5. Residual risks (stated, not hidden)

1. **The server delivers the web app.** A malicious operator could ship JavaScript that leaks keys. Mitigations: on-prem (the organisation controls the server), strict CSP, no third-party scripts, separate origins. A signed desktop client or browser extension would close this; it is on the roadmap.
2. **Metadata is visible to the server:** sender, recipients, time, size, label, open counts. Needed for enforcement and audit.
3. **A recipient can copy what they are allowed to open.** Watermark and audit make a leak traceable; they do not prevent it.
4. **The policy check runs on the sender's device** and can be bypassed by a malicious sender. It prevents accidents; the verdict and any override are audited. The same holds for the program block: programs and scripts (detected by content, then by name) are refused in the sender's browser; the server cannot see content and cannot enforce it. The recipient side is the second line: a file the viewer cannot show is not downloaded until the sandbox has checked it or the recipient confirms downloading it unchecked; a program only after the check, and never when the check says malicious.
5. **Audit limits:** the operator controls the clock; omitted events cannot be detected; deleting the tail or rebuilding the chain is detected only by heads held outside the database (client anchors and external anchors). On one Compose host the DB admin and API admin are the same person, and the demo anchor bucket sits in the same store. In production, point `S3_ANCHOR_BUCKET` at a bucket with object lock (compliance mode) under credentials the database operator does not hold, keep `AUDIT_ANCHOR_MAIL_TO` on a mailbox outside the operator's control, or add an RFC 3161 timestamp authority.
6. **Restoring a database backup** brings consumed one-time opens back.
7. **Key transparency is single-log:** a server that shows different users different logs (a split view) is caught only when devices compare heads. The audit anchors can carry the log head too; gossip between clients is not built.
7. **Lost recovery code and lost device** means the user's files cannot be recovered. By design; an admin can only reset keys, not read files.
8. **Key verification is first-contact trust** unless users compare fingerprints out of band.
9. **Guest links are only as strong as the two channels.** Whoever holds both the link and the code can open the file. The server together with the guest's mailbox can try all 2^40 codes offline against the stored verifier. Strictly confidential refuses guests for this reason. The sender name a guest sees comes from the server; the guest has no pinned key to compare.
10. **A file-request link lets anyone who holds it upload.** The e-mail code proves only that the uploader reads that mailbox; it is not an identity. Members see such files as external. The policy verdict comes from the uploader's browser and can be faked.
11. **Sign-in shares the app's origin.** Keycloak is served at `/auth` on the app origin so an installed app (iOS home screen) keeps the whole sign-in inside itself; on a separate origin iOS opens a browser sheet that cannot see the app's PKCE state. Consequence: script running on the app origin could also drive the sign-in page. The app's CSP (`script-src 'self'`, Trusted Types, no inline script) is what prevents that, and script on the app origin could already read keys in memory, so this adds little. Keycloak's pages keep their own CSP; only `/auth/realms/seyf/*` and `/auth/resources/*` are proxied.

## 6. Out of scope

Compromised endpoint devices (malware on the sender's or recipient's computer); Keycloak's own security and MFA policy (configured by the organisation); physical access to the host.
