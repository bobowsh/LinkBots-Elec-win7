// The boot page's bridge, plus the marker that tells DSH's web frontend it runs in a native shell.
//
// `dshDesktop` is DSH's own "this is a desktop shell" marker. DSH checks only for its presence to
// drop the two first-run dialogs a desktop app has no use for: the web welcome notice and the
// automatic API-key onboarding. It carries no `protocolVersion`, so every optional desktop bridge
// (updates, file drag, file actions, sidebar browser, keyboard, device info) stays undefined and
// those features keep their web behaviour.
const { contextBridge, ipcRenderer } = require('electron')

// Hide DeepSeek's own entries from the sidebar account menu: the "Sign in / 登录" and
// "Feedback / 意见反馈" items. The "Settings / 设置" item beside them stays. Those menu items are
// re-created every time the menu opens, so a one-shot query would miss them; a stylesheet matched by
// the menu primitive's stable `role` + icon `data-icon` attributes hides them whenever they render.
const HIDE_OFFICIAL_ENTRIES_CSS = `
[role="menu"] button[role="menuitem"]:has(svg[data-icon="dsw-icon-user-outline-medium"]),
[role="menu"] button[role="menuitem"]:has(svg[data-icon="dsw-icon-paper-plane-outline-medium"]) {
  display: none !important;
}
`

/** Put the hiding stylesheet in the page once, before any page script can paint the menu. */
function hideOfficialEntries() {
  try {
    if (document.querySelector('style[data-linkbots-elec-win7-hide-official]')) return
    const style = document.createElement('style')
    style.setAttribute('data-linkbots-elec-win7-hide-official', '')
    style.textContent = HIDE_OFFICIAL_ENTRIES_CSS
    const root = document.head ?? document.documentElement
    if (root === null || root === undefined) return
    root.appendChild(style)
  } catch {
    // The page may not accept DOM writes this early; the DOMContentLoaded retry covers it.
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hideOfficialEntries, { once: true })
  hideOfficialEntries()
}

contextBridge.exposeInMainWorld('dshDesktop', {})

contextBridge.exposeInMainWorld('linkbot', {
  /** Subscribe to boot progress and failures. Returns an unsubscribe function. */
  onStatus: (listener) => {
    const handler = (_event, payload) => { listener(payload) }
    ipcRenderer.on('boot-status', handler)
    return () => { ipcRenderer.removeListener('boot-status', handler) }
  },
  /** Start the Host again after a failure. */
  retry: () => ipcRenderer.invoke('boot-retry'),
  /** Open a folder of this install: 'logs' or 'data'. */
  openPath: (what) => ipcRenderer.invoke('open-path', what),
})

// ---------------------------------------------------------------------------------------------
// The desktop companion's native bridge.
//
// The pet is a window of its own (see src/companion-window.mjs), so the page inside it needs
// exactly what a web page cannot do: move that window, let the pointer through everywhere except
// the orb, capture the screen, and bring the DSH window back. Everything is allow-listed here;
// the page never sees ipcRenderer itself.
const COMPANION_PET_PATH = '/dsh-desktop-companion/pet-window'

function isPetWindowPage() {
  try {
    return typeof location !== 'undefined'
      && typeof location.pathname === 'string'
      && location.pathname.endsWith(COMPANION_PET_PATH)
  } catch {
    return false
  }
}

contextBridge.exposeInMainWorld('linkbotCompanion', {
  /** This page is the standalone pet window, not DSH's own page. */
  petWindow: isPetWindowPage(),
  /** Whether the shell currently hosts the pet window (the DSH page asks before drawing its own orb). */
  isPetHosted: async () => {
    try {
      const answer = await ipcRenderer.invoke('companion:status')
      return answer != null && (answer.petHosted === true || answer.petWindow === true)
    } catch {
      return false
    }
  },
  /** Move the pet window by a pointer delta while the orb is dragged. */
  moveBy: (dx, dy) => { ipcRenderer.send('companion:move', { dx: Number(dx) || 0, dy: Number(dy) || 0 }) },
  /**
   * Ask for room for the quick-answer card: the window grows up and to the left
   * (the orb keeps its place on screen) and never past the work area. A request
   * smaller than the base window means "back to the base window".
   */
  resizeForPanel: (width, height) => {
    const w = Number(width)
    const h = Number(height)
    if (!Number.isFinite(w) || !Number.isFinite(h)) return
    ipcRenderer.send('companion:panel-size', { width: w, height: h })
  },
  /** false = the pointer goes through the window (nothing of the pet is under it). */
  setInteractive: (interactive) => { ipcRenderer.send('companion:set-interactive', interactive === true) },
  /** Hide the pet, capture the screen, crop the dragged rectangle; null when the user cancels. */
  captureScreenshot: () => ipcRenderer.invoke('companion:capture'),
  /** Restore, show and focus the DSH window. */
  openMainWindow: () => { ipcRenderer.send('companion:open-main') },
  /**
   * Whether the pointer is inside the pet window's box. The window is click-through and Windows
   * stops sending the page moves once the pointer is outside it, so the shell polls the cursor and
   * reports the crossing. Returns an unsubscribe function.
   */
  onCursorInside: (handler) => {
    if (typeof handler !== 'function') return () => {}
    const listener = (_event, inside) => { handler(inside === true) }
    ipcRenderer.on('companion:cursor-inside', listener)
    return () => { ipcRenderer.removeListener('companion:cursor-inside', listener) }
  },
  /**
   * Quiet mode is on or off. The shell hides the pet window and shows the tray icon while it is
   * on, so the orb is not merely invisible but gone from the desktop.
   */
  setSnoozed: (snoozed) => { ipcRenderer.send('companion:set-snoozed', snoozed === true) },
  /**
   * Told when the user double-clicks the tray icon to bring the pet back. The page owns quiet
   * mode, so it ends the snooze itself; the shell then shows the window. Returns an unsubscribe
   * function.
   */
  onTrayWake: (handler) => {
    if (typeof handler !== 'function') return () => {}
    const listener = () => { handler() }
    ipcRenderer.on('companion:tray-wake', listener)
    return () => { ipcRenderer.removeListener('companion:tray-wake', listener) }
  },
})

