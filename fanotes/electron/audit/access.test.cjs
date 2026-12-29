'use strict'

// The access for an agent: who can begin it, what it is bound to, how it ends, and what the log keeps. Without the app;
// the switch, the bar and the dialog in the real one: scripts/check-audit-access-app.mjs.

const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { PassThrough } = require('node:stream')
const test = require('node:test')
const { createAccessHost } = require('./access-host.cjs')
const { LIMITS, WITH_TEXT, accessFolder, createAccessLog, nameOf, summaryOf } = require('./access-log.cjs')
const { ERRORS, failure } = require('./core.cjs')
const { runCli } = require('./fanotes-audit.cjs')
const { createPermission, ownVersion } = require('./permission.cjs')
const { CHOICES, ENDS, LONGEST_MS, createProfileInside, endOf, isOpen, markFile, newSession, openSession, profileInside, readSession, sessionFile, writeSession } = require('./session.cjs')
const { TOOL_FILES, copyTool, toolFolder } = require('./tool-copy.cjs')
const { TOOLS } = require('./tools.cjs')

const WINDOWS = process.platform === 'win32'
const HOUR = 3_600_000
const script = path.join(__dirname, 'fanotes-audit.cjs')
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
/** `ms`: of time in which this process has its turn. When the whole machine stands still, the app cannot look either. */
const until = async (check, what, ms = 5000) => {
  let spent = 0
  let last = performance.now()
  while (!check()) {
    if (spent > ms) throw new Error(`It did not happen: ${what}`)
    await sleep(10)
    const now = performance.now()
    spent += Math.min(100, now - last)
    last = now
  }
}

/** A profile beside a vault with one note. `inside`: in it instead. */
const setup = (context, { inside = false } = {}) => {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes access ')))
  context.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }))
  const vault = path.join(base, 'Notizen')
  const profile = inside ? path.join(vault, 'AppData', 'FaNotes') : path.join(base, 'FaNotes')
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 })
  fs.mkdirSync(vault, { recursive: true })
  fs.writeFileSync(path.join(vault, 'Geheimplan.md'), '# Geheimplan\n\nTagebuch von Lena.\n')
  const config = (value) => fs.writeFileSync(path.join(profile, 'config.json'), JSON.stringify(value))
  config({ version: 3, vaultPath: vault, settings: {} })
  return { base, vault, profile, config }
}
/** The app's side of it. `answer`: what the owner says to the question. */
const appOf = (context, area, more = {}) => {
  const seen = { asked: [], states: [], journal: [], begun: 0 }
  const host = createAccessHost({
    userData: () => area.profile, version: ownVersion(), confirm: async (question) => { seen.asked.push(question); return more.answer ?? true },
    begun: () => { seen.begun += 1 }, changed: (state) => seen.states.push(state), record: (event, details) => seen.journal.push([event, details]), ...more,
  })
  context.after(() => host.close())
  return { host, seen }
}
/** Every line of the log as it stands in the files, the oldest first. */
const lines = (area) => {
  const folder = accessFolder(area.profile)
  let days = []
  try { days = fs.readdirSync(folder).filter((name) => name.endsWith('.jsonl')).sort() } catch { return [] }
  return days.flatMap((name) => fs.readFileSync(path.join(folder, name), 'utf8').split('\n')).flatMap((line) => { try { return line ? [JSON.parse(line)] : [] } catch { return [] } })
}
const cli = async (area, argv, more = {}) => {
  const output = new PassThrough()
  const parts = []
  output.on('data', (part) => parts.push(part))
  const exit = await runCli(argv, { userData: area.profile, output, ...more })
  const text = Buffer.concat(parts).toString('utf8')
  let json = null
  try { json = JSON.parse(text) } catch { /* to read */ }
  return { exit, text, json }
}
/** A session that did not come from the app. `mark`: with the mark of the app, as in a copy made while it was on. */
const plant = (area, change = {}, mode = 0o600, mark = true) => {
  const session = { ...newSession({ now: Date.now(), minutes: 60, version: ownVersion(), vaultPath: area.vault }), ...change }
  fs.mkdirSync(path.dirname(sessionFile(area.profile)), { recursive: true, mode: 0o700 })
  fs.writeFileSync(sessionFile(area.profile), JSON.stringify(session))
  fs.chmodSync(sessionFile(area.profile), mode)
  if (mark) fs.writeFileSync(markFile(area.profile), createHash('sha256').update(JSON.stringify(session)).digest('hex'), { mode: 0o600 })
  else fs.rmSync(markFile(area.profile), { force: true })
  return session
}

test('off by default; the owner says yes; one stop ends it', { timeout: 20_000 }, async (context) => {
  const area = setup(context)
  const { host, seen } = appOf(context, area)
  host.open()
  assert.deepEqual(host.state(), { on: false })
  assert.equal(readSession(area.profile), null)
  const off = await cli(area, ['vault-overview'])
  assert.deepEqual([off.exit, off.json], [1, failure('audit-off')])
  assert.match(off.json.error.do, /Only the owner/u)

  assert.equal(await host.begin(60), true)
  assert.equal(seen.asked.length, 1)
  assert.equal(host.state().until, seen.asked[0].until, 'the end time the owner has read')
  assert.ok(HOUR - (host.state().until - host.state().from) < 2000)
  assert.deepEqual([seen.begun, seen.states.length, seen.states[0].on, seen.journal[0]], [1, 1, true, ['access-on', { minutes: 60 }]])
  const answer = await cli(area, ['vault-overview', '--json'])
  assert.deepEqual([answer.exit, answer.json.data.notes], [0, 1])
  const { json: status } = await cli(area, ['status'])
  assert.deepEqual([status.on, Date.parse(status.until)], [true, host.state().until])
  // A second click asks nothing and changes nothing.
  const before = host.state()
  assert.equal(await host.begin(480), true)
  assert.deepEqual([seen.asked.length, host.state()], [1, before])

  assert.deepEqual(host.stop(), { on: false })
  const stopped = await cli(area, ['vault-overview'])
  assert.deepEqual(stopped.json, failure('stopped-by-owner'))
  assert.deepEqual(lines(area).map((line) => [line.k, line.reason ?? line.tool ?? null]), [['start', null], ['call', 'vault_overview'], ['end', 'stopped-by-owner']])
  assert.deepEqual([seen.states.at(-1), seen.journal.at(-1)], [{ on: false }, ['access-off', { reason: 'stopped-by-owner' }]])
  assert.deepEqual(host.stop(), { on: false }, 'a second click does no harm')
  assert.equal(lines(area).length, 3)
})

