# Builds the harmless sandbox demo sample (SeyfTestSample.cs) with the C# compiler that ships with Windows
# (.NET Framework 4.x). Output: infra/data/sandbox-demo/SeyfTestSample.exe (git-ignored). Do not run it on the host.
$ErrorActionPreference = 'Stop'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "C# compiler not found: $csc" }
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$outDir = Join-Path $root 'infra\data\sandbox-demo'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$exe = Join-Path $outDir 'SeyfTestSample.exe'
& $csc /nologo /target:exe /optimize+ "/out:$exe" (Join-Path $PSScriptRoot 'SeyfTestSample.cs')
if ($LASTEXITCODE -ne 0) { throw 'build failed' }
Write-Host "Built $exe"
