# LinkBots-Elec-win7

LinkBots 的 **Electron 版 Windows 7 桌面壳**：用 Electron 的 Win7 补丁引擎承载 DSH（DeepSeek Harness）的 Win7 补丁运行时，界面就是 DSH 自带的 Web 前端，壳自己只有窗口、生命周期、启动页和打包。

- 目标平台：**Windows 7 SP1 x64**（同一份代码与安装包在 Win10 / Win11 上同样运行）
- 参照物
  - [`LinkBots`](https://github.com/bobowsh/LinkBot)：Electron 壳结构（主进程 → Host 子进程 → DSH Web → 窗口）
  - [`LinkBots-win7`](https://github.com/bobowsh/LinkBots-win7)：Win7 运行时装配、`verify-runtime` 校验、静默 NSIS 安装
  - [`dsh-win7`](https://github.com/factfinding/dsh-win7)：Win7 可用的 Electron 引擎与 DSH 补丁运行时
- 当前状态：仓库初始化中，壳代码见 [issue #1](https://github.com/bobowsh/LinkBots-Elec-win7/issues/1)

## 为什么不用官方 Electron

| 事实 | 结论 |
| --- | --- |
| Electron 22 是官方最后一个支持 Win7 / 8 / 8.1 的版本，Electron 23 起官方停止对这三个系统的支持 | 官方路线在 Win7 上的上限是 22.x |
| DSH 0.3.0 的 desktop 声明 `electron ^44` | 官方 22.x 无法承载当前 DSH |
| 社区补丁 [e3kskoy7wqk/Electron-for-windows-7](https://github.com/e3kskoy7wqk/Electron-for-windows-7) 把新版 Electron/Chromium 移植回 Win7 | 采用 **Electron 44.2.0（Chromium 152）的 Win7 补丁版** |

引擎基线取自 dsh-win7 已发布的安装包，不在本仓库重新编译 Chromium：

```
out\electron-v44.2.0-win32-x64.zip
  156,645,218 B
  SHA-256 a833d08cc76303e44441f8a74bcb30fad432f919d9db7f6059c122b461615c3f
```

## 架构

```
Electron 主进程 (src/main.mjs)
  ├─ 选端口                 src/host-port.mjs 固定回环端口，页面 localStorage 才能跨启动保留
  ├─ 拉起 Host 子进程       src/host-process.mjs（Win7 补丁版 node.exe，管输出与关闭）
  │    └─ DSH Host           runtime\dsh-runtime 的 dsh CLI，profile = linkbot
  │         └─ DSH Web       dsh-base + dsh-web-app，监听 127.0.0.1:<port>
  └─ 窗口                   加载 Host 给的一次性 launch URL（换 cookie），之后走 http://127.0.0.1:<port>/
```

与 LinkBots 的差别只在「Host 用哪个 Node」：这边用运行时里自带的那份 Win7 补丁 `node.exe`（Node 24.22.3 源码 + dsh-win7 的 7 个补丁编译），而不是 Electron 自身的 Node 模式。

### 桌宠（desktop companion）

桌面伴侣是 `bobowsh/dsh-desktop-companion` 插件；壳这边只补浏览器做不到的四件事（issue #14：

- `src/companion-window.mjs`：一个**独立的** `BrowserWindow`（无边框、透明、`alwaysOnTop`、`skipTaskbar`、`type: 'toolbar'`、无 parent）
  加载插件页 `http://127.0.0.1:<port>/dsh-desktop-companion/pet-window`。因为它不是主窗口的子窗口，DSH 主窗口最小化后桌宠仍留在桌面；
  位置持久化在 `<userData>\companion-window.json`。关掉主窗口或退出应用时一起销毁，不留后台常驻。
- **点穿**：窗口默认 `setIgnoreMouseEvents(true, { forward: true })`，页面按指针是否落在 orb/卡片上调用 `setInteractive()` 切换，
  透明区域不抢鼠标。
- **原生截屏**：`companion:capture` → 隐藏桌宠窗 → `desktopCapturer.getSources({ types: ['screen'] })` 按设备像素抓全屏 →
  全屏选区窗（`src/companion-selection.html`，拖框、Esc/右键取消、<2px 视为点击取消）→ `cropRectForSelection` 换算裁剪 → 把
  data URL 交回页面。选区窗用自己的 preload（`companion-selection-preload.cjs`），页面保持 sandbox。
- **`setDisplayMediaRequestHandler`**：原来没注册，页面内 `getDisplayMedia` 直接抛 `NotSupportedError`（截屏按钮没反应的根因）；
  现在 `session.defaultSession` 上注册一次，插件在无壳桥时也能用浏览器回退路径截屏。
- **桥**：`src/preload.cjs` 只暴露 `window.linkbotCompanion`（`petWindow`、`isPetHosted()`、`moveBy`、`setInteractive`、
  `captureScreenshot`、`openMainWindow`），由主进程按 sender 校验，页面拿不到 `ipcRenderer`。唤起主窗口走 `restore()` + `show()` + `focus()`。

## 系统要求

- Windows 7 SP1 **x64**（32 位与无 SP1 均不支持）
- 系统更新与运行库（与 dsh-win7 相同，装完按提示重启）：
  1. `KB2533623`（或替代它的 `KB3063858`）：提供 `AddDllDirectory` 等函数
  2. `KB4474419`（SHA-2 更新 v3）：提供 node.exe 需要的 `EventSetInformation`
  3. VC++ 2015–2022 x64 运行库（`vc_redist.x64.exe`）：带 UCRT（KB2999226）
  4. 可选 `KB2670838`：真机 GPU 加速（虚拟机无效）
- 无需单独安装 Node.js / Python / PowerShell / Office，运行时自带

## 构建

需要：Windows、7-Zip（`7z.exe`）、NSIS 3（`makensis.exe`）、本机已有的 Win7 Electron 引擎 zip 与
dsh-win7 运行时（默认路径见脚本参数）。

```powershell
# 1) 壳：Electron 44.2.0 Win7 补丁引擎 + 本仓库壳代码 -> dist\stage\app
powershell -ExecutionPolicy Bypass -File scripts\build.ps1 `
  -ElectronZip E:\dsbot-work\dsh-win7-git\out\electron-v44.2.0-win32-x64.zip

# 2) 内置 Python 的 pywin32：wheel 离线下到 dist\thirdparty\pywin32，之后打包只用这份，不再联网
node --use-system-ca scripts\fetch-pywin32.mjs

# 3) 运行时：DSH 0.3.0-rc.3 Win7 补丁运行时 + factory，并把 pywin32 解进内置 Python，逐项校验
powershell -ExecutionPolicy Bypass -File scripts\build-runtime.ps1 `
  -RuntimeSource E:\dsbot-work\LinkBots-win7\dist\stage\app

# 4) 安装包：verify-runtime 通过后由 NSIS 出包，并核对 payload 不含 pdb
powershell -ExecutionPolicy Bypass -File scripts\build-installer.ps1

# 5) 测试（含安装器契约：默认交互向导、/S 才静默）
npm test        # 或 node --test --test-isolation=none tests/shell.test.mjs tests/host-process.test.mjs tests/installer.test.mjs
```

`build.ps1` 会清空 `dist\stage\app`，所以顺序是「先壳、再运行时、最后安装包」；只想重出安装包时从第 3 步开始。
`build-installer.ps1` 会写 `dist\build-info.json`，除 `bytes` / `sha256` / `builtAt` 外还记下 `commit`（`git rev-parse HEAD`）与 `worktreeClean`，安装包可追溯到具体的提交。
出包前会先剪掉运行时用不到的文件（`*.map`、`*.d.ts`、包内 README/CHANGELOG），再把整棵安装树
（`app\` 与播种好的 `data\`）打成**一个** `payload.7z`，安装时由随包的 `7z.exe` 解压：NSIS 的
`File /r` 在这棵树上会漏写一部分 DLL/脚本（helper 也在内），7z 载荷一条不少，装起来也更快。
代价是载荷不做文件级增量，所以解压分三路：`app\`（程序）与 `data\` 下的出厂插件/技能用 `-y` 覆盖——
新构建的插件必须能进到已有安装，否则升级拿到的还是旧插件；`data\` 其余部分用 `-aos` 只补缺，profile、
`cordis.patch.yml` 和用户自己加的文件都保持原样。要定制就写在 profile 的 patch 层，别改出厂插件，
它们属于程序文件、会随包更新。`dsh-runtime`
这类要交给子进程 `node.exe` 跑的代码必须是实体文件，不能进 `app.asar`（`app.asar` 只适用于 Electron
自己执行的壳代码）。

## 目录

| 路径 | 作用 |
| --- | --- |
| `src\main.mjs` | 主进程：单实例、窗口、菜单、导航限制、Host 生命周期 |
| `src\host-process.mjs` | 用运行时里的 Win7 `node.exe` 启动 DSH CLI，读 stdout 拿 launch URL，退出时结束进程树 |
| `src\host-port.mjs` | 固定回环端口（保住页面 localStorage） |
| `src\locations.mjs` / `src\paths.mjs` | DSH home、工作区、运行时与 node 的位置 |
| `src\logs.mjs` | Host 输出写 `logs\host.log`，超过 8 MB 轮转一次 |
| `src\preload.cjs` | `dshDesktop` 标记、启动页桥、无边框标题栏与主题上报 |
| `src\boot\` | 启动页（进度与失败原因） |
| `scripts\` | 构建、运行时装配、校验、出安装包 |
| `installer\LinkBots-Elec-win7.nsi` | NSIS 脚本：默认交互向导，`/S` 才静默 |
| `tests\` | 单元测试（`node --test`） |

安装后的布局（`<安装根>` 默认为 `%LOCALAPPDATA%\LinkBots-Elec-win7`）：

```
<安装根>\
  app\                     壳与运行时
    LinkBots.exe            Electron 44.2.0（Win7 补丁引擎）；程序名是 LinkBots，安装目录与仓库名带 Elec-win7 只是为了让两套 LinkBots 能并存
    resources\app\         本仓库的壳代码（不打包 asar，便于现场排查）
    runtime\
      dsh-runtime\         DSH 0.3.0-rc.3（含 Win7 补丁原生模块）
      primary-runtime\     Win7 补丁 node.exe 24.22.3 + Python 3.12.14（内置 pywin32 312）+ pnpm
      pwsh\                PowerShell 7.2.24（Win7 上补进 PATH）
    factory\               出厂插件与技能（首次启动时播种到 data\）
  data\                    DSH home（安装时就建好，含 linkbot profile 与出厂插件/技能；首次启动只补缺）
```

启动后，Host 进程（以及它拉起的工具、技能）的 `PATH` 最前面就是自带的 Python：
`app\runtime\primary-runtime\dependencies\python`（Python 3.12.14 + pywin32 312），所以这些进程里执行
`python` 用的都是这一份。系统的 `py` 启动器、注册表与 `py.ini` 一律不改：赋值只发生在这一次的进程环境里。

## 安装 / 卸载

**默认是交互向导**：双击 `LinkBots-Setup.exe` 会弹出安装向导，可以选安装目录（默认
`%LOCALAPPDATA%\LinkBots-Elec-win7`），装完向导自动关闭。卸载同理：控制面板「卸载」或直接运行
`uninstall.exe` 会先问一次，确认后才删。

只有显式带 `/S` 才静默，用于无人值守 / 批量部署；静默时全程不弹窗，结果只能看退出码：

```
LinkBots-Setup.exe                                  # 交互向导（默认）
LinkBots-Setup.exe /S                               # 静默安装到默认目录
LinkBots-Setup.exe /S /D=C:\Apps\LinkBots-Elec-win7 # 静默安装到指定目录（/D 必须放最后且不加引号）
"%LOCALAPPDATA%\LinkBots-Elec-win7\app\uninstall.exe"       # 交互卸载（默认）
"%LOCALAPPDATA%\LinkBots-Elec-win7\app\uninstall.exe" /S    # 静默卸载
```

安装/卸载两条路径都由 `scripts\verify-install.ps1` 在隔离目录里实测：无参数启动必须出现向导窗口，
`/S` 必须静默装完/删净。

## 已知限制

- Electron 44.2.0 是社区补丁版，不是官方构建：安全更新跟随上游 Chromium 与社区补丁进度，不随官方 Electron 自动更新。
- **`LinkBots.exe` 的产品信息仍是引擎自带的「DeepSeek Harness / 0.3.0-rc.3」**：引擎 zip 由 dsh-win7 用 rcedit 改过，本机这份 rcedit 对该 exe 报 `Unable to commit changes`（连 7z.exe 也一样，属环境限制），`scripts\build.ps1` 只告警不中断。换到能写回资源的工具后即可修好。
- **不随包 LibreOffice 与 officecli**（与 LinkBots-win7 的 DW-6 / issue #4 同一决定）：`@deepseek-ai/libreoffice-kit`、`-win32-x64`、`-wasm` 三个引擎包和 officecli 工具都不进运行时，`scripts\build-runtime.ps1` 装配时删除、`verify-runtime.ps1` 断言它们不存在。代价：Office 文档的预览、转换、重算与旧格式打开不可用。
- 安装包未签名，Win7 首次运行会提示「无法验证发行者」，需要点「运行」。
- Win7 虚拟机通常没有 GPU 加速（缺 `KB2670838` 或没有 3D 驱动），界面走软件渲染，功能不受影响。
- DSH 前端若用到 109 之后的新 Web API，本壳所在的 Chromium 152 已原生支持；LinkBots-win7 里那套 109 polyfill 在注入时会自动跳过。
- Windows 7 SP1 x64 实机验收尚未完成（参照项目当时也卡在缺镜像），当前证据为 Win10/Win11 真机运行 + 针对 Win7 的静态导入表校验。

## 相关仓库

- [bobowsh/LinkBot](https://github.com/bobowsh/LinkBot)：Electron 桌面版（Win10+）
- [bobowsh/LinkBots-win7](https://github.com/bobowsh/LinkBots-win7)：.NET + WebView2 的 Win7 轻量壳
- [factfinding/dsh-win7](https://github.com/factfinding/dsh-win7)：DSH 的 Win7 移植（Electron 引擎与运行时补丁来源）
