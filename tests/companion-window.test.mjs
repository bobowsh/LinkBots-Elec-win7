// Behaviour of the pet window when its page does not arrive or its renderer dies.
//
// These drive the real class from src/companion-window.mjs against a stand-in for Electron, so the
// retry/stop rules are checked by what the shell actually does (windows created, timers pending)
// rather than by the shape of its source. The stand-in is written to a temporary folder next to a
// copy of src/, because that is how Node resolves the bare `electron` import.
import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const sourceDir = join(here, '..', 'src')

const ELECTRON_STUB = `
import { EventEmitter } from 'node:events'

/** What a test controls: how loads behave, and what the shell built. */
export const control = {
  windows: [],
  loads: [],
  loadBehaviour: null,
  handlers: new Map(),
  onHandlers: new Map(),
  openedExternal: [],
  openExternalOutcome: 'resolve',
}

class WebContents extends EventEmitter {
  constructor(win) {
    super()
    this.win = win
    this.url = ''
    this.destroyed = false
    this.sent = []
  }

  getURL() { return this.url }
  isDestroyed() { return this.destroyed }
  send(channel, payload) { this.sent.push({ channel, payload }) }
  setIgnoreMouseEvents() {}
  executeJavaScript() { return Promise.resolve(null) }
  setWindowOpenHandler(handler) { this.windowOpenHandler = handler }

  loadURL(url) {
    if (this.destroyed) return Promise.reject(new Error('Object has been destroyed'))
    this.url = url
    control.loads.push({ url, window: this.win })
    const behaviour = control.loadBehaviour
    const outcome = typeof behaviour === 'function' ? behaviour(url, this) : undefined
    if (outcome instanceof Error) return Promise.reject(outcome)
    if (typeof outcome === 'function') return outcome()
    return Promise.resolve()
  }
}

export class BrowserWindow extends EventEmitter {
  constructor(options = {}) {
    super()
    this.options = options
    this.destroyed = false
    this.visible = false
    this.position = [options.x ?? 0, options.y ?? 0]
    this.webContents = new WebContents(this)
    control.windows.push(this)
  }

  setAlwaysOnTop() {}
  setVisibleOnAllWorkspaces() {}
  show() { this.visible = true }
  showInactive() { this.visible = true }
  hide() { this.visible = false }
  focus() {}
  isVisible() { return this.visible }
  isDestroyed() { return this.destroyed }
  isMinimized() { return false }
  getBounds() { return { x: this.position[0], y: this.position[1], width: this.options.width ?? 360, height: this.options.height ?? 460 } }
  getPosition() { return [...this.position] }
  setPosition(x, y) { this.position = [x, y] }
  getContentSize() { return [this.options.width ?? 360, this.options.height ?? 460] }
  setBounds(bounds) {
    this.position = [bounds.x, bounds.y]
    this.options.width = bounds.width
    this.options.height = bounds.height
    this.emit('resized')
  }
  setIgnoreMouseEvents() {}
  loadURL(url) { return this.webContents.loadURL(url) }
  loadFile() { return Promise.resolve() }
  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.webContents.destroyed = true
    this.emit('closed')
  }
}

const display = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  size: { width: 1920, height: 1080 },
  scaleFactor: 1,
}

export const screen = {
  getPrimaryDisplay: () => display,
  getCursorScreenPoint: () => ({ x: 0, y: 0 }),
  getDisplayMatching: () => display,
  getDisplayNearestPoint: () => display,
}

export const session = {
  defaultSession: {
    setDisplayMediaRequestHandler() {},
    cookies: { get: async () => [] },
  },
}

export const desktopCapturer = { getSources: async () => [] }

export const shell = {
  openExternal(url) {
    control.openedExternal.push(url)
    return control.openExternalOutcome === 'reject'
      ? Promise.reject(new Error('cannot open ' + url))
      : Promise.resolve()
  },
}

export const ipcMain = {
  handle(channel, handler) { control.handlers.set(channel, handler) },
  on(channel, handler) { control.onHandlers.set(channel, handler) },
  removeListener() {},
}
`

const root = await mkdtemp(join(tmpdir(), 'lew11-companion-window-'))
await mkdir(join(root, 'src'), { recursive: true })
await mkdir(join(root, 'node_modules', 'electron'), { recursive: true })
for (const name of await readdir(sourceDir)) {
  if (name.endsWith('.mjs') || name.endsWith('.cjs')) await copyFile(join(sourceDir, name), join(root, 'src', name))
}
await writeFile(join(root, 'node_modules', 'electron', 'package.json'), `${JSON.stringify({ name: 'electron', version: '0.0.0-stub', type: 'module', main: 'index.mjs' })}\n`, 'utf8')
await writeFile(join(root, 'node_modules', 'electron', 'index.mjs'), ELECTRON_STUB, 'utf8')

