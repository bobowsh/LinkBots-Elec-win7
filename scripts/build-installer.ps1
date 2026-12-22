# Build the installer from the staged app: verify-runtime first, then pack the payload into one 7z
# archive, then NSIS.
#
# The package opens its wizard when double-clicked and stays silent with /S (installer\*.nsi), so an
# unattended run is possible but never the default.
#
# The payload is one plain 7z archive that the installer carries as it is and unpacks with the 7z.exe
# shipped inside it (see installer\*.nsi). Two reasons: NSIS' own File /r was measured to leave some of
# the DLLs and scripts of this tree behind (helpers among them), and a single archive installs faster
# than ~28k individual writes. electron-builder does the same with its nsis.7z for the other builds.
param(
  [string]$AppDir = '',
  [string]$Makensis = 'C:\Program Files (x86)\NSIS\makensis.exe',
  [string]$SevenZip = 'C:\Program Files\7-Zip\7z.exe',
  [switch]$SkipVerify,
  [switch]$SkipPrune
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $AppDir) { $AppDir = Join-Path $root 'dist\stage\app' }
if (-not (Test-Path -LiteralPath $AppDir)) { throw "no staged app: $AppDir (run scripts\build.ps1 and scripts\build-runtime.ps1)" }
if (-not (Test-Path -LiteralPath $Makensis)) { throw "missing NSIS: $Makensis" }
if (-not (Test-Path -LiteralPath $SevenZip)) { throw "missing 7-Zip: $SevenZip" }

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

# The debug symbols never ship; check the payload, not just the intent (and before packing it).
$pdb = Get-ChildItem -LiteralPath $AppDir -Recurse -Filter *.pdb -ErrorAction SilentlyContinue
if ($pdb) { throw "the payload carries .pdb files: $($pdb[0].FullName)" }

# 1. Prune what nothing loads at runtime. Source maps, type declarations and package documentation are
#    a large share of the tree, and every one of them is a file write during install. LICENCE files
#    stay: they belong to the redistribution.
if (-not $SkipPrune) {
  $before = (Get-ChildItem -LiteralPath $AppDir -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum)
  $prune = Get-ChildItem -LiteralPath (Join-Path $AppDir 'runtime') -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like '*.map' -or $_.Name -like '*.d.ts' -or $_.Name -like '*.d.mts' -or $_.Name -like '*.d.cts' -or $_.Name -match '^(README|readme|CHANGELOG|HISTORY)(\..*)?$' }
  if ($prune) {
    $pruneBytes = 0
    foreach ($file in $prune) { $pruneBytes += $file.Length }
    Write-Host ('pruning {0:N0} files ({1:N1} MB) that are never loaded at runtime' -f @($prune).Count, ($pruneBytes / 1MB))
    $prune | Remove-Item -Force -ErrorAction Stop
  }
  $after = (Get-ChildItem -LiteralPath $AppDir -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum)
  Write-Host ('payload: {0:N0} files / {1:N0} MB -> {2:N0} files / {3:N0} MB' -f $before.Count, ($before.Sum / 1MB), $after.Count, ($after.Sum / 1MB))
  # A pruned tree must still be a working runtime.
  if (-not (Test-Path -LiteralPath (Join-Path $AppDir 'runtime\primary-runtime\dependencies\python\python.exe'))) { throw 'pruning removed the bundled Python' }
  if (-not (Test-Path -LiteralPath (Join-Path $AppDir 'runtime\dsh-runtime\node_modules\@deepseek-ai\dsh\lib\bin.js'))) { throw 'pruning removed the DSH CLI entry' }
  if (-not (Test-Path -LiteralPath (Join-Path $AppDir 'runtime\primary-runtime\pywin32.json'))) { throw 'pruning removed the pywin32 manifest' }
}

