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

**Demo switches** (demo mode only; a signed-in session never has them, and the server is not involved). They make the
in-memory server behave like a slow or broken one, so every Explorer badge can be shown on purpose:

| Flag | Settings, "Demo server" | Effect | Badge it shows |
|---|---|---|---|
| `--demo-slow-upload` or `--demo-slow-upload=<seconds>` (0 to 120, default 3) | Slow uploads | every 4 MiB chunk upload waits that long | arrows (syncing) while a file is saved |
| `--demo-fail-uploads` | Make uploads fail | every file upload fails as if the server were unreachable; the changes stay in memory | red X (failed) |
| `--demo-attention` | (start-up only) | adds `S:\Needs attention` with an upload that never completed (`Interrupted upload.mov`) and a file whose key doesn't open (`Unreadable file xxxxxxxx`) | amber `!` (attention) |

The Settings switches apply at once. Example: `Seyf.exe --demo --demo-attention --demo-slow-upload=5`.

### How the drive looks in Explorer

- It appears as **Seyf (S:)** with the Seyf icon. The volume label is "Seyf" (`vol S:`). The icon and label are set per
  user, without admin, under `HKCU\Software\Classes\Applications\Explorer.exe\Drives\<letter>` (`DefaultIcon` points
  at a copy of `seyf.ico` in `%LOCALAPPDATA%\Seyf\`, never at the build or download folder; `DefaultLabel`). Seyf marks the key it creates and only ever changes or removes a
  marked key, so a user's own icon for that letter is left alone. The key is removed on unmount, lock and quit, and on
  the next start after a crash (a letter that is mounted at that moment is skipped).
- Items get their normal per-type icons, thumbnails, Open with and Properties: each item has its own stable file id,
  and every time is a valid Windows time. A time Windows can't represent (before 1601) is reported as "no time"
  rather than failing the call; the root folder is dated when the drive was mounted.
- Seyf's file ACL grants the signed-in user, SYSTEM and Administrators. Sandboxed (AppContainer) apps get no access,
  so a sandboxed previewer or thumbnailer may show a generic icon or preview for some types. That is deliberate: it
  keeps decrypted files away from Store-app sandboxes.

### Status badges in Explorer

Items on the Seyf drive carry a OneDrive-style badge, with the same states and colours as the web app's badges
(`apps/web/src/styles/skin.css` `.badge.ok / .info / .warn / .danger`, used by `FileTable.tsx` and `TransfersPanel.tsx`):

| Badge | Web equivalent | Colour | Node state (`Seyf.Core/Volume/SeyfVolume.cs`) |
|---|---|---|---|
| Tick: stored | "Uploaded" / no badge on a finished file (tone `ok`) | lime `#daf43f`, ink tick | file: `Readable`, `Finished`, not `Dirty`, not `Pending`. Folder: nothing below it syncing or failed |
| Arrows: syncing | "Encrypting", "Uploading", "Uploading n%" (tone `info`) | light grey `#c9c9c9` (web `--info`), ink arrows | `Dirty` (written in Explorer, not saved yet) or `Pending` (created here, first upload not done). Folder: a file below it is syncing |
| `!`: needs attention | "Incomplete", "Can't be opened" (tone `warn`) | amber `#f2b54a`, ink `!` | `!Finished` (an upload that never completed) or `!Readable` (the key doesn't open it: not shared with these keys). Folders never get it |
| X: failed | "Failed" (tone `danger`) | red `#ff5f5f`, white X | the drive's last save of the file failed and it still has unsaved changes (`SeyfFileSystem.SaveFailed`; cleared by the next successful save). Folder: a file below it failed. The sidebar also says how many files couldn't be saved, until they are |
| none | | | not listed in memory yet, the drive root, or Seyf is locked or not running |

A tampered file (`Broken` in the demo) has a readable key and a complete upload, so it gets the tick until it is read:
tampering is only detected chunk by chunk while reading, and reading every file to badge it would download everything.
"Online-only" (OneDrive's cloud) has no Seyf equivalent: every file on S: is fetched on demand and never kept on disk.

**How it works.** `SeyfBadges.dll` (`apps/windows/SeyfBadges/seyf_badges.c`, plain C, built with zig) holds four icon
overlay handlers, one per badge. For each item Explorer shows, it asks the running app over a per-user named pipe
(`Platform/BadgeServer.cs`), which answers from memory only (`SeyfVolume.Peek`, `BusyPaths`), never from the network.
The app re-checks the items Explorer asked about every second, plus every file being saved or whose save failed, and
for each one whose badge changed sends `SHCNE_UPDATEITEM` for the item and `SHCNE_UPDATEDIR` for its folder (what F5
does), then both once more 2 s later. A folder view re-asks every badge then, the same way as when the folder is
opened, so badges follow uploads, saves and failures live, also while a copy is still running. While the drive is mounted the app publishes its letter and pipe under
`HKCU\Software\Seyf\Badges`; the DLL answers "no badge" at once for every other drive, and for everything when the
key is gone (lock, quit, and the next start after a crash all remove it). Names and paths are never logged.

**Why icon overlays, and the one admin step.** We checked three ways to put badges in native Explorer:

- *Cloud Files API / StorageProvider* (what OneDrive uses now, with the Status column) needs a sync root, and the
  Cloud Files filter driver only supports NTFS volumes (Microsoft's cfapi documentation). It cannot run on the WinFsp
  `S:` drive. Running it on a folder such as `%USERPROFILE%\Seyf` would hydrate files as plaintext on the NTFS disk,
  which invariant 1 forbids (no plaintext on disk; the drive keeps it in memory only).
- *Icon overlay handlers* work on any volume, including WinFsp. Explorer reads them only from
  `HKLM\...\Explorer\ShellIconOverlayIdentifiers`, so registering them needs admin **once per PC**.
- *Anything without admin*: folder `desktop.ini` icons only replace folder icons (no per-file badge). Marking files
  with the offline or placeholder attributes would at best show Windows' own icons, and offline files lose thumbnails.
  Neither gives our badges.

So Seyf uses overlay handlers. **Settings, "Status badges in File Explorer", Set up badges** (or
`Seyf.exe --install-badges`) asks for admin through UAC, copies the DLL and its icons to
`%ProgramFiles%\Seyf\Badges\<version>\` and registers them; **Remove** (`--uninstall-badges`) undoes it. Explorer
loads overlay handlers when it starts: restart Explorer (or sign out and in) after either. Showing badges for a mounted
drive needs no admin.

**The overlay limit.** Windows shows about 11 overlay handlers, picked in name order, and sync clients put spaces in
front of their names to come first (OneDrive registers 7 or more). Seyf's four names get one more leading space than
any other entry, so Seyf's badges always show. The handlers that then sort last lose theirs: on a PC with OneDrive and
Windows' own handlers that can be up to four of OneDrive's, typically its least used ones. **Remove** gives them back.
`HKLM\...\ShellIconOverlayIdentifiers` shows the order.

Rebuild the DLL after changing `seyf_badges.c`: `sh apps/windows/SeyfBadges/build.sh path/to/zig` (zig 0.14.1; the
build is reproducible, SHA-256 of the checked-in DLL: `52df82062cec8956d5551c9a0eaf9867e6bc0cfda962aed930e445bcb33eeedf`).
Badge icons: `python3 apps/windows/tools/make_icon.py`.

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

Shell extensions other than the status badges, thumbnails (beyond what Explorer makes from file content), offline mode or sync,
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
pwsh apps/windows/publish.ps1      # runs every test in Seyf.sln, then publishes
# or, with Windows PowerShell 5.1:
powershell -ExecutionPolicy Bypass -File apps/windows/publish.ps1
```

The output is `apps/windows/publish/`:

| File | What |
|---|---|
| `Seyf.exe` | the app, self-contained (libsodium inside; no .NET runtime needed) |
| `winfsp-msil.dll` | the WinFsp .NET wrapper. It must stay a separate file: it finds its own version through its file path, which a single-file bundle doesn't have, and without it the drive can't mount |
| `seyf.ico` | the drive icon; copied to `%LOCALAPPDATA%\Seyf\` when the drive mounts |
| `Badges\` | `SeyfBadges.dll` and the four badge icons; copied to `%ProgramFiles%\Seyf\Badges\` by `--install-badges` |

The script stops if any of them is missing. To install, copy the whole `publish` folder anywhere, such as
`%LOCALAPPDATA%\Programs\Seyf\`; `Seyf.exe` needs `winfsp-msil.dll` beside it for the drive; `seyf.ico` and `Badges\` only for the icon and badge setup.
Nothing registered points into this folder, so it can be moved or deleted later (remove the badges first, below).
To start Seyf at sign-in, put a shortcut in `shell:startup`.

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

### Run against the local stack (not demo)

On the Windows PC, with Docker Desktop running and Git Bash (comes with Git for Windows):

1. In Git Bash at the repo root: `infra/scripts/up.sh`. If another web server (such as IIS) holds port 80, first run
   `echo SEYF_HTTP_PORT=8080 >> .env` (port 80 only redirects to HTTPS; 443 is what Seyf uses, and it must be free). On first run it creates `.env` with fresh random secrets
   (`infra/scripts/gen-env.sh`), builds and starts the stack (API, Keycloak, Postgres, storage, Caddy), adds the demo
   users and writes `infra/data/caddy-local-root.crt`. Never copy values out of `.env`.
2. Windows does not resolve `*.localhost` subdomains for apps other than browsers. In an admin PowerShell:
   `Add-Content $env:windir\System32\drivers\etc\hosts "127.0.0.1 seyf.localhost auth.seyf.localhost s3.seyf.localhost view.seyf.localhost"`.
3. Trust the local CA for your user (PowerShell, no admin):
   `Import-Certificate -FilePath infra\data\caddy-local-root.crt -CertStoreLocation Cert:\CurrentUser\Root`.
   Or instead set Settings, Server, CA file to that path.
4. Open `https://seyf.localhost` in the browser, sign in as `leyla@seyf.local` (password: `DEMO_USER_PASSWORD` in
   `.env`; read it there yourself), set up keys and keep the recovery code.
5. Run Seyf **without** `--demo`: `apps\windows\publish\Seyf.exe` (or
   `dotnet run --project apps/windows/Seyf.Windows`). Settings shows `https://seyf.localhost/api` and
   `https://auth.seyf.localhost/realms/seyf` (the defaults). Sign in in the browser tab, paste the recovery code,
   compare the fingerprint, confirm.
6. `S:` mounts with Leyla's files. Copy a file in: arrows, then the tick (a small file may go straight to the tick).
   Upload a file in the web app, press F5 in Explorer: it appears in `S:` with a tick.
7. Failed badge against the real API: copy a large file (a few hundred MB) into `S:`, and while it shows arrows stop the
   API (`docker compose stop api` in Git Bash): the file turns red. `docker compose start api`, open the file in `S:`
   and save it again (or copy it in again, replacing it): arrows, then the tick.
8. Lock (sidebar or tray): `S:` disappears and `HKCU\Software\Seyf\Badges` has no `Drive` value. Unlock: `S:` is back.

`docker compose down` stops the stack and keeps its data.

### Remove

1. If the badges were set up: `Seyf.exe --uninstall-badges` (asks for admin), or Settings, **Remove**. This removes the
   four `SeyfBadge*` keys under `HKLM\...\Explorer\ShellIconOverlayIdentifiers`, the four CLSIDs, the Shell Extensions
   Approved entries and `%ProgramFiles%\Seyf\Badges` (and `%ProgramFiles%\Seyf` when empty). A DLL Explorer still has
   loaded is deleted at the next restart. Restart Explorer (below) or Windows.
2. Choose **Sign out** in the account menu (or "Not you? Sign out" when locked). This unmounts the drive, revokes the
   refresh token, deletes it from Credential Manager and overwrites and deletes `keys.bin`.
3. Delete the folder holding `Seyf.exe` and `%LOCALAPPDATA%\Seyf`.

### Troubleshooting

- **Restart Explorer** (after setting up or removing badges): Task Manager, Windows Explorer, Restart. Or in
  PowerShell: `Stop-Process -Name explorer -Force; Start-Process explorer`.
- **No badges at all.** Check, in order: badges are set up (Settings offers **Remove**, not **Set up badges**; `reg query
  "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\ShellIconOverlayIdentifiers"` lists the four
  `SeyfBadge*` keys first); Explorer was restarted after that; `S:` is mounted (`reg query HKCU\Software\Seyf\Badges`
  shows `Drive` and `Pipe`); the folder has been listed (badges come from memory only, so open the folder once).
- **Ask the app what badge a path gets** (while `S:` is mounted; prints 0 none, 1 stored, 2 syncing, 3 attention,
  4 failed). If this is right but Explorer shows otherwise, the problem is on Explorer's side (restart it):
  ```powershell
  $name = (Get-ItemProperty HKCU:\Software\Seyf\Badges).Pipe -replace '^\\\\\.\\pipe\\', ''
  $c = [IO.Pipes.NamedPipeClientStream]::new('.', $name, 'InOut'); $c.Connect(1000)
  $b = [Text.Encoding]::Unicode.GetBytes('S:\Notes.md'); $c.Write([BitConverter]::GetBytes([uint16]($b.Length / 2)), 0, 2)
  $c.Write($b, 0, $b.Length); $c.ReadByte(); $c.Dispose()
  ```
- **Did Explorer ask at all?** Replace `'S:\Notes.md'` above with `'?syncing'`: the app answers how many times it has
  told Explorer "syncing" since the drive mounted (up to 255). Run it before and after a slow copy: if the number doesn't
  grow while the probe for the file says 2, Explorer never asked about the file during the copy.
- **Badge setup failed.** The command and Settings print the reason. "in use and differs" means an older badge DLL with
  the same version folder is loaded: restart Explorer (or Windows) and run it again.
- **The overlay limit.** Windows uses only the first ~11 overlay handlers by name. Seyf's names sort first, so a
  handler from another app (often one of OneDrive's) loses its badge while Seyf's are installed. If an app updates and
  takes the first slots back, run **Set up badges** again: it re-reads the list and puts Seyf first again.
- **OneDrive badges disappeared** after setting up Seyf's: that is the overlay limit above. **Remove** gives them back.
- **Old drive letter or icon left after a crash.** Start Seyf once: it removes the stale drive icon and badge entries.
- **`S:` not available.** Install WinFsp (Prerequisites). If the letter is taken, choose another in Settings.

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