const { control } = await import(`file:///${join(root, 'node_modules', 'electron', 'index.mjs').replace(/\\/gu, '/')}`)
const { CompanionWindow } = await import(`file:///${join(root, 'src', 'companion-window.mjs').replace(/\\/gu, '/')}`)
const { PET_LOAD_MAX_ATTEMPTS, PET_LOAD_RETRY_MS, PET_LOAD_STABLE_MS } = await import(`file:///${join(root, 'src', 'companion-lifecycle.mjs').replace(/\\/gu, '/')}`)

after(async () => { await rm(root, { recursive: true, force: true }) })

const ORIGIN = 'http://127.0.0.1:9'

/** A pet window driven by the real class, with a clean per-test slate. */
function newPet(t) {
  control.windows.length = 0
  control.loads.length = 0
  control.loadBehaviour = null
  const pet = new CompanionWindow({ preload: join(root, 'src', 'preload.cjs'), positionFile: join(root, 'pet-window.json') })
  // The real class polls the cursor every 100 ms; leave no timer behind for the test runner.
  t.after(() => { pet.destroy() })
  return pet
}

const settle = async (times = 6) => { for (let i = 0; i < times; i += 1) await Promise.resolve() }

test('a load that fails drops the window, then rebuilds once and stops', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pet = newPet(t)
  control.loadBehaviour = () => new Error('ERR_CONNECTION_REFUSED')
  await pet.show(ORIGIN)
  assert.equal(control.windows.length, 1, 'the window was built')
  assert.equal(pet.isHosted, false, 'a window that shows nothing is not "hosted"')
  assert.equal(control.windows[0].isDestroyed(), true, 'and it is dropped instead of left hidden')

  t.mock.timers.tick(PET_LOAD_RETRY_MS)
  await settle()
  assert.equal(control.windows.length, 2, 'one rebuild after the pause')

  t.mock.timers.tick(PET_LOAD_RETRY_MS * 5)
  await settle()
  assert.equal(control.windows.length, 2, 'a second failure stops instead of looping')
  assert.equal(pet.isHosted, false)
})

test('a page that loads and then crashes is rebuilt at most once per attempt', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pet = newPet(t)
  await pet.show(ORIGIN)
  const first = control.windows[0]
  assert.equal(pet.isHosted, true)

  // The renderer dies a moment after a successful load: this used to start over from "first failure"
  // every round and rebuild for ever.
  first.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: -36861 })
  assert.equal(pet.isHosted, false, 'the dead window stops counting as hosted')
  t.mock.timers.tick(PET_LOAD_RETRY_MS)
  await settle()
  assert.equal(control.windows.length, 2, 'the crash gets the one rebuild')

  const second = control.windows[1]
  second.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: -36861 })
  t.mock.timers.tick(PET_LOAD_RETRY_MS * 5)
  await settle()
  assert.equal(control.windows.length, 2, 'and the next crash stops instead of looping')
  assert.equal(PET_LOAD_MAX_ATTEMPTS, 2)
})

test('a window that worked for a while earns a fresh retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pet = newPet(t)
  // First failure, and the one rebuild that comes with it.
  control.loadBehaviour = () => new Error('ERR_CONNECTION_REFUSED')
  await pet.show(ORIGIN)
  control.loadBehaviour = null
  t.mock.timers.tick(PET_LOAD_RETRY_MS)
  await settle()
  assert.equal(control.windows.length, 2, 'the first failure got its rebuild')
  // That window keeps working: its failure counter is spent, so a crash much later is a new failure
  // rather than the end of the budget.
  t.mock.timers.tick(PET_LOAD_STABLE_MS)
  await settle()
  control.windows[1].webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
  t.mock.timers.tick(PET_LOAD_RETRY_MS)
  await settle()
  assert.equal(control.windows.length, 3, 'a crash after stable operation is treated like a first failure')
})

