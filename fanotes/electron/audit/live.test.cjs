'use strict'

// The connection between the tools and the running app (live-wire.cjs, live-host.cjs, live-client.cjs, live-answers.cjs):
// who gets in, what a stranger hears, that it ends together with the access, also in the middle of a call, and what the
// five tools say. Without Electron; the real app: scripts/check-audit-access-app.mjs.

const assert = require('node:assert/strict')
const { execFile, spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { PassThrough } = require('node:stream')
const test = require('node:test')
const { promisify } = require('node:util')
const { space } = require('../../scripts/lib/audit-fixture.cjs')
const { PLACES, PNG, WINDOW, imageOf, profileOf, standIn } = require('../../scripts/lib/audit-live-fixture.cjs')
const { captureProfile, recordProfile } = require('../cpu-profile.cjs')
const { showsMark } = require('../window-capture.cjs')
const { createAccessHost } = require('./access-host.cjs')
const { accessFolder } = require('./access-log.cjs')
const { failure } = require('./core.cjs')
const { keptFolder, listKept, writeKept } = require('./kept.cjs')
const { runCli } = require('./fanotes-audit.cjs')
const { createJournal } = require('./journal.cjs')
const { createLive } = require('./live.cjs')
const { hottest } = require('./live-answers.cjs')
const { askApp, readEndpoint } = require('./live-client.cjs')
const { MOST, createLiveHost } = require('./live-host.cjs')
const { LIMITS, PIPE, endpointFile, proofOf, random } = require('./live-wire.cjs')
const { ownVersion } = require('./permission.cjs')
const { auditFolder } = require('./pseudonyms.cjs')
const { closeMark, newSession, openSession } = require('./session.cjs')

const WINDOWS = process.platform === 'win32'
const LINUX = process.platform === 'linux'
/** Whether the path of a socket in a folder of this test is short enough; the one of a real profile nearly always is. */
const ROOM = Buffer.byteLength(fs.realpathSync.native(os.tmpdir())) <= 48
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms) })
const until = async (check, what, ms = 5000) => { const from = Date.now(); while (!check()) { if (Date.now() - from > ms) throw new Error(`It did not happen: ${what}`); await sleep(5) } }
const placeOf = (area) => JSON.parse(fs.readFileSync(endpointFile(area.profile), 'utf8'))
const ask = (area, tool = 'live_state', args = {}, more = {}) => askApp({ userData: area.profile, tool, args, via: 'cli', ...more })

/** A connection by hand: `lines` is what came, `closed` when it ended. Like the tool it hangs up once it has the answer. */
const dial = (place) => {
  const socket = net.connect({ path: place })
  const own = { socket, lines: [], closed: false, say: (value) => socket.write(typeof value === 'string' ? value : `${JSON.stringify(value)}\n`) }
  let rest = ''
  socket.on('data', (part) => { rest += part; for (let at = rest.indexOf('\n'); at >= 0; at = rest.indexOf('\n')) { own.lines.push(JSON.parse(rest.slice(0, at))); rest = rest.slice(at + 1) } if (own.lines.length === 3) socket.destroy() })
  socket.on('error', () => {})
  socket.on('close', () => { own.closed = true })
  return own
}
/** Up to the point where a request may be sent. */
const shake = async (area) => {
  const { place, key } = placeOf(area)
  const line = dial(place)
  await until(() => line.lines.length === 1, 'the number of the app')
  const mine = random()
  line.say({ n: mine, m: proofOf(key, 'tool', place, line.lines[0].n, mine) })
  await until(() => line.lines.length === 2, 'the proof of the app')
  return line
}

/** The app's side as in main.cjs: the switch, the connection and a real journal, for a window that says `window(what)`. */
const appOf = (context, area, { window = (what) => WINDOW[what], record, ...more } = {}) => {
  const journal = createJournal({ userData: () => area.profile, version: ownVersion() })
  const seen = { asked: [] }
  journal.open()
  const live = createLive({
    userData: () => area.profile, version: ownVersion(), startedAt: Date.now(), roots: [area.profile], openNote: () => null, windows: () => [], processes: () => [],
    journal: { active: () => journal.active?.() ?? true, start: () => journal.start, detailed: journal.detailed, detail: journal.detail, news: journal.news, clean: journal.redactor.value },
    window: () => ({ isDestroyed: () => false, webContents: { isDestroyed: () => false } }),
    ask: (_contents, question) => { seen.asked.push(question.what); const value = window(question.what); if (value) setImmediate(() => live.fromWindow(question.id, JSON.stringify({ ok: true, value }))) }, record,
  })
  const host = createAccessHost({ userData: () => area.profile, version: ownVersion(), confirm: async () => true, live, ...more })
  context.after(async () => { host.close(); await journal.close?.(); fs.rmSync(area.base, { recursive: true, force: true, maxRetries: 5 }) })
  return { host, live, journal, seen }
}
const lines = (area) => fs.readdirSync(accessFolder(area.profile)).filter((name) => name.endsWith('.jsonl')).sort().flatMap((name) => fs.readFileSync(path.join(accessFolder(area.profile), name), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)))
const cli = async (area, argv, more = {}) => {
  const output = new PassThrough()
  let text = ''
  output.on('data', (part) => { text += part })
  const exit = await runCli(argv, { userData: area.profile, output, watchMs: 50, ...more })
  return { exit, text, json: (() => { try { return JSON.parse(text) } catch { return null } })() }
}
/** Nothing of the connection is left on the disk. */
const nothingLeft = (area) => { assert.deepEqual(fs.readdirSync(auditFolder(area.profile)).filter((name) => /^live/u.test(name)), []) }

/** Sockets of the internet kind that this process holds. */
const ports = () => {
  const own = new Set(fs.readdirSync('/proc/self/fd').flatMap((name) => { try { return [/^socket:\[(\d+)\]$/u.exec(fs.readlinkSync(`/proc/self/fd/${name}`))?.[1]] } catch { return [] } }).filter(Boolean))
  return ['tcp', 'tcp6', 'udp', 'udp6'].flatMap((name) => { try { return fs.readFileSync(`/proc/self/net/${name}`, 'utf8').split('\n').slice(1) } catch { return [] } }).filter((line) => own.has(line.trim().split(/\s+/u)[9]))
}

// ---------------------------------------------------------------- what is open, and for whom

test('while the access is off nothing listens and nothing of the connection is loaded', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const program = `
    const { createLive } = require(${JSON.stringify(path.join(__dirname, 'live.cjs'))})
    const { createAccessHost } = require(${JSON.stringify(path.join(__dirname, 'access-host.cjs'))})
    const live = createLive({ userData: () => ${JSON.stringify(area.profile)} })
    const host = createAccessHost({ userData: () => ${JSON.stringify(area.profile)}, version: '1', confirm: async () => true, live })
    host.open(); live.close(); live.fromWindow(1, '{}')
    setTimeout(() => { console.log(JSON.stringify({ loaded: Object.keys(require.cache).map((file) => require('path').basename(file)).filter((name) => /^(live-|cpu-profile)/.test(name)), net: process.getActiveResourcesInfo().filter((name) => /Pipe|TCP|UDP|Server/.test(name)) })); process.exit(0) }, 200)`
  const { stdout } = spawnSync(process.execPath, ['-e', program], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'inherit'] })
  const { loaded, net: open } = JSON.parse(stdout)
  assert.deepEqual(loaded, [])
  assert.ok(open.every((name) => name === 'PipeWrap') && open.length <= 1, `only its own output: ${open}`)
  nothingLeft(area)
  await assert.rejects(ask(area), { code: 'app-not-running' })
})

