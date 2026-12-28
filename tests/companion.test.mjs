// The companion's shell half: the pet window's own browser window, the screen
// capture behind its screenshot, and the bridge its page gets.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

import {
  SELECTION_MIN_SIZE,
  clampWindowBounds,
  cropRectForSelection,
  cursorInsideBounds,
  grownWindowBounds,
  petWindowBounds,
  selectionRect,
} from '../src/companion-screenshot.mjs'
import {
  COMPANION_IPC,
  PET_PAGE_PATH,
  PET_WINDOW_SIZE,
  SELECTION_PAGE,
  SELECTION_PRELOAD,
  petWindowOptions,
  selectionWindowOptions,
} from '../src/companion-options.mjs'
import { PET_LOAD_MAX_ATTEMPTS, PET_LOAD_RETRY_MS, PET_LOAD_STABLE_MS, petLoadFailure } from '../src/companion-lifecycle.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const source = (relative) => readFileSync(join(here, '..', relative), 'utf8')

test('a drag is normalized whichever corner it starts from', () => {
  assert.deepEqual(selectionRect({ x: 10, y: 20 }, { x: 110, y: 220 }), { x: 10, y: 20, width: 100, height: 200 })
  assert.deepEqual(selectionRect({ x: 110, y: 220 }, { x: 10, y: 20 }), { x: 10, y: 20, width: 100, height: 200 })
  assert.deepEqual(selectionRect({ x: 10, y: 220 }, { x: 110, y: 20 }), { x: 10, y: 20, width: 100, height: 200 })
})

test('the crop maps a display selection onto the captured image, at any scale factor', () => {
  const display = { width: 1280, height: 800 }
  // The captured image is twice the display's DIP size on a 200% display.
  const image = { width: 2560, height: 1600 }
  assert.deepEqual(
    cropRectForSelection({ x: 100, y: 50, width: 200, height: 100 }, display, image),
    { x: 200, y: 100, width: 400, height: 200 },
  )
  // The same display at 1:1 keeps the pixels.
  assert.deepEqual(
    cropRectForSelection({ x: 100, y: 50, width: 200, height: 100 }, display, display),
    { x: 100, y: 50, width: 200, height: 200 - 100 },
  )
})

test('a selection that runs off the display is clamped, and a click is not a selection', () => {
  const display = { width: 1000, height: 600 }
  assert.deepEqual(
    cropRectForSelection({ x: 900, y: 500, width: 400, height: 400 }, display, display),
    { x: 900, y: 500, width: 100, height: 100 },
  )
  assert.deepEqual(
    cropRectForSelection({ x: -50, y: -50, width: 150, height: 150 }, display, display),
    { x: 0, y: 0, width: 100, height: 100 },
  )
  assert.equal(cropRectForSelection({ x: 10, y: 10, width: 1, height: 400 }, display, display), null)
  assert.equal(cropRectForSelection({ x: 10, y: 10, width: 400, height: 1 }, display, display), null)
  assert.equal(SELECTION_MIN_SIZE, 2)
  assert.equal(cropRectForSelection(null, display, display), null)
  assert.equal(cropRectForSelection({ x: 0, y: 0, width: Number.NaN, height: 10 }, display, display), null)
  assert.equal(cropRectForSelection({ x: 0, y: 0, width: 10, height: 10 }, { width: 0, height: 0 }, display), null)
})

test('the crop follows the page the user dragged on, not the display it came from', () => {
  // A window that ended up shorter than its display (a taskbar takes the rest)
  // still maps one-to-one with what the user saw, instead of a stretched frame.
  const image = { width: 1920, height: 1200 }
  assert.deepEqual(
    cropRectForSelection({ x: 0, y: 0, width: 1536, height: 912 }, { width: 1536, height: 912 }, image),
    { x: 0, y: 0, width: 1920, height: 1200 },
  )
  assert.deepEqual(
    cropRectForSelection({ x: 300, y: 500, width: 300, height: 160 }, { width: 1536, height: 912 }, image),
    { x: 375, y: 657, width: 375, height: 212 },
  )
})

