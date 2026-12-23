// Where this install keeps its files and how it finds the DSH runtime it ships.
//
// The shell is self-contained: next to the exe there is `runtime\` (Win7-patched node.exe under
// `primary-runtime\`, the DSH tree under `dsh-runtime\`, PowerShell 7 under `pwsh\`) and `factory\`
// (bundled plugins and skills, seeded into the DSH home on first start). The LibreOffice engine and
// officecli are deliberately not shipped (DW-6).
// Its own state lives beside the install ( `<install root>\data` ), mirroring LinkBots-win7.
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The DSH profile this shell boots; the same name the Electron and WebView2 shells use. */
export const PROFILE_NAME = 'linkbot'

/** The source folder of the shell ( `src\` in the repository). */
export const SOURCE_DIR = dirname(fileURLToPath(import.meta.url))

/**
 * True when `dir` holds an unpacked DSH installation.
 * @param {string} dir
 * @returns {boolean}
 */
export function isRuntimeDir(dir) {
  if (typeof dir !== 'string' || dir === '') return false
  return existsSync(join(dir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
}

/**
 * The first candidate that holds an unpacked DSH installation, or undefined.
 * @param {string[]} candidates
 * @returns {string | undefined}
 */
export function findRuntimeDir(candidates) {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || candidate === '') continue
    if (isRuntimeDir(candidate)) return candidate
  }
  return undefined
}

/**
 * Where the DSH runtime may be, most specific first.
 * @param {string} appDir
 * @returns {string[]}
 */
export function runtimeCandidates(appDir) {
  return [join(appDir, 'runtime', 'dsh-runtime'), join(appDir, 'runtime')]
}

/**
 * The bundled Win7-patched node.exe under primary-runtime, else `node` from PATH.
 * @param {string} appDir
 * @param {string} [fallback]
 * @returns {string | undefined}
 */
export function findNodeExe(appDir, fallback) {
  const bundled = join(appDir, 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node.exe')
  if (existsSync(bundled)) return bundled
  return fallback
}

/**
 * The DSH CLI entry inside an unpacked runtime.
 * @param {string} runtimeDir
 * @returns {string}
 */
export function cliPath(runtimeDir) {
  return join(runtimeDir, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
}

/** The dsh-win7 patched primary runtime (node, pnpm, Python): `runtime\primary-runtime`. @param {string} appDir */
export const primaryRuntimeDir = (appDir) => join(appDir, 'runtime', 'primary-runtime')

/** The bundled PowerShell 7, prepended to PATH on Win7 as the Electron shell does. @param {string} appDir */
export const pwshDir = (appDir) => join(appDir, 'runtime', 'pwsh')

/**
 * The directory holding this shell's `pnpm.cmd` / `npx.cmd` shims: `resources\app\src\shims` under
 * the install's `app` folder. Prepended to the Host's PATH so `pnpm` and `npx` reach the bundled
 * pnpm in `runtime\primary-runtime\dependencies\pnpm` even on a fresh install that has no Node.js of
 * its own. Taking appDir (not the module's own folder) keeps a source/dev run — where that folder
 * is not there — from prepending a shim whose relative runtime path would not resolve.
 * @param {string} appDir
 * @returns {string}
 */
export const pnpmShimDir = (appDir) => join(appDir, 'resources', 'app', 'src', 'shims')

/**
 * The directory of the bundled node.exe: `runtime\primary-runtime\dependencies\node\bin`. Prepended
 * to the Host's PATH so `node` in a tool (and the .bin launchers `pnpm dlx` runs for a package) is
 * this install's node, not whatever the machine happens to have.
 * @param {string} appDir
 * @returns {string}
 */
export const nodeBinDir = (appDir) => join(appDir, 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin')

/**
 * The interpreter that ships inside the primary runtime: `runtime\primary-runtime\dependencies\python`.
 * Prepended to the Host's PATH, so `python` in a tool or a skill is this one (with pywin32 in it) and
 * not whatever the machine happens to have installed.
 * @param {string} appDir
 * @returns {string}
 */
export const pythonDir = (appDir) => join(appDir, 'runtime', 'primary-runtime', 'dependencies', 'python')

/**
 * The DSH home of this install: an env override, else the `data` folder beside `app` — an exe in
 * `D:\LinkBots-Elec-win7\app` gets `D:\LinkBots-Elec-win7\data`. Anywhere else (a dev run) it is
 * `userData\data`.
 * @param {{ appDir: string, userData: string, env?: NodeJS.ProcessEnv }} options
 * @returns {string}
 */
export function defaultDshHome({ appDir, userData, env = {} }) {
  const configured = firstEnv(env, 'LINKBOTS_WIN7_DSH_HOME', 'LINKBOTS_ELEC_WIN7_DSH_HOME')
  if (configured !== undefined) return configured
  const trimmed = appDir.replace(/[\\/]+$/u, '')
  if (/[\\/]app$/iu.test(trimmed)) return join(dirname(trimmed), 'data')
  return join(userData, 'data')
}

/**
 * True on Windows 7 / Windows Server 2008 R2 (version 6.1).
 * @param {string} [release]
 * @returns {boolean}
 */
export function isPreWindows8(release = '') {
  const [major, minor] = release.split('.').map(Number)
  return major === 6 && Number.isFinite(minor) && minor < 2
}

/**
 * The first non-empty value among the environment variable names.
 * @param {NodeJS.ProcessEnv} read
 * @param {...string} names
 * @returns {string | undefined}
 */
export function firstEnv(read, ...names) {
  for (const name of names) {
    const value = read?.[name]
    if (typeof value === 'string' && value !== '') return value
  }
  return undefined
}
