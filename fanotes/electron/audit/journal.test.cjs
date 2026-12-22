'use strict'

process.env.TZ = 'Europe/Zurich'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const zlib = require('node:zlib')
const { JOURNAL_ON_BY_DEFAULT, choiceFile, createJournal, journalFolder, readChoice } = require('./journal.cjs')
const { BOUNDS } = require('./metrics.cjs')
const { NOTE_ID, keyFile } = require('./pseudonyms.cjs')

const posix = process.platform !== 'win32'
const root = posix && process.getuid?.() === 0

/** The disk of Windows answers when it likes: a test waits for the state, not for a time. */
const until = async (check, what, ms = 5000) => { const from = Date.now(); while (!check()) { if (Date.now() - from > ms) throw new Error(`It did not happen: ${what}`); await new Promise((resolve) => setTimeout(resolve, 5)) } }
/** A journal in a fresh profile with a clock and timers the test moves itself. */
const setup = (context, options = {}) => {
  const profile = options.profile ?? fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-journal-'))
  if (!options.profile) context.after(() => { try { fs.chmodSync(profile, 0o700) } catch { /* gone */ } fs.rmSync(profile, { recursive: true, force: true }) })
  const clock = { wall: Date.parse('2026-12-21T10:00:00Z'), mono: 1000 }
  const timers = new Set()
  const journal = createJournal({
    userData: () => profile,
    now: () => clock.wall,
    mono: () => clock.mono,
    setTimer: (run, ms) => { const timer = { run, at: clock.mono + ms }; timers.add(timer); return timer },
    clearTimer: (timer) => timers.delete(timer),
    ...options,
  })
  const pass = async (ms) => {
    clock.wall += ms
    clock.mono += ms
    for (const timer of [...timers]) if (timer.at <= clock.mono) { timers.delete(timer); timer.run() }
    for (let turn = 0; turn < 40; turn += 1) await new Promise((resolve) => setImmediate(resolve))
    await journal.settled()
  }
  const folder = journalFolder(profile)
  const read = (name) => { const data = fs.readFileSync(path.join(folder, name)); try { return String(name.endsWith('.gz') ? zlib.gunzipSync(data) : data) } catch { return '' } }
  const files = () => { try { return fs.readdirSync(folder).sort() } catch { return [] } }
  const raw = () => files().map(read).join('')
  const lines = () => files().filter((name) => !name.startsWith('metrics')).flatMap((name) => read(name).split('\n').flatMap((line) => { try { return line ? [JSON.parse(line)] : [] } catch { return [{ broken: true }] } }))
  const figures = () => files().filter((name) => name.startsWith('metrics')).flatMap((name) => read(name).split('\n').filter(Boolean).map((line) => JSON.parse(line)))
  return { profile, folder, journal, clock, timers, pass, files, raw, lines, figures }
}

test('events wait in memory, then one timer writes them; without events there is no timer', async (context) => {
  const { journal, timers, pass, lines, files, folder } = setup(context)
  journal.record('info', 'app', 'start', { d: { version: '1.2.3' } })
  assert.equal(timers.size, 0, 'nothing runs before the profile is known')
  journal.open()
  assert.equal(timers.size, 1)
  journal.record('info', 'save', 'text', { note: 'Mathe/Geheimplan.md', ms: 12.345, bytes: 99 })
  assert.equal(timers.size, 1, 'one timer for all of them')
  assert.deepEqual(files(), [])
  await pass(2000)
  const [first, second] = lines()
  assert.deepEqual([first.a, first.e, first.q, first.d.version], ['app', 'start', 1, '1.2.3'])
  assert.deepEqual([second.l, second.q, second.ms, second.b, second.s], ['info', 2, 12.3, 99, first.s])
  assert.match(second.n, NOTE_ID)
  assert.deepEqual(files(), ['2026-12-21-1.jsonl'])
  if (posix) assert.equal(fs.statSync(path.join(folder, files()[0])).mode & 0o777, 0o600)
  for (const timer of [...timers]) assert.ok(timer.at > 20_000, 'only the tidying is left')
  await pass(60_000)
  assert.equal(timers.size, 0)
  journal.time('ipc.read-file', 3)
  assert.equal(timers.size, 0, 'figures alone start nothing')
})