test('the pet window sits in the work area corner and never leaves it', () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 }
  assert.deepEqual(petWindowBounds(workArea, PET_WINDOW_SIZE), { x: 1548, y: 568, width: 360, height: 460 })
  // A taskbar on the left and a smaller screen still keep the whole box on screen.
  const small = { x: 48, y: 0, width: 700, height: 500 }
  const bounds = petWindowBounds(small, PET_WINDOW_SIZE)
  assert.ok(bounds.x >= small.x && bounds.y >= small.y)
  assert.ok(bounds.x + bounds.width <= small.x + small.width)
  assert.ok(bounds.y + bounds.height <= small.y + small.height)
  assert.deepEqual(
    clampWindowBounds({ x: -400, y: 900, width: 360, height: 460 }, workArea),
    { x: 0, y: 580, width: 360, height: 460 },
  )
  assert.deepEqual(
    clampWindowBounds({ x: 5000, y: -50, width: 360, height: 460 }, workArea),
    { x: 1560, y: 0, width: 360, height: 460 },
  )
})

test('making room for a bigger card grows the window up and to the left, never off screen', () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 }
  // The pet starts in the corner: bottom-right corner at (1908, 1028).
  const base = petWindowBounds(workArea, PET_WINDOW_SIZE)
  assert.deepEqual(base, { x: 1548, y: 568, width: 360, height: 460 })

  // A bigger card: the corner the orb sits in does not move, the box grows the
  // other way. This is what keeps the pet still on screen while the card grows.
  const grown = grownWindowBounds(base, workArea, { width: 760, height: 780 })
  assert.deepEqual(grown, { x: 1148, y: 248, width: 760, height: 780 })
  assert.equal(grown.x + grown.width, base.x + base.width, 'the right edge is unchanged')
  assert.equal(grown.y + grown.height, base.y + base.height, 'the bottom edge is unchanged')

  // Shrinking back to the base size restores the original box exactly.
  assert.deepEqual(grownWindowBounds(grown, workArea, PET_WINDOW_SIZE), base)

  // A size the display cannot hold is capped by the work area, not clipped.
  const huge = grownWindowBounds(base, workArea, { width: 5000, height: 5000 })
  assert.deepEqual(huge, { x: 0, y: 0, width: 1920, height: 1040 })

  // A window that drifted off screen is pulled back with the corner it may keep.
  const stray = { x: 3000, y: 2000, width: 360, height: 460 }
  const pulled = grownWindowBounds(stray, workArea, { width: 600, height: 600 })
  assert.ok(pulled.x >= 0 && pulled.y >= 0)
  assert.ok(pulled.x + pulled.width <= workArea.width && pulled.y + pulled.height <= workArea.height)

  // Sizes are whole DIP and never collapse to nothing.
  assert.deepEqual(grownWindowBounds(base, workArea, { width: 0.4, height: 0 }), { x: 1907, y: 1027, width: 1, height: 1 })
})

test('the pet window is frameless, transparent, always on top, and out of the taskbar', () => {
  const options = petWindowOptions({ preload: 'D:\\app\\src\\preload.cjs', bounds: { x: 10, y: 20, width: 360, height: 460 } })
  assert.equal(options.frame, false)
  assert.equal(options.transparent, true)
  assert.equal(options.alwaysOnTop, true)
  assert.equal(options.skipTaskbar, true)
  assert.equal(options.type, 'toolbar')
  assert.equal(options.minimizable, false)
  assert.equal(options.resizable, false)
  assert.equal(options.x, 10)
  assert.equal(options.y, 20)
  // No parent: a child window would minimize with DSH.
  assert.equal('parent' in options, false)
  assert.equal(options.webPreferences.preload, 'D:\\app\\src\\preload.cjs')
  assert.equal(options.webPreferences.contextIsolation, true)
  assert.equal(options.webPreferences.nodeIntegration, false)
  assert.equal(options.webPreferences.sandbox, true)
  // DSH minimized must not throttle the orb's animation.
  assert.equal(options.webPreferences.backgroundThrottling, false)
})

test('the selection window covers one display and carries its own preload', () => {
  const options = selectionWindowOptions({
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    preload: 'D:\\app\\src\\companion-selection-preload.cjs',
  })
  assert.equal(options.width, 1920)
  assert.equal(options.height, 1080)
  assert.equal(options.frame, false)
  assert.equal(options.alwaysOnTop, true)
  assert.equal(options.fullscreenable, false)
  assert.equal(options.enableLargerThanScreen, true)
  assert.equal(options.webPreferences.nodeIntegration, false)
  assert.equal(options.webPreferences.preload, 'D:\\app\\src\\companion-selection-preload.cjs')
})

