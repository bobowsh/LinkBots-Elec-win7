// The installer's contract, checked against the files that carry it: a double-click shows the wizard,
// only an explicit /S is silent. NSIS' `SilentInstall silent` means "always silent, whatever the
// arguments", so it must never come back - that is what a plain double-click used to do.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFileSync(join(root, path), 'utf8')

// NSIS comments start with ';' at the beginning of a line; a comment may name the very directive that
// is banned ("`silent` would mean always silent"), so only the code is inspected.
const nsisCode = read('installer/LinkBots-Elec-win7.nsi')
  .split(/\r?\n/)
  .filter((line) => !line.trimStart().startsWith(';'))
  .join('\n')

test('the installer is silent only when /S is passed', () => {
  assert.doesNotMatch(nsisCode, /^\s*SilentInstall\s+silent\b/im)
  assert.doesNotMatch(nsisCode, /^\s*SilentUnInstall\s+silent\b/im)
  assert.match(nsisCode, /^\s*SilentInstall\s+normal\b/im)
  assert.match(nsisCode, /^\s*SilentUnInstall\s+normal\b/im)
})

test('the wizard lets the user pick the folder and closes itself when done', () => {
  assert.match(nsisCode, /MUI_PAGE_DIRECTORY/)
  assert.match(nsisCode, /MUI_PAGE_INSTFILES/)
  assert.match(nsisCode, /MUI_UNPAGE_CONFIRM/)
  assert.match(nsisCode, /^\s*AutoCloseWindow\s+true\b/im)
})

test('the control panel uninstalls through the wizard, /S stays behind QuietUninstallString', () => {
  const lines = nsisCode.split(/\r?\n/)
  const uninstallString = lines.filter((line) => line.includes('"UninstallString"'))
  const quiet = lines.filter((line) => line.includes('"QuietUninstallString"'))
  assert.equal(uninstallString.length, 1, 'the installer must write UninstallString once')
  assert.equal(quiet.length, 1, 'the installer must write QuietUninstallString once')
  assert.doesNotMatch(uninstallString[0], /\/S\b/)
  assert.match(quiet[0], /\/S\b/)
})

test('build-info.json records where the package came from', () => {
  const build = read('scripts/build-installer.ps1')
  assert.match(build, /rev-parse HEAD/)
  assert.match(build, /status --porcelain/)
  assert.match(build, /worktreeClean/)
})

test('the installer releases the DSH home, profile and factory content itself', () => {
  // The wizard must not hand a half-prepared install to the first start: the DSH home is seeded at
  // build time and unpacked by the installer, and pruning keeps the file count down without touching
  // what ships.
  assert.match(nsisCode, /profiles\\linkbot\\package\.json/)
  // The tree and the seeded DSH home ride in one archive unpacked by the bundled 7z.exe.
  assert.match(nsisCode, /dist\\pack\\payload\.7z/)
  assert.match(nsisCode, /7z\.exe" x /)
  const build = read('scripts/build-installer.ps1')
  assert.match(build, /seed\.mjs/)
  assert.match(build, /--data-dir/)
  assert.match(build, /--factory-dir/)
  assert.match(build, /'app\\\*' 'data\\\*'/)
  assert.match(build, /'\*\.map'/)
  assert.match(build, /'\*\.d\.ts'/)
})

test('verify-install checks the wizard as well as /S', () => {
  const verify = read('scripts/verify-install.ps1')
  assert.match(verify, /MainWindowTitle/)
  assert.match(verify, /\/S \/D=/)
  assert.match(verify, /-ArgumentList '\/S'/)
})

test('an upgrade replaces the program and the factory content but never the user\'s DSH home', () => {
  // One payload carries app\ and the seeded data\. Three passes: app\ overwritten (-y), the factory
  // plugins/skills overwritten (-y) so a new build's plugin actually reaches an existing install, and
  // the rest of data\ only filled in (-aos) so the profile and the user's files survive.
  assert.match(nsisCode, /"app\\\*" -o"\$INSTDIR" -y/)
  assert.match(nsisCode, /"data\\profiles\\linkbot\\node_modules\\\*" "data\\skills\\\*" -o"\$INSTDIR" -y/)
  assert.match(nsisCode, /"data\\\*" -o"\$INSTDIR" -aos/)
  const verify = read('scripts/verify-install.ps1')
  assert.match(verify, /user-keep-me\.txt/)
  assert.match(verify, /a user edit/)
  assert.match(verify, /0\.0\.0-stale/)
  assert.match(verify, /pnpm-workspace\.yaml/)
  assert.match(verify, /tampered/)
})

test('a failed unpack fails the install instead of reporting success', () => {
  // 7z writes tens of thousands of files; a partial unpack must end in an exit code, not a green run.
  // All three unpack passes are checked, not only the first one.
  const checks = nsisCode.match(/Pop \$0\s*\n\s*\$\{If\} \$0 != "0"/g) ?? []
  assert.equal(checks.length, 3)
  assert.match(nsisCode, /7z 退出码 \$0/)
})

test('verify-install checks that pywin32 came along and the Windows 7 rebuilds survived', () => {
  const verify = read('scripts/verify-install.ps1')
  assert.match(verify, /import win32api, win32con, pythoncom/)
  assert.match(verify, /pywin32\.json/)
  assert.match(verify, /win7Patches/)
})

test('the README documents the wizard as the default', () => {
  const readme = read('README.md')
  const section = readme.slice(readme.indexOf('## 安装 / 卸载'), readme.indexOf('## 已知限制'))
  assert.ok(section.length > 0, 'the README must keep the install section')
  assert.match(section, /交互向导/)
  assert.match(section, /\/S/)
})