test('on: no port is opened, and only this user can reach the socket; off: nothing is left', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const before = LINUX ? ports() : []
  const { host } = appOf(context, area)
  host.open()
  assert.equal(readEndpoint(area.profile), null)
  assert.equal(await host.begin(60), true)
  await until(() => readEndpoint(area.profile), 'the app listens')
  const { place } = placeOf(area)
  assert.equal((await ask(area)).window.answers, true)
  if (LINUX) assert.deepEqual(ports(), before, 'no socket of the network')
  else context.diagnostic('Ports were not compared: only Linux says which ones a process has.')
  if (WINDOWS) assert.match(place, PIPE)
  else {
    assert.deepEqual([fs.statSync(path.dirname(place)).mode & 0o777, fs.statSync(place).mode & 0o777, fs.statSync(endpointFile(area.profile)).mode & 0o777], [0o700, 0o600, 0o600])
    if (ROOM) assert.equal(path.relative(auditFolder(area.profile), place).split(path.sep)[0], 'live')
  }
  host.stop()
  nothingLeft(area)
  if (!WINDOWS) assert.equal(fs.existsSync(place), false)
  await assert.rejects(ask(area), { code: 'app-not-running' })
})

test('another user of the computer does not reach the socket', { timeout: 20_000, skip: !LINUX || !(process.env.CI || process.env.FANOTES_AUDIT_OTHER_USER) || spawnSync('sudo', ['-n', '-u', 'nobody', 'true'], { timeout: 5000 }).status !== 0 ? 'needs Linux and sudo without a password (CI, or FANOTES_AUDIT_OTHER_USER=1)' : false }, async (context) => {
  const area = space(context)
  // Everything above it is open, so that only the rights of the folder and of the socket decide.
  for (const folder of [area.base, area.profile]) fs.chmodSync(folder, 0o755)
  const app = await standIn(area)
  context.after(app.close)
  const { place } = placeOf(area)
  // Python is there on every Linux, and another user may not be allowed to run this node.
  const tryIt = (target) => spawnSync('sudo', ['-n', '-u', 'nobody', 'python3', '-c', `import socket,sys\ns=socket.socket(socket.AF_UNIX)\ntry:\n s.connect(sys.argv[1]); print('in')\nexcept OSError as e: print(e.errno)`, target], { encoding: 'utf8', timeout: 10_000, cwd: '/' }).stdout.trim()
  assert.equal(tryIt(place), String(os.constants.errno.EACCES), 'the folder')
  fs.chmodSync(path.dirname(place), 0o755)
  assert.equal(tryIt(place), String(os.constants.errno.EACCES), 'the socket alone')
  assert.equal(spawnSync('sudo', ['-n', '-u', 'nobody', 'cat', endpointFile(area.profile)], { encoding: 'utf8', timeout: 10_000, cwd: '/' }).stdout, '', 'the key')
  // Such a folder no tool uses.
  await assert.rejects(ask(area), { code: WINDOWS ? undefined : 'app-not-running' })
})

test('a stranger hears one random number and nothing else', { timeout: 30_000 }, async (context) => {
  const area = space(context)
  const app = await standIn(area)
  context.after(app.close)
  const { place, key } = placeOf(area)
  const request = { tool: 'live_state', args: {}, via: 'cli' }
  const tries = {
    'a request without a proof': () => request,
    'a proof with another key': (n) => { const mine = random(); return { n: mine, m: proofOf(random(), 'tool', place, n, mine) } },
    'a proof for another place': (n) => { const mine = random(); return { n: mine, m: proofOf(key, 'tool', `${place}x`, n, mine) } },
    'the proof of the other side': (n) => { const mine = random(); return { n: mine, m: proofOf(key, 'app', place, n, mine) } },
    'a proof that was used before': () => app.used,
    'no proof': () => ({ n: random() }),
    'a list': () => '[1]\n', 'no JSON': () => 'GET / HTTP/1.1\n', 'a long line': () => 'x'.repeat(5000),
  }
  const good = await shake(area)
  app.used = { n: random(), m: '' }
  app.used.m = proofOf(key, 'tool', place, good.lines[0].n, app.used.n)
  good.socket.destroy()
  const numbers = new Set()
  for (const [label, make] of Object.entries(tries)) {
    const line = dial(place)
    await until(() => line.lines.length === 1, label)
    assert.deepEqual([Object.keys(line.lines[0]).sort(), line.lines[0].v], [['n', 'v'], 1], label)
    numbers.add(line.lines[0].n)
    line.say(make(line.lines[0].n))
    if (label === 'no proof') line.say(request)
    await until(() => line.closed, `the end: ${label}`)
    assert.equal(line.lines.length, 1, label)
  }
  assert.equal(numbers.size, Object.keys(tries).length, 'a new number each time')
  // One that only listens, as every user of a Windows computer can: cut after a moment.
  const from = Date.now()
  const silent = dial(place)
  // One byte at a time buys no more time.
  const slow = dial(place)
  const drip = setInterval(() => { if (!slow.closed) slow.say(' ') }, 200)
  await until(() => silent.closed && slow.closed, 'who says nothing is cut', LIMITS.handshakeMs + 1500)
  clearInterval(drip)
  assert.ok(Date.now() - from >= LIMITS.handshakeMs - 100)
  assert.deepEqual([silent.lines.length, slow.lines.length, app.asked.length, app.calls.length], [1, 1, 0, 0])
  // Many of them do not keep the owner's tool out for longer than that.
  const crowd = Array.from({ length: MOST * 3 }, () => dial(place))
  await until(() => crowd.filter((line) => line.closed).length >= MOST * 2, 'the ones that are too many')
  assert.ok(crowd.filter((line) => line.lines.length).length <= MOST)
  await until(() => crowd.every((line) => line.closed), 'all of them are cut', LIMITS.handshakeMs + 1500)
  assert.equal((await ask(area)).window.answers, true)
})

test('a request that is too long, unknown or for another tool gets no answer from a window', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const app = await standIn(area)
  context.after(app.close)
  for (const [request, code] of [[{ tool: 'vault_list', args: {} }, 'not-found'], [{ tool: '__proto__' }, 'not-found'], [{ args: {} }, 'not-found'], [{ tool: 'live_state', args: { x: 1 } }, 'bad-request'], [{ tool: 'log_level', args: { minutes: 9999 } }, 'bad-request']]) {
    const line = await shake(area)
    line.say(request)
    await until(() => line.closed, 'the answer')
    assert.deepEqual([line.lines.length, line.lines[2].ok, line.lines[2].error.code], [3, false, code])
  }
  const long = await shake(area)
  long.say('x'.repeat(LIMITS.requestBytes + 70_000))
  await until(() => long.closed, 'the end')
  assert.equal(long.lines.length, 2)
  // Two requests in one connection: the second is nobody's.
  const twice = await shake(area)
  twice.say({ tool: 'log_level', args: {} }); twice.say({ tool: 'log_level', args: { level: 'info' } })
  await until(() => twice.closed, 'the end')
  assert.deepEqual([twice.lines.length, app.asked.length, app.detail.length], [3, 0, 1])
})

test('who took the place of the app learns nothing, and the tool does not believe them', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const app = await standIn(area)
  const endpoint = placeOf(area)
  app.close()
  const heard = []
  // It does not know the key: the best it can do is to say the proof back, or to say yes.
  for (const answer of [(hello) => ({ m: hello.m }), () => ({ ok: true, value: {} }), () => ({ m: random() }), () => null]) {
    const parts = []
    const server = net.createServer((socket) => {
      socket.on('error', () => {})
      socket.write(`${JSON.stringify({ v: 1, n: random() })}\n`)
      socket.on('data', (part) => { parts.push(part); if (parts.length === 1) { const said = answer(JSON.parse(part)); if (said) socket.write(`${JSON.stringify(said)}\n`); else socket.end() } })
    })
    if (!WINDOWS) fs.mkdirSync(path.dirname(endpoint.place), { recursive: true, mode: 0o700 })
    await new Promise((resolve) => { server.listen(endpoint.place, resolve) })
    fs.writeFileSync(endpointFile(area.profile), JSON.stringify(endpoint), { mode: 0o600 })
    await assert.rejects(ask(area, 'live_state', {}, { who: 'Claude' }), { code: 'app-not-running' })
    heard.push(Buffer.concat(parts).toString())
    await new Promise((resolve) => { server.close(resolve) })
  }
  for (const text of heard) {
    assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ['m', 'n'], 'a number and a proof, no request')
    assert.ok(!text.includes(endpoint.key))
  }
})

