// The desktop companion's native window, and the screen capture behind its
// screenshot action.
//
// Why a window of its own: DSH's web interface lives in one BrowserWindow, so a
// pet drawn inside that page disappears the moment the user minimizes it. A
// separate frameless, transparent, always-on-top window keeps the pet on the
// desktop with DSH minimized. The page it shows is the companion plugin's own
// (/dsh-desktop-companion/pet-window), so the orb, the hover launcher, the quick
// answer panel and the orb's menu are the same interface DSH shows in its
// overlay; the shell adds only what a web page cannot do: moving the window,
// letting pointer input through, and capturing the screen.
//
// Screenshot follows LobsterAI's original flow (E:\dsbot-work\LobsterAI
// src/main/desktopCompanion/companionScreenshot.ts): hide the pet window,
// capture the whole screen with desktopCapturer at full resolution, show a
// full-screen selection window, crop what the user dragged, and give the image
// back to the page. Escape or a click without a drag cancels.
import { BrowserWindow, desktopCapturer, ipcMain, screen, session, shell } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeError } from './console.mjs'
import {
  clampWindowBounds,
  cropRectForSelection,
  cursorInsideBounds,
  grownWindowBounds,
  petWindowBounds,
  selectionRect,
} from './companion-screenshot.mjs'
import { PET_LOAD_STABLE_MS, petLoadFailure } from './companion-lifecycle.mjs'
import {
  COMPANION_IPC as IPC,
  PET_PAGE_PATH,
  PET_WINDOW_SIZE,
  SELECTION_PAGE,
  SELECTION_PRELOAD,
  petWindowOptions,
  selectionWindowOptions,
} from './companion-options.mjs'

/** Let the pet leave the screen before it is captured, as the original does. */
const HIDE_BEFORE_CAPTURE_MS = 220

/** How often the shell asks Windows where the pointer is, for the launcher's leave rule. */
const CURSOR_POLL_MS = 100

/** How long the page gets to answer a tray wake before the shell ends quiet mode itself. */
const WAKE_FALLBACK_MS = 1500

const delay = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

/**
 * A link inside the pet page must never open anything in this shell.
 *
 * The pet window is frameless, transparent, always-on-top, skipped in the
 * taskbar, and carries the `linkbotCompanion` preload. A window it opens would
 * inherit all of that and look like a stray desktop surface. Electron's default
 * is to open it, so every window-open request is denied and http(s) links go to
 * the user's browser instead; navigating the pet page away from its own origin
 * is refused the same way.
 *
 * Exported so a test can drive it with a stand-in for `webContents`.
 */
export function guardPetWindowLinks(webContents, origin, openExternal) {
  // `origin` may be a getter: the window is reused when the Host moves, and the
  // guard then has to compare against the new address rather than the old one.
  const originOf = typeof origin === 'function' ? origin : () => origin
  const openInBrowser = (url) => {
    if (!URL.canParse(url)) return
    if (!/^https?:$/u.test(new URL(url).protocol)) return
    try {
      const opening = openExternal(url)
      // shell.openExternal answers with a Promise: a rejection must be logged too,
      // or it becomes an unhandled rejection nobody sees.
      if (opening !== null && typeof opening === 'object' && typeof opening.catch === 'function') {
        opening.catch((error) => { writeError(error) })
      }
    } catch (error) {
      writeError(error)
    }
  }
  webContents.on('will-navigate', (event, url) => {
    if (URL.canParse(url) && new URL(url).origin === originOf()) return
    event.preventDefault()
    openInBrowser(url)
  })
  webContents.setWindowOpenHandler(({ url }) => {
    openInBrowser(url)
    return { action: 'deny' }
  })
}

/**
 * Electron refuses `getDisplayMedia` outright ("NotSupportedError") unless the
 * session has a display-media handler. The page is what DSH's own screenshot
 * fallback uses, so register it for the session every window shares.
 */
export function registerDisplayMediaHandler(target = session.defaultSession) {
  target.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] })
      const primary = sources[0]
      callback(primary === undefined ? {} : { video: primary })
    } catch (error) {
      writeError(error)
      callback({})
    }
  }, { useSystemPicker: false })
}