test('destroy() cancels the rebuild, and a late failure cannot bring the pet back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pet = newPet(t)
  // A failure first, so a rebuild really is pending when the shell leaves.
  control.loadBehaviour = () => new Error('ERR_CONNECTION_REFUSED')
  await pet.show(ORIGIN)
  assert.equal(control.windows.length, 1)
  pet.destroy()
  t.mock.timers.tick(PET_LOAD_RETRY_MS * 3)
  await settle()
  assert.equal(control.windows.length, 1, 'the pending rebuild is cancelled')

  // And a load that was still in flight when the window was dropped must not schedule one at all.
  control.loadBehaviour = null
  control.windows.length = 0
  control.loads.length = 0
  let rejectLoad
  control.loadBehaviour = () => () => new Promise((_resolve, reject) => { rejectLoad = reject })
  const pending = pet.show(ORIGIN)
  assert.equal(control.windows.length, 1)

  pet.destroy()
  assert.equal(pet.isHosted, false)
  // The load this shell started is only rejected now, after the window is gone.
  rejectLoad(new Error('Object has been destroyed'))
  await pending
  await settle()
  t.mock.timers.tick(PET_LOAD_RETRY_MS * 5)
  await settle()
  assert.equal(control.windows.length, 1, 'no pet window is built after the shell dropped it')
  assert.equal(pet.isHosted, false)
})

test('a fresh show() after the shell dropped the pet gets its own retry budget', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pet = newPet(t)
  control.loadBehaviour = () => new Error('ERR_CONNECTION_REFUSED')
  await pet.show(ORIGIN)
  pet.destroy()
  assert.equal(pet.isHosted, false)

  // The Host comes back (or the user restarts it) and the shell asks for the pet again.
  await pet.show(ORIGIN)
  assert.equal(control.windows.length, 2, 'a new attempt builds a new window')
  t.mock.timers.tick(PET_LOAD_RETRY_MS)
  await settle()
  assert.equal(control.windows.length, 3, 'and that attempt is allowed its one rebuild')
})

test('a crash and a rejected load of the same window ask for one rebuild, not two', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pet = newPet(t)
  let rejectLoad
  control.loadBehaviour = () => () => new Promise((_resolve, reject) => { rejectLoad = reject })
  const pending = pet.show(ORIGIN)
  const win = control.windows[0]

  win.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
  rejectLoad(new Error('ERR_FAILED'))
  await pending
  await settle()
  t.mock.timers.tick(PET_LOAD_RETRY_MS)
  await settle()
  assert.equal(control.windows.length, 2, 'exactly one rebuild')
})

test('the DSH page is told the pet is not hosted while no pet window works', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pet = newPet(t)
  control.loadBehaviour = () => new Error('ERR_FAILED')
  await pet.show(ORIGIN)
  const status = control.handlers.get('companion:status')
  assert.equal(typeof status, 'function')
  assert.deepEqual(await status(), { petHosted: false, petWindow: false })
})

test('room for a bigger quick-answer card: the window grows up and to the left, and the size is kept', async (t) => {
  const positionFile = join(root, 'pet-window.json')
  await rm(positionFile, { force: true })
  const pet = newPet(t)
  await pet.show(ORIGIN)
  const win = control.windows[0]
  const resize = control.onHandlers.get('companion:panel-size')
  assert.equal(typeof resize, 'function', 'the page can ask for room')

  // The pet starts in the work-area corner; the card asks for 760x780.
  assert.deepEqual(win.getBounds(), { x: 1548, y: 568, width: 360, height: 460 })
  resize({ sender: win.webContents }, { width: 760, height: 780 })
  assert.deepEqual(win.getBounds(), { x: 1148, y: 248, width: 760, height: 780 }, 'grown up and left, corner kept')
  assert.deepEqual(JSON.parse(await readFile(positionFile, 'utf8')), { x: 1148, y: 248, width: 760, height: 780 })

  // Closing the card asks for the base window back.
  resize({ sender: win.webContents }, { width: 0, height: 0 })
  assert.deepEqual(win.getBounds(), { x: 1548, y: 568, width: 360, height: 460 }, 'the base window comes back')

  // Only the pet window itself may ask, and only with numbers.
  resize({ sender: {} }, { width: 900, height: 900 })
  assert.equal(win.getBounds().width, 360, 'another page cannot resize the pet')
  resize({ sender: win.webContents }, { width: 'big', height: 900 })
  resize({ sender: win.webContents }, 'nonsense')
  resize({ sender: win.webContents }, { width: -10, height: -10 })
  assert.deepEqual(win.getBounds(), { x: 1548, y: 568, width: 360, height: 460 }, 'nonsense sizes are ignored')
})

