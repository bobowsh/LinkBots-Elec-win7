// The Host process: reading the launch URL from a real child process, hiding the token in what the
// window shows, and ending the process tree when the shell leaves.
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { HostProcess } from '../src/host-process.mjs'

const script = (body) => {
  const dir = mkdtempSync(join(tmpdir(), 'lbwin7-host-'))
  const file = join(dir, 'fake-cli.js')
  writeFileSync(file, body)
  return file
}

const hostFor = (cli, overrides = {}) => new HostProcess({
  node: process.execPath,
  cli,
  profile: 'linkbot',
  port: 4123,
  cwd: tmpdir(),
  env: { ...process.env, DSH_HOME: mkdtempSync(join(tmpdir(), 'lbwin7-home-')) },
  onFailure: () => {},
  output: () => {},
  ...overrides,
})

/** True while the pid can still be opened; used to prove nothing is left running. */
const stillRunning = (pid) => {
  if (!(pid > 0)) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Windows needs a moment before a killed pid stops opening. */
const settle = () => new Promise((resolve) => { setTimeout(resolve, 300) })

test('the launch URL is read from the Host output and the token stays out of the log', async () => {
  const cli = script([
    "process.stdout.write('starting\\n')",
    "process.stdout.write('dsh web: http://127.0.0.1:4123/?token=super-secret\\n')",
    'setInterval(() => {}, 1000)',
  ].join('\n'))
  /** @type {string[]} */
  const written = []
  const host = hostFor(cli, { output: (_stream, text) => { written.push(text) } })
  const { url } = await host.start()
  const pid = host.pid
  assert.equal(url, 'http://127.0.0.1:4123/?token=super-secret')
  assert.ok(pid > 0)
  const seen = written.join('')
  assert.equal(seen.includes('super-secret'), false)
  assert.ok(seen.includes('token=<hidden>'))
  await host.stop()
  assert.equal(host.pid, 0)
  await settle()
  assert.equal(stillRunning(pid), false, 'the Host process is gone after stop()')
})

test('the URL line is found when it is split across chunks', async () => {
  const cli = script([
    "process.stdout.write('dsh web: http://127.0.0.1:4123/?to')",
    "setTimeout(() => { process.stdout.write('ken=abc\\n') }, 120)",
    'setInterval(() => {}, 1000)',
  ].join('\n'))
  const host = hostFor(cli)
  const { url } = await host.start()
  const pid = host.pid
  assert.equal(url, 'http://127.0.0.1:4123/?token=abc')
  await host.stop()
  await settle()
  assert.equal(stillRunning(pid), false, 'the split-chunk Host is gone after stop()')
})

test('a non-loopback URL is not taken as the Host', async () => {
  const cli = script([
    "process.stdout.write('dsh web: http://10.0.0.5:4123/?token=abc\\n')",
    'setInterval(() => {}, 1000)',
  ].join('\n'))
  const host = hostFor(cli)
  const failure = new Promise((resolve) => { host.start().catch(resolve) })
  await new Promise((resolve) => setTimeout(resolve, 300))
  const pid = host.pid
  await host.stop()
  await settle()
  assert.equal(stillRunning(pid), false, 'the non-loopback Host is gone after stop()')
  const error = await failure
  // The message is `DSH Host ...` with the exit code; the Chinese wording is not asserted here.
  assert.match(String(error), /DSH Host/u)
})

test('a Host that dies before printing its URL fails with its stderr', async () => {
  const cli = script([
    "process.stderr.write('Error: profile linkbot is missing\\n')",
    'process.exit(3)',
  ].join('\n'))
  const host = hostFor(cli)
  await assert.rejects(host.start(), (error) => {
    assert.match(String(error), /3/u)
    assert.match(String(error), /profile linkbot is missing/u)
    return true
  })
  await settle()
  assert.equal(stillRunning(host.pid), false, 'the Host that failed to start is gone')
})

test('the reported failure happens once and keeps its token hidden', async () => {
  let failures = 0
  const cli = script([
    "process.stdout.write('dsh web: http://127.0.0.1:4123/?token=leak\\n')",
    "process.stderr.write('boom url=http://127.0.0.1:4123/?token=leak\\n')",
    'setTimeout(() => { process.exit(1) }, 120)',
  ].join('\n'))
  const host = hostFor(cli, { onFailure: () => { failures += 1 } })
  await host.start()
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.equal(failures, 1)
  assert.equal(host.stderrTail().includes('leak'), false)
  await host.stop()
})

test('a token split across two writes never reaches the log', async () => {
  const cli = script([
    // The split falls inside the token, exactly what a stream boundary can do.
    "process.stdout.write('dsh web: http://127.0.0.1:4123/?tok')",
    "setTimeout(() => { process.stdout.write('en=SPLIT-SECRET\\n') }, 60)",
    'setInterval(() => {}, 1000)',
  ].join('\n'))
  /** @type {string[]} */
  const written = []
  const host = hostFor(cli, { output: (_stream, text) => { written.push(text) } })
  const { url } = await host.start()
  const pid = host.pid
  assert.equal(url, 'http://127.0.0.1:4123/?token=SPLIT-SECRET')
  await host.stop()
  // Whatever was written before the URL line was resolved, or flushed at stop, must be masked.
  assert.equal(written.join('').includes('SPLIT-SECRET'), false)
  await settle()
  assert.equal(stillRunning(pid), false, 'the token-split Host is gone after stop()')
})

test('stop() ends the process tree even when the Host ignores the first kill', async () => {
  const cli = script([
    "process.stdout.write('dsh web: http://127.0.0.1:4123/?token=abc\\n')",
    // Ignore SIGTERM the way a stuck engine can, so only taskkill /T /F ends it.
    "process.on('SIGTERM', () => {})",
    'setInterval(() => {}, 1000)',
  ].join('\n'))
  const host = hostFor(cli)
  await host.start()
  const pid = host.pid
  assert.ok(pid > 0)
  await host.stop()
  assert.equal(host.pid, 0)
  await settle()
  assert.equal(stillRunning(pid), false, 'the Host process tree is gone after stop()')
})

