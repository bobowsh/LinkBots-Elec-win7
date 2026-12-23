// The shell's pure helpers: reading the Host's launch URL, hiding its token, and the environment
// the Host boots with.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import {
  findAuthenticatedUrl,
  hostArguments,
  hostEnvironment,
  isLoopbackUrl,
  redact,
  withLogTail,
} from '../src/host-process.mjs'
import { cliPath, defaultDshHome, findRuntimeDir, isPreWindows8, isRuntimeDir, nodeBinDir, pnpmShimDir } from '../src/paths.mjs'

const here = dirname(fileURLToPath(import.meta.url))

test('the authenticated URL is read from the dsh web line only', () => {
  assert.equal(
    findAuthenticatedUrl('dsh web: http://127.0.0.1:4123/?token=abc.def'),
    'http://127.0.0.1:4123/?token=abc.def',
  )
  assert.equal(findAuthenticatedUrl('DSH web: http://127.0.0.1:1/?token=x'), 'http://127.0.0.1:1/?token=x')
  assert.equal(findAuthenticatedUrl('dsh web: https://example.com/x'), 'https://example.com/x')
  assert.equal(findAuthenticatedUrl('dsh web: http://127.0.0.1:4123/?token=abc\r'), 'http://127.0.0.1:4123/?token=abc')
  assert.equal(findAuthenticatedUrl('listening on 4123'), undefined)
  assert.equal(findAuthenticatedUrl(''), undefined)
  assert.equal(findAuthenticatedUrl(undefined), undefined)
})

test('only loopback URLs count as the Host', () => {
  assert.equal(isLoopbackUrl('http://127.0.0.1:4123/?token=x'), true)
  assert.equal(isLoopbackUrl('http://localhost:4123/'), true)
  assert.equal(isLoopbackUrl('http://[::1]:4123/'), true)
  assert.equal(isLoopbackUrl('http://192.168.1.10:4123/'), false)
  assert.equal(isLoopbackUrl('http://127.0.0.1.example.com/'), false)
  assert.equal(isLoopbackUrl('not a url'), false)
})

test('the launch token and basic-auth credentials never reach logs or the error box', () => {
  assert.equal(redact('dsh web: http://127.0.0.1:1/?token=secret&x=1'), 'dsh web: http://127.0.0.1:1/?token=<hidden>&x=1')
  assert.equal(redact('https://user:pass@host/x'), 'https://<hidden>@host/x')
  assert.equal(redact('socks5://u:p@127.0.0.1:1080'), 'socks5://<hidden>@127.0.0.1:1080')
  assert.equal(redact('nothing to hide'), 'nothing to hide')
  assert.equal(withLogTail('启动失败', 'Error: boom\n'), '启动失败:\nError: boom')
  assert.equal(withLogTail('启动失败', '   '), '启动失败')
})

test('the Host command line is the CLI boot the other shells use', () => {
  assert.deepEqual(
    hostArguments({ cli: 'C:\\r\\dsh\\lib\\bin.js', profile: 'linkbot', port: 4123 }),
    ['C:\\r\\dsh\\lib\\bin.js', '--profile', 'linkbot', '--port', '4123', '--no-open'],
  )
})

test('the Host environment describes this install and drops the parent DSH/LinkBots one', () => {
  const env = {
    PATH: 'C:\\Windows\\system32',
    DSH_HOME: 'C:\\parent\\data',
    DSH_SESSION_ID: 'parent',
    LINKBOT_PORT: '9',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.autocrlf',
    GIT_CONFIG_VALUE_0: 'true',
    KEEP_ME: 'yes',
  }
  const cleaned = hostEnvironment({
    env,
    dataDir: 'D:\\LinkBots-Elec-win7\\data',
    primaryRuntime: 'D:\\LinkBots-Elec-win7\\app\\runtime\\primary-runtime',
    pwsh: 'D:\\LinkBots-Elec-win7\\app\\runtime\\pwsh',
    preWindows8: true,
  })
  assert.equal(cleaned.DSH_HOME, 'D:\\LinkBots-Elec-win7\\data')
  assert.equal(cleaned.DSH_PRIMARY_RUNTIME, 'D:\\LinkBots-Elec-win7\\app\\runtime\\primary-runtime')
  // officecli is not shipped (DW-6), so the Host must not be pointed at a tool that is not there.
  assert.equal(cleaned.OFFICECLI_BIN, undefined)
  assert.equal(cleaned.DSH_TELEMETRY_DISABLED, '1')
  assert.equal(cleaned.DSH_SESSION_ID, undefined)
  assert.equal(cleaned.LINKBOT_PORT, undefined)
  assert.equal(cleaned.GIT_CONFIG_COUNT, undefined)
  assert.equal(cleaned.GIT_CONFIG_VALUE_0, undefined)
  assert.equal(cleaned.KEEP_ME, 'yes')
  const pathParts = cleaned.PATH.split(';')
  assert.equal(pathParts[0], 'D:\\LinkBots-Elec-win7\\app\\runtime\\pwsh')
  assert.equal(pathParts.at(-1), 'C:\\Windows\\system32')
  // The input environment is not mutated.
  assert.equal(env.DSH_HOME, 'C:\\parent\\data')
  assert.equal(env.GIT_CONFIG_COUNT, '1')
})