test('names and secrets never reach the file, wherever they come from', async (context) => {
  const secret = `sk-${'proj-Ab3De6Gh9Jk2Mn5Pq8'}`
  const held = 'Sommer-Rezept-42'
  const { journal, pass, raw } = setup(context, { secrets: () => [held], appRoots: [__dirname] })
  journal.open()
  const failure = Object.assign(new Error(`EACCES: '/home/lena/Geheimplan.md' ${secret}`), { code: 'EACCES', syscall: 'open', path: '/home/lena/Geheimplan.md', extra: secret })
  journal.record('error', 'save', 'failed', { note: 'Ordner/Geheimplan.md', error: failure })
  journal.record('warn', 'sync', 'message', { d: { msg: `„Geheimplan“ wurde nicht hochgeladen: ${secret} ${held}`, list: ['Ordner/Geheimplan.md', secret], 'bad key': 'Geheimplan', nested: { note: 'Geheimplan' }, link: 'https://x.example/share/0123456789abcdef0123456789abcdef#k=Zz9Yy8Xx' } })
  journal.record('error', 'Geheimplan', 'x')
  journal.record('info', 'app', 'Geheimplan!')
  journal.record('info', 'app', 'code', { code: 'Geheimplan von Lena' })
  journal.record('error', 'app', 'thrown', { error: `Geheimplan ${secret}` })
  await pass(3000)
  const text = raw()
  assert.ok(text.includes('"c":"EACCES"') && text.includes('"syscall":"open"') && text.includes('journal.test.cjs:'), text)
  for (const bad of ['Geheimplan', 'lena', 'Lena', 'Ordner', 'home', secret, secret.slice(5), held, 'Zz9Yy8Xx', '0123456789abcdef']) assert.ok(!text.includes(bad), `${bad} in ${text}`)
})

test('a sentence template keeps its placeholders', async (context) => {
  const { journal, pass, lines } = setup(context)
  journal.open()
  journal.record('info', 'sync', 'message', { d: { msg: 'Konflikt bei „{p1}“: die lokale Fassung liegt jetzt unter „{p2}“.', p1: journal.pseudonyms.note('a.md') } })
  await pass(2000)
  assert.equal(lines()[0].d.msg, 'Konflikt bei „{p1}“: die lokale Fassung liegt jetzt unter „{p2}“.')
  assert.match(lines()[0].d.p1, NOTE_ID)
})

test('the switch: off stops at once and stays off, on starts again', async (context) => {
  const first = setup(context)
  const { profile, journal, pass, raw, lines, files } = first
  journal.open()
  journal.record('info', 'app', 'start')
  journal.setOn(false)
  assert.deepEqual(lines().map((line) => line.e), ['start', 'journal-off'], 'the end of the record is in it')
  const before = raw()
  journal.record('error', 'app', 'late', { now: true })
  journal.time('ipc.x', 5)
  await pass(3_600_000 * 2)
  assert.equal(raw(), before)
  assert.equal((await journal.status()).on, false)
  assert.equal(first.timers.size, 0)

  const again = setup(context, { profile })
  again.journal.record('info', 'app', 'start')
  again.journal.open()
  await again.pass(5000)
  assert.equal(raw(), before, 'a new start keeps the choice')
  again.journal.setOn(true)
  await again.pass(2000)
  assert.equal(files().filter((name) => !name.startsWith('metrics')).length, 2)
  assert.equal(lines().at(-1).e, 'journal-on')

  fs.writeFileSync(choiceFile(profile), '{ damaged')
  const damaged = setup(context, { profile })
  damaged.journal.open()
  assert.equal((await damaged.journal.status()).on, false, 'a choice that cannot be read may have been "off"')
  assert.equal(JOURNAL_ON_BY_DEFAULT, true)
})

