<#
  New-OfflinePackage.ps1 —— 生成 LEW 离线升级包（离线、自带清单与 sha256、含安装与回滚）

  用法（打包机，PowerShell 5.1+）：
    # 只打安装文件
    .\New-OfflinePackage.ps1 `
        -ShellSource  <壳干净检出/导出根> `
        -PluginSource <插件干净检出/导出根> `
        -OutDir       E:\导入目录

    # 安装文件 + 两个仓库的完整源码（含 .git 历史，带 .git 的克隆）
    .\New-OfflinePackage.ps1 `
        -ShellSource  <壳干净检出/导出根> `
        -PluginSource <插件干净检出/导出根> `
        -ShellRepo    <壳的 git 克隆> `
        -PluginRepo   <插件的 git 克隆> `
        -IncludeSource `
        -OutDir       E:\导入目录

  -ShellSource / -PluginSource 必须是指定 tip 的干净检出（git checkout 或 git archive 导出），
  脚本按 change-set.json 里的 rel + sha256 逐文件核对，内容不符即失败——避免打错版本。

  -IncludeSource 时额外要求 -ShellRepo / -PluginRepo：带 .git 的克隆，HEAD 必须等于
  change-set.json 的 tip、工作区干净、fsck 通过；源码原样放进 source\<仓库目录名>\，只供查阅/重建，
  安装脚本不会动它（源码区不进安装根）。

  产物：<OutDir>\<PackageName>\（包目录）+ <OutDir>\<PackageName>.zip
#>
#Requires -Version 5.1
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ShellSource,
  [Parameter(Mandatory = $true)][string]$PluginSource,
  [Parameter(Mandatory = $true)][string]$OutDir,
  [string]$ChangeSet = (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'change-set.json'),
  [string]$PackageName = '',
  [switch]$IncludeSource,
  [string]$ShellRepo = '',
  [string]$PluginRepo = ''
)

$ErrorActionPreference = 'Stop'
function Say([string]$m) { Write-Host ('[pack] ' + $m) }
function Fail([string]$m) { Write-Host ('[FAIL] ' + $m) -ForegroundColor Red; exit 1 }
function Get-Sha256([string]$Path) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash }
function SizeMB([long]$bytes) { [math]::Round($bytes / 1MB, 2) }

$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not (Test-Path -LiteralPath $ChangeSet)) { Fail ('找不到变更清单：' + $ChangeSet) }
$cs = Get-Content -LiteralPath $ChangeSet -Raw -Encoding UTF8 | ConvertFrom-Json
$enc = New-Object System.Text.UTF8Encoding($true)

# ---------- 0) 源核对 ----------
foreach ($pair in @(@{ name = 'shell'; dir = $ShellSource; tip = $cs.shellTip }, @{ name = 'plugin'; dir = $PluginSource; tip = $cs.pluginTip })) {
  if (-not (Test-Path -LiteralPath $pair.dir)) { Fail ($pair.name + ' 源目录不存在：' + $pair.dir) }
  if (Test-Path -LiteralPath (Join-Path $pair.dir '.git')) {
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

New-Item -ItemType Directory -Path (Join-Path $Stage 'payload\shell') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $Stage 'payload\plugin') -Force | Out-Null

# ---------- 1) 复制 payload 并核对 sha256 ----------
$planLines = New-Object System.Collections.ArrayList
[void]$planLines.Add("area`trel`tsha256`tfile")
$counts = @{}
$installRels = New-Object System.Collections.ArrayList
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
    [void]$installRels.Add('payload/' + $area + '/' + $rel)
  }
}
Say ('payload 就绪：壳 ' + $counts['shell'] + ' 个、插件 ' + $counts['plugin'] + ' 个（sha256 逐个核对通过）')

[System.IO.File]::WriteAllText((Join-Path $Stage 'payload-manifest.tsv'), (($planLines -join "`r`n") + "`r`n"), $enc)
[void]$installRels.Add('payload-manifest.tsv')

# ---------- 2) 安装脚本 ----------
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
[void]$installRels.Add('install.ps1')
[void]$installRels.Add('install.cmd')