test('the bundled Python comes first on the Host PATH', () => {
  const cleaned = hostEnvironment({
    env: { PATH: 'C:\\Windows\\system32' },
    dataDir: 'D:\\LinkBots-Elec-win7\\data',
    python: 'D:\\LinkBots-Elec-win7\\app\\runtime\\primary-runtime\\dependencies\\python',
    pwsh: 'D:\\LinkBots-Elec-win7\\app\\runtime\\pwsh',
    preWindows8: true,
  })
  const pathParts = cleaned.PATH.split(';')
  // `python` inside the Host, its tools and the skills has to be the bundled one (the one with pywin32),
  // and the machine's own PATH is only appended - never rewritten and never registered system-wide.
  assert.equal(pathParts[0], 'D:\\LinkBots-Elec-win7\\app\\runtime\\primary-runtime\\dependencies\\python')
  assert.equal(pathParts[1], 'D:\\LinkBots-Elec-win7\\app\\runtime\\pwsh')
  assert.equal(pathParts.at(-1), 'C:\\Windows\\system32')
})

// Windows keeps PATH spelled `Path` by default: a literal cleaned.PATH would add a second variable
// that Node sorts first, and the child would see only the prepended entries, not the machine's PATH.
test('a Windows-cased Path is prepended in place instead of being shadowed by a second PATH', () => {
  const cleaned = hostEnvironment({
    env: { Path: 'C:\\Windows\\system32' },
    dataDir: 'D:\\LinkBots-Elec-win7\\data',
    python: 'D:\\LinkBots-Elec-win7\\app\\runtime\\primary-runtime\\dependencies\\python',
  })
  const pathKeys = Object.keys(cleaned).filter((key) => key.toUpperCase() === 'PATH')
  assert.deepEqual(pathKeys, ['Path'])
  assert.equal(cleaned.PATH, undefined)
  const pathParts = cleaned.Path.split(';')
  assert.equal(pathParts[0], 'D:\\LinkBots-Elec-win7\\app\\runtime\\primary-runtime\\dependencies\\python')
  assert.equal(pathParts.at(-1), 'C:\\Windows\\system32')
})

test('the pnpm shim directory and bundled node come before the machine PATH', () => {
  const shims = 'D:\\LinkBots-Elec-win7\\app\\resources\\app\\src\\shims'
  const nodeBin = 'D:\\LinkBots-Elec-win7\\app\\runtime\\primary-runtime\\dependencies\\node\\bin'
  const cleaned = hostEnvironment({
    env: { PATH: 'C:\\Windows\\system32' },
    dataDir: 'D:\\LinkBots-Elec-win7\\data',
    python: 'D:\\LinkBots-Elec-win7\\app\\runtime\\primary-runtime\\dependencies\\python',
    pnpmShimDir: shims,
    nodeBinDir: nodeBin,
    pwsh: 'D:\\LinkBots-Elec-win7\\app\\runtime\\pwsh',
    preWindows8: true,
  })
  const pathParts = cleaned.PATH.split(';')
  assert.equal(pathParts[0], 'D:\\LinkBots-Elec-win7\\app\\runtime\\primary-runtime\\dependencies\\python')
  assert.equal(pathParts[1], shims)
  assert.equal(pathParts[2], nodeBin)
  assert.equal(pathParts[3], 'D:\\LinkBots-Elec-win7\\app\\runtime\\pwsh')
  assert.equal(pathParts.at(-1), 'C:\\Windows\\system32')
})

