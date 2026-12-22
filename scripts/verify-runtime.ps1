# Check that the staged app really is a Win7-usable shell with the dsh-win7 runtime: the engine,
# the shell files, the Win7-patched node.exe (by version AND hash), the DSH tree version, the
# bundled tools, and that no debug symbols went along. Every check prints one line; the first
# failure stops the run with a non-zero exit.
param(
  [string]$AppDir = '',
  [string]$ExpectedNodeVersion = 'v24.22.3',
  [string]$ExpectedNodeSha256 = '5fb836bb4a8b09779a8d17ac529d256328ba1918ff00f00c6e28fe143a005d39',
  [string]$ExpectedDshVersion = '0.3.0-rc.3',
  # The dsh-win7 Win7 rebuild of Electron 44.2.0 (out\electron-v44.2.0-win32-x64.zip). Checking the
  # hash, not just the version string, is what stops an ordinary Electron from slipping in.
  [string]$ExpectedElectronZipSha256 = 'a833d08cc76303e44441f8a74bcb30fad432f919d9db7f6059c122b461615c3f'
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
Check 'the engine came from the Win7-patched Electron zip' {
  ([IO.File]::ReadAllText((Join-Path $AppDir 'build-info.json')) | ConvertFrom-Json).electronZipSha -eq $ExpectedElectronZipSha256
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
# pywin32 rides along in that Python (scripts\vendor-pywin32.ps1). The check imports it with `-s`, so
# the machine's own user site-packages cannot make a missing payload look fine.
$pywin32Manifest = Join-Path $AppDir 'runtime\primary-runtime\pywin32.json'
$bundledPython = Join-Path $AppDir 'runtime\primary-runtime\dependencies\python\python.exe'
Check 'pywin32 is vendored into the bundled Python' {
  (Test-Path -LiteralPath $pywin32Manifest) -and ((Test-Path -LiteralPath $bundledPython)) -and
    ([IO.File]::ReadAllText($pywin32Manifest) | ConvertFrom-Json).package -eq 'pywin32'
}
Check 'the bundled Python imports pywin32 from the payload alone' {
  $output = & $bundledPython -s -c "import win32api, win32con, pythoncom; print(win32api.GetComputerName())" 2>&1
  ($LASTEXITCODE -eq 0) -and (($output | Select-Object -Last 1) -match '\S')
}
Check 'the Windows 7 rebuilds still match the baseline recorded with pywin32' {
  $pythonRoot = Join-Path $AppDir 'runtime\primary-runtime\dependencies\python'
  $ok = $true
  foreach ($patch in ([IO.File]::ReadAllText($pywin32Manifest) | ConvertFrom-Json).win7Patches) {
    $path = Join-Path $pythonRoot $patch.path
    if (-not (Test-Path -LiteralPath $path)) { $ok = $false; continue }
    if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $patch.sha256) { $ok = $false }
  }
  $ok
}
Check 'PowerShell 7 is bundled for Win7' {
  Test-Path -LiteralPath (Join-Path $AppDir 'runtime\pwsh\pwsh.exe')
}
Check 'the LibreOffice engine is not shipped (DW-6)' {
  $dshModules = Join-Path $AppDir 'runtime\dsh-runtime\node_modules\@deepseek-ai'
  @('libreoffice-kit', 'libreoffice-kit-win32-x64', 'libreoffice-kit-wasm') |
    ForEach-Object { Test-Path -LiteralPath (Join-Path $dshModules $_) } |
    Where-Object { $_ -eq $true } |
    Measure-Object | ForEach-Object { $_.Count -eq 0 }
}
Check 'officecli is not shipped (DW-6)' {
  -not (Test-Path -LiteralPath (Join-Path $AppDir 'officecli')) -and
    -not (Test-Path -LiteralPath (Join-Path $AppDir 'factory\skills\officecli'))
}
Check 'no debug symbols went along' {
  (Get-ChildItem -LiteralPath $AppDir -Recurse -Filter *.pdb -ErrorAction SilentlyContinue | Measure-Object).Count -eq 0
}

Write-Host "verify-runtime: all $($script:checks) checks passed"