test('off during a running write leaves nothing more behind', async (context) => {
  let release
  const { journal, clock, lines } = setup(context, { io: { statfs: () => new Promise((resolve) => { release = () => resolve({ bavail: 1e9, bsize: 4096 }) }) } })
  journal.open()
  journal.record('info', 'app', 'start')
  clock.mono += 2000
  const writing = journal.flush()
  journal.record('info', 'app', 'second')
  journal.setOn(false)
  release()
  await writing
  assert.deepEqual(lines().map((line) => line.e), ['start', 'second', 'journal-off'], 'each once')
})

test('deleting removes every file, the figures and the key, and leaves other files alone', async (context) => {
  const { profile, folder, journal, clock, pass, files, raw, lines } = setup(context)
  journal.open()
  journal.record('info', 'open', 'note', { note: 'a.md' })
  journal.time('ipc.read-file', 3)
  await pass(2000)
  journal.figures()
  await pass(2000)
  const old = lines()[0].n
  fs.writeFileSync(path.join(folder, '2026-12-01-1.jsonl.gz'), 'x')
  fs.writeFileSync(path.join(folder, '2026-12-01-2.jsonl.gz.tmp'), 'x')
  assert.equal(files().length, 4)
  const key = fs.readFileSync(keyFile(profile), 'utf8')
  journal.record('info', 'app', 'waiting')
  assert.equal(await journal.clear(), true)
  assert.deepEqual(files(), [])
  assert.ok(!fs.existsSync(folder) && !fs.existsSync(keyFile(profile)))
  journal.record('info', 'open', 'note', { note: 'a.md' })
  await pass(2000)
  assert.deepEqual(lines().map((line) => line.e), ['journal-cleared', 'note'], 'it goes on, and says why the past is missing')
  assert.notEqual(lines()[1].n, old)
  assert.notEqual(fs.readFileSync(keyFile(profile), 'utf8'), key)
  assert.ok(!raw().includes('waiting'))

  fs.writeFileSync(path.join(folder, 'mine.txt'), 'x')
  journal.setOn(false)
  clock.mono += 1
  assert.equal(await journal.clear(), true)
  assert.deepEqual(files(), ['mine.txt'])
  assert.equal((await journal.status()).bytes, 0)
})

test('a full disk or a read-only profile costs lines, nothing else, and is tried again only later and only by an event', async (context) => {
  let broken = 'ENOSPC'
  let attempts = 0
  const { journal, timers, clock, pass, lines } = setup(context, {
    limits: { bufferBytes: 2000 },
    io: { appendFile: async (...args) => { attempts += 1; if (broken) { fs.appendFileSync(args[0], args[1].slice(0, 20)); throw Object.assign(new Error('full'), { code: broken }) } return fs.promises.appendFile(...args) } },
  })
  journal.open()
  journal.record('info', 'app', 'start')
  await pass(2000)
  assert.equal(attempts, 1)
  assert.equal((await journal.status()).failure, 'ENOSPC')
  for (let index = 0; index < 100; index += 1) { journal.record('error', 'app', 'noise', { d: { index } }); await pass(100) }
  assert.equal(attempts, 1, 'no hammering')
  assert.equal(timers.size, 0, 'and no timer')
  broken = ''
  await pass(60_000)
  assert.equal(attempts, 1)
  journal.record('info', 'app', 'back')
  await pass(2000)
  assert.equal(attempts, 2)
  const good = lines().filter((line) => !line.broken)
  assert.equal(lines().length - good.length, 1, 'only the cut line is lost to the reader')
  assert.equal(good.at(-1).e, 'back')
  assert.ok(good.length < 60 && good[0].q > 1, 'the oldest lines made room; the gap in q shows it')
  assert.equal((await journal.status()).failure, null)
  clock.mono += 1
})

