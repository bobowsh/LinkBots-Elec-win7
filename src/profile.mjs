// The `linkbot` profile of a fresh DSH home, and the factory plugins/skills that belong in it.
//
// DSH itself only creates a profile with `dsh plugin --profile ... add`, so a fresh install would
// stop at `profile "linkbot" does not exist`. The shell writes the three files DSH's own
// `initProfile` writes (manifest, empty patch layer, pnpm settings) and never touches an existing
// one, exactly as LinkBots-win7's ProfileBootstrap does.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PROFILE_NAME } from './paths.mjs'

/** The bundles every linkbot profile starts with. */
export const CORE_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']

const PATCH_HEADER = '# Your patch layer for this dsh profile, applied after every bundle layer:\n'
  + '# a top-level YAML array of loader patch entries.\n'

const PATCH_TEMPLATE = `${PATCH_HEADER}[]\n`

/** The bundle whose shared workspace a fresh profile points at `<data>\workspace`. */
export const BOTS_BUNDLE = '@kadaliao/dsh-bots'

/**
 * The loader patch entry that puts the dsh-bots plugin's shared workspace at this install's
 * workspace root (`<data>\workspace`). The plugin defaults it to `<DSH home>\bots\workspace`.
 *
 * A loader patch entry replaces the node's whole `config` object (it is not a deep merge), so the
 * keys the plugin's own template sets (enabled, workdirs) are spelled out again beside `workdir`.
 * @param {string} workspace
 * @returns {string}
 */
