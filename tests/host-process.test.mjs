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
  assert.equal(url, 'http://127.0.0.1:4123/?token=super-secret')
  assert.ok(host.pid > 0)
  const seen = written.join('')
  assert.equal(seen.includes('super-secret'), false)
  assert.ok(seen.includes('token=<hidden>'))
  await host.stop()
  assert.equal(host.pid, 0)
})

test('the URL line is found when it is split across chunks', async () => {
  const cli = script([
    "process.stdout.write('dsh web: http://127.0.0.1:4123/?to')",
    "setTimeout(() => { process.stdout.write('ken=abc\\n'); }, 120)",
    'setInterval(() => {}, 1000)',
  ].join('\n'))
  const host = hostFor(cli)
  const { url } = await host.start()
  assert.equal(url, 'http://127.0.0.1:4123/?token=abc')
  await host.stop()
})

test('a non-loopback URL is not taken as the Host', async () => {
  const cli = script([
    "process.stdout.write('dsh web: http://10.0.0.5:4123/?token=abc\\n')",
    'setInterval(() => {}, 1000)',
  ].join('\n'))
  const host = hostFor(cli)
  const failure = new Promise((resolve) => { host.start().catch(resolve) })
  await new Promise((resolve) => setTimeout(resolve, 300))
  await host.stop()
  const error = await failure
  assert.match(String(error), /DSH Host 已停止/u)
})

test('a Host that dies before printing its URL fails with its stderr', async () => {
  const cli = script([
    "process.stderr.write('Error: profile linkbot is missing\\n')",
    'process.exit(3)',
  ].join('\n'))
  const host = hostFor(cli)
  await assert.rejects(host.start(), (error) => {
    assert.match(String(error), /退出码 3/u)
    assert.match(String(error), /profile linkbot is missing/u)
    return true
  })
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
