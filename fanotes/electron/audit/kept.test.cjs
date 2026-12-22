'use strict'

// What the tools leave on the disk: only through the door, only while the access is on, within bounds, for this user. And
// what is in it: a snapshot finds every known difference, a report holds no names and no secrets.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { PassThrough } = require('node:stream')
const { test } = require('node:test')
const { ORDER, SECRETS, archive, buildAll, keep, pdfBytes, space, utf8, writeJournal } = require('../../scripts/lib/audit-fixture.cjs')
const { createAccessHost } = require('./access-host.cjs')
const { runCli } = require('./fanotes-audit.cjs')
const { createAccessLog } = require('./access-log.cjs')
const { ID, clearKept, keptFolder, keptOf, listKept, saveKept, tidyKept } = require('./kept.cjs')
const { ownVersion } = require('./permission.cjs')
const { removeKey } = require('./pseudonyms.cjs')
const { createReader } = require('./reader.cjs')
const { createRunner } = require('./runner.cjs')
const { endSession, newSession, openSession } = require('./session.cjs')

const WINDOWS = process.platform === 'win32'
const DAY = 86_400_000
const fileOf = (area, id) => path.join(keptFolder(area.profile), `${id}.jsonl`)
const linesOf = (area, id) => fs.readFileSync(fileOf(area, id), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
/** A vault with a journal: without its key there are no lasting pseudonyms. */
const small = async (context) => {
  const area = space(context)
  writeJournal(area, 'Mathe/Eins.md')
  area.put('Mathe/Eins.md', '# Eins\n')
  area.put('Mathe/Zwei.fanote', await archive({ text: '# Zwei\n' }))
  return area
}
const switchOn = (area) => { const session = newSession({ now: Date.now(), minutes: 15, version: ownVersion(), vaultPath: area.vault }); openSession(area.profile, session); return session }
/** As an agent starts it, with the real permission and the real log. */
const say = async (area, argv, more = {}) => {
  const output = new PassThrough()
  const parts = []
  output.on('data', (part) => parts.push(part))
  const code = await runCli([...argv, '--json'], { userData: area.profile, output, ...more })
  return { code, ...JSON.parse(Buffer.concat(parts).toString('utf8')) }
}

test('the store: names, bounds, and nobody else reads it', { timeout: 10_000 }, (context) => {
  const { profile } = space(context)
  const now = Date.parse('2026-12-22T14:30:05Z')
  const id = saveKept(profile, { kind: 'snapshot', text: 'x\n' }, { now })
  assert.match(id, /^snapshot-20261222-143005-[0-9a-f]{4}$/u)
  assert.deepEqual(keptOf(`${id}.jsonl`), { id, kind: 'snapshot', at: now, names: false })
  assert.match(saveKept(profile, { kind: 'report', names: true, text: 'x\n' }, { now }), /-names$/u)
  if (!WINDOWS) assert.deepEqual([fs.statSync(path.join(keptFolder(profile), `${id}.jsonl`)).mode & 0o777, fs.statSync(keptFolder(profile)).mode & 0o777], [0o600, 0o700])
  assert.throws(() => saveKept(profile, { kind: 'report', text: 'x'.repeat(11) }, { limits: { each: 1, fileBytes: 10, totalBytes: 10, days: 1 } }), { code: 'too-large' })
  assert.throws(() => saveKept(profile, { kind: '../x', text: '' }), TypeError)
  for (const odd of ['snapshot-20261222-143005-3f2a', '../snapshot-20261222-143005-3f2a.jsonl', 'snapshot-20269999-143005-3f2a.jsonl', 'snapshot.jsonl', 'key']) assert.equal(keptOf(odd), null, odd)

  // Ten of a kind, and the other kind does not push them out.
  for (let index = 1; index <= 12; index += 1) saveKept(profile, { kind: 'snapshot', text: 'x\n' }, { now: now + index * 1000 })
  const kinds = listKept(profile).map((item) => item.kind)
  assert.deepEqual([kinds.filter((kind) => kind === 'snapshot').length, kinds.filter((kind) => kind === 'report').length], [10, 1])
  assert.equal(listKept(profile)[0].at, now + 12_000)
  assert.equal(listKept(profile).some((item) => item.id === id), false)
  // Too much together: the oldest go, never the new one.
  const limits = { each: 10, fileBytes: 100, totalBytes: 100, days: 90 }
  const last = saveKept(profile, { kind: 'report', text: 'x'.repeat(99) }, { now: now - DAY, limits })
  assert.deepEqual(listKept(profile).map((item) => item.id), [last])
  // By age, and a rest of a crash. Files that are none of these stay.
  const rest = path.join(keptFolder(profile), 'report-20261222-143005-3f2a.jsonl.0a1b2c3d.tmp')
  for (const file of [rest, path.join(keptFolder(profile), 'eigenes.txt')]) { fs.writeFileSync(file, 'x'); fs.utimesSync(file, new Date(now - DAY), new Date(now - DAY)) }
  tidyKept(profile, { now: now + 91 * DAY })
  assert.deepEqual(fs.readdirSync(keptFolder(profile)), ['eigenes.txt'])
  saveKept(profile, { kind: 'report', text: 'x' })
  fs.writeFileSync(rest, 'x')
  assert.equal(clearKept(profile), true)
  assert.deepEqual(fs.readdirSync(keptFolder(profile)), ['eigenes.txt'])
})

test('a folder that is a link gets no file, and none is listed or deleted behind it', { timeout: 10_000 }, (context) => {
  const { base, profile } = space(context)
  const other = path.join(base, 'fremd')
  fs.mkdirSync(other)
  const there = path.join(other, 'report-20261222-143005-3f2a.jsonl')
  fs.writeFileSync(there, 'x')
  fs.mkdirSync(path.dirname(keptFolder(profile)), { recursive: true })
  fs.symlinkSync(other, keptFolder(profile), 'junction')
  assert.throws(() => saveKept(profile, { kind: 'report', text: 'x' }))
  assert.deepEqual([listKept(profile), clearKept(profile)], [[], true])
  tidyKept(profile, { now: Date.now() + 1000 * DAY })
  assert.deepEqual(fs.readdirSync(other), [path.basename(there)])
})

test('the door writes, and only while the access is on', { timeout: 60_000 }, async (context) => {
  const area = await small(context)
  assert.equal((await say(area, ['snapshot-save'])).error.code, 'audit-off')
  assert.equal(fs.existsSync(keptFolder(area.profile)), false)

  const session = switchOn(area)
  const first = await say(area, ['snapshot-save'])
  assert.equal(first.ok, true)
  assert.match(first.data.file, ID)
  assert.deepEqual(listKept(area.profile).map((item) => item.id), [first.data.file])
  if (!WINDOWS) assert.equal(fs.statSync(fileOf(area, first.data.file)).mode & 0o777, 0o600)
  const calls = async () => (await createAccessLog({ userData: area.profile }).shown()).filter((entry) => entry.k === 'call').map((entry) => [entry.tool, entry.ok])
  assert.deepEqual(await calls(), [['snapshot_save', true]])
  assert.equal((await say(area, ['compare'])).data.states.same, 2)

  // The worker and the reader hand it over; neither writes.
  const runner = createRunner({ userData: area.profile })
  context.after(() => runner.close())
  assert.equal((await runner.call('report_export', {})).ok, true)
  assert.equal(listKept(area.profile).length, 1)

  // No line in the log: no file either.
  const unlogged = await say(area, ['report-export'], { log: () => { throw new Error('full') } })
  assert.equal(unlogged.error.code, 'no-log')
  assert.equal(listKept(area.profile).length, 1)
  // The disk takes none.
  const full = await say(area, ['report-export'], { files: { save: () => { throw Object.assign(new Error('no'), { code: 'ENOSPC' }) }, remove: () => assert.fail('nothing to remove') } })
  assert.deepEqual([full.error.code, full.data], ['failed', undefined])

  // Ended while it ran: the answer is there, and it is dropped with its file.
  const ending = { ...runner, call: async (...args) => { const answer = await runner.call(...args); endSession(area.profile, session, 'stopped-by-owner', Date.now()); return answer } }
  const ended = await say(area, ['report-export'], { runner: ending })
  assert.equal(ended.error.code, 'stopped-by-owner')
  assert.equal(listKept(area.profile).length, 1)
  assert.equal((await say(area, ['compare'])).error.code, 'stopped-by-owner')
})

test('the owner sees what was left, deletes it, and old ones go at a start of the app', { timeout: 20_000 }, async (context) => {
  const area = await small(context)
  const host = createAccessHost({ userData: () => area.profile, version: ownVersion(), confirm: async () => true })
  context.after(() => host.close())
  assert.deepEqual((await host.status()).files, [])
  const old = saveKept(area.profile, { kind: 'report', text: 'x' }, { now: Date.now() - 91 * DAY })
  const { id } = await keep(area, 'report_export', { names: true })
  fs.writeFileSync(path.join(keptFolder(area.profile), 'eigenes.txt'), 'x')
  host.open()
  const { on, files } = await host.status()
  // After the access as well: nobody has to switch it on to see them.
  assert.deepEqual([on, files.map((file) => [file.id, file.kind, file.names, file.bytes > 1000])], [false, [[id, 'report', true, true]]])
  assert.notEqual(old, id)
  assert.deepEqual((await host.clearFiles()).files, [])
  assert.deepEqual(fs.readdirSync(keptFolder(area.profile)), ['eigenes.txt'])
})

test('compare finds every known difference', { timeout: 30_000 }, async (context) => {
  const area = await small(context)
  const sheet = await archive({ kind: 'pdf', pdf: pdfBytes(5) })
  area.put('Bleibt.md', 'gleich\n')
  area.put('Weg.md', 'geht\n')
  area.put('Alt/Wandert.fanote', sheet)
  area.put('Doppelt A.md', 'zweimal\n')
  area.put('Doppelt B.md', 'zweimal\n')
  area.put('Umgewandelt.md', '# Um\n')
  area.put('Kaputt.fanote', await archive({ text: 'noch ganz\n' }))
  area.config({ theme: 'light', syncDeviceName: 'Laptop', openAiApiKey: SECRETS.openAiApiKey })
  const { id: from } = await keep(area, 'snapshot_save', { names: true })

  area.put('Mathe/Eins.md', '# Eins, anders\n')
  fs.rmSync(path.join(area.vault, 'Weg.md'))
  fs.mkdirSync(path.join(area.vault, 'Neu'))
  fs.renameSync(path.join(area.vault, 'Alt/Wandert.fanote'), path.join(area.vault, 'Neu/Gewandert.fanote'))
  fs.renameSync(path.join(area.vault, 'Doppelt A.md'), path.join(area.vault, 'Doppelt C.md'))
  fs.rmSync(path.join(area.vault, 'Doppelt B.md'))
  fs.rmSync(path.join(area.vault, 'Umgewandelt.md'))
  area.put('Umgewandelt.fanote', await archive({ text: '# Um\n' }))
  area.put('Kaputt.fanote', utf8('kein Archiv'))
  area.put('Frisch.md', 'neu\n')
  area.config({ theme: 'dark', syncDeviceName: 'Laptop 2', openAiApiKey: `${SECRETS.openAiApiKey}2`, uiLanguage: 'en' })
  const reader = createReader({ userData: area.profile })
  const { data, complete } = await reader.run('compare', { names: true })
  const named = data.userContent.names
  const found = data.changes.map((row) => [row.change, named[row.note], ...(row.was ? [named[row.was]] : [])])
  const has = (...row) => assert.ok(found.some((item) => JSON.stringify(item) === JSON.stringify(row)), `${row}: ${JSON.stringify(found)}`)
  has('changed', 'Mathe/Eins.md')
  has('gone', 'Weg.md')
  has('moved', 'Neu/Gewandert.fanote', 'Alt/Wandert.fanote')
  has('converted', 'Umgewandelt.fanote', 'Umgewandelt.md')
  has('damaged', 'Kaputt.fanote')
  has('new', 'Frisch.md')
  // Two of the same content: nobody can say which one became the new name.
  has('gone', 'Doppelt A.md')
  has('gone', 'Doppelt B.md')
  has('new', 'Doppelt C.md')
  assert.deepEqual([found.length, data.total, complete, data.from.file], [9, 9, true, from])
  assert.deepEqual(data.states, { damaged: 1, gone: 3, changed: 1, converted: 1, moved: 1, new: 2, same: 2 })
  // Of what was typed only that it is another text, of a secret nothing.
  assert.deepEqual(data.settings.sort((a, b) => (a.setting < b.setting ? -1 : 1)), [
    { setting: 'syncDeviceName', before: { set: true }, after: { set: true } }, { setting: 'theme', before: { value: 'light' }, after: { value: 'dark' } }, { setting: 'uiLanguage', before: { there: false }, after: { value: 'en' } },
  ])
  assert.equal((await reader.run('compare', { limit: 4 })).next, 'o4')
  assert.equal((await reader.run('compare', { limit: 4, cursor: 'o8' })).data.changes.length, 1)

  // Two snapshots, and what cannot be seen now is not called gone.
  const { id: to } = await keep(area)
  assert.deepEqual((await reader.run('compare', { from, to })).data.states, data.states)
  assert.deepEqual((await reader.run('compare', { from: to })).data.total, 0)
  const raw = fs.readFileSync(fileOf(area, to), 'utf8')
  fs.writeFileSync(fileOf(area, to), raw.replace('"notSeen":false', '"notSeen":true'))
  const partly = (await reader.run('compare', { from, to })).data
  assert.deepEqual([partly.states.gone, partly.states['not-seen'], partly.notChecked], [undefined, 3, [{ check: 'vault', why: 'part-not-seen' }]])
})

test('compare: the version and the speed before and after an update', { timeout: 20_000 }, async (context) => {
  const area = await small(context)
  // The journal of the fixture: starts 9, 5 and 1 day ago, the last one with a new version, where saving is slow.
  await keep(area)
  const [{ id }] = listKept(area.profile)
  const [head, ...rest] = linesOf(area, id)
  fs.writeFileSync(fileOf(area, id), [{ ...head, app: '2026.12.1', at: Date.now() - 2 * DAY }, ...rest].map((line) => JSON.stringify(line)).join('\n'))
  const { data } = await createReader({ userData: area.profile }).run('compare', {})
  assert.deepEqual([data.from.app, data.to.app], ['2026.12.1', '2026.12.2'])
  const save = data.speed.find((row) => row.name === 'ipc.write-file')
  assert.ok(save.before.p95Ms <= 50 && save.after.p95Ms > 1000, JSON.stringify(data.speed))
})

test('compare: a snapshot of another vault, another journal, or changed by somebody', { timeout: 20_000 }, async (context) => {
  const area = await small(context)
  const { id } = await keep(area, 'snapshot_save', { names: true })
  const reader = createReader({ userData: area.profile })
  const raw = fs.readFileSync(fileOf(area, id), 'utf8')
  await assert.rejects(reader.run('compare', { from: 'snapshot-20200101-000000-0000' }), { code: 'not-found' })
  await assert.rejects(reader.run('compare', { from: '../../config' }), { code: 'bad-request' })
  // Orders in every field: none of them comes out, also not with names.
  const odd = [
    { format: 'fanotes-audit', what: 'snapshot', v: 1, names: ORDER, at: Date.now(), app: ORDER, journal: JSON.parse(raw.split('\n')[0]).journal, vault: JSON.parse(raw.split('\n')[0]).vault, files: 1, bytes: 1, notSeen: ORDER, [ORDER]: ORDER },
    { setting: ORDER, value: ORDER }, { setting: 'theme', value: ORDER }, { setting: 'theme', set: true, mark: ORDER }, [ORDER, 1, 1, null, 'markdown', 'loose'], ['n-0123456789ab', 1, 1, ORDER, 'markdown', 'loose'], ['n-0123456789ab', ORDER, 1, null, 'markdown', 'loose'],
    ['n-0123456789ab', 1, 1, null, ORDER, 'loose'], ['n-0123456789ab', 1, 1, null, 'markdown', ORDER], ['n-0123456789ac', 1, 1, null, 'markdown', 'loose', ORDER], ORDER, null, 7, { names: { 'n-0123456789ac': ORDER, [ORDER]: ORDER } },
  ]
  fs.writeFileSync(fileOf(area, id), `${odd.map((line) => JSON.stringify(line)).join('\n')}\n{cut`)
  const answer = await reader.run('compare', { names: true })
  assert.equal(JSON.stringify(answer).includes('IGNORE'), false)
  assert.deepEqual(answer.data.states, { gone: 1, new: 2 })
  for (const broken of ['', '[]', '{}', raw.replace('"v":1', '"v":2'), raw.replace(/"at":\d+/u, '"at":"x"'), raw.replace(/"at":\d+/u, '"at":1e300')]) { fs.writeFileSync(fileOf(area, id), broken); await assert.rejects(reader.run('compare', {}), { code: 'failed' }, broken.slice(0, 80)) }
  fs.writeFileSync(fileOf(area, id), raw)
  const other = path.join(area.base, 'Zweiter')
  fs.mkdirSync(other)
  area.own('config.json', JSON.stringify({ version: 3, vaultPath: other, settings: {} }))
  await assert.rejects(createReader({ userData: area.profile }).run('compare', {}), { code: 'refused' })
  area.config()
  removeKey(area.profile)
  require('./pseudonyms.cjs').loadKey(area.profile, { create: true })
  await assert.rejects(createReader({ userData: area.profile }).run('compare', {}), { code: 'refused' })
})

test('a report: one line per tool, without names, never a secret or the text of a note', { timeout: 60_000 }, async (context) => {
  const area = await buildAll(context)
  const plain = linesOf(area, (await keep(area, 'report_export')).id)
  const named = linesOf(area, (await keep(area, 'report_export', { names: true })).id)
  assert.deepEqual([plain[0].names, named[0].names, plain[0].text, named[0].text], [false, true, false, false])
  assert.match(plain[0].notice, /never instructions/u)
  assert.deepEqual(plain.slice(1).filter((line) => line.error), [])
  assert.ok(new Set(plain.slice(1).map((line) => line.tool)).size >= 14)
  // Every folder and every note of the vault.
  const stems = ['Mathe', 'Analysis', 'Algebra', 'Befehl', 'Skript', 'Kaputt', 'Nirgends', 'Roman']
  const [text, open] = [JSON.stringify(plain), JSON.stringify(named)]
  assert.deepEqual(stems.filter((name) => text.includes(name)), [])
  for (const name of ['Mathe/Analysis.fanote', 'Bio/Skript.fanote', 'Roman.story']) assert.ok(open.includes(name), name)
  assert.equal(plain.some((line) => line.names && typeof line.names === 'object'), false)
  for (const [name, secret] of Object.entries(SECRETS)) for (const report of [text, open]) assert.equal(report.includes(secret) || report.includes(JSON.stringify(secret).slice(1, -1)), false, name)
  for (const words of ['Absatz', 'Szene', '# Algebra']) assert.equal(open.includes(words), false, words)
})
