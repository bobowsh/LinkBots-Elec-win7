// LinkBots-Elec-win7's shell: it runs the DSH Host as a child process and shows DSH's own web
// interface in the window. There is no interface of its own beyond the boot page.
//
// Differences from the Windows 10+ Electron shell (LinkBot) are deliberate:
//  - the Host is the bundled Win7-patched node.exe running the DSH CLI, not Electron in Node mode;
//  - the launch URL is read from the CLI's stdout, not an IPC channel;
//  - user data stays beside the executable, where an unsigned app can always write on Win7.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, session, shell, Tray } from 'electron'
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeConsole, writeError } from './console.mjs'
import { HostProcess, hostEnvironment, redact } from './host-process.mjs'
import { hostPort } from './host-port.mjs'
import { CompanionWindow, registerDisplayMediaHandler } from './companion-window.mjs'
import { resolveLocations, writeLocations } from './locations.mjs'
import { hostLog } from './logs.mjs'
import { ensureProfile } from './profile.mjs'
import {
  CLOSE_PROMPT,
  TRAY_BALLOON,
  closePromptAction,
  restoreOnDoubleClick,
  trayMenuItems,
  trayNeeded,
  trayState,
  trayTooltip,
} from './window-policy.mjs'
import {
  PROFILE_NAME,
  SOURCE_DIR,
  cliPath,
  findNodeExe,
  findRuntimeDir,
  firstEnv,
  isPreWindows8,
  nodeBinDir,
  primaryRuntimeDir,
  pnpmShimDir,
  pwshDir,
  pythonDir,
  runtimeCandidates,
} from './paths.mjs'

// The program is LinkBots. The repository, the install folder and the package id carry the build's
// own name so this shell can sit beside another LinkBots install.
const APP_NAME = 'LinkBots'

// Chromium's sandbox cannot initialise on some hosts (the process exits with STATUS_BREAKPOINT
// 0x80000003 before any app JS runs), and Windows 7 has no job object / AppContainer support that
// modern Chromium relies on. Electron reads this switch only from the real command line, so a plain
// double-click of the exe cannot provide it from JS: when packaged, relaunch once with --no-sandbox.
if (app.isPackaged) {
  try {
    appendFileSync(join(dirname(process.execPath), 'startup.log'), `${new Date().toISOString()} argv=${JSON.stringify(process.argv)}\n`)
  } catch { /* best effort */ }
}

if (app.isPackaged && !app.commandLine.hasSwitch('no-sandbox')) {
  app.relaunch({ args: ['--no-sandbox', ...process.argv.slice(1)] })
  app.exit(0)
}

// Keep user data beside the executable, as LinkBots-win7 does. On hosts whose security software
// blocks an unsigned app from writing under %APPDATA%, Electron's single-instance lock / cache /
// crashpad setup there fails (0x5 / crashpad "not connected") and the app exits with no window.
if (app.isPackaged) app.setPath('userData', join(dirname(process.execPath), 'userdata'))

app.commandLine.appendSwitch('no-sandbox')

/** The folder that holds the exe and the shipped `runtime\`: the install's `app\` folder. */
const appDir = app.isPackaged ? dirname(process.execPath) : join(SOURCE_DIR, '..')

const bootPage = join(SOURCE_DIR, 'boot', 'boot.html')

// The window is frameless and the system caption buttons (minimize/maximize/close) are drawn over
// the DSH page's own caption row, exactly as the DSH desktop apps do it. The row height must match
// the `--dsh-windows-titlebar-height` CSS variable the preload sets.
const WINDOWS_TITLEBAR_HEIGHT = 40

/** The Windows caption overlay: transparent (the page shows through) with themed button symbols. */
function titleBarOverlay(isDark) {
  return { color: '#00000000', symbolColor: isDark ? '#f3f4f6' : '#202124', height: WINDOWS_TITLEBAR_HEIGHT }
}

/** @type {BrowserWindow | undefined} */
let mainWindow
/** The desktop pet's own window: it stays on screen while the DSH window is minimized. */
/** @type {CompanionWindow | undefined} */
let companion
/** @type {HostProcess | undefined} */
let host
/** The Host's loopback origin once it is ready. */
let origin
/** The one-time launch URL that trades its token for the session cookie. */
let launchUrl
let tokenSpent = false
/** Whether the window has carried the launch URL, so later loads use the plain address. */
let hostReady = false
/** The start in progress, so a second request waits for it instead of starting a second Host. */
let starting