test('the next start puts the base window where the pet was, never a remembered big card box', async (t) => {
  const positionFile = join(root, 'pet-window.json')
  // Left in the middle of a big card: the window box was 760x780 at (1148, 248),
  // so its bottom-right corner (where the orb is) sits at (1908, 1028).
  await writeFile(positionFile, `${JSON.stringify({ x: 1148, y: 248, width: 760, height: 780 })}\n`, 'utf8')
  const pet = newPet(t)
  await pet.show(ORIGIN)
  assert.deepEqual(
    control.windows[0].getBounds(),
    { x: 1548, y: 568, width: 360, height: 460 },
    'the base window, with its bottom-right corner where the pet was',
  )

  // A box that no longer fits today's screen is still clamped inside the work area.
  pet.destroy()
  await writeFile(positionFile, `${JSON.stringify({ x: 1500, y: 500, width: 5000, height: 4000 })}\n`, 'utf8')
  const again = newPet(t)
  await again.show(ORIGIN)
  const bounds = control.windows[0].getBounds()
  assert.deepEqual({ width: bounds.width, height: bounds.height }, { width: 360, height: 460 })
  assert.ok(bounds.x >= 0 && bounds.y >= 0)
  assert.ok(bounds.x + bounds.width <= 1920 && bounds.y + bounds.height <= 1040)

  // An old file with only a position still restores the base size there.
  again.destroy()
  await writeFile(positionFile, `${JSON.stringify({ x: 300, y: 200 })}\n`, 'utf8')
  const third = newPet(t)
  await third.show(ORIGIN)
  assert.deepEqual(control.windows[0].getBounds(), { x: 300, y: 200, width: 360, height: 460 })
  await rm(positionFile, { force: true })
})

test('a link in the quick-answer card opens in the browser, never as a window of this shell', async (t) => {
  control.openedExternal.length = 0
  const pet = newPet(t)
  await pet.show(ORIGIN)
  const win = control.windows[0]
  const contents = win.webContents
  assert.equal(typeof contents.windowOpenHandler, 'function', 'the pet page cannot open windows on its own')
  assert.equal(contents.listenerCount('will-navigate'), 1, 'and it cannot navigate away from its own origin')

  const opened = contents.windowOpenHandler({ url: 'https://example.com/xihu' })
  assert.deepEqual(opened, { action: 'deny' }, 'an http(s) link is not a new Electron window')
  assert.deepEqual(control.openedExternal, ['https://example.com/xihu'], 'it goes to the system browser')

  // Anything that is not http(s) is refused without being handed to the OS.
  assert.deepEqual(contents.windowOpenHandler({ url: 'javascript:alert(1)' }), { action: 'deny' })
  assert.deepEqual(contents.windowOpenHandler({ url: 'file:///C:/Windows/System32/calc.exe' }), { action: 'deny' })
  assert.deepEqual(contents.windowOpenHandler({ url: 'not a url' }), { action: 'deny' })
  assert.deepEqual(control.openedExternal, ['https://example.com/xihu'], 'only the http(s) link left the app')

  // Navigating the pet page itself is fine; going anywhere else is not.
  const ownUrl = `${ORIGIN}/dsh-desktop-companion/pet-window`
  let prevented = 0
  const own = { preventDefault() { prevented += 1 } }
  contents.emit('will-navigate', own, ownUrl)
  assert.equal(prevented, 0, 'the pet page may reload itself')
  contents.emit('will-navigate', own, 'https://example.com/elsewhere')
  assert.equal(prevented, 1, 'an outside link is not loaded into the pet window')
  assert.deepEqual(control.openedExternal.at(-1), 'https://example.com/elsewhere', 'it opens in the browser instead')
  contents.emit('will-navigate', own, 'file:///C:/Windows/System32/calc.exe')
  assert.equal(prevented, 2, 'a local file is refused too')
  assert.equal(control.openedExternal.length, 2, 'and never handed to the OS')
})

