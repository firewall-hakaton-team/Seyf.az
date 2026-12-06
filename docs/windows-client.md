# Seyf for Windows

Seyf for Windows is a desktop app for **My files**. It has a full file browser in its own window, and it can also
show My files as a drive letter (`S:` by default) in File Explorer. Every name and file is decrypted on the PC, in
memory, with the same `seyf-drive-v1` crypto the web app uses. The server still sees only ciphertext. For the
design, see [windows-client-plan.md](windows-client-plan.md).

| Sign in | Set up this PC | Check the fingerprint |
|---|---|---|
| ![Sign in](img/windows/01-sign-in.png) | ![Recovery code](img/windows/03-setup-recovery-code.png) | ![Fingerprint](img/windows/05-setup-fingerprint.png) |
| **My files** | **Uploads and transfers** | **Locked** |
| ![My files](img/windows/06-drive-my-files.png) | ![Transfers](img/windows/10-drive-uploaded.png) | ![Locked](img/windows/16-locked.png) |
| **Empty folder: drop zone** | **Dragging files in** | **Settings** |
| ![Drop zone](img/windows/13-drive-empty-drop-zone.png) | ![Drag over](img/windows/14-drive-drag-over.png) | ![Settings](img/windows/15-settings.png) |

The app uses the web app's "Vision" look (docs/ui-handoff.md): black and lime, glass cards, a bento summary with one
lime hero tile, the lime pill for the current sidebar item, the dashed drag-to-upload drop zone, Plus Jakarta Sans and
the same icons and copy, so both feel like one product. Motion is transform and opacity only, and off when Windows'
"Show animations" setting is off.

## The app

| Screen | What it does |
|---|---|
| Sign in | One button opens your browser to sign in with your organisation account (OIDC + PKCE). The app never sees your password. It continues by itself when the browser is done. |
| Set up this PC | First run only. Paste your recovery code, or choose a `.seyfkey` file and its passphrase. Then compare the fingerprint with the web app and confirm. |
| My files | Stats strip (used, available, files here, drive). Breadcrumbs, filter, sortable columns (folders first), multi-select with a selection toolbar, row actions on hover, right-click menu. Upload with the button or by dropping files on the list. |
| Transfers | Every upload and download with its state (Waiting, Encrypting, Uploading, Downloading, Uploaded, Saved, Failed, Cancelled), progress and a Cancel button. Downloads go to `name.partial` and are renamed when complete; a failed or cancelled one leaves nothing behind and never overwrites an existing file. |
| Keyboard | Enter open, Backspace or Alt+← up, F2 rename, Delete delete, F5 refresh, Ctrl+U upload, Ctrl+Shift+N new folder, Ctrl+F filter, Esc clear selection or filter. |
| File Explorer switch | Shows or hides My files as `S:`. "Open in File Explorer" opens the drive. The browser and the drive share one volume, so a change in one shows in the other. |
| Settings (gear, on every screen) | Drive letter, mount on unlock, auto-lock minutes, server addresses, private CA file (checked when saved). |
| Locked | Keys are on the PC (DPAPI) but not in memory. One click unlocks. |

Closing the window while the drive is mounted keeps Seyf in the tray (Open Seyf, Open drive, Lock, Quit), so the
drive stays available. Otherwise closing quits.

### Demo mode

`Seyf.exe --demo` (and any run off Windows) uses an offline server inside the app, with sample files and the
public test identity from the known-answer vectors. The set-up screen offers its recovery code and key file.
Nothing is sent anywhere and the demo keys live in a temp folder that is deleted on exit.

On Windows with WinFsp installed, the File Explorer switch works in demo mode too: the in-memory demo volume is
mounted (default `S:`) through the same `SeyfFileSystem` and WinFsp path as a real account, so the drive can be shown
and tested offline. Files copied in are encrypted before they reach the in-memory server, exactly as with a real one;
everything is gone when the app exits. This is client-only and needs no server change, so it does not conflict with
AGENTS.md invariant 9 (no demo endpoints on the server). Without WinFsp the sidebar says to install it; off Windows the
drive is not available.

Test the drive in demo mode:

