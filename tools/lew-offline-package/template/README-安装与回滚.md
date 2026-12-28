# LEW 桌宠批次 离线升级包 —— 安装与回滚

包名：`@PACKAGE_NAME@`
打包时间：@BUILT_AT@
内容基线：壳 `@SHELL_TIP@`（LinkBots-Elec-win7）、桌宠插件 `@PLUGIN_TIP@`（dsh-desktop-companion）

本包只做一件事：把这一批桌宠相关改动（壳 @SHELL_COUNT@ 个文件 + 插件 @PLUGIN_COUNT@ 个文件 × 2 份副本 = @TARGET_COUNT@ 个目标文件）离线覆盖到已安装的 LinkBots 上。不改图标、不改安装包、不装运行时、不联网。

---

## 1. 前置条件（缺一不可）

| 条件 | 说明 |
| --- | --- |
| Windows 7 SP1 | 目标机 |
| LinkBots-Elec-win7 已安装并能启动 | 默认安装根 `D:\LinkBots`；如装在别处，安装时用 `-Root` 指定 |
| WebView2 Fixed Runtime 109 | 本包**不**安装；109 版运行时必须已随 LinkBots 就位 |
| Node / Electron 运行时已就位 | 本包**只替换文件**，不安装或升级任何运行时 |
| 已至少启动过一次 LinkBots | 需要 `data\profiles\linkbot` 已生成，否则插件 profile 副本没有落点 |
| LinkBots 处于**关闭**状态 | 覆盖的是主进程壳文件与被加载的插件，运行中覆盖不会即时生效，且可能被占用 |

---

## 2. 包内容

```
@PACKAGE_NAME@\
  install.cmd                  双击=演练（DryRun），带 -Root 参数=真安装
  install.ps1                  安装脚本（离线、幂等、自动备份、逐文件校验）
  README-安装与回滚.md          本文件
  SHA256SUMS                   包内全量文件 sha256 清单（@SUMS_COUNT@ 条）
  payload-manifest.tsv         安装清单：区域、相对路径、sha256、包内源文件
  payload\shell\               壳文件，保留相对 app\resources\app 的路径（@SHELL_COUNT@）
  payload\plugin\              插件发布文件，保留相对插件根路径（@PLUGIN_COUNT@）
```

@SOURCE_SECTION@
壳文件：

@SHELL_LIST@

插件文件：

@PLUGIN_LIST@

---

## 3. 安装

1) 把整个压缩包拷到目标机，解压到任意本地目录（不要解压到 `D:\LinkBots` 里面）。
   **先核对压缩包的 sha256** 与交付信息里给的一致。
2) 关掉 LinkBots（含托盘退出）。
3) 先演练，看清会改哪些文件：

```
install.cmd
```

   等价于 `powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -DryRun`，只打印清单与状态（`replace` / `add` / `same`），**不写任何文件**。

4) 真安装（默认根 `D:\LinkBots`）：