test('the link guard follows the Host to its new address, and logs a browser that refuses to open', async (t) => {
  control.openedExternal.length = 0
  const pet = newPet(t)
  await pet.show(ORIGIN)
  const win = control.windows[0]
  const contents = win.webContents

  // The Host restarts on another port: the same window is pointed at the new origin.
  const movedOrigin = 'http://127.0.0.1:10'
  await pet.show(movedOrigin)
  assert.equal(control.windows.length, 1, 'the window is reused, not rebuilt')
  assert.equal(contents.getURL(), `${movedOrigin}/dsh-desktop-companion/pet-window`)

  let prevented = 0
  const event = { preventDefault() { prevented += 1 } }
  contents.emit('will-navigate', event, `${movedOrigin}/dsh-desktop-companion/pet-window`)
  assert.equal(prevented, 0, 'the guard follows the new origin instead of pinning the old one')
  contents.emit('will-navigate', event, `${ORIGIN}/dsh-desktop-companion/pet-window`)
  assert.equal(prevented, 1, 'the address the window has left is no longer "own"')

  // A browser that cannot be started must not become a silent unhandled rejection.
  // writeError() goes to stderr, so watch that stream rather than console.
  const errors = []
  const original = process.stderr.write
  process.stderr.write = (chunk) => { errors.push(String(chunk)); return true }
  try {
    control.openExternalOutcome = 'reject'
    contents.windowOpenHandler({ url: 'https://example.com/cannot-open' })
    await new Promise(resolve => setTimeout(resolve, 0))
  } finally {
    control.openExternalOutcome = 'resolve'
    process.stderr.write = original
  }
  assert.equal(errors.some(line => line.includes('cannot open')), true, 'the rejection is logged, not swallowed')
})

test('quiet mode takes the pet window off the desktop and says so once per change', async (t) => {
  const pet = newPet(t)
  await pet.show(ORIGIN)
  const win = control.windows[0]
  assert.equal(win.isVisible(), true)
  assert.equal(pet.isSnoozed, false)

  const changes = []
  pet.onSnoozedChange(() => { changes.push(pet.isSnoozed) })
  const setSnoozed = control.onHandlers.get('companion:set-snoozed')
  assert.equal(typeof setSnoozed, 'function', 'the page can report quiet mode')

  setSnoozed({ sender: win.webContents }, true)
  assert.equal(pet.isSnoozed, true)
  assert.equal(win.isVisible(), false, 'a quiet orb is gone, not only invisible inside its window')
  assert.deepEqual(changes, [true], 'the shell is told so it can show the tray icon')

  // The page repeats the state on every render; only a change is reported.
  setSnoozed({ sender: win.webContents }, true)
  assert.deepEqual(changes, [true])

  setSnoozed({ sender: win.webContents }, false)
  assert.equal(pet.isSnoozed, false)
  assert.equal(win.isVisible(), true, 'and it comes back when the page ends quiet mode')
  assert.deepEqual(changes, [true, false])

  // Another page cannot take the pet off the desktop.
  setSnoozed({ sender: {} }, true)
  assert.equal(pet.isSnoozed, false)
  setSnoozed({ sender: win.webContents }, 'yes')
  assert.equal(pet.isSnoozed, false, 'only a true value means quiet')
})

test('a tray double click asks the page to wake, and a page that is gone cannot be woken', async (t) => {
  const pet = newPet(t)
  assert.equal(pet.wakeFromTray(), false, 'there is no page before the window exists')
  await pet.show(ORIGIN)
  const win = control.windows[0]
  control.onHandlers.get('companion:set-snoozed')({ sender: win.webContents }, true)

  assert.equal(pet.wakeFromTray(), true)
  assert.deepEqual(win.webContents.sent.at(-1), { channel: 'companion:tray-wake', payload: undefined })

  // Quiet mode ends in the page, which then reports it: the window comes back on that report.
  control.onHandlers.get('companion:set-snoozed')({ sender: win.webContents }, false)
  assert.equal(pet.isSnoozed, false)
  assert.equal(win.isVisible(), true)
})

test('a pet window that will be rebuilt keeps quiet mode, and the tray icon waits for it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pet = newPet(t)
  await pet.show(ORIGIN)
  const win = control.windows[0]
  const changes = []
  pet.onSnoozedChange(() => { changes.push(pet.isSnoozed) })
  control.onHandlers.get('companion:set-snoozed')({ sender: win.webContents }, true)
  assert.equal(pet.isSnoozed, true)

  // A renderer that dies has one rebuild coming: the pet is away for a moment, not for good, so
  // the orb must not flash back on screen before the new page speaks up.
  win.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
  assert.equal(pet.isSnoozed, true, 'quiet mode survives the rebuild')
  assert.deepEqual(changes, [true])
  assert.equal(pet.wakeFromTray(), false)

  // The rebuild arrives, reports the same quiet mode, and is hidden again.
  t.mock.timers.tick(PET_LOAD_RETRY_MS)
  await settle()
  assert.equal(control.windows.length, 2)
  assert.equal(control.windows[1].isVisible(), false, 'the rebuilt window is not shown')
  assert.equal(pet.isSnoozed, true)

  // The last attempt dies too: now there is no page left to come back, so the tray icon must go.
  control.windows[1].webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
  assert.equal(pet.isSnoozed, false, 'no page, no quiet mode')
  assert.deepEqual(changes, [true, false])
  assert.equal(pet.wakeFromTray(), false)
})

