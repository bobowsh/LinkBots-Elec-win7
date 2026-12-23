# Install / uninstall check against a scratch folder, covering both paths this package offers:
# double-clicked it opens the wizard (a visible window, the user picks the folder) and with /S it runs
# without a single dialog. Uninstall behaves the same way.
#
# Nothing outside the scratch folder and this user's own registry/shortcut entries is touched. The two
# wizard runs are stopped on their first page, before anything has been written: only the setup /
# uninstaller process this script started is stopped, never LinkBots.exe or the Host.
#
#   powershell -ExecutionPolicy Bypass -File scripts\verify-install.ps1 [-Setup <exe>] [-InstallDir D:\tmp\LinkBotsTest]
param(
  [string]$Setup = '',
  [string]$InstallDir = 'D:\tmp\LinkBots-Elec-win7-test',
  [int]$WizardTimeoutSeconds = 60
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $Setup) { $Setup = Join-Path $root 'dist\LinkBots-Setup.exe' }
if (-not (Test-Path -LiteralPath $Setup)) { throw "no installer: $Setup" }
if (Test-Path -LiteralPath $InstallDir) { throw "refusing to install over an existing folder: $InstallDir" }

$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\LinkBots-Elec-win7'
$startMenuShortcut = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\LinkBots.lnk'

$checks = 0
function Check([string]$what, [scriptblock]$test) {
  $script:checks++
  if ((& $test) -ne $true) { throw "[$($script:checks)] $what" }
  Write-Host ("  ok  {0,2}) {1}" -f $script:checks, $what)
}

# Start $exe with no arguments and return the title of the window it puts up. Reading the title is the
# whole point: a wizard that never shows a window has nothing to report. The process is stopped again
# right afterwards, on its first page.
function Start-WizardProbe([string]$exe, [string]$arguments = '') {
  $proc = if ($arguments -eq '') { Start-Process -FilePath $exe -PassThru } else { Start-Process -FilePath $exe -ArgumentList $arguments -PassThru }
  $title = ''
  $deadline = (Get-Date).AddSeconds($WizardTimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 250
    if ($proc.HasExited) { break }
    $proc.Refresh()
    if (-not [string]::IsNullOrEmpty($proc.MainWindowTitle)) { $title = $proc.MainWindowTitle; break }
  }
  if (-not $proc.HasExited) {
    [void]$proc.CloseMainWindow()
    for ($i = 0; $i -lt 8 -and -not $proc.HasExited; $i++) { Start-Sleep -Milliseconds 250; $proc.Refresh() }
    if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force }
  }
  Write-Host "      window title: '$title'"
  return $title
}

Write-Host "installer: $Setup"
Write-Host "target:    $InstallDir"

# 1. Double-clicked, the installer must show its wizard and wait for the user.
$installWizard = Start-WizardProbe $Setup
Check 'a plain double-click shows the install wizard (a window with a title)' { -not [string]::IsNullOrEmpty($installWizard) }
Check 'the install wizard is titled after the product' { $installWizard -like '*LinkBots*' }
Check 'stopping the wizard installs nothing' { -not (Test-Path -LiteralPath $InstallDir) }