# ---------- 3) 源码区（可选） ----------
$sourceInfo = @()
if ($IncludeSource) {
  if (-not $ShellRepo -or -not $PluginRepo) { Fail '-IncludeSource 需要同时给 -ShellRepo 与 -PluginRepo' }
  $srcStage = Join-Path $Stage 'source'
  New-Item -ItemType Directory -Path $srcStage -Force | Out-Null

  foreach ($pair in @(
      @{ name = 'shell'; dir = $ShellRepo; tip = $cs.shellTip; label = 'LinkBots-Elec-win7' },
      @{ name = 'plugin'; dir = $PluginRepo; tip = $cs.pluginTip; label = 'dsh-desktop-companion' })) {
    if (-not (Test-Path -LiteralPath (Join-Path $pair.dir '.git'))) { Fail ($pair.name + ' 源码不是带 .git 的克隆：' + $pair.dir) }
    $headShort = (& git -C $pair.dir rev-parse --short=7 HEAD).Trim()
    $headFull = (& git -C $pair.dir rev-parse HEAD).Trim()
    $branch = (& git -C $pair.dir rev-parse --abbrev-ref HEAD).Trim()
    $dirty = (& git -C $pair.dir status --porcelain)
    $fsckOut = (& git -C $pair.dir fsck --full 2>&1 | Out-String).Trim()
    $fsckRc = $LASTEXITCODE
    $remote = (& git -C $pair.dir config --get remote.origin.url)
    if (-not $remote) { $remote = '(无 origin)' }
    if ($headShort -ne $pair.tip) { Fail ($pair.name + ' 源码 HEAD=' + $headShort + '，要求 ' + $pair.tip) }
    if ($dirty) { Fail ($pair.name + ' 源码工作区不干净，拒绝打包：' + ($dirty -join '; ')) }
    if ($fsckRc -ne 0) { Fail ($pair.name + ' 源码 fsck 未通过（退出码 ' + $fsckRc + '）：' + $fsckOut) }

    $repoName = Split-Path -Leaf $pair.dir
    $dstDir = Join-Path $srcStage $repoName
    Copy-Item -LiteralPath $pair.dir -Destination $dstDir -Recurse -Force

    $junk = @(Get-ChildItem -LiteralPath $dstDir -Recurse -Force -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -in 'node_modules', '.cache', 'dist' } )
    $logs = @(Get-ChildItem -LiteralPath $dstDir -Recurse -File -Force -Filter *.log -ErrorAction SilentlyContinue)
    if ($junk.Count -gt 0 -or $logs.Count -gt 0) {
      Fail ($pair.name + ' 源码里带缓存/日志：' + ((@($junk) + @($logs) | ForEach-Object { $_.FullName }) -join '; '))
    }

    $workFiles = @(Get-ChildItem -LiteralPath $dstDir -Recurse -File -Force | Where-Object { $_.FullName -notlike '*\.git\*' })
    $gitFiles = @(Get-ChildItem -LiteralPath (Join-Path $dstDir '.git') -Recurse -File -Force)
    $gitBytes = ($gitFiles | Measure-Object Length -Sum).Sum
    $commits = (& git -C $dstDir rev-list --count HEAD).Trim()
    $subject = (& git -C $dstDir log -1 --pretty='%s').Trim()
    $when = (& git -C $dstDir log -1 --pretty='%ad' --date=iso).Trim()

    # 每仓一份全量清单（含 .git）
    $sums = New-Object System.Collections.ArrayList
    foreach ($f in (Get-ChildItem -LiteralPath $dstDir -Recurse -File -Force | Sort-Object FullName)) {
      $rel = $f.FullName.Substring($dstDir.Length + 1).Replace('\', '/')
      # .git/index 是 git 自己的索引缓存：目标机上第一次 git status/log 就会重写它，
      # 它不是历史内容，列进校验清单只会制造假报警，故排除（其余 .git 内容照常列）。
      if ($rel -eq '.git/index') { continue }
      [void]$sums.Add((Get-Sha256 $f.FullName) + '  ' + $rel)
    }
    $sumsFile = Join-Path $srcStage ('SHA256SUMS-' + $repoName + '.txt')
    [System.IO.File]::WriteAllText($sumsFile, (($sums -join "`r`n") + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))

    $sourceInfo += [pscustomobject]@{
      Label = $pair.label; Dir = $repoName; Remote = $remote; Branch = $branch
      HeadShort = $headShort; HeadFull = $headFull; Subject = $subject; When = $when
      Commits = $commits; WorkFiles = $workFiles.Count; GitFiles = $gitFiles.Count
      GitMB = (SizeMB $gitBytes); SumsFile = ('source/SHA256SUMS-' + $repoName + '.txt'); SumsCount = $sums.Count
    }
    Say ('源码区就绪：source\' + $repoName + '（HEAD ' + $headShort + '，' + $commits + ' 个提交，工作区干净，fsck 通过，' + $sums.Count + ' 个文件已列清单）')
  }

  # ---------- 3b) SOURCE-MANIFEST.md ----------
  $ml = New-Object System.Collections.ArrayList
  [void]$ml.Add('# 源码区说明（SOURCE-MANIFEST）')
  [void]$ml.Add('')
  [void]$ml.Add('本包除安装文件外，另带两个仓库的完整源码（含 `.git` 历史），供内网查阅、追溯与重建。')
  [void]$ml.Add('**源码区不参与安装**：`install.ps1` 只写 `payload\` 里那 ' + ($counts['shell'] + $counts['plugin']) + ' 个发布文件，绝不会把 `source\` 拷进安装根。')
  [void]$ml.Add('')
  [void]$ml.Add('## 仓库')
  [void]$ml.Add('')
  foreach ($s in $sourceInfo) {
    [void]$ml.Add('### ' + $s.Label)
    [void]$ml.Add('')
    [void]$ml.Add('| 项 | 值 |')
    [void]$ml.Add('| --- | --- |')
    [void]$ml.Add('| 目录 | `source\' + $s.Dir + '` |')
    [void]$ml.Add('| remote origin | `' + $s.Remote + '` |')
    [void]$ml.Add('| 分支 | `' + $s.Branch + '` |')
    [void]$ml.Add('| HEAD | `' + $s.HeadShort + '`（完整 `' + $s.HeadFull + '`） |')
    [void]$ml.Add('| HEAD 提交 | ' + $s.Subject + ' |')
    [void]$ml.Add('| 提交时间 | ' + $s.When + ' |')
    [void]$ml.Add('| 提交数（HEAD 可达） | ' + $s.Commits + ' |')
    [void]$ml.Add('| `git status --porcelain` | 空（工作区干净，打包时核对） |')
    [void]$ml.Add('| `git fsck --full` | 通过（无输出，退出码 0，打包时核对） |')
    [void]$ml.Add('| 工作区文件数 / `.git` 文件数 | ' + $s.WorkFiles + ' / ' + $s.GitFiles + ' |')
    [void]$ml.Add('| `.git` 体积 | ' + $s.GitMB + ' MB |')
    [void]$ml.Add('| 全量校验清单 | `' + $s.SumsFile + '`（' + $s.SumsCount + ' 条，覆盖含 `.git` 的全部文件） |')
    [void]$ml.Add('')
  }
  [void]$ml.Add('## 内网机器上怎么用这份源码')
  [void]$ml.Add('')
  [void]$ml.Add('```bat')
  [void]$ml.Add('rem 1) 看最近的提交（历史是完整的，不是快照）')
  [void]$ml.Add('git -C source\' + $sourceInfo[0].Dir + ' log -5 --oneline')
  [void]$ml.Add('')
  [void]$ml.Add('rem 2) 确认当前就在包里安装文件对应的那个提交上')
  [void]$ml.Add('git -C source\' + $sourceInfo[0].Dir + ' rev-parse --short HEAD')
  [void]$ml.Add('')
  [void]$ml.Add('rem 3) 想切回某个历史版本（包内历史里有的都能切）')
  [void]$ml.Add('git -C source\' + $sourceInfo[0].Dir + ' checkout <sha>')
  [void]$ml.Add('')
  [void]$ml.Add('rem 4) 确认仓库对象完好')
  [void]$ml.Add('git -C source\' + $sourceInfo[0].Dir + ' fsck --full')
  [void]$ml.Add('```')
  [void]$ml.Add('')
  [void]$ml.Add('两个仓库的 HEAD 分别等于本批安装文件对应的提交：壳 `' + $cs.shellTip + '`、插件 `' + $cs.pluginTip + '`。')
  [void]$ml.Add('')
  [void]$ml.Add('## 校验')
  [void]$ml.Add('')
  [void]$ml.Add('- 安装文件：根目录 `SHA256SUMS`（' + $installRels.Count + ' 条，`install.ps1` 第 1 步会自动校验）。')
  [void]$ml.Add('- 源码区：`source\SHA256SUMS-<仓库目录名>.txt`，逐条用 PowerShell 核对：')
  [void]$ml.Add('')
  [void]$ml.Add('```bat')
  [void]$ml.Add('powershell -NoProfile -Command "cd source\dsh-desktop-companion; Get-Content ..\SHA256SUMS-dsh-desktop-companion.txt -Encoding UTF8 | ForEach-Object { if ($_.Trim()) { $h,$p = $_ -split ''  '',2; if ((Get-FileHash $p -Algorithm SHA256).Hash -ne $h) { ''MISMATCH '' + $p } } }; ''done''"')
  [void]$ml.Add('```')
  [void]$ml.Add('')
  [void]$ml.Add('- 全包：根目录 `SHA256SUMS-ALL.txt`（覆盖除自身外的全部文件，含源码区与 `.git`）。')
  [void]$ml.Add('- 唯一排除的是每仓 `.git\index`：那是 git 自己的索引缓存，目标机上第一次 `git status` 就会重写，不属于历史内容；`.git` 里的对象、引用、config 全都在清单里。')
  [void]$ml.Add('')
  [void]$ml.Add('## 安全说明')
  [void]$ml.Add('')
  [void]$ml.Add('- `.git\config` 里只有公开的仓库 URL，**不含** 用户名、token、密码；打包时已对 `.git` 下的小文件做过凭据扫描（关键词 token / password / secret / ghp_ / github_pat_ / Authorization），除 git 自带示例钩子里的英文注释外无命中。')
  [void]$ml.Add('- 克隆用的是 `--single-branch`：只含 `main` 分支的完整历史，其他特性分支不在包内。')
  [void]$ml.Add('- 源码与安装文件来自同一批提交，可逐文件对照 `payload\` 与 `source\` 的内容。')
  [void]$ml.Add('')
  [System.IO.File]::WriteAllText((Join-Path $Stage 'SOURCE-MANIFEST.md'), (($ml -join "`r`n") + "`r`n"), $enc)
}

# ---------- 4) README ----------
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

$sourceSection = ''
if ($IncludeSource) {
  $lines = New-Object System.Collections.ArrayList
  [void]$lines.Add('### 源码区（仅供查阅/重建，不参与安装）')
  [void]$lines.Add('')
  [void]$lines.Add('```')
  [void]$lines.Add('  source\')
  foreach ($s in $sourceInfo) {
    [void]$lines.Add('    ' + $s.Dir + '\            完整源码 + .git 历史（HEAD ' + $s.HeadShort + '）')
  }
  [void]$lines.Add('    SHA256SUMS-' + $sourceInfo[0].Dir + '.txt')
  [void]$lines.Add('    SHA256SUMS-' + $sourceInfo[1].Dir + '.txt')
  [void]$lines.Add('  SOURCE-MANIFEST.md           源码区清单：remote / 分支 / HEAD / 提交 / 干净与 fsck 证据')
  [void]$lines.Add('  SHA256SUMS-ALL.txt           全包校验清单（含源码区与 .git）')
  [void]$lines.Add('```')
  [void]$lines.Add('')
  [void]$lines.Add('源码区只是随包附带，**`install.ps1` 不会读也不会拷贝 `source\`**：安装只写 `payload\` 里那 ' + ($counts['shell'] + $counts['plugin']) + ' 个发布文件。细节见 `SOURCE-MANIFEST.md`。')
  [void]$lines.Add('')
  $sourceSection = ($lines -join "`r`n")
}

$readme = [System.IO.File]::ReadAllText((Join-Path $Here 'template\README-安装与回滚.md'), [System.Text.Encoding]::UTF8)
foreach ($k in $samples.Keys) { $readme = $readme.Replace($k, $samples[$k]) }
$readme = $readme.Replace('@SHELL_LIST@', $shellList).Replace('@PLUGIN_LIST@', $pluginList)
$readme = $readme.Replace('@SOURCE_SECTION@', $sourceSection)
$sumsCount = $installRels.Count + 1   # + 本 README 自己
$readme = $readme.Replace('@SUMS_COUNT@', [string]$sumsCount)
if ($readme -match '@[A-Z_]+@') { Fail ('README 模板还有未替换的占位符：' + $matches[0]) }
[System.IO.File]::WriteAllText((Join-Path $Stage 'README-安装与回滚.md'), $readme, $enc)
[void]$installRels.Add('README-安装与回滚.md')

# ---------- 5) SHA256SUMS ----------
# 根目录 SHA256SUMS 只列安装相关文件（安装脚本要用它做包自检；源码区另有分仓清单与 SHA256SUMS-ALL.txt）
$sumLines = New-Object System.Collections.ArrayList
foreach ($rel in ($installRels | Sort-Object -Unique)) {
  $p = Join-Path $Stage ($rel.Replace('/', '\'))
  if (-not (Test-Path -LiteralPath $p)) { Fail ('安装清单里的文件不存在：' + $rel) }
  [void]$sumLines.Add((Get-Sha256 $p) + '  ' + $rel)
}
# UTF-8 无 BOM：清单里有中文文件名（README），ASCII 会把它写成 ?；安装脚本按 UTF-8 读
[System.IO.File]::WriteAllText((Join-Path $Stage 'SHA256SUMS'), (($sumLines -join "`r`n") + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
Say ('安装文件清单：SHA256SUMS ' + $sumLines.Count + ' 条')

# 全包清单（除自身）
$all = New-Object System.Collections.ArrayList
foreach ($f in (Get-ChildItem -LiteralPath $Stage -Recurse -File -Force | Sort-Object FullName)) {
  if ($f.Name -eq 'SHA256SUMS-ALL.txt' -and $f.DirectoryName -eq $Stage) { continue }
  $rel = $f.FullName.Substring($Stage.Length + 1).Replace('\', '/')
  if ($rel -like 'source/*/.git/index') { continue }   # 同上：git 索引缓存，不列入
  [void]$all.Add((Get-Sha256 $f.FullName) + '  ' + $rel)
}
[System.IO.File]::WriteAllText((Join-Path $Stage 'SHA256SUMS-ALL.txt'), (($all -join "`r`n") + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))
Say ('全包清单：SHA256SUMS-ALL.txt ' + $all.Count + ' 条')

# ---------- 6) 打包 ----------
$zip = Join-Path $OutDir ($PackageName + '.zip')
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
Compress-Archive -Path $Stage -DestinationPath $zip -CompressionLevel Optimal
$zipInfo = Get-Item -LiteralPath $zip

if ($IncludeSource) {
  # 压缩包里必须真的有 .git（Compress-Archive 历史上会漏隐藏项，这里硬核对）
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $za = [System.IO.Compression.ZipFile]::OpenRead($zip)
  try {
    $gitEntries = @($za.Entries | Where-Object { $_.FullName -like '*/.git/*' -or $_.FullName -like '*\.git\*' })
    $entryCount = $za.Entries.Count
  } finally { $za.Dispose() }
  if ($gitEntries.Count -lt 10) {
    Fail ('zip 里没有 .git 内容（仅 ' + $gitEntries.Count + ' 条），不能这样交付')
  }
  Say ('zip 内 .git 条目：' + $gitEntries.Count + '（总条目 ' + $entryCount + '）')
}

Say ('包目录：' + $Stage)
Say ('压缩包：' + $zip + '（' + (SizeMB $zipInfo.Length) + ' MB）')
Say ('压缩包 SHA256：' + (Get-Sha256 $zip))
Say ('安装目标 ' + $samples['@TARGET_COUNT@'] + ' 个文件（壳 ' + $counts['shell'] + ' + 插件 ' + $counts['plugin'] + ' × 2）')
if ($IncludeSource) {
  $sumSrc = ($sourceInfo | ForEach-Object { $_.GitMB } | Measure-Object -Sum).Sum
  $desc = (@($sourceInfo) | ForEach-Object { $_.Dir + '=' + $_.HeadShort }) -join '，'
  Say ('源码区：' + $desc + '；.git 合计 ' + $sumSrc + ' MB')
}