test('without a yes there is nothing: no, a closed dialog, an error, another time', { timeout: 20_000 }, async (context) => {
  const area = setup(context)
  for (const answer of [false, undefined, null, 1, 'true', { response: 1 }]) {
    const { host } = appOf(context, area, { confirm: async () => answer })
    host.open()
    assert.equal(await host.begin(15), false, String(answer))
    host.close()
  }
  const { host, seen } = appOf(context, area, { confirm: async () => { throw new Error('no window') } })
  await assert.rejects(host.begin(15))
  for (const odd of [undefined, 0, 1, '60', 60.5, 1440, Infinity, NaN, { valueOf: () => 60 }]) await assert.rejects(host.begin(odd), TypeError)
  assert.deepEqual([seen.states.length, readSession(area.profile), fs.existsSync(accessFolder(area.profile))], [0, null, false])
  // Two clicks at once: one question.
  let say
  const slow = appOf(context, area, { confirm: () => new Promise((done) => { say = done }) })
  slow.host.open()
  const first = slow.host.begin(15)
  assert.equal(await slow.host.begin(15), false)
  await until(() => say, 'the question')
  say(true)
  assert.equal(await first, true)
  slow.host.stop()
})

test('the tool can end the access and never begin it', { timeout: 30_000 }, async (context) => {
  const area = setup(context)
  const env = { ...process.env, FANOTES_AUDIT: 'on', XDG_CONFIG_HOME: area.base, APPDATA: area.base, HOME: area.base }
  for (const argv of [['on'], ['on', '--for', '8h'], ['--audit', 'on'], ['fanotes://audit/on'], ['fanotes://share/x', '--audit', 'on'], ['--audit=on'], ['mcp', '--on'], ['off'], ['status', 'on'], ['extend'], [`--user-data-dir=${area.profile}`, 'on']]) {
    const { status } = spawnSync(process.execPath, [script, ...argv], { env, input: '', encoding: 'utf8', timeout: 10_000 })
    assert.notEqual(status, null, argv.join(' '))
    assert.equal(fs.existsSync(sessionFile(area.profile)), false, argv.join(' '))
  }
  const on = await cli(area, ['on'])
  assert.deepEqual([on.exit, on.json.error.code], [1, 'refused'])
  assert.match(on.json.error.do, /Only the owner/u)

  const { host, seen } = appOf(context, area)
  host.open()
  await host.begin(15)
  // The real program, from a folder whose name has a space, as an agent starts it.
  const real = spawnSync(process.execPath, [script, 'status'], { env, encoding: 'utf8', timeout: 10_000 })
  if (process.platform === 'linux') assert.equal(JSON.parse(real.stdout).on, true, real.stdout + real.stderr)
  assert.deepEqual((await cli(area, ['off'])).json, { ok: true, on: false })
  await until(() => !host.state().on, 'the app sees the end')
  assert.deepEqual([seen.states.at(-1).on, seen.journal.at(-1)], [false, ['access-off', { reason: 'off' }]])
  assert.deepEqual(lines(area).map((line) => line.reason ?? line.k), ['start', 'off'])
  assert.equal((await cli(area, ['overview'])).json.error.code, 'audit-off')
})

test('while the app runs, an access it did not begin is ended at once', { timeout: 20_000 }, async (context) => {
  const area = setup(context)
  const { host, seen } = appOf(context, area)
  host.open()
  const session = plant(area)
  await until(() => readSession(area.profile)?.session.on === false, 'the planted file is ended')
  assert.equal(readSession(area.profile).session.reason, 'not-from-here')
  assert.deepEqual([host.state(), seen.asked.length], [{ on: false }, 0])
  assert.equal((await cli(area, ['overview'])).json.error.code, 'audit-off')
  // The same for one that is on: longer than the owner said.
  await host.begin(15)
  const own = readSession(area.profile).session
  writeSession(area.profile, { ...own, until: own.until + 6 * HOUR })
  await until(() => !host.state().on, 'the changed one is ended')
  assert.deepEqual(lines(area).map((line) => [line.k, line.reason]), [['end', 'not-from-here'], ['start', undefined], ['end', 'not-from-here']])
  assert.equal(lines(area)[0].s, session.id)
  // And a file that is taken away.
  await host.begin(15)
  fs.unlinkSync(sessionFile(area.profile))
  await until(() => !host.state().on, 'the missing one is noticed')
  assert.equal(lines(area).at(-1).reason, 'removed')
})

test('closing FaNotes ends it; after a crash it goes on and is shown again', { timeout: 20_000 }, async (context) => {
  const area = setup(context)
  const first = appOf(context, area)
  first.host.open()
  await first.host.begin(60)
  const state = first.host.state()
  const kept = fs.readFileSync(sessionFile(area.profile))
  // A crash: nothing is written, and the tool still answers.
  first.host.close()
  assert.equal((await cli(area, ['overview'])).exit, 0, 'after a crash')
  const second = appOf(context, area)
  second.host.open()
  assert.deepEqual([second.host.state(), second.seen.states.at(-1)], [state, state])
  // A second start only wakes the first one: it never opened this and must not end it.
  const waking = appOf(context, area)
  waking.host.quit()
  waking.host.close()
  assert.equal((await cli(area, ['overview'])).exit, 0, 'a second start')
  // The owner closes the app.
  second.host.quit()
  second.host.close()
  assert.deepEqual([readSession(area.profile).session.reason, lines(area).at(-1).reason, fs.existsSync(markFile(area.profile))], ['closed', 'closed', false])
  assert.equal((await cli(area, ['overview'])).json.error.code, 'audit-off')
  // Put back while the app is closed: no answer, and the next start ends it and says so.
  fs.writeFileSync(sessionFile(area.profile), kept, { mode: 0o600 })
  assert.equal((await cli(area, ['overview'])).json.error.code, 'audit-off')
  const third = appOf(context, area)
  third.host.open()
  assert.deepEqual([third.host.state(), readSession(area.profile).session.reason], [{ on: false }, 'not-from-here'])
  assert.deepEqual((await third.host.status()).entries.map((entry) => entry.reason).slice(0, 2), ['not-from-here', 'closed'])
  third.host.quit()
  third.host.close()
  // An unclear mark is none.
  for (const mark of ['', 'x', 'true', '{}', '0'.repeat(64)]) {
    plant(area)
    fs.writeFileSync(markFile(area.profile), mark)
    assert.equal((await createPermission({ userData: area.profile })()).ok, undefined, mark)
    const later = appOf(context, area)
    later.host.open()
    assert.deepEqual([later.host.state().on, readSession(area.profile).session.reason], [false, 'not-from-here'], mark)
    later.host.close()
  }
  for (const [change, reason] of [[{ now: () => Date.now() + 61 * 60_000 }, 'expired'], [{ version: '2099.1.0' }, 'updated']]) {
    plant(area)
    const later = appOf(context, area, change)
    later.host.open()
    assert.deepEqual([later.host.state(), readSession(area.profile).session.reason], [{ on: false }, reason])
    later.host.close()
  }
  assert.equal((await cli(area, ['overview'])).json.error.code, 'other-version')
  // However it ended, its mark is gone.
  const last = appOf(context, area)
  last.host.open()
  await last.host.begin(15)
  assert.equal(isOpen(area.profile, readSession(area.profile).raw), true)
  fs.unlinkSync(sessionFile(area.profile))
  await until(() => !last.host.state().on, 'its file is gone')
  assert.equal(fs.existsSync(markFile(area.profile)), false)
  await last.host.begin(15)
  await cli(area, ['off'])
  assert.equal(fs.existsSync(markFile(area.profile)), false)
})

