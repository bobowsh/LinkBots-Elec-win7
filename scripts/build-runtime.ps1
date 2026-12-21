# Assemble the DSH runtime into the staged app: runtime\dsh-runtime, runtime\primary-runtime,
# runtime\pwsh, plus the bundled officecli and the factory plugins/skills.
#
# The runtime is the dsh-win7 0.3.0-rc.3 Win7 build (Win7-patched node.exe 24.22.3, Python 3.12,
# pnpm, PowerShell 7.2.24, compatibility DLLs). By default it is taken from the LinkBots-win7
# staging tree, which already holds that runtime assembled and verified; point -RuntimeSource at any
# folder that has the same shape (`runtime\`, `officecli\`, `factory\`).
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

# 2. the dsh-win7 primary runtime: Win7-patched node.exe, Python, pnpm, wheels
Copy-Tree (Join-Path $runtimeSrc 'primary-runtime') (Join-Path $OutDir 'runtime\primary-runtime')

# 3. dsh-win7's bundled PowerShell 7 (prepended to PATH on Windows 7 by the shell)
Copy-Tree (Join-Path $runtimeSrc 'pwsh') (Join-Path $OutDir 'runtime\pwsh')

# 4. bundled tool and factory content, when the source has them
foreach ($extra in 'officecli', 'factory') {
  $from = Join-Path $RuntimeSource $extra
  if (Test-Path -LiteralPath $from) { Copy-Tree $from (Join-Path $OutDir $extra) }
}

Write-Host "runtime assembled into $OutDir"
if (-not $SkipVerify) { & (Join-Path $PSScriptRoot 'verify-runtime.ps1') -AppDir $OutDir }
