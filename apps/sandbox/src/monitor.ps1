# Seyf detonation monitor (#67). Runs INSIDE a disposable Windows Sandbox (no network, no clipboard,
# no vGPU), started by the host with `wsb exec`. Reads the sample from C:\seyf\in (read-only), runs it for a fixed time, and writes
# what changed to C:\seyf\out\report.json. The host never runs the sample.
$ErrorActionPreference = 'SilentlyContinue'
$in = 'C:\seyf\in'
$out = 'C:\seyf\out'
$job = Get-Content -Raw -LiteralPath (Join-Path $in 'job.json') | ConvertFrom-Json
$sample = Join-Path $in $job.name
$runSeconds = [int]$job.runSeconds
$show = [bool]$job.show

# Shown on the sandbox desktop when the host opened the VM window (DETONATE_SHOW=1); silent otherwise.
function Say([string]$text, [string]$color = 'Gray') {
  if ($show) { Write-Host $text -ForegroundColor $color }
}
if ($show) {
  $Host.UI.RawUI.WindowTitle = 'Seyf sandbox monitor'
  Say '=== Seyf sandbox: disposable Windows VM, no network, no clipboard ===' Cyan
  Say "Sample: $($job.name)   Watching for $runSeconds s"
}

# Work on a copy: the mapped folder is read-only. The host starts this script with `wsb exec`: as
# SYSTEM (a CLI-started sandbox has no logged-on user), so HKCU and APPDATA are SYSTEM's own; or,
# with the window shown, as the sandbox's logged-on user, so the sample runs on the visible desktop.
$work = 'C:\seyf\work'
New-Item -ItemType Directory -Force -Path $work | Out-Null
$target = Join-Path $work $job.name
Copy-Item -LiteralPath $sample -Destination $target -Force

$runKeys = @(
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run',
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce',
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run',
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\RunOnce'
)
function Get-RunValues {
  $r = @()
  foreach ($k in $runKeys) {
    $p = Get-ItemProperty -Path $k
    if ($p) { foreach ($n in $p.PSObject.Properties) { if ($n.Name -notlike 'PS*') { $r += "$k\$($n.Name)" } } }
  }
  $r
}
$watchDirs = @(
  "$env:APPDATA", "$env:LOCALAPPDATA", "$env:TEMP", "$env:PUBLIC",
  "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup",
  "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\StartUp"
)
function Get-Files {
  $all = @()
  foreach ($d in $watchDirs) { if (Test-Path $d) { $all += Get-ChildItem -LiteralPath $d -Recurse -File -Force | ForEach-Object { $_.FullName } } }
  $all
}

$runBefore = @(Get-RunValues)
$tasksBefore = @(Get-ScheduledTask | ForEach-Object { $_.TaskPath + $_.TaskName })
$filesBefore = @(Get-Files)

$ext = [IO.Path]::GetExtension($target).ToLowerInvariant()
$started = $true
$err = $null
try {
  switch ($ext) {
    '.ps1' { $p = Start-Process powershell.exe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$target`"") -PassThru }
    { $_ -in '.bat', '.cmd' } { $p = Start-Process cmd.exe -ArgumentList @('/c', "`"$target`"") -PassThru }
    { $_ -in '.js', '.vbs', '.jse', '.vbe', '.wsf' } { $p = Start-Process wscript.exe -ArgumentList @("`"$target`"") -PassThru }
    '.hta' { $p = Start-Process mshta.exe -ArgumentList @("`"$target`"") -PassThru }
    default { $p = Start-Process -FilePath $target -WorkingDirectory $work -PassThru }
  }
} catch {
  $started = $false
  $err = $_.Exception.Message
}
if ($started) { Say "Started $($job.name) (pid $($p.Id))" Yellow } else { Say "Could not start: $err" Red }

# Watch the sample's process tree while it runs (OS background noise after logon is ignored).
$tree = @{}
if ($p) { $tree[[int]$p.Id] = $true }
$seen = @{}
$deadline = (Get-Date).AddSeconds($runSeconds)
$lastTick = -1
while ((Get-Date) -lt $deadline) {
  foreach ($pr in Get-CimInstance Win32_Process) {
    if ($tree.ContainsKey([int]$pr.ParentProcessId) -and -not $tree.ContainsKey([int]$pr.ProcessId)) {
      $tree[[int]$pr.ProcessId] = $true
      if ($pr.Name -ne 'conhost.exe') {
        $seen[[int]$pr.ProcessId] = $pr.Name
        Say "  child process: $($pr.Name)" Yellow
      }
    }
  }
  $left = [int]($deadline - (Get-Date)).TotalSeconds
  if ($show -and $left % 5 -eq 0 -and $left -ne $lastTick) { $lastTick = $left; Say "  ... $left s left" }
  Start-Sleep -Milliseconds 500
}

$runAfter = @(Get-RunValues)
$tasksAfter = @(Get-ScheduledTask | ForEach-Object { $_.TaskPath + $_.TaskName })
$filesAfter = @(Get-Files)
$execExt = '\.(exe|dll|scr|ps1|bat|cmd|vbs|js|jse|vbe|hta|lnk|wsf)$'
$newFiles = @($filesAfter | Where-Object { $filesBefore -notcontains $_ -and $_ -match $execExt })

$report = [ordered]@{
  started        = $started
  error          = $err
  processes      = @($seen.Values | Sort-Object -Unique)
  runKeys        = @($runAfter | Where-Object { $runBefore -notcontains $_ })
  scheduledTasks = @($tasksAfter | Where-Object { $tasksBefore -notcontains $_ })
  droppedFiles   = @($newFiles | Select-Object -First 50)
  startupFiles   = @($newFiles | Where-Object { $_ -like '*\Start Menu\Programs\Startup\*' -or $_ -like '*\Start Menu\Programs\StartUp\*' })
}
$json = $report | ConvertTo-Json -Depth 4
[IO.File]::WriteAllText((Join-Path $out 'report.tmp'), $json)
Move-Item -LiteralPath (Join-Path $out 'report.tmp') -Destination (Join-Path $out 'report.json') -Force

if ($show) {
  Say ''
  Say '=== What the sample did ===' Cyan
  $any = $false
  foreach ($k in 'processes', 'runKeys', 'scheduledTasks', 'startupFiles', 'droppedFiles') {
    foreach ($v in $report[$k]) { $any = $true; Say ("  {0,-15} {1}" -f $k, $v) Red }
  }
  if (-not $any) { Say '  nothing beyond running' Green }
  Say ''
  Say 'Report sent to Seyf. This VM and everything in it is deleted in 15 s.' Cyan
  Start-Sleep -Seconds 15
}
