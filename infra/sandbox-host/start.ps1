# Start the Windows Sandbox detonator on this Windows host (#67, docs/windows-sandbox.md).
# Needs: Windows 11 24H2+ with the Windows Sandbox feature (wsb CLI) and Node 24.
# -Show (demo): every detonation opens the Windows Sandbox window, so the run can be watched.
param([int]$Port = 8090, [int]$RunSeconds = 30, [switch]$Show)
$ErrorActionPreference = 'Stop'
if (-not (Get-Command wsb.exe -ErrorAction SilentlyContinue)) {
  throw 'wsb.exe not found: enable Windows Sandbox (Containers-DisposableClientVM) and use Windows 11 24H2 or later.'
}
$env:DETONATE = 'wsb'
$env:PORT = "$Port"
# Docker Desktop forwards host.docker.internal to the host's loopback, so the detonator listens on
# 127.0.0.1 only: no other machine can reach it and no firewall rule is needed.
$env:HOST = '127.0.0.1'
$env:DETONATE_RUN_SECONDS = "$RunSeconds"
$env:DETONATE_SHOW = if ($Show) { '1' } else { '' }
Set-Location (Join-Path $PSScriptRoot '..\..\apps\sandbox')
node src/server.ts