test('a read-only profile', { skip: !posix || root }, async (context) => {
  const { profile, journal, pass, clock } = setup(context)
  fs.chmodSync(profile, 0o500)
  journal.open()
  journal.record('error', 'open', 'note', { note: 'a.md', now: true })
  await pass(2000)
  journal.close()
  assert.deepEqual(fs.readdirSync(profile), [])
  const other = setup(context, { profile })
  other.journal.open()
  assert.throws(() => other.journal.setOn(false), 'the caller hears that the choice was not kept')
  assert.equal((await other.journal.status()).on, false)
  clock.mono += 1
})

test('with little space left it leaves the rest to the notes', async (context) => {
  let free = 1000
  const { journal, pass, files } = setup(context, { io: { statfs: async () => ({ bavail: free, bsize: 4096 }) } })
  journal.open()
  journal.record('info', 'app', 'start')
  await pass(2000)
  assert.deepEqual(files(), [])
  assert.equal((await journal.status()).failure, 'low-space')
  free = 1e9
  await pass(60_000)
  journal.record('info', 'app', 'again')
  await pass(2000)
  assert.equal(files().length, 1)
})

test('two apps on one profile write two files; a clock that jumps harms nothing', async (context) => {
  const one = setup(context)
  const two = setup(context, { profile: one.profile })
  for (const { journal } of [one, two]) { journal.open(); journal.record('info', 'open', 'note', { note: 'a.md' }) }
  await Promise.all([one.pass(2000), two.pass(2000)])
  assert.deepEqual(one.files(), ['2026-12-21-1.jsonl', '2026-12-21-2.jsonl'])
  assert.equal(new Set(one.lines().map((line) => line.n)).size, 1, 'one key')
  for (const jump of ['1970-01-01T00:00:10Z', '2099-05-05T05:05:05Z', '2026-12-21T11:00:00Z']) {
    one.clock.wall = Date.parse(jump)
    one.journal.record('info', 'app', 'tick')
    one.journal.time('ipc.x', 1)
    await one.pass(2000)
  }
  assert.ok(one.files().includes('1970-01-01-1.jsonl') && one.files().includes('2099-05-05-1.jsonl') && one.files().includes('2026-12-21-3.jsonl'))
  assert.equal(one.lines().filter((line) => line.broken).length, 0)
  const own = one.lines().filter((line) => line.s === one.journal.start).map((line) => line.q).sort((a, b) => a - b)
  assert.deepEqual(own, own.map((_q, index) => index + 1), 'nothing lost')
})

test('half a line from a crash stays the only loss', async (context) => {
  const first = setup(context)
  first.journal.open()
  first.journal.record('info', 'app', 'start')
  await first.pass(2000)
  fs.appendFileSync(path.join(first.folder, first.files()[0]), '{"t":17')
  const second = setup(context, { profile: first.profile })
  second.journal.open()
  second.journal.record('error', 'app', 'exception', { error: new Error('x'), now: true })
  assert.deepEqual(first.lines().map((line) => line.e ?? 'broken'), ['start', 'broken', 'exception'])
})

test('one event that never stops is counted, not written', async (context) => {
  const { journal, pass, lines, figures } = setup(context, { limits: { perSecond: 5, perHour: 12 } })
  journal.open()
  for (let second = 0; second < 4; second += 1) {
    for (let index = 0; index < 50; index += 1) journal.record('warn', 'ipc', 'failed')
    await pass(1000)
  }
  await pass(3000)
  const failed = lines().filter((line) => line.e === 'failed')
  assert.equal(failed.length, 12)
  assert.equal(lines().filter((line) => line.e === 'skipped').reduce((sum, line) => sum + line.d.count, 0), 188)
  journal.close()
  assert.equal(figures()[0].c['event.ipc.failed'], 200)
})

