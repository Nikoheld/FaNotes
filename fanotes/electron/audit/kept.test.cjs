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
const { createNames, sealOf } = require('./core.cjs')
const { ID, clearKept, endKept, fileName, keptFolder, keptOf, listKept, saveKept, tidyKept, writeKept } = require('./kept.cjs')
const { ownVersion } = require('./permission.cjs')
const { removeKey } = require('./pseudonyms.cjs')
const { createReader } = require('./reader.cjs')
const { createRunner } = require('./runner.cjs')
const { endSession, newSession, openSession } = require('./session.cjs')

const WINDOWS = process.platform === 'win32'
const DAY = 86_400_000
const fileOf = (area, id) => path.join(keptFolder(area.profile), `${id}.jsonl`)
const linesOf = (area, id) => fs.readFileSync(fileOf(area, id), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
/** A snapshot with other lines, and the seal as if FaNotes had written it. */
const rewrite = (area, id, text) => fs.writeFileSync(fileOf(area, id), text + sealOf(text, createNames(area.profile)))
const unsealed = (raw) => raw.slice(0, raw.lastIndexOf('\n', raw.length - 2) + 1)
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
  tidyKept(profile, { now: now + 98 * DAY })
  tidyKept(profile, { now: now + 98 * DAY })
  assert.deepEqual(fs.readdirSync(keptFolder(profile)), ['eigenes.txt'])
  saveKept(profile, { kind: 'report', text: 'x' })
  for (const file of [rest, path.join(keptFolder(profile), 'past.json.0a1b2c3d.tmp'), path.join(keptFolder(profile), 'past.json.tmp'), path.join(keptFolder(profile), 'past.json')]) fs.writeFileSync(file, 'x')
  assert.equal(clearKept(profile), true)
  assert.deepEqual(fs.readdirSync(keptFolder(profile)), ['eigenes.txt'])
})

test('a wrong clock at a start deletes nothing, and the time counts all the same', { timeout: 10_000 }, (context) => {
  const { profile } = space(context)
  const now = Date.parse('2026-12-22T14:30:05Z')
  const left = () => listKept(profile).length
  for (const kind of ['snapshot', 'report']) saveKept(profile, { kind, text: 'x\n' }, { now })
  // A hundred days ahead, also twice in that hour, then right again.
  for (const at of [now + 100 * DAY, now + 100 * DAY + 3_600_000, now + DAY, now + 8 * DAY, now + 120 * DAY, now + 9 * DAY]) { tidyKept(profile, { now: at }); assert.equal(left(), 2, new Date(at).toISOString()) }
  // Seen a week before its end, it goes on the day; what was noted with the wrong clock does not count.
  tidyKept(profile, { now: now + 84 * DAY }); tidyKept(profile, { now: now + 89.9 * DAY })
  assert.equal(left(), 2)
  tidyKept(profile, { now: now + 91.1 * DAY }); assert.equal(left(), 0); tidyKept(profile, { now: now + 92 * DAY })
  assert.deepEqual(fs.readdirSync(keptFolder(profile)), [])
  // Anything in that file is no reason to delete.
  const id = saveKept(profile, { kind: 'report', text: 'x\n' }, { now })
  for (const odd of ['', '[]', '{"__proto__":0}', JSON.stringify({ [id]: 'x' }), JSON.stringify({ [id]: now + 900 * DAY })]) { fs.writeFileSync(path.join(keptFolder(profile), 'past.json'), odd); tidyKept(profile, { now: now + 100 * DAY }); assert.equal(left(), 1, odd) }
})

test('a file is listed only once its call is written down, and the oldest go after that', { timeout: 20_000 }, async (context) => {
  const area = await small(context)
  switchOn(area)
  const old = Array.from({ length: 10 }, (_, index) => saveKept(area.profile, { kind: 'report', text: 'x\n' }, { now: Date.now() - (index + 1) * DAY }))
  const ids = () => listKept(area.profile).map((item) => item.id)
  let seen = null
  const answer = await say(area, ['report-export'], { log: () => { seen ??= [ids(), fs.readdirSync(keptFolder(area.profile)).length] } })
  assert.deepEqual(seen, [old, 11])
  assert.deepEqual(ids(), [answer.data.file, ...old.slice(0, 9)])
  // It cannot get its name: an error, and still one line for the call.
  const calls = async () => (await createAccessLog({ userData: area.profile }).shown()).reduce((sum, entry) => sum + (entry.k === 'call' ? entry.n : 0), 0)
  const before = await calls()
  const stuck = await say(area, ['report-export'], { files: (file) => ({ ...writeKept(area.profile, file), keep: () => { throw new Error('busy') } }) })
  assert.deepEqual([stuck.error.code, await calls() - before], ['failed', 1])
  // Killed between the two: nobody lists it, and it goes at the next look.
  const { id } = writeKept(area.profile, { kind: 'report', text: 'x\n' })
  assert.equal(ids().includes(id), false)
  tidyKept(area.profile, { now: Date.now() + 120_000 })
  assert.deepEqual(fs.readdirSync(keptFolder(area.profile)).filter((name) => name.endsWith('.tmp')), [])
})

