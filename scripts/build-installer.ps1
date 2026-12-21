# Build the installer from the staged app: runs verify-runtime first, then NSIS.
# Silent install and uninstall are the supported paths (/S), so the package itself carries no
# dialog logic that would block an unattended run.
param(
  [string]$AppDir = '',
  [string]$Makensis = 'C:\Program Files (x86)\NSIS\makensis.exe',
  [switch]$SkipVerify
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $AppDir) { $AppDir = Join-Path $root 'dist\stage\app' }
if (-not (Test-Path -LiteralPath $AppDir)) { throw "no staged app: $AppDir (run scripts\build.ps1 and scripts\build-runtime.ps1)" }
if (-not (Test-Path -LiteralPath $Makensis)) { throw "missing NSIS: $Makensis" }

if (-not $SkipVerify) { & (Join-Path $PSScriptRoot 'verify-runtime.ps1') -AppDir $AppDir }
# The installer runs its helper scripts through the target's own PowerShell, which on Windows 7 SP1 is
# 2.0 on .NET 3.5. A cmdlet that only exists later fails there and nowhere else, so it is gated here.
# The gate exits non-zero only when a check failed; a machine without a PS 2.0 engine is a skip, not a
# failure. A throw from the gate itself stops the build too.
try {
  & (Join-Path $PSScriptRoot 'verify-win7-scripts.ps1')
} catch {
  throw "the Win7 script gate could not run: $($_.Exception.Message)"
}
if ($LASTEXITCODE -ne 0) { throw "the Win7 script gate failed ($LASTEXITCODE)" }

Push-Location (Join-Path $root 'installer')
try {
  # NSIS reads a Unicode script as UTF-8 only when it carries a BOM; an editor that saves it plain
  # UTF-8 makes makensis fail with "Bad text encoding". Put the BOM back before compiling.
  $nsi = Join-Path $root 'installer\LinkBots-Elec-win7.nsi'
  $bytes = [IO.File]::ReadAllBytes($nsi)
  if (-not ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)) {
    [IO.File]::WriteAllBytes($nsi, ([byte[]](0xEF, 0xBB, 0xBF)) + $bytes)
    Write-Host 'added the UTF-8 BOM the NSIS script needs'
  }
  & $Makensis 'LinkBots-Elec-win7.nsi'
  if ($LASTEXITCODE -ne 0) { throw "makensis failed ($LASTEXITCODE)" }
} finally {
  Pop-Location
}

$setup = Join-Path $root 'dist\LinkBots-Setup.exe'
if (-not (Test-Path -LiteralPath $setup)) { throw "the installer was not produced: $setup" }
$hash = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.ToLowerInvariant()
$size = (Get-Item -LiteralPath $setup).Length

# The debug symbols never ship; check the payload, not just the intent.
$pdb = Get-ChildItem -LiteralPath $AppDir -Recurse -Filter *.pdb -ErrorAction SilentlyContinue
if ($pdb) { throw "the payload carries .pdb files: $($pdb[0].FullName)" }

$info = [ordered]@{
  product  = 'LinkBots-Elec-win7'
  setup    = 'LinkBots-Setup.exe'
  bytes    = $size
  sha256   = $hash
  builtAt  = (Get-Date).ToString('o')
} | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $root 'dist\build-info.json'), "$info`n", (New-Object System.Text.UTF8Encoding($false)))

Write-Host "installer: $setup"
Write-Host "size: $size B"
Write-Host "sha256: $hash"