test('the note of where it is counts only as a whole: this access, this user, a socket', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const app = await standIn(area)
  context.after(app.close)
  const file = endpointFile(area.profile)
  const good = placeOf(area)
  const other = path.join(area.base, 'x.sock')
  const write = (value, mode = 0o600) => { fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); fs.chmodSync(file, mode) }
  assert.ok(readEndpoint(area.profile))
  for (const [label, value] of Object.entries({
    'another access': { ...good, s: '0'.repeat(16) }, 'no access': { ...good, s: undefined }, 'another version': { ...good, v: 2 }, 'a short key': { ...good, key: 'ab' }, 'no key': { ...good, key: undefined },
    'a file': { ...good, place: file }, 'a relative path': { ...good, place: 'x' }, 'not there': { ...good, place: other }, 'a port': { ...good, place: 8080 }, 'an address': { ...good, place: '\\\\server\\pipe\\fanotes-audit-00000000000000000000000000000000' },
    'no JSON': '{', nothing: 'null',
  })) { write(value); assert.equal(readEndpoint(area.profile), null, label) }
  write(good)
  assert.ok(readEndpoint(area.profile))
  if (!WINDOWS) {
    write(good, 0o644)
    assert.equal(readEndpoint(area.profile), null, 'others can read it')
    fs.chmodSync(file, 0o600)
    fs.chmodSync(path.dirname(good.place), 0o755)
    assert.equal(readEndpoint(area.profile), null, 'others can enter the folder')
  }
})

