# Assemble the DSH runtime into the staged app: runtime\dsh-runtime, runtime\primary-runtime,
# runtime\pwsh, plus the factory plugins/skills.
#
# The LibreOffice engine and officecli are deliberately NOT shipped (the same product decision as
# LinkBots-win7's DW-6 / issue #4): see step 1 and step 4 below.
#
# The runtime is the dsh-win7 0.3.0-rc.3 Win7 build (Win7-patched node.exe 24.22.3, Python 3.12,
# pnpm, PowerShell 7.2.24, compatibility DLLs). By default it is taken from the LinkBots-win7
# staging tree, which already holds that runtime assembled and verified; point -RuntimeSource at any
# folder that has the same shape (`runtime\`, `factory\`).
param(
  [string]$RuntimeSource = 'E:\dsbot-work\LinkBots-win7\dist\stage\app',
  [string]$OutDir = '',
  [switch]$SkipVerify
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $OutDir) { $OutDir = Join-Path $root 'dist\stage\app' }

if (-not (Test-Path -LiteralPath $OutDir)) { throw "assemble the shell first (scripts\build.ps1): $OutDir" }
$runtimeSrc = Join-Path $RuntimeSource 'runtime'
foreach ($p in (Join-Path $runtimeSrc 'dsh-runtime'), (Join-Path $runtimeSrc 'primary-runtime'), (Join-Path $runtimeSrc 'pwsh')) {
  if (-not (Test-Path -LiteralPath $p)) { throw "missing runtime input: $p" }
}

function Copy-Tree([string]$from, [string]$to) {
  New-Item -ItemType Directory -Force -Path $to | Out-Null
  $rc = Start-Process -FilePath 'robocopy' -ArgumentList @("`"$from`"", "`"$to`"", '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1') -Wait -PassThru -NoNewWindow
  if ($rc.ExitCode -ge 8) { throw "robocopy failed ($($rc.ExitCode)): $from -> $to" }
}

# 1. the DSH tree itself (0.3.0-rc.3, including the Win7-patched native modules beside it)
Copy-Tree (Join-Path $runtimeSrc 'dsh-runtime') (Join-Path $OutDir 'runtime\dsh-runtime')

# DW-6: the LibreOffice engine is not shipped. All three engine packages go, so nothing silently
# falls back to the WASM engine either; the shell gives up Office preview, conversion,
# recalculation and legacy-format opening.
$libreOfficePackages = @(
  'node_modules\@deepseek-ai\libreoffice-kit',
  'node_modules\@deepseek-ai\libreoffice-kit-win32-x64',
  'node_modules\@deepseek-ai\libreoffice-kit-wasm'
)
foreach ($rel in $libreOfficePackages) {
  $target = Join-Path $OutDir ('runtime\dsh-runtime\' + $rel)
  if (Test-Path -LiteralPath $target) {
    Write-Host "removing the LibreOffice engine package $rel"
    Remove-Item -LiteralPath $target -Recurse -Force
  }
}

# 2. the dsh-win7 primary runtime: Win7-patched node.exe, Python, pnpm, wheels
Copy-Tree (Join-Path $runtimeSrc 'primary-runtime') (Join-Path $OutDir 'runtime\primary-runtime')

# 2.5 pywin32 for that Python: unpacked from a pinned, offline wheel (scripts\pywin32.lock.json), never
# installed with pip and never from the network. The step only adds files and re-checks the Windows 7
# rebuilds (PythonVista interpreter, cryptography/onnxruntime/pymupdf shims) before and after.
& (Join-Path $PSScriptRoot 'vendor-pywin32.ps1') -AppDir $OutDir

# 3. dsh-win7's bundled PowerShell 7 (prepended to PATH on Windows 7 by the shell)
Copy-Tree (Join-Path $runtimeSrc 'pwsh') (Join-Path $OutDir 'runtime\pwsh')

# 4. factory content (plugins and skills). officecli and its skill are not shipped: the skill would
# point at a tool that does not exist.
$factoryFrom = Join-Path $RuntimeSource 'factory'
if (Test-Path -LiteralPath $factoryFrom) { Copy-Tree $factoryFrom (Join-Path $OutDir 'factory') }
$officeCliSkill = Join-Path $OutDir 'factory\skills\officecli'
if (Test-Path -LiteralPath $officeCliSkill) {
  Write-Host 'removing the officecli skill from factory\skills'
  Remove-Item -LiteralPath $officeCliSkill -Recurse -Force
}
if (Test-Path -LiteralPath (Join-Path $OutDir 'officecli')) {
  Write-Host 'removing officecli from the staged app'
  Remove-Item -LiteralPath (Join-Path $OutDir 'officecli') -Recurse -Force
}

Write-Host "runtime assembled into $OutDir"
if (-not $SkipVerify) { & (Join-Path $PSScriptRoot 'verify-runtime.ps1') -AppDir $OutDir }
