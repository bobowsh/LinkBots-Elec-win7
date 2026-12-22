# Gate for the scripts the installer runs on the target machine.
#
# The installer and uninstaller call these through the *system* PowerShell, and a stock Windows 7 SP1
# has PowerShell 2.0 on .NET 3.5: a cmdlet or API that only exists in 3.0+/4.0 fails there while the
# build machine (PS 5.1, .NET 4.x) never notices. So each shipped .ps1 is checked twice:
#   1. statically: no command or API from a later PowerShell / .NET, and the essentials still present;
#   2. really: run it under `powershell -Version 2` against a scratch tree, long path included.
# A machine without a PS 2.0 engine skips the run and says so (the static pass still applies).
#
# Exit code: 0 when every check passed (skipping the run is not a failure), 1 when one failed.
param(
  [string]$ScriptsDir = '',
  [switch]$SkipRun
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $ScriptsDir) { $ScriptsDir = Join-Path $root 'scripts' }

# Anything newer than the Windows 7 box: PowerShell 3.0+ cmdlets and parameters, PowerShell 4.0+
# collection methods, PowerShell 5.0+ parameters, .NET 4.0 APIs.
$BANNED = @(
  'Get-CimInstance', 'Get-CimClass', 'New-CimInstance', 'Remove-CimInstance', 'Invoke-CimMethod',
  'ConvertFrom-Json', 'ConvertTo-Json', 'Get-Content -Raw', 'Get-Content -Tail', 'Get-ChildItem -File',
  'Get-ChildItem -Directory', 'Get-ItemPropertyValue', 'Write-Information', 'Out-File -NoNewline',
  'Select-Object -First', 'Select-Object -Last', '-AsHashtable', '-ErrorAction Ignore', 'using namespace',
  '.Where(', '.ForEach(', '[PSCustomObject]', 'IsNullOrWhiteSpace'
)

$shipped = [ordered]@{
  'stop-install-processes.ps1' = @{
    require = @('Get-WmiObject Win32_Process', 'Stop-Process', 'InstallDir')
  }
  'uninstall-cleanup.ps1' = @{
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

# Code with the comments cut out: a comment may name the very things that are banned ("Get-WmiObject,
# not Get-CimInstance"), and a here-string may start a line with '#'. When the PowerShell parser is
# unavailable, fall back to dropping whole comment lines (the scripts keep their comments on own lines).
function Get-CodeText([string]$text) {
  try {
    $tokens = $null; $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseInput($text, [ref]$tokens, [ref]$errors)
    $comments = $ast.FindAll({ $args[0] -is [System.Management.Automation.Language.CommentAst] }, $true)
    foreach ($comment in $comments) {
      $start = $comment.Extent.StartOffset
      $length = $comment.Extent.EndOffset - $start
      $text = $text.Remove($start, $length).Insert($start, (' ' * $length))
    }
    return $text
  } catch {
    return ((($text -split "`r?`n") | Where-Object { $_.Trim() -notmatch '^#' }) -join "`n")
  }
}

Write-Host "verify-win7-scripts: $ScriptsDir"
try {
  foreach ($name in $shipped.Keys) {
    $file = Join-Path $ScriptsDir $name
    $spec = $shipped[$name]
    Check "$name is shipped" { Test-Path -LiteralPath $file }
    $code = Get-CodeText ([IO.File]::ReadAllText($file))
    foreach ($token in $BANNED) {
      Check "$name does not use ``$token`` (needs PowerShell 3+/4+ or .NET 4+)" { -not $code.Contains($token) }
    }
    foreach ($token in $spec.require) {
      Check "$name still contains ``$token``" { $code.Contains($token) }
    }
  }

  # The real check: run both scripts under the Windows 7 engine against a scratch tree that has the
  # same shape as an install (app\ + data\), with several files below paths deeper than MAX_PATH.
  $engine = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $hasPs2 = $false
  try {
    $probe = & $engine -Version 2 -NoProfile -Command '$PSVersionTable.PSVersion.Major' 2>$null
    $hasPs2 = ("$probe".Trim() -eq '2')
  } catch { $hasPs2 = $false }
  # The probe is an external process: its exit code must not leak into this script's own contract.
  $global:LASTEXITCODE = 0

  if (-not $hasPs2 -or $SkipRun) {
    Write-Host '  --  PowerShell 2.0 engine not available here: the real run is skipped (static checks above still count)'
  } else {
    $scratch = Join-Path ([System.IO.Path]::GetTempPath()) ('lbwin7-ps2-' + [guid]::NewGuid().ToString('N'))
    $install = Join-Path $scratch 'LinkBots-Elec-win7'
    $deepDir = Join-Path $install ('app\runtime\dsh-runtime\node_modules\@deepseek-ai\' + ('deep-package\' * 8))
    $deep = Join-Path $deepDir 'file.txt'
    New-Item -ItemType Directory -Force -Path $deepDir | Out-Null
    foreach ($i in 1..5) { [IO.File]::WriteAllText(('\\?\' + (Join-Path $deepDir "file$i.txt")), 'x') }
    [IO.File]::WriteAllText(('\\?\' + $deep), 'x')
    New-Item -ItemType Directory -Force -Path (Join-Path $install 'data\profiles\linkbot') | Out-Null
    [IO.File]::WriteAllText((Join-Path $install 'data\profiles\linkbot\package.json'), '{}')

    try {
      Check "a scratch install holds a path longer than MAX_PATH ($($deep.Length) chars)" { $deep.Length -gt 260 }

      & $engine -Version 2 -NoProfile -ExecutionPolicy Bypass -File (Join-Path $ScriptsDir 'stop-install-processes.ps1') -InstallDir $install 2>&1 | Out-Null
      $stopExit = $LASTEXITCODE
      Check 'stop-install-processes.ps1 runs under PowerShell 2.0 and exits 0' { $stopExit -eq 0 }

      & $engine -Version 2 -NoProfile -ExecutionPolicy Bypass -File (Join-Path $ScriptsDir 'uninstall-cleanup.ps1') -InstallDir $install 2>&1 | Out-Null
      $cleanupExit = $LASTEXITCODE
      Check 'uninstall-cleanup.ps1 runs under PowerShell 2.0 and exits 0' { $cleanupExit -eq 0 }
      Check 'the scratch tree (deep paths included) is gone' { -not (Test-Path -LiteralPath $install) }
    } finally {
      Remove-Item -LiteralPath $scratch -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
} catch {
  Write-Host "verify-win7-scripts: FAILED - $($_.Exception.Message)"
  exit 1
}

Write-Host "verify-win7-scripts: all $checks checks passed"
exit 0