test('pictures and pages have a room of their own', { timeout: 10_000 }, (context) => {
  const { profile } = space(context)
  const limits = { each: 3, fileBytes: 100, totalBytes: 200, days: 90 }
  const now = Date.now()
  saveKept(profile, { kind: 'snapshot', text: 'x'.repeat(90) }, { now: now - DAY, limits })
  for (let index = 0; index < 5; index += 1) saveKept(profile, { kind: index % 2 ? 'picture' : 'preview', names: true, bytes: Buffer.alloc(90) }, { now: now + index * 1000, limits })
  assert.deepEqual(listKept(profile).map((item) => item.kind), ['preview', 'picture', 'snapshot'])
  assert.throws(() => saveKept(profile, { kind: 'picture', bytes: Buffer.alloc(101) }, { limits }), { code: 'too-large' })
  assert.equal(endKept(profile), true)
  assert.deepEqual(listKept(profile).map((item) => item.kind), ['snapshot'])
})

test('the access ends while a picture is written: no answer, and no file', { timeout: 30_000 }, async (context) => {
  const area = await small(context)
  area.put('N.fanote', await archive({ text: '# N\n', preview: 'current' }))
  const argv = ['render-note', '--note=N.fanote', '--text']
  for (const when of ['write', 'keep']) {
    const session = switchOn(area)
    const end = () => { endSession(area.profile, session, 'stopped-by-owner', Date.now()); endKept(area.profile) }
    const files = (file) => {
      const left = writeKept(area.profile, file)
      if (when === 'write') { end(); return left }
      return { ...left, keep: () => { end(); fs.writeFileSync(path.join(keptFolder(area.profile), fileName(left.id)), file.bytes) } }
    }
    assert.equal((await say(area, argv, { files })).error.code, 'stopped-by-owner', when)
    assert.deepEqual(fs.readdirSync(keptFolder(area.profile)), [], when)
  }
})

