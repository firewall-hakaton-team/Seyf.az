# apps/windows: Seyf for Windows

This is a tray app that mounts Seyf **My files** as drive `S:`. It is built with C# and .NET 8, uses WinFsp for the
drive and libsodium through P/Invoke. To use it, see [docs/windows-client.md](../../docs/windows-client.md).

| Project | What |
|---|---|
| `Seyf.Core` | Cross-platform core: `seyf-drive-v1` and identity crypto, the `/api/storage` client with scoped TLS trust, OIDC with PKCE and loopback, the key vault, and the volume logic (path map, chunked reads, buffered writes, NTSTATUS mapping) |
| `Seyf.Core.Tests` | xUnit: known-answer tests against `packages/crypto`, the volume against a fake server, auth, and live API tests (skipped unless `SEYF_LIVE_TOKEN` is set) |
| `Seyf.Windows` | WinFsp adapter (`SeyfFileSystem`), DPAPI vault, Credential Manager, tray UI, idle and session lock |

## Prerequisites

- **.NET 8 SDK.** It builds on Windows, and `Seyf.Windows` also builds on Linux or macOS through
  `EnableWindowsTargeting`.
- **WinFsp 2.1 or later** from <https://winfsp.dev/rel/>, to run the drive. This needs admin rights once, for the
  MSI. WinFsp is GPLv3 with a FLOSS exception; proprietary distribution needs a commercial WinFsp licence.
- **A Seyf stack** whose Keycloak has the `seyf-windows` client (`infra/keycloak/realm-seyf.json`).

## Build, test, publish

```powershell
dotnet test apps/windows/Seyf.Core.Tests        # unit and known-answer tests (Linux too)
dotnet build apps/windows/Seyf.Windows          # the tray app
pwsh apps/windows/publish.ps1                   # self-contained single file: apps/windows/publish/Seyf.exe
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
