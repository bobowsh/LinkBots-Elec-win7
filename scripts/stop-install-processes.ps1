# Stops every process running out of this install (the shell and the DSH Host's node/pwsh/python
# children), so an upgrade or an uninstall can replace or delete the files.
#
# Matching by full path, never by image name: another LinkBots build may run from elsewhere, and
# killing "LinkBots.exe" by name would take that one down too.
#
# This runs under the *system* PowerShell on the target machine, which on Windows 7 SP1 is 2.0: only
# Windows PowerShell 2.0 cmdlets are used here (Get-WmiObject, not Get-CimInstance).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File stop-install-processes.ps1 -InstallDir D:\Apps\LinkBots-Elec-win7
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

$prefix = "$root\app\"
# Get-WmiObject exists on Windows 7's PowerShell 2.0; Get-CimInstance does not (3.0+).
$processes = Get-WmiObject Win32_Process | Where-Object {
  $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
}
foreach ($process in $processes) {
  Stop-Process -Id $process.ProcessId -Force
}
# Give Windows a moment to release the file handles.
Start-Sleep -Milliseconds 700
exit 0
