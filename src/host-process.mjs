// Runs the DSH Host — the bundled Win7-patched node.exe executing the DSH CLI — and owns its
// lifetime. This is the same boot the Electron LinkBot does through its host.mjs / desktop-host,
// except the launch URL is read from the CLI's stdout instead of an IPC channel, because the
// runtime is a plain Node (LinkBots-win7 does the same from the .NET shell).
import { spawn, spawnSync } from 'node:child_process'
import { writeConsole, writeError } from './console.mjs'

const STDERR_TAIL_CHARS = 8 * 1024

// The longest unfinished line that is held back before it is written out in pieces. Output is
// written line by line, so a chunk boundary inside the launch token can never leave half a token
// unmasked; this cap only bounds memory for a line that never ends (progress output).
const HOLD_CHARS = 8 * 1024

/** `dsh web: http://127.0.0.1:<p>/?token=...` — the authenticated URL the web app prints once ready. */
const URL_LINE = /dsh web:\s*(https?:\/\/\S+)/iu

/**
 * The authenticated launch URL in one line of Host output, or undefined for any other line.
 * @param {string} line
 * @returns {string | undefined}
 */
export function findAuthenticatedUrl(line) {
  if (typeof line !== 'string' || line === '') return undefined
  const match = URL_LINE.exec(line)
  return match === null ? undefined : match[1].trimEnd()
}

/**
 * Whether a URL points at the local loopback interface only.
 * @param {string} url
 * @returns {boolean}
 */
export function isLoopbackUrl(url) {
  try {
    const host = new URL(url).hostname
    return host === '127.0.0.1' || host === '[::1]' || host === '::1' || host === 'localhost'
  } catch {
    return false
  }
}

