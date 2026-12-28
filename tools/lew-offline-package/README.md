# 离线升级包生成器（tools/lew-offline-package）

给内网 Win7 机器打「桌宠插件 + 壳改动」的离线升级包：包内自带安装脚本、回滚脚本模板与全量 sha256 清单，拷到目标机解压 → 安装 → 重启 LinkBots 即完成升级，出问题一键回滚。

离线包**只替换文件**：不装运行时（WebView2 / Node / Electron）、不改图标、不改安装包、不联网。

## 文件

| 文件 | 用途 |
| --- | --- |
| `New-OfflinePackage.ps1` | 生成器：按 `change-set.json` 从两个干净检出取文件、核对 sha256、渲染 README、写 `SHA256SUMS`、打 zip |
| `change-set.json` | 这一批升级包含哪些发布文件、每个文件的 sha256、以及两个仓库的 tip |
| `template/install.ps1` | 安装脚本模板（离线 / 幂等 / 自动备份 / 逐文件回读 / 两份插件副本互比 / 拒绝错根 / 生成并自检 rollback） |
| `template/install.cmd` | 双击入口：无参 = 演练（DryRun），带 `-Root` = 真安装 |
| `template/README-安装与回滚.md` | 包内说明模板（前置条件、步骤、回滚、重启后验证清单、已知限制） |

## 生成

```
# 两个干净检出（git checkout 或 git archive 导出，工作区必须干净）
git -C <壳仓库> checkout <change-set.json 里的 shellTip>
git -C <插件仓库> checkout <change-set.json 里的 pluginTip>

powershell -NoProfile -ExecutionPolicy Bypass -File tools\lew-offline-package\New-OfflinePackage.ps1 `
  -ShellSource  <壳检出目录> `
  -PluginSource <插件检出目录> `
  -OutDir       E:\导入目录
```

生成器会：核对每个文件 sha256 与 `change-set.json` 一致（不一致即失败，避免打错版本）→ 写 `payload\shell\`、`payload\plugin\`、`payload-manifest.tsv`、`install.ps1`、`install.cmd`、`README-安装与回滚.md`、`SHA256SUMS` → 打 zip 并打印 zip 的 sha256 与大小。

## 自检（打包机，不碰真实安装）

```
# 1) 解压到干净目录，先演练
Expand-Archive <包>.zip -DestinationPath <干净目录>
powershell -NoProfile -ExecutionPolicy Bypass -File <包>\install.ps1 -Root <假根> -DryRun -AllowAnyRoot

# 2) 对假根真装，看回读与副本互比；再跑一次确认幂等
powershell -NoProfile -ExecutionPolicy Bypass -File <包>\install.ps1 -Root <假根> -AllowAnyRoot

# 3) 回滚，比对装前装后的文件哈希集合
powershell -NoProfile -ExecutionPolicy Bypass -File <假根>\data\backups\deploy-<时间戳>\rollback.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File <假根>\data\backups\deploy-<时间戳>\rollback.ps1 -Apply
```

假根最小结构：`app\resources\app\{package.json,src\}`、`app\factory\plugins\dsh-desktop-companion\`、`data\profiles\linkbot\node_modules\dsh-desktop-companion\`。用「升级前」的文件填进去才能看到 `replace` 与 `add` 两种状态。

`-AllowAnyRoot` 只给自检用：默认安装根必须像 LinkBots 安装目录，且会拒绝盘符根、包自身目录、`dsbot-work` 工具/沙箱目录。

## 约定

- 安装脚本按 Windows PowerShell 2.0 可用语法写（不用 `Get-FileHash` / `ConvertTo-Json` / `[pscustomobject]`），面向 Win7；模板与生成的 `install.ps1`、`README`、`SHA256SUMS` 均为 UTF-8（`.ps1`/`.md` 带 BOM，`SHA256SUMS` 无 BOM，`install.cmd` 纯 ASCII 无 BOM）。
- 改完本目录的 `.ps1` 后要确认它仍是 **UTF-8 with BOM**，否则 Win7 上的 Windows PowerShell 会按 ANSI 读、中文报语法错。
- 新一批升级：改 `change-set.json` 的 `shellTip` / `pluginTip` 与文件清单（含每个文件的 sha256），再跑生成器。
