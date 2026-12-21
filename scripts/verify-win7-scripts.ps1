# Gate for the scripts the installer runs on the target machine.
#
# The installer and uninstaller call these through the *system* PowerShell, and a stock Windows 7 SP1
# has PowerShell 2.0 on .NET 3.5: a cmdlet or API that only exists in 3.0+/4.0 fails there while the
# build machine (PS 5.1, .NET 4.x) never notices. So each shipped .ps1 is checked twice:
#   1. statically: no command or API from a later PowerShell / .NET, and the essentials still present;
#   2. really: run it under `powershell -Version 2` against a scratch tree, long path included.
# A machine without a PS 2.0 engine skips the run and says so (the static pass still applies).
param(
  [string]$ScriptsDir = '',
  [switch]$SkipRun
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $ScriptsDir) { $ScriptsDir = Join-Path $root 'scripts' }

$shipped = [ordered]@{
  'stop-install-processes.ps1' = @{
    # Must not appear: anything newer than the Windows 7 box.
    banned  = @('Get-CimInstance', 'Get-ChildItem -File', 'ConvertFrom-Json', 'Get-Content -Raw', 'using namespace', 'IsNullOrWhiteSpace', '-AsHashtable', 'Get-ItemPropertyValue')
    # Must appear: the parts the uninstall depends on.
    require = @('Get-WmiObject Win32_Process', 'Stop-Process', 'InstallDir')
  }
  'uninstall-cleanup.ps1' = @{
    banned  = @('Get-CimInstance', 'Get-ChildItem -File', 'ConvertFrom-Json', 'Get-Content -Raw', 'using namespace', 'IsNullOrWhiteSpace', '-AsHashtable', 'Get-ItemPropertyValue')
    # The empty-value guard keeps a missing argument from turning into a delete of the current folder.
    require = @('Remove-Item -LiteralPath', 'robocopy.exe', '/MIR', 'InstallDir', '$InstallDir -eq $null')
  }
}

$checks = 0
function Check([string]$what, [scriptblock]$test) {
  $script:checks++
  if ((& $test) -ne $true) { throw "[$($script:checks)] $what" }
  Write-Host ("  ok  {0,2}) {1}" -f $script:checks, $what)
}

Write-Host "verify-win7-scripts: $ScriptsDir"

foreach ($name in $shipped.Keys) {
  $file = Join-Path $ScriptsDir $name
  $spec = $shipped[$name]
  Check "$name is shipped" { Test-Path -LiteralPath $file }
  $text = [IO.File]::ReadAllText($file)
  # Comment lines name the very things that are banned ("Get-WmiObject, not Get-CimInstance"), so the
  # scan looks at code only.
  $code = (($text -split "`r?`n") | Where-Object { $_.Trim() -notmatch '^#' }) -join "`n"
  foreach ($token in $spec.banned) {
    Check "$name does not use ``$token`` (needs PowerShell 3+/4+)" { -not $code.Contains($token) }
  }
  foreach ($token in $spec.require) {
    Check "$name still contains ``$token``" { $code.Contains($token) }
  }
}

# The real check: run both scripts under the Windows 7 engine against a scratch tree that has the
# same shape as an install (app\ + data\), including a path deeper than MAX_PATH.
$engine = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$hasPs2 = $false
try {
  $probe = & $engine -Version 2 -NoProfile -Command '$PSVersionTable.PSVersion.Major' 2>$null
  $hasPs2 = ("$probe".Trim() -eq '2')
} catch { $hasPs2 = $false }

if (-not $hasPs2 -or $SkipRun) {
  Write-Host '  --  PowerShell 2.0 engine not available here: the real run is skipped (static checks above still count)'
} else {
  $scratch = Join-Path ([System.IO.Path]::GetTempPath()) ('lbwin7-ps2-' + [guid]::NewGuid().ToString('N'))
  $install = Join-Path $scratch 'LinkBots-Elec-win7'
  $deep = Join-Path $install ('app\runtime\dsh-runtime\node_modules\@deepseek-ai\' + ('deep-package\' * 8) + 'file.txt')
  New-Item -ItemType Directory -Force -Path (Split-Path $deep) | Out-Null
  [IO.File]::WriteAllText(('\\?\' + $deep), 'x')
  New-Item -ItemType Directory -Force -Path (Join-Path $install 'data\profiles\linkbot') | Out-Null
  [IO.File]::WriteAllText((Join-Path $install 'data\profiles\linkbot\package.json'), '{}')
  $deepLength = $deep.Length

  try {
    Check "a scratch install holds a path longer than MAX_PATH ($deepLength chars)" { $deepLength -gt 260 }

    $stopOut = & $engine -Version 2 -NoProfile -ExecutionPolicy Bypass -File (Join-Path $ScriptsDir 'stop-install-processes.ps1') -InstallDir $install 2>&1
    Check 'stop-install-processes.ps1 runs under PowerShell 2.0 and exits 0' { $LASTEXITCODE -eq 0 }

    $cleanupOut = & $engine -Version 2 -NoProfile -ExecutionPolicy Bypass -File (Join-Path $ScriptsDir 'uninstall-cleanup.ps1') -InstallDir $install 2>&1
    Check 'uninstall-cleanup.ps1 runs under PowerShell 2.0 and exits 0' { $LASTEXITCODE -eq 0 }
    Check 'the scratch tree (long path included) is gone' { -not (Test-Path -LiteralPath $install) }
  } finally {
    Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
  }
}

Write-Host "verify-win7-scripts: all $checks checks passed"