test('a folder .audit that is moved, deleted or put back brings no access that nobody sees', { timeout: 30_000 }, async (context) => {
  const area = setup(context)
  const folder = path.dirname(sessionFile(area.profile))
  const { host } = appOf(context, area, { folderMs: 200 })
  host.open()
  await host.begin(60)
  // A backup of a profile whose access is on: with its mark.
  const backup = path.join(area.base, 'backup')
  fs.cpSync(area.profile, backup, { recursive: true, preserveTimestamps: true })
  fs.chmodSync(path.join(backup, '.audit'), 0o700)
  host.stop()
  const ended = async (what) => {
    await until(() => readSession(area.profile)?.session.on === false, what)
    assert.deepEqual([readSession(area.profile).session.reason, host.state().on, fs.existsSync(markFile(area.profile))], ['not-from-here', false, false], what)
    assert.equal((await cli(area, ['overview'])).json.error.code, 'audit-off')
  }
  const back = () => { fs.cpSync(path.join(backup, '.audit'), folder, { recursive: true }); fs.chmodSync(folder, 0o700) }
  fs.renameSync(folder, `${folder}-old`)
  await sleep(100)
  back()
  await ended('the folder was moved')
  fs.rmSync(folder, { recursive: true, maxRetries: 5 })
  await sleep(100)
  back()
  await ended('the folder was deleted')
  // The whole profile: the system reports nothing about .audit then.
  if (!WINDOWS) {
    fs.renameSync(area.profile, `${area.profile}-old`)
    await sleep(500)
    assert.equal(fs.existsSync(area.profile), false, 'nothing is put where the backup has to go')
    fs.renameSync(backup, area.profile)
    await ended('the profile was replaced')
  }
  // And it can be switched on again, and is noticed again.
  assert.equal(await host.begin(15), true)
  fs.unlinkSync(sessionFile(area.profile))
  await until(() => !host.state().on, 'the new folder is watched')
})

/**
 * How a system tells that the watched folder was deleted or moved. Linux: its name. Windows with the libuv of today (1.51): its whole
 * path, when it was deleted; before, and in the documentation of Node, the error EPERM; nothing when it was moved.
 */
const told = {
  'as this system says it': undefined,
  'its whole path': (tell, own, folder) => tell('rename', path.toNamespacedPath(folder)),
  'the error EPERM': (_tell, own) => own.emit('error', Object.assign(new Error('EPERM: operation not permitted, watch'), { code: 'EPERM' })),
  'its whole path, then the error': (tell, own, folder) => { tell('rename', folder); setImmediate(() => own.emit('error', new Error('EPERM'))) },
}
const watchBy = (say) => say && ((folder, options, tell) => {
  const own = fs.watch(folder, options, (event, changed) => { if (changed && path.basename(String(changed)) === path.basename(folder)) say(tell, own, folder); else tell(event, changed) })
  // One that is closed already says nothing to anybody.
  own.on('error', () => {})
  return own
})
/** Copies of both files, as a backup has them while an access is on. */
const bothOf = (area) => { const files = [markFile(area.profile), sessionFile(area.profile)].map((file) => [file, fs.readFileSync(file)]); return () => { fs.mkdirSync(path.dirname(files[0][0]), { recursive: true, mode: 0o700 }); for (const [file, data] of files) fs.writeFileSync(file, data, { mode: 0o600 }) } }

test('a deleted folder .audit is noticed soon, whatever stands there next and however the system says it', { timeout: 40_000 }, async (context) => {
  // What ext4 does when a folder is deleted and made again at once, here on every file system: the same number. And
  // Windows gives a folder that is made again within 15 seconds the birth of the old one.
  const { lstatSync } = fs
  context.mock.method(fs, 'lstatSync', (file, options) => { const info = lstatSync(file, options); if (path.basename(String(file)) === '.audit' && options?.bigint) { info.ino = 77n; info.birthtimeNs = 77n } return info })
  await Promise.all(Object.entries(told).map(([label, say]) => deleted(context, label, watchBy(say))))
})
/** Nothing here may need the look of every minute: its time is the one of the app. */
async function deleted(context, label, watch) {
  const area = setup(context)
  const folder = path.dirname(sessionFile(area.profile))
  const drop = () => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
  const { host } = appOf(context, area, watch ? { watch } : {})
  host.open()
  const ended = async (when) => {
    const what = `${label}: ${when}`
    await until(() => readSession(area.profile)?.session.on === false, what, 3000)
    assert.deepEqual([host.state().on, (await cli(area, ['overview'])).json.error.code], [false, 'audit-off'], what)
  }
  await host.begin(60)
  const put = bothOf(area)
  host.stop()
  await sleep(200)

  drop(); fs.mkdirSync(folder, { mode: 0o700 })
  await sleep(500)
  put()
  await ended('made again at once')

  drop()
  await sleep(1200)
  drop()
  await sleep(400)
  put()
  await ended('it stayed away for a moment, while the access is off')

  await host.begin(60)
  await sleep(200)
  drop()
  await until(() => !host.state().on, `${label}: the bar goes with the folder`, 3000)
  await sleep(1200)
  put()
  await ended('it stayed away for a moment, while the access was on')

  drop()
  await sleep(1200)
  assert.equal(await host.begin(60), true)
  await cli(area, ['off'])
  await until(() => !host.state().on, `${label}: the end in the new folder is seen`, 3000)
}

test('a report that the folder is gone, which Windows repeats without a pause, is heard once', { timeout: 20_000 }, async (context) => {
  const area = setup(context)
  const folder = path.dirname(sessionFile(area.profile))
  let told = 0
  let watches = 0
  const { host } = appOf(context, area, { watch: (_folder, _options, tell) => {
    watches += 1
    let open = watches === 1
    const say = () => { if (open) { told += 1; tell('rename', folder); setImmediate(say) } }
    setImmediate(say)
    return { close() { open = false }, on() {} }
  } })
  host.open()
  await until(() => watches === 2, 'the folder is watched anew', 3000)
  assert.equal(told, 1)
})

