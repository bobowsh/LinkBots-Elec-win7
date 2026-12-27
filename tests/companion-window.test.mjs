// Behaviour of the pet window when its page does not arrive or its renderer dies.
//
// These drive the real class from src/companion-window.mjs against a stand-in for Electron, so the
// retry/stop rules are checked by what the shell actually does (windows created, timers pending)
// rather than by the shape of its source. The stand-in is written to a temporary folder next to a
// copy of src/, because that is how Node resolves the bare `electron` import.
import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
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
}

class WebContents extends EventEmitter {
  constructor(win) {
    super()
    this.win = win
    this.url = ''
    this.destroyed = false
  }

  getURL() { return this.url }
  isDestroyed() { return this.destroyed }
  send() {}
  setIgnoreMouseEvents() {}
  executeJavaScript() { return Promise.resolve(null) }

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
  setBounds() {}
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

export const ipcMain = {
  handle(channel, handler) { control.handlers.set(channel, handler) },
  on() {},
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