test('a long path, a disk without sockets, a crash before: it listens all the same and leaves nothing', { timeout: 20_000, skip: WINDOWS ? 'pipes have no path' : ROOM ? false : 'the path of the temporary folder is too long' }, async (context) => {
  const area = space(context)
  const temporary = path.join(area.base, 't')
  fs.mkdirSync(temporary)
  const profile = path.join(area.base, 'Ein langer Name für einen Ordner'.repeat(3), 'Profil')
  fs.mkdirSync(profile, { recursive: true })
  const long = createLiveHost({ userData: () => profile, temporary, answer: async () => ({}) })
  const session = newSession({ now: Date.now(), minutes: 5, version: ownVersion(), vaultPath: area.vault })
  const wish = { session, holds: () => true, log: () => {} }
  assert.equal(await long.open(wish), true)
  const { place } = placeOf({ profile })
  assert.equal(path.dirname(path.dirname(place)), temporary)
  assert.equal(fs.statSync(path.dirname(place)).mode & 0o777, 0o700)
  long.close()
  assert.deepEqual([fs.readdirSync(temporary), fs.readdirSync(auditFolder(profile))], [[], []])

  // Left by a crash: the socket, the note, and beside them something of somebody else that stays.
  const folder = path.join(auditFolder(area.profile), 'live')
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  spawnSync(process.execPath, ['-e', `const s = require('net').createServer().listen(${JSON.stringify(path.join(folder, '0123abcd'))}, () => process.kill(process.pid, 'SIGKILL'))`], { timeout: 10_000 })
  assert.ok(fs.lstatSync(path.join(folder, '0123abcd')).isSocket())
  const host = createLiveHost({ userData: () => area.profile, temporary, answer: async () => ({}) })
  assert.equal(await host.open(wish), true)
  assert.equal(fs.existsSync(path.join(folder, '0123abcd')), false)
  assert.equal(path.dirname(placeOf(area).place), folder)
  host.close()
  fs.mkdirSync(folder, { mode: 0o700 })
  fs.writeFileSync(path.join(folder, 'fremd.txt'), 'x')
  assert.equal(await host.open(wish), true)
  assert.equal(path.dirname(path.dirname(placeOf(area).place)), temporary, 'a folder that is not empty is not used')
  host.close()
  assert.deepEqual(fs.readdirSync(folder), ['fremd.txt'])
  // Killed while it listened there: the next start takes that folder away as well, and nothing that is not its own.
  const other = path.join(temporary, 'fanotes-audit-abcdef')
  fs.mkdirSync(other)
  for (let time = 0; time < 2; time += 1) spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(__dirname, 'live-host.cjs'))}).createLiveHost({ userData: () => ${JSON.stringify(area.profile)}, temporary: ${JSON.stringify(temporary)}, answer: async () => ({}) }).open({ session: { id: 'x' }, holds: () => true, log() {} }).then(() => process.kill(process.pid, 'SIGKILL'))`], { timeout: 10_000 })
  assert.equal(fs.readdirSync(temporary).length, 2)
  assert.equal(await host.open(wish), true)
  host.close()
  assert.deepEqual(fs.readdirSync(temporary), ['fanotes-audit-abcdef'])
  fs.writeFileSync(endpointFile(area.profile), JSON.stringify({ v: 1, place: path.join(folder, 'fremd.txt') }), { mode: 0o600 })
  assert.equal(await host.open(wish), true)
  host.close()
  assert.deepEqual(fs.readdirSync(folder), ['fremd.txt'])
  // Nowhere to listen: no error, and the access goes on without it.
  fs.rmSync(temporary, { recursive: true })
  assert.equal(await host.open(wish), false)
  assert.equal(host.listening(), false)
})

test('Windows: a name that is taken is not used, and who only reads the pipe hears one number', { timeout: 20_000, skip: WINDOWS ? false : 'named pipes are only on Windows' }, async (context) => {
  const area = space(context)
  const names = ['a', 'b', 'c'].map((letter) => `\\\\.\\pipe\\fanotes-audit-${letter.repeat(8)}${random(12)}`)
  const squatter = net.createServer(() => {})
  await new Promise((resolve) => { squatter.listen(names[0], resolve) })
  context.after(() => squatter.close())
  const left = [...names]
  const host = createLiveHost({ userData: () => area.profile, answer: async () => ({}), nameOf: () => left.shift() })
  context.after(() => host.close())
  const wish = { session: newSession({ now: Date.now(), minutes: 5, version: ownVersion(), vaultPath: area.vault }), holds: () => true, log: () => {} }
  assert.equal(await host.open(wish), true)
  assert.equal(placeOf(area).place, names[1], 'the first name was taken')
  // In a process of its own: a read of a pipe waits, and here it would wait for this very thread to write.
  const program = `const fs = require('fs'); const handle = fs.openSync(process.argv[1], 'r'); const buffer = Buffer.alloc(4096); console.log(buffer.toString('utf8', 0, fs.readSync(handle, buffer, 0, 4096)))`
  const { stdout } = await promisify(execFile)(process.execPath, ['-e', program, names[1]], { timeout: 10_000, killSignal: 'SIGKILL' })
  assert.deepEqual(Object.keys(JSON.parse(stdout)).sort(), ['n', 'v'])
})

// ---------------------------------------------------------------- the end

const hanging = { record: ({ signal }) => new Promise((resolve) => { signal.addEventListener('abort', () => resolve(null), { once: true }) }) }
test('every end of the access cuts the connection at once, also in the middle of a call', { timeout: 60_000 }, async (context) => {
  for (const [label, end, code] of [
    ['stop', ({ host }) => host.stop(), 'stopped-by-owner'],
    ['off on the command line', (_app, area) => cli(area, ['off']), 'audit-off'],
    ['FaNotes is closed', ({ host }) => host.quit(), 'audit-off'],
    ['the app ends without that', ({ host }) => host.close(), 'app-not-running'],
    ['the time is over', ({ clock }) => { clock.ahead = 3_600_001 }, 'expired', 5500],
    ['the file is gone', (_app, area) => fs.rmSync(path.join(auditFolder(area.profile), 'session.json')), 'audit-off'],
  ]) {
    const area = space(context)
    let signal
    const clock = { ahead: 0 }
    const app = appOf(context, area, { record: (wish) => { signal = wish.signal; return hanging.record(wish) }, now: () => Date.now() + clock.ahead, folderMs: 500 })
    app.host.open()
    assert.equal(await app.host.begin(60), true, label)
    await until(() => readEndpoint(area.profile), label)
    const line = await shake(area)
    line.say({ tool: 'performance_trace', args: { seconds: 60 } })
    const idle = await shake(area)
    await until(() => signal, `${label}: the call runs`)
    const tool = cli(area, ['log-follow', '--wait', '20'])
    await sleep(150)
    const from = performance.now()
    await end({ ...app, clock }, area)
    if (['stop', 'FaNotes is closed', 'the app ends without that'].includes(label)) assert.equal(signal.aborted, true, `${label}: in the same moment`)
    await until(() => line.closed && idle.closed, `${label}: cut`, 2000)
    assert.deepEqual([line.lines.length, idle.lines.length, signal.aborted], [2, 2, true], label)
    const { json } = await tool
    assert.equal(json.ok, false, label)
    if (label !== 'the time is over') assert.equal(json.error.code, code, label)
    assert.ok(performance.now() - from < 2000, `${label}: ${Math.round(performance.now() - from)} ms`)
    assert.equal(app.journal.detailed(), false)
    nothingLeft(area)
  }
})

test('nothing waits without an end: to listen, for an answer, for somebody to take it, for a window that hangs', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  let answer = () => new Promise(() => {})
  let signal
  const wish = { session: newSession({ now: Date.now(), minutes: 5, version: ownVersion(), vaultPath: area.vault }), holds: () => true, log: () => {} }
  openSession(area.profile, wish.session)
  const host = createLiveHost({ userData: () => area.profile, answer: (_name, _args, more) => { ({ signal } = more); return answer() }, limits: { listenMs: 100, answerMs: 300, takeMs: 300 } })
  context.after(() => host.close())
  assert.equal(await host.open(wish), true)
  const request = { tool: 'live_state', args: {} }
  // An answer that never comes, however long the tool would wait.
  const never = await shake(area)
  never.say(request)
  await until(() => never.closed, 'an answer that does not come', 2000)
  assert.deepEqual([never.lines.length, signal.aborted], [2, true])
  // Nobody takes the answer: the place is free again, and closing waits for nobody.
  answer = async () => ({ text: 'x'.repeat(4_000_000) })
  const lazy = await Promise.all(Array.from({ length: MOST }, () => shake(area)))
  for (const line of lazy) { line.socket.pause(); line.say(request) }
  await until(() => lazy.every((line) => line.socket.bytesRead > 0 || line.closed), 'the answers')
  answer = async () => ({ fine: true })
  let said = null
  for (const from = Date.now(); !said && Date.now() - from < 5000;) said = await ask(area).catch(() => null)
  assert.deepEqual(said, { fine: true })
  for (const line of lazy) line.socket.destroy()
  host.close()

  // A socket that neither listens nor fails.
  const listen = context.mock.method(net.Server.prototype, 'listen', function never() { return this })
  const from = Date.now()
  assert.equal(await host.open(wish), false)
  assert.ok(Date.now() - from < 2000)
  listen.mock.restore()
  nothingLeft(area)

  // Closed before it began to listen, and opened again meanwhile: every call comes back at once.
  const patient = createLiveHost({ userData: () => area.profile, answer: async () => ({}) })
  const soon = Date.now()
  const [first, second, third] = [patient.open(wish), patient.open(wish), patient.open(wish)]
  patient.close()
  assert.deepEqual(await Promise.all([first, second, third]), [false, false, false])
  assert.ok(Date.now() - soon < LIMITS.listenMs / 2, `${Date.now() - soon} ms`)
  nothingLeft(area)
})

/** A window with one profiler, as Chromium has it. `hangs(method)`: this one is never answered. */
const profiledWindow = (hangs = () => false) => {
  const own = { attached: false, records: false }
  own.webContents = { isDestroyed: () => false, debugger: {
    isAttached: () => own.attached, attach: () => { own.attached = true }, detach: () => { own.attached = false; own.records = false },
    sendCommand: async (method) => {
      if (hangs(method)) await new Promise(() => {})
      if (method === 'Profiler.start') own.records = true
      if (method !== 'Profiler.stop') return {}
      if (!own.records) throw new Error('No recording profiles found')
      own.records = false
      return { profile: profileOf('/opt/app') }
    },
  } }
  own.isDestroyed = () => false
  return own
}
/** Whether the main process records, seen from beside. */
const watched = () => {
  const inspector = require('node:inspector')
  const own = { records: 0 }
  own.inspector = { Session: class extends inspector.Session {
    post(method, ...rest) { if (method === 'Profiler.start') { this.on = true; own.records += 1 } if (method === 'Profiler.stop' && this.on) { this.on = false; own.records -= 1 } return super.post(method, ...rest) }
    disconnect() { if (this.on) { this.on = false; own.records -= 1 } return super.disconnect() }
  } }
  return own
}

test('a recording ends with the access, whatever the window does, and the next access can record', { timeout: 30_000 }, async (context) => {
  await Promise.all(['Profiler.enable', 'Profiler.start', 'Profiler.stop'].map(async (hangsAt) => {
    const area = space(context)
    let hangs = true
    const window = profiledWindow((method) => hangs && method === hangsAt)
    const main = watched()
    const app = await standIn(area, { mainWindow: () => window, record: (wish) => recordProfile({ ...wish, seconds: 1, inspector: main.inspector }) })
    context.after(app.close)
    const call = ask(area, 'performance_trace', { seconds: 5 }).then(() => 'answer', (error) => error.code)
    await until(() => main.records === 1, `${hangsAt}: it records`)
    if (hangsAt === 'Profiler.stop') await until(() => main.records === 0 && window.records, 'the window is asked for its profile')
    else await sleep(200)
    app.close()
    await sleep(50)
    assert.deepEqual([main.records, window.attached], [0, false], `${hangsAt}: over at once`)
    assert.equal(await call, 'app-not-running')
    hangs = false
    assert.equal(await app.live.open(app.wish), true)
    assert.ok((await ask(area, 'performance_trace', { seconds: 5 })).window, `${hangsAt}: and again`)
  }))
  // Without an end of the access: the main process all the same, and the window is let go.
  const window = profiledWindow((method) => method === 'Profiler.start')
  const found = await recordProfile({ seconds: 0.1, rendererContents: () => window.webContents, windowMs: 50 })
  assert.deepEqual([found.renderer, found.main.nodes.length > 0, window.attached], [null, true, false])
})

test('the owner\'s own profile goes first, has both files, and writes the one of the main process before it asks the window', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const kinds = (files) => files.map((file) => /^fanotes-(main|renderer|profile)-/u.exec(path.basename(file))[1])
  const window = profiledWindow()
  const own = (name, seconds, from = window) => captureProfile({ seconds, directory: path.join(area.base, name), rendererContents: () => from.webContents })
  const app = await standIn(area, { mainWindow: () => window, record: recordProfile })
  context.after(app.close)
  const trace = () => ask(area, 'performance_trace', { seconds: 5 }).then(() => 'answer', (error) => error.code)
  // It begins while an agent records, and the agent asks again while it runs.
  const running = trace()
  await until(() => window.records, 'the agent records')
  const files = own('first', 0.6)
  assert.equal(await running, 'busy')
  assert.equal(await trace(), 'busy')
  assert.deepEqual(kinds(await files), ['main', 'renderer', 'profile'])
  assert.equal(window.attached, false)
  // The window hangs at the end, for longer than an agent would wait: the first file is there, and the others come.
  let hangs = true
  const slow = profiledWindow()
  const { sendCommand } = slow.webContents.debugger
  slow.webContents.debugger.sendCommand = async (method) => { if (method === 'Profiler.stop') while (hangs) await sleep(10); return sendCommand(method) }
  const late = own('second', 0.1, slow)
  await until(() => fs.existsSync(path.join(area.base, 'second')) && fs.readdirSync(path.join(area.base, 'second')).length === 1, 'the file of the main process', 2000)
  // Meanwhile an agent hears about the main process, and leaves the window alone.
  const [beside] = await Promise.all([recordProfile({ seconds: 0.2, rendererContents: () => slow.webContents }), sleep(3300)])
  assert.deepEqual([beside.renderer, slow.records], [null, true])
  hangs = false
  assert.deepEqual(kinds(await late), ['main', 'renderer', 'profile'])
})

test('without its mark no access counts, for a connection that is open as well', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const { host, seen } = appOf(context, area)
  host.open()
  await host.begin(60)
  await until(() => readEndpoint(area.profile), 'the app listens')
  const line = await shake(area)
  assert.equal(closeMark(area.profile), true)
  line.say({ tool: 'live_state', args: {} })
  await until(() => line.closed, 'cut')
  assert.deepEqual([line.lines.length, seen.asked], [2, []], 'not even asked')
  assert.equal((await cli(area, ['live-state'])).json.error.code, 'audit-off')

  // The access goes away while the window thinks: what it says then goes nowhere.
  const second = space(context)
  const app = await standIn(second, { holds: () => app.asked.length === 0 })
  context.after(app.close)
  const late = await shake(second)
  late.say({ tool: 'live_state', args: {} })
  await until(() => late.closed, 'cut')
  assert.deepEqual([late.lines.length, app.asked.length, app.calls.length], [2, 1, 0])
})

/** An app that listens, in a process of its own: `said()` is what it printed, 'asked' when its window was asked. */
const another = async (context, area) => {
  const program = `
    const { standIn } = require(${JSON.stringify(path.join(__dirname, '../../scripts/lib/audit-live-fixture.cjs'))})
    standIn({ profile: ${JSON.stringify(area.profile)}, vault: ${JSON.stringify(area.vault)} }, { window: () => { console.log('asked'); return undefined } }).then(() => console.log('ready'))
    setInterval(() => {}, 1000)`
  const child = spawn(process.execPath, ['-e', program], { stdio: ['ignore', 'pipe', 'inherit'] })
  context.after(() => child.kill('SIGKILL'))
  let said = ''
  child.stdout.on('data', (part) => { said += part })
  await until(() => said.includes('ready'), 'the app listens', 10_000)
  return { child, said: () => said }
}

test('the app is killed in the middle of a call: an error soon, and the next start goes on', { timeout: 30_000 }, async (context) => {
  const area = space(context)
  const { child, said } = await another(context, area)
  const call = ask(area)
  await until(() => said().includes('asked'), 'the call runs')
  const from = Date.now()
  child.kill('SIGKILL')
  await assert.rejects(call, { code: 'app-not-running' })
  assert.ok(Date.now() - from < 1500)
  await assert.rejects(ask(area), { code: 'app-not-running' })
  // Started again: the access goes on (its mark is still there), and so does the connection, with a new key.
  const { key } = placeOf(area)
  const { host } = appOf(context, area)
  host.open()
  assert.equal(host.state().on, true)
  await until(() => readEndpoint(area.profile) && placeOf(area).key !== key, 'the app listens again')
  assert.equal((await ask(area)).window.answers, true)
})

test('killed, and the access is over at the next start: what the connection left goes then', { timeout: 30_000 }, async (context) => {
  const area = space(context)
  const { child } = await another(context, area)
  child.kill('SIGKILL')
  await until(() => child.signalCode, 'it is gone')
  const { place } = placeOf(area)
  assert.ok(WINDOWS || fs.lstatSync(place).isSocket())
  const { host } = appOf(context, area, { now: () => Date.now() + 9 * 3_600_000 })
  host.open()
  assert.equal(host.state().on, false)
  nothingLeft(area)
  assert.ok(WINDOWS || !fs.existsSync(place))
})

test('an app that hangs: the command says so and is gone soon, also when nobody can connect any more', { timeout: 40_000 }, async (context) => {
  const area = space(context)
  const program = `
    const { standIn } = require(${JSON.stringify(path.join(__dirname, '../../scripts/lib/audit-live-fixture.cjs'))})
    standIn({ profile: ${JSON.stringify(area.profile)}, vault: ${JSON.stringify(area.vault)} }).then(() => { require('fs').writeSync(1, 'ready'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 35000); process.exit() })`
  const child = spawn(process.execPath, ['-e', program], { stdio: ['ignore', 'pipe', 'inherit'] })
  const crowd = []
  context.after(() => { child.kill('SIGKILL'); for (const line of crowd) line.socket.destroy() })
  await new Promise((resolve) => { child.stdout.once('data', resolve) })
  // Windows keeps four places ready: with these taken, connecting itself does not end.
  for (let index = 0; index < 4; index += 1) crowd.push(dial(placeOf(area).place))
  await sleep(300)
  const from = Date.now()
  const failed = await promisify(execFile)(process.execPath, [path.join(__dirname, 'fanotes-audit.cjs'), 'live-state', '--json'], { env: { ...process.env, FANOTES_USER_DATA: area.profile }, timeout: 30_000 }).then(() => null, (error) => error)
  assert.deepEqual([failed.code, JSON.parse(failed.stdout).error.code], [1, 'app-not-running'])
  assert.ok(Date.now() - from < 10_000, `${Date.now() - from} ms`)
})

// ---------------------------------------------------------------- the log

test('every call is in the access log before its answer, once, with who asked and how', { timeout: 30_000 }, async (context) => {
  const area = space(context)
  const { host } = appOf(context, area)
  host.open()
  await host.begin(60)
  await until(() => readEndpoint(area.profile), 'the app listens')
  assert.equal((await cli(area, ['live-state', '--names', '--json'])).exit, 0)
  assert.equal((await cli(area, ['log-level', '--minutes', '99'])).json.error.code, 'bad-request')
  const line = await shake(area)
  line.say({ tool: 'log_level', args: { level: 'info' }, via: 'mcp', who: 'Claude \u001b[31mCode 2' })
  await until(() => line.closed, 'the answer')
  const calls = lines(area).filter((entry) => entry.k === 'call')
  assert.deepEqual(calls.map((entry) => [entry.tool, entry.ok, entry.via, entry.who ?? null, entry.names]), [['live_state', true, 'cli', null, true], ['log_level', false, 'cli', null, false], ['log_level', true, 'mcp', 'Claude 31mCode 2', false]])

  // The order, and no line, no answer.
  const second = space(context)
  const order = []
  let full = false
  const app = await standIn(second, { log: () => { if (full) throw new Error('full'); order.push(`log ${by?.lines.length}`) } })
  context.after(app.close)
  let by = await shake(second)
  by.say({ tool: 'live_state', args: {} })
  await until(() => by.closed, 'the answer')
  assert.deepEqual([order, by.lines.length], [['log 2'], 3])
  full = true
  await assert.rejects(ask(second), (error) => error.code === 'no-log' && error.logged === false)
  assert.equal((await cli(second, ['live-state'])).json.error.code, 'no-log')
  await assert.rejects(ask(second, 'log_level', { minutes: 5 }), { code: 'no-log' })
  assert.deepEqual(app.detail, [], 'what is not written down changes nothing')
})

// ---------------------------------------------------------------- the answers

test('the server is asked at most once a minute; a window that hangs is told as such', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  let ahead = 0
  const app = await standIn(area, { now: () => Date.now() + ahead })
  context.after(app.close)
  const asked = () => app.asked.filter((question) => question.what === 'compare').length
  const first = await ask(area, 'check_sync')
  assert.deepEqual([first.full, first.rows.length, asked()], [false, 6, 1])
  assert.equal((await ask(area, 'check_sync')).comparedAt, first.comparedAt)
  await assert.rejects(ask(area, 'check_sync', { full: true }), (error) => error.code === 'busy' && /^Ask again in \d+ seconds\.$/u.test(error.next))
  assert.equal(asked(), 1)
  ahead = 61_000
  assert.equal((await ask(area, 'check_sync', { full: true })).full, true)
  assert.equal((await ask(area, 'check_sync')).full, true, 'the full one says all the other one does')
  assert.equal(asked(), 2)
  // What was found belongs to the access it was found for.
  app.close()
  await app.live.open(app.wish)
  await ask(area, 'check_sync')
  assert.equal(asked(), 3)

  const second = space(context)
  const hung = await standIn(second, { window: () => undefined })
  context.after(hung.close)
  const waits = ask(second, 'check_sync').catch((error) => error.code)
  await until(() => hung.asked.length === 1, 'the comparison runs')
  await assert.rejects(ask(second, 'check_sync'), { code: 'busy' }, 'only one at a time')
  const state = await ask(second)
  assert.deepEqual([state.window, state.sync, state.processes.length], [{ answers: false }, null, 2])
  hung.close()
  assert.equal(await waits, 'app-not-running')
  assert.equal(hung.asked.filter((question) => question.what === 'cancel').length, 2, 'the window hears that nobody waits')
})

test('a picture of the window: only on request, only of what may be seen, only of the moment that was looked at', { timeout: 30_000 }, async (context) => {
  const area = space(context)
  // What the window says, one after the other; the last answer stays.
  let before = [{ words: '# Algebra', at: PLACES }]
  let after = [{ same: true }]
  let mark
  const drawn = async () => imageOf(mark)
  let image = drawn
  let taken = 0
  const next = (list) => (list.length > 1 ? list.shift() : list[0])
  const app = await standIn(area, {
    markMs: 250,
    window: (what, wish) => (what === 'before-picture' ? (mark = wish.mark, next(before)) : what === 'after-picture' ? next(after) : WINDOW[what]),
    journal: { clean: require('./redact.cjs').createRedactor({ secrets: () => [] }).value },
    mainWindow: () => ({ isDestroyed: () => false, webContents: { isDestroyed: () => false, capturePage: () => { taken += 1; return image() } } }),
  })
  context.after(app.close)
  const say = async (...more) => (await cli(area, ['window-snapshot', '--mode=picture', ...more, '--json'])).json
  const why = async (...more) => { const { error } = await say(...more); assert.deepEqual(listKept(area.profile), [], 'no file without an answer'); return [error.code, taken] }

  assert.deepEqual(await why(), ['refused', 0], 'not asked for text')
  // Also when somebody asks the app without the tool.
  await assert.rejects(ask(area, 'window_snapshot', { mode: 'picture' }), { code: 'refused' })
  for (const word of ['other', 'frame', 'secret', 'people', 'hidden', 'something new']) { before = [{ why: word }]; assert.deepEqual(await why('--text'), ['refused', 0], word) }
  before = [undefined]
  before = [{}]
  assert.deepEqual(await why('--text'), ['refused', 0], 'no answer that is one')
  // Something in it that the other tools would blank: nobody can blank a picture.
  before = [{ words: `${'Wort '.repeat(300_000)}\nPasswort: Sommer-2026-Haus`, at: PLACES }]
  assert.equal((await why('--text'))[0], 'refused')
  // It changes all the time, or once.
  before = [{ words: 'Text', at: PLACES }]; after = [{ same: false }]; taken = 0
  assert.deepEqual(await why('--text'), ['refused', 4])
  before = [{ words: 'Text', at: PLACES }, { why: 'other' }]; taken = 0
  assert.deepEqual(await why('--text'), ['refused', 1], 'a dialog came in between')
  image = async () => { throw new Error('no') }; before = [{ words: 'Text', at: PLACES }]; after = [{ same: true }]
  assert.equal((await why('--text'))[0], 'timeout')
  image = async () => ({ ...imageOf(mark), getSize: () => ({ width: 0, height: 0 }) })
  assert.equal((await why('--text'))[0], 'failed')
  // A picture without its mark is from before the look: another one is taken, and none is given when the mark never comes.
  after = [{ same: true }]
  const old = imageOf(mark)
  const marks = () => app.asked.filter((question) => question.what === 'after-picture').length
  for (const [name, made] of [['the one before', async () => old], ['a field that is another grey', async () => imageOf(mark.with(2, (mark[2] + 60) % 256))], ['a field that is no grey', async () => { const image = imageOf(mark); const pixels = image.toBitmap(); pixels[9] = (pixels[9] + 60) % 256; return { ...image, crop: () => ({ toBitmap: () => pixels }) } }], ['half as large', async () => ({ ...imageOf(mark), getSize: () => ({ width: 4, height: 1 }) })]]) {
    image = made; taken = 0
    const ended = marks()
    const { error } = await say('--text')
    assert.deepEqual([error.code, error.message, taken >= 2 && taken <= 4, listKept(area.profile).length, marks() - ended], ['refused', 'The window is still drawing.', true, 0, 1], name)
  }
  image = drawn
  for (const at of [undefined, 'x', PLACES.slice(1), PLACES.with(3, null), PLACES.with(3, [2, 0.5]), PLACES.with(3, [Number.NaN, 0.5])]) {
    before = [{ words: 'Text', at }]
    const { ok, error } = await say('--text')
    assert.deepEqual([ok, error?.message], [false, 'The window is still drawing.'], `a window that does not say where: ${JSON.stringify(at)}`)
  }
  before = [{ words: 'Text', at: PLACES }]
  const seen = new Set()
  image = async () => { seen.add(JSON.stringify(mark)); return taken === 1 ? old : taken === 2 ? imageOf(mark.map((grey) => grey + (grey > 100 ? -6 : 6))) : drawn() }
  after = [{ same: false }, { same: true }]; taken = 0
  const { ok, data } = await say('--text')
  assert.deepEqual([ok, taken, data.width, data.height, data.bytes], [true, 3, 8, 1, PNG.length])
  assert.equal(seen.size, 2, 'every turn has its own mark')
  assert.deepEqual(listKept(area.profile).map(({ id, kind, names }) => [id, kind, names]), [[data.file, 'picture', true]])
  assert.deepEqual(fs.readFileSync(path.join(keptFolder(area.profile), `${data.file}.png`)), PNG)
  // One line for one call: the app has written it.
  assert.deepEqual([app.calls.filter((call) => call.answer.ok).length, lines(area).filter((line) => line.k === 'call' && line.ok).length], [1, 0])
  // Also when nothing comes of it after the app has answered.
  const failing = { failed: () => { throw new Error('full') }, 'audit-off': (file) => { closeMark(area.profile); return writeKept(area.profile, file) } }
  for (const [code, files] of Object.entries(failing)) {
    before = [{ words: 'Text', at: PLACES }]; after = [{ same: true }]
    const [byApp, byTool] = [app.calls.length, lines(area).length]
    const { json } = await cli(area, ['window-snapshot', '--mode=picture', '--text', '--json'], { files })
    assert.deepEqual([json.error.code, app.calls.length - byApp, lines(area).length - byTool, listKept(area.profile).length], [code, 1, 0, 1], code)
  }
  openSession(area.profile, JSON.parse(fs.readFileSync(path.join(auditFolder(area.profile), 'session.json'), 'utf8')))
  // One after the other is never "busy": the turn is over before the answer goes out.
  before = [{ why: 'other' }]
  for (let turn = 0; turn < 40; turn += 1) await assert.rejects(ask(area, 'window_snapshot', { mode: 'picture', text: true }), { code: 'refused' })
  // The words of the app; what stands in the note only as a length.
  const tree = (await cli(area, ['window-snapshot', '--json'])).json.data
  assert.deepEqual(tree.parts.map((part) => part.role), ['main', 'button', 'treeitem', 'other', 'note-text', 'textbox', 'other'])
  assert.deepEqual([tree.parts[3].withheld, tree.parts[4].characters, tree.parts[5].secret, tree.parts[5].filled], [true, 900, true, undefined])
  assert.deepEqual(app.calls.at(-1).args.mode, 'tree')
})

test('a mark is only found where the window says it is: every place is two numbers inside the picture', () => {
  // All fields alike, so that a place that is taken for another one always fits; with a real mark only one time in twenty.
  const greys = Array(8).fill(100)
  const finds = (places) => showsMark(imageOf(greys), greys, places)
  assert.equal(finds(PLACES), true)
  for (const part of [null, undefined, Number.NaN, '0', '', true, false, [], [0], {}, -0.1, 1, 2, Infinity]) for (const place of [[part, 0.5], [0.5, part]]) assert.equal(finds(PLACES.with(3, place)), false, JSON.stringify(place))
  for (const places of [undefined, null, 'x', {}, [], PLACES.slice(1), [...PLACES, PLACES[0]], PLACES.with(3, null), PLACES.with(3, 'ab'), PLACES.with(3, [0.5]), PLACES.with(3, [0.5, 0.5, 0.5]), Array(8).fill([null, null])]) assert.equal(finds(places), false, JSON.stringify(places))
})

test('the access ends while the window still draws: the mark goes, and the call too', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const app = await standIn(area, { mainWindow: () => ({ isDestroyed: () => false, webContents: { isDestroyed: () => false, capturePage: async () => imageOf([0, 0, 0, 0, 0, 0, 0, 0]) } }) })
  context.after(app.close)
  const asked = ask(area, 'window_snapshot', { mode: 'picture', text: true }).then(() => 'answered', () => 'ended')
  await until(() => app.asked.some((question) => question.what === 'before-picture'), 'the window is asked')
  await sleep(150)
  app.close()
  assert.equal(await asked, 'ended')
  await until(() => app.asked.at(-1).what === 'after-picture', 'the mark is taken away', 3000)
})

test('a window that is closed while it still draws: a clean answer, whatever is left of it', { timeout: 20_000 }, async (context) => {
  for (const left of [null, { isDestroyed: () => true }, { isDestroyed: () => false, webContents: { isDestroyed: () => true } }]) {
    const area = space(context)
    let window = { isDestroyed: () => false, webContents: { isDestroyed: () => false, capturePage: async () => { setTimeout(() => { window = left }, 20); return imageOf([0, 0, 0, 0, 0, 0, 0, 0]) } } }
    const app = await standIn(area, { mainWindow: () => window })
    context.after(app.close)
    await assert.rejects(ask(area, 'window_snapshot', { mode: 'picture', text: true }), { code: 'timeout' })
  }
})

test('pictures and pages go with the access, however it ends; snapshots and reports stay', { timeout: 30_000 }, async (context) => {
  const area = space(context)
  const drawn = require('../../scripts/lib/audit-fixture.cjs').archive
  area.put('N.fanote', await drawn({ text: '# N\n', preview: 'current' }))
  const { host } = appOf(context, area)
  host.open()
  const kinds = () => listKept(area.profile).map((item) => item.kind).sort()
  const fill = async () => { assert.equal((await cli(area, ['render-note', '--note=N.fanote', '--text', '--json'])).json.ok, true); assert.equal((await cli(area, ['report-export', '--json'])).json.ok, true) }
  await host.begin(60)
  await fill()
  const entry = lines(area).findLast((line) => line.tool === 'render_note')
  assert.deepEqual([entry.o, (await host.status()).entries.find((line) => line.tool === 'render_note').text], [{ note: '…', text: true }, true], 'the card says "mit Notiztext"')
  assert.deepEqual(kinds(), ['preview', 'report'])
  host.stop()
  assert.deepEqual(kinds(), ['report'])
  // Ended by the tool itself, while the app does not run.
  const second = space(context)
  second.put('N.fanote', await drawn({ text: '# N\n', preview: 'current' }))
  openSession(second.profile, newSession({ now: Date.now(), minutes: 15, version: ownVersion(), vaultPath: second.vault }))
  const render = (more = {}) => cli(second, ['render-note', '--note=N.fanote', '--text', '--json'], more)
  assert.equal((await render()).json.ok, true)
  assert.equal(listKept(second.profile).length, 1)
  await cli(second, ['off'])
  assert.deepEqual(listKept(second.profile), [])
  // The app was killed: at its next start, whether the time was up or not.
  const third = space(context)
  third.put('N.fanote', await drawn({ text: '# N\n', preview: 'current' }))
  const session = newSession({ now: Date.now() - 20 * 60_000, minutes: 15, version: ownVersion(), vaultPath: third.vault })
  openSession(third.profile, session)
  const { saveKept } = require('./kept.cjs')
  saveKept(third.profile, { kind: 'picture', names: true, bytes: PNG })
  saveKept(third.profile, { kind: 'snapshot', text: 'x\n' })
  const next = createAccessHost({ userData: () => third.profile, version: ownVersion(), confirm: async () => true })
  context.after(() => next.close())
  next.open()
  assert.deepEqual([next.state().on, listKept(third.profile).map((item) => item.kind)], [false, ['snapshot']])
  // And without anything that says there was an access.
  saveKept(third.profile, { kind: 'preview', names: true, bytes: PNG })
  const last = createAccessHost({ userData: () => third.profile, version: ownVersion(), confirm: async () => true })
  context.after(() => last.close())
  last.open()
  assert.deepEqual(listKept(third.profile).map((item) => item.kind), ['snapshot'])
})

test('a picture another program holds open at the end goes a little later, while the app runs', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const { host } = appOf(context, area, { folderMs: 100 })
  host.open()
  await host.begin(15)
  const held = writeKept(area.profile, { kind: 'picture', names: true, bytes: PNG })
  held.keep()
  const real = fs.unlinkSync
  fs.unlinkSync = (file, ...more) => { if (/picture-/u.test(file)) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); return real(file, ...more) }
  try { host.stop() } finally { fs.unlinkSync = real }
  assert.deepEqual(listKept(area.profile).map((item) => item.id), [held.id])
  await until(() => listKept(area.profile).length === 0, 'the picture goes')
})

test('every file that shows a person is known to the list of what a picture may show', () => {
  // Someone new here: is it a dialog (closed anyway), or does it belong to PEOPLE in src/lib/audit/windowView.ts?
  const known = ['App.tsx', 'components/DrawingBoard.tsx', 'components/LivePeople.tsx', 'components/SharePresence.tsx', 'components/ShareWithUserDialog.tsx', 'components/SharedWithMePanel.tsx', 'components/SyncSettingsSection.tsx', 'components/useLiveNote.ts', 'lib/collab/liveAwareness.ts', 'lib/collab/liveEditor.ts', 'lib/collab/liveNotes.ts', 'lib/sync/userShares.ts']
  const root = path.join(__dirname, '..', '..', 'src')
  const read = (name) => fs.readFileSync(path.join(root, name), 'utf8')
  const found = fs.readdirSync(root, { recursive: true }).map((name) => name.replaceAll('\\', '/')).filter((name) => /\.tsx?$/u.test(name) && !/\.test\./u.test(name) && /LivePerson|liveInitials|SharePeople|\.peer\b|\.recipient\.username|yCollab/u.test(read(name)))
  assert.deepEqual(found.sort(), known.sort())
  // And the names in it are still the ones of the components.
  const people = /const PEOPLE = `([^`]+)`/u.exec(read('lib/audit/windowView.ts'))[1]
  const places = { 'share-presence': 'components/SharePresence.tsx', 'live-avatar': 'components/LivePeople.tsx', 'live-pen': 'components/DrawingBoard.tsx', 'shared-with-me__list': 'components/SharedWithMePanel.tsx', 'cm-ySelectionCaret': '../node_modules/y-codemirror.next/src/y-remote-selections.js' }
  assert.deepEqual([...people.matchAll(/\.([\w-]+)/gu)].map((match) => match[1]).sort(), Object.keys(places).sort())
  for (const [name, file] of Object.entries(places)) assert.match(read(file), new RegExp(`['"\`]${name}[ '"\`]`, 'u'), name)
  for (const [file, marks] of [['components/FileTree.tsx', ['data-path={entry.relativePath}', 'data-renaming={entry.relativePath}']], ['components/VaultOverview.tsx', ['data-path={folder.id}', 'data-path={tab.path}']]]) for (const mark of marks) assert.ok(read(file).includes(mark), mark)
  // The layers a picture may show are on both lists.
  for (const [name, file] of [['lw-laser-layer', 'lib/laserPointer.ts'], ['lw-laser-dot', 'lib/laserPointer.ts'], ['lw-pen-pointer', 'lib/penPointer.ts']]) {
    assert.ok(read(file).includes(`'${name}'`), name)
    assert.equal(read('lib/audit/windowView.ts').split(`.${name}`).length, 3, name)
  }
})