1. `dotnet run --project apps/windows/Seyf.Windows -- --demo`, sign in, use the demo recovery code, confirm.
2. Turn on File Explorer in the sidebar. `S:` (or the letter chosen in Settings) opens in Explorer with the sample files.
3. Open a sample file from `S:`; copy a new file into `S:`, then press Refresh (F5) in the app: it is listed.
4. Lock Seyf: `S:` disappears. Quit (tray, Quit Seyf) or end the process: `S:` disappears (WinFsp removes a drive when
   the process that serves it ends).

### How the drive looks in Explorer

- It appears as **Seyf (S:)** with the Seyf icon. The volume label is "Seyf" (`vol S:`). The icon and label are set per
  user, without admin, under `HKCU\Software\Classes\Applications\Explorer.exe\Drives\<letter>` (`DefaultIcon` points
  at `seyf.ico` next to `Seyf.exe`; `DefaultLabel`). Seyf marks the key it creates and only ever changes or removes a
  marked key, so a user's own icon for that letter is left alone. The key is removed on unmount, lock and quit, and on
  the next start after a crash (a letter that is mounted at that moment is skipped).
- Items get their normal per-type icons, thumbnails, Open with and Properties: each item has its own stable file id,
  and every time is a valid Windows time. A time Windows can't represent (before 1601) is reported as "no time"
  rather than failing the call; the root folder is dated when the drive was mounted.
- Seyf's file ACL grants the signed-in user, SYSTEM and Administrators. Sandboxed (AppContainer) apps get no access,
  so a sandboxed previewer or thumbnailer may show a generic icon or preview for some types. That is deliberate: it
  keeps decrypted files away from Store-app sandboxes.

## What the drive does

| In Explorer | What happens |
|---|---|
| Browse `S:\` and its folders | `GET /api/storage?dirId=`, then each name is decrypted locally. The server UUID is the node id. A listing is cached for 3 s. |
| Open, preview or copy a file out | Each 4 MiB chunk is fetched on demand and authenticated before any byte reaches the caller. Random reads work. |
| Copy a file in, save from an app | Writes go into a plaintext buffer in memory. On save or close, the file is encrypted and uploaded chunk by chunk, each chunk with its SHA-256 checksum. |
| New folder, rename, move, delete | `POST /storage` (with `mime: dir`), `PUT /storage/:id`, `POST /storage/move-many`, `DELETE /storage/:id` |
| Properties | Sizes, modified times and free space (from `POST /storage/stats`) |
| Zero-byte, multi-chunk, Unicode and long names | Supported. A zero-byte file is one 40-byte chunk. Names up to 255 UTF-16 units. |
| Items this PC cannot decrypt | Shown as `Unreadable file <id>`, read-only. Opening one fails, and nothing crashes. |
| Corrupted ciphertext | The read fails with `STATUS_DATA_ERROR`. No byte of the bad chunk is returned, and nothing is written to disk. |

### Limits and deliberate choices

- **Saving re-uploads the whole file.** Chunks are authenticated with their index and the total count, so a change
  in place re-encrypts everything. The file is uploaded under a new id with a temporary name (`.seyf-saving-xxxxxxxx`),
  then the old one is deleted and the new one is renamed. A failure leaves the old file intact.
- **Write buffers live in memory.** A file being written is held in RAM until it is saved, and nothing goes to a
  temp file. For that reason, files written through the drive (copied in or edited) are capped at 1 GiB; beyond that,
  writes fail with `STATUS_FILE_TOO_LARGE`. Reading has no cap. To upload larger files, use the web app.
- **Name mapping.** Windows forbids some characters that web names may contain (`\ / : * ? " < > |`, trailing dots
  and spaces, reserved names such as `CON`). These are shown with full-width look-alikes. If two names differ only in
  case, the second gets a ` (<id8>)` suffix, because Windows is case-insensitive.
- **Search tokens.** Files created on Windows get the same name hash and search tokens as files from the web app,
  so web search finds them.
- **Timestamps.** The server stores `fileModifiedAt` when a file is uploaded. Changing a time without changing the
  content lasts only until remount.

### Non-goals in this version