/**
 * The pet window, its IPC, and the screenshot round trip.
 *
 * The window is created once the Host is up (it loads a Host page), survives
 * minimizing the DSH window, and is destroyed when the app leaves or the DSH
 * window closes.
 */
export class CompanionWindow {
  #window = null
  #preload
  #positionFile
  #openMain = () => {}
  #onSnoozedChange = () => {}
  #snoozed = false
  #wakeFallback = null
  #destroying = false
  #capturing = false
  #registered = false
  #cursorTimer = null
  #cursorInside = true
  #origin
  #attempt = 0
  #retryTimer = null
  #settleTimer = null

  constructor({ preload, positionFile }) {
    this.#preload = preload
    this.#positionFile = positionFile
  }

  /** The live BrowserWindow, or null. */
  get window() {
    return this.#window === null || this.#window.isDestroyed() ? null : this.#window
  }

  /** Whether the pet window exists right now; the DSH page hides its own orb then. */
  get isHosted() {
    return this.window !== null
  }

  /** What the DSH page does when the user asks to open it from the pet's launcher. */
  onOpenMain(handler) {
    this.#openMain = handler
  }

  /**
   * Whether the orb is in quiet mode.
   *
   * The page owns that state (it lives in the page's localStorage); the shell only learns it
   * through `companion:set-snoozed` and keeps the window off the desktop while it is true.
   */
  get isSnoozed() {
    return this.#snoozed
  }

  /**
   * Told whenever quiet mode starts or stops, so the shell can show or drop the tray icon.
   *
   * The answer says whether the icon is there: returning `false` keeps the pet window on screen
   * when it cannot be reached back from the notification area.
   */
  onSnoozedChange(handler) {
    this.#onSnoozedChange = handler
  }

