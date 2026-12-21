// Where this install keeps its data: the DSH home and the default workspace root.
// Both are remembered in <userData>/locations.json; LINKBOTS_WIN7_DSH_HOME and
// LINKBOTS_WIN7_WORKSPACE override them.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { defaultDshHome } from './paths.mjs'

/**
 * The remembered locations, or an empty object when there are none yet.
 * @param {string} file
 * @returns {{ dataDir?: string, workspace?: string }}
 */
export function readLocations(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return typeof parsed === 'object' && parsed !== null ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Remember the locations of this install.
 * @param {string} file
 * @param {{ dataDir: string, workspace: string }} locations
 */
export function writeLocations(file, locations) {
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify(locations, undefined, 2)}\n`)
  } catch {
    // Best-effort: a blocked user-data directory must not stop the app from starting.
  }
}

/**
 * The DSH home and workspace root of this install.
 * @param {{ file: string, appDir: string, userData: string, env?: NodeJS.ProcessEnv }} options
 * @returns {{ dataDir: string, workspace: string }}
 */
export function resolveLocations({ file, appDir, userData, env = {} }) {
  const remembered = readLocations(file)
  const dataDir = env.LINKBOTS_WIN7_DSH_HOME || remembered.dataDir || defaultDshHome({ appDir, userData, env })
  const workspace = env.LINKBOTS_WIN7_WORKSPACE || remembered.workspace || `${dataDir}/workspace`
  return { dataDir, workspace }
}
