'use strict'

// The access for an agent: who can begin it, what it is bound to, how it ends, and what the log keeps. Without the app;
// the switch, the bar and the dialog in the real one: scripts/check-audit-access-app.mjs.

const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { PassThrough } = require('node:stream')
const test = require('node:test')
const { createAccessHost } = require('./access-host.cjs')
const { LIMITS, accessFolder, createAccessLog, nameOf } = require('./access-log.cjs')
const { ERRORS, failure } = require('./core.cjs')
const { runCli } = require('./fanotes-audit.cjs')
const { createPermission, ownVersion } = require('./permission.cjs')
const { CHOICES, ENDS, LONGEST_MS, endOf, newSession, profileInside, readSession, sessionFile, writeSession } = require('./session.cjs')
const { TOOL_FILES, copyTool, toolFolder } = require('./tool-copy.cjs')
const { TOOLS } = require('./tools.cjs')

const WINDOWS = process.platform === 'win32'
const HOUR = 3_600_000
const script = path.join(__dirname, 'fanotes-audit.cjs')
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const until = async (check, what, ms = 5000) => { const from = Date.now(); while (!check()) { if (Date.now() - from > ms) throw new Error(`It did not happen: ${what}`); await sleep(10) } }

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
const lines = (area) => createAccessLog({ userData: area.profile }).recent(1000).reverse()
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
const plant = (area, change = {}, mode = 0o600) => {
  const session = { ...newSession({ now: Date.now(), minutes: 60, version: ownVersion(), vaultPath: area.vault }), ...change }
  fs.mkdirSync(path.dirname(sessionFile(area.profile)), { recursive: true, mode: 0o700 })
  fs.writeFileSync(sessionFile(area.profile), JSON.stringify(session))
  fs.chmodSync(sessionFile(area.profile), mode)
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
  assert.equal(host.state().until - host.state().from, HOUR)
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
  const first = slow.host.begin(15)
  assert.equal(await slow.host.begin(15), false)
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

test('it survives a restart of the app and is shown again; what is over is not', { timeout: 20_000 }, async (context) => {
  const area = setup(context)
  const first = appOf(context, area)
  first.host.open()
  await first.host.begin(60)
  const state = first.host.state()
  first.host.close()
  assert.equal((await cli(area, ['overview'])).exit, 0, 'with the app closed')
  const second = appOf(context, area)
  second.host.open()
  assert.deepEqual([second.host.state(), second.seen.states.at(-1)], [state, state])
  second.host.close()
  for (const [change, reason] of [[{ now: () => Date.now() + 61 * 60_000 }, 'expired'], [{ version: '2099.1.0' }, 'updated']]) {
    plant(area)
    const later = appOf(context, area, change)
    later.host.open()
    assert.deepEqual([later.host.state(), readSession(area.profile).session.reason], [{ on: false }, reason])
    later.host.close()
  }
  assert.equal((await cli(area, ['overview'])).json.error.code, 'other-version')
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
  assert.equal(host.status().blocked, 'in-vault')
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
  app.host.check()
  assert.deepEqual([app.host.state().on, app.host.status().blocked], [false, 'in-vault'])
  if (!WINDOWS) {
    // Seen through a link, too.
    fs.symlinkSync(area.base, path.join(area.base, 'way'))
    assert.equal(profileInside(area.profile, [path.join(area.base, 'way')]), true)
  }
  assert.equal(profileInside(path.join(area.base, 'Notizen-alt'), [area.vault]), false, 'a name that only begins the same')
  // No settings, no vault: nothing to look at.
  fs.unlinkSync(path.join(area.profile, 'config.json'))
  const bare = appOf(context, area)
  assert.equal(bare.host.status().blocked, 'no-vault')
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
  createAccessLog({ userData: area.profile, now: () => now, limits: { ...LIMITS, totalBytes: 10_000 } }).tidy()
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
  assert.equal(host.status().tool.entryPath, entry)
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
  assert.equal(copyTool(area.profile, ownVersion()), entry)
  assert.equal(fs.statSync(entry).mtimeMs, at)
  fs.writeFileSync(path.join(toolFolder(area.profile), 'package.json'), '{"version":"0.0.1"}')
  assert.equal((await run(entry, ['overview'])).answer.error.code, 'other-version')
  copyTool(area.profile, ownVersion())
  assert.equal((await run(entry, ['overview', '--json'])).code, 0)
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
  assert.deepEqual(using(/\b(?:newSession|writeSession)\(/u), ['audit/access-host.cjs', 'audit/session.cjs'])
  // No switch of the command line, no link and no setting has to do with it.
  assert.equal(/['"`]--audit/u.test(read('main.cjs')), false)
  assert.equal(/audit/iu.test(read('settings-sanitize.cjs')), false)
  assert.equal(/audit-access|auditAccess/u.test(read('addons.cjs')), false)
})
