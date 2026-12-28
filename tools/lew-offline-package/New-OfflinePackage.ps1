<#
  New-OfflinePackage.ps1 —— 生成 LEW 离线升级包（离线、自带清单与 sha256、含安装与回滚）

  用法（打包机，PowerShell 5.1+）：
    .\New-OfflinePackage.ps1 `
        -ShellSource  <壳干净 checkout 根> `
        -PluginSource <插件干净 checkout 根> `
        -OutDir       E:\导入目录

  -ShellSource / -PluginSource 必须是指定 tip 的干净检出（git checkout 或 git archive 导出），
  脚本按 change-set.json 里的 rel + sha256 逐文件核对，内容不符即失败——避免打错版本。

  产物：<OutDir>\<PackageName>\（包目录）+ <OutDir>\<PackageName>.zip
#>
#Requires -Version 5.1
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ShellSource,
  [Parameter(Mandatory = $true)][string]$PluginSource,
  [Parameter(Mandatory = $true)][string]$OutDir,
  [string]$ChangeSet = (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'change-set.json'),
  [string]$PackageName = ''
)

$ErrorActionPreference = 'Stop'
function Say([string]$m) { Write-Host ('[pack] ' + $m) }
function Fail([string]$m) { Write-Host ('[FAIL] ' + $m) -ForegroundColor Red; exit 1 }

function Get-Sha256([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash }

$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not (Test-Path -LiteralPath $ChangeSet)) { Fail ('找不到变更清单：' + $ChangeSet) }
$cs = Get-Content -LiteralPath $ChangeSet -Raw -Encoding UTF8 | ConvertFrom-Json

# 源目录必须是 git 检出或导出，且（若是检出）HEAD 与清单 tip 一致
foreach ($pair in @(@{ name = 'shell'; dir = $ShellSource; tip = $cs.shellTip }, @{ name = 'plugin'; dir = $PluginSource; tip = $cs.pluginTip })) {
  if (-not (Test-Path -LiteralPath $pair.dir)) { Fail ($pair.name + ' 源目录不存在：' + $pair.dir) }
  $gitDir = Join-Path $pair.dir '.git'
  if (Test-Path -LiteralPath $gitDir) {
    $head = (& git -C $pair.dir rev-parse --short=7 HEAD).Trim()
    $dirty = (& git -C $pair.dir status --porcelain)
    if ($dirty) { Fail ($pair.name + ' 源是 git 检出但工作区不干净，拒绝打包') }
    if ($head -ne $pair.tip) { Fail ($pair.name + ' HEAD=' + $head + '，清单要求 ' + $pair.tip) }
    Say ($pair.name + ' 源 tip 核对通过：' + $head)
  } else {
    Say ($pair.name + ' 源不是 git 检出，按 change-set.json 的逐文件 sha256 核对内容')
  }
}

if (-not $PackageName -or $PackageName -eq '') {
  $PackageName = ($cs.name + '-offline-upgrade-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
}
$Stage = Join-Path $OutDir $PackageName
if (Test-Path -LiteralPath $Stage) { Fail ('包目录已存在，换个 -PackageName 或先删掉：' + $Stage) }
$enc = New-Object System.Text.UTF8Encoding($true)

New-Item -ItemType Directory -Path (Join-Path $Stage 'payload\shell') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $Stage 'payload\plugin') -Force | Out-Null

# ---- 1) 复制 payload 并核对 sha256 ----
$planLines = New-Object System.Collections.ArrayList
[void]$planLines.Add("area`trel`tsha256`tfile")
$counts = @{}
foreach ($area in 'shell', 'plugin') {
  $srcRoot = if ($area -eq 'shell') { $ShellSource } else { $PluginSource }
  $items = @($cs.$area)
  $counts[$area] = $items.Count
  foreach ($it in $items) {
    $rel = $it.rel
    $src = Join-Path $srcRoot ($rel.Replace('/', '\'))
    if (-not (Test-Path -LiteralPath $src)) { Fail ($area + ' 源文件缺失：' + $src) }
    $h = Get-Sha256 $src
    if ($h -ne $it.sha256.ToUpper()) {
      Fail ($area + ' 文件内容与清单不符：' + $rel + '（' + $h + ' <> ' + $it.sha256 + '）')
    }
    $dst = Join-Path (Join-Path $Stage ('payload\' + $area)) ($rel.Replace('/', '\'))
    $d = Split-Path -Parent $dst
    if (-not (Test-Path -LiteralPath $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
    Copy-Item -LiteralPath $src -Destination $dst -Force
    [void]$planLines.Add($area + "`t" + $rel + "`t" + $h + "`t" + ('payload/' + $area + '/' + $rel))
  }
}
Say ('payload 就绪：壳 ' + $counts['shell'] + ' 个、插件 ' + $counts['plugin'] + ' 个（sha256 逐个核对通过）')

[System.IO.File]::WriteAllText((Join-Path $Stage 'payload-manifest.tsv'), (($planLines -join "`r`n") + "`r`n"), $enc)

# ---- 2) 安装脚本 ----
Copy-Item -LiteralPath (Join-Path $Here 'template\install.ps1') -Destination (Join-Path $Stage 'install.ps1') -Force
Copy-Item -LiteralPath (Join-Path $Here 'template\install.cmd') -Destination (Join-Path $Stage 'install.cmd') -Force
# install.ps1 统一成 UTF-8 BOM：Win7 上的 Windows PowerShell 默认按 ANSI 读无 BOM 的 .ps1，中文会乱码。
# install.cmd 保持纯 ASCII 无 BOM（cmd.exe 见到 BOM 会在第一行报错），原样复制即可。
$psPath = Join-Path $Stage 'install.ps1'
$psText = [System.IO.File]::ReadAllText($psPath, [System.Text.Encoding]::UTF8).TrimStart([char]0xFEFF)
[System.IO.File]::WriteAllText($psPath, $psText, $enc)

$cmdBytes = [System.IO.File]::ReadAllBytes((Join-Path $Stage 'install.cmd'))
if ($cmdBytes.Length -ge 3 -and $cmdBytes[0] -eq 0xEF -and $cmdBytes[1] -eq 0xBB -and $cmdBytes[2] -eq 0xBF) {
  $tail = New-Object byte[] ($cmdBytes.Length - 3)
  [Array]::Copy($cmdBytes, 3, $tail, 0, $tail.Length)
  [System.IO.File]::WriteAllBytes((Join-Path $Stage 'install.cmd'), $tail)
}

# ---- 3) README ----
$samples = @{
  '@PACKAGE_NAME@' = $PackageName
  '@BUILT_AT@'     = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
  '@SHELL_TIP@'    = $cs.shellTip
  '@PLUGIN_TIP@'   = $cs.pluginTip
  '@SHELL_COUNT@'  = [string]$counts['shell']
  '@PLUGIN_COUNT@' = [string]$counts['plugin']
  '@TARGET_COUNT@' = [string]($counts['shell'] + $counts['plugin'] * 2)
}
$shellList = (@($cs.shell) | ForEach-Object { '- `' + $_.rel + '`' }) -join "`r`n"
$pluginList = (@($cs.plugin) | ForEach-Object { '- `' + $_.rel + '`' }) -join "`r`n"

$readme = [System.IO.File]::ReadAllText((Join-Path $Here 'template\README-安装与回滚.md'), [System.Text.Encoding]::UTF8)
foreach ($k in $samples.Keys) { $readme = $readme.Replace($k, $samples[$k]) }
$readme = $readme.Replace('@SHELL_LIST@', $shellList).Replace('@PLUGIN_LIST@', $pluginList)

# SHA256SUMS 的条数 = 包内除自身外的全部文件；先算出来再写 README，
# 否则 README 里写的是旧条数、而 SHA256SUMS 记的又是旧 README 的哈希，两边对不上。
$listedCount = @(Get-ChildItem -LiteralPath $Stage -Recurse -File |
  Where-Object { $_.Name -ne 'SHA256SUMS' -and $_.Name -ne 'README-安装与回滚.md' }).Count + 1
$readme = $readme.Replace('@SUMS_COUNT@', [string]$listedCount)
if ($readme -match '@[A-Z_]+@') { Fail ('README 模板还有未替换的占位符：' + $matches[0]) }
[System.IO.File]::WriteAllText((Join-Path $Stage 'README-安装与回滚.md'), $readme, $enc)

# ---- 4) SHA256SUMS ----
$files = @(Get-ChildItem -LiteralPath $Stage -Recurse -File | Where-Object { $_.Name -ne 'SHA256SUMS' } | Sort-Object FullName)
$sumLines = New-Object System.Collections.ArrayList
foreach ($f in $files) {
  $rel = $f.FullName.Substring($Stage.Length + 1).Replace('\', '/')
  [void]$sumLines.Add((Get-Sha256 $f.FullName) + '  ' + $rel)
}
if ($sumLines.Count -ne $listedCount) {
  Fail ('README 里写的清单条数 ' + $listedCount + ' 与实际 ' + $sumLines.Count + ' 不符')
}
# UTF-8 无 BOM：清单里有中文文件名（README），ASCII 会把它写成 ?；安装脚本按 UTF-8 读
[System.IO.File]::WriteAllText((Join-Path $Stage 'SHA256SUMS'), (($sumLines -join "`r`n") + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))

# ---- 5) 打包 ----
$zip = Join-Path $OutDir ($PackageName + '.zip')
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
Compress-Archive -Path $Stage -DestinationPath $zip -CompressionLevel Optimal
$zipInfo = Get-Item -LiteralPath $zip
Say ('包目录：' + $Stage)
Say ('压缩包：' + $zip + '（' + [math]::Round($zipInfo.Length / 1MB, 2) + ' MB）')
Say ('压缩包 SHA256：' + (Get-Sha256 $zip))
Say ('包内清单：' + $sumLines.Count + ' 条；安装目标 ' + $samples['@TARGET_COUNT@'] + ' 个文件（壳 ' + $counts['shell'] + ' + 插件 ' + $counts['plugin'] + ' × 2）')
