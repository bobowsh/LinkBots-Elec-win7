// Install-time seeding: put the DSH home, the `linkbot` profile and the bundled plugins/skills in place
// from the installer, so the first start of the shell only has to boot.
//
//   node src\seed.mjs --data-dir <install>\data --factory-dir <install>\app\factory
//
// The same idempotent step still runs at every start (src/main.mjs): it only fills in what is missing,
// so an upgrade that ships new factory plugins or skills releases them without touching the user's own.
import { ensureProfile } from './profile.mjs'

const args = process.argv.slice(2)
const option = (name) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

const dataDir = option('--data-dir')
const factoryDir = option('--factory-dir')
if (dataDir === undefined || factoryDir === undefined) {
  console.error('usage: node src/seed.mjs --data-dir <dir> --factory-dir <dir>')
  process.exit(2)
}

const result = ensureProfile({ dataDir, factoryDir })
console.log(JSON.stringify(result))
