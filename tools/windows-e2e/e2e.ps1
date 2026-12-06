<#
.SYNOPSIS
  End-to-end test of the Seyf Windows drive against the local compose stack, as Leyla.

.DESCRIPTION
  Prerequisites (docs/windows-client.md): WinFsp installed, the stack up (infra/scripts/up.sh), node on PATH,
  tools/e2e/live.mjs run once (saves the demo recovery codes), Seyf.exe built (apps/windows/publish.ps1), and this PC
  set up once from the tray as Leyla (Sign in, Set up this PC). The script then runs without clicks:

    1. mount S:                         6. rename and delete it (checked from the web side)
    2. list the seeded root             7. copy a >8 MiB file in and out, compare SHA-256
    3. open Notes.md in Notepad         8. Broken ciphertext.bin fails closed, no partial plaintext
    4. copy the PDF out, compare        9. unmount, remount, files persist
    5. create Projects\from-windows.txt and check it decrypts in the web client

  Ends with the security scan (security-scan.ps1) and the server blindness check for this run's canary.

.EXAMPLE
  pwsh tools/windows-e2e/e2e.ps1 -Exe apps/windows/publish/Seyf.exe
#>
param(
  [string]$Exe = (Join-Path $PSScriptRoot '..\..\apps\windows\publish\Seyf.exe'),
  [string]$Drive = 'S:',
  [switch]$SkipSeed
)
$ErrorActionPreference = 'Stop'
$Root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$Fixtures = Join-Path $PSScriptRoot 'fixtures'
$Work = Join-Path ([IO.Path]::GetTempPath()) ("seyf-e2e-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory $Work | Out-Null
$Canary = 'SEYFWINCANARY' + [guid]::NewGuid().ToString('N').Substring(0, 12).ToUpper()
$script:fail = 0

function Pass($m) { Write-Host "  PASS  $m" -ForegroundColor Green }
function Fail($m) { Write-Host "  FAIL  $m" -ForegroundColor Red; $script:fail++ }
function Check($cond, $m) { if ($cond) { Pass $m } else { Fail $m } }
function Sha($p) { (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLower() }
function ShaBytes($b) { -join ([Security.Cryptography.SHA256]::HashData($b) | ForEach-Object { $_.ToString('x2') }) }
function RunNode([string[]]$a) { & node @a | Out-Host; return $LASTEXITCODE -eq 0 }
function WaitFor($cond, $seconds, $what) {
  $until = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $until) { if (& $cond) { return $true }; Start-Sleep -Milliseconds 500 }
  throw "timed out waiting for $what"
}
function Mount() {
  Start-Process -FilePath $Exe -ArgumentList '--mount' | Out-Null
  WaitFor { Test-Path "$Drive\" } 60 "$Drive to mount" | Out-Null
}
function Unmount() {
  Start-Process -FilePath $Exe -ArgumentList '--exit' -Wait | Out-Null
  WaitFor { -not (Test-Path "$Drive\") -and -not (Get-Process -Name Seyf -ErrorAction SilentlyContinue) } 60 "$Drive to unmount" | Out-Null
}

Push-Location $Root
try {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'node is not on PATH' }
  if (-not (Test-Path $Exe)) { throw "Seyf.exe not found at $Exe (run apps/windows/publish.ps1)" }
  if (Test-Path "$Drive\") { throw "$Drive is already in use; unmount it or pass -Drive" }
  if (-not $SkipSeed) {
    Write-Host '- seed Leyla''s drive'
    if (-not (RunNode @('tools/windows-e2e/seed.mjs'))) { throw 'seed failed' }
  }

  Write-Host '- 1. mount'
  Mount
  Pass "$Drive is mounted"
  $vol = Get-PSDrive -Name $Drive.TrimEnd(':')
  Check ($null -ne $vol) "$Drive shows as a drive"

  Write-Host '- 2. list the root'
  $names = (Get-ChildItem "$Drive\").Name
  foreach ($n in 'Projects', 'Finance', 'Design', 'Broken', 'Notes.md', 'Annual report 2026.pdf') { Check ($names -contains $n) "root lists $n" }
  $notesItem = Get-Item "$Drive\Notes.md"
  Check ($notesItem.Length -eq (Get-Item (Join-Path $Fixtures 'Notes.md')).Length) 'Notes.md size matches'
  Check ($notesItem.LastWriteTimeUtc.Year -ge 2026) 'Notes.md has a modified time'
  Check ((Get-Item "$Drive\Projects").PSIsContainer) 'Projects is a folder'

  Write-Host '- 3. open Notes.md in Notepad'
  Check ((Get-Content -Raw -LiteralPath "$Drive\Notes.md" -Encoding utf8) -eq (Get-Content -Raw -LiteralPath (Join-Path $Fixtures 'Notes.md') -Encoding utf8)) 'Notes.md content matches'
  $np = Start-Process notepad.exe -ArgumentList "`"$Drive\Notes.md`"" -PassThru
  try {
    $opened = WaitFor { $np.Refresh(); $np.MainWindowTitle -like '*Notes*' -or (Get-Process -Name Notepad -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*Notes*' }) } 20 'Notepad'
    Check $opened 'Notepad opened Notes.md'
  } finally {
    Get-Process -Name Notepad -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*Notes*' } | Stop-Process -Force
    if (-not $np.HasExited) { $np | Stop-Process -Force }
  }

  Write-Host '- 4. copy the PDF out'
  Copy-Item -LiteralPath "$Drive\Annual report 2026.pdf" -Destination $Work
  Check ((Sha (Join-Path $Work 'Annual report 2026.pdf')) -eq (Sha (Join-Path $Fixtures 'Annual report 2026.pdf'))) 'PDF SHA-256 matches the original'

  Write-Host '- 5. create Projects\from-windows.txt'
  $text = "Written in Explorer on Windows. $Canary`r`n"
  [IO.File]::WriteAllText("$Drive\Projects\from-windows.txt", $text, [Text.UTF8Encoding]::new($false))
  $want = ShaBytes ([Text.UTF8Encoding]::new($false).GetBytes($text))
  Check ((Get-Item "$Drive\Projects\from-windows.txt").Length -eq [Text.Encoding]::UTF8.GetByteCount($text)) 'new file shows its size'
  Check (RunNode @('tools/windows-e2e/web-check.mjs', 'present', 'Projects/from-windows.txt', $want)) 'from-windows.txt decrypts in the web client'

  Write-Host '- 6. rename and delete'
  Rename-Item -LiteralPath "$Drive\Projects\from-windows.txt" -NewName 'from-windows renamed.txt'
  Check (Test-Path -LiteralPath "$Drive\Projects\from-windows renamed.txt") 'renamed in Explorer'
  Check (RunNode @('tools/windows-e2e/web-check.mjs', 'present', 'Projects/from-windows renamed.txt', $want)) 'rename visible to the web client'
  Remove-Item -LiteralPath "$Drive\Projects\from-windows renamed.txt"
  Check (-not (Test-Path -LiteralPath "$Drive\Projects\from-windows renamed.txt")) 'deleted in Explorer'
  Check (RunNode @('tools/windows-e2e/web-check.mjs', 'absent', 'Projects/from-windows renamed.txt')) 'delete visible to the web client'
  New-Item -ItemType Directory "$Drive\Projects\New folder e2e" | Out-Null
  Rename-Item -LiteralPath "$Drive\Projects\New folder e2e" -NewName 'Folder e2e'
  Check (Test-Path -LiteralPath "$Drive\Projects\Folder e2e") 'folder created and renamed'
  Remove-Item -LiteralPath "$Drive\Projects\Folder e2e"
  Check (-not (Test-Path -LiteralPath "$Drive\Projects\Folder e2e")) 'folder deleted'

  Write-Host '- 7. large file in and out'
  $big = Join-Path $Work 'big.bin'
  $bytes = [byte[]]::new(9MB + 4321)
  [Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
  [IO.File]::WriteAllBytes($big, $bytes)
  $bigName = "Large $([guid]::NewGuid().ToString('N').Substring(0, 6)) — ünïcødé.bin"
  Copy-Item -LiteralPath $big -Destination "$Drive\Projects\$bigName"
  Copy-Item -LiteralPath "$Drive\Projects\$bigName" -Destination (Join-Path $Work 'big-back.bin')
  Check ((Sha $big) -eq (Sha (Join-Path $Work 'big-back.bin'))) '9 MiB file (3 chunks, Unicode name) round-trips'
  Check (RunNode @('tools/windows-e2e/web-check.mjs', 'present', "Projects/$bigName", (Sha $big))) 'large file decrypts in the web client'
  New-Item -ItemType File "$Drive\Projects\empty e2e.txt" | Out-Null
  Check ((Get-Item -LiteralPath "$Drive\Projects\empty e2e.txt").Length -eq 0) 'zero-byte file created'
  Check (RunNode @('tools/windows-e2e/web-check.mjs', 'present', 'Projects/empty e2e.txt', (ShaBytes ([byte[]]@())))) 'zero-byte file decrypts in the web client'

  Write-Host '- 8. corrupted ciphertext fails closed'
  $brokenOut = Join-Path $Work 'broken-out.bin'
  $threw = $false
  try { Copy-Item -LiteralPath "$Drive\Broken\Broken ciphertext.bin" -Destination $brokenOut -ErrorAction Stop } catch { $threw = $true }
  Check $threw 'copying Broken ciphertext.bin fails'
  $leak = (Test-Path $brokenOut) -and (Select-String -LiteralPath $brokenOut -SimpleMatch 'SEYF-BROKEN-PLAINTEXT' -Quiet)
  Check (-not $leak) 'no partial plaintext was written'
  $threw = $false
  try { [IO.File]::ReadAllBytes("$Drive\Broken\Broken ciphertext.bin") | Out-Null } catch { $threw = $true }
  Check $threw 'reading it directly fails too'

  Write-Host '- 9. unmount and remount'
  Unmount
  Check (-not (Test-Path "$Drive\")) "$Drive is gone after unmount"
  Mount
  Check ((Sha (Join-Path $Work 'big-back.bin')) -eq (Sha "$Drive\Projects\$bigName")) 'large file persists after remount'
  Check ((Get-Content -Raw -LiteralPath "$Drive\Notes.md" -Encoding utf8) -eq (Get-Content -Raw -LiteralPath (Join-Path $Fixtures 'Notes.md') -Encoding utf8)) 'Notes.md persists after remount'
  Remove-Item -LiteralPath "$Drive\Projects\$bigName", "$Drive\Projects\empty e2e.txt"
  Unmount

  Write-Host '- security'
  & (Join-Path $PSScriptRoot 'security-scan.ps1') -Canary $Canary -Marker 'SEYF-BROKEN-PLAINTEXT'
  if ($LASTEXITCODE -ne 0) { Fail 'security scan found plaintext on this PC' } else { Pass 'no plaintext in logs, temp, dumps or registry' }
  Check (RunNode @('tools/blindness/run.mjs', $Canary)) 'server holds no plaintext of the file written from Windows'
} catch {
  Fail $_.Exception.Message
} finally {
  if (Get-Process -Name Seyf -ErrorAction SilentlyContinue) { Start-Process -FilePath $Exe -ArgumentList '--exit' -Wait | Out-Null }
  Remove-Item -Recurse -Force $Work -ErrorAction SilentlyContinue
  Pop-Location
}

if ($script:fail) { Write-Host "`n$($script:fail) check(s) failed" -ForegroundColor Red; exit 1 }
Write-Host "`nall checks passed" -ForegroundColor Green
exit 0
