# Self-contained build of the Seyf desktop app for 64-bit Windows.
#   pwsh apps/windows/publish.ps1            -> apps/windows/publish/Seyf.exe (libsodium inside), plus winfsp-msil.dll
#                                              (must stay a separate file), seyf.ico and Badges\ (Explorer badge DLL, icons)
# Windows PowerShell 5.1 works too: powershell -ExecutionPolicy Bypass -File apps/windows/publish.ps1
# Needs the .NET 8 SDK. Running the result needs the WinFsp runtime (https://winfsp.dev/rel/), see apps/windows/README.md.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
dotnet test (Join-Path $here 'Seyf.sln') -c Release
if ($LASTEXITCODE -ne 0) { throw 'tests failed' }
dotnet publish (Join-Path $here 'Seyf.Windows') -c Release -r win-x64 --self-contained true `
  -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=none `
  -o (Join-Path $here 'publish')
if ($LASTEXITCODE -ne 0) { throw 'publish failed' }
foreach ($f in 'Seyf.exe', 'winfsp-msil.dll', 'seyf.ico', 'Badges/SeyfBadges.dll', 'Badges/badge-stored.ico', 'Badges/badge-syncing.ico', 'Badges/badge-attention.ico', 'Badges/badge-failed.ico') {
  if (-not (Test-Path (Join-Path $here "publish/$f"))) { throw "missing in publish/: $f" }
}
Get-FileHash (Join-Path $here 'publish/Seyf.exe') -Algorithm SHA256 | Format-List