/** The launch token in the URL the web server prints must never surface in logs or error boxes. */
export const redact = (text) => {
  let out = text
  if (out.includes('token=')) out = out.replace(/([?&]token=)[^&\s]+/gu, '$1<hidden>')
  if (out.includes('://') && out.includes('@')) out = out.replace(/((?:https?|socks(?:4a?|5h?)?):\/\/)[^/\s"'<>@]+@/giu, '$1<hidden>@')
  return out
}

// Command-line Git config inherited from a parent shell breaks DSH's terminal tool: the subprocess
// layer strips GIT_CONFIG_KEY_n but keeps GIT_CONFIG_COUNT and GIT_CONFIG_VALUE_n, and git then exits
// 128 on a missing key. The whole group is dropped at this child-env boundary; the input is not mutated.
export const scrubGitConfigEnv = (env) => Object.fromEntries(
  Object.entries(env).filter(([key]) => !/^GIT_CONFIG_(?:COUNT|PARAMETERS|(?:KEY|VALUE)_\d+)$/iu.test(key)),
)

// Environment a parent DSH/LinkBots process may have left behind describes *its* runtime, profile
// and session; the child must boot the runtime this shell ships instead.
const INHERITED_PREFIX = /^(?:DSH_|LINKBOT_)/iu

/**
 * The key a Windows environment object spells PATH with. Windows keeps the casing it was given
 * (`Path` in a default environment), so writing `cleaned.PATH` would add a second, differently
 * cased variable: Node sorts `PATH` before `Path` and the child then sees only the prepended
 * entries — the machine's own PATH is gone. Find the existing key and prepend to it in place.
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
const pathKeyOf = (env) => Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'

/**
 * The environment of the Host process.
 * @param {{ env: NodeJS.ProcessEnv, dataDir: string, primaryRuntime?: string, python?: string, pnpmShimDir?: string, nodeBinDir?: string, pwsh?: string, preWindows8?: boolean }} options
 * @returns {NodeJS.ProcessEnv}
 */
export function hostEnvironment({ env, dataDir, primaryRuntime, python, pnpmShimDir, nodeBinDir, pwsh, preWindows8 = false }) {
  const telemetry = env.DSH_TELEMETRY_DISABLED
  const cleaned = scrubGitConfigEnv(Object.fromEntries(
    Object.entries(env).filter(([key]) => !INHERITED_PREFIX.test(key)),
  ))
  cleaned.DSH_HOME = dataDir
  cleaned.DSH_TELEMETRY_DISABLED = telemetry === undefined || telemetry === '' ? '1' : telemetry
  if (primaryRuntime !== undefined && primaryRuntime !== '') cleaned.DSH_PRIMARY_RUNTIME = primaryRuntime
  const prepend = []
  // The bundled Python first: `python` inside the Host, its tools and the skills has to be the one this
  // install ships (with pywin32 in it), not whichever 3.x the machine has on PATH. Only this child's
  // environment changes; the machine's own PATH and Python launcher are left alone.
  if (python !== undefined && python !== '') prepend.push(python)
  // The shell's shim directory (src\shims: pnpm.cmd / npx.cmd pointing at the bundled pnpm) comes
  // before the machine's PATH too, so a fresh install finds pnpm and npx without Node.js installed.
  if (pnpmShimDir !== undefined && pnpmShimDir !== '') prepend.push(pnpmShimDir)
  // The bundled node.exe's directory: the .bin launchers pnpm dlx runs for a package ask for `node`.
  if (nodeBinDir !== undefined && nodeBinDir !== '') prepend.push(nodeBinDir)
  if (preWindows8 && pwsh !== undefined && pwsh !== '') prepend.push(pwsh)
  if (prepend.length > 0) {
    const key = pathKeyOf(cleaned)
    const old = cleaned[key]
    cleaned[key] = `${prepend.join(';')}${old === undefined || old === '' ? '' : `;${old}`}`
  }
  return cleaned
}

/**
 * The Host's command line: `<node.exe> <bin.js> --profile <name> --port <p> --no-open`.
 * @param {{ cli: string, profile: string, port: number }} options
 * @returns {string[]}
 */
export const hostArguments = ({ cli, profile, port }) => [cli, '--profile', profile, '--port', String(port), '--no-open']

export const hostStoppedMessage = (code, signal) => (
  typeof signal === 'string' && signal !== ''
    ? `DSH Host 已停止（退出码 ${String(code)}，信号 ${signal}）`
    : `DSH Host 已停止（退出码 ${String(code)}）`
)

// The engine's own report of a failure is on the Host's stderr; the error box gets its tail with
// the message so the real cause reaches the user.
export const withLogTail = (message, stderr) => {
  const tail = redact(stderr.trim())
  return tail === '' ? message : `${message}:\n${tail}`
}

const settlesWithin = (promise, ms) => new Promise((resolve) => {
  const timer = setTimeout(() => { resolve(false) }, ms)
  void promise.then(() => { clearTimeout(timer); resolve(true) })
})

export class HostProcess {
  #options
  #child
  #ready
  #exit
  #stderr = ''
  #stopping = false
  #failed = false
  #output = ''
  #held = { stdout: '', stderr: '' }

  /**
   * @param {{ node: string, cli: string, profile: string, port: number, cwd: string, env: NodeJS.ProcessEnv,
   *   onFailure: (error: Error) => void, output?: (stream: 'stdout' | 'stderr', text: string) => void }} options
   */
  constructor(options) { this.#options = options }

  /** @returns {Promise<{ url: string }>} the Host's launch URL */
  start() {
    this.#ready ??= new Promise((resolve, reject) => {
      const { node, cli, profile, port, cwd, env } = this.#options
      const output = this.#options.output ?? ((stream, text) => { writeConsole(stream, text) })
      const child = spawn(node, hostArguments({ cli, profile, port }), {
        cwd,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      this.#child = child
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      // The URL line can arrive split across chunks; a small line buffer keeps the match reliable.
      child.stdout.on('data', (chunk) => {
        this.#emit('stdout', chunk, output)
        this.#output = (this.#output + chunk).slice(-STDERR_TAIL_CHARS)
        // Only complete lines are considered: the last piece may still be an unfinished URL.
        const parts = this.#output.split(/\r?\n/u)
        this.#output = parts.pop() ?? ''
        for (const line of parts) {
          const url = findAuthenticatedUrl(line)
          if (url !== undefined && isLoopbackUrl(url)) {
            this.#output = ''
            resolve({ url })
            return
          }
        }
      })
      child.stderr.on('data', (chunk) => {
        this.#emit('stderr', chunk, output)
        this.#stderr = (this.#stderr + chunk).slice(-STDERR_TAIL_CHARS)
      })
      child.once('error', (error) => { this.#fail(error, reject) })
      this.#exit = new Promise((done) => {
        child.once('close', (code, signal) => {
          this.#flush(output)
          this.#fail(new Error(withLogTail(hostStoppedMessage(code, signal), this.#stderr)), reject)
          done()
        })
      })
    })
    return this.#ready
  }

  /** The Host's process id, for diagnostics (0 before the process starts). */
  get pid() { return this.#child?.pid ?? 0 }

  /**
   * Write the completed lines of one output chunk with the launch token hidden. The unfinished tail
   * waits for the next chunk, so a token split across two writes is still redacted as a whole.
   * @param {'stdout' | 'stderr'} stream
   * @param {string} chunk
   * @param {(stream: 'stdout' | 'stderr', text: string) => void} output
   */
  #emit(stream, chunk, output) {
    this.#held[stream] += chunk
    const parts = this.#held[stream].split(/\r?\n/u)
    this.#held[stream] = parts.pop() ?? ''
    for (const line of parts) output(stream, redact(`${line}\n`))
    if (this.#held[stream].length > HOLD_CHARS) {
      const overflow = this.#held[stream].length - HOLD_CHARS
      const head = this.#held[stream].slice(0, overflow)
      this.#held[stream] = this.#held[stream].slice(overflow)
      const text = redact(head)
      if (text !== '') output(stream, text)
    }
  }

  /** Write whatever is still held back; called once the process is gone. */
  #flush(output) {
    for (const stream of /** @type {const} */ (['stdout', 'stderr'])) {
      const text = redact(this.#held[stream])
      this.#held[stream] = ''
      if (text !== '') output(stream, text)
    }
  }

  /**
   * End the Host and its children: DSH spawns tools of its own (node, pwsh, python), and a plain
   * kill leaves them behind. `taskkill /T /F` is what LinkBots-win7 does on Win7, where there is no
   * process group to signal.
   */
  async stop() {
    const child = this.#child
    if (child === undefined) return
    this.#stopping = true
    // The tree first, then the process the shell holds: a Host that is gone cannot spawn new tools.
    this.#killTree(child.pid)
    try { child.kill() } catch { /* already gone */ }
    await settlesWithin(this.#exit, 5_000)
    this.#child = undefined
  }

  #killTree(pid) {
    if (typeof pid !== 'number' || pid <= 0) return
    try {
      // Synchronous on purpose: the shell is leaving, and a spawned killer that outlives the call
      // would keep the main process alive (and could kill a recycled pid later).
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } catch (error) {
      writeError(error)
    }
  }

  /** The Host's last stderr, with the launch token hidden. */
  stderrTail() { return redact(this.#stderr).trim() }

  #fail(error, reject) {
    reject(error)
    if (this.#failed || this.#stopping) return
    this.#failed = true
    this.#options.onFailure(error)
  }
}
