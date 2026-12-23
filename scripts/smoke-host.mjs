// Boot the shipped runtime the way the shell does, and check that the DSH web interface answers.
// This is the headless half of a smoke test: it proves node.exe + dsh-runtime + profile bootstrap
// work from the assembled tree, with no window involved.
//
//   node scripts/smoke-host.mjs [appDir]
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HostProcess, hostEnvironment } from '../src/host-process.mjs'
import { PROFILE_NAME, cliPath, findNodeExe, findRuntimeDir, nodeBinDir, pnpmShimDir, primaryRuntimeDir, pwshDir, pythonDir, runtimeCandidates } from '../src/paths.mjs'
import { ensureProfile } from '../src/profile.mjs'

const appDir = process.argv[2] ?? join(import.meta.dirname, '..', 'dist', 'stage', 'app')
const runtimeDir = findRuntimeDir(runtimeCandidates(appDir))
const node = findNodeExe(appDir)
if (runtimeDir === undefined) throw new Error(`no DSH runtime under ${appDir}`)
if (node === undefined) throw new Error(`no node.exe under ${appDir}`)

const dataDir = mkdtempSync(join(tmpdir(), 'lbwin7-smoke-'))
const workspace = join(dataDir, 'workspace')
mkdirSync(workspace, { recursive: true })
const factoryDir = join(appDir, 'factory')
const profile = ensureProfile({ dataDir, factoryDir: existsSync(factoryDir) ? factoryDir : undefined })
console.log(`profile:  created=${profile.created} merged=${profile.merged} plugins=${profile.seededPlugins} skills=${profile.seededSkills}`)
const port = Number(process.env.LINKBOTS_WIN7_SMOKE_PORT ?? 4199)

console.log(`app:      ${appDir}`)
console.log(`runtime:  ${runtimeDir}`)
console.log(`node:     ${node}`)
console.log(`dsh home: ${dataDir}`)

const host = new HostProcess({
  node,
  cli: cliPath(runtimeDir),
  profile: PROFILE_NAME,
  port,
  cwd: workspace,
  env: hostEnvironment({
    env: process.env,
    dataDir,
    primaryRuntime: primaryRuntimeDir(appDir),
    python: pythonDir(appDir),
    pnpmShimDir: pnpmShimDir(appDir),
    nodeBinDir: nodeBinDir(appDir),
    pwsh: pwshDir(appDir),
    preWindows8: false,
  }),
  onFailure: (error) => { console.error('host failure:', error.message) },
  output: (stream, text) => { if (stream === 'stderr') process.stderr.write(text) },
})

const started = Date.now()
const { url } = await host.start()
console.log(`host ready in ${Date.now() - started} ms: ${url.replace(/token=[^&]+/u, 'token=<hidden>')}`)

// DSH only hands out its session cookie to a real browser navigation (it looks at Sec-Fetch-*),
// so the smoke test navigates the same way the window does instead of making a bare GET.
const NAVIGATION = {
  headers: {
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'accept-language': 'zh-CN,zh;q=0.9',
    'user-agent': 'Mozilla/5.0 (Windows NT 6.1; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36',
    'sec-fetch-mode': 'navigate',
    'sec-fetch-site': 'none',
    'sec-fetch-user': '?1',
    'sec-fetch-dest': 'document',
    'upgrade-insecure-requests': '1',
  },
  redirect: 'manual',
}

try {
  const launch = await fetch(url, NAVIGATION)
  const cookies = (launch.headers.getSetCookie?.() ?? []).map((cookie) => cookie.split(';')[0])
  console.log(`launch URL -> ${launch.status} (${launch.headers.get('location') ?? '-'}), cookies: ${cookies.length}`)
  if (launch.status !== 303 || cookies.length === 0) process.exitCode = 1

  const origin = new URL(url).origin
  const page = await fetch(`${origin}/`, { headers: { ...NAVIGATION.headers, cookie: cookies.join('; ') } })
  const html = await page.text()
  console.log(`GET ${origin}/ with the session cookie -> ${page.status}, ${html.length} bytes of HTML`)
  if (page.status !== 200 || !html.includes('<html')) process.exitCode = 1
} finally {
  await host.stop()
}

console.log(process.exitCode === 1 ? 'SMOKE FAILED' : 'SMOKE OK')