Shell extension and overlay icons, thumbnails (beyond what Explorer makes from file content), offline mode or sync,
the inbox and shared items, more than one Windows user per process, a signed MSI installer, ACLs (every item is
owned by the signed-in user), and alternate data streams.

## Security

The server stays zero-knowledge. This client sits inside the trust boundary, next to the browser
([THREAT_MODEL.md](THREAT_MODEL.md), threats W1 to W6).

| Secret | Where it lives |
|---|---|
| Identity keys (`x_sk`, Ed25519 seed) | `%LOCALAPPDATA%\Seyf\keys.bin`: DPAPI (CurrentUser) with app entropy. The blob also pins the fingerprint of your key record. If the server later serves a different, validly signed record (a reset or a substitution), Seyf stops instead of trusting it. |
| File keys, plaintext | Process memory only. Zeroed on close, eviction, lock and unmount. The chunk cache is bounded (64 MiB by default). |
| Access token | Memory only |
| Refresh token | Windows Credential Manager (`Seyf/seyf-windows/refresh`), stored for the local machine and never roamed |

Also:

- **Lock** (the lock button, the tray, after 15 minutes idle, or when Windows locks). A running upload or download
  counts as activity; locking cancels transfers and waits for them to stop before keys are wiped. If a file on the
  drive can't be saved, the idle lock retries and says so, then locks anyway after 15 more minutes; a Windows lock
  always locks at once (it waits at most 10 s for transfers and 20 s for drive saves, then wipes whatever failed). A
  lock that is refused changes nothing. Lock saves open files, unmounts and wipes every key and plaintext byte from
  memory. **Unlock** reads the keys from DPAPI again. Lock protects memory and the
  mounted drive. It does not protect against malware already running as you, which could also call DPAPI. That is
  the same limit the browser has.
- **No logs.** Seyf writes no log file. Errors appear in the window without content. Seyf excludes
  itself from Windows Error Reporting, so a crash ships no heap.
- **Sign-in.** Sign-in uses OIDC authorization code with PKCE (S256) in your default browser, with a loopback
  redirect to `http://127.0.0.1:47613/callback`. `seyf-windows` is a public client, so Seyf never sees your
  password. The callback is checked against a random `state`. If the sign-in expires or is revoked
  while Seyf is open, it locks and shows the sign-in screen; the keys stored on this PC stay, so signing in again
  unlocks without the recovery code.
- **TLS.** TLS is validated normally. For the local stack, you can either trust Caddy's root in Windows or set
  `caFile`. That CA is then trusted only for Seyf's own connections, and a name mismatch is never forgiven.
- **Keys come only from you.** They come from your recovery code, or from a passphrase-wrapped `.seyfkey` file that
  you export from the web app (Contacts → **Export for Windows**: Argon2id, then XChaCha20-Poly1305 with your user
  id in the AAD). Seyf never creates or resets keys, never asks for your Keycloak password and never reads browser
  storage. Before saving, it shows your key fingerprint so you can compare it with the web app.

## Prerequisites

1. **Windows 10 or 11, 64-bit.**
2. **WinFsp 2.1 or later.** Install the MSI from <https://winfsp.dev/rel/> with the default "Core" feature. This is
   the only part that needs administrator rights. Without it, mounting fails with "WinFsp is not installed".
   - **Licence.** WinFsp is GPLv3 with a FLOSS exception. Seyf links to it from open-source code, which the
     exception allows. If you distribute Seyf as proprietary software, you need a commercial WinFsp licence from
     its author. Bundling the MSI in an installer counts as distribution too.
3. **The Seyf stack.** For local testing, run `infra/scripts/up.sh`. The Keycloak realm contains the public client
   `seyf-windows`, and `infra/scripts/seed-users.sh` adds it to an existing realm. The API accepts tokens for
   `OIDC_AZP=seyf-web,seyf-windows`.
4. **Trust for `https://seyf.localhost`** (local stack only). Run `infra/scripts/trust-local-ca.sh`, which writes
   `infra/data/caddy-local-root.crt`. Then either import that file into *Current User → Trusted Root
   Certification Authorities*, or set `"caFile"` in the config to the file's path.
