# Start the Windows Sandbox detonator on this Windows host (#67, docs/windows-sandbox.md).
# Needs: Windows 11 24H2+ with the Windows Sandbox feature (wsb CLI) and Node 24.
param([int]$Port = 8090, [int]$RunSeconds = 30)
$ErrorActionPreference = 'Stop'
if (-not (Get-Command wsb.exe -ErrorAction SilentlyContinue)) {
  throw 'wsb.exe not found: enable Windows Sandbox (Containers-DisposableClientVM) and use Windows 11 24H2 or later.'
}
$env:DETONATE = 'wsb'
$env:PORT = "$Port"
# Docker Desktop reaches the host through its own gateway; bind to all interfaces and keep the
# Windows firewall closed to other machines (inbound rules are not added by this script).
$env:HOST = '0.0.0.0'
$env:DETONATE_RUN_SECONDS = "$RunSeconds"
Set-Location (Join-Path $PSScriptRoot '..\..\apps\sandbox')
node src/server.ts