export function botsWorkspaceEntry(workspace) {
  const workdir = workspace.replace(/\\/gu, '/').replace(/'/gu, "''")
  return '- id: bots\n'
    + '  config:\n'
    + '    enabled: true\n'
    + `    workdir: '${workdir}'\n`
    + '    workdirs: {}\n'
}

/** The patch layer a fresh linkbot profile starts with when its factory ships dsh-bots. */
export function profilePatch(workspace) {
  return PATCH_HEADER + botsWorkspaceEntry(workspace)
}

/**
 * Whether a patch layer text already has an entry for the dsh-bots node (`- id: bots`): the
 * user's own then, so nothing is appended.
 * @param {string} text
 * @returns {boolean}
 */
export function hasBotsPatch(text) {
  for (const raw of text.split('\n')) {
    // Strip an inline comment first: `- id: bots # 自定义工作区` is the user's entry too.
    const line = raw.replace(/#.*$/u, '').trim()
    if (/^-\s*id\s*:\s*['"]?bots['"]?\s*$/u.test(line)) return true
  }
  return false
}

/**
 * Add the dsh-bots workspace entry to an existing profile patch layer (an upgrade): no change when
 * it already has an `id: bots` entry (the user's own). An empty layer (`[]` or blank) is replaced.
 * @param {string} text
 * @param {string} workspace
 * @returns {string}
 */
export function mergeBotsPatch(text, workspace) {
  if (hasBotsPatch(text)) return text
  const entry = botsWorkspaceEntry(workspace)
  const trimmed = text.trim()
  if (trimmed === '') return entry
  // Only the whole patch layer's placeholder is the last non-empty line reading `[]` (after
  // trimming). An indented `items: []` is a value, not the placeholder.
  const lines = text.trimEnd().split('\n')
  if (lines[lines.length - 1].trim() === '[]') {
    lines[lines.length - 1] = entry
    return lines.join('\n')
  }
  return `${text.trimEnd()}\n${entry}`
}

const PNPM_WORKSPACE = 'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n'

/**
 * The package names inside a factory `plugins` folder that are DSH bundles (they declare `dsh.bundle`).
 * The folder also holds plain library packages the bundles depend on (argparse, js-yaml, undici);
 * listing those as bundles makes DSH skip them with a warning at every boot.
 * @param {string} pluginsDir
 * @returns {string[]}
 */
export function factoryBundles(pluginsDir) {
  /** @type {string[]} */
  const names = []
  const walk = (dir, prefix) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    if (entries.some((entry) => entry.name === 'package.json' && entry.isFile())) {
      try {
        const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
        const name = manifest.name
        const isBundle = manifest.dsh?.bundle !== undefined
        if (isBundle && typeof name === 'string' && name !== '' && !names.includes(name)) names.push(name)
        return
      } catch {
        return
      }
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      walk(join(dir, entry.name), `${prefix}${entry.name}/`)
    }
  }
  walk(pluginsDir, '')
  return names
}

/** @param {string[]} bundles @returns {string} */
export function profileManifest(bundles) {
  return `${JSON.stringify({
    name: `dsh-profile-${PROFILE_NAME}`,
    private: true,
    dependencies: {},
    dsh: { profile: { bundles } },
  }, undefined, 2)}\n`
}

/**
 * Add the bundles a profile does not list yet, keeping its existing ones and their order.
 * @param {string} manifestFile
 * @param {string[]} bundles
 * @returns {boolean} whether the manifest changed
 */
export function mergeBundles(manifestFile, bundles) {
  let root
  try {
    root = JSON.parse(readFileSync(manifestFile, 'utf8'))
  } catch {
    return false
  }
  if (typeof root !== 'object' || root === null) return false
  root.dsh ??= {}
  root.dsh.profile ??= {}
  const current = Array.isArray(root.dsh.profile.bundles) ? root.dsh.profile.bundles : []
  const added = bundles.filter((bundle) => !current.includes(bundle))
  if (added.length === 0) return false
  root.dsh.profile.bundles = [...current, ...added]
  // Write beside the manifest, then swap: a crash mid-write must not leave DSH a half-written file.
  const temp = `${manifestFile}.tmp`
  writeFileSync(temp, `${JSON.stringify(root, undefined, 2)}\n`)
  try {
    renameSync(temp, manifestFile)
  } catch {
    writeFileSync(manifestFile, `${JSON.stringify(root, undefined, 2)}\n`)
  }
  return true
}

/**
 * Copy `from` into `to` without overwriting anything that is already there (an upgraded install
 * keeps whatever the user changed or installed).
 * @param {string} from
 * @param {string} to
 */
function seedTree(from, to) {
  if (!existsSync(from)) return false
  try {
    cpSync(from, to, { recursive: true, force: false, errorOnExist: false })
    return true
  } catch {
    // A blocked or partially copied factory must not keep the shell from starting.
    return false
  }
}

/**
 * Make sure the DSH home has a usable linkbot profile, and seed the bundled factory content.
 * @param {{ dataDir: string, factoryDir?: string, workspace?: string }} options
 * @returns {{ created: boolean, merged: boolean, seededPlugins: boolean, seededSkills: boolean }}
 */
export function ensureProfile({ dataDir, factoryDir, workspace }) {
  const profileDir = join(dataDir, 'profiles', PROFILE_NAME)
  mkdirSync(profileDir, { recursive: true })

  const pluginsDir = factoryDir === undefined ? undefined : join(factoryDir, 'plugins')
  const skillsDir = factoryDir === undefined ? undefined : join(factoryDir, 'skills')
  const bundles = [...CORE_BUNDLES]
  if (pluginsDir !== undefined) {
    for (const name of factoryBundles(pluginsDir)) if (!bundles.includes(name)) bundles.push(name)
  }

  const manifest = join(profileDir, 'package.json')
  let created = false
  if (!existsSync(manifest)) {
    writeFileSync(manifest, profileManifest(bundles))
    created = true
  }
  const patch = join(profileDir, 'cordis.patch.yml')
  const workspaceRoot = workspace ?? join(dataDir, 'workspace')
  const hasBots = bundles.includes(BOTS_BUNDLE)
  if (!existsSync(patch)) {
    writeFileSync(patch, hasBots ? profilePatch(workspaceRoot) : PATCH_TEMPLATE)
    created = true
  } else if (hasBots) {
    // An upgrade: point an older profile at the workspace root too, unless it has its own entry.
    try {
      const text = readFileSync(patch, 'utf8')
      const next = mergeBotsPatch(text, workspaceRoot)
      if (next !== text) {
        const temp = `${patch}.tmp`
        writeFileSync(temp, next)
        try {
          renameSync(temp, patch)
        } catch {
          writeFileSync(patch, next)
        }
      }
    } catch {
      // A blocked patch layer must not keep the shell from starting.
    }
  }
  const pnpmWorkspace = join(profileDir, 'pnpm-workspace.yaml')
  if (!existsSync(pnpmWorkspace)) { writeFileSync(pnpmWorkspace, PNPM_WORKSPACE); created = true }

  const merged = mergeBundles(manifest, bundles)
  const seededPlugins = pluginsDir !== undefined && seedTree(pluginsDir, join(profileDir, 'node_modules'))
  const seededSkills = skillsDir !== undefined && seedTree(skillsDir, join(dataDir, 'skills'))
  return { created, merged, seededPlugins, seededSkills }
}
