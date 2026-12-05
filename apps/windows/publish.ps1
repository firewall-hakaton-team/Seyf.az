# Self-contained build of the Seyf desktop app for 64-bit Windows.
#   pwsh apps/windows/publish.ps1            -> apps/windows/publish/Seyf.exe (+ native libsodium)
# Needs the .NET 8 SDK. Running the result needs the WinFsp runtime (https://winfsp.dev/rel/), see apps/windows/README.md.
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
dotnet test (Join-Path $here 'Seyf.Core.Tests') -c Release
dotnet publish (Join-Path $here 'Seyf.Windows') -c Release -r win-x64 --self-contained true `
  -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=none `
  -o (Join-Path $here 'publish')
Get-FileHash (Join-Path $here 'publish/Seyf.exe') -Algorithm SHA256 | Format-List
