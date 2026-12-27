'use strict'

// The audit only looks: the whole vault and the whole profile are the same before and after every tool, down to the time
// stamps. It works while the app writes, stays usable on a big vault, and ends in time on files made to hold it up.

const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { DAY, SECRETS, archive, buildAll, famdText, inkDoc, keep, pdfBytes, space, syncState, writeJournal } = require('../../scripts/lib/audit-fixture.cjs')
const { standIn } = require('../../scripts/lib/audit-live-fixture.cjs')
const { createReader } = require('./reader.cjs')
const { readEnds, readText, rootOf } = require('./readonly.cjs')
const { createRunner } = require('./runner.cjs')
const { TOOLS } = require('./tools.cjs')
const { linksIn } = require('./readers/vault.cjs')

const NOTE = 'Mathe/Algebra.fanote'
const argsFor = { audit: { depth: 'full' }, note_info: { note: NOTE }, note_content: { note: NOTE }, vault_search: { query: 'a', names: true }, log_follow: { wait: 0 }, performance_trace: { seconds: 5 }, render_note: { note: `Mathe/Algebra (Konflikt ${SECRETS.deviceName} 2026-12-01 10-00).fanote`, text: true } }

const walk = (root) => fs.readdirSync(root, { withFileTypes: true }).flatMap((item) => { const target = path.join(root, item.name); return item.isDirectory() ? [target, ...walk(target)] : [target] })
/** The times first: reading the bytes for the hash would move them. */
const statsOf = (root) => new Map([root, ...walk(root)].sort().map((file) => { const info = fs.lstatSync(file, { bigint: true }); return [file, info] }))
const hashesOf = (root) => Object.fromEntries(walk(root).filter((file) => fs.lstatSync(file).isFile()).map((file) => [file, crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')]))
const FIELDS = ['ino', 'mode', 'nlink', 'uid', 'gid', 'size', 'mtimeNs', 'ctimeNs', 'birthtimeNs']

test('no tool changes a byte, a name or a time stamp of the vault or the profile', { timeout: 60_000 }, async (context) => {
  const area = await buildAll(context)
  const app = await standIn(area)
  context.after(app.close)
  const hashes = hashesOf(area.base)
  // Last read long ago: with the usual settings of Linux the next read moves such a time.
  for (const file of walk(area.base)) { const info = fs.lstatSync(file); fs.utimesSync(file, new Date(Date.now() - 30 * DAY), info.mtime) }
  const probe = path.join(area.base, 'probe')
  fs.writeFileSync(probe, 'x')
  fs.utimesSync(probe, new Date(Date.now() - 30 * DAY), new Date())
  const untouched = fs.statSync(probe).atimeMs
  fs.readFileSync(probe)
  const readsShow = fs.statSync(probe).atimeMs !== untouched
  fs.rmSync(probe)

  const before = statsOf(area.base)
  const reader = createReader({ userData: area.profile })
  for (const { name } of TOOLS) assert.equal((await reader.run(name, argsFor[name] ?? {})).ok, true, name)
  // Once more through the worker, the way an agent gets it.
  const runner = createRunner({ userData: area.profile })
  try { for (const { name } of TOOLS) assert.equal((await runner.call(name, argsFor[name] ?? {})).ok, true, name) } finally { await runner.close() }

  const after = statsOf(area.base)
  assert.deepEqual([...after.keys()], [...before.keys()])
  // The files of the access itself are read before every call, and nobody keeps their last read time.
  const ofAccess = new Set(['session.json', 'open.json', 'live.json'].map((name) => path.join(area.profile, '.audit', name)))
  for (const [file, info] of before) for (const field of FIELDS) assert.equal(after.get(file)[field], info[field], `${field} of ${path.relative(area.base, file)}`)
  if (readsShow && fs.constants.O_NOATIME) for (const [file, info] of before) { if (info.isFile() && !ofAccess.has(file)) assert.equal(after.get(file).atimeNs, info.atimeNs, `last read time of ${path.relative(area.base, file)}`) }
  else context.diagnostic('Last read times were not compared: this file system or system does not keep them.')
  assert.deepEqual(hashesOf(area.base), hashes)
})

for (const [label, times] of [['with the times of this system', false], ['also when the times do not show it', true]]) {
  test(`a file that changes while it is read is read again, and never given out as a mixture: ${label}`, { timeout: 10_000 }, (context) => {
    const area = space(context)
    const file = area.put('N.md', 'alt0'.repeat(1000))
    const place = rootOf(area.vault).at('N.md')
    let changes = 1
    const [readSync, fstatSync] = [fs.readSync, fs.fstatSync]
    // A rewrite of the same length within one step of the clock, as on Windows.
    if (times) context.mock.method(fs, 'fstatSync', (...args) => Object.assign(fstatSync(...args), { mtimeMs: 1e12, ctimeMs: 1e12 }))
    // Written over in place, in the middle of the reading: the first half is of the version before.
    context.mock.method(fs, 'readSync', (fd, bytes, offset, length, position) => {
      if (changes <= 0 || length < 2) return readSync(fd, bytes, offset, length, position)
      const got = readSync(fd, bytes, offset, length >> 1, position)
      changes -= 1
      fs.writeFileSync(file, `neu${changes % 10}`.repeat(1000))
      return got
    })
    assert.equal(readText(place, 10_000), 'neu0'.repeat(1000))
    changes = 1
    assert.equal(readEnds(place, 4000, 0).head.toString(), 'neu0'.repeat(1000))
    changes = 500
    assert.throws(() => readText(place, 10_000), { code: 'changing' })
    assert.throws(() => readEnds(place, 4000, 100), { code: 'changing' })
    changes = 0
    assert.throws(() => readText(place, 100), { code: 'too-large' })
  })
}

test('what was read of a note changed a moment ago is not kept, even if its times stay the same', { timeout: 10_000 }, async (context) => {
  const area = space(context)
  const file = area.put('N.md', '[[Eins]]')
  const when = new Date()
  fs.utimesSync(file, when, when)
  const lstatSync = fs.lstatSync
  context.mock.method(fs, 'lstatSync', (...args) => { const info = lstatSync(...args); return args[0] === file && !args[1] ? Object.assign(info, { ctimeMs: when.getTime() }) : info })
  const reader = createReader({ userData: area.profile })
  const targets = async () => (await reader.run('vault_audit', { checks: ['links'], names: true })).data.userContent.names
  assert.ok(Object.values(await targets()).includes('Eins'))
  fs.writeFileSync(file, '[[Zwei]]')
  fs.utimesSync(file, when, when)
  assert.ok(Object.values(await targets()).includes('Zwei'))
})

/** Windows on every system: `name` cannot be opened for `ms`, or until `free()`. `hidden`: nor is it in the list of its folder. */
const heldBack = (context, area, name, { code = 'ENOENT', ms = Infinity, hidden = false } = {}) => {
  const { parts } = require('./readonly.cjs')
  const before = parts.swaps
  parts.swaps = true
  context.after(() => { parts.swaps = before })
  const target = path.join(fs.realpathSync.native(area.profile), ...name.split('/'))
  const [openSync, readdirSync] = [fs.openSync, fs.readdirSync]
  const held = { until: 0, looks: 0, lists: 0, code, hidden, hold: (time = ms) => { held.until = performance.now() + time }, free: () => { held.until = 0 } }
  const now = () => performance.now() < held.until
  context.mock.method(fs, 'openSync', (file, ...rest) => { if (file === target) { held.looks += 1; if (now()) throw Object.assign(new Error(held.code), { code: held.code }) } return openSync(file, ...rest) })
  context.mock.method(fs, 'readdirSync', (file, ...rest) => { const list = readdirSync(file, ...rest); if (file !== path.dirname(target)) return list; held.lists += 1; return held.hidden && now() ? list.filter((item) => (item.name ?? item) !== path.basename(target)) : list })
  return held
}

test('a file that is missing only while it is replaced is looked for again, and "missing" is only said of one that is not there', (context) => {
  const { parts, readJson, rootOf } = require('./readonly.cjs')
  const area = space(context)
  const file = path.join(area.profile, 'swap.json')
  fs.writeFileSync(file, '{"a":1}')
  const place = rootOf(area.profile).at('swap.json')
  const value = { value: { a: 1 } }
  const held = heldBack(context, area, 'swap.json')
  const timed = (work) => { const from = performance.now(); const result = work(); return [result, performance.now() - from] }

  // The first look of a program that has just been started: the folder shows the file.
  held.hold(100)
  assert.deepEqual(readJson(place, 1000), value, 'one that was never read')
  for (const code of ['ENOENT', 'EBUSY']) { held.code = code; held.hold(300); assert.deepEqual(readJson(place, 1000), value, code) }
  // Known from before, and not even in the list for a moment. The folder is at rest by now, so its list would be kept.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100)
  Object.assign(held, { code: 'ENOENT', hidden: true })
  held.hold(300)
  assert.deepEqual(readJson(place, 1000), value, 'not in the list')

  // It stays away although the folder shows it, or a new version beside it: never "missing".
  held.hidden = false
  held.hold(Infinity)
  let [result, ms] = timed(() => readJson(place, 1000))
  assert.deepEqual(result, { error: 'in-use' })
  assert.ok(ms > 550 && ms < 5000, `${ms}`)
  held.hidden = true
  for (const name of ['swap.json.77.abcdef.tmp', '.fanotes-77.abcdef.tmp']) {
    const beside = path.join(area.profile, name)
    fs.writeFileSync(beside, '{')
    assert.deepEqual(readJson(place, 1000), { error: 'in-use' }, name)
    fs.rmSync(beside)
  }
  // A lock is waited for once, not by every call that comes right after.
  Object.assign(held, { code: 'EBUSY', hidden: false })
  assert.deepEqual(readJson(place, 1000), { error: 'in-use' })
  ;[result, ms] = timed(() => readJson(place, 1000))
  assert.deepEqual(result, { error: 'in-use' })
  assert.ok(ms < 500, `${ms}`)
  // After a lock it is still known: one moment without the file is no "missing".
  Object.assign(held, { code: 'ENOENT', hidden: true })
  held.hold(100)
  assert.deepEqual(readJson(place, 1000), value, 'missing right after a lock')

  // Really gone: said after a calm look, and at once from then on, also beside what a crash left long ago.
  held.free()
  fs.rmSync(file)
  assert.deepEqual(readJson(place, 1000), { missing: true })
  const old = path.join(area.profile, 'swap.json.77.abcdef.tmp')
  fs.writeFileSync(old, '{')
  fs.utimesSync(old, new Date(Date.now() - DAY), new Date(Date.now() - DAY))
  Object.assign(held, { looks: 0, lists: 0 })
  assert.deepEqual(readJson(place, 1000), { missing: true })
  assert.deepEqual([held.looks, held.lists], [1, 1], 'one look at the file, one at its folder, no wait')
  // Asked for in every call: its folder is listed again only after a change, and one that is not there never.
  const settled = new Date(Date.now() - 5000)
  fs.utimesSync(area.profile, settled, settled)
  Object.assign(held, { looks: 0, lists: 0 })
  for (let call = 0; call < 5; call += 1) assert.deepEqual(readJson(place, 1000), { missing: true })
  assert.deepEqual([held.looks, held.lists], [5, 1])
  const beside = path.join(area.profile, '.fanotes-78.abcdef.tmp')
  fs.writeFileSync(beside, '{')
  assert.deepEqual(readJson(place, 1000), { error: 'in-use' }, 'a new version is put there now')
  fs.rmSync(beside)
  // The time of the call is over: no wait, and no "missing" of one that was there before.
  context.after(() => { parts.late = () => false })
  parts.late = () => true
  fs.writeFileSync(file, '{"a":1}')
  assert.deepEqual(readJson(place, 1000), value)
  for (const [code, hidden] of [['ENOENT', true], ['ENOENT', false], ['EBUSY', false]]) {
    Object.assign(held, { code, hidden })
    held.hold(Infinity)
    ;[result, ms] = timed(() => readJson(place, 1000))
    assert.deepEqual(result, { error: 'in-use' }, `${code}, no time`)
    assert.ok(ms < 500, `${ms}`)
    held.free()
  }
  parts.late = () => false
  fs.rmSync(file)
  assert.deepEqual(readJson(place, 1000), { missing: true })
  // Where a file is replaced in one step nothing is looked for again.
  parts.swaps = false
  Object.assign(held, { looks: 0, lists: 0 })
  assert.deepEqual(readJson(place, 1000), { missing: true })
  assert.deepEqual([held.looks, held.lists], [1, 0])
})

test('a folder whose time stays the same whatever happens in it (FAT, exFAT) does not keep an old list', (context) => {
  const { parts, readJson, rootOf } = require('./readonly.cjs')
  const area = space(context)
  const swaps = parts.swaps
  parts.swaps = true
  context.after(() => { parts.swaps = swaps })
  const folder = fs.realpathSync.native(area.profile)
  const put = (name) => fs.writeFileSync(path.join(folder, name), '{"a":1}')
  const read = (name) => readJson(rootOf(folder).at(name), 1000)
  const long = new Date(Date.now() - DAY)
  put('gone.json')
  fs.utimesSync(folder, long, long)
  const [still, lstatSync, readdirSync, clock] = [fs.lstatSync(folder), fs.lstatSync, fs.readdirSync, performance.now.bind(performance)]
  let [lists, later] = [0, 0]
  context.mock.method(fs, 'lstatSync', (file, ...rest) => (file === folder ? still : lstatSync(file, ...rest)))
  context.mock.method(fs, 'readdirSync', (file, ...rest) => { if (file === folder) lists += 1; return readdirSync(file, ...rest) })
  context.mock.method(performance, 'now', () => clock() + later)

  assert.deepEqual(read('gone.json'), { value: { a: 1 } })
  // Records that never existed: one look into the folder for all of them.
  for (let call = 0; call < 20; call += 1) assert.deepEqual(read(`never-${call}.json`), { missing: true })
  assert.equal(lists, 1)
  fs.rmSync(path.join(folder, 'gone.json'))
  assert.deepEqual(read('gone.json'), { missing: true }, 'read before and deleted since: not "in use"')
  // A new version waits beside a file that was never read: seen after a few seconds at the latest.
  put('swap.json.77.abcdef.tmp')
  later += 5100
  assert.deepEqual(read('swap.json'), { error: 'in-use' })
})

test('a record of the sync that cannot be read just now is never "never synced"', { timeout: 60_000 }, async (context) => {
  const area = space(context)
  area.put('A.fanote', await archive({ text: '# A\n' }))
  syncState(area, ['A.fanote'])
  const state = fs.readdirSync(path.join(area.profile, 'sync')).find((name) => name.startsWith('state-'))
  const held = heldBack(context, area, `sync/${state}`)
  const fresh = () => createReader({ userData: area.profile })
  const refusal = (reader, name) => reader.run(name, {}).then(() => assert.fail(`${name} answered`), ({ code, message }) => { assert.doesNotMatch(message, /never/u); return code })

  for (const code of ['ENOENT', 'EBUSY']) {
    held.code = code
    // For a moment: the answer is there, only a little later.
    held.hold(200)
    assert.equal((await fresh().run('sync_files', {})).ok, true, code)
    // For longer: "busy", and no tool says that there is no sync.
    held.hold(Infinity)
    const reader = fresh()
    assert.equal(await refusal(reader, 'sync_files'), 'busy', code)
    const status = (await reader.run('sync_status', {})).data
    assert.deepEqual([status.synced, status.error], [true, 'in-use'], code)
    const audit = (await reader.run('audit', {})).data
    assert.deepEqual(audit.notChecked.filter((item) => ['sync', 'vault: sync-gap'].includes(item.area)).map((item) => item.why), ['in-use', 'in-use'], code)
    assert.ok(!audit.ok.includes('sync') && !audit.findings.some((item) => item.id === 'sync-record-unreadable'), code)
    assert.deepEqual((await reader.run('overview', {})).data.missing.filter((item) => item.what === 'sync'), [{ what: 'sync', why: 'in-use' }], code)
    assert.deepEqual((await reader.run('note_info', { note: 'A.fanote' })).data.sync, { error: 'in-use' }, code)
    assert.equal((await reader.run('conflicts', {})).data.recordError, 'in-use', code)
    assert.deepEqual((await reader.run('timeline', {})).data.notChecked, [{ check: 'sync', why: 'in-use' }], code)
    held.free()
    assert.equal((await reader.run('sync_files', {})).ok, true, code)
  }
  // Really never synced: said as before.
  fs.rmSync(path.join(area.profile, 'sync', state))
  await assert.rejects(fresh().run('sync_files', {}), { code: 'not-found', message: 'This vault has never been synced on this device.' })
})

test('settings that cannot be read just now are not "no vault is chosen"', { timeout: 60_000 }, async (context) => {
  const area = space(context)
  area.put('A.fanote', await archive({ text: '# A\n' }))
  const held = heldBack(context, area, 'config.json')
  const reader = createReader({ userData: area.profile })
  held.hold(200)
  assert.equal((await reader.run('vault_list', {})).ok, true)
  held.hold(Infinity)
  await assert.rejects(reader.run('vault_list', {}), { code: 'busy' })
  await assert.rejects(reader.run('settings', {}), { code: 'busy' })
  assert.deepEqual((await reader.run('overview', {})).data.missing.filter((item) => item.what === 'vault'), [{ what: 'vault', why: 'in-use' }])
})

test('records in the vault that cannot be read just now are not "none"', { timeout: 60_000 }, async (context) => {
  const area = space(context)
  area.put('A.md', '# A\n')
  area.put('.fanotes/fanote-migration.json', JSON.stringify({ v: 1, migrations: {}, items: [] }))
  const history = path.join(area.vault, '.fanotes', 'history', crypto.createHash('sha1').update('A.md').digest('hex'))
  const text = path.join(area.vault, '.fanotes', 'page-text', `${crypto.createHash('sha256').update('A.md').digest('hex').slice(0, 32)}.json`)
  fs.mkdirSync(history, { recursive: true })
  fs.mkdirSync(path.dirname(text), { recursive: true })
  fs.writeFileSync(path.join(history, 'index.json'), JSON.stringify({ format: 'fanotes-history-v1', path: 'A.md', snapshots: [] }))
  fs.writeFileSync(text, JSON.stringify({ pages: [{ page: 1, text: 'Seite' }] }))
  const { openSync } = fs
  let held = true
  context.mock.method(fs, 'openSync', (file, ...rest) => { if (held && String(file).startsWith(path.join(fs.realpathSync.native(area.vault), '.fanotes'))) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return openSync(file, ...rest) })
  const reader = createReader({ userData: area.profile })
  assert.deepEqual((await reader.run('note_info', { note: 'A.md' })).data.history, { points: null, error: 'in-use' })
  await assert.rejects(reader.run('note_content', { note: 'A.md', part: 'recognised' }), { code: 'busy' })
  await assert.rejects(reader.run('backups', { verify: true }), { code: 'busy' })
  await assert.rejects(reader.run('check_import', {}), { code: 'busy' })
  held = false
  assert.equal((await reader.run('note_info', { note: 'A.md' })).data.history.points, 0)
  assert.match((await reader.run('note_content', { note: 'A.md', part: 'recognised' })).data.userContent.text, /Seite/u)
  assert.equal((await reader.run('backups', { verify: true })).data.recorded, 0)
  assert.equal((await reader.run('check_import', {})).ok, true)
})

test('while the app writes every tool answers and nothing is called damaged', { timeout: 60_000 }, async (context) => {
  const area = space(context)
  const notes = Array.from({ length: 30 }, (_, index) => `N${index}.fanote`)
  for (const name of notes) area.put(name, await archive({ text: `# ${name}\n` }))
  area.put('Skript.fanote', await archive({ kind: 'pdf', pdf: pdfBytes(1, 200_000) }))
  writeJournal(area, 'N1.md')
  syncState(area, notes)
  const writer = spawn(process.execPath, ['-e', `
    const { archive } = require(${JSON.stringify(require.resolve('../../scripts/lib/audit-fixture.cjs'))})
    const { renameWithRetry } = require(${JSON.stringify(require.resolve('../fs-retry.cjs'))})
    const fs = require('node:fs'), path = require('node:path')
    const [vault, profile] = process.argv.slice(1)
    // As the app does it, with the same patience on Windows. A failure ends the writer, and the test with it.
    const put = async (file, bytes) => { const temporary = path.join(path.dirname(file), '.fanotes-' + process.pid + '.' + require('node:crypto').randomBytes(10).toString('hex') + '.tmp'); fs.writeFileSync(temporary, bytes); await renameWithRetry(temporary, file) }
    const state = path.join(profile, 'sync', fs.readdirSync(path.join(profile, 'sync'))[0])
    const text = fs.readFileSync(state)
    let round = 0, end = false
    process.on('message', () => { end = true })
    ;(async () => { while (!end) {
      round += 1
      await put(path.join(vault, 'N' + (round % 30) + '.fanote'), await archive({ text: '# Runde ' + round + '\\n' + 'x'.repeat(round % 5000) }))
      await put(state, text)
      // Windows does not delete or replace a file somebody has open.
      try { fs.writeFileSync(path.join(vault, 'Neu.md'), 'Runde ' + round); if (round % 7 === 0) fs.rmSync(path.join(vault, 'Neu.md'), { force: true }) } catch (error) { if (process.platform !== 'win32') throw error }
      await new Promise((done) => setImmediate(done))
    } process.send(round); process.disconnect() })().catch((error) => { console.error(error); process.exit(1) })
  `, area.vault, area.profile], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  let trouble = ''
  writer.stderr.on('data', (part) => { trouble += part })
  context.after(() => writer.kill())
  const rounds = new Promise((done) => { writer.once('message', done); writer.once('exit', () => done(0)) })
  const reader = createReader({ userData: area.profile })
  const until = Date.now() + 2500
  let calls = 0
  while (Date.now() < until) {
    for (const [name, args] of [['audit', { depth: 'full' }], ['check_integrity', {}], ['vault_list', {}], ['note_info', { note: 'N3.fanote' }], ['sync_files', {}], ['errors', {}]]) {
      const { ok, data } = await reader.run(name, args)
      calls += 1
      assert.equal(ok, true)
      const damage = [...(data.problems ?? []), ...(data.findings ?? []).filter((item) => ['integrity', 'damaged'].includes(item.id))]
      assert.deepEqual(damage, [], `${name}: ${JSON.stringify(damage)}`)
    }
  }
  writer.send('end')
  const done = await rounds
  assert.ok(done > 50, `${done} rounds; ${trouble.slice(0, 300)}`)
  context.diagnostic(`${calls} calls during ${done} rounds of writing`)
})

/** Creating files is slow on the Windows runner; what is tested is the same. */
const MANY = process.platform === 'win32' ? 1500 : 5000
test('a vault with 5,000 notes: every tool answers, and a second call is quick', { timeout: 150_000 }, async (context) => {
  const area = space(context)
  const files = []
  for (let index = 0; index < MANY; index += 1) {
    const text = `# Notiz ${index}\n\n[[Notiz ${(index * 7) % MANY}]] [[Fach ${index % 12}/Notiz ${(index + 1) % MANY}]]\n\n${`Absatz ${index} mit etwas Text darin. `.repeat(40)}\n`
    const name = `Fach ${index % 12}/Notiz ${index}`
    if (index % 5 === 4) area.put(`${name}.md`, text)
    else area.put(`${name}.fanote`, await archive(index % 5 === 3 ? { kind: 'pdf', pdf: pdfBytes(index, 20_000) } : { text, ink: index % 2 ? { ink: inkDoc(`i${index}`) } : null }))
    files.push(`${name}${index % 5 === 4 ? '.md' : '.fanote'}`)
  }
  area.put('Fach 3/kaputt.fanote', 'kein Archiv')
  syncState(area, files)
  writeJournal(area, 'Fach 1/Notiz 1.md')
  const runner = createRunner({ userData: area.profile, budgetMs: 25_000 })
  const times = {}
  const ask = async (label, name, args) => { const from = performance.now(); const answer = await runner.call(name, args); times[label] = Math.round(performance.now() - from); assert.equal(answer.ok, true, `${label}: ${JSON.stringify(answer).slice(0, 200)}`); return answer }
  try {
    const first = await ask('audit', 'audit', {})
    assert.equal(first.complete, true)
    assert.ok(first.data.findings.some((item) => item.id === 'damaged'))
    await ask('audit again', 'audit', {})
    const checks = await ask('vault_audit', 'vault_audit', {})
    assert.deepEqual([checks.complete, checks.data.checked.notes], [true, MANY + 1])
    await ask('vault_audit again', 'vault_audit', {})
    assert.equal((await ask('check_integrity', 'check_integrity', {})).data.checked, MANY + 1)
    await ask('vault_overview', 'vault_overview', {})
    await ask('vault_list', 'vault_list', {})
    await ask('vault_search', 'vault_search', { query: `Absatz ${MANY - 1} mit`, names: true })
    await ask('note_info', 'note_info', { note: 'Fach 1/Notiz 1.md' })
    await ask('sync_files', 'sync_files', {})
    await ask('audit, full', 'audit', { depth: 'full' })
    await ask('snapshot_save', 'snapshot_save', {})
    await ask('backups', 'backups', {})
    await ask('check_import', 'check_import', {})
    await ask('report_export', 'report_export', {})
    await keep(area)
    assert.deepEqual((await ask('compare', 'compare', {})).data.states, { same: MANY + 1 })
  } finally { await runner.close() }
  context.diagnostic(`ms: ${JSON.stringify(times)}`)
  assert.ok(Object.values(times).every((ms) => ms < 25_000))

  // Too little time: it says how far it came, and the next call goes on.
  let short
  // The list of files may take more than one call as well.
  const patient = async (...call) => { for (let round = 0; ; round += 1) { try { return await short.run(...call) } catch (error) { if (error.code !== 'timeout' || round > 400) throw error } } }
  // How much is too little depends on the machine: a fast one checks the whole folder in 40 ms, so it gets less.
  let answer
  for (const budgetMs of [40, 20, 10, 5, 2, 1]) {
    short = createReader({ userData: area.profile })
    assert.equal((await short.run('vault_list', { limit: 1 }, { budgetMs: 25_000 })).complete, true)
    answer = await patient('check_integrity', { folder: 'Fach 1' }, { budgetMs })
    if (!answer.complete) break
  }
  assert.equal(answer.complete, false)
  const all = answer.data.notes
  let { checked } = answer.data
  for (let round = 0; answer.next && round < 400; round += 1) { answer = await patient('check_integrity', { folder: 'Fach 1', cursor: answer.next }, { budgetMs: 100 }); checked += answer.data.checked }
  assert.deepEqual([checked, answer.complete], [all, true])
  assert.ok(all > MANY / 13)
  // Also when the time was over before the first note.
  const none = await short.run('check_integrity', { folder: 'Fach 2' }, { budgetMs: 0 }).catch((error) => error)
  assert.ok(none.code === 'timeout' || none.complete === false)
  await short.run('vault_list', { limit: 1 }, { budgetMs: 25_000 })
  const search = await short.run('vault_search', { query: `Absatz ${MANY - 1} mit`, names: true }, { budgetMs: 0 })
  assert.deepEqual([search.complete, search.data.matches.length, Boolean(search.next)], [false, 0, true])
  const cut = await createReader({ userData: area.profile }).run('vault_audit', {}, { budgetMs: 1 })
  assert.equal(cut.complete, false)
})

test('files made to hold it up end in time', { timeout: 90_000 }, async (context) => {
  const long = 19_999
  const lines = {
    brackets: '['.repeat(long), wiki: '[['.repeat(long / 2), closed: '[]'.repeat(long / 2), link: '[a]('.repeat(long / 4), spaces: `[a](${' '.repeat(long - 10)}`, words: `[a](${'b '.repeat(long / 2 - 10)}`, quotes: `[a](b ${'"'.repeat(long - 10)}`, angle: `[a](<${'<'.repeat(long - 10)}`, paren: `[a](${'()'.repeat(long / 2 - 10)}`, tick: '`'.repeat(long), ticks: '`a'.repeat(long / 2), bars: `[[${'|'.repeat(long - 10)}`, bang: '!['.repeat(long / 2), nested: `[${'[a]'.repeat(6000)}`, mix: '![[a|b](c "d'.repeat(1600),
    runs: `[a](${`b${' '.repeat(19)}`.repeat(990)}`, blanked: `[a](${'[[b]]'.repeat(3900)}`, open: `[a](b${' '.repeat(18)}`.repeat(850),
  }
  const times = {}
  for (const [name, line] of Object.entries(lines)) { const from = performance.now(); linksIn(`${line}\n`.repeat(3)); times[name] = Math.round(performance.now() - from) }
  context.diagnostic(`ms for three lines: ${JSON.stringify(times)}`)
  assert.ok(Object.values(times).every((ms) => ms < 1000), JSON.stringify(times))

  const area = space(context)
  for (const [name, line] of Object.entries(lines)) area.put(`Zeile ${name}.md`, line)
  area.put('Riesig.md', 'a'.repeat(5_000_000))
  area.put('Eine Zeile.md', `[[${'x'.repeat(1_000_000)}`)
  area.put('Sterne.md', '* '.repeat(500_000))
  area.put('Geheimes.md', 'sk-'.repeat(330_000)); area.put('Schrägstriche.md', '/a'.repeat(500_000)); area.put('Zitate.md', '„a"'.repeat(250_000)); area.put('Gleich.md', 'token='.repeat(160_000)); area.put('Base.md', 'A'.repeat(1_000_000))
  area.put('Tief.famd', famdText('', { ink: inkDoc('x') }).replace('{', `${'['.repeat(50_000)}{`))
  area.put('Voll.fanote', await archive({ extra: Object.fromEntries(Array.from({ length: 3000 }, (_, index) => [`files/${'n'.repeat(60)}${index}.txt`, 'x'])) }))
  area.put('.fanotes/fanote-aliases.json', JSON.stringify({ v: 1, aliases: Object.fromEntries(Array.from({ length: 30_000 }, (_, index) => [`a${index}.md`, `a${index + 1}.md`])) }))
  area.own('folder-locations.json', '['.repeat(100_000))
  const own = path.join(area.profile, '.audit', 'journal')
  fs.mkdirSync(own, { recursive: true, mode: 0o700 })
  const day = new Date(Date.now() - DAY).toISOString().slice(0, 10)
  fs.writeFileSync(path.join(own, `${day}-1.jsonl`), [`{"t":1,"d":"${'x'.repeat(1_000_000)}"}`, JSON.stringify({ t: Date.now() - DAY, s: 'deadbeef', q: 1, l: 'error', a: 'window', e: 'exception', d: { msg: 'k='.repeat(200_000) } }), '{"a":'.repeat(100_000)].join('\n'))
  fs.writeFileSync(path.join(own, `${day}-2.jsonl.gz`), require('node:zlib').gzipSync(Buffer.alloc(60 * 1024 * 1024)))
  require('./pseudonyms.cjs').loadKey(area.profile, { create: true })
  await keep(area)
  const app = await standIn(area)
  context.after(app.close)
  const runner = createRunner({ userData: area.profile, budgetMs: 25_000 })
  const calls = {}
  try {
    // None of these notes has stored pages.
    for (const { name } of TOOLS.filter((tool) => tool.name !== 'render_note')) {
      const list = name === 'note_content' ? ['Geheimes.md', 'Schrägstriche.md', 'Zitate.md', 'Gleich.md', 'Base.md', 'Eine Zeile.md'].map((note) => ({ note })) : name === 'note_info' ? [{ note: 'Voll.fanote', names: true }, { note: 'Tief.famd' }] : name === 'vault_search' ? [{ query: 'nicht da', names: true }] : ['sync_files'].includes(name) ? [] : [name === 'audit' ? { depth: 'full' } : name === 'log_follow' ? { wait: 0 } : {}]
      for (const args of list) {
        const from = performance.now()
        const answer = await runner.call(name, args)
        calls[`${name} ${args.note ?? ''}`.trim()] = Math.round(performance.now() - from)
        assert.ok(answer.ok, `${name} ${JSON.stringify(args)}: ${JSON.stringify(answer.error)}`)
        assert.ok(JSON.stringify(answer).length <= 60_000, name)
      }
    }
  } finally { await runner.close() }
  context.diagnostic(`ms: ${JSON.stringify(calls)}`)
})