test('a profile that is gone for a while is looked at every second, and a new folder without a report within the minute', { timeout: 40_000 }, async (context) => {
  const area = setup(context)
  const { host } = appOf(context, area)
  host.open()
  await host.begin(60)
  const config = fs.readFileSync(path.join(area.profile, 'config.json'))
  const put = bothOf(area)
  host.stop()
  await sleep(1200)
  // Nothing can be watched, and nothing is made there.
  fs.rmSync(area.profile, { recursive: true, maxRetries: 5 })
  await sleep(1500)
  assert.equal(fs.existsSync(area.profile), false)
  put()
  fs.writeFileSync(path.join(area.profile, 'config.json'), config)
  await until(() => readSession(area.profile)?.session.on === false, 'the profile is back', 3000)
  assert.equal(host.state().on, false)

  // Nobody reports it: the number or the birth tells. Windows can give the birth again, never the number.
  const second = setup(context)
  const folder = path.dirname(sessionFile(second.profile))
  const { lstatSync } = fs
  if (!WINDOWS) context.mock.method(fs, 'lstatSync', (file, options) => { const info = lstatSync(file, options); if (file === folder && options?.bigint) info.ino = 77n; return info })
  let watches = 0
  const silent = appOf(context, second, { folderMs: 100, watch: () => { watches += 1; return { close() {}, on() {} } } })
  silent.host.open()
  await sleep(300)
  assert.equal(watches, 1)
  fs.rmSync(folder, { recursive: true, maxRetries: 5 })
  fs.mkdirSync(folder, { mode: 0o700 })
  await until(() => watches === 2, 'the new folder is watched', 3000)
})

test('a folder whose watching fails or ends again and again is watched anew once a second, not more', { timeout: 20_000 }, async (context) => {
  await Promise.all([['at once', () => { throw new Error('ENOSPC') }], ['a moment later', () => { const own = new (require('node:events'))(); own.close = () => {}; setImmediate(() => own.emit('error', new Error('EPERM'))); return own }], ['its own name each time', (folder, tell) => { setImmediate(() => tell('rename', path.basename(folder))); return { close() {}, on() {} } }]].map(async ([label, fail]) => {
    const area = setup(context)
    let tries = 0
    const { host } = appOf(context, area, { watch: (folder, _options, tell) => { tries += 1; return fail(folder, tell) } })
    host.open()
    await sleep(3300)
    assert.ok(tries >= 3 && tries <= 5, `${label}: ${tries}`)
    // It still finds an access that is not from here.
    plant(area)
    await until(() => readSession(area.profile).session.on === false, label, 3000)
    host.close()
  }))
})

test('without its mark an access is over in the app too, and the bar goes', { timeout: 20_000 }, async (context) => {
  for (const change of [(file) => fs.unlinkSync(file), (file) => fs.writeFileSync(file, 'x'), (file) => fs.writeFileSync(file, '')]) {
    const area = setup(context)
    const { host, seen } = appOf(context, area)
    host.open()
    await host.begin(60)
    // Its own begin is reported too, and changes nothing.
    await sleep(300)
    assert.equal(host.state().on, true)
    change(markFile(area.profile))
    await until(() => !host.state().on, 'the bar goes', 3000)
    assert.deepEqual([seen.states.at(-1), readSession(area.profile).session.reason, lines(area).at(-1).reason, fs.existsSync(markFile(area.profile))], [{ on: false }, 'removed', 'removed', false])
  }
})

test('a yes to a question from before FaNotes was closed begins nothing', { timeout: 20_000 }, async (context) => {
  const area = setup(context)
  let yes
  const { host } = appOf(context, area, { confirm: () => new Promise((resolve) => { yes = resolve }) })
  host.open()
  const asked = host.begin(60)
  await until(() => yes, 'the question')
  // The last window closes; on macOS the app stays.
  host.quit()
  yes(true)
  assert.equal(await asked, false)
  assert.deepEqual([host.state(), readSession(area.profile), fs.existsSync(markFile(area.profile)), lines(area)], [{ on: false }, null, false, []])
  // Opened again, it can be asked again.
  yes = null
  const again = host.begin(60)
  await until(() => yes, 'the question')
  yes(true)
  assert.equal(await again, true)
})

test('a folder that cannot be watched: no access begins, one that is on stays shown, and it is tried again', { timeout: 20_000 }, async (context) => {
  const area = setup(context)
  let works = false
  const watch = (...args) => { if (!works) throw Object.assign(new Error('no more watchers'), { code: 'ENOSPC' }); return fs.watch(...args) }
  const { host, seen } = appOf(context, area, { watch, folderMs: 100 })
  host.open()
  assert.equal((await host.status()).blocked, 'no-watch')
  await assert.rejects(host.begin(15), { code: 'no-watch' })
  assert.deepEqual([seen.asked.length, readSession(area.profile)], [0, null])
  plant(area)
  await until(() => readSession(area.profile).session.on === false, 'also found without reports')
  works = true
  await sleep(300)
  assert.equal((await host.status()).blocked, null)
  assert.equal(await host.begin(15), true)
})

test('the yes is for what the question said: this vault, until this time', { timeout: 20_000 }, async (context) => {
  const area = setup(context)
  const other = path.join(area.base, 'Andere')
  fs.mkdirSync(other)
  let change = () => {}
  let shift = 0
  const { host, seen } = appOf(context, area, { now: () => Date.now() + shift, confirm: async (question) => { seen.asked.push(question); change(); return true } })
  host.open()
  change = () => area.config({ version: 3, vaultPath: other, settings: {} })
  await assert.rejects(host.begin(15), { code: 'vault-changed' })
  change = () => area.config({ version: 3, vaultPath: area.vault, settings: {} })
  await assert.rejects(host.begin(15), { code: 'vault-changed' })
  change = () => fs.writeFileSync(path.join(area.profile, 'folder-locations.json'), JSON.stringify({ version: 1, vaults: { [area.vault]: { Alles: [area.base] } } }))
  await assert.rejects(host.begin(15), { code: 'in-vault' })
  fs.unlinkSync(path.join(area.profile, 'folder-locations.json'))
  change = () => { shift = 16 * 60_000 }
  await assert.rejects(host.begin(15), { code: 'too-late' })
  assert.deepEqual([readSession(area.profile), fs.existsSync(markFile(area.profile)), lines(area).length], [null, false, 0])
  shift = 0
  change = () => { shift = 5 * 60_000 }
  assert.equal(await host.begin(15), true)
  assert.equal(host.state().until, seen.asked.at(-1).until)
  shift = 0
})

test('a network drive that is gone holds nothing up', { timeout: 20_000 }, async (context) => {
  const area = setup(context)
  let asked = 0
  const resolve = (folder) => (folder === area.profile ? fs.promises.realpath(folder) : new Promise(() => { asked += 1 }))
  const { host } = appOf(context, area, { resolve })
  host.open()
  for (let round = 0; round < 3; round += 1) {
    const from = Date.now()
    assert.equal((await host.status()).blocked, null)
    assert.ok(Date.now() - from < 3000)
  }
  assert.equal(asked, 1, 'a folder that hangs is not asked again')
  const inside = createProfileInside({ resolve, waitMs: 50 })
  assert.equal(await inside(area.profile, ['/netz/a', '/netz/b', '/netz/c', '/netz/d', area.base]), true)
  assert.equal(asked, 3, 'and only two at a time')
  if (!WINDOWS) {
    fs.symlinkSync(area.base, path.join(area.base, 'way'))
    assert.equal(await createProfileInside()(area.profile, [path.join(area.base, 'way')]), true)
  }
})

