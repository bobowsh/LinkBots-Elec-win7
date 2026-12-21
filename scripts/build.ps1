# Assemble the shell tree under dist\stage\app:
#   Electron 44.2.0 (Win7-patched) engine + this repository's shell in resources\app.
#
# The engine is NOT built here. It comes from dsh-win7's Win7 build of Electron:
#   out\electron-v44.2.0-win32-x64.zip  (156,645,218 B,
#   SHA-256 a833d08cc76303e44441f8a74bcb30fad432f919d9db7f6059c122b461615c3f)
# Rebuilding Chromium for Win7 needs 100 GB of disk and hours; the ready zip is what dsh-win7 ships.
param(
  [string]$ElectronZip = 'E:\dsbot-work\dsh-win7-git\out\electron-v44.2.0-win32-x64.zip',
  [string]$SevenZip = 'C:\Program Files\7-Zip\7z.exe',
  # The engine zip is dsh-win7's rebuild, so its electron.exe still carries DSH's product strings;
  # rcedit rewrites them to this shell's. It comes from electron-builder's vendored copy.
  [string]$Rcedit = 'E:\dsbot-work\LinkBots\.worktrees\t4ijx42rb\node_modules\electron-winstaller\vendor\rcedit.exe',
  [string]$OutDir = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $OutDir) { $OutDir = Join-Path $root 'dist\stage\app' }

if (-not (Test-Path -LiteralPath $ElectronZip)) { throw "missing Electron engine zip: $ElectronZip" }
if (-not (Test-Path -LiteralPath $SevenZip)) { throw "missing 7-Zip: $SevenZip" }

if (Test-Path -LiteralPath $OutDir) {
  # Antivirus scanners and a leftover shell process can hold freshly written files; retry briefly
  # instead of failing the build on a transient lock.
  for ($attempt = 1; ; $attempt++) {
    try { Remove-Item -LiteralPath $OutDir -Recurse -Force -ErrorAction Stop; break }
    catch {
      if ($attempt -ge 3) { throw "cannot clear $OutDir (a file is still in use): $($_.Exception.Message)" }
      Write-Host "clearing $OutDir failed (attempt $attempt), retrying..."
      Start-Sleep -Seconds 2
    }
  }
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

# 1. the engine
& $SevenZip x -y "-o$OutDir" $ElectronZip | Out-Null
if ($LASTEXITCODE -ne 0) { throw "7-Zip failed to extract $ElectronZip ($LASTEXITCODE)" }
if (-not (Test-Path -LiteralPath (Join-Path $OutDir 'electron.exe'))) { throw "the engine zip has no electron.exe: $ElectronZip" }

# 2. the executable takes the product's name: the program is LinkBots, whatever the repository or
#    the install folder is called. (The install folder keeps the build's name so two shells can
#    live side by side.)
$exe = Join-Path $OutDir 'LinkBots.exe'
Move-Item -LiteralPath (Join-Path $OutDir 'electron.exe') -Destination $exe
if (Test-Path -LiteralPath $Rcedit) {
  $shellVersion = ([IO.File]::ReadAllText((Join-Path $root 'package.json')) | ConvertFrom-Json).version
  try {
    & $Rcedit $exe `
      --set-version-string 'ProductName' 'LinkBots' `
      --set-version-string 'FileDescription' 'LinkBots (Electron, Windows 7)' `
      --set-version-string 'LegalCopyright' 'bobowsh' `
      --set-version-string 'OriginalFilename' 'LinkBots.exe' `
      --set-file-version $shellVersion --set-product-version $shellVersion `
      --set-icon (Join-Path $root 'assets\LinkBots.ico') 2>&1 | Out-Null
  } catch {
    # Best-effort: the engine keeps its own product strings (see README, 已知问题).
  }
  if ($LASTEXITCODE -ne 0) { Write-Warning "rcedit could not rewrite $exe; the engine keeps its own product strings" }
} else {
  Write-Warning "rcedit not found ($Rcedit): the engine keeps DSH's product strings"
}
# Electron's own default app is not used: resources\app is this shell.
Remove-Item -LiteralPath (Join-Path $OutDir 'resources\default_app.asar') -Force -ErrorAction SilentlyContinue

# 3. the shell (asar-free: plain files under resources\app are easier to inspect and patch on a
#    machine that has no Node toolchain of its own)
$appResources = Join-Path $OutDir 'resources\app'
New-Item -ItemType Directory -Force -Path $appResources | Out-Null
Copy-Item -LiteralPath (Join-Path $root 'package.json') -Destination $appResources
Copy-Item -LiteralPath (Join-Path $root 'src') -Destination $appResources -Recurse

# 4. a marker of what this build is, so a running install can be identified without guessing
$engineHash = (Get-FileHash -LiteralPath $ElectronZip -Algorithm SHA256).Hash.ToLowerInvariant()
$shellVersion = ([IO.File]::ReadAllText((Join-Path $root 'package.json')) | ConvertFrom-Json).version
$info = [ordered]@{
  product        = 'LinkBots-Elec-win7'
  shellVersion   = $shellVersion
  electron       = '44.2.0'
  electronZipSha = $engineHash
  builtAt        = (Get-Date).ToString('o')
} | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $OutDir 'build-info.json'), "$info`n", (New-Object System.Text.UTF8Encoding($false)))

Write-Host "shell assembled: $OutDir"
Write-Host "engine: Electron 44.2.0, zip sha256 $engineHash"