test('files are turned over, packed and thrown away', async (context) => {
  const { folder, journal, clock, pass, files, lines } = setup(context, { limits: { fileBytes: 6000, totalBytes: 40_000, perSecond: 1e6, perHour: 1e6 } })
  fs.mkdirSync(folder, { recursive: true })
  const plant = (name, size, daysAgo) => { fs.writeFileSync(path.join(folder, name), 'x\n'.repeat(size / 2)); const when = new Date(clock.wall - daysAgo * 86_400_000); fs.utimesSync(path.join(folder, name), when, when) }
  plant('2026-11-01-1.jsonl.gz', 100, 50)
  plant('2026-12-01-1.jsonl', 10_000, 20)
  plant('2026-12-02-1.jsonl.gz', 20_000, 19)
  plant('2026-12-03-1.jsonl.gz', 12_000, 18)
  plant('2099-01-01-1.jsonl.gz', 10_000, 1)
  plant('2026-12-20-1.jsonl', 5000, 0)
  plant('metrics-2025-11.jsonl.gz', 100, 380)
  plant('metrics-2026-11.jsonl', 8000, 25)
  plant('metrics-2026-12.jsonl', 8000, 1)
  // Found old a week ago as well (past.cjs).
  fs.writeFileSync(path.join(folder, 'past.json'), JSON.stringify(Object.fromEntries(['2026-11-01-1.jsonl', 'metrics-2025-11.jsonl'].map((name) => [name, clock.wall - 8 * 86_400_000]))))
  journal.open()
  for (let index = 0; index < 100; index += 1) journal.record('info', 'app', 'line', { d: { index } })
  await pass(2000)
  for (let index = 0; index < 100; index += 1) journal.record('info', 'app', 'line', { d: { index } })
  await pass(2000)
  await pass(30_000)
  await journal.tidy()
  const names = files()
  assert.ok(names.includes('2026-12-21-1.jsonl.gz') && names.includes('2026-12-21-2.jsonl'), names.join())
  assert.ok(!names.includes('2026-11-01-1.jsonl.gz'), 'older than 30 days')
  assert.ok(!names.includes('2099-01-01-1.jsonl.gz'), 'from the future: first to go when space is short')
  assert.ok(names.includes('2026-12-20-1.jsonl'), 'too young: another process may still write to it')
  assert.ok(names.includes('metrics-2026-11.jsonl.gz') && names.includes('metrics-2026-12.jsonl') && !names.includes('metrics-2025-11.jsonl.gz'), names.join())
  const total = names.filter((name) => !name.startsWith('metrics')).reduce((sum, name) => sum + fs.statSync(path.join(folder, name)).size, 0)
  assert.ok(total <= 40_000, `${total}`)
  assert.equal(lines().filter((line) => line.e === 'line').length, 200)
  assert.ok(!names.some((name) => name.endsWith('.tmp')))
})

test('a wrong clock at one start throws no day away, and deleting the journal leaves nothing', async (context) => {
  const { folder, journal, clock, files } = setup(context)
  fs.mkdirSync(folder, { recursive: true })
  for (const name of ['2026-12-01-1.jsonl.gz', '2026-12-20-1.jsonl.gz', 'metrics-2026-11.jsonl.gz']) fs.writeFileSync(path.join(folder, name), 'x')
  journal.open()
  const start = clock.wall
  const days = () => files().filter((name) => /^(?:2026-12-(?:01|20)|metrics-2026-11)/u.test(name)).length
  for (const ahead of [400, 401, 1]) { clock.wall = start + ahead * 86_400_000; await journal.tidy(); assert.equal(days(), 3, `${ahead} days ahead`) }
  clock.wall = start + 5 * 86_400_000; await journal.tidy()
  clock.wall = start + 13 * 86_400_000; await journal.tidy()
  assert.equal(days(), 2, 'older than 30 days, and it was nearly so a week before')
  assert.equal(files().includes('past.json'), true)
  assert.equal(await journal.clear(), true)
  assert.equal(files().some((name) => /past|2026-12-20|metrics-2026-11/u.test(name)), false)
})

