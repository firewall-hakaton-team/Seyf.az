<#
.SYNOPSIS
  Looks for plaintext the Seyf drive must never leave on this PC.

.DESCRIPTION
  Searches for each -Canary / -Marker string (UTF-8 and UTF-16LE) in:
    - %TEMP% (recursively; files up to 256 MiB)
    - %LOCALAPPDATA%\Seyf (only keys.bin, a DPAPI blob, and config.json should be there)
    - crash dumps and Windows Error Reporting queues (%LOCALAPPDATA%\CrashDumps, ...\WER, %ProgramData%\...\WER)
    - the current user's registry (exported to a temp file that is scanned and deleted)
    - the Application and System event logs of the last 24 hours
  Also checks that config.json holds no token and that nothing else was written under %LOCALAPPDATA%\Seyf.
  Exit 0 when nothing is found.

.EXAMPLE
  pwsh tools/windows-e2e/security-scan.ps1 -Canary SEYFWINCANARY1234 -Marker SEYF-BROKEN-PLAINTEXT
#>
param(
  [Parameter(Mandatory)][string[]]$Canary,
  [string[]]$Marker = @()
)
$ErrorActionPreference = 'Stop'
$needles = @($Canary + $Marker | Where-Object { $_ })
# The leading comma keeps each byte[] whole (PowerShell would otherwise unroll it into single bytes).
$patterns = foreach ($n in $needles) { , [Text.Encoding]::UTF8.GetBytes($n); , [Text.Encoding]::Unicode.GetBytes($n) }
$found = [Collections.Generic.List[string]]::new()

Add-Type -TypeDefinition 'public static class SeyfScan { public static bool Has(byte[] h, byte[] n) { return System.MemoryExtensions.IndexOf(new System.ReadOnlySpan<byte>(h), new System.ReadOnlySpan<byte>(n)) >= 0; } }'
function Contains([byte[]]$hay, [byte[]]$needle) { return [SeyfScan]::Has($hay, $needle) }
function ScanFile([string]$path) {
  try {
    $fi = Get-Item -LiteralPath $path -Force
    if ($fi.Length -eq 0 -or $fi.Length -gt 256MB) { return }
    $bytes = [IO.File]::ReadAllBytes($path)
  } catch { return } # locked or vanished
  foreach ($p in $patterns) { if (Contains $bytes $p) { $found.Add($path); return } }
}
function ScanDir([string]$dir) {
  if (-not (Test-Path -LiteralPath $dir)) { return }
  Get-ChildItem -LiteralPath $dir -Recurse -File -Force -ErrorAction SilentlyContinue | ForEach-Object { ScanFile $_.FullName }
}

$local = [Environment]::GetFolderPath('LocalApplicationData')
ScanDir ([IO.Path]::GetTempPath())
ScanDir (Join-Path $local 'Seyf')
ScanDir (Join-Path $local 'CrashDumps')
ScanDir (Join-Path $local 'Microsoft\Windows\WER')
if ($env:ProgramData) { ScanDir (Join-Path $env:ProgramData 'Microsoft\Windows\WER') }

if ($IsWindows -or $PSVersionTable.PSEdition -eq 'Desktop') {
  $reg = Join-Path ([IO.Path]::GetTempPath()) ("seyf-reg-" + [guid]::NewGuid().ToString('N') + '.reg')
  try {
    & reg.exe export HKCU $reg /y | Out-Null
    ScanFile $reg
    if ($found -contains $reg) { $found[$found.IndexOf($reg)] = 'registry (HKCU)' }
  } finally { Remove-Item -LiteralPath $reg -Force -ErrorAction SilentlyContinue }

  foreach ($log in 'Application', 'System') {
    $events = Get-WinEvent -FilterHashtable @{ LogName = $log; StartTime = (Get-Date).AddDays(-1) } -ErrorAction SilentlyContinue
    foreach ($e in $events) { foreach ($n in $needles) { if ($e.Message -and $e.Message.Contains($n)) { $found.Add("event log $log #$($e.RecordId)"); break } } }
  }
}

$seyfDir = Join-Path $local 'Seyf'
if (Test-Path -LiteralPath $seyfDir) {
  $extra = Get-ChildItem -LiteralPath $seyfDir -Force -Recurse -File | Where-Object { $_.Name -notin 'keys.bin', 'config.json' }
  foreach ($x in $extra) { $found.Add("unexpected file $($x.FullName)") }
  $cfg = Join-Path $seyfDir 'config.json'
  if ((Test-Path $cfg) -and (Select-String -LiteralPath $cfg -Pattern 'eyJ[A-Za-z0-9_-]{10,}|refresh|password' -Quiet)) { $found.Add('config.json holds a token or password') }
}

if ($found.Count) {
  Write-Host 'Plaintext or secrets found:' -ForegroundColor Red
  $found | Sort-Object -Unique | ForEach-Object { Write-Host "  $_" }
  exit 1
}
Write-Host "No plaintext found ($($needles.Count) strings, UTF-8 and UTF-16)." -ForegroundColor Green
exit 0
