# Removes an installed LinkBots-Elec-win7 tree.
#
# NSIS' own RMDir /r gives up on the paths deeper than MAX_PATH inside node_modules, which left the
# whole app folder behind after a silent uninstall. PowerShell with the \\?\ prefix removes it.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File uninstall-cleanup.ps1 -InstallDir D:\Apps\LinkBots-Elec-win7
param(
  [Parameter(Mandatory = $true)]
  [string]$InstallDir
)
$ErrorActionPreference = 'SilentlyContinue'

if ([string]::IsNullOrWhiteSpace($InstallDir)) { exit 1 }
$root = $InstallDir.TrimEnd('\')
if (-not (Test-Path -LiteralPath $root)) { exit 0 }

# The DSH home is a sibling of app\, both belong to this install.
$targets = @("$root\data", "$root\app", $root)
foreach ($target in $targets) {
  if (-not (Test-Path -LiteralPath $target)) { continue }
  $long = '\\?\' + $target
  Remove-Item -LiteralPath $long -Recurse -Force
  # A second pass without the prefix catches anything the prefix form skipped.
  if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
}

if (Test-Path -LiteralPath $root) { exit 2 }
exit 0
