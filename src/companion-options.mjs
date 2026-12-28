// Pure descriptions of the pet window: its size, its BrowserWindow options and
// the page/preload names it uses. Kept apart from companion-window.mjs so the
// unit tests can check them without Electron.

/** The companion plugin's own page, served by the DSH Host. */
export const PET_PAGE_PATH = '/dsh-desktop-companion/pet-window'

/** The selection window's own document; it is local, so it works before the Host is up. */
export const SELECTION_PAGE = 'companion-selection.html'

/** Its preload: the only Electron surface that page gets. */
export const SELECTION_PRELOAD = 'companion-selection-preload.cjs'

/** A pet window that is this big keeps its cards on screen above the orb. */
export const PET_WINDOW_SIZE = { width: 360, height: 460 }

/** The IPC channels the shell answers for the companion. */
export const COMPANION_IPC = {
  Status: 'companion:status',
  Move: 'companion:move',
  PanelSize: 'companion:panel-size',
  Interactive: 'companion:set-interactive',
  Capture: 'companion:capture',
  OpenMain: 'companion:open-main',
  Snoozed: 'companion:set-snoozed',
  TrayWake: 'companion:tray-wake',
  SelectionFrame: 'companion:selection-frame',
  SelectionDone: 'companion:selection-done',
  CursorInside: 'companion:cursor-inside',
}

/**
 * The pet window's own options: no frame, no shadow, always above other windows,
 * and a tool window so Windows keeps it out of the taskbar and Alt+Tab.
 */
export function petWindowOptions({ preload, bounds }) {
  return {
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    type: 'toolbar',
    title: 'LinkBots 桌宠',
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The orb animates while DSH is minimized, when Chromium would otherwise throttle it.
      backgroundThrottling: false,
    },
  }
}

/** The selection window's options: one display, transparent, above everything. */
export function selectionWindowOptions({ bounds, preload }) {
  return {
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    enableLargerThanScreen: true,
    type: 'toolbar',
    title: '选择截屏区域',
    webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true },
  }
}