# 2. /S must still install unattended. /D is the last argument and unquoted, as NSIS requires.
$install = Start-Process -FilePath $Setup -ArgumentList "/S /D=$InstallDir" -Wait -PassThru
Check 'silent install exits 0' { $install.ExitCode -eq 0 }
Check 'the install folder exists' { Test-Path -LiteralPath $InstallDir }
Check 'the program is LinkBots.exe' { Test-Path -LiteralPath (Join-Path $InstallDir 'app\LinkBots.exe') }
Check 'the shell code is in resources\app' { Test-Path -LiteralPath (Join-Path $InstallDir 'app\resources\app\src\main.mjs') }
Check 'the DSH runtime is installed' { Test-Path -LiteralPath (Join-Path $InstallDir 'app\runtime\dsh-runtime\node_modules\@deepseek-ai\dsh\package.json') }
Check 'the Win7 node.exe is installed' { Test-Path -LiteralPath (Join-Path $InstallDir 'app\runtime\primary-runtime\dependencies\node\bin\node.exe') }
Check 'the bundled Python is installed' { Test-Path -LiteralPath (Join-Path $InstallDir 'app\runtime\primary-runtime\dependencies\python\python.exe') }
# pywin32 ships inside that Python (scripts\vendor-pywin32.ps1): `-s` makes sure the machine's own user
# site-packages cannot stand in for it, so a payload that lost pywin32 cannot pass here.
$installedPython = Join-Path $InstallDir 'app\runtime\primary-runtime\dependencies\python\python.exe'
# The DSH home, the profile and the bundled plugins/skills are released by the installer itself (node
# runs the shell's own src\seed.mjs), so the first start has nothing left to copy.
Check 'the DSH home and the linkbot profile are created at install time' {
  Test-Path -LiteralPath (Join-Path $InstallDir 'data\profiles\linkbot\package.json')
}
Check 'the profile lists the bundled plugins as its bundles' {
  $manifest = [IO.File]::ReadAllText((Join-Path $InstallDir 'data\profiles\linkbot\package.json')) | ConvertFrom-Json
  (@($manifest.dsh.profile.bundles) -contains '@kadaliao/dsh-bots') -and (@($manifest.dsh.profile.bundles) -contains '@deepseek-ai/dsh-base')
}
Check 'the bundled plugins are released into the profile at install time' {
  Test-Path -LiteralPath (Join-Path $InstallDir 'data\profiles\linkbot\node_modules\@kadaliao\dsh-bots\package.json')
}
Check 'the bundled skills are released at install time' {
  (Get-ChildItem -LiteralPath (Join-Path $InstallDir 'data\skills') -ErrorAction SilentlyContinue | Measure-Object).Count -gt 0
}
Check 'the installed Python imports pywin32 from the install alone' {
  $output = & $installedPython -s -c "import win32api, win32con, pythoncom; print(win32api.GetComputerName())" 2>&1
  ($LASTEXITCODE -eq 0) -and (($output | Select-Object -Last 1) -match '\S')
}
Check 'the Windows 7 rebuilds still match the baseline recorded with pywin32' {
  $manifest = Join-Path $InstallDir 'app\runtime\primary-runtime\pywin32.json'
  $pythonRoot = Join-Path $InstallDir 'app\runtime\primary-runtime\dependencies\python'
  $ok = Test-Path -LiteralPath $manifest
  if ($ok) {
    foreach ($patch in ([IO.File]::ReadAllText($manifest) | ConvertFrom-Json).win7Patches) {
      $path = Join-Path $pythonRoot $patch.path
      if (-not (Test-Path -LiteralPath $path)) { $ok = $false; continue }
      if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() -ne $patch.sha256) { $ok = $false }
    }
  }
  $ok
}
# The shell's own rule, run against the installed files: the Host's PATH starts with the bundled
# Python, so `python` inside the app is this install's interpreter (with pywin32), not the machine's.
Check 'the installed shell puts the bundled Python first on the Host PATH' {
  $nodeExe = Join-Path $InstallDir 'app\runtime\primary-runtime\dependencies\node\bin\node.exe'
  $module = Join-Path $InstallDir 'app\resources\app\src\host-process.mjs'
  $pythonRoot = Join-Path $InstallDir 'app\runtime\primary-runtime\dependencies\python'
  $probe = Join-Path ([System.IO.Path]::GetTempPath()) ('lbwin7-env-' + [guid]::NewGuid().ToString('N') + '.mjs')
  $moduleUrl = 'file:///' + ($module -replace '\\', '/')
  # The JS string literal needs each separator escaped; .NET's Replace does that literally.
  $pythonJs = $pythonRoot.Replace('\', '\\')
  $code = "import { hostEnvironment } from '$moduleUrl'`n" +
    "const env = hostEnvironment({ env: { PATH: 'C:\\\\Windows\\\\system32' }, dataDir: 'x', python: '$pythonJs' })`n" +
    "console.log(env.PATH.split(';')[0])`n"
  [IO.File]::WriteAllText($probe, $code)
  try {
    $first = ((& $nodeExe $probe) -join '').Trim()
    $first -eq $pythonRoot
  } finally {
    Remove-Item -LiteralPath $probe -Force -ErrorAction SilentlyContinue
  }
}
Check 'no debug symbols are installed' {
  (Get-ChildItem -LiteralPath $InstallDir -Recurse -Filter *.pdb -ErrorAction SilentlyContinue | Measure-Object).Count -eq 0
}

# 2b. An upgrade - a second run into the same folder - must do two things: replace what belongs to the
# program (app\ and the factory plugins/skills under data\) and keep what belongs to the user (the
# profile, its cordis patch, files they added). The plugin side is probed by planting a stale version
# in the installed plugin and expecting the reinstall to overwrite it - with the previous data\ -y the
# user's profile was reset instead, and with data\ -aos the new plugin would never arrive.
$userFile = Join-Path $InstallDir 'data\profiles\linkbot\user-keep-me.txt'
$patchFile = Join-Path $InstallDir 'data\profiles\linkbot\cordis.patch.yml'
$workspaceFile = Join-Path $InstallDir 'data\profiles\linkbot\pnpm-workspace.yaml'
$installedPlugin = Join-Path $InstallDir 'data\profiles\linkbot\node_modules\@kadaliao\dsh-bots\package.json'
$appFile = Join-Path $InstallDir 'app\resources\app\src\main.mjs'
$appHash = (Get-FileHash -LiteralPath $appFile -Algorithm SHA256).Hash
[IO.File]::WriteAllText($userFile, "keep me`n")
$patchBefore = [IO.File]::ReadAllText($patchFile)
[IO.File]::WriteAllText($patchFile, $patchBefore + "# a user edit`n")
# package.json / pnpm-workspace.yaml are shipped in the payload, so only the payload's own -aos can keep
# them: a file that is merely absent from the archive would survive any overwrite mode.
$workspaceBefore = [IO.File]::ReadAllText($workspaceFile)
[IO.File]::WriteAllText($workspaceFile, $workspaceBefore + "# a user edit`n")
[IO.File]::WriteAllText($appFile, "// tampered`n")
$pluginVersion = ([IO.File]::ReadAllText($installedPlugin) | ConvertFrom-Json).version
[IO.File]::WriteAllText($installedPlugin, ([IO.File]::ReadAllText($installedPlugin) -replace ('"version":\s*"' + [regex]::Escape($pluginVersion) + '"'), '"version": "0.0.0-stale"'))
$upgrade = Start-Process -FilePath $Setup -ArgumentList "/S /D=$InstallDir" -Wait -PassThru
Check 'reinstalling over the same folder exits 0' { $upgrade.ExitCode -eq 0 }
Check 'a file the user added to the DSH home survives a reinstall' { Test-Path -LiteralPath $userFile }
Check 'the user''s cordis patch survives a reinstall' {
  [IO.File]::ReadAllText($patchFile).Contains('# a user edit')
}
Check 'a shipped profile file the user edited survives a reinstall' {
  [IO.File]::ReadAllText($workspaceFile).Contains('# a user edit')
}
Check 'the factory plugins are updated by the reinstall (the stale version is gone)' {
  ([IO.File]::ReadAllText($installedPlugin) | ConvertFrom-Json).version -eq $pluginVersion
}
Check 'the program itself is refreshed by the reinstall (a tampered app file is back)' {
  (Get-FileHash -LiteralPath $appFile -Algorithm SHA256).Hash -eq $appHash
}

$entry = Get-ItemProperty -LiteralPath $uninstallKey -ErrorAction SilentlyContinue
Check 'the uninstall entry is registered' { -not [string]::IsNullOrEmpty($entry.UninstallString) }
Check 'the control panel uninstall opens the wizard (no /S)' { $entry.UninstallString -notmatch '/S' }
Check 'the quiet uninstall entry keeps /S' { $entry.QuietUninstallString -match '/S' }
Check 'the start menu shortcut exists' { Test-Path -LiteralPath $startMenuShortcut }

# 3. The uninstaller must ask first when run without /S, and leave the install alone when stopped.
$uninstaller = Join-Path $InstallDir 'app\uninstall.exe'
Check 'the uninstaller was written' { Test-Path -LiteralPath $uninstaller }
# `_?=<dir>` keeps the uninstaller running in place: started plainly it copies itself to %TEMP% and the
# process launched here is gone before its window appears.
$uninstallWizard = Start-WizardProbe $uninstaller "_?=$InstallDir"
Check 'a plain uninstaller run shows its wizard (a window with a title)' { -not [string]::IsNullOrEmpty($uninstallWizard) }
Check 'the uninstall wizard is titled after the product' { $uninstallWizard -like '*LinkBots*' }
Check 'stopping the uninstall wizard removes nothing' { Test-Path -LiteralPath $InstallDir }

# 4. /S must still uninstall unattended, leaving nothing behind.
$uninstall = Start-Process -FilePath $uninstaller -ArgumentList '/S' -Wait -PassThru
Check 'silent uninstall exits 0' { $uninstall.ExitCode -eq 0 }
Start-Sleep -Seconds 2
Check 'the install folder is gone' { -not (Test-Path -LiteralPath $InstallDir) }
Check 'the start menu shortcut is gone' { -not (Test-Path -LiteralPath $startMenuShortcut) }
Check 'the uninstall entry is gone' { $null -eq (Get-ItemProperty -LiteralPath $uninstallKey -ErrorAction SilentlyContinue) }

Write-Host "verify-install: all $checks checks passed"