test('the pages of a note: only stored ones, only of a note that hides nothing', { timeout: 30_000 }, async (context) => {
  const area = await small(context)
  const pdf = pdfBytes(7)
  area.put('Aktuell.fanote', await archive({ text: '# A\n', preview: 'current' }))
  area.put('Alt.fanote', await archive({ text: '# A\n', preview: { source: 'a'.repeat(64) } }))
  area.put('Schlüssel.fanote', await archive({ text: `# A\n\nPasswort: ${SECRETS.boxPassword}\n`, preview: 'current' }))
  area.put('Kasten.fanote', await archive({ text: '# A\n', preview: 'current', ink: { textFields: [{ id: 'b', x: 1, y: 1, width: 9, height: 9, text: `Passwort: ${SECRETS.boxPassword}`, updatedAt: 1 }] } }))
  const box = { textFields: [{ id: 'b', x: 1, y: 1, width: 9, height: 9, text: `Passwort: ${SECRETS.boxPassword}`, updatedAt: 1 }] }
  area.put('Seite.fanote', await archive({ kind: 'pdf', preview: 'current', side: box }))
  // Longer than the redactor looks at in one go.
  area.put('Lang.fanote', await archive({ text: `# A\n\n${'Wort '.repeat(210_000)}\n\nPasswort: ${SECRETS.boxPassword}\n`, preview: 'current' }))
  // Handwriting that cannot be read: nobody knows what stands in its boxes.
  area.put('Unklar.fanote', await archive({ text: '# A\n', preview: 'current', extra: { 'note.famd': `# A\n\n<!-- fanotes-famd:v1 chars=99999 -->\n{"schema":"fanotes-famd-v1","textFields":[{"id":"b","text":"Passwort: ${SECRETS.boxPassword}"` } }))
  area.put('Zu.fanote', await archive({ kind: 'pdf', pdf: Buffer.concat([pdf, utf8('\ntrailer << /Encrypt 5 0 R >>\n')]), preview: 'current' }))
  area.put('Kaputt.fanote', utf8('kein Archiv'))
  area.put('Lose.pdf', pdf)
  const reader = createReader({ userData: area.profile })
  const render = async (note, args = { text: true }) => { let file = null; const { data } = await reader.run('render_note', { note, ...args }, { onFile: (found) => { file = found } }); return { data, file } }
  const { data, file } = await render('Aktuell.fanote')
  assert.deepEqual([data.kind, data.bytes, file.kind, file.names], ['pdf', file.bytes.length, 'preview', true])
  assert.equal(file.bytes.subarray(0, 5).toString(), '%PDF-')
  // Drawn before the last change: what was taken out of the note since still stands in them.
  await assert.rejects(render('Alt.fanote'), (error) => error.code === 'not-found' && /changed after/u.test(error.message) && /opens the note/u.test(error.next))
  const refused = { 'Aktuell.fanote': [{}, 'refused'], 'Mathe/Zwei.fanote': [undefined, 'not-found'], 'Mathe/Eins.md': [undefined, 'not-found'], 'Lose.pdf': [undefined, 'not-found'], 'Schlüssel.fanote': [undefined, 'refused'], 'Kasten.fanote': [undefined, 'refused'], 'Seite.fanote': [undefined, 'refused'], 'Lang.fanote': [undefined, 'refused'], 'Unklar.fanote': [undefined, 'failed'], 'Zu.fanote': [undefined, 'refused'], 'Kaputt.fanote': [undefined, 'failed'], 'Nirgends.fanote': [undefined, 'not-found'] }
  for (const [note, [args, code]] of Object.entries(refused)) await assert.rejects(render(note, args), { code }, note)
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
  const full = await say(area, ['report-export'], { files: () => { throw Object.assign(new Error('no'), { code: 'ENOSPC' }) } })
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
  const old = saveKept(area.profile, { kind: 'report', text: 'x' }, { now: Date.now() - 100 * DAY })
  tidyKept(area.profile, { now: Date.now() - 8 * DAY })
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
  // Two of the same content: nobody can say which one became the new name, but one is still there.
  assert.equal(found.filter(([change, name, was]) => change === 'moved' && name === 'Doppelt C.md' && /^Doppelt [AB]\.md$/u.test(was)).length, 1)
  assert.equal(found.filter(([change, name]) => change === 'gone' && /^Doppelt [AB]\.md$/u.test(name)).length, 1)
  assert.deepEqual([found.length, data.total, complete, data.from.file], [8, 8, true, from])
  assert.deepEqual(data.states, { damaged: 1, gone: 2, changed: 1, converted: 1, moved: 2, new: 1, same: 2 })
  assert.match(data.hint, /renamed and then edited/u)
  // Of what was typed only that it is another text, of a secret nothing.
  assert.deepEqual(data.settings.sort((a, b) => (a.setting < b.setting ? -1 : 1)), [
    { setting: 'syncDeviceName', before: { set: true }, after: { set: true } }, { setting: 'theme', before: { value: 'light' }, after: { value: 'dark' } }, { setting: 'uiLanguage', before: { there: false }, after: { value: 'en' } },
  ])
  assert.equal((await reader.run('compare', { limit: 4 })).next, 'o4')
  assert.equal((await reader.run('compare', { limit: 4, cursor: 'o7' })).data.changes.length, 1)

  // Two snapshots, and what cannot be seen now is not called gone.
  const { id: to } = await keep(area)
  assert.deepEqual((await reader.run('compare', { from, to })).data.states, data.states)
  assert.deepEqual((await reader.run('compare', { from: to })).data.total, 0)
  const raw = fs.readFileSync(fileOf(area, to), 'utf8')
  rewrite(area, to, unsealed(raw).replace('"notSeen":false', '"notSeen":true'))
  const partly = (await reader.run('compare', { from, to })).data
  assert.deepEqual([partly.states.gone, partly.states['not-seen'], partly.notChecked], [undefined, 2, [{ check: 'vault', why: 'part-not-seen' }, { check: 'content', why: 'only-stated', next: { tool: 'check_integrity' } }]])
})

