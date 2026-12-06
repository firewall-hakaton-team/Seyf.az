# Windows client: plan

Goal: mount Seyf "My files" as drive `S:` in Windows File Explorer. The server stays zero-knowledge; the desktop app is a second trusted client next to the web app.

## 1. What exists and is reused

| Area | Reused as is | Where |
|---|---|---|
| Drive API | `GET /api/storage?dirId=` (list), `POST /api/storage` (create file or folder), `POST /api/storage/:id?chunk=&checksum=` (upload one encrypted chunk, SHA-256 hex of the ciphertext), `GET /api/storage/:id?chunk=` (download one chunk), `GET /api/storage/:id/metadata`, `GET /api/storage/:nameHash/name-hash`, `PUT /api/storage/:id` (rename), `POST /api/storage/move-many`, `DELETE /api/storage/:id`, `POST /api/storage/stats` | `apps/api/src/storage` |
| Upload completion | The server marks a file finished when its last chunk is stored. There is no separate "finish" call. | `storage.service.ts` |
| Errors | 400 validation, 404 not found, 409 name collision or chunk exists, 422 quota | `storage.service.ts` |
| Drive crypto | `seyf-drive-v1`: file key sealed with `crypto_box_seal` to the owner's `x_pk` (`0x02 ‖ file_id ‖ K`, 97 bytes); name and chunk keys from `crypto_kdf_derive_from_key` (ids 2/3, contexts `seyfdrnm`/`seyfdrch`); XChaCha20-Poly1305-IETF; 4 MiB chunks; `nonce(24) ‖ ct ‖ tag(16)`; AD `"seyf/v1/drive-chunk" ‖ file_id ‖ u32be(i) ‖ u32be(n)`; name AD `"seyf/v1/drive-name|" ‖ file_id`; keyed BLAKE2b name hash and search tokens | `packages/crypto/src/drive.ts` |
| Identity | Key record (106 bytes, Ed25519-signed), recovery code (16 bytes, Crockford), 104-byte backup (`wk = BLAKE2b_code("seyf/v1/recovery-wrap")`, XChaCha20-Poly1305, AAD `"seyf/v1/keybackup|uid|hex(x_pk)|hex(ed_pk)"`), fingerprint | `packages/crypto/src/index.ts`, crypto-spec §1–2 |
| Keys on server | `GET /api/keys/me` returns `keyRecord`, `krSig`, `backup` | `apps/api/src/keys` |
| Auth | Keycloak realm `seyf`, PKCE public clients, audience mapper `seyf-api` | `infra/keycloak/realm-seyf.json` |
| TLS | Caddy local CA, exported to `infra/data/caddy-local-root.crt` by `infra/scripts/trust-local-ca.sh` | `infra/scripts` |

## 2. "Browser only" assumptions and what changes

| Assumption | Change |
|---|---|
| `AGENTS.md` invariant 1: plaintext and keys "exist only in the browser" | Reworded: only in trusted clients (the web app and the signed desktop app), never on the server. |
| `docs/THREAT_MODEL.md` assets table says "browser only" | Same rewording; new rows for the desktop app (section 5 below). |
| API accepts tokens only with `azp = seyf-web` (`OIDC_AZP`) | `OIDC_AZP` becomes a comma-separated allow-list; compose sets `seyf-web,seyf-windows`. Issuer, audience, algorithm and expiry checks are unchanged. |
| Keycloak has only the `seyf-web` client | New public client `seyf-windows`: standard flow, PKCE S256, redirect `http://127.0.0.1:47613/callback`, no secret, no direct grants, same `seyf-api` audience mapper. |
| Identity keys live only in the browser's IndexedDB | Desktop keeps its own copy, DPAPI-protected (CurrentUser). Bootstrap from the recovery code or a passphrase-wrapped `.seyfkey` export (section 4). |
| The libsodium build in the browser is the standard one (no `crypto_pwhash`) | The web export lazy-loads `libsodium-wrappers-sumo` on the export screen only. |
| Downloads assemble in a Blob in the browser | Desktop decrypts chunk by chunk into memory buffers handed to WinFsp; no plaintext file is written by Seyf. |

## 3. Windows integration: WinFsp (decision)

**Chosen: C# .NET 8 + WinFsp (`winfsp.net` 2.1), a tray app hosting a user-mode file system mounted at `S:`.**

| | WinFsp | Cloud Files API (CfAPI) |
|---|---|---|
| Drive letter | Yes | No, a sync-root folder |
| Plaintext on disk | None: every read is served from memory | Hydrated placeholders are plaintext files in NTFS |
| Works with any app | Yes, a real file system | Yes, after hydration |
| Install | Needs the WinFsp driver (MSI, admin once) | Built in |
| Effort | Moderate: implement `FileSystemBase` | High: sync engine, placeholders, conflicts |
| Licence | GPLv3 with FLOSS exception; **proprietary distribution needs a commercial WinFsp licence** | Windows SDK |

CfAPI would leave decrypted files on disk once hydrated, which breaks "never an unencrypted temp file". WinFsp keeps plaintext in process memory only. For this demo the WinFsp MSI is a **documented prerequisite**; a product shipped under a non-FLOSS licence needs a commercial WinFsp licence (flagged here and in `docs/windows-client.md`).

Layout (`apps/windows`):

