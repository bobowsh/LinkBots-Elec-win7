<#
  LEW 桌宠批次 —— 离线升级包安装脚本

  目标机：Windows 7 SP1，已安装 LinkBots-Elec-win7（默认 D:\LinkBots）
  特点：离线、幂等、装前自动备份并生成回滚脚本、逐文件 sha256 回读校验。
  本脚本只依赖包内文件，不联网、不安装运行时、不启动或重启 LinkBots。

  用法：
    powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -DryRun
    powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -Root "D:\LinkBots"
    powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -Root "D:\LinkBots" -AllowAnyRoot

  -DryRun        只打印将要做什么，不写任何文件
  -Root          安装根（含 app\ 与 data\），默认 D:\LinkBots
  -AllowAnyRoot  自检演练用：允许非 D:\LinkBots 的根（官方安装请勿使用）

  兼容性：按 Windows PowerShell 2.0 可用语法编写（不用 Get-FileHash / ConvertTo-Json /
  [pscustomobject]），文件为 UTF-8 with BOM。
#>
param(
  [string]$Root = 'D:\LinkBots',
  [switch]$DryRun,
  [switch]$AllowAnyRoot
)

$ErrorActionPreference = 'Stop'

function Say([string]$m) { Write-Host ('[install] ' + $m) }
function Warn([string]$m) { Write-Host ('[warn] ' + $m) -ForegroundColor Yellow }
function Fail([string]$m) { Write-Host ('[FAIL] ' + $m) -ForegroundColor Red; exit 1 }

function Get-Sha256([string]$Path) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $fs = [System.IO.File]::OpenRead($Path)
  try { $bytes = $sha.ComputeHash($fs) } finally { $fs.Close(); $sha.Clear() }
  $sb = New-Object System.Text.StringBuilder
  for ($i = 0; $i -lt $bytes.Length; $i++) { [void]$sb.Append($bytes[$i].ToString('X2')) }
  $sb.ToString()
}

function Read-Text([string]$Path) {
  [System.IO.File]::ReadAllLines($Path, [System.Text.Encoding]::UTF8)
}

$PkgDir     = Split-Path -Parent $MyInvocation.MyCommand.Path
$SumsFile   = Join-Path $PkgDir 'SHA256SUMS'
$PlanFile   = Join-Path $PkgDir 'payload-manifest.tsv'

Write-Host ''
Write-Host '==================================================' -ForegroundColor Cyan
Write-Host ' LEW 桌宠批次 离线升级包' -ForegroundColor Cyan
Write-Host (' 包目录：' + $PkgDir)
Write-Host (' 模式  ：' + $(if ($DryRun) { 'DRY-RUN（不写文件）' } else { 'APPLY（真安装）' }))
Write-Host '==================================================' -ForegroundColor Cyan

# ---------- 1) 包自检 ----------
Say '=== [1/6] 包自检：SHA256SUMS 逐条比对 ==='
if (-not (Test-Path -LiteralPath $SumsFile)) { Fail ('包不完整：缺少 SHA256SUMS（' + $SumsFile + '）') }
if (-not (Test-Path -LiteralPath $PlanFile)) { Fail ('包不完整：缺少 payload-manifest.tsv（' + $PlanFile + '）') }

