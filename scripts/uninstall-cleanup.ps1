# Removes an installed LinkBots-Elec-win7 tree.
#
# NSIS' own RMDir /r gives up on the paths deeper than MAX_PATH inside node_modules, which left the
# whole app folder behind after a silent uninstall. Two Windows-7-safe passes do the job:
#   1. Remove-Item with the \\?\ prefix (works when PowerShell passes the path through untouched);
#   2. robocopy /MIR from an empty folder, which walks long paths, then a plain delete of what is
#      left (robocopy ships with Windows 7).
# This runs under the *system* PowerShell, which on Windows 7 SP1 is 2.0: only 2.0-era cmdlets and
# .NET calls are used here (Get-WmiObject, not Get-CimInstance).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File uninstall-cleanup.ps1 -InstallDir D:\Apps\LinkBots-Elec-win7
param(
  [Parameter(Mandatory = $true)]
  [string]$InstallDir
)
$ErrorActionPreference = 'SilentlyContinue'

# `[string]::IsNullOrWhiteSpace` is .NET 4.0; a stock Windows 7 SP1 only has .NET 3.5, so the null and
# empty checks are spelled out here.
if ($InstallDir -eq $null -or $InstallDir.Trim() -eq '') { exit 1 }
$root = $InstallDir.TrimEnd('\')
if (-not (Test-Path -LiteralPath $root)) { exit 0 }

$empty = Join-Path $env:TEMP ('LinkBots-empty-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $empty -Force | Out-Null

function Remove-Tree([string]$target) {
  if (-not (Test-Path -LiteralPath $target)) { return }
  Remove-Item -LiteralPath ('\\?\' + $target) -Recurse -Force
  if (-not (Test-Path -LiteralPath $target)) { return }
  # Still there: clear it with robocopy (long paths) and delete the empty shell that remains.
  & "$env:SystemRoot\System32\robocopy.exe" $empty $target /MIR /NFL /NDL /NJH /NJS /R:0 /W:0 | Out-Null
  Remove-Item -LiteralPath $target -Recurse -Force
}

# The DSH home is a sibling of app\, both belong to this install.
Remove-Tree "$root\data"
Remove-Tree "$root\app"
Remove-Tree $root

Remove-Item -LiteralPath $empty -Recurse -Force

if (Test-Path -LiteralPath $root) { exit 2 }
exit 0