test('it ends by itself: in the app by a timer, in the tools by the clock', { timeout: 20_000 }, async (context) => {
  const area = setup(context)
  let shift = 0
  const { host } = appOf(context, area, { now: () => Date.now() + shift })
  host.open()
  shift = -(15 * 60_000 - 400)
  await host.begin(15)
  shift = 0
  const ask = createPermission({ userData: area.profile })
  // The app sees a clock that went ahead; here the end is what matters.
  assert.ok(['expired', 'audit-off'].includes((await cli(area, ['overview'])).json?.error?.code ?? 'expired'))
  await sleep(500)
  assert.notEqual((await ask()).ok, true)
  host.check()
  assert.equal(host.state().on, false)
})

test('what a session is bound to', async (context) => {
  const area = setup(context)
  const now = Date.now()
  const session = newSession({ now, minutes: 60, version: '1.0.0', vaultPath: area.vault })
  const at = (more) => endOf({ ...session, ...more.session }, { now, version: '1.0.0', vaultPath: area.vault, ...more })
  assert.equal(at({}), null)
  // An hour on, the computer has run an hour longer; here only the clock moves, so the start moves with it.
  assert.equal(at({ now: now + HOUR - 1, session: { boot: { ...session.boot, start: session.boot.start + HOUR } } }), null)
  assert.equal(at({ now: now + HOUR }), 'expired')
  assert.equal(at({ version: '1.0.1' }), 'updated')
  assert.equal(at({ vaultPath: path.join(area.base, 'Andere') }), 'other-vault')
  assert.equal(at({ vaultPath: null }), 'other-vault')
  assert.equal(at({ inVault: true }), 'in-vault')
  assert.equal(at({ session: { boot: { id: 'other', start: session.boot.start } } }), 'restarted')
  assert.ok(['clock', 'restarted'].includes(at({ session: { boot: { id: session.boot.id, start: session.boot.start - 2 * 60_000 } } })))
  // The clock put back by an hour, so that the end would come later.
  assert.ok(['clock', 'restarted'].includes(at({ now: now - HOUR })))
  assert.ok(ENDS.includes('expired') && Math.max(...CHOICES) * 60_000 === LONGEST_MS)
  // The settings name another vault: for the tools as for the app.
  const { host, seen } = appOf(context, area)
  host.open()
  await host.begin(60)
  fs.mkdirSync(path.join(area.base, 'Andere'))
  area.config({ version: 3, vaultPath: path.join(area.base, 'Andere'), settings: {} })
  assert.equal((await cli(area, ['overview'])).json.error.code, 'audit-off')
  host.check()
  assert.deepEqual([host.state().on, seen.journal.at(-1)], [false, ['access-off', { reason: 'other-vault' }]])
})

test('a file that came another way does not count', { timeout: 20_000 }, async (context) => {
  const area = setup(context)
  const file = sessionFile(area.profile)
  const ask = async () => (await createPermission({ userData: area.profile })()).ok === true
  plant(area)
  assert.equal(await ask(), true, 'the planted file is right but for what follows')
  for (const change of [{ until: Date.now() + LONGEST_MS + 60_000 }, { from: 1 }, { until: 'morgen' }, { on: 1 }, { on: 'true' }, { v: 2 }, { id: '../../x' }, { boot: null }, { vault: '' }, { app: null }, { app: '0.0.1' }, { from: Date.now() + HOUR, until: Date.now() + 2 * HOUR }]) {
    plant(area, change)
    assert.equal(await ask(), false, JSON.stringify(change))
  }
  for (const text of ['', 'null', '[]', '{', '{"on":true}', `${' '.repeat(5000)}${JSON.stringify(plant(area))}`]) {
    fs.writeFileSync(file, text)
    assert.equal(await ask(), false, text.slice(0, 20))
  }
  // Links, and rights that let others write.
  const session = JSON.stringify(plant(area))
  const other = path.join(area.base, 'other.json')
  fs.writeFileSync(other, session, { mode: 0o600 })
  fs.unlinkSync(file)
  fs.linkSync(other, file)
  assert.equal(await ask(), false, 'a second name for a file elsewhere')
  fs.unlinkSync(file)
  if (!WINDOWS) {
    fs.symlinkSync(other, file)
    assert.equal(await ask(), false, 'a link')
    fs.unlinkSync(file)
    for (const mode of [0o644, 0o620, 0o666, 0o604]) { plant(area, {}, mode); assert.equal(await ask(), false, mode.toString(8)) }
    plant(area)
    fs.chmodSync(path.dirname(file), 0o777)
    assert.equal(await ask(), false, 'a folder everybody can write to')
    fs.chmodSync(path.dirname(file), 0o700)
    assert.equal(await ask(), true)
    const elsewhere = path.join(area.base, 'elsewhere')
    fs.renameSync(path.dirname(file), elsewhere)
    fs.symlinkSync(elsewhere, path.dirname(file))
    assert.equal(await ask(), false, 'the folder is a link')
  }
})

test('a profile inside a vault or a linked folder: neither the app nor a synced file can begin it', { timeout: 20_000 }, async (context) => {
  const inside = setup(context, { inside: true })
  const { host, seen } = appOf(context, inside)
  host.open()
  assert.equal((await host.status()).blocked, 'in-vault')
  await assert.rejects(host.begin(15), { code: 'in-vault' })
  assert.equal(seen.asked.length, 0)
  host.close()
  plant(inside)
  assert.deepEqual(await createPermission({ userData: inside.profile })(), { code: 'audit-off' })

  const area = setup(context)
  const app = appOf(context, area)
  app.host.open()
  await app.host.begin(15)
  assert.equal((await cli(area, ['overview'])).exit, 0)
  fs.writeFileSync(path.join(area.profile, 'folder-locations.json'), JSON.stringify({ version: 1, vaults: { [area.vault]: { Alles: [area.base] } } }))
  assert.equal((await cli(area, ['overview'])).json.error.code, 'audit-off')
  await app.host.check()
  assert.deepEqual([app.host.state().on, (await app.host.status()).blocked], [false, 'in-vault'])
  if (!WINDOWS) {
    // Seen through a link, too.
    fs.symlinkSync(area.base, path.join(area.base, 'way'))
    assert.equal(profileInside(area.profile, [path.join(area.base, 'way')]), true)
  }
  assert.equal(profileInside(path.join(area.base, 'Notizen-alt'), [area.vault]), false, 'a name that only begins the same')
  // No settings, no vault: nothing to look at.
  fs.unlinkSync(path.join(area.profile, 'config.json'))
  const bare = appOf(context, area)
  bare.host.open()
  assert.equal((await bare.host.status()).blocked, 'no-vault')
  await assert.rejects(bare.host.begin(15), { code: 'no-vault' })
})

