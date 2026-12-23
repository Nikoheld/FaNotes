'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Writable } = require('node:stream')
const test = require('node:test')
const { runCli } = require('./fanotes-audit.cjs')
const { runTablet } = require('./tablet.cjs')

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fn-tablet-'))
test.after(() => fs.rmSync(folder, { recursive: true, force: true }))

const EMPTY_END = Buffer.concat([Buffer.from([0x50, 0x4b, 5, 6]), Buffer.alloc(18)])
const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from('the report'), EMPTY_END])
const said = (out, err = '', code = 0) => ({ code, out: Buffer.from(out), err })

/** A tablet as adb shows it. */
const tablet = ({ state = 'on', bundle = ZIP } = {}) => {
  const calls = []
  const run = async (args) => {
    calls.push(args)
    const words = args[0] === '-s' ? args.slice(2) : args
    if (words.at(-1).endsWith('/status')) return said(JSON.stringify({ format: 'fanotes-audit', state, ...(state === 'off' ? {} : { until: Date.UTC(2026, 11, 23, 9), version: '2026.12.3' }) }))
    if (words.includes('call')) { state = 'off'; return said('Result: Bundle[{state=off}]') }
    return said(bundle)
  }
  return { run, calls }
}

test('the state of the tablet, in few words', async () => {
  assert.deepEqual(await runTablet(['status'], tablet()), { ok: true, on: true, until: '2026-12-23T09:00:00.000Z', version: '2026.12.3' })
  assert.deepEqual(await runTablet([], tablet({ state: 'off' })), { ok: true, on: false })
  assert.match((await runTablet(['status'], tablet({ state: 'hidden' }))).waits, /not on the screen/u)
})

test('no command switches it on, and no call goes to the tablet for it', async () => {
  const { run, calls } = tablet({ state: 'off' })
  const answer = await runTablet(['on'], { run })
  assert.equal(answer.error.code, 'refused')
  assert.match(answer.error.do, /owner/u)
  assert.equal(calls.length, 0)
  assert.equal((await runTablet(['bundle', '--out', path.join(folder, 'off.zip')], { run })).error.code, 'audit-off')
  assert.ok(!fs.existsSync(path.join(folder, 'off.zip')))
  assert.ok(calls.flat().every((word) => !/begin|\bon\b|enable/u.test(word)), JSON.stringify(calls))
})

test('the report goes into a new file for this user alone, never over another', async () => {
  const out = path.join(folder, 'report.zip')
  const answer = await runTablet(['bundle', '--out', out, '--serial', 'emulator-5554'], tablet())
  assert.equal(answer.ok, true)
  assert.deepEqual(fs.readFileSync(out), ZIP)
  if (process.platform !== 'win32') assert.equal(fs.statSync(out).mode & 0o777, 0o600)
  fs.writeFileSync(out, 'mine')
  assert.match((await runTablet(['bundle', '--out', out], tablet())).error.message, /exists/u)
  assert.equal(fs.readFileSync(out, 'utf8'), 'mine')
})

test('an error instead of a report, or half of one, leaves no file', async () => {
  const out = path.join(folder, 'none.zip')
  for (const bundle of [Buffer.from('Error while accessing provider: java.io.FileNotFoundException: busy'), Buffer.alloc(0), ZIP.subarray(0, 20)]) assert.equal((await runTablet(['bundle', '--out', out], tablet({ bundle }))).error.code, 'failed')
  assert.equal((await runTablet(['bundle', '--out', out], tablet({ state: 'hidden' }))).error.code, 'audit-off')
  assert.ok(!fs.existsSync(out))
})

test('off ends it on the tablet', async () => {
  const { run, calls } = tablet()
  assert.deepEqual(await runTablet(['off'], { run }), { ok: true, on: false })
  assert.deepEqual(calls[0], ['exec-out', 'content', 'call', '--uri', 'content://ch.fasrv.fanotes.audit', '--method', 'off'])
})

test('what adb says about the device is not passed on', async () => {
  for (const [err, code] of [['error: no devices/emulators found', 'not-found'], ["error: device 'SECRET1' not found", 'not-found'], ['error: device unauthorized. SECRET1', 'refused'], ['error: more than one device/emulator', 'bad-request']]) {
    const answer = await runTablet(['status'], { run: async () => said('', err, 1) })
    assert.equal(answer.error.code, code, err)
    assert.ok(!JSON.stringify(answer).includes('SECRET1'))
  }
  assert.match((await runTablet(['status'], { run: async () => said('', '', null) })).error.message, /adb was not found/u)
  assert.equal((await runTablet(['status'], { run: async () => said('No such provider ada@example.com') })).error.code, 'not-found')
})

test('nothing of the command line gets further than it should', async () => {
  const { run, calls } = tablet()
  for (const words of [['shell'], ['bundle'], ['status', '--out', 'x'], ['status', '--serial'], ['status', '--serial', '-H'], ['status', '--serial', 'a;reboot'], ['status', '--uri', 'content://other'], ['off', 'now', 'please']]) assert.equal((await runTablet(words, { run })).error.code, 'bad-request', words.join(' '))
  assert.equal(calls.length, 0)
})

test('the command line passes it on', async () => {
  let text = ''
  const output = new Writable({ write(chunk, _encoding, done) { text += chunk; done() } })
  assert.equal(await runCli(['tablet', 'status'], { userData: folder, output, adb: tablet().run }), 0)
  assert.equal(JSON.parse(text).on, true)
  assert.equal(await runCli(['tablet', 'on'], { userData: folder, output, adb: tablet().run }), 1)
  assert.equal(await runCli(['tablet', 'reboot'], { userData: folder, output, adb: tablet().run }), 2)
})