test('a tray wake the page never answers still puts the pet back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pet = newPet(t)
  await pet.show(ORIGIN)
  const win = control.windows[0]
  const changes = []
  pet.onSnoozedChange(() => { changes.push(pet.isSnoozed) })
  control.onHandlers.get('companion:set-snoozed')({ sender: win.webContents }, true)
  assert.equal(win.isVisible(), false)

  // An older plugin has no `onTrayWake`, or a stuck renderer never answers: the icon must not
  // stay useless, so the shell ends quiet mode itself after a moment.
  assert.equal(pet.wakeFromTray(), true)
  t.mock.timers.tick(1500)
  assert.equal(pet.isSnoozed, false)
  assert.equal(win.isVisible(), true)
  assert.deepEqual(changes, [true, false])
})

test('the quiet state outlives a window destroyed for a Host restart', async (t) => {
  const pet = newPet(t)
  await pet.show(ORIGIN)
  control.onHandlers.get('companion:set-snoozed')({ sender: control.windows[0].webContents }, true)
  assert.equal(pet.isSnoozed, true)

  // The Host restart destroys the pet window and builds it again; the page it loads carries the
  // same stored snooze, so forgetting it here would show the orb for a moment on every restart.
  pet.destroy()
  assert.equal(pet.isSnoozed, true, 'the state belongs to the page, not to the window')
})

test('a page that loads again after a Host restart does not reappear while it is quiet', async (t) => {
  const pet = newPet(t)
  await pet.show(ORIGIN)
  const win = control.windows[0]
  control.onHandlers.get('companion:set-snoozed')({ sender: win.webContents }, true)
  assert.equal(win.isVisible(), false)

  // The new Host serves the same page again: the state the shell already knows keeps it hidden
  // until that page says otherwise.
  await pet.show(ORIGIN)
  assert.equal(win.isVisible(), false, 'the window is reused, and stays off the desktop')
  assert.equal(pet.isSnoozed, true)
})

test('a shell that cannot build the tray does not hide the pet into nothing', async (t) => {
  const pet = newPet(t)
  await pet.show(ORIGIN)
  const win = control.windows[0]
  const changes = []
  // No icon, no hiding: the user would have no way back to a pet that is nowhere.
  pet.onSnoozedChange(() => {
    changes.push(pet.isSnoozed)
    return false
  })
  control.onHandlers.get('companion:set-snoozed')({ sender: win.webContents }, true)
  assert.equal(pet.isSnoozed, true)
  // Quiet mode draws nothing on its own, so this is not about the orb being visible: the point is
  // that the window is not hidden away behind a tray icon that does not exist.
  assert.equal(win.isVisible(), true, 'the window is left as the page drew it')
  assert.deepEqual(changes, [true], 'and the shell was still told, so it can try the icon')
})

test('a load that belonged to a replaced window does not end quiet mode', async (t) => {
  const pet = newPet(t)
  await pet.show(ORIGIN)
  const first = control.windows[0]
  pet.onSnoozedChange(() => {})
  control.onHandlers.get('companion:set-snoozed')({ sender: first.webContents }, true)
  assert.equal(pet.isSnoozed, true)

  let rejectLoad
  control.loadBehaviour = () => () => new Promise((_resolve, reject) => { rejectLoad = reject })
  // Pointing the live window at a new address is what makes it load again, as a Host restart does.
  const pending = pet.show('http://127.0.0.1:10')

  // A Host restart drops the window while its page is still loading, and the pet is built anew.
  pet.destroy()
  control.loadBehaviour = null
  await pet.show(ORIGIN)
  const second = control.windows.at(-1)
  assert.equal(control.windows.length, 2)
  assert.equal(second.isVisible(), false, 'the new window is quiet too')

  // The old load fails after its window is gone: that says nothing about the window there is now.
  rejectLoad(new Error('ERR_ABORTED'))
  await pending
  assert.equal(pet.isSnoozed, true, 'quiet mode survives the stale failure')
  assert.equal(second.isDestroyed(), false, 'and the window the shell owns is untouched')
  assert.equal(second.isVisible(), false, 'it stays hidden while quiet mode lasts')
})