$sumLines = @(Read-Text $SumsFile | Where-Object { $_.Trim() -ne '' })
if ($sumLines.Count -lt 2) { Fail 'SHA256SUMS 内容为空或格式不对' }
$badSum = @()
foreach ($line in $sumLines) {
  $idx = $line.IndexOf('  ')
  if ($idx -lt 1) { $badSum += ('格式错误：' + $line); continue }
  $want = $line.Substring(0, $idx).ToUpper()
  $rel = $line.Substring($idx + 2).Trim()
  $p = Join-Path $PkgDir ($rel.Replace('/', '\'))
  if (-not (Test-Path -LiteralPath $p)) { $badSum += ('缺文件：' + $rel); continue }
  if ((Get-Sha256 $p) -ne $want) { $badSum += ('哈希不符：' + $rel) }
}
if ($badSum.Count -gt 0) {
  foreach ($b in $badSum) { Write-Host ('  - ' + $b) -ForegroundColor Red }
  Fail ('包自检未通过（' + $badSum.Count + ' 处问题），包可能损坏或未完整解压')
}
Say ('包自检通过：' + $sumLines.Count + ' 个文件 sha256 全部一致')

# ---------- 2) 目标根检查 ----------
Say '=== [2/6] 目标根检查 ==='
$Target = [System.IO.Path]::GetFullPath($Root).TrimEnd('\')
if ($Target -match '^[A-Za-z]:$') { Fail ('安装根不能是盘符根：' + $Target) }
if ($Target -eq $PkgDir -or $Target.StartsWith($PkgDir + '\')) { Fail ('安装根不能是包自己的目录：' + $Target) }
if (-not $AllowAnyRoot -and $Target -match '^[A-Za-z]:\\dsbot-work(\\|$)') {
  Fail ('拒绝装到工具/沙箱目录：' + $Target + '（仅自检演练可加 -AllowAnyRoot）')
}
$AppRes   = Join-Path $Target 'app\resources\app'
$AppResPj = Join-Path $AppRes 'package.json'
if (-not (Test-Path -LiteralPath $AppResPj)) {
  Fail ('目标不像 LinkBots 安装根，缺少 ' + $AppResPj + '；请用 -Root 指向安装目录（例如 D:\LinkBots）')
}
if (-not (Test-Path -LiteralPath (Join-Path $AppRes 'src'))) { Fail ('目标缺壳代码目录：' + (Join-Path $AppRes 'src')) }
$FactoryRoot = Join-Path $Target 'app\factory\plugins'
if (-not (Test-Path -LiteralPath $FactoryRoot)) { Fail ('目标缺 ' + $FactoryRoot + '；请确认这是 LinkBots-Elec-win7 安装目录') }
$ProfileRoot = Join-Path $Target 'data\profiles\linkbot'
if (-not (Test-Path -LiteralPath $ProfileRoot)) {
  Fail ('目标缺 ' + $ProfileRoot + '；请先启动一次 LinkBots 让 profile 生成后再升级')
}
Say ('安装根：' + $Target)

$ShellDir   = $AppRes
$SeedDir    = Join-Path $FactoryRoot 'dsh-desktop-companion'
$ProfileDir = Join-Path $ProfileRoot 'node_modules\dsh-desktop-companion'

# ---------- 3) 组安装清单 ----------
Say '=== [3/6] 生成安装清单 ==='
$rows = @(Read-Text $PlanFile | Where-Object { $_.Trim() -ne '' })
if ($rows.Count -lt 1) { Fail 'payload-manifest.tsv 为空' }

$plan = @()
foreach ($r in $rows) {
  $c = $r.Split([char]9)
  if ($c.Length -lt 4) { Fail ('payload-manifest.tsv 行格式错误：' + $r) }
  $area = $c[0].Trim()
  if ($area -eq 'area') { continue }   # 表头
  $rel  = $c[1].Trim().Replace('/', '\')
  $hash = $c[2].Trim().ToUpper()
  $src  = $c[3].Trim().Replace('/', '\')
  $srcPath = Join-Path $PkgDir $src
  if (-not (Test-Path -LiteralPath $srcPath)) { Fail ('清单里的源文件不存在：' + $src) }
  if ((Get-Sha256 $srcPath) -ne $hash) { Fail ('清单 sha256 与包内实际文件不符：' + $src) }

  $targets = @()
  if ($area -eq 'shell') {
    $targets += (Join-Path $ShellDir $rel)
  } elseif ($area -eq 'plugin') {
    $targets += (Join-Path $SeedDir $rel)
    $targets += (Join-Path $ProfileDir $rel)
  } else {
    Fail ('清单里出现未知区域：' + $area)
  }

  foreach ($t in $targets) {
    $existed = Test-Path -LiteralPath $t
    $before = ''
    $state = 'add'
    if ($existed) {
      $before = Get-Sha256 $t
      if ($before -eq $hash) { $state = 'same' } else { $state = 'replace' }
    }
    $plan += New-Object PSObject -Property @{
      Area = $area; Rel = $rel; Target = $t; Src = $srcPath
      Existed = $existed; Before = $before; After = $hash; State = $state
    }
  }
}

$nShell = @($plan | Where-Object { $_.Area -eq 'shell' }).Count
$nSeed  = @($plan | Where-Object { $_.Area -eq 'plugin' -and $_.Target.StartsWith($SeedDir) }).Count
$nProf  = @($plan | Where-Object { $_.Area -eq 'plugin' -and $_.Target.StartsWith($ProfileDir) }).Count
$nRep   = @($plan | Where-Object { $_.State -eq 'replace' }).Count
$nAdd   = @($plan | Where-Object { $_.State -eq 'add' }).Count
$nSame  = @($plan | Where-Object { $_.State -eq 'same' }).Count

Say ('目标文件合计 ' + $plan.Count + ' 个：壳 ' + $nShell + '、插件 seed ' + $nSeed + '、插件 profile ' + $nProf)
Say ('状态：覆盖 ' + $nRep + '、新增 ' + $nAdd + '、已是最新 ' + $nSame)
foreach ($p in $plan) {
  Write-Host ('  [' + $p.Area + '] ' + $p.State + '  ' + $p.Target)
}

if ($DryRun) {
  Write-Host ''
  Say 'DRY-RUN 结束：没有写任何文件。确认清单无误后去掉 -DryRun 再跑。'
  exit 0
}

if ($nRep -eq 0 -and $nAdd -eq 0) {
  Write-Host ''
  Say '目标已经是这个版本（0 处需要变更），无需安装；重启一次仍然建议，以便插件重新加载。'
  exit 0
}

# ---------- 4) 备份 + 回滚脚本 ----------
Say '=== [4/6] 备份到 data\backups 并生成回滚脚本 ==='
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$BackupDir = Join-Path (Join-Path $Target 'data\backups') ('deploy-' + $stamp)
if (-not (Test-Path -LiteralPath $BackupDir)) { New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null }

$bkLines = New-Object System.Collections.ArrayList
[void]$bkLines.Add("area`trel`ttarget`texisted`tsha256Before`tsha256After")
$nBackedUp = 0
foreach ($p in $plan) {
  if ($p.Existed) {
    $bak = Join-Path (Join-Path $BackupDir $p.Area) $p.Rel
    $bd = Split-Path -Parent $bak
    if (-not (Test-Path -LiteralPath $bd)) { New-Item -ItemType Directory -Path $bd -Force | Out-Null }
    Copy-Item -LiteralPath $p.Target -Destination $bak -Force
    if ((Get-Sha256 $bak) -ne $p.Before) { Fail ('备份校验失败：' + $bak) }
    $nBackedUp++
  }
  [void]$bkLines.Add($p.Area + "`t" + $p.Rel + "`t" + $p.Target + "`t" + $(if ($p.Existed) { '1' } else { '0' }) + "`t" + $p.Before + "`t" + $p.After)
}

$enc = New-Object System.Text.UTF8Encoding($true)
[System.IO.File]::WriteAllText((Join-Path $BackupDir 'manifest.tsv'), (($bkLines -join "`r`n") + "`r`n"), $enc)

$rollbackBody = @'
<#
  自动生成的回滚脚本（由离线升级包安装时写出）。
  默认 dry-run，只打印将要做什么；加 -Apply 才真正写回。
  用法：
    powershell -NoProfile -ExecutionPolicy Bypass -File rollback.ps1
    powershell -NoProfile -ExecutionPolicy Bypass -File rollback.ps1 -Apply
#>
param(
  [switch]$Apply,
  [switch]$Quiet,
  [string]$Backup
)

$ErrorActionPreference = 'Stop'

function Get-Sha256([string]$Path) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $fs = [System.IO.File]::OpenRead($Path)
  try { $bytes = $sha.ComputeHash($fs) } finally { $fs.Close(); $sha.Clear() }
  $sb = New-Object System.Text.StringBuilder
  for ($i = 0; $i -lt $bytes.Length; $i++) { [void]$sb.Append($bytes[$i].ToString('X2')) }
  $sb.ToString()
}

if (-not $Backup -or $Backup -eq '') { $Backup = Split-Path -Parent $MyInvocation.MyCommand.Path }
$manFile = Join-Path $Backup 'manifest.tsv'
if (-not (Test-Path -LiteralPath $manFile)) { throw ('找不到备份清单：' + $manFile) }

$rows = @([System.IO.File]::ReadAllLines($manFile, [System.Text.Encoding]::UTF8) | Where-Object { $_.Trim() -ne '' })
$restore = 0; $remove = 0; $problems = New-Object System.Collections.ArrayList

foreach ($r in $rows) {
  $c = $r.Split([char]9)
  if ($c.Length -lt 6) { throw ('备份清单行格式错误：' + $r) }
  if ($c[0] -eq 'area') { continue }
  $area = $c[0]; $rel = $c[1]; $target = $c[2]; $existed = ($c[3] -eq '1'); $before = $c[4]
  if ($existed) {
    $bak = Join-Path (Join-Path $Backup $area) $rel
    if (-not (Test-Path -LiteralPath $bak)) { [void]$problems.Add('备份缺失：' + $bak); continue }
    if ((Get-Sha256 $bak) -ne $before) { [void]$problems.Add('备份哈希不符：' + $bak); continue }
    if (-not $Quiet) { Write-Host ('restore  ' + $target) }
    if ($Apply) {
      $dir = Split-Path -Parent $target
      if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
      Copy-Item -LiteralPath $bak -Destination $target -Force
      if ((Get-Sha256 $target) -ne $before) { [void]$problems.Add('还原后哈希不符：' + $target) }
    }
    $restore++
  } else {
    if (-not $Quiet) { Write-Host ('remove   ' + $target + '   (安装时新增)') }
    if ($Apply -and (Test-Path -LiteralPath $target)) { Remove-Item -LiteralPath $target -Force }
    $remove++
  }
}

if ($problems.Count -gt 0) {
  foreach ($p in $problems) { Write-Host ('[FAIL] ' + $p) -ForegroundColor Red }
  throw ('回滚自检未通过（' + $problems.Count + ' 处问题）')
}

$mode = 'dry-run'
if ($Apply) { $mode = 'apply' }
if ($Quiet) {
  # 被安装脚本当自检调用：只回一个结果对象，不打消息
  New-Object PSObject -Property @{ Restore = $restore; Remove = $remove; Total = ($restore + $remove); Mode = $mode }
} else {
  if ($Apply) { Write-Output ('回滚完成（' + $mode + '）：还原 ' + $restore + ' 个文件，删除 ' + $remove + ' 个新增文件。重启一次 LinkBots 生效。') }
  else { Write-Output ('回滚 dry-run 通过：将还原 ' + $restore + ' 个文件，删除 ' + $remove + ' 个新增文件。加 -Apply 真回滚。') }
}
'@
$rbPath = Join-Path $BackupDir 'rollback.ps1'
[System.IO.File]::WriteAllText($rbPath, $rollbackBody, $enc)

$infoLines = @(
  ('package   : ' + (Split-Path -Leaf $PkgDir)),
  ('installedAt: ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')),
  ('root      : ' + $Target),
  ('targets   : ' + $plan.Count + ' (shell ' + $nShell + ', seed ' + $nSeed + ', profile ' + $nProf + ')'),
  ('changed   : replace ' + $nRep + ', add ' + $nAdd),
  ('backedUp  : ' + $nBackedUp)
)
[System.IO.File]::WriteAllText((Join-Path $BackupDir 'INSTALL-INFO.txt'), (($infoLines -join "`r`n") + "`r`n"), $enc)

Say ('备份完成：' + $nBackedUp + ' 个原有文件 -> ' + $BackupDir)

# 回滚 dry-run 自检（在本会话里直接调用，不写文件）
$self = $null
try { $self = & $rbPath -Quiet } catch { Fail ('回滚脚本的 dry-run 自检失败：' + $_.Exception.Message) }
if ($null -eq $self) { Fail '回滚脚本 dry-run 自检没有返回结果' }
if ($self.Total -ne $plan.Count) {
  Fail ('回滚自检数目不符：rollback 覆盖 ' + $self.Total + ' 个，安装清单 ' + $plan.Count + ' 个')
}
Say ('回滚脚本 dry-run 自检通过：可还原 ' + $self.Restore + ' 个、可删除 ' + $self.Remove + ' 个（合计 ' + $self.Total + '，与安装清单一致）')
Say ('回滚命令：powershell -NoProfile -ExecutionPolicy Bypass -File "' + $rbPath + '" -Apply')

# ---------- 5) 复制 + 校验 ----------
Say '=== [5/6] 写入并回读校验 ==='
foreach ($p in $plan) {
  if ($p.State -eq 'same') { continue }
  $dir = Split-Path -Parent $p.Target
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  Copy-Item -LiteralPath $p.Src -Destination $p.Target -Force
}

$bad = @()
foreach ($p in $plan) {
  if (-not (Test-Path -LiteralPath $p.Target)) { $bad += ('缺文件 ' + $p.Target); continue }
  if ((Get-Sha256 $p.Target) -ne $p.After) { $bad += ('哈希不符 ' + $p.Target) }
}
if ($bad.Count -gt 0) {
  foreach ($b in $bad) { Write-Host ('  - ' + $b) -ForegroundColor Red }
  Fail ('回读校验未通过（' + $bad.Count + ' 处）。可先回滚：' + $rbPath + ' -Apply')
}
Say ('回读校验通过：' + $plan.Count + '/' + $plan.Count + ' 个文件 sha256 与包内清单一致')

$pluginRels = @($plan | Where-Object { $_.Area -eq 'plugin' } | ForEach-Object { $_.Rel } | Sort-Object -Unique)
$cross = @()
foreach ($rel in $pluginRels) {
  $a = Join-Path $SeedDir $rel
  $b = Join-Path $ProfileDir $rel
  if (-not (Test-Path -LiteralPath $a) -or -not (Test-Path -LiteralPath $b)) { $cross += $rel; continue }
  if ((Get-Sha256 $a) -ne (Get-Sha256 $b)) { $cross += $rel }
}
if ($cross.Count -gt 0) { Fail ('两份插件副本不一致：' + ($cross -join ', ')) }
Say ('两份插件副本互比一致：' + $pluginRels.Count + '/' + $pluginRels.Count + '（factory 种子 与 profile node_modules）')

Say ('文件数核对：壳 ' + $nShell + '/' + $nShell + '、插件 seed ' + $nSeed + '/' + $nSeed + '、插件 profile ' + $nProf + '/' + $nProf)

# ---------- 6) 摘要 ----------
Write-Host ''
Say '=== [6/6] 安装完成 ==='
Say ('装了什么：壳 ' + $nShell + ' 个文件、桌宠插件 ' + $pluginRels.Count + ' 个文件（写入 2 份副本，共 ' + $plan.Count + ' 个目标）')
Say ('装到哪  ：' + $Target)
Say ('改动    ：覆盖 ' + $nRep + '、新增 ' + $nAdd + '、已是最新 ' + $nSame)
Say ('校验    ：包自检 ' + $sumLines.Count + '/' + $sumLines.Count + '、回读 ' + $plan.Count + '/' + $plan.Count + '、副本互比 ' + $pluginRels.Count + '/' + $pluginRels.Count + '、回滚 dry-run 通过')
Say ('备份    ：' + $BackupDir)
Say ('回滚    ：powershell -NoProfile -ExecutionPolicy Bypass -File "' + $rbPath + '" -Apply')
Write-Host ''
Write-Host '>>> 需要重启一次 LinkBots 才生效（壳是 Electron 主进程，插件由 DSH Host 加载）。' -ForegroundColor Green
Write-Host '>>> 重启后请按 README-安装与回滚.md 的「重启后验证清单」逐项确认。' -ForegroundColor Green
Write-Host ''
exit 0