test('figures: one line per hour, added up by whoever reads them', async (context) => {
  const { journal, clock, pass, figures } = setup(context, { version: '9.9.9', gauges: () => ({ 'memory.main': 120, bad: Number.NaN }) })
  journal.open()
  for (const ms of [0.5, 1, 1.5, 40_000]) journal.time('ipc.read-file', ms)
  journal.merge('pen.delay', { buckets: BOUNDS.map(() => 1).concat(2), sum: 100, max: 50 })
  journal.merge('pen.delay', { buckets: [1, 2], sum: 1, max: 1 })
  journal.merge('pen.delay', { buckets: BOUNDS.map(() => -1).concat(2), sum: 1, max: 1 })
  journal.time('Geheimplan', 1)
  assert.deepEqual(figures(), [])
  clock.wall += 3_600_000
  journal.time('ipc.read-file', 7)
  await pass(0)
  assert.equal(figures().length, 1)
  journal.close()
  const [first, second] = figures()
  assert.equal(first.h, '2026-12-21T10')
  assert.deepEqual(first.m['ipc.read-file'], [4, 40_003, 40_000, { 0: 2, 1: 1, 14: 1 }])
  assert.equal(first.m['pen.delay'][0], 16)
  assert.deepEqual(first.g, { 'memory.main': 120 })
  assert.equal(first.v, '9.9.9')
  assert.equal(second.h, '2026-12-21T11')
  assert.deepEqual(second.m['ipc.read-file'], [1, 7, 7, { 3: 1 }])
  assert.ok(!JSON.stringify(figures()).includes('Geheimplan'))
  journal.record('error', 'app', 'after', { now: true })
  assert.equal(figures().length, 2, 'closed is closed')
})

test('a file and "since" carry the day on the owner\'s clock', async (context) => {
  const { journal, clock, files } = setup(context)
  clock.wall = Date.parse('2026-12-21T23:30:00Z')
  journal.open()
  journal.record('info', 'app', 'start', { now: true })
  assert.deepEqual(files(), ['2026-12-22-1.jsonl'])
  assert.equal((await journal.status()).since, '2026-12-22')
})

test('the running month keeps its figures: at the limit none are added, none are deleted', async (context) => {
  const { folder, journal, pass, files } = setup(context, { limits: { metricsBytes: 5000 } })
  fs.mkdirSync(folder, { recursive: true })
  const size = (name) => fs.statSync(path.join(folder, name)).size
  fs.writeFileSync(path.join(folder, 'metrics-2026-12.jsonl'), 'x\n'.repeat(3000))
  for (const [name, bytes] of [['metrics-2026-11.jsonl.gz', 3000], ['metrics-2026-10.jsonl.gz', 1500], ['metrics-2026-09.jsonl.gz', 1500]]) fs.writeFileSync(path.join(folder, name), 'x'.repeat(bytes))
  journal.open()
  journal.time('ipc.read-file', 3)
  journal.record('info', 'app', 'start')
  journal.figures()
  await pass(2000)
  await journal.tidy()
  journal.time('ipc.read-file', 3)
  journal.close()
  assert.equal(size('metrics-2026-12.jsonl'), 6000)
  assert.deepEqual(files().filter((name) => name.startsWith('metrics')), ['metrics-2026-10.jsonl.gz', 'metrics-2026-11.jsonl.gz', 'metrics-2026-12.jsonl'], 'the months before have a limit of their own')
})

test('a key that cannot be read costs the names, not the journal', { skip: !posix || root }, async (context) => {
  const { profile, journal, pass, lines } = setup(context)
  fs.mkdirSync(path.dirname(keyFile(profile)), { recursive: true })
  fs.writeFileSync(keyFile(profile), `${'ab'.repeat(32)}\n`)
  fs.chmodSync(keyFile(profile), 0)
  journal.open()
  journal.record('error', 'save', 'failed', { note: 'Geheimplan.md' })
  await pass(2000)
  assert.equal(lines()[0].n, '…')
  assert.equal((await journal.status()).failure, null, 'and the card does not blame the disk')
  fs.chmodSync(keyFile(profile), 0o600)
  journal.record('info', 'save', 'text', { note: 'Geheimplan.md' })
  await pass(60_000)
  journal.record('info', 'save', 'text', { note: 'Geheimplan.md' })
  await pass(2000)
  assert.deepEqual(lines().slice(1).map((line) => NOTE_ID.test(line.n)), [false, true], 'tried again after its own pause')
})

