# Check that the staged app really is a Win7-usable shell with the dsh-win7 runtime: the engine,
# the shell files, the Win7-patched node.exe (by version AND hash), the DSH tree version, the
# bundled tools, and that no debug symbols went along. Every check prints one line; the first
# failure stops the run with a non-zero exit.
param(
  [string]$AppDir = '',
  [string]$ExpectedNodeVersion = 'v24.22.3',
  [string]$ExpectedNodeSha256 = '5fb836bb4a8b09779a8d17ac529d256328ba1918ff00f00c6e28fe143a005d39',
  [string]$ExpectedDshVersion = '0.3.0-rc.3'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $AppDir) { $AppDir = Join-Path $root 'dist\stage\app' }
if (-not (Test-Path -LiteralPath $AppDir)) { throw "no staged app: $AppDir" }

$script:checks = 0
function Check([string]$what, [scriptblock]$test) {
  $script:checks++
  try {
    $ok = & $test
  } catch {
    throw ("[{0}] {1}: {2}" -f $script:checks, $what, $_.Exception.Message)
  }
  if ($ok -ne $true) { throw ("[{0}] {1}" -f $script:checks, $what) }
  Write-Host ("  ok  {0,2}) {1}" -f $script:checks, $what)
}

$exe = Join-Path $AppDir 'LinkBots.exe'
$nodeExe = Join-Path $AppDir 'runtime\primary-runtime\dependencies\node\bin\node.exe'
$dshDir = Join-Path $AppDir 'runtime\dsh-runtime\node_modules\@deepseek-ai\dsh'

Write-Host "verify-runtime: $AppDir"

Check 'the shell executable exists' { Test-Path -LiteralPath $exe }
Check 'Electron is the Win7-patched 44.2.0 engine' {
  (([IO.File]::ReadAllText((Join-Path $AppDir 'version'))).Trim()) -eq '44.2.0'
}
Check 'the build records which engine zip it came from' {
  Test-Path -LiteralPath (Join-Path $AppDir 'build-info.json')
}
Check 'the shell code ships in resources\app' {
  (Test-Path -LiteralPath (Join-Path $AppDir 'resources\app\src\main.mjs')) -and
    (Test-Path -LiteralPath (Join-Path $AppDir 'resources\app\package.json')) -and
    (Test-Path -LiteralPath (Join-Path $AppDir 'resources\app\src\boot\boot.html')) -and
    (Test-Path -LiteralPath (Join-Path $AppDir 'resources\app\src\preload.cjs'))
}
Check "the bundled node.exe is $ExpectedNodeVersion" {
  (Test-Path -LiteralPath $nodeExe) -and ((& $nodeExe -v) -eq $ExpectedNodeVersion)
}
Check 'the bundled node.exe is the dsh-win7 Win7-patched build' {
  ((Get-FileHash -LiteralPath $nodeExe -Algorithm SHA256).Hash.ToLowerInvariant()) -eq $ExpectedNodeSha256
}
Check "the DSH tree is $ExpectedDshVersion" {
  ([IO.File]::ReadAllText((Join-Path $dshDir 'package.json')) | ConvertFrom-Json).version -eq $ExpectedDshVersion
}
Check 'the DSH CLI entry the shell starts exists' {
  Test-Path -LiteralPath (Join-Path $dshDir 'lib\bin.js')
}
Check 'the primary runtime carries Python and pnpm metadata' {
  Test-Path -LiteralPath (Join-Path $AppDir 'runtime\primary-runtime\runtime.json')
}
Check 'PowerShell 7 is bundled for Win7' {
  Test-Path -LiteralPath (Join-Path $AppDir 'runtime\pwsh\pwsh.exe')
}
Check 'OfficeCLI is bundled' {
  Test-Path -LiteralPath (Join-Path $AppDir 'officecli\runtime\officecli.exe')
}
Check 'no debug symbols went along' {
  (Get-ChildItem -LiteralPath $AppDir -Recurse -Filter *.pdb -ErrorAction SilentlyContinue | Measure-Object).Count -eq 0
}

Write-Host "verify-runtime: all $($script:checks) checks passed"