- `Seyf.Core` (net8.0, cross-platform, unit-tested on Linux): libsodium P/Invoke, drive and identity crypto, `.seyfkey` import, API client, and `SeyfVolume`, the file-system logic (node map, chunk cache, write buffers, error mapping) behind a small interface.
- `Seyf.Windows` (net8.0-windows): WinFsp adapter (`FileSystemBase` → `SeyfVolume`), tray UI (WinForms `NotifyIcon`), OIDC loopback sign-in, DPAPI key store, Credential Manager refresh token.
- `Seyf.Core.Tests` (xUnit): KATs generated from `packages/crypto`, volume tests against an in-memory API, live API tests against a real API.

## 4. Key bootstrap (decision)

1. **Recovery code first.** `GET /api/keys/me` → verify the key record signature and user id → unwrap the 104-byte backup exactly as `unwrapBackup` (re-derived public keys must equal the record). On first use the app shows the fingerprint and the user confirms it matches the one on the web Contacts page; that fingerprint becomes the local pin. Later unlocks compare the server record against the pin and stop on a change.
2. **No recovery code: `.seyfkey` export.** Web app, Contacts → "Export for Windows", keys unlocked: passphrase (≥ 12 characters, typed twice) → `crypto_pwhash` Argon2id13 (opslimit 3, memlimit 256 MiB, random 16-byte salt) → XChaCha20-Poly1305-IETF (random 24-byte nonce) over `x_sk ‖ ed_seed`, AAD `"seyf/v1/key-export|" ‖ user_id ‖ "|" ‖ hex(x_pk) ‖ "|" ‖ hex(ed_pk)`. File is JSON (`v`, `suite: "seyf-key-export-v1"`, `userId`, public keys, KDF params, salt, nonce, ct). The desktop imports it, re-derives both public keys, requires them to equal the server's verified key record, stores with DPAPI and tells the user to delete the file. This is a transport format, not part of `seyf-v1`.
3. Never: generate keys silently, reset the account, ask for the Keycloak password, or read the browser's IndexedDB.

Stored on disk (`%LOCALAPPDATA%\Seyf`): `keys.bin` = DPAPI(CurrentUser, entropy `"seyf-windows-keys-v1"`) over `user_id ‖ x_sk ‖ ed_seed ‖ pin`. Refresh token: Windows Credential Manager (`Seyf/refresh`), which DPAPI-protects it. Access token: memory only.

## 5. Threat-model delta

| New asset or path | Risk | Mitigation |
|---|---|---|
| Identity keys on the PC | Malware as the same user reads them | DPAPI binds to the Windows account; idle auto-lock (15 min) wipes keys from memory; lock/unmount wipe. Same-user malware is out of scope, as for the browser. |
| Plaintext in the mount | Other processes of the user read `S:` | That is the purpose of a mounted drive; mount only while unlocked; unmount on lock. |
| Plaintext in memory | Swap, crash dumps | Bounded chunk cache (64 MiB), buffers zeroed on evict/close/lock; no logs of names or content; WER dumps excluded via `WerAddExcludedApplication`. |
| Temp files | Apps (Word, Notepad) write their own temp files on `S:` | Those go through Seyf and are encrypted like any file; Seyf itself writes no temp files. |
| Token theft | Refresh token reuse | Credential Manager, scoped to the user; access token in memory; sign-out deletes it. |
| New OIDC client | Redirect hijack on loopback | PKCE S256 + `state`; fixed port bound to 127.0.0.1 only; listener closed after one callback. |
| `.seyfkey` file | Offline guessing | Argon2id 256 MiB, passphrase ≥ 12 chars; user told to delete it; key record check on import. |
| TLS | MITM on the API | Trust only the configured Caddy root (or the OS store); no global validation bypass. |
| Server | Unchanged: sees only ciphertext, sealed keys and keyed hashes; no new route can decrypt anything. |

## 6. Tasks and risks

Tasks, in order:

1. API: `OIDC_AZP` allow-list; Keycloak `seyf-windows` client; docs wording (AGENTS.md, THREAT_MODEL.md).
2. `packages/crypto`: KAT generator (`tools/windows-e2e/gen-kats.mjs`) → `apps/windows/Seyf.Core.Tests/kats.json`.
3. `Seyf.Core`: Sodium P/Invoke, DriveCrypto, IdentityCrypto, KeyExport, ApiClient, SeyfVolume; tests.
4. Web: "Export for Windows" (sumo libsodium, lazy).
5. `Seyf.Windows`: WinFsp adapter, OIDC, DPAPI, tray, auto-lock.
6. `tools/windows-e2e`: seed script (Projects, Finance, Design, Broken, `Notes.md`, `Annual report 2026.pdf`, a broken ciphertext), live API test runner, PowerShell E2E, security scan.
7. Docs: `docs/windows-client.md`, `apps/windows/README.md`.

Risks:

- **No Windows machine in the build sandbox.** Core logic and crypto run and are tested on Linux; the WinFsp adapter compiles here but is only exercised by the PowerShell E2E on Windows.
- **Case-insensitive names.** Windows treats `A.txt` and `a.txt` as one name; the server's name hash is case-sensitive. Lookups are case-insensitive in the volume; creating a case-variant of an existing name returns "name collision".
- **Random writes.** Chunks are sealed with their position and the total count, so a write that changes the size re-encrypts the whole file. MVP: writes are buffered in memory per open handle and uploaded as a new version on close (create new id, upload, delete old, rename into place). Files over 1 GiB opened for write are refused with `STATUS_FILE_TOO_LARGE` rather than risk memory exhaustion.
- **No atomic replace on the server.** Replace is upload-new then delete-old; a crash in between leaves two entries, never a half file. The new entry carries a temporary name until the final rename.
- **WinFsp licence** for distribution (section 3).
