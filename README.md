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

## 系统要求

- Windows 7 SP1 **x64**（32 位与无 SP1 均不支持）
- 系统更新与运行库（与 dsh-win7 相同，装完按提示重启）：
  1. `KB2533623`（或替代它的 `KB3063858`）：提供 `AddDllDirectory` 等函数
  2. `KB4474419`（SHA-2 更新 v3）：提供 node.exe 需要的 `EventSetInformation`
  3. VC++ 2015–2022 x64 运行库（`vc_redist.x64.exe`）：带 UCRT（KB2999226）
  4. 可选 `KB2670838`：真机 GPU 加速（虚拟机无效）
- 无需单独安装 Node.js / Python / PowerShell / Office，运行时自带

## 构建

壳代码落地后本节会补全为实际可执行的步骤，计划沿用 LinkBots-win7 的三段式：

```powershell
# 1) 组装运行时（dsh-win7 0.3.0-rc.3 补丁运行时 + factory + officecli）
powershell -ExecutionPolicy Bypass -File scripts\build-runtime.ps1 ...
# 2) 组装 Electron 壳并校验（verify-runtime 逐项核对）
powershell -ExecutionPolicy Bypass -File scripts\build.ps1
# 3) 打静默安装包（NSIS /S，不含 pdb）
powershell -ExecutionPolicy Bypass -File scripts\build-installer.ps1
```

## 安装 / 卸载

安装与卸载一律静默、不弹窗：

```
LinkBots-Elec-win7-Setup.exe /S              # 静默安装
LinkBots-Elec-win7-Setup.exe /S /D=C:\Apps\LinkBots-Elec-win7
"%LOCALAPPDATA%\LinkBots-Elec-win7\app\uninstall.exe" /S   # 静默卸载
```

## 已知限制

- Electron 44.2.0 是社区补丁版，不是官方构建：安全更新跟随上游 Chromium 与社区补丁进度，不随官方 Electron 自动更新。
- 安装包未签名，Win7 首次运行会提示「无法验证发行者」，需要点「运行」。
- Win7 虚拟机通常没有 GPU 加速（缺 `KB2670838` 或没有 3D 驱动），界面走软件渲染，功能不受影响。
- DSH 前端若用到 109 之后的新 Web API，本壳所在的 Chromium 152 已原生支持；LinkBots-win7 里那套 109 polyfill 在注入时会自动跳过。
- Windows 7 SP1 x64 实机验收尚未完成（参照项目当时也卡在缺镜像），当前证据为 Win10/Win11 真机运行 + 针对 Win7 的静态导入表校验。

## 相关仓库

- [bobowsh/LinkBot](https://github.com/bobowsh/LinkBot)：Electron 桌面版（Win10+）
- [bobowsh/LinkBots-win7](https://github.com/bobowsh/LinkBots-win7)：.NET + WebView2 的 Win7 轻量壳
- [factfinding/dsh-win7](https://github.com/factfinding/dsh-win7)：DSH 的 Win7 移植（Electron 引擎与运行时补丁来源）