test('off that could not be saved is tried again by the next off', { skip: !posix || root }, async (context) => {
  const { profile, journal } = setup(context)
  journal.open()
  fs.chmodSync(profile, 0o500)
  assert.throws(() => journal.setOn(false))
  assert.throws(() => journal.setOn(false), 'still not saved')
  fs.chmodSync(profile, 0o700)
  journal.setOn(false)
  assert.equal(readChoice(profile), false)
})

test('deleting does not wait for a write that never ends, and a late one brings nothing back', { timeout: 20_000 }, async (context) => {
  const waiting = []
  let stuck = true
  let landed = 0
  const { profile, journal, pass, files, lines } = setup(context, { io: { appendFile: async (...args) => { const late = stuck; if (late) await new Promise((resolve) => waiting.push(resolve)); await fs.promises.appendFile(...args); if (late) landed += 1 } } })
  fs.mkdirSync(path.dirname(keyFile(profile)), { recursive: true })
  fs.writeFileSync(`${keyFile(profile)}.deadbeef.tmp`, 'ab'.repeat(32))
  journal.open()
  journal.record('info', 'open', 'note', { note: 'a.md' })
  void journal.flush()
  while (!waiting.length) await new Promise((resolve) => setImmediate(resolve))
  const started = performance.now()
  assert.equal(await journal.clear(), true)
  assert.ok(performance.now() - started < 3000)
  assert.ok(!fs.existsSync(`${keyFile(profile)}.deadbeef.tmp`), 'the rest of an unfinished key goes too')
  stuck = false
  await pass(2000)
  assert.deepEqual(lines().map((line) => line.e), ['journal-cleared'])
  const [kept] = files()
  waiting.forEach((go) => go())
  await until(() => landed === waiting.length && files().length === 1, 'the late write is gone')
  assert.deepEqual([files(), lines().map((line) => line.e)], [[kept], ['journal-cleared']])
})

test('Windows: a file somebody reads just now is deleted a moment later, also the one a late or broken write brought back', { timeout: 10_000 }, async (context) => {
  const tries = new Map()
  const waiting = []
  let stuck = false
  let broken = false
  const { journal, pass, files, lines } = setup(context, {
    platform: 'win32', limits: { clearWaitMs: 5 },
    io: {
      appendFile: async (...args) => { const late = stuck; if (late) await new Promise((resolve) => waiting.push(resolve)); await fs.promises.appendFile(...args); if (late && broken) throw Object.assign(new Error('gone'), { code: 'EIO' }) },
      unlink: async (target) => { const count = (tries.get(target) ?? 0) + 1; tries.set(target, count); if (count % 3) throw Object.assign(new Error('busy'), { code: count % 3 === 1 ? 'EBUSY' : 'EPERM' }); return fs.promises.unlink(target) },
    },
  })
  journal.open()
  journal.record('info', 'open', 'note')
  await pass(2000)
  assert.equal(files().length, 1)
  assert.equal(await journal.clear(), true, 'nothing is left')
  assert.equal(Math.max(...tries.values()), 3)
  await pass(2000)
  assert.deepEqual(lines().map((line) => line.e), ['journal-cleared'])
  for (const fails of [false, true]) {
    stuck = true
    journal.record('info', 'open', 'note')
    void journal.flush()
    await until(() => waiting.length === 1, 'the write is under way')
    await journal.clear()
    stuck = false
    await pass(2000)
    const kept = files()
    tries.clear()
    broken = fails
    waiting.pop()()
    await until(() => [...tries.values()].includes(3) && files().length === kept.length, `the late write is gone: ${fails}`)
    assert.deepEqual([files(), lines().map((line) => line.e)], [kept, ['journal-cleared']])
  }
})