test('every call leaves a line before its answer, without what was asked or answered', { timeout: 30_000 }, async (context) => {
  const area = setup(context)
  const { host } = appOf(context, area)
  host.open()
  await host.begin(15)
  const input = new PassThrough()
  const output = new PassThrough()
  const replies = []
  output.on('data', (part) => { for (const line of String(part).split('\n').filter(Boolean)) replies.push([JSON.parse(line), lines(area).filter((item) => item.k === 'call').length]) })
  const served = runCli(['mcp'], { userData: area.profile, input, output })
  const say = (message) => input.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  say({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'claude\u001b[2J-code\u202e', version: '2.1' } } })
  say({ id: 2, method: 'tools/call', params: { name: 'vault_search', arguments: { query: 'Tagebuch', names: true } } })
  await until(() => replies.length === 2, 'the search')
  say({ id: 3, method: 'tools/call', params: { name: 'note_content', arguments: { note: 'Geheimplan.md', nichts: 'Lena' } } })
  await until(() => replies.length === 3, 'the wrong call')
  input.end()
  assert.equal(await served, 0)
  assert.equal(JSON.parse(replies[1][0].result.content[0].text).ok, true)
  assert.deepEqual(replies.slice(1).map(([, count]) => count), [1, 2], 'the line was there when the answer came')
  const [search, wrong] = lines(area).filter((line) => line.k === 'call')
  assert.deepEqual([search.tool, search.o, search.names, search.ok, search.via, search.who, search.s], ['vault_search', { query: '…', names: true }, true, true, 'mcp', 'claude2J-code 2.1', readSession(area.profile).session.id])
  assert.ok(search.b > 100 && search.ms >= 0)
  assert.deepEqual([wrong.o, wrong.ok, wrong.code], [{ note: '…' }, false, 'bad-request'])
  const raw = fs.readFileSync(path.join(accessFolder(area.profile), fs.readdirSync(accessFolder(area.profile))[0]), 'utf8')
  for (const word of ['Tagebuch', 'Geheimplan', 'Lena', 'nichts', area.base]) assert.equal(raw.includes(word), false, word)
  if (!WINDOWS) assert.equal(fs.statSync(path.join(accessFolder(area.profile), fs.readdirSync(accessFolder(area.profile))[0])).mode & 0o777, 0o600)
  assert.equal(nameOf({ name: 'x'.repeat(500), version: { a: 1 } }), 'x'.repeat(40))
  assert.equal(nameOf('Lena'), '')
})

test('no line, no answer; and nobody pushes old lines out', { timeout: 20_000 }, async (context) => {
  const area = setup(context)
  const { host } = appOf(context, area)
  host.open()
  await host.begin(15)
  const folder = accessFolder(area.profile)
  const [today] = fs.readdirSync(folder)
  const refused = async (what) => { const { json, text } = await cli(area, ['vault-search', '--query', 'Tagebuch', '--names', '--json']); assert.equal(json.error.code, 'no-log', what); assert.equal(text.includes('Lena'), false) }
  const kept = fs.readFileSync(path.join(folder, today))
  fs.writeFileSync(path.join(folder, today), Buffer.concat([kept, Buffer.alloc(LIMITS.dayBytes, '\n')]))
  await refused('the day is full')
  host.stop()
  assert.equal(lines(area).at(-1).reason, 'stopped-by-owner', 'its end still is written')
  fs.writeFileSync(path.join(folder, today), kept)
  await host.begin(15)
  if (!WINDOWS) {
    const elsewhere = path.join(area.base, 'elsewhere.txt')
    fs.writeFileSync(elsewhere, 'x\n')
    fs.unlinkSync(path.join(folder, today))
    fs.symlinkSync(elsewhere, path.join(folder, today))
    await refused('a link')
    assert.equal(fs.readFileSync(elsewhere, 'utf8'), 'x\n')
  }
  fs.rmSync(folder, { recursive: true })
  fs.writeFileSync(folder, 'in the way')
  await refused('no folder')
  host.stop()
  await assert.rejects(host.begin(15), 'and none begins')
  assert.equal(host.state().on, false)
  assert.equal(readSession(area.profile).session.on, false)
  // Old days go, the one of today never does.
  fs.unlinkSync(folder)
  fs.mkdirSync(folder)
  const now = new Date(2026, 5, 15, 12).getTime()
  for (const [name, size] of [['2026-01-01.jsonl', 10], ['2026-05-01.jsonl', 4000], ['2026-06-14.jsonl', 4000], ['2026-06-15.jsonl', 5000], ['notes.txt', 9]]) fs.writeFileSync(path.join(folder, name), 'x'.repeat(size))
  const tidy = (at, limits = LIMITS) => { createAccessLog({ userData: area.profile, now: () => at, limits }).tidy(); return fs.readdirSync(folder).filter((name) => name.endsWith('.jsonl')).sort() }
  const all = ['2026-01-01.jsonl', '2026-05-01.jsonl', '2026-06-14.jsonl', '2026-06-15.jsonl']
  // One start with a clock that is a hundred days ahead deletes nothing.
  for (const at of [now + 100 * 86_400_000, now - 7 * 86_400_000]) assert.deepEqual(tidy(at), all)
  assert.deepEqual(tidy(now), all.slice(1), 'a week later it is still too old')
  tidy(now, { ...LIMITS, totalBytes: 10_000 })
  assert.deepEqual(fs.readdirSync(folder).sort(), ['2026-06-14.jsonl', '2026-06-15.jsonl', 'notes.txt'])
})

test('a stop reaches a tool that is in the middle of a call', { timeout: 20_000 }, async (context) => {
  const area = setup(context)
  const { host } = appOf(context, area)
  host.open()
  await host.begin(15)
  let ended = null
  const runner = { close: async () => {}, call: (_name, _args, { signal }) => new Promise((done) => signal.addEventListener('abort', () => { ended = signal.reason; done(failure(signal.reason)) }, { once: true })) }
  const call = cli(area, ['vault-audit'], { runner, watchMs: 20 })
  await sleep(100)
  assert.equal(ended, null)
  host.stop()
  assert.equal((await call).json.error.code, 'stopped-by-owner')
  assert.equal(ended, 'stopped-by-owner')
  // Stopped and begun again within one look: the new yes was not for this call.
  await host.begin(15)
  const old = cli(area, ['vault-audit'], { runner: { close: async () => {}, call: async () => { host.stop(); await host.begin(15); return { ok: true, data: 'gefunden' } } }, watchMs: 5000 })
  const { json, text } = await old
  assert.deepEqual([json.error.code, text.includes('gefunden')], ['audit-off', false])
})

