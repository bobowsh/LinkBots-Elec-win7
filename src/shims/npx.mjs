// npx shim for the Host's PATH: `npx [-y|--yes] <pkg> [args...]` -> the bundled pnpm's dlx.
// dsh-bots starts its app catalog with `npx -y <pkg>`; the bundled pnpm has no npx of its own.
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pnpm = join(here, '..', '..', '..', '..', 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs')

const args = process.argv.slice(2)
while (args.length > 0 && (args[0] === '-y' || args[0] === '--yes')) args.shift()

const result = spawnSync(process.execPath, ['--expose-internals', pnpm, 'dlx', ...args], { stdio: 'inherit' })
if (result.error !== undefined) {
  console.error(result.error.message)
  process.exit(1)
}
process.exit(result.status ?? 1)