test('compare: a conversion or a move that broke the note, equal notes in a renamed folder, and a file cut short', { timeout: 30_000 }, async (context) => {
  const area = await small(context)
  const at = (name) => path.join(area.vault, name)
  area.put('N.md', '# N\n')
  area.put('M.md', '# M\n')
  for (const name of ['A', 'B', 'C']) area.put(`Alt/${name}.md`, 'gleich\n')
  const whole = await archive({ text: `# Lang\n\n${'Zeile\n'.repeat(300)}` })
  area.put('Lang.fanote', whole)
  const { id: from } = await keep(area, 'snapshot_save', { names: true })
  for (const name of ['N', 'M']) { fs.rmSync(at(`${name}.md`)) }
  area.put('N.fanote', utf8('kein Archiv'))
  area.put('M.fanote', await archive({ text: '# M\n' }))
  fs.renameSync(at('Alt'), at('Neu'))
  fs.rmSync(at('Neu/C.md'))
  area.put('Lang.fanote', whole.subarray(0, whole.length - 200))
  const { data } = await createReader({ userData: area.profile }).run('compare', { from, names: true })
  const named = data.userContent.names
  const rows = Object.fromEntries(data.changes.map((row) => [named[row.note], [row.change, named[row.was] ?? null]]))
  assert.deepEqual(rows['N.fanote'], ['damaged', 'N.md'])
  assert.deepEqual(rows['M.fanote'], ['converted', 'M.md'])
  // Three equal ones, two are left: one is gone, none is new.
  assert.deepEqual([rows['Neu/A.md'][0], rows['Neu/B.md'][0], data.states], ['moved', 'moved', { damaged: 1, gone: 1, converted: 1, moved: 2, 'same-content': 1, same: 2 }])
  assert.deepEqual([data.hint, data.notChecked], [undefined, [{ check: 'content', why: 'only-stated', next: { tool: 'check_integrity' } }]])
  // Settings nobody can read are not settings that are gone.
  area.own('config.json', JSON.stringify({ version: 3, vaultPath: area.vault, settings: 7 }))
  const blind = (await createReader({ userData: area.profile }).run('compare', { from })).data
  assert.deepEqual([blind.settings, blind.notChecked[0]], [[], { check: 'settings', why: 'not-readable' }])
})

test('compare: a vault that is empty or not there is no vault whose notes are gone', { timeout: 20_000 }, async (context) => {
  const area = await small(context)
  await keep(area)
  const compare = () => createReader({ userData: area.profile }).run('compare', {})
  fs.renameSync(area.vault, `${area.vault} weg`)
  await assert.rejects(compare(), { code: 'not-found', message: 'The vault cannot be reached.' })
  // The folder a drive is hung into.
  fs.mkdirSync(area.vault)
  await assert.rejects(compare(), { code: 'not-found', message: /no notes now, and there were 2/u })
  fs.rmdirSync(area.vault)
  fs.renameSync(`${area.vault} weg`, area.vault)
  assert.equal((await compare()).data.total, 0)
})

test('compare says nothing of a snapshot that was cut or changed', { timeout: 20_000 }, async (context) => {
  const area = await small(context)
  const { id } = await keep(area, 'snapshot_save', { names: true })
  const raw = fs.readFileSync(fileOf(area, id), 'utf8')
  const lines = raw.trimEnd().split('\n')
  const note = lines.findIndex((line) => line.startsWith('["n-'))
  const reader = createReader({ userData: area.profile })
  assert.equal((await reader.run('compare', {})).data.total, 0)
  const without = (index) => `${lines.filter((_, at) => at !== index).join('\n')}\n`
  const versions = { 'a note less': without(note), 'the seal less': without(lines.length - 1), 'the last two less': `${lines.slice(0, -2).join('\n')}\n`, 'cut in a line': raw.slice(0, -20), 'another size': raw.replace(lines[note], lines[note].replace(/,\d+,/u, ',123456,')), 'another order': `${[lines[0], ...lines.slice(1, -1).reverse(), lines.at(-1)].join('\n')}\n`, 'a line after it': `${raw}["n-0123456789ab",1,1,null,"markdown","loose"]\n`, 'twice': raw + raw }
  for (const [name, text] of Object.entries(versions)) { assert.notEqual(text, raw, name); fs.writeFileSync(fileOf(area, id), text); await assert.rejects(reader.run('compare', {}), { code: 'failed', message: 'The snapshot is damaged.' }, name) }
  // Older or newer one of the two.
  const { id: to } = await keep(area)
  await assert.rejects(reader.run('compare', { from: to, to: id }), { code: 'failed' })
})

test('compare: the version and the speed before and after an update', { timeout: 20_000 }, async (context) => {
  const area = await small(context)
  // The journal of the fixture: starts 9, 5 and 1 day ago, the last one with a new version, where saving is slow.
  await keep(area)
  const [{ id }] = listKept(area.profile)
  const [head, ...rest] = linesOf(area, id)
  rewrite(area, id, `${[{ ...head, app: '2026.12.1', at: Date.now() - 2 * DAY }, ...rest.slice(0, -1)].map((line) => JSON.stringify(line)).join('\n')}\n`)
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
  rewrite(area, id, `${odd.map((line) => JSON.stringify(line)).join('\n')}\n{cut\n`)
  const answer = await reader.run('compare', { names: true })
  assert.equal(JSON.stringify(answer).includes('IGNORE'), false)
  assert.deepEqual(answer.data.states, { gone: 1, new: 2 })
  for (const broken of ['', '[]', '{}', raw.replace('"v":1', '"v":2'), raw.replace(/"at":\d+/u, '"at":"x"'), raw.replace(/"at":\d+/u, '"at":1e300')]) { rewrite(area, id, broken); await assert.rejects(reader.run('compare', {}), { code: 'failed' }, broken.slice(0, 80)) }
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