```
install.cmd -Root "D:\LinkBots"
```

   装在别处就改 `-Root`。脚本会依次做：

   | 步骤 | 做什么 |
   | --- | --- |
   | 1/6 包自检 | 用 `SHA256SUMS` 逐条校验包内文件，缺文件或哈希不符直接中止 |
   | 2/6 目标根检查 | 必须是 LinkBots 安装根（有 `app\resources\app\package.json`、`app\factory\plugins`、`data\profiles\linkbot`）；拒绝盘符根、包自身目录、工具/沙箱目录 |
   | 3/6 生成清单 | 每个目标文件算当前 sha256，标出 `replace`/`add`/`same`（幂等：已是最新则跳过，重复运行安全） |
   | 4/6 备份 + 回滚 | 备份到 `<Root>\data\backups\deploy-<时间戳>\`，写 `manifest.tsv`、`INSTALL-INFO.txt`、`rollback.ps1`，并当场对 rollback 做 **dry-run 自检**（覆盖数必须等于安装清单数） |
   | 5/6 写入 + 校验 | 复制后逐文件回读 sha256 与包内清单一致；两份插件副本（factory 种子 / profile node_modules）互比一致 |
   | 6/6 摘要 | 打印装了什么、装到哪、改动数、校验结果、备份与回滚命令，并提示需要重启 |

   任一步失败即中止并以非 0 退出码结束，失败信息里给出回滚命令。

5) **重启 LinkBots 一次**（壳是 Electron 主进程，插件由 DSH Host 在启动时加载，不重启不生效）。

---

## 4. 回滚

每次安装都会在 `<Root>\data\backups\deploy-<时间戳>\` 留下完整备份与 `rollback.ps1`。回滚默认 dry-run：

```
powershell -NoProfile -ExecutionPolicy Bypass -File "D:\LinkBots\data\backups\deploy-<时间戳>\rollback.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File "D:\LinkBots\data\backups\deploy-<时间戳>\rollback.ps1" -Apply
```

回滚会：把原有文件按备份写回（并逐文件校验写回后的哈希等于安装前哈希），删掉安装时新增的文件（`add` 的那几个）。完成后同样需要重启一次 LinkBots。

---

## 5. 重启后验证清单

| # | 操作 | 期望 |
| --- | --- | --- |
| 1 | 启动 LinkBots | 正常进入主界面，无报错、无白屏 |
| 2 | 看桌面 | 桌宠球出现；球不在主窗口内（是独立桌宠窗口） |
| 3 | 球右键 → 今日免打扰 | 球**立刻消失**；当天不再出现（第二天零点后恢复） |
| 4 | 左键点球 → 快速问答卡片 | 卡片出现，可用手柄拉大；关掉再打开尺寸被记住 |
| 5 | 卡片输入框敲 `/` | 出现指令提示列表，可上下选择 |
| 6 | 把文本文件拖到球上 | 出现一句拖动提示，不误发 |
| 7 | 截屏功能 | 能拉起选区并截到图（不是 `NotSupportedError`） |
| 8 | 点穿 | 球周围空白处点击不被窗口吞掉，能点到下面的窗口 |

任一项不符：先看 `<Root>\data\backups\deploy-<时间戳>\` 下的 `INSTALL-INFO.txt` 与回滚脚本，按第 4 节回滚后再报问题。

---

## 6. 已知限制

- **本包不改图标**：exe 内嵌图标与快捷方式图标要重打安装包才生效，图标方案未定，本批跳过。
- **不装运行时**：不安装/升级 WebView2、Node、Electron。目标机必须已有可用的 WebView2 Fixed 109 与 LinkBots 自带运行时。
- **不碰用户配置**：只覆盖壳代码与插件代码；`data\profiles\linkbot` 下的模型、bot、插件开关等配置不动。
- **不改安装包/卸载信息**：控制面板里的版本号、安装目录里的卸载器都不变；要完整升级请用新版安装包。
- **插件有两份副本**：`app\factory\plugins\dsh-desktop-companion`（出厂种子）与 `data\profiles\linkbot\node_modules\dsh-desktop-companion`（运行副本），必须同时更新；只更一份会出现版本错配。安装脚本已自动做两份并互比。
- **安装脚本按 Windows PowerShell 2.0 可用语法编写**，已在 Windows PowerShell 5.1 上实测；目标机若已装 3.0+ 同样可用。
- **离线**：脚本不做任何网络访问；若包内 `SHA256SUMS` 校验不通过，说明包在传输中损坏，请重新拷贝，不要跳过校验。

---

## 7. 校验包本身

Windows 自带工具逐条核对（在解压后的包目录里）：

```
certutil -hashfile install.ps1 SHA256
powershell -NoProfile -Command "Get-Content SHA256SUMS -Encoding UTF8 | ForEach-Object { $h,$p = $_ -split '  ',2; $a=(Get-FileHash $p -Algorithm SHA256).Hash; if ($a -ne $h) { 'MISMATCH ' + $p } }; 'done'"
```

安装脚本第 1 步也会做同样的校验，所以直接跑 `install.cmd` 就能发现包是否完整。