test('new lines of the journal come soon, each once, and the command ends with the access', { timeout: 30_000 }, async (context) => {
  const area = space(context)
  const { host, journal } = appOf(context, area)
  host.open()
  await host.begin(60)
  await until(() => readEndpoint(area.profile), 'the app listens')
  journal.record('info', 'save', 'text', { ms: 1 })
  await journal.flush()
  const follow = async (args) => { const { json } = await cli(area, ['log-follow', '--json', ...args]); assert.equal(json.ok, true, JSON.stringify(json)); return json }
  const start = await follow(['--wait', '0'])
  assert.deepEqual([start.data.entries, start.source], [[], 'app'])
  const from = performance.now()
  const waits = follow(['--wait', '20', '--after', start.next, '--level', 'warn'])
  await sleep(400)
  journal.record('info', 'save', 'text', { ms: 2 })
  await sleep(100)
  journal.record('error', 'save', 'failed', { code: 'ENOSPC' })
  journal.record('warn', 'open', 'slow', { ms: 900 })
  const first = await waits
  assert.ok(performance.now() - from < 5000)
  // The error is written at once: a tool that began late may see it alone, and the other one comes next.
  const both = first.data.entries.length === 2 ? first : await follow(['--wait', '5', '--after', first.next, '--level', 'warn'])
  assert.deepEqual([...new Set([...first.data.entries, ...both.data.entries].map((entry) => entry.event))].sort(), ['failed', 'slow'])
  const second = await follow(['--wait', '0', '--after', both.next])
  assert.deepEqual(second.data.entries, [])
  // Many lines in steps of 50: each once, in their order.
  for (let index = 0; index < 100; index += 1) for (const area of ['save', 'open', 'sync', 'vault']) journal.record('info', area, 'text', { ms: index })
  await journal.flush()
  const seen = []
  let next = second.next
  for (;;) { const part = await follow(['--wait', '0', '--after', next, '--limit', '50']); if (!part.data.entries.length) break; seen.push(...part.data.entries.map((entry) => `${entry.ms} ${entry.area}`)); next = part.next }
  assert.ok(seen.length >= 200, `${seen.length}`)
  assert.deepEqual(seen, Array.from({ length: 100 }, (_item, index) => ['save', 'open', 'sync', 'vault'].map((name) => `${index} ${name}`)).flat().filter((item) => seen.includes(item)))

  // As a command it goes on, one entry per line.
  const output = new PassThrough()
  let text = ''
  output.on('data', (part) => { text += part })
  const goesOn = runCli(['log-follow'], { userData: area.profile, output, watchMs: 50 })
  await sleep(700)
  journal.record('warn', 'sync', 'slow', { ms: 1 })
  await until(() => text.includes('"slow"'), 'the first line')
  journal.record('warn', 'sync', 'failed', { ms: 1 })
  await until(() => text.includes('"failed"'), 'the second line')
  host.stop()
  assert.equal(await goesOn, 1)
  assert.deepEqual(JSON.parse(text.trim().split('\n').at(-1)), failure('stopped-by-owner'))
})

