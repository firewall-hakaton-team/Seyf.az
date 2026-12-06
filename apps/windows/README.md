# apps/windows: Seyf for Windows

This is the Seyf desktop app for Windows. It is a window with sign-in, a set-up wizard, a lock screen and a file
browser for **My files**, and it can also show My files as drive `S:` in File Explorer. It is built with C# and
.NET 8 and Avalonia, uses WinFsp for the drive and libsodium through P/Invoke. To use it, see
[docs/windows-client.md](../../docs/windows-client.md).

To try it without a server, on any OS, run `dotnet run --project apps/windows/Seyf.Windows -- --demo`.

| Project | What |
|---|---|
| `Seyf.Core` | Cross-platform core: `seyf-drive-v1` and identity crypto, the `/api/storage` client with scoped TLS trust, OIDC with PKCE and loopback, the key vault, and the volume logic (path map, chunked reads, buffered writes, NTSTATUS mapping) |
| `Seyf.Core.Tests` | xUnit: known-answer tests against `packages/crypto`, the volume against the in-memory server, auth, and live API tests (skipped unless `SEYF_LIVE_TOKEN` is set) |
| `Seyf.Windows.Tests` | xUnit: sign-in, setup, lock and transfer leases on the offline demo server |
| `Seyf.Windows` | The app: Avalonia views and view models (`Views/`, `ViewModels/`), the session state machine and backends (`Services/`), and the Windows parts (`Platform/`: WinFsp adapter, DPAPI vault, Credential Manager) |
| `Seyf.Windows/Assets/Fonts` | Plus Jakarta Sans (SIL OFL 1.1, `OFL.txt`), the web app's typeface, as static weights |
| `Seyf.Windows/Assets/seyf.ico` | The Seyf mark at 16 to 256 px: `Seyf.exe`'s icon and the File Explorer drive icon. Regenerate with `python3 apps/windows/tools/make_icon.py` |
| `SeyfBadges/` | File Explorer status badges: four icon overlay handlers in plain C (`seyf_badges.c`), built with zig into `Seyf.Windows/Assets/Badges/SeyfBadges.dll` (checked in), with the badge icons. Installed per PC by `Seyf.exe --install-badges` |
| `Seyf.Screenshots` | Drives the app headless through every screen in demo mode and saves PNGs (`docs/img/windows/`) |

## Prerequisites

- **.NET 8 SDK.** Everything builds on Windows, Linux and macOS. Off Windows the app runs in demo mode only.
- **WinFsp 2.1 or later** from <https://winfsp.dev/rel/>, to run the drive. This needs admin rights once, for the
  MSI. WinFsp is GPLv3 with a FLOSS exception; proprietary distribution needs a commercial WinFsp licence.
- **A Seyf stack** whose Keycloak has the `seyf-windows` client (`infra/keycloak/realm-seyf.json`).

## Build, test, publish

```powershell
dotnet test apps/windows/Seyf.sln               # core and app tests (Linux too)
dotnet run --project apps/windows/Seyf.Windows -- --demo   # the app, offline, with sample files (and S: if WinFsp is installed)
pwsh apps/windows/publish.ps1                   # self-contained single file: apps/windows/publish/Seyf.exe
dotnet run --project apps/windows/Seyf.Screenshots -- docs/img/windows   # re-render the screenshots
```

To regenerate the known-answer vectors after a change to `packages/crypto`, run
`npm run build -w @seyf/crypto && node tools/windows-e2e/gen-kats.mjs`.

## Rules for this code

- No plaintext, file key or private key goes to disk, logs, temp files or exceptions. Error messages carry status
  codes and reasons only, never names or content.
- Every plaintext buffer is zeroed when it is dropped: `PlainBuffer`, `ChunkCache` eviction, `IdentityKeys`, and
  pooled read and write buffers.
- TLS validation is never turned off. Extra trust is one root CA, for these connections only.
- Use only `/api/storage`, `/api/me` and `/api/keys/me`. Add no server-side decrypt path.