test('the pet page and the DSH page both get the companion bridge, told apart by path', () => {
  const run = (pathname) => {
    const exposed = {}
    const sent = []
    const invoked = []
    const listeners = []
    const electron = {
      contextBridge: { exposeInMainWorld: (name, value) => { exposed[name] = value } },
      ipcRenderer: {
        on: (channel, listener) => { listeners.push({ channel, listener }) },
        removeListener: (channel, listener) => {
          const at = listeners.findIndex((entry) => entry.channel === channel && entry.listener === listener)
          if (at >= 0) listeners.splice(at, 1)
        },
        send: (channel, value) => { sent.push({ channel, value }) },
        invoke: async (channel, value) => { invoked.push({ channel, value }); return { petHosted: true } },
      },
    }
    const sandbox = { location: { pathname } }
    const code = source('src/preload.cjs')
    const wrapper = runInNewContext(`(function (require, module, exports) {\n${code}\n})`, sandbox)
    wrapper((id) => {
      if (id !== 'electron') throw new Error(`preload required an unexpected module: ${id}`)
      return electron
    }, { exports: {} }, {})
    return { exposed, sent, invoked, listeners }
  }

  const pet = run(PET_PAGE_PATH)
  assert.equal(pet.exposed.linkbotCompanion.petWindow, true)
  pet.exposed.linkbotCompanion.moveBy(4, -6)
  // Objects made inside the VM context have their own prototype: compare fields, not identity.
  const sent = () => {
    const last = pet.sent.at(-1)
    return { channel: last.channel, value: JSON.parse(JSON.stringify(last.value ?? null)) }
  }
  assert.deepEqual(sent(), { channel: COMPANION_IPC.Move, value: { dx: 4, dy: -6 } })
  pet.exposed.linkbotCompanion.setInteractive(true)
  assert.deepEqual(sent(), { channel: COMPANION_IPC.Interactive, value: true })
  pet.exposed.linkbotCompanion.setInteractive('yes')
  assert.deepEqual(sent(), { channel: COMPANION_IPC.Interactive, value: false }, 'only a true value takes input')
  // Room for a bigger quick-answer card: the page asks, the shell decides the box.
  pet.exposed.linkbotCompanion.resizeForPanel(500, 400)
  assert.deepEqual(sent(), { channel: COMPANION_IPC.PanelSize, value: { width: 500, height: 400 } })
  // A value that is not a size never reaches the shell.
  pet.exposed.linkbotCompanion.resizeForPanel('big', undefined)
  pet.exposed.linkbotCompanion.resizeForPanel(Number.NaN, 400)
  assert.deepEqual(sent(), { channel: COMPANION_IPC.PanelSize, value: { width: 500, height: 400 } }, 'nonsense sizes are dropped')
  pet.exposed.linkbotCompanion.openMainWindow()
  assert.deepEqual(sent(), { channel: COMPANION_IPC.OpenMain, value: null })
  // Quiet mode: the page reports it, and the shell answers with the window and the tray icon.
  pet.exposed.linkbotCompanion.setSnoozed(true)
  assert.deepEqual(sent(), { channel: COMPANION_IPC.Snoozed, value: true })
  pet.exposed.linkbotCompanion.setSnoozed('yes')
  assert.deepEqual(sent(), { channel: COMPANION_IPC.Snoozed, value: false }, 'only a true value means quiet')
  // The tray's double click reaches the page, which is where quiet mode is ended.
  const woken = []
  const unsubscribe = pet.exposed.linkbotCompanion.onTrayWake(() => { woken.push('wake') })
  const trayWake = pet.listeners.filter((entry) => entry.channel === COMPANION_IPC.TrayWake)
  assert.equal(trayWake.length, 1)
  trayWake[0].listener()
  assert.deepEqual(woken, ['wake'])
  unsubscribe()
  assert.equal(pet.listeners.filter((entry) => entry.channel === COMPANION_IPC.TrayWake).length, 0, 'and it can be dropped')
  assert.equal(typeof pet.exposed.linkbotCompanion.onTrayWake(undefined), 'function', 'a missing handler is not an error')
  assert.equal(typeof pet.exposed.linkbotCompanion.captureScreenshot, 'function')

  const dsh = run('/')
  assert.equal(dsh.exposed.linkbotCompanion.petWindow, false, 'DSH page keeps its own orb until asked')
  // The DSH page still has the boot bridge.
  assert.deepEqual(Object.keys(dsh.exposed.linkbot).sort(), ['onStatus', 'openPath', 'retry'])
})

