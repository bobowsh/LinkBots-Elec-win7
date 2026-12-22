# Put pywin32 into the bundled Python, offline and without pip: the pinned wheel (scripts\pywin32.lock.json)
# is unpacked into the interpreter's site-packages, which is exactly how the dsh-win7 primary runtime takes
# its locked wheels (deepseek-harness/scripts/primary-runtime/prepare.ts, unpackPrimaryRuntimeWheel).
#
# Order matters, because the bundled Python is not a stock one: the Windows 7 patches (the PythonVista
# interpreter files and the cryptography/onnxruntime/pymupdf rebuilds) are checked against their recorded
# hashes BEFORE anything is written and again afterwards. This step adds files and never replaces one:
# a name that already exists with different content stops the run instead of being overwritten.
#
#   powershell -ExecutionPolicy Bypass -File scripts\vendor-pywin32.ps1 [-AppDir <staged app>]
param(
  [string]$AppDir = '',
  [string]$WheelDir = '',
  [string]$Lock = ''
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $AppDir) { $AppDir = Join-Path $root 'dist\stage\app' }
if (-not $Lock) { $Lock = Join-Path $PSScriptRoot 'pywin32.lock.json' }
if (-not $WheelDir) { $WheelDir = Join-Path $root 'dist\thirdparty\pywin32' }
if (-not (Test-Path -LiteralPath $Lock)) { throw "no lock file: $Lock" }
if (-not (Test-Path -LiteralPath $AppDir)) { throw "no staged app: $AppDir" }

$pin = [IO.File]::ReadAllText($Lock) | ConvertFrom-Json
$package = $pin.package
$python = Join-Path $AppDir $pin.pythonDir
$site = Join-Path $python 'Lib\site-packages'
$pythonExe = Join-Path $python 'python.exe'
if (-not (Test-Path -LiteralPath $pythonExe)) { throw "no bundled Python: $pythonExe (run scripts\build-runtime.ps1 first)" }

$wheel = Join-Path $WheelDir $package.wheel
if (-not (Test-Path -LiteralPath $wheel)) {
  throw "no wheel: $wheel (run: node --use-system-ca scripts\fetch-pywin32.mjs)"
}

function Sha256Of([string]$path) {
  (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
}

# The Windows 7 rebuilds are the part that must survive untouched: hash them before and after.
function Assert-Win7Patches([string]$when) {
  foreach ($patch in $pin.win7Patches) {
    $path = Join-Path $python $patch.path
    if (-not (Test-Path -LiteralPath $path)) { throw "${when}: the Win7 patch file is gone: $($patch.path)" }
    $actual = Sha256Of $path
    if ($actual -ne $patch.sha256) {
      throw "${when}: the Win7 patch file changed, pywin32 must not touch it: $($patch.path)`n  expected $($patch.sha256)`n  actual   $actual"
    }
  }
  Write-Host ("  {0}: {1} Win7 patch files match their baseline" -f $when, @($pin.win7Patches).Count)
}

Write-Host "vendor-pywin32: pywin32 $($package.version) -> $python"

# 1. The wheel has to be the pinned one: the hash covers every file it contains.
if ((Get-Item -LiteralPath $wheel).Length -ne $package.bytes) {
  throw "the wheel has the wrong size: $wheel"
}
$wheelHash = Sha256Of $wheel
if ($wheelHash -ne $package.sha256) { throw "the wheel does not match the pinned sha256: $wheel`n  expected $($package.sha256)`n  actual   $wheelHash" }
Write-Host "  wheel: $($package.wheel) ($($package.bytes) B, sha256 $wheelHash)"

# 2. The Win7 patches are in place before anything is added.
Assert-Win7Patches 'before'

# 3. Unpack, idempotently: an identical file is left alone, a different one stops the run.
$unpacked = 0
$alreadyThere = 0
$versionFile = Join-Path $site 'pywin32.version.txt'
$installedVersion = ''
if (Test-Path -LiteralPath $versionFile) { $installedVersion = ([IO.File]::ReadAllText($versionFile)).Trim() }

if ($installedVersion -eq $package.version) {
  Write-Host "  pywin32 $installedVersion is already in site-packages: nothing to unpack"
} else {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $staging = Join-Path ([IO.Path]::GetTempPath()) ('pywin32-' + [guid]::NewGuid().ToString('N'))
  [IO.Compression.ZipFile]::ExtractToDirectory($wheel, $staging)
  try {
    $stagingLength = $staging.Length + 1
    foreach ($file in (Get-ChildItem -LiteralPath $staging -Recurse -File)) {
      $relative = $file.FullName.Substring($stagingLength)
      $destination = Join-Path $site $relative
      if (Test-Path -LiteralPath $destination) {
        if ((Sha256Of $destination) -ne (Sha256Of $file.FullName)) {
          throw "refusing to overwrite a file that is not pywin32's: $relative"
        }
        $alreadyThere++
        continue
      }
      $parent = Split-Path -Parent $destination
      if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
      Copy-Item -LiteralPath $file.FullName -Destination $destination
      $unpacked++
    }
  } finally {
    Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
  }
  Write-Host "  unpacked $unpacked files into site-packages ($alreadyThere were already identical)"
}

# win32com generates its wrappers into this folder; the post-install script creates it too, and a missing
# folder makes the first COM call fail on an install tree nobody has written to yet.
$genPy = Join-Path $site 'win32com\gen_py'
if (-not (Test-Path -LiteralPath $genPy)) {
  New-Item -ItemType Directory -Force -Path $genPy | Out-Null
  Write-Host '  created win32com\gen_py'
}

# 4. Nothing was replaced, and pywin32 really imports in this interpreter. `-s` keeps the machine's own
# user site-packages out of the way: this has to work from what is in the payload alone.
Assert-Win7Patches 'after'
$probe = & $pythonExe -s -c "import win32api, win32con, pythoncom; print(win32api.GetComputerName())" 2>&1
if ($LASTEXITCODE -ne 0) { throw "the bundled Python cannot import pywin32:`n$($probe -join "`n")" }
Write-Host "  import check: $($probe | Select-Object -Last 1)"

# 5. Record what went in, next to the runtime it went into: which wheel, and the patch baseline it must
# still match on the next build.
$manifest = [ordered]@{
  package       = $package.name
  version       = $package.version
  wheel         = $package.wheel
  wheelSha256   = $package.sha256
  wheelBytes    = $package.bytes
  source        = $package.index
  pythonVersion = $pin.pythonVersion
  pythonDir     = $pin.pythonDir
  unpacked      = $unpacked
  alreadyThere  = $alreadyThere
  win7Patches   = @($pin.win7Patches | ForEach-Object { [ordered]@{ path = $_.path; sha256 = $_.sha256 } })
  vendoredAt    = (Get-Date).ToString('o')
} | ConvertTo-Json -Depth 4
[IO.File]::WriteAllText((Join-Path $AppDir 'runtime\primary-runtime\pywin32.json'), "$manifest`n", (New-Object System.Text.UTF8Encoding($false)))
Write-Host "  wrote runtime\primary-runtime\pywin32.json"
Write-Host "vendor-pywin32: done"