/** The DSH window is in the tray (hidden by the user's close answer, not merely minimized). */
let mainHidden = false
/** The tray icon, while something is tucked away. */
let tray
/** The "you will find it here" balloon is an introduction, not a per-close notice. */
let balloonShown = false
/** The user chose to leave: the close button must not ask again on the way out. */
let quitRequested = false
/** One close question at a time, however fast the button is pressed. */
let closePromptOpen = false

const status = (text) => {
  if (mainWindow !== undefined && !mainWindow.isDestroyed()) mainWindow.webContents.send('boot-status', { text })
}

const showError = (error) => {
  const message = error instanceof Error ? error.message : String(error)
  writeError(error)
  if (mainWindow !== undefined && !mainWindow.isDestroyed()) mainWindow.webContents.send('boot-status', { error: message })
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: APP_NAME,
    backgroundColor: '#0f1115',
    // Drop the native title bar on Windows; the system places the caption buttons in a transparent
    // overlay row on top of the page, so nothing of the window frame is drawn.
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: titleBarOverlay(nativeTheme.shouldUseDarkColors),
          autoHideMenuBar: true,
        }
      : {}),
    webPreferences: {
      preload: join(SOURCE_DIR, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The window may sit in the tray for hours while the Host keeps working: DSH's page has to
      // keep its timers and its streaming answer moving, not run them once a minute.
      backgroundThrottling: false,
    },
  })
  if (process.platform === 'win32') win.setMenuBarVisibility(false)
  win.once('ready-to-show', () => { win.show() })
  // The loaded URL may carry the one-time launch token: it must not reach the console or the log.
  win.webContents.on('did-finish-load', () => { writeConsole('stdout', `${APP_NAME}: loaded ${redact(win.webContents.getURL())}\n`) })
  win.on('closed', () => { if (mainWindow === win) mainWindow = undefined })
  // This shell may stay alive in the tray, so closing the window is a question: leave, or hide
  // and keep running. `quitRequested` is set by every real exit path, and asking again on the way
  // out would leave the process unable to end.
  win.on('close', (event) => {
    if (quitRequested) return
    event.preventDefault()
    askBeforeClose(win)
  })
  win.on('show', () => {
    mainHidden = false
    refreshTray()
  })
  win.on('restore', () => {
    mainHidden = false
    refreshTray()
  })
  // A flash is what a window that Windows would not bring forward has left: stop it once the
  // window really has the user's attention again.
  win.on('focus', () => { win.flashFrame(false) })

  // The window stays on the Host's origin; everything else is the user's browser. The boot page
  // (a file:// URL) is only reachable while no Host is running.
  win.webContents.on('will-navigate', (event, url) => {
    const own = origin === undefined ? url.startsWith('file://') : URL.canParse(url) && new URL(url).origin === origin
    if (own) return
    event.preventDefault()
    if (URL.canParse(url) && /^https?:$/u.test(new URL(url).protocol)) void shell.openExternal(url)
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (origin !== undefined && URL.canParse(url) && new URL(url).origin === origin) return { action: 'allow' }
    if (URL.canParse(url) && /^https?:$/u.test(new URL(url).protocol)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  return win
}

// The window talks to the Host that runs. The first load trades the launch URL for the Host's
// cookie; later ones use the plain address, which that cookie carries.
async function connect(win) {
  if (origin === undefined) return
  if (hostReady) { await win.loadURL(`${origin}/`); await showCompanion(); return }
  if (await hostCookie()) {
    hostReady = true
    await win.loadURL(`${origin}/`)
    await showCompanion()
    return
  }
  if (launchUrl !== undefined && !tokenSpent) {
    tokenSpent = true
    await win.loadURL(launchUrl)
    hostReady = true
    await showCompanion()
    return
  }
  await win.loadURL(`${origin}/`)
  await showCompanion()
}

/** Show the pet window once the Host serves the page it loads. */
async function showCompanion() {
  if (companion === undefined || origin === undefined) return
  try {
    await companion.show(origin)
  } catch (error) {
    writeError(error)
  }
}

async function hostCookie() {
  if (origin === undefined) return false
  try {
    const cookies = await session.defaultSession.cookies.get({ url: `${origin}/` })
    return cookies.length > 0
  } catch (error) {
    writeError(error)
    return false
  }
}

/** Bring the DSH window back, as the pet's launcher or the tray asks: restore, show, focus. */
function focusMainWindow() {
  if (mainWindow === undefined || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  mainHidden = false
  refreshTray()
}

/** Which windows the tray icon stands for right now. */
function shellTrayState() {
  return trayState({ mainHidden, petSnoozed: companion !== undefined && companion.isSnoozed })
}

/** The tray icon lives in src/, which the build copies into resources\app as it is. */
function trayIconPath() {
  return join(SOURCE_DIR, 'tray.ico')
}

/**
 * Keep the tray icon in step with the windows: it exists while one of them is tucked away, and
 * goes away (with the process still running) once both are back.
 */
function refreshTray() {
  const state = shellTrayState()
  if (!trayNeeded(state)) {
    if (tray !== undefined) {
      tray.destroy()
      tray = undefined
    }
    return
  }
  if (tray === undefined) {
    try {
      tray = new Tray(trayIconPath())
    } catch (error) {
      writeError(error)
      return
    }
    tray.on('double-click', restoreFromTray)
    // Windows 11 keeps new tray icons in an overflow flyout that closes on the first click, so a
    // double click inside it never happens: a single click has to bring the windows back too.
    tray.on('click', restoreFromTray)
    if (!balloonShown) {
      balloonShown = true
      try {
        tray.displayBalloon({ ...TRAY_BALLOON, iconType: 'info' })
      } catch (error) {
        writeError(error)
      }
    }
  }
  tray.setToolTip(trayTooltip(state))
  tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate(state)))
}

/** The tray's own menu: bring a window back, or leave. Quiet mode is not on it. */
function trayMenuTemplate(state) {
  return trayMenuItems(state).map((item) => {
    if (item.id === 'main') return { label: item.label, enabled: item.enabled, click: () => { focusMainWindow() } }
    if (item.id === 'pet') {
      return {
        label: item.label,
        enabled: item.enabled,
        click: () => {
          // Without a pet window to wake, the tray can only offer the DSH window.
          if (companion === undefined || !companion.wakeFromTray()) focusMainWindow()
        },
      }
    }
    return { label: item.label, enabled: item.enabled, click: () => { quitFromTray() } }
  })
}

/**
 * A double click brings back everything that is away, not one of the two.
 *
 * Windows delivers a `click` for each half of a double click before the `double-click`, so both
 * handlers fire in a burst. Coming back twice is harmless but the tray wake would be sent two or
 * three times; the first answer is the one that counts.
 */
const RESTORE_DEBOUNCE_MS = 400
let lastRestoreAt = 0

function restoreFromTray() {
  const now = Date.now()
  const sinceLastRestore = now - lastRestoreAt
  // A clock that jumped backwards makes that difference negative; it must not lock the icon.
  if (sinceLastRestore >= 0 && sinceLastRestore < RESTORE_DEBOUNCE_MS) return
  lastRestoreAt = now
  const plan = restoreOnDoubleClick(shellTrayState())
  if (plan.main) focusMainWindow()
  // A pet window that is gone cannot be woken: the click still has to bring something back.
  if (plan.pet && companion?.wakeFromTray() !== true) focusMainWindow()
  refreshTray()
}

/** Leave on purpose: the status is recorded first so the close handler does not ask again. */
function quitFromTray() {
  quitRequested = true
  if (tray !== undefined) {
    tray.destroy()
    tray = undefined
  }
  app.quit()
}

/**
 * The DSH window's close button: ask whether this is a quit or a trip to the tray, and do what
 * the answer says. A dismissed question (Escape, the box's own close button) leaves the window
 * alone.
 */
function askBeforeClose(win) {
  if (closePromptOpen) return
  closePromptOpen = true
  void (async () => {
    try {
      const answer = await dialog.showMessageBox(win, CLOSE_PROMPT)
      const action = closePromptAction(answer.response)
      if (action === 'quit') {
        quitFromTray()
        return
      }
      if (action === 'tray') {
        mainHidden = true
        refreshTray()
        // Without a tray icon the user would have no way back: keep the window on screen instead
        // of hiding it into nothing.
        if (tray === undefined) {
          mainHidden = false
          return
        }
        win.hide()
      }
    } catch (error) {
      writeError(error)
    } finally {
      closePromptOpen = false
    }
  })()
}

/** The runtime this install ships, or a message naming what is missing. */
function resolveRuntime() {
  const runtimeDir = findRuntimeDir(runtimeCandidates(appDir))
  const node = firstEnv(process.env, 'LINKBOTS_WIN7_NODE', 'LINKBOTS_ELEC_WIN7_NODE') ?? findNodeExe(appDir)
  if (runtimeDir === undefined) throw new Error(`${APP_NAME}: 找不到 DSH 运行时（应位于 ${join(appDir, 'runtime', 'dsh-runtime')}）`)
  if (node === undefined) throw new Error(`${APP_NAME}: 找不到 node.exe（应位于 ${join(appDir, 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node.exe')}）`)
  return { runtimeDir, node, cli: cliPath(runtimeDir) }
}

async function startHost() {
  const userData = app.getPath('userData')
  const locationsFile = join(userData, 'locations.json')
  const { dataDir, workspace } = resolveLocations({ file: locationsFile, appDir, userData, env: process.env })
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  writeLocations(locationsFile, { dataDir, workspace })
  // A fresh DSH home has no `linkbot` profile: DSH only creates one from a CLI command, and boot
  // would stop with "profile linkbot does not exist". This also seeds the bundled plugins/skills.
  status('正在准备 DSH 配置…')
  ensureProfile({ dataDir, workspace, factoryDir: existsSync(join(appDir, 'factory')) ? join(appDir, 'factory') : undefined })

  status('正在启动 DSH…')
  const { node, cli } = resolveRuntime()
  const port = await hostPort(join(userData, 'host-port.json'))
  const logFile = join(userData, 'logs', 'host.log')
  const preWindows8 = isPreWindows8(process.getSystemVersion())
  const pwsh = pwshDir(appDir)
  const python = pythonDir(appDir)
  const pnpmShims = pnpmShimDir(appDir)
  const nodeBin = nodeBinDir(appDir)
  host = new HostProcess({
    node,
    cli,
    profile: PROFILE_NAME,
    port,
    cwd: workspace,
    env: hostEnvironment({
      env: process.env,
      dataDir,
      primaryRuntime: primaryRuntimeDir(appDir),
      python: existsSync(join(python, 'python.exe')) ? python : undefined,
      pnpmShimDir: existsSync(join(pnpmShims, 'pnpm.cmd')) ? pnpmShims : undefined,
      nodeBinDir: existsSync(join(nodeBin, 'node.exe')) ? nodeBin : undefined,
      pwsh: existsSync(join(pwsh, 'pwsh.exe')) ? pwsh : undefined,
      preWindows8,
    }),
    onFailure: showError,
    output: hostLog(logFile),
  })
  const { url } = await host.start()
  origin = new URL(url).origin
  launchUrl = url
  tokenSpent = false
  hostReady = false
}

async function start() {
  if (starting !== undefined) return starting
  starting = (async () => {
    try {
      await startHost()
      if (mainWindow !== undefined && !mainWindow.isDestroyed()) await connect(mainWindow)
    } catch (error) {
      showError(error)
    } finally {
      starting = undefined
    }
  })()
  return starting
}

async function restart() {
  await host?.stop()
  host = undefined
  origin = undefined
  launchUrl = undefined
  tokenSpent = false
  hostReady = false
  // The pet window loads a Host page: it goes away with the old Host and comes back with the new one.
  companion?.destroy()
  if (mainWindow !== undefined && !mainWindow.isDestroyed()) await mainWindow.loadFile(bootPage)
  await start()
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '重新启动 DSH', click: () => { void restart() } },
        { type: 'separator' },
        { label: '打开数据目录', click: () => { void shell.openPath(join(app.getPath('userData'), 'data')) } },
        { label: '打开日志目录', click: () => { void shell.openPath(join(app.getPath('userData'), 'logs')) } },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// The single-instance lock lives inside the user-data directory. On some hosts (security software
// that blocks unsigned programs from writing under %APPDATA%) that directory can't be written at
// all, so requestSingleInstanceLock() returns false and the app would otherwise quit silently with
// no window. Only treat "false" as a real second instance when the user-data dir is writable.
function userDataWritable() {
  try {
    const dir = app.getPath('userData')
    mkdirSync(dir, { recursive: true })
    const probe = join(dir, `.${APP_NAME}-write-test`)
    writeFileSync(probe, 'x')
    rmSync(probe, { force: true })
    return true
  } catch {
    return false
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock && userDataWritable()) {
  app.quit()
} else {
  if (!gotSingleInstanceLock) {
    writeError(new Error(`${APP_NAME}: 用户数据目录不可写（可能被安全软件拦截），单实例锁不可用，继续启动。`))
  }
  app.on('second-instance', () => {
    if (mainWindow === undefined || mainWindow.isDestroyed()) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    // A window in the tray is hidden, and focus() on a hidden window shows nothing.
    if (!mainWindow.isVisible()) mainWindow.show()
    mainWindow.focus()
    // Windows may refuse the foreground to a process the user did not just click into; the taskbar
    // button then flashes, so a window that opened behind others is at least noticeable.
    mainWindow.flashFrame(true)
    mainHidden = false
    refreshTray()
  })

  app.whenReady().then(async () => {
    buildMenu()
    ipcMain.handle('boot-retry', () => restart())
    ipcMain.handle('open-path', (_event, what) => {
      const target = what === 'logs' ? join(app.getPath('userData'), 'logs') : join(app.getPath('userData'), 'data')
      return shell.openPath(target)
    })
    // The DSH page tells us whether it currently renders light or dark, so the Windows caption
    // buttons (drawn over the page) keep a readable symbol colour.
    ipcMain.handle('titlebar:set-theme', (event, isDark) => {
      if (process.platform !== 'win32') return
      if (
        mainWindow === undefined
        || mainWindow.isDestroyed()
        || event.sender !== mainWindow.webContents
        || event.senderFrame !== mainWindow.webContents.mainFrame
      ) return
      mainWindow.setTitleBarOverlay(titleBarOverlay(isDark === true))
    })

    // Without a display-media handler the page's own getDisplayMedia throws NotSupportedError,
    // which is exactly what made the companion's screenshot button do nothing in this shell.
    registerDisplayMediaHandler(session.defaultSession)
    companion = new CompanionWindow({
      preload: join(SOURCE_DIR, 'preload.cjs'),
      positionFile: join(app.getPath('userData'), 'companion-window.json'),
    })
    companion.onOpenMain(() => { focusMainWindow() })
    // Quiet mode owns the tray icon: the page says when it starts and ends. The answer says
    // whether the icon exists, because a pet hidden without one would have no way back.
    companion.onSnoozedChange(() => {
      refreshTray()
      return tray !== undefined
    })

    mainWindow = createWindow()
    // Closing the DSH window closes the pet with it: this shell is one app, not a tray resident.
    mainWindow.on('closed', () => { companion?.destroy() })
    await mainWindow.loadFile(bootPage)
    await start()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length > 0) return
      mainWindow = createWindow()
      void (async () => {
        await mainWindow.loadFile(bootPage)
        await connect(mainWindow)
      })()
    })
  })

  app.on('window-all-closed', () => { app.quit() })
  // The Host keeps DSH's data open: it is asked to shut down before the app leaves.
  // This flag is about the Host shutdown being under way; whether the *user* is leaving is
  // `quitRequested`, which the close handler reads before it asks anything.
  let stoppingHost = false
  app.on('before-quit', (event) => {
    quitRequested = true
    if (tray !== undefined) {
      tray.destroy()
      tray = undefined
    }
    if (stoppingHost) return
    if (host === undefined) {
      companion?.destroy()
      return
    }
    event.preventDefault()
    stoppingHost = true
    companion?.destroy()
    void host.stop().finally(() => { app.exit(0) })
  })
}
