// Fetch the pinned pywin32 wheel into dist\thirdparty\pywin32, for the offline vendor step.
// The payload never installs from the network: this runs on the build machine, and
// scripts\vendor-pywin32.ps1 only ever unpacks the verified file.
//
//   node --use-system-ca scripts\fetch-pywin32.mjs [--offline]
//
// --offline never touches the network: it succeeds only when the pinned wheel is already there.
// (Plain node fetch needs --use-system-ca on this machine; without it the TLS handshake fails.)
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const lock = JSON.parse(readFileSync(join(root, 'scripts', 'pywin32.lock.json'), 'utf8'))
const outDir = process.env.PYWIN32_OUT_DIR || join(root, 'dist', 'thirdparty', 'pywin32')
const target = join(outDir, lock.package.wheel)
const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')

if (existsSync(target)) {
  const digest = sha256(readFileSync(target))
  if (digest === lock.package.sha256) {
    console.log(`pywin32: ${lock.package.wheel} is already vendored (${lock.package.bytes} B, sha256 matches)`)
    process.exit(0)
  }
  console.log(`pywin32: ${target} does not match the pinned sha256 (${digest}); fetching it again`)
}
if (process.argv.includes('--offline')) {
  throw new Error(`${target} is missing or does not match the pinned sha256; rerun without --offline`)
}

mkdirSync(outDir, { recursive: true })
const requested = lock.indexes.join(', ')
for (const index of lock.indexes) {
  try {
    // The simple index lists one anchor per file; the wheel name is the text, the href the file.
    const page = await (await fetch(new URL('pywin32/', index))).text()
    const href = [...page.matchAll(/href="([^"]+)"/gu)]
      .map((match) => match[1])
      .find((candidate) => decodeURIComponent(candidate.split('/').pop() ?? '') === lock.package.wheel)
    if (href === undefined) {
      console.log(`pywin32: ${index} lists no ${lock.package.wheel}`)
      continue
    }
    const fileUrl = new URL(href, new URL('pywin32/', index))
    const body = Buffer.from(await (await fetch(fileUrl)).arrayBuffer())
    const digest = sha256(body)
    if (digest !== lock.package.sha256) {
      console.log(`pywin32: ${index} served a file whose sha256 is ${digest}, not the pinned one`)
      continue
    }
    writeFileSync(target, body)
    console.log(`pywin32: fetched ${lock.package.wheel} from ${index} (${body.length} B, sha256 ${digest})`)
    process.exit(0)
  } catch (error) {
    console.log(`pywin32: ${index} failed: ${error.message}`)
  }
}
throw new Error(`no mirror served the pinned wheel (tried ${requested}); place ${lock.package.wheel} in ${outDir} yourself`)