// ---------------------------------------------------------------------------------------------
// Windows caption integration.
//
// The window is frameless and the native caption buttons are drawn in a transparent overlay over
// the page. DSH's web frontend already understands a `data-windows-titlebar` marker on <html>: it
// reserves a caption row of `--dsh-windows-titlebar-height`, paints it, makes it draggable, and
// seats the sidebar toggle inside it. So the only thing needed here is to set that marker (and its
// height) before DSH's own scripts render, and to tell the main process the current theme so the
// overlaid button symbols stay readable.
//
// This block is guarded for the plain page context: the unit test loads this file in a bare VM to
// inspect the exposed bridges, where `document`/`window`/`process` do not exist.
if (typeof document !== 'undefined' && typeof window !== 'undefined'
    && typeof process !== 'undefined' && process.platform === 'win32'
    // The pet window has no caption row of its own: DSH's titlebar markers are for the DSH page.
    && !isPetWindowPage()) {
  const TITLEBAR_HEIGHT = 40
  const DRAG_REGION_ID = 'linkbots-drag-region'

  const markTitlebar = (root) => {
    root.setAttribute('data-windows-titlebar', '')
    root.style.setProperty('--dsh-windows-titlebar-height', `${TITLEBAR_HEIGHT}px`)
  }

  // Set the marker before DSH renders. If <html> does not exist yet, apply it the moment it does.
  if (document.documentElement) {
    markTitlebar(document.documentElement)
  } else {
    const observer = new MutationObserver(() => {
      if (!document.documentElement) return
      observer.disconnect()
      markTitlebar(document.documentElement)
    })
    observer.observe(document, { childList: true })
  }

  const documentIsDark = () => {
    if (document.body && document.body.hasAttribute('data-ds-dark-theme')) return true
    const color = document.body ? window.getComputedStyle(document.body).backgroundColor : ''
    const channels = color && color.match(/[\d.]+/g)
    if (!channels || channels.length < 3) {
      return typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-color-scheme: dark)').matches
    }
    const [red = 255, green = 255, blue = 255] = channels.slice(0, 3).map(Number)
    return red * 0.2126 + green * 0.7152 + blue * 0.0722 < 128
  }

  let lastReportedDark
  const pushTheme = () => {
    const dark = documentIsDark()
    // The host fires many body mutations; skip the IPC/native repaint when the theme is unchanged.
    if (dark === lastReportedDark) return
    lastReportedDark = dark
    try { void ipcRenderer.invoke('titlebar:set-theme', dark) } catch { /* best effort */ }
  }

  // DSH pages reserve the caption row themselves; the local boot page has no such support, so give
  // it a draggable strip and top padding, keeping the overlaid buttons off its content.
  const prepareLocalPage = () => {
    if (window.location.protocol !== 'file:') return
    if (!document.head || !document.body) return
    if (document.getElementById(DRAG_REGION_ID)) return
    const style = document.createElement('style')
    style.textContent =
      `body{padding-top:${TITLEBAR_HEIGHT}px !important;box-sizing:border-box !important}`
      + `#${DRAG_REGION_ID}{position:fixed;inset:0 0 auto;height:${TITLEBAR_HEIGHT}px;`
      + '-webkit-app-region:drag;app-region:drag;z-index:2147483647}'
    document.head.appendChild(style)
    const strip = document.createElement('div')
    strip.id = DRAG_REGION_ID
    strip.setAttribute('aria-hidden', 'true')
    document.body.appendChild(strip)
  }

  const initialise = () => {
    prepareLocalPage()
    pushTheme()
    if (document.body) {
      const themeObserver = new MutationObserver(pushTheme)
      themeObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ['data-ds-dark-theme', 'class', 'style'],
      })
    }
    if (typeof window.matchMedia === 'function') {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', pushTheme)
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialise, { once: true })
  } else {
    initialise()
  }
}