test('more detail ends by itself, on request, and with the access', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const { host, journal } = appOf(context, area)
  host.open()
  await host.begin(15)
  await until(() => readEndpoint(area.profile), 'the app listens')
  journal.record('debug', 'ipc', 'call', { ms: 1 })
  const on = (await cli(area, ['log-level', '--minutes', '30', '--json'])).json
  assert.equal(on.data.level, 'debug')
  assert.ok(Date.parse(on.data.until) <= host.state().until, 'not longer than the access')
  journal.record('debug', 'ipc', 'call', { ms: 2 })
  assert.equal((await cli(area, ['log-level', '--level', 'info', '--json'])).json.data.level, 'info')
  journal.record('debug', 'ipc', 'call', { ms: 3 })
  await cli(area, ['log-level'])
  assert.equal(journal.detailed(), true)
  await journal.flush()
  const found = (await cli(area, ['log-search', '--areas', 'ipc,audit', '--order', 'oldest', '--json'])).json.data.entries
  assert.deepEqual(found.filter((entry) => entry.event === 'call').map((entry) => entry.ms), [2])
  assert.deepEqual(found.map((entry) => entry.event).filter((event) => /^detail/u.test(event)), ['detail-on', 'detail-off', 'detail-on'], 'the journal says so itself')
  // The owner switches the journal off and on: that is the end of it as well.
  journal.setOn(false)
  journal.setOn(true)
  assert.equal(journal.detailed(), false)
  await cli(area, ['log-level'])
  assert.equal(journal.detailed(), true)
  host.stop()
  assert.equal(journal.detailed(), false)
})