test('the DSH page learns from the shell whether a pet window is hosted, as a plain boolean', async () => {
  const answerFor = (answer) => {
    const exposed = {}
    const electron = {
      contextBridge: { exposeInMainWorld: (name, value) => { exposed[name] = value } },
      ipcRenderer: { on: () => {}, removeListener: () => {}, send: () => {}, invoke: async () => answer },
    }
    const code = source('src/preload.cjs')
    const wrapper = runInNewContext(`(function (require, module, exports) {\n${code}\n})`, { location: { pathname: '/' } })
    wrapper(() => electron, { exports: {} }, {})
    return exposed.linkbotCompanion.isPetHosted
  }
  assert.equal(await answerFor({ petHosted: true, petWindow: true })(), true)
  assert.equal(await answerFor({ petHosted: false, petWindow: false })(), false)
  assert.equal(await answerFor(null)(), false)
})

test('the selection page asks for the frame and reports the drag, through its bridge only', () => {
  const html = source(`src/${SELECTION_PAGE}`)
  assert.doesNotMatch(html, /require\(['"]electron['"]\)/u, 'a sandboxed page cannot require electron')
  assert.match(html, /window\.companionSelection/u)
  assert.match(html, /api\.onFrame/u)
  assert.match(html, /api\.done\(/u)
  assert.match(html, /event\.key === 'Escape'/u, 'Escape cancels')
  assert.match(html, /rect\.width < 2 \|\| rect\.height < 2/u, 'a click is not a selection')
  assert.match(html, /contextmenu/u, 'right click cancels')
  const preload = source(`src/${SELECTION_PRELOAD}`)
  assert.match(preload, /companion:selection-frame/u)
  assert.match(preload, /companion:selection-done/u)
  assert.match(preload, /contextBridge\.exposeInMainWorld/u)
})

test('the cursor-inside test matches the window box, in the units Electron reports', () => {
  const bounds = { x: 1200, y: 500, width: 360, height: 460 }
  assert.equal(cursorInsideBounds(bounds, { x: 1300, y: 700 }), true)
  assert.equal(cursorInsideBounds(bounds, { x: 1200, y: 500 }), true, 'the top-left corner belongs to the window')
  assert.equal(cursorInsideBounds(bounds, { x: 1560, y: 700 }), false, 'the right edge is the next pixel')
  assert.equal(cursorInsideBounds(bounds, { x: 1300, y: 960 }), false, 'the bottom edge is the next pixel')
  assert.equal(cursorInsideBounds(bounds, { x: -1164, y: -344 }), false, 'a pointer that left the screen is outside')
  assert.equal(cursorInsideBounds(null, { x: 1, y: 1 }), false)
  assert.equal(cursorInsideBounds(bounds, { x: Number.NaN, y: 1 }), false)
})

test('the selection page text is real Chinese, not a mojibake round-trip', () => {
  const html = source(`src/${SELECTION_PAGE}`)
  // A file read as GBK and written back as UTF-8 still decodes, so "it opens" proves nothing:
  // check the characters that came out of that round trip, and the tag it swallowed.
  assert.doesNotMatch(html, /\uFFFD/u, 'no replacement characters')
  assert.doesNotMatch(html, /[閫鎴鍙鎷娑脳]/u, 'no text left over from a GBK round trip')
  assert.match(html, /<title>选择截屏区域<\/title>/u)
  assert.match(html, /<span>拖动鼠标框选要截取的区域，Esc 或右键取消<\/span>/u, 'the prompt closes its span')
  assert.match(html, />取消<\/button>/u)
  assert.match(html, /' × '/u, 'the size label uses a real multiplication sign')
  assert.equal((html.match(/<span/gu) ?? []).length, (html.match(/<\/span>/gu) ?? []).length)
})

test('the shell registers the display-media handler and keeps the pet alive across a minimize', () => {
  const main = source('src/main.mjs')
  assert.match(main, /registerDisplayMediaHandler\(session\.defaultSession\)/u)
  assert.match(main, /new CompanionWindow\(/u)
  assert.match(main, /await showCompanion\(\)/u, 'the pet loads after the Host is up')
  assert.match(main, /if \(mainWindow\.isMinimized\(\)\) mainWindow\.restore\(\)/u, 'open-app restores, shows and focuses')
  assert.match(main, /mainWindow\.on\('closed', \(\) => \{ companion\?\.destroy\(\) \}\)/u)
  assert.match(main, /companion\?\.destroy\(\)\s*\n\s*void host\.stop\(\)/u, 'quitting takes the pet with it')
  // Nothing in the shell hides the pet when the DSH window is minimized.
  assert.doesNotMatch(main, /'minimize'[\s\S]{0,80}companion/u)

  const window = source('src/companion-window.mjs')
  assert.match(window, /setDisplayMediaRequestHandler/u)
  assert.match(window, /desktopCapturer\.getSources\(\{ types: \['screen'\]/u)
  assert.match(window, /pet\.hide\(\)/u, 'the pet is out of the shot')
  assert.match(window, /image\.crop\(crop\)/u)
  assert.match(window, /setIgnoreMouseEvents\(true, \{ forward: true \}\)/u)
  // Windows clamps a new window to the work area; the selection window must cover
  // the display again, and the crop must go through the page's own size.
  assert.match(window, /win\.setBounds\(display\.bounds\)/u, 'the selection window covers the whole display')
  assert.match(window, /cropRectForSelection\(region\.selection, region\.view/u, 'the crop maps through the page')
  assert.doesNotMatch(window, /cropRectForSelection\(selection, display\.size/u, 'not through the display it came from')
  // The pet window is click-through and gets no moves once the pointer is outside it, so the
  // shell has to poll the cursor and report the crossing; the page cannot see it on its own.
  assert.match(window, /screen\.getCursorScreenPoint\(\)/u, 'the shell polls the cursor')
  assert.match(window, /send\(IPC\.CursorInside, inside\)/u, 'and reports when the pointer crosses')
  assert.match(window, /#trackCursor\(\)/u)
  assert.match(window, /#stopTrackingCursor\(\)/u, 'and stops with the window')
  const preload = source('src/preload.cjs')
  assert.match(preload, /onCursorInside: \(handler\)/u)
  assert.match(preload, /companion:cursor-inside/u)
})

test('the companion IPC channels are the ones the page and the shell agree on', () => {
  assert.deepEqual(Object.values(COMPANION_IPC), [
    'companion:status',
    'companion:move',
    'companion:panel-size',
    'companion:set-interactive',
    'companion:capture',
    'companion:open-main',
    'companion:set-snoozed',
    'companion:tray-wake',
    'companion:selection-frame',
    'companion:selection-done',
    'companion:cursor-inside',
  ])
})

test('a pet page that never arrives drops its window, with one bounded rebuild', () => {
  // The first try gets one rebuild, so a Host that is still starting its plugins still ends up with
  // a pet; a second failure stops, and DSH's own page keeps drawing the orb.
  assert.equal(PET_LOAD_MAX_ATTEMPTS, 2)
  assert.equal(PET_LOAD_RETRY_MS, 10_000)
  assert.deepEqual(petLoadFailure({ attempt: 1 }), { destroyWindow: true, attempts: 1, retry: true, retryDelayMs: 10_000 })
  assert.deepEqual(petLoadFailure({ attempt: 2 }), { destroyWindow: true, attempts: 2, retry: false, retryDelayMs: 10_000 })
  assert.equal(petLoadFailure({ attempt: 3 }).retry, false, 'a broken page is not retried forever')
  // A missing or nonsensical counter behaves like the first try instead of never retrying.
  assert.equal(petLoadFailure({ attempt: Number.NaN }).attempts, 1)
  assert.equal(petLoadFailure({ attempt: 0 }).retry, true)
  assert.equal(petLoadFailure({ attempt: -5 }).attempts, 1)
  assert.equal(petLoadFailure({ attempt: 1.9 }).attempts, 1)
  // The window is always dropped, whatever the counters say.
  for (const attempt of [1, 2, 99, Number.NaN]) assert.equal(petLoadFailure({ attempt }).destroyWindow, true)
})

test('a window that kept working is the only thing that earns a new retry budget', () => {
  // The rules themselves are exercised against a stand-in for Electron in
  // tests/companion-window.test.mjs; here only the constant that gates them.
  assert.equal(PET_LOAD_STABLE_MS, 60_000)
  assert.ok(PET_LOAD_STABLE_MS > PET_LOAD_RETRY_MS, 'recovering must take longer than the retry pause')
})

test('the shell asks before closing and can keep running in the tray', () => {
  const main = source('src/main.mjs')
  // The close button asks; the question itself is in window-policy.mjs.
  assert.match(main, /win\.on\('close', \(event\) => \{\s*\n\s*if \(quitRequested\) return\s*\n\s*event\.preventDefault\(\)/u)
  assert.match(main, /await dialog\.showMessageBox\(win, CLOSE_PROMPT\)/u)
  assert.match(main, /closePromptOpen/u, 'a fast double click on X must not stack questions')
  assert.match(main, /const action = closePromptAction\(answer\.response\)/u)
  // "Minimize to the tray" hides the window: minimize() would leave a taskbar button behind.
  assert.match(main, /mainHidden = true\s*\n\s*refreshTray\(\)/u, 'the icon exists before the window goes')
  assert.match(main, /if \(tray === undefined\) \{\s*\n\s*mainHidden = false/u, 'and a tray that cannot be built keeps the window')
  assert.match(main, /win\.hide\(\)/u)
  assert.doesNotMatch(main, /win\.minimize\(\)/u, 'the tray holds a hidden window, not a minimized one')

  // One tray icon stands for both windows, and it disappears with the last one.
  assert.match(main, /tray = new Tray\(trayIconPath\(\)\)/u)
  assert.match(main, /tray\.on\('double-click', restoreFromTray\)/u)
  // Windows 11 hides new icons in an overflow flyout that closes on the first click, so a double
  // click there never arrives: a single click must restore as well.
  assert.match(main, /tray\.on\('click', restoreFromTray\)/u)
  assert.match(main, /tray\.setContextMenu\(Menu\.buildFromTemplate\(trayMenuTemplate\(state\)\)\)/u)
  assert.match(main, /if \(!trayNeeded\(state\)\)/u)
  assert.match(main, /tray\.displayBalloon\(/u, 'the first trip to the tray says where the program went')
  assert.match(main, /if \(!balloonShown\)/u, 'and only the first one does')
  assert.match(main, /const plan = restoreOnDoubleClick\(shellTrayState\(\)\)/u)
  // One restore per burst: Windows sends a click for each half of a double click.
  assert.match(main, /const RESTORE_DEBOUNCE_MS = 400/u)
  assert.match(main, /if \(sinceLastRestore >= 0 && sinceLastRestore < RESTORE_DEBOUNCE_MS\) return/u)
  // A pet window that is gone cannot be woken, and a click that brings nothing back is a dead icon.
  assert.match(main, /if \(plan\.pet && companion\?\.wakeFromTray\(\) !== true\) focusMainWindow\(\)/u)
  // The page's quiet mode is answered with whether the icon could be built: no icon, no hiding.
  assert.match(main, /onSnoozedChange\(\(\) => \{\s*\n\s*refreshTray\(\)\s*\n\s*return tray !== undefined/u)

  // A hidden window is invisible to focus() alone, so a second start has to show it.
  assert.match(main, /if \(!mainWindow\.isVisible\(\)\) mainWindow\.show\(\)/u)
  // Windows can refuse the foreground to a process the user did not click into: the taskbar
  // button flashes instead of the window opening silently behind everything.
  assert.match(main, /mainWindow\.flashFrame\(true\)/u)
  assert.match(main, /win\.on\('focus', \(\) => \{ win\.flashFrame\(false\) \}\)/u)
  // A window in the tray is hidden, and timers must keep running while it is.
  assert.match(main, /backgroundThrottling: false/u)
  // Every real exit goes through quitRequested, so the close question is not asked on the way out.
  assert.match(main, /function quitFromTray\(\) \{\s*\n\s*quitRequested = true/u)
  assert.match(main, /app\.on\('before-quit', \(event\) => \{\s*\n\s*quitRequested = true/u)
})
