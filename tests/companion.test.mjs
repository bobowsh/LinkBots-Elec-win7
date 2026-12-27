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
import { PET_LOAD_MAX_ATTEMPTS, PET_LOAD_RETRY_MS, petLoadFailure } from '../src/companion-lifecycle.mjs'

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
    const electron = {
      contextBridge: { exposeInMainWorld: (name, value) => { exposed[name] = value } },
      ipcRenderer: {
        on: () => {},
        removeListener: () => {},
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
    return { exposed, sent, invoked }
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
  pet.exposed.linkbotCompanion.openMainWindow()
  assert.deepEqual(sent(), { channel: COMPANION_IPC.OpenMain, value: null })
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
    'companion:set-interactive',
    'companion:capture',
    'companion:open-main',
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

test('the shell drops a failed pet window and reports it, instead of leaving it hidden', () => {
  const window = source('src/companion-window.mjs')
  assert.match(window, /import \{ petLoadFailure \} from '\.\/companion-lifecycle\.mjs'/u)
  // Both ways the page can fail to show take the same path: the load rejects, or the renderer dies.
  assert.match(window, /try \{\s*\n\s*await win\.loadURL\(url\)/u, 'the load is awaited inside a try')
  assert.match(window, /catch \(error\) \{\s*\n\s*this\.#failShow\(win, url, error\)/u, 'a rejected load is handled')
  assert.match(window, /catch \(error\) \{\s*\n\s*this\.#failShow\(existing, url, error\)/u, 'so is re-pointing an existing window')
  assert.match(window, /on\('render-process-gone'/u, 'a dead renderer is not left looking hosted')
  assert.match(window, /#failShow\(win, url, new Error\(/u)
  // Dropping the window is what makes `isHosted` false again, so DSH's page brings its orb back.
  assert.match(window, /if \(this\.#window === win\) this\.#window = null\s*\n\s*if \(!win\.isDestroyed\(\)\) win\.destroy\(\)/u)
  assert.match(window, /get isHosted\(\) \{\s*\n\s*return this\.window !== null/u)
  // The rebuild is scheduled once and cancelled when the shell shows the pet again or leaves.
  assert.match(window, /const plan = petLoadFailure\(\{ attempt: this\.#attempt \}\)/u)
  assert.match(window, /if \(!plan\.retry \|\| this\.#origin === undefined\) return/u)
  assert.match(window, /setTimeout\(\(\) => \{[\s\S]{0,200}void this\.show\(this\.#origin\)/u, 'the retry asks for the page again')
  assert.match(window, /#stopRetry\(\)/u)
  assert.match(window, /clearTimeout\(this\.#retryTimer\)/u)
  assert.match(window, /this\.#stopRetry\(\)\s*\n\s*this\.#origin = origin/u, 'a fresh show cancels a pending rebuild')
})