test('a recording stops when nobody waits any more, and names no file outside the app', { timeout: 30_000 }, async () => {
  const control = new AbortController()
  setTimeout(() => control.abort(), 200)
  const from = Date.now()
  assert.equal(await recordProfile({ seconds: 60, signal: control.signal }), null)
  assert.ok(Date.now() - from < 3000)
  const work = setInterval(() => { for (let index = 0; index < 2e6; index += 1) Math.sqrt(index) }, 1)
  const found = await recordProfile({ seconds: 0.6 })
  clearInterval(work)
  const said = hottest(found.main, [path.join(__dirname, '../..')])
  assert.ok(said.busyPercent > 0 && said.hottest.some((row) => row.file === 'live.test.cjs' && row.line > 0), JSON.stringify(said.hottest.slice(0, 3)))
  const folder = path.resolve('/opt/app')
  const planted = hottest(profileOf(folder), [folder])
  assert.deepEqual([planted.ms, planted.busyMs], [10.5, 6.5])
  assert.deepEqual(planted.hottest, [{ function: 'saveNote', file: 'main.bundle.cjs', line: 42, column: 1, ms: 5, percent: 47.6 }, { function: 'readFileSync', file: 'node:fs', line: 10, column: 1, ms: 0.5, percent: 4.8 }, { function: 'anonymous', file: 'outside', ms: 1, percent: 9.5 }].sort((left, right) => right.ms - left.ms))
})
