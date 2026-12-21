// The linkbot profile of a fresh DSH home: the three files DSH itself writes, the bundles the
// factory content needs, and the seeding that must never overwrite what a user changed.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { CORE_BUNDLES, ensureProfile, factoryBundles, mergeBundles, profileManifest } from '../src/profile.mjs'

const temp = () => mkdtempSync(join(tmpdir(), 'lbwin7-profile-'))

/** A factory tree with one scoped and one plain bundle, a plain library they depend on, one skill. */
function factory() {
  const root = temp()
  const write = (rel, body) => {
    const file = join(root, rel)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, body)
  }
  write('plugins/@scope/one/package.json', '{"name":"@scope/one","dsh":{"bundle":"dist/index.js"}}')
  write('plugins/plain/package.json', '{"name":"plain-plugin","dsh":{"bundle":"index.js"}}')
  write('plugins/plain/index.js', 'export default 1\n')
  // A library inside the factory, not a bundle: DSH would skip it with a warning every boot.
  write('plugins/library/package.json', '{"name":"a-library"}')
  write('skills/demo/SKILL.md', '# demo\n')
  return root
}

test('factory bundles are the plugins that declare dsh.bundle, scoped names included', () => {
  assert.deepEqual(factoryBundles(join(factory(), 'plugins')).sort(), ['@scope/one', 'plain-plugin'])
  assert.deepEqual(factoryBundles(join(temp(), 'missing')), [])
})

test('the manifest keeps DSH 0.3.0 profile shape', () => {
  const parsed = JSON.parse(profileManifest(CORE_BUNDLES))
  assert.equal(parsed.name, 'dsh-profile-linkbot')
  assert.equal(parsed.private, true)
  assert.deepEqual(parsed.dependencies, {})
  assert.deepEqual(parsed.dsh.profile.bundles, CORE_BUNDLES)
})

test('a fresh home gets the profile files and the factory content', () => {
  const dataDir = join(temp(), 'data')
  const marks = ensureProfile({ dataDir, factoryDir: factory() })
  assert.deepEqual(marks, { created: true, merged: false, seededPlugins: true, seededSkills: true })

  const profileDir = join(dataDir, 'profiles', 'linkbot')
  const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
  assert.deepEqual(manifest.dsh.profile.bundles, [...CORE_BUNDLES, '@scope/one', 'plain-plugin'])
  assert.equal(existsSync(join(profileDir, 'cordis.patch.yml')), true)
  assert.equal(existsSync(join(profileDir, 'pnpm-workspace.yaml')), true)
  assert.equal(existsSync(join(profileDir, 'node_modules', 'plain', 'index.js')), true)
  assert.equal(existsSync(join(profileDir, 'node_modules', '@scope', 'one', 'package.json')), true)
  assert.equal(existsSync(join(dataDir, 'skills', 'demo', 'SKILL.md')), true)
})

test('a second start changes nothing', () => {
  const dataDir = join(temp(), 'data')
  const factoryDir = factory()
  ensureProfile({ dataDir, factoryDir })
  const marks = ensureProfile({ dataDir, factoryDir })
  assert.deepEqual(marks, { created: false, merged: false, seededPlugins: true, seededSkills: true })
})

test('a user changed file survives a later start', () => {
  const dataDir = join(temp(), 'data')
  const factoryDir = factory()
  ensureProfile({ dataDir, factoryDir })
  const edited = join(dataDir, 'profiles', 'linkbot', 'node_modules', 'plain', 'index.js')
  writeFileSync(edited, 'export default 2\n')
  ensureProfile({ dataDir, factoryDir })
  assert.equal(readFileSync(edited, 'utf8'), 'export default 2\n')
})

test('a profile from an earlier build gains the new factory bundles, keeping its order', () => {
  const dataDir = join(temp(), 'data')
  const profileDir = join(dataDir, 'profiles', 'linkbot')
  mkdirSync(profileDir, { recursive: true })
  const old = { name: 'dsh-profile-linkbot', private: true, dependencies: {}, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'mine'] } } }
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify(old))
  writeFileSync(join(profileDir, 'cordis.patch.yml'), '[]\n')
  writeFileSync(join(profileDir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')

  const marks = ensureProfile({ dataDir, factoryDir: factory() })
  assert.equal(marks.created, false)
  assert.equal(marks.merged, true)
  const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
  assert.deepEqual(manifest.dsh.profile.bundles, [
    '@deepseek-ai/dsh-base',
    'mine',
    '@deepseek-ai/dsh-web-app',
    '@scope/one',
    'plain-plugin',
  ])
  // Nothing else in the user's manifest was dropped.
  assert.equal(manifest.name, 'dsh-profile-linkbot')
})

test('an unreadable manifest is left exactly as it was', () => {
  const dataDir = join(temp(), 'data')
  const profileDir = join(dataDir, 'profiles', 'linkbot')
  mkdirSync(profileDir, { recursive: true })
  const file = join(profileDir, 'package.json')
  writeFileSync(file, '{ not json')
  ensureProfile({ dataDir, factoryDir: factory() })
  assert.equal(readFileSync(file, 'utf8'), '{ not json')
  assert.deepEqual(readdirSync(profileDir).sort(), ['cordis.patch.yml', 'node_modules', 'package.json', 'pnpm-workspace.yaml'])
})

test('no factory folder (a dev run) still yields a usable profile', () => {
  const dataDir = join(temp(), 'data')
  const marks = ensureProfile({ dataDir })
  assert.deepEqual(marks, { created: true, merged: false, seededPlugins: false, seededSkills: false })
  const manifest = JSON.parse(readFileSync(join(dataDir, 'profiles', 'linkbot', 'package.json'), 'utf8'))
  assert.deepEqual(manifest.dsh.profile.bundles, CORE_BUNDLES)
})

test('mergeBundles reports no change when every bundle is already listed', () => {
  const dataDir = join(temp(), 'data')
  ensureProfile({ dataDir, factoryDir: factory() })
  const file = join(dataDir, 'profiles', 'linkbot', 'package.json')
  assert.equal(mergeBundles(file, ['@deepseek-ai/dsh-base']), false)
})