test('the pnpm and npx shims ship beside the shell source and point at the bundled pnpm', () => {
  const dir = join(here, '..', 'src', 'shims')
  assert.equal(pnpmShimDir('D:\\LinkBots-Elec-win7\\app'), 'D:\\LinkBots-Elec-win7\\app\\resources\\app\\src\\shims')
  const pnpm = readFileSync(join(dir, 'pnpm.cmd'), 'utf8')
  assert.match(pnpm, /--expose-internals/u)
  assert.match(pnpm, /dependencies\\pnpm\\bin\\pnpm\.mjs/u)
  assert.match(pnpm, /dependencies\\node\\bin\\node\.exe/u)
  const npx = readFileSync(join(dir, 'npx.cmd'), 'utf8')
  assert.match(npx, /npx\.mjs/u)
  assert.equal(existsSync(join(dir, 'npx.mjs')), true)
  assert.equal(nodeBinDir('D:\\LinkBots-Elec-win7\\app'), 'D:\\LinkBots-Elec-win7\\app\\runtime\\primary-runtime\\dependencies\\node\\bin')
})

test('an explicit telemetry setting and no Win7 PATH prepend leave the rest alone', () => {
  const cleaned = hostEnvironment({ env: { PATH: 'C:\\x', DSH_TELEMETRY_DISABLED: '0' }, dataDir: 'D:\\data' })
  assert.equal(cleaned.DSH_TELEMETRY_DISABLED, '0')
  assert.equal(cleaned.PATH, 'C:\\x')
  assert.equal(cleaned.DSH_PRIMARY_RUNTIME, undefined)
})

test('a runtime is recognised by the DSH package inside it', () => {
  const root = mkdtempSync(join(tmpdir(), 'lbwin7-paths-'))
  const present = join(root, 'runtime', 'dsh-runtime')
  mkdirSync(join(present, 'node_modules', '@deepseek-ai', 'dsh'), { recursive: true })
  writeFileSync(join(present, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), '{"name":"@deepseek-ai/dsh"}')
  assert.equal(isRuntimeDir(present), true)
  assert.equal(isRuntimeDir(join(root, 'runtime')), false)
  assert.equal(isRuntimeDir(''), false)
  assert.equal(findRuntimeDir([join(root, 'runtime'), present]), present)
  assert.equal(findRuntimeDir([join(root, 'nope')]), undefined)
  assert.equal(cliPath(present), join(present, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'))
})

test('installed data lives beside app, a dev run under userData', () => {
  assert.equal(
    defaultDshHome({ appDir: 'D:\\LinkBots-Elec-win7\\app', userData: 'C:\\Users\\u\\AppData\\Roaming\\LinkBots-Elec-win7' }),
    'D:\\LinkBots-Elec-win7\\data',
  )
  assert.equal(
    defaultDshHome({ appDir: 'D:\\LinkBots-Elec-win7\\app\\', userData: 'C:\\u' }),
    'D:\\LinkBots-Elec-win7\\data',
  )
  assert.equal(
    defaultDshHome({ appDir: 'E:\\dsbot-work\\LinkBots-Elec-win7', userData: 'C:\\Users\\u\\AppData\\Roaming\\LinkBots-Elec-win7' }),
    'C:\\Users\\u\\AppData\\Roaming\\LinkBots-Elec-win7\\data',
  )
  assert.equal(
    defaultDshHome({ appDir: 'D:\\app', userData: 'C:\\u', env: { LINKBOTS_WIN7_DSH_HOME: 'F:\\dsh' } }),
    'F:\\dsh',
  )
})

test('Windows 7 is recognised by its version', () => {
  assert.equal(isPreWindows8('6.1.7601'), true)
  assert.equal(isPreWindows8('6.0'), true)
  assert.equal(isPreWindows8('6.2.9200'), false)
  assert.equal(isPreWindows8('10.0.22631'), false)
  assert.equal(isPreWindows8(''), false)
})

test('the preload exposes the DSH desktop marker and the boot bridge only', () => {
  /** @type {Record<string, unknown>} */
  const exposed = {}
  const electron = {
    contextBridge: { exposeInMainWorld: (name, value) => { exposed[name] = value } },
    ipcRenderer: { on: () => {}, removeListener: () => {}, invoke: async () => undefined },
  }
  const code = readFileSync(join(here, '..', 'src', 'preload.cjs'), 'utf8')
  const wrapper = runInNewContext(`(function (require, module, exports) {\n${code}\n})`, {})
  wrapper(
    (id) => {
      if (id !== 'electron') throw new Error(`preload required an unexpected module: ${id}`)
      return electron
    },
    { exports: {} },
    {},
  )
  // The marker is DSH's own signal: presence only, no protocol version (so no desktop bridges).
  assert.equal(typeof exposed.dshDesktop, 'object')
  assert.equal(Object.keys(exposed.dshDesktop).length, 0)
  assert.equal('protocolVersion' in exposed.dshDesktop, false)
  assert.deepEqual(Object.keys(exposed.linkbot).sort(), ['onStatus', 'openPath', 'retry'])
})
