# Silent install / uninstall check against a scratch folder: the supported way to install this
# shell is `/S` with no dialog, and uninstall must leave nothing behind.
#
#   powershell -ExecutionPolicy Bypass -File scripts\verify-install.ps1 [-InstallDir D:\tmp\LinkBotsTest]
param(
  [string]$Setup = '',
  [string]$InstallDir = 'D:\tmp\LinkBots-Elec-win7-test'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $Setup) { $Setup = Join-Path $root 'dist\LinkBots-Setup.exe' }
if (-not (Test-Path -LiteralPath $Setup)) { throw "no installer: $Setup" }
if (Test-Path -LiteralPath $InstallDir) { throw "refusing to install over an existing folder: $InstallDir" }

$checks = 0
function Check([string]$what, [scriptblock]$test) {
  $script:checks++
  if ((& $test) -ne $true) { throw "[$($script:checks)] $what" }
  Write-Host ("  ok  {0,2}) {1}" -f $script:checks, $what)
}

Write-Host "installer: $Setup"
Write-Host "target:    $InstallDir"

# /D must be the last argument and unquoted; the installer itself runs without a single dialog.
$install = Start-Process -FilePath $Setup -ArgumentList "/S /D=$InstallDir" -Wait -PassThru
Check 'silent install exits 0' { $install.ExitCode -eq 0 }
Check 'the install folder exists' { Test-Path -LiteralPath $InstallDir }
Check 'the program is LinkBots.exe' { Test-Path -LiteralPath (Join-Path $InstallDir 'app\LinkBots.exe') }
Check 'the shell code is in resources\app' { Test-Path -LiteralPath (Join-Path $InstallDir 'app\resources\app\src\main.mjs') }
Check 'the DSH runtime is installed' { Test-Path -LiteralPath (Join-Path $InstallDir 'app\runtime\dsh-runtime\node_modules\@deepseek-ai\dsh\package.json') }
Check 'the Win7 node.exe is installed' { Test-Path -LiteralPath (Join-Path $InstallDir 'app\runtime\primary-runtime\dependencies\node\bin\node.exe') }
Check 'no debug symbols are installed' {
  (Get-ChildItem -LiteralPath $InstallDir -Recurse -Filter *.pdb -ErrorAction SilentlyContinue | Measure-Object).Count -eq 0
}
Check 'the uninstall entry is registered' {
  -not [string]::IsNullOrEmpty((Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\LinkBots-Elec-win7' -ErrorAction SilentlyContinue).UninstallString)
}
Check 'the start menu shortcut exists' {
  Test-Path -LiteralPath (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\LinkBots.lnk')
}

# Uninstall exactly as the control panel would, silently.
$uninstaller = Join-Path $InstallDir 'app\uninstall.exe'
Check 'the uninstaller was written' { Test-Path -LiteralPath $uninstaller }
$uninstall = Start-Process -FilePath $uninstaller -ArgumentList '/S' -Wait -PassThru
Check 'silent uninstall exits 0' { $uninstall.ExitCode -eq 0 }
Start-Sleep -Seconds 2
Check 'the install folder is gone' { -not (Test-Path -LiteralPath $InstallDir) }
Check 'the start menu shortcut is gone' {
  -not (Test-Path -LiteralPath (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\LinkBots.lnk'))
}
Check 'the uninstall entry is gone' {
  $null -eq (Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\LinkBots-Elec-win7' -ErrorAction SilentlyContinue)
}

Write-Host "verify-install: all $checks checks passed"