test('a write that ends at once, whatever ends it, leaves a journal that goes on, and no promise rejects', async (context) => {
  const rejected = []
  const note = (reason) => rejected.push(reason)
  process.on('unhandledRejection', note)
  context.after(() => process.off('unhandledRejection', note))
  const all = async (work) => { await work(); await new Promise((resolve) => setTimeout(resolve, 20)) }
  const DAY = 86_400_000

  // Within a minute of the last look at the free space nothing is waited for before the file is made.
  const blocked = setup(context)
  blocked.journal.open()
  blocked.journal.record('info', 'app', 'start')
  await blocked.pass(2000)
  fs.renameSync(blocked.folder, `${blocked.folder}-away`)
  fs.writeFileSync(blocked.folder, 'in the way')
  blocked.clock.wall += DAY
  blocked.journal.record('info', 'app', 'suspend')
  await all(() => blocked.journal.flush())
  assert.ok((await blocked.journal.status()).failure)
  fs.unlinkSync(blocked.folder)
  fs.renameSync(`${blocked.folder}-away`, blocked.folder)
  await blocked.pass(3_600_000)
  blocked.journal.record('info', 'app', 'resume')
  await blocked.pass(2000)
  assert.deepEqual(blocked.lines().map((line) => line.e), ['start', 'suspend', 'resume'])

  // Only figures, and the month is full.
  const full = setup(context, { limits: { metricsBytes: 10 } })
  full.journal.open()
  full.journal.time('ipc.a', 1)
  full.journal.figures()
  full.journal.record('info', 'app', 'start')
  await full.pass(2000)
  full.journal.time('ipc.b', 1)
  await all(() => { full.journal.figures(); return full.journal.settled() })
  full.journal.record('info', 'app', 'resume')
  await full.pass(2000)
  assert.deepEqual(full.lines().map((line) => line.e), ['start', 'resume'])

  // Faults in every place a write uses, one after the other, and all ways to start one.
  for (const broken of ['appendFile', 'statfs', 'setTimer', 'secrets', 'gauges']) {
    let on = false
    const fault = () => { if (on) throw Object.assign(new Error('broken'), { code: 'EIO' }) }
    const { journal, clock } = setup(context, {
      ...(broken === 'setTimer' ? { setTimer: () => { fault(); return 1 }, clearTimer: () => {} } : {}),
      ...(broken === 'secrets' ? { secrets: () => { fault(); return [] } } : {}),
      ...(broken === 'gauges' ? { gauges: () => { fault(); return {} } } : {}),
      io: { ...(broken === 'appendFile' ? { appendFile: (...args) => { fault(); return fs.promises.appendFile(...args) } } : {}), ...(broken === 'statfs' ? { statfs: () => { fault(); return fs.promises.statfs(os.tmpdir()) } } : {}) },
    })
    journal.open()
    journal.record('info', 'app', 'start')
    await journal.flush()
    on = true
    clock.mono += 120_000
    await all(async () => {
      journal.time('ipc.a', 1)
      journal.record('error', 'app', 'suspend')
      journal.figures()
      void journal.flush()
      await journal.settled()
      await journal.clear()
      journal.record('error', 'app', 'suspend')
      await journal.settled()
      try { journal.close() } catch { /* seen by the caller */ }
    })
  }
  assert.deepEqual(rejected.map(String), [])
})

test('a late write of figures takes only its own away', async (context) => {
  const waiting = []
  let stuck = false
  const { journal, figures } = setup(context, { limits: { clearWaitMs: 5 }, io: { appendFile: async (...args) => { if (stuck) await new Promise((resolve) => waiting.push(resolve)); return fs.promises.appendFile(...args) } } })
  journal.open()
  journal.time('ipc.old', 1)
  stuck = true
  journal.figures()
  while (!waiting.length) await new Promise((resolve) => setImmediate(resolve))
  await journal.clear()
  stuck = false
  journal.time('ipc.new', 1)
  journal.figures()
  await journal.settled()
  assert.deepEqual(figures(), [], 'they wait')
  waiting.forEach((go) => go())
  await until(() => figures().some((line) => line.m['ipc.new']), 'the new ones')
  assert.deepEqual(figures().map((line) => Object.keys(line.m)), [['ipc.new']])
})