5. **An account with keys.** Sign in to the web app once, set up keys, and keep your recovery code. You can also
   export a key file under Contacts → Export for Windows.

## Install and first run

Build from source on Windows with the .NET 8 SDK:

```powershell
pwsh apps/windows/publish.ps1      # runs the C# tests, then writes apps/windows/publish/Seyf.exe
```

`Seyf.exe` is self-contained and includes libsodium, so it does not need the .NET runtime. To install it, copy it
anywhere, such as `%LOCALAPPDATA%\Programs\Seyf\`. To start it at sign-in, put a shortcut in `shell:startup`.

First run:

1. Start `Seyf.exe`. The Seyf window opens.
2. Click **Sign in with your browser** and finish signing in in the tab that opens.
3. On **Set up this PC**, paste your recovery code (or choose the **Key file** tab).
4. Compare the fingerprint with the web app (Contacts → Your fingerprint) and click **They match**.
5. Your files appear. `S:` appears in File Explorer too, unless you turned that off in Settings.

Later runs sign in silently with the stored refresh token and unlock with the keys DPAPI holds. Starting `Seyf.exe`
again brings the open window to the front. `Seyf.exe --exit` saves, unmounts, wipes and quits the running instance.

### Configuration

The config file is `%LOCALAPPDATA%\Seyf\config.json`. It is written with these defaults on first run and holds no
secrets. Settings in the app edit it.

```json
{
  "apiBase": "https://seyf.localhost/api",
  "issuer": "https://auth.seyf.localhost/realms/seyf",
  "clientId": "seyf-windows",
  "redirectPort": 47613,
  "webApp": "https://seyf.localhost/",
  "caFile": null,
  "drive": "S:",
  "idleLockMinutes": 15,
  "cacheMiB": 64,
  "mountOnUnlock": true
}
```

If you change `redirectPort`, also change the redirect URI of the `seyf-windows` client in Keycloak. If the file
can't be read, or its `caFile` can't be loaded, Seyf starts with the defaults (and no extra CA) and says so.

### Remove

To remove Seyf from this PC, choose **Sign out** in the account menu (or "Not you? Sign out" when locked). This unmounts the drive, revokes the
refresh token, deletes it from Credential Manager and overwrites and deletes `keys.bin`. Then delete `Seyf.exe` and
`%LOCALAPPDATA%\Seyf`.

## Tests

| What | Where | How |
|---|---|---|
| Crypto known-answer tests (sealed key, names, 4 MiB, empty and multi-chunk, wrong key, flipped byte, key export) | `apps/windows/Seyf.Core.Tests/CryptoKatTests.cs`, vectors from `tools/windows-e2e/gen-kats.mjs` | `dotnet test apps/windows/Seyf.Core.Tests` (Linux or Windows) |
| Lock waits for transfers, forced lock cancels them and wipes even when the drive fails, a refused lock changes nothing, expired sign-in keeps the keys, sign-out forgets them | `apps/windows/Seyf.Windows.Tests/SessionTests.cs` | `dotnet test apps/windows/Seyf.Windows.Tests` (Linux or Windows) |
| Volume logic against an in-memory server with the real API rules | `VolumeTests.cs`, `Seyf.Core/Api/InMemoryStorageApi.cs` | same |
| Every screen of the app, headless, in demo mode | `apps/windows/Seyf.Screenshots` | `dotnet run --project apps/windows/Seyf.Screenshots -- <dir>` |
| Sign-in (PKCE, loopback state) and key vault (pin, wrong user, tampered record) | `AuthTests.cs` | same |
| Live API: the volume against the compose stack as Leyla | `LiveApiTests.cs` | `node tools/windows-e2e/seed.mjs && node tools/windows-e2e/run-live-api.mjs` |
| Drive E2E steps 1 to 9, the plaintext scan, server blindness | `tools/windows-e2e/e2e.ps1`, `security-scan.ps1` | `pwsh tools/windows-e2e/e2e.ps1` on Windows, with the stack up and the PC set up once as Leyla |

The E2E reads the demo password from `.env`, and the recovery codes from `infra/data/e2e-recovery-codes.json`
(written by `tools/e2e/live.mjs`). It reads them only at run time and never prints them.