  /**
   * Show the pet window at the Host origin. Safe to call again after a Host
   * restart: an existing window is pointed at the new address.
   */
  async show(origin) {
    if (origin === undefined || origin === '') return
    this.#stopRetry()
    this.#stopSettle()
    this.#origin = origin
    const url = `${origin}${PET_PAGE_PATH}`
    this.registerIpc()
    const existing = this.window
    if (existing !== null) {
      try {
        if (existing.webContents.getURL() !== url) await existing.loadURL(url)
        // A page that comes back after a Host restart reports quiet mode again; until it does,
        // the state the shell already knows is what keeps the window off the desktop.
        if (this.#snoozed) {
          existing.hide()
          this.#stopTrackingCursor()
        } else {
          if (!existing.isVisible()) existing.showInactive()
          this.#trackCursor()
          this.#settle(existing)
        }
      } catch (error) {
        this.#failShow(existing, url, error)
      }
      return
    }
    const bounds = this.#restoreBounds()
    const win = new BrowserWindow(petWindowOptions({ preload: this.#preload, bounds }))
    this.#window = win
    this.#attempt += 1
    // A quick answer may contain links: they open in the user's browser, and the
    // pet page never gets a window of its own (it would inherit the preload).
    guardPetWindowLinks(win.webContents, () => this.#origin, (target) => shell.openExternal(target))
    // Above ordinary windows even when another app goes full screen.
    win.setAlwaysOnTop(true, 'floating')
    win.setVisibleOnAllWorkspaces(true)
    win.on('closed', () => {
      this.#stopTrackingCursor()
      if (this.#window === win) this.#window = null
    })
    win.webContents.on('did-finish-load', () => {
      // The page starts click-through: only the orb and the cards take the pointer.
      win.setIgnoreMouseEvents(true, { forward: true })
      this.#rememberPosition(win)
    })
    win.webContents.on('did-fail-load', (_event, code, description) => {
      writeError(new Error(`桌宠页面加载失败（${code} ${description}）：${url}`))
    })
    // A renderer that dies leaves a window that exists, shows nothing, and still reports itself as
    // hosted: DSH's page would hide its own orb and the pet would be gone from both places.
    win.webContents.on('render-process-gone', (_event, details) => {
      // A window this shell already replaced or dropped is not a failure of the current one.
      if (this.#window !== win) return
      this.#stopTrackingCursor()
      this.#failShow(win, url, new Error(`桌宠页面渲染进程异常退出（${details.reason} ${details.exitCode}）：${url}`))
    })
    try {
      await win.loadURL(url)
      if (win.isDestroyed()) return
      this.#rememberPosition(win)
      if (this.#snoozed) {
        win.hide()
      } else {
        win.showInactive()
        this.#trackCursor()
        this.#settle(win)
      }
    } catch (error) {
      this.#failShow(win, url, error)
    }
  }

  /**
   * The page of a pet window never arrived, or its renderer died: drop the window so `isHosted`
   * turns false and DSH's page draws its own orb again, and rebuild once after a pause.
   * @param {BrowserWindow} win
   * @param {string} url
   * @param {unknown} error
   */
  #failShow(win, url, error) {
    writeError(error instanceof Error ? error : new Error(String(error)))
    // Only a window the shell still owns may ask for a rebuild: a load that was in flight when the
    // window was destroyed (app leaving, Host restart) must not bring a new pet window into being.
    const owned = this.#window === win
    if (owned) {
      this.#window = null
      this.#stopSettle()
    }
    if (!win.isDestroyed()) win.destroy()
    // A load that belonged to a window the shell has already replaced says nothing about the
    // window it has now: dropping quiet mode here would take the tray icon away while the pet
    // stays hidden behind it, with no page left that would report the state again.
    if (!owned) return
    if (this.#origin === undefined) {
      this.#dropSnooze()
      return
    }
    const plan = petLoadFailure({ attempt: this.#attempt })
    // A retry is coming: the pet is gone for a moment, not for good, so quiet mode (and the tray
    // icon that stands for it) waits for the rebuilt page instead of flashing the orb back.
    if (!plan.retry) {
      this.#dropSnooze()
      return
    }
    writeError(new Error(`桌宠窗口 ${Math.round(plan.retryDelayMs / 1000)} 秒后重建：${url}`))
    this.#stopRetry()
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null
      void this.show(this.#origin).catch((failure) => { writeError(failure) })
    }, plan.retryDelayMs)
  }

  /**
   * Stop counting failures once the window has kept working for a while. A page that loads and then
   * crashes a second later is still a failure of the same attempt; one that worked for a minute has
   * earned the next failure its own retry.
   * @param {BrowserWindow} win
   */
  #settle(win) {
    this.#stopSettle()
    this.#settleTimer = setTimeout(() => {
      this.#settleTimer = null
      if (this.#window === win) this.#attempt = 0
    }, PET_LOAD_STABLE_MS)
    // A pending "it worked" note is not a reason to keep the process alive.
    this.#settleTimer.unref?.()
  }

  #stopSettle() {
    if (this.#settleTimer === null) return
    clearTimeout(this.#settleTimer)
    this.#settleTimer = null
  }

  /** Cancel the pending rebuild; a later show() (Host restart) starts over. */
  #stopRetry() {
    if (this.#retryTimer === null) return
    clearTimeout(this.#retryTimer)
    this.#retryTimer = null
  }

  hide() {
    this.#stopTrackingCursor()
    const win = this.window
    if (win !== null) win.hide()
  }

  /**
   * Record quiet mode and keep the window in step.
   *
   * Quiet mode hides the window rather than only stopping the page's drawing: a window that
   * paints nothing still owns a slice of the desktop and still takes the pointer, and the point
   * of the tray icon is that the pet is not there at all.
   */
  #applySnoozed(value) {
    const next = value === true
    if (next === this.#snoozed) return
    this.#stopWakeFallback()
    this.#snoozed = next
    const win = this.window
    // The shell answers with whether the tray icon exists. Hiding the pet without one would leave
    // the user no way back, so it stays where it is (drawing nothing, as quiet mode always did)
    // instead of disappearing into an icon that is not there.
    const shellCanTakeIt = this.#onSnoozedChange() !== false
    if (win === null || win.isDestroyed()) return
    if (next) {
      if (shellCanTakeIt) this.hide()
      return
    }
    win.showInactive()
    this.#trackCursor()
    this.#settle(win)
  }

  /**
   * Quiet mode outlives a window on purpose: the state lives in the page's localStorage, so a pet
   * window rebuilt after a Host restart — or dropped on the way out of the app — reports it again
   * the moment it loads. Forgetting it here would put the orb back for a moment, then take it
   * away again when the new page spoke up.
   *
   * The places that call this are the ones where the pet is really gone: its page never arrived
   * and no rebuild is coming, or its renderer died for good.
   */
  #dropSnooze() {
    if (!this.#snoozed) return
    this.#stopWakeFallback()
    this.#snoozed = false
    this.#onSnoozedChange()
  }

  /**
   * Ask the page to come back from quiet mode, as a tray double click does.
   *
   * The page owns that state (it lives in the page's localStorage), so the page ends the snooze
   * — state, timer and stored record — and this only says "the user wants you back". Without a
   * live page there is nothing to wake; the caller restores the DSH window instead.
   */
  wakeFromTray() {
    const win = this.window
    if (win === null || win.webContents.isDestroyed()) return false
    win.webContents.send(IPC.TrayWake)
    // A page that cannot answer — an older plugin without `onTrayWake`, a renderer that has not
    // been noticed as dead yet — must not leave a tray icon that does nothing when it is clicked.
    // The state lives in the page, but a window the shell can show is worth more than a stuck
    // icon, and the page reports its own state again the next time it renders.
    this.#stopWakeFallback()
    this.#wakeFallback = setTimeout(() => {
      this.#wakeFallback = null
      if (this.#snoozed) this.#applySnoozed(false)
    }, WAKE_FALLBACK_MS)
    this.#wakeFallback.unref?.()
    return true
  }

  #stopWakeFallback() {
    if (this.#wakeFallback === null) return
    clearTimeout(this.#wakeFallback)
    this.#wakeFallback = null
  }

  destroy() {
    this.#destroying = true
    this.#stopWakeFallback()
    this.#stopRetry()
    this.#stopSettle()
    this.#attempt = 0
    this.#stopTrackingCursor()
    const win = this.window
    this.#window = null
    if (win !== null) win.destroy()
    this.#destroying = false
  }

  /**
   * Tell the page when the pointer leaves the pet window and when it comes back.
   *
   * The window is click-through, and Windows stops sending the page moves once the
   * pointer is outside it, so a page inside one window cannot see that the pointer
   * left: its last known position keeps saying "still on the orb" and the hover
   * launcher would stay open. LobsterAI polls the cursor in its main process for the
   * same reason; the shell does too.
   */
  #trackCursor() {
    this.#stopTrackingCursor()
    this.#cursorInside = true
    this.#cursorTimer = setInterval(() => {
      const win = this.window
      if (win === null || !win.isVisible()) return
      const inside = cursorInsideBounds(win.getBounds(), screen.getCursorScreenPoint())
      if (inside === this.#cursorInside) return
      this.#cursorInside = inside
      if (!win.webContents.isDestroyed()) win.webContents.send(IPC.CursorInside, inside)
    }, CURSOR_POLL_MS)
  }

  #stopTrackingCursor() {
    if (this.#cursorTimer === null) return
    clearInterval(this.#cursorTimer)
    this.#cursorTimer = null
  }

  /**
   * Capture the screen and return what the user selected, as a JPEG data URL.
   * `null` means the user canceled, which is not an error.
   */
  async captureScreenshot() {
    if (this.#capturing) return null
    this.#capturing = true
    const pet = this.window
    const wasVisible = pet !== null && pet.isVisible()
    if (pet !== null) pet.hide()
    try {
      await delay(HIDE_BEFORE_CAPTURE_MS)
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      const image = await captureDisplay(display)
      if (image === null) return null
      const region = await this.#selectRegion(display, image)
      if (region === null) return null
      // The page draws the frame at its own size and reports the drag in those
      // coordinates, so the crop is mapped through the window, not the display.
      const crop = cropRectForSelection(region.selection, region.view, image.getSize())
      if (crop === null) return null
      const cropped = image.crop(crop)
      const dataUrl = cropped.toDataURL()
      if (!dataUrl || !dataUrl.startsWith('data:image/')) return null
      return { dataUrl, width: crop.width, height: crop.height }
    } catch (error) {
      writeError(error)
      return null
    } finally {
      this.#capturing = false
      if (pet !== null && !pet.isDestroyed() && wasVisible) pet.showInactive()
    }
  }

  /** The full-screen drag window; resolves the dragged rectangle or null. */
  async #selectRegion(display, image) {
    const win = new BrowserWindow(selectionWindowOptions({
      bounds: display.bounds,
      preload: join(dirname(this.#preload), SELECTION_PRELOAD),
    }))
    win.setAlwaysOnTop(true, 'screen-saver')
    // Windows clamps a new window to the work area, so a display with a taskbar
    // would lose its bottom strip: the frame is stretched into a shorter page and
    // the area under the taskbar can never be picked. A window of its own may
    // cover the whole display, so set the box again once it exists.
    win.setBounds(display.bounds)
    const view = () => {
      if (win.isDestroyed()) return { width: display.size.width, height: display.size.height }
      const [width, height] = win.getContentSize()
      return { width, height }
    }
    const result = new Promise((resolve) => {
      let settled = false
      const finish = (value) => {
        if (settled) return
        settled = true
        resolve(value === null ? null : { selection: value, view: view() })
      }
      const handler = (event, value) => {
        if (event.sender !== win.webContents) return
        if (value === null || value === undefined) {
          finish(null)
          return
        }
        const rect = typeof value === 'object'
          ? selectionRect(
            { x: Number(value.x), y: Number(value.y) },
            { x: Number(value.x) + Number(value.width), y: Number(value.y) + Number(value.height) },
          )
          : null
        finish(rect)
      }
      win.webContents.once('did-finish-load', () => {
        const page = view()
        win.webContents.send(IPC.SelectionFrame, {
          dataUrl: image.toDataURL(),
          width: page.width,
          height: page.height,
        })
      })
      ipcMain.on(IPC.SelectionDone, handler)
      const cleanup = () => { ipcMain.removeListener(IPC.SelectionDone, handler) }
      win.once('closed', () => { cleanup(); finish(null) })
      this.#selectionCleanup = () => { cleanup(); finish(null) }
    })
    try {
      await win.loadFile(join(dirname(this.#preload), SELECTION_PAGE))
      win.show()
      win.focus()
      return await result
    } finally {
      const cleanup = this.#selectionCleanup
      this.#selectionCleanup = null
      cleanup?.()
      if (!win.isDestroyed()) win.destroy()
    }
  }

  #selectionCleanup = null

  /** IPC for the pet page and the DSH page, registered once per process. */
  registerIpc() {
    if (this.#registered) return
    this.#registered = true
    const fromCompanion = (event) => {
      const win = this.window
      return win !== null && event.sender === win.webContents
    }
    ipcMain.handle(IPC.Status, () => ({ petHosted: this.isHosted, petWindow: this.isHosted }))
    ipcMain.handle(IPC.Capture, async (event) => {
      if (!fromCompanion(event)) return null
      return this.captureScreenshot()
    })
    ipcMain.on(IPC.Move, (event, value) => {
      if (!fromCompanion(event) || !value || typeof value !== 'object') return
      const win = this.window
      if (win === null) return
      const dx = Number(value.dx) || 0
      const dy = Number(value.dy) || 0
      const [x, y] = win.getPosition()
      const workArea = screen.getDisplayMatching(win.getBounds()).workArea
      const next = clampWindowBounds({ x: x + Math.round(dx), y: y + Math.round(dy), width: win.getBounds().width, height: win.getBounds().height }, workArea)
      win.setPosition(next.x, next.y)
    })
    ipcMain.on(IPC.Interactive, (event, interactive) => {
      if (!fromCompanion(event)) return
      const win = this.window
      if (win === null) return
      win.setIgnoreMouseEvents(interactive !== true, { forward: true })
    })
    ipcMain.on(IPC.PanelSize, (event, value) => {
      if (!fromCompanion(event) || !value || typeof value !== 'object') return
      this.resizeForPanel(Number(value.width), Number(value.height))
    })
    ipcMain.on(IPC.OpenMain, (event) => {
      if (!fromCompanion(event)) return
      this.#openMain()
    })
    // Quiet mode only goes one way from here: the page says whether the orb is hidden, and the
    // shell answers with the window and the tray icon. The page never asks for either directly.
    ipcMain.on(IPC.Snoozed, (event, snoozed) => {
      if (!fromCompanion(event)) return
      this.#applySnoozed(snoozed)
    })
  }

  /**
   * Make room for the quick-answer card.
   *
   * The card is a layer inside this window, so a card dragged bigger than the
   * window needs the OS window to grow. The window's bottom-right corner is kept
   * where it is (that is where the orb is), the size is capped by the work area,
   * and a request below the base size — which is what closing the card sends —
   * gives the base size back. Numbers that are not sizes are ignored.
   *
   * @param {number} width wanted window width in DIP
   * @param {number} height wanted window height in DIP
   * @returns {boolean} whether the window was resized
   */
  resizeForPanel(width, height) {
    const win = this.window
    if (win === null) return false
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) return false
    const workArea = screen.getDisplayMatching(win.getBounds()).workArea
    const wanted = {
      width: Math.max(width, PET_WINDOW_SIZE.width),
      height: Math.max(height, PET_WINDOW_SIZE.height),
    }
    const bounds = win.getBounds()
    const next = grownWindowBounds(bounds, workArea, wanted)
    if (next.width === bounds.width && next.height === bounds.height
      && next.x === bounds.x && next.y === bounds.y) {
      return true
    }
    win.setBounds(next)
    this.#rememberBounds(win)
    return true
  }

  #restoreBounds() {
    const primary = screen.getPrimaryDisplay()
    const fallback = petWindowBounds(primary.workArea, PET_WINDOW_SIZE)
    try {
      if (!existsSync(this.#positionFile)) return fallback
      const stored = JSON.parse(readFileSync(this.#positionFile, 'utf8'))
      if (![stored?.x, stored?.y].every(Number.isFinite)) return fallback
      // The app starts at the base window even when it was left in the middle of a
      // bigger card: an idle pet should not own a big empty window. The remembered
      // box still says where the pet was, so keep that box's bottom-right corner —
      // where the orb sits — and put the base window there.
      const width = Number.isFinite(stored?.width) ? stored.width : fallback.width
      const height = Number.isFinite(stored?.height) ? stored.height : fallback.height
      const right = stored.x + Math.max(width, fallback.width)
      const bottom = stored.y + Math.max(height, fallback.height)
      return clampWindowBounds(
        { x: right - fallback.width, y: bottom - fallback.height, width: fallback.width, height: fallback.height },
        primary.workArea,
      )
    } catch (error) {
      writeError(error)
      return fallback
    }
  }

  /**
   * Write the window's box: where the pet is, and how big the window was.
   *
   * The size is not restored as-is — the app starts at the base window — but the
   * box is what tells the next start which corner the orb was sitting on.
   */
  #rememberBounds(win) {
    if (win.isDestroyed()) return
    try {
      const bounds = win.getBounds()
      writeFileSync(this.#positionFile, `${JSON.stringify({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
      })}\n`, 'utf8')
    } catch (error) {
      writeError(error)
    }
  }

  #rememberPosition(win) {
    const remember = () => { this.#rememberBounds(win) }
    win.on('moved', remember)
    // No 'resized' listener: the window is not user-resizable, so the only size
    // changes are the ones resizeForPanel() makes, and it saves the box itself.
    win.on('closed', remember)
  }
}

/** One display's screen at full device resolution, or null. */
async function captureDisplay(display) {
  const width = Math.max(1, Math.round(display.size.width * display.scaleFactor))
  const height = Math.max(1, Math.round(display.size.height * display.scaleFactor))
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } })
  if (sources.length === 0) return null
  const match = sources.find((source) => String(source.display_id) === String(display.id)) ?? sources[0]
  const image = match.thumbnail
  if (image.isEmpty()) return null
  return image
}

export { IPC as CompanionIpc, PET_WINDOW_SIZE }