test('the copy of the tool for an AppImage has all it needs and answers the same', { timeout: 60_000 }, async (context) => {
  // What the files ask for, followed from the entry.
  const root = path.join(__dirname, '..')
  const needed = new Set()
  const follow = (file) => {
    const name = path.relative(root, file).split(path.sep).join('/')
    if (needed.has(name)) return
    needed.add(name)
    for (const [, asked] of fs.readFileSync(file, 'utf8').matchAll(/(?:require\(|import\(|from )\s*['"](\.[^'"]+)['"]/gu)) if (!asked.endsWith('package.json')) follow(path.resolve(path.dirname(file), asked))
  }
  follow(script)
  assert.deepEqual([...TOOL_FILES].sort(), [...needed].sort())

  const area = setup(context)
  const entry = copyTool(area.profile, ownVersion())
  assert.equal(entry, path.join(toolFolder(area.profile), 'electron', 'audit', 'fanotes-audit.cjs'))
  const { host } = appOf(context, area, { launch: { appImage: '/x/FaNotes.AppImage', platform: 'linux' } })
  host.open()
  await host.begin(15)
  assert.equal((await host.status()).tool.entryPath, entry)
  const run = (file, argv) => new Promise((done) => {
    const child = spawn(process.execPath, ['-e', `require(${JSON.stringify(file)}).runCli(${JSON.stringify(argv)}, { userData: ${JSON.stringify(area.profile)} }).then((code) => { process.exitCode = code })`], { stdio: ['ignore', 'pipe', 'pipe'] })
    let [text, errors] = ['', '']
    child.stdout.on('data', (part) => { text += part })
    child.stderr.on('data', (part) => { errors += part })
    child.on('close', (code) => done({ code, errors, answer: text.trim().startsWith('{') ? JSON.parse(text) : text }))
  })
  const plain = TOOLS.filter((tool) => !Object.values(tool.params).some((rule) => rule.required)).map((tool) => tool.name.replace(/_/gu, '-'))
  for (const name of plain.filter((_, index) => index % 4 === 0).concat('vault-list')) {
    const [copy, original] = await Promise.all([run(entry, [name, '--json']), run(script, [name, '--json'])])
    assert.deepEqual([copy.code, copy.errors, copy.answer.ok], [original.code, '', original.answer.ok], name)
    assert.deepEqual(Object.keys(copy.answer.data ?? copy.answer.error), Object.keys(original.answer.data ?? original.answer.error), name)
  }
  // One that is there already is left alone; one of another version gets no answer and is replaced.
  const at = fs.statSync(entry).mtimeMs
  const [whole, list] = [fs.readFileSync(entry), path.join(path.dirname(entry), 'own-words.json')]
  assert.equal(copyTool(area.profile, ownVersion()), entry)
  assert.equal(fs.statSync(entry).mtimeMs, at)
  // Damaged by a crash or a full disk: as long as before but empty, cut, or not there.
  for (const damage of [() => fs.writeFileSync(entry, Buffer.alloc(whole.length)), () => fs.truncateSync(entry, 100), () => fs.unlinkSync(entry), () => fs.writeFileSync(list, '[]')]) {
    damage()
    assert.equal(copyTool(area.profile, ownVersion()), entry)
    assert.deepEqual(fs.readFileSync(entry), whole)
    assert.ok(fs.statSync(list).size > 1000)
  }
  fs.writeFileSync(path.join(toolFolder(area.profile), 'package.json'), '{"version":"0.0.1"}')
  assert.equal((await run(entry, ['overview'])).answer.error.code, 'other-version')
  copyTool(area.profile, ownVersion())
  assert.equal((await run(entry, ['overview', '--json'])).code, 0)
})

test('the portable version offers no command and no access', async (context) => {
  const area = setup(context)
  const { host, seen } = appOf(context, area, { launch: { packaged: true, portable: true, execPath: 'C:\\Temp\\x\\FaNotes.exe', platform: 'win32' } })
  host.open()
  const status = await host.status()
  assert.deepEqual([status.blocked, status.tool], ['portable', null])
  await assert.rejects(host.begin(15), { code: 'portable' })
  assert.equal(seen.asked.length, 0)
})

test('the list in Settings: nothing that matters drops out, and no line can break it', async (context) => {
  const area = setup(context)
  const now = Date.now()
  const log = createAccessLog({ userData: area.profile })
  log.started({ id: 'aaaaaaaaaaaaaaaa', until: now })
  const [name] = fs.readdirSync(accessFolder(area.profile))
  const file = path.join(accessFolder(area.profile), name)
  const call = (tool, more = {}) => ({ t: now, s: 'aaaaaaaaaaaaaaaa', k: 'call', tool, o: {}, names: false, ok: true, b: 100, ms: 1, via: 'mcp', ...more })
  const add = (...items) => fs.appendFileSync(file, items.map((item) => `${typeof item === 'string' ? item : JSON.stringify(item)}\n`).join(''))
  // Half a line of a full disk takes no other with it.
  add(call('note_content'))
  fs.appendFileSync(file, '{"t":17979')
  log.write({ s: 'aaaaaaaaaaaaaaaa', k: 'call', tool: 'sync_status', ok: true, b: 5 })
  assert.deepEqual((await log.shown()).map((entry) => entry.tool ?? entry.k), ['sync_status', 'note_content', 'start'])
  // Dates and values that no program writes: skipped, or only the kinds of values the card knows.
  add(call('overview', { t: 9e15 }), call('overview', { t: -1 }), call('overview', { t: 1.5 }), call('overview', { t: 'x' }), call('overview', { t: now - 91 * 86_400_000 }), 'null', '[]', '{"k":"call"}', call({ a: 1 }, { b: 'x', who: { name: 1 }, ok: 'ja' }), { t: now, k: 'end', reason: { a: 1 } })
  const odd = await log.shown()
  assert.deepEqual(odd.slice(0, 2), [{ t: now, s: '', k: 'end', reason: '' }, { t: now, s: 'aaaaaaaaaaaaaaaa', k: 'call', tool: '?', ok: false, names: false, text: false, b: 0, n: 1 }])
  assert.equal(odd.length, 5)
  for (const entry of odd) new Date(entry.t).toISOString()
  // 65 equal calls are one line; hundreds of others leave starts, ends and every read of note text in the list.
  add(...Array.from({ length: 65 }, () => call('overview')))
  assert.deepEqual((await log.shown()).slice(0, 1).map((entry) => [entry.tool, entry.n, entry.b]), [['overview', 65, 6500]])
  add(...Array.from({ length: 300 }, (_, index) => call(index % 2 ? 'overview' : 'sync_status')))
  const list = await log.shown()
  assert.ok(list.length < 70, String(list.length))
  const count = (test) => list.filter(test).reduce((sum, entry) => sum + entry.n, 0)
  assert.equal(count((entry) => entry.k === 'call' || entry.k === 'more'), 300 + 65 + 3, 'every call is counted')
  assert.deepEqual([list.at(-1).k, count((entry) => entry.tool === 'note_content'), list.filter((entry) => entry.k === 'end').length], ['start', 1, 1])
  // Reads of text between others, over several accesses.
  const many = summaryOf(Array.from({ length: 4000 }, (_, index) => (index % 1000 === 999 ? { t: 1, s: 'a', k: 'start' } : { t: 1, s: 'a', k: 'call', tool: index % 3 ? 'overview' : 'vault_search', ok: true, names: false, text: index % 3 === 0, b: 1, n: 1 })), 60)
  assert.ok(many.length < 80, String(many.length))
  assert.equal(many.filter((entry) => entry.tool === 'vault_search').reduce((sum, entry) => sum + entry.n, 0), Array.from({ length: 4000 }, (_, index) => index).filter((index) => index % 3 === 0 && index % 1000 !== 999).length)
  assert.equal(many.filter((entry) => entry.k === 'start').length, 4)
  // A program that calls itself something else each time makes no more lines, and no name stands for all.
  const renamed = summaryOf(Array.from({ length: 5000 }, (_, index) => ({ t: 1, s: 'a', k: 'call', tool: 'note_content', ok: true, names: index % 2 === 0, text: true, b: 1, n: 1, who: `Agent ${index}` })), 60)
  assert.deepEqual([renamed.length, renamed.reduce((sum, entry) => sum + entry.n, 0), renamed.slice(60).map((entry) => entry.who)], [62, 5000, [undefined, undefined]])
  assert.equal(renamed[0].who, 'Agent 0')
  for (const tool of WITH_TEXT) assert.ok(TOOLS.some((item) => item.name === tool), tool)
  assert.ok(nameOf({ name: 'x'.repeat(39), version: '1.2.3' }).length <= 40)
})

test('whatever fills the window begins below the bar', () => {
  const src = path.join(__dirname, '../../src')
  const css = fs.readFileSync(path.join(src, 'components/auditBar.css'), 'utf8')
  // These may lie under it: nothing in them can be clicked.
  const allowed = new Set(['.snow-layer', '.lw-laser-layer', '.insert-note-sheet', '.lw-pen-pointer', '.lw-selection-bar-anchor', '.audit-bar'])
  const found = []
  for (const name of fs.readdirSync(src, { recursive: true }).map(String)) {
    if (!/\.(?:css|tsx|ts)$/u.test(name) || /siteViewer|\.test\./u.test(name)) continue
    const text = fs.readFileSync(path.join(src, name), 'utf8')
    for (const { index } of text.matchAll(/position:\s*fixed/gu)) {
      const open = text.lastIndexOf('{', index)
      const body = text.slice(open + 1, text.indexOf('}', index))
      if (body.length > 2000 || !/(?:^|[;\s])(?:inset:\s*0(?![.\d])|top:\s*0(?![.\d]))/u.test(body)) continue
      const from = Math.max(...['{', '}', ';', '*/', '`'].map((mark) => { const at = text.lastIndexOf(mark, open - 1); return at < 0 ? 0 : at + mark.length }))
      found.push(...text.slice(from, open).split(',').map((part) => part.trim()))
    }
  }
  assert.ok(found.includes('.wm-root') && found.includes('.modal-backdrop') && found.includes('.lw-laser-layer'), found.join(' '))
  const moved = /:is\(([^)]+)\) \{ top: var\(--audit-bar\)/u.exec(css)[1].split(',').map((part) => part.trim())
  assert.deepEqual(found.filter((selector) => !selector.startsWith('.app-shell') && !allowed.has(selector) && !moved.includes(selector)), [], 'add it to auditBar.css')
  assert.deepEqual(moved.filter((selector) => !found.includes(selector)), [], 'no longer in the app')
})

test('what the owner reads about it: every reason has its words, and errors say what to do', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/components/AuditAccessSection.tsx'), 'utf8')
  for (const reason of ENDS) assert.ok(source.includes(`${/-/u.test(reason) ? `'${reason}'` : reason}:`), reason)
  for (const code of ['audit-off', 'stopped-by-owner', 'expired', 'other-version', 'no-log']) assert.ok(ERRORS[code][1], code)
})

test('window titles say it while it is on, and only then', () => {
  const { createTitles } = require('./titles.cjs')
  const { EventEmitter } = require('node:events')
  const windowOf = (title) => Object.assign(new EventEmitter(), { title, gone: false, getTitle() { return this.title }, setTitle(value) { this.title = value }, isDestroyed() { return this.gone } })
  let on = false
  const titles = createTitles(() => (on ? 'Prüfzugriff · ' : ''))
  const [main, note] = [windowOf('FaNotes'), windowOf('Mathe')]
  titles.follow(main, { page: true })
  titles.follow(note)
  on = true
  titles.refresh()
  titles.refresh()
  assert.deepEqual([main.title, note.title], ['Prüfzugriff · FaNotes', 'Prüfzugriff · Mathe'])
  // A new title of the note, one of the page, and a window that opens meanwhile.
  titles.set(note, 'Physik')
  let prevented = 0
  main.emit('page-title-updated', { preventDefault: () => { prevented += 1 } }, 'FaNotes 2')
  const late = windowOf('Buch')
  titles.follow(late, { page: true })
  assert.deepEqual([note.title, main.title, late.title, prevented], ['Prüfzugriff · Physik', 'Prüfzugriff · FaNotes 2', 'Prüfzugriff · Buch', 1])
  late.gone = true
  late.emit('closed')
  on = false
  titles.refresh()
  assert.deepEqual([main.title, note.title], ['FaNotes 2', 'Physik'])
})

test('one place in the app begins it, and only behind the dialog', () => {
  const root = path.join(__dirname, '..')
  const read = (name) => fs.readFileSync(path.join(root, name), 'utf8')
  const files = fs.readdirSync(root, { recursive: true }).map(String).filter((name) => /\.(?:cjs|mjs)$/u.test(name) && !/\.test\.cjs$|\.bundle\.cjs$/u.test(name))
  const using = (pattern) => files.filter((name) => pattern.test(read(name))).map((name) => name.split(path.sep).join('/')).sort()
  assert.deepEqual(using(/\bauditAccess\.begin\(/u), ['main.cjs'])
  assert.equal(read('main.cjs').match(/auditAccess\.begin\(/gu).length, 1)
  assert.deepEqual(using(/\b(?:newSession|openSession)\(/u), ['audit/access-host.cjs', 'audit/session.cjs'])
  assert.deepEqual(using(/\bwriteSession\(/u), ['audit/session.cjs'])
  // No switch of the command line, no link and no setting has to do with it.
  assert.equal(/['"`]--audit/u.test(read('main.cjs')), false)
  assert.equal(/audit/iu.test(read('settings-sanitize.cjs')), false)
  assert.equal(/audit-access|auditAccess/u.test(read('addons.cjs')), false)
})