# 2. The DSH home - the `linkbot` profile and the bundled plugins/skills - is prepared here and shipped
#    inside the package, so an install is complete before anything is started for the first time.
#    (Seeding from inside the installer did not work on the target machine: launching the bundled
#    interpreter right after the files were written failed for nsExec, cmd.exe and PowerShell alike.)
$stage = Join-Path $root 'dist\stage'
$dataDir = Join-Path $stage 'data'
Remove-Item -LiteralPath $dataDir -Recurse -Force -ErrorAction SilentlyContinue
$bundledNode = Join-Path $AppDir 'runtime\primary-runtime\dependencies\node\bin\node.exe'
$seedScript = Join-Path $AppDir 'resources\app\src\seed.mjs'
if (-not (Test-Path -LiteralPath $bundledNode)) { throw "no bundled node: $bundledNode" }
if (-not (Test-Path -LiteralPath $seedScript)) { throw "no seeding script: $seedScript" }
& $bundledNode $seedScript --data-dir $dataDir --factory-dir (Join-Path $AppDir 'factory') | Out-Null
if ($LASTEXITCODE -ne 0) { throw "seeding the DSH home failed ($LASTEXITCODE)" }
if (-not (Test-Path -LiteralPath (Join-Path $dataDir 'profiles\linkbot\package.json'))) { throw 'the seeded DSH profile is missing' }
Write-Host ('seeded the DSH home: {0:N0} files' -f @(Get-ChildItem -LiteralPath $dataDir -Recurse -File).Count)

# The uninstaller cleans up with this helper; it rides in the payload rather than as its own File entry.
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'uninstall-cleanup.ps1') -Destination (Join-Path $AppDir 'uninstall-cleanup.ps1') -Force

# 3. One archive for the whole install tree (app\ and data\), compressed with every core.
$pack = Join-Path $root 'dist\pack'
New-Item -ItemType Directory -Force -Path $pack | Out-Null
$payload = Join-Path $pack 'payload.7z'
Remove-Item -LiteralPath $payload -Force -ErrorAction SilentlyContinue
Write-Host "packing the payload into $payload"
$packStarted = Get-Date
Push-Location $stage
try {
  & $SevenZip a -t7z -mx=9 -mmt=on -bso0 -bsp0 $payload 'app\*' 'data\*'
  if ($LASTEXITCODE -ne 0) { throw "7-Zip failed to pack the payload ($LASTEXITCODE)" }
} finally {
  Pop-Location
}
if (-not (Test-Path -LiteralPath $payload)) { throw "no payload was packed: $payload" }
Write-Host ('packed {0:N1} MB in {1:N0} s' -f ((Get-Item -LiteralPath $payload).Length / 1MB), ((Get-Date) - $packStarted).TotalSeconds)

# 4. The unpacker that travels with it (LGPL, its licence next to it), then the installer itself.
$sevenZipDir = Split-Path -Parent $SevenZip
foreach ($name in '7z.exe', '7z.dll') {
  Copy-Item -LiteralPath (Join-Path $sevenZipDir $name) -Destination (Join-Path $pack $name) -Force
}
Copy-Item -LiteralPath (Join-Path $sevenZipDir 'License.txt') -Destination (Join-Path $pack '7z-License.txt') -Force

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

# Where the package came from: a sha256 alone cannot be traced back to a commit, so record it (and
# whether the tree it was built from was clean) next to the hash, with the payload it carries.
$commit = ''
$dirty = $null
try {
  $commit = [string]((& git -C $root rev-parse HEAD) -join '').Trim()
  if ($LASTEXITCODE -ne 0) { $commit = '' }
  $porcelain = ((& git -C $root status --porcelain) -join "`n").Trim()
  $dirty = $porcelain.Length -gt 0
} catch {
  Write-Warning "could not read the git state: $($_.Exception.Message)"
}
$global:LASTEXITCODE = 0
if ($dirty -eq $true) { Write-Warning 'the build tree is not clean: build-info.json records worktreeClean=false' }

$info = [ordered]@{
  product       = 'LinkBots-Elec-win7'
  setup         = 'LinkBots-Setup.exe'
  bytes         = $size
  sha256        = $hash
  builtAt       = (Get-Date).ToString('o')
  commit        = $commit
  worktreeClean = ($dirty -eq $false)
  payload       = 'payload.7z'
  payloadBytes  = (Get-Item -LiteralPath $payload).Length
  payloadSha256 = (Get-FileHash -LiteralPath $payload -Algorithm SHA256).Hash.ToLowerInvariant()
  payloadFiles  = @(Get-ChildItem -LiteralPath $AppDir -Recurse -File -ErrorAction SilentlyContinue).Count +
    @(Get-ChildItem -LiteralPath $dataDir -Recurse -File -ErrorAction SilentlyContinue).Count
} | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $root 'dist\build-info.json'), "$info`n", (New-Object System.Text.UTF8Encoding($false)))

Write-Host "installer: $setup"
Write-Host "size: $size B"
Write-Host "sha256: $hash"
Write-Host "commit: $(if ($commit) { $commit } else { '(unknown)' }) $(if ($dirty) { '(dirty tree)' })"
