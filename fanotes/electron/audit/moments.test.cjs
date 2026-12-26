'use strict'

// What only a moment shows is no finding: a file another program holds, an import at work, a part of the vault nobody
// can look into. And a call ends when it has to: in time, when it is cancelled, when the access is taken away, when the
// agent is gone.

const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { PassThrough } = require('node:stream')
const { test } = require('node:test')
const { DAY, RUNS, archive, famdText, inkDoc, pdfBytes, sha, space, syncState } = require('../../scripts/lib/audit-fixture.cjs')
const { failure } = require('./core.cjs')
const { createMcpServer, runCli } = require('./fanotes-audit.cjs')
const { createReader } = require('./reader.cjs')
const { parts, readBytes, rootOf, versionOf } = require('./readonly.cjs')
const { createRunner } = require('./runner.cjs')
const { toolOf } = require('./tools.cjs')
const { CHECKS } = require('./vault-audit.cjs')

const HOUR = 3_600_000
const named = async (reader, tool, args, more) => {
  const { data, ...frame } = await reader.run(tool, { ...(toolOf(tool).params.limit ? { limit: toolOf(tool).params.limit.max } : {}), names: true, ...args }, more)
  const names = data.userContent?.names ?? {}
  return { ...frame, data: JSON.parse(JSON.stringify(data), (key, value) => (typeof value === 'string' && Object.hasOwn(names, value) ? names[value] : value)) }
}
const readerOf = (area, later = 0) => createReader({ userData: area.profile, now: () => Date.now() + later })
const findings = async (reader, id) => (await named(reader, 'vault_audit', { checks: [id] })).data.findings.map(({ check: _check, ...item }) => item)
const unused = async (area) => (await findings(readerOf(area), 'loose-files')).filter((item) => item.code === 'worksheet-unused').map((item) => item.file.split('/').at(-1))
const mark = (id) => `<!-- fanotes-worksheet:${id} -->`

test('a picture that is in use is not called unused, wherever the note keeps it', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const put = (id) => area.put(`.fanotes/worksheets/${id}.json`, '{}')
  area.put('P.fanote', await archive({ kind: 'pdf', text: `${mark('w-pdf')}\n`, ink: { ink: inkDoc('i1') } }))
  area.put('Q.fanote', await archive({ kind: 'pdf', text: '', ink: { ink: inkDoc('i2'), worksheets: ['w-payload'] } }))
  area.put('F.fanote', await archive({ kind: 'famd', text: '', ink: { ink: inkDoc('i3'), worksheets: ['w-famd'] } }))
  area.put('M.fanote', await archive({ text: '# m\n', ink: { ink: inkDoc('i5'), worksheets: ['w-markdown'] } }))
  area.put('S.fanote', await archive({ kind: 'pdf', side: { ink: inkDoc('i6'), worksheets: ['w-archive-side'] } }))
  area.put('T.fanote', await archive({ text: `# t\n${mark('w-ok')}\n` }))
  area.put('Lose.pdf', pdfBytes(4)); area.put('Lose.famd', famdText('', { ink: inkDoc('i7'), worksheets: ['w-beside'] }))
  area.put('.fanotes/pdf-side/Lose.pdf.famd', famdText(`${mark('w-side')}\n`, { ink: inkDoc('i4') }))
  for (const id of ['w-pdf', 'w-payload', 'w-famd', 'w-markdown', 'w-archive-side', 'w-ok', 'w-beside', 'w-side', 'w-frei']) put(id)
  assert.deepEqual(await unused(area), ['w-frei.json'])
  assert.match(toolOf('vault_audit').about, /older version of a note or a deleted note can still show/u)

  // Side pages nobody can read, or a folder of the vault nobody can look into: then nothing is said.
  const side = area.put('.fanotes/pdf-side/Kaputt.pdf.famd', famdText('', { ink: inkDoc('i8') }).slice(0, -60))
  assert.deepEqual(await unused(area), [])
  fs.rmSync(side)
  assert.deepEqual(await unused(area), ['w-frei.json'])
  fs.mkdirSync(path.join(area.vault, 'Verknüpft'))
  area.own('folder-locations.json', JSON.stringify({ version: 1, vaults: { [area.vault]: { Verknüpft: [path.join(area.base, 'usb-nicht-da')] } } }))
  assert.deepEqual(await unused(area), [], 'a linked folder that is offline')
  fs.rmdirSync(path.join(area.vault, 'Verknüpft'))
  assert.deepEqual(await unused(area), [], 'a linked folder that has no place in the vault')
  area.own('folder-locations.json', '{')
  assert.deepEqual(await unused(area), [], 'the list of linked folders is damaged')
  fs.rmSync(path.join(area.profile, 'folder-locations.json'))
  const deep = Array.from({ length: 85 }, () => 't').join('/')
  area.put(`${deep}/N.md`, mark('w-frei'))
  assert.deepEqual(await unused(area), [], 'deeper than the app looks')
  fs.rmSync(path.join(area.vault, 't'), { recursive: true })
  area.put('Zu/N.md', mark('w-frei'))
  const list = fs.readdirSync
  context.mock.method(fs, 'readdirSync', (at, ...rest) => { if (String(at).endsWith('Zu')) throw Object.assign(new Error('x'), { code: 'EACCES' }); return list(at, ...rest) })
  assert.deepEqual(await unused(area), [], 'a folder that may not be read')
  // Nor is a note in there missing, or a link to it broken.
  area.put('Start.md', '[[N]] [[Zu/N]] [[Nirgends/N]]')
  assert.deepEqual((await findings(readerOf(area), 'links')).map((item) => item.target), ['Nirgends/N'])
})

test('a file another program holds is "in use", never damaged, and the next look asks again', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  area.put('A.fanote', await archive({ text: '# ok\n' })); area.put('B.famd', famdText('x', { ink: inkDoc('z') })); area.put('C.md', '# C\n[[A]]\n'); area.put('D.pdf', pdfBytes(3))
  area.put('E.fanote', await archive({ text: '# e\n' })); area.put('E.famd', famdText('# e\n', { ink: inkDoc('e') }))
  area.put('.fanotes/fanote-migration.json', JSON.stringify({ v: 1, migrations: {}, items: [] })); area.put('.fanotes/fanote-aliases.json', JSON.stringify({ v: 1, aliases: {} }))
  let held = null
  const [openSync, open] = [fs.openSync, fsp.open]
  const refuse = (file) => { if (held && /\.(?:fanote|famd|md|pdf|json)$/u.test(String(file)) && String(file).startsWith(area.vault)) throw Object.assign(new Error(`${held}: ${file}`), { code: held }) }
  context.mock.method(fs, 'openSync', (file, ...rest) => { refuse(file); return openSync(file, ...rest) })
  context.mock.method(fsp, 'open', async (file, ...rest) => { refuse(file); return open(file, ...rest) })
  for (const code of ['EBUSY', 'EAGAIN', 'EMFILE', ...(process.platform === 'win32' ? ['EPERM', 'EACCES'] : ['EACCES']), 'EIO']) {
    const word = code === 'EIO' ? 'disk-error' : code === 'EMFILE' ? 'cannot-be-read' : code === 'EACCES' && process.platform !== 'win32' ? 'not-allowed' : 'in-use'
    const reader = readerOf(area)
    held = code
    const during = await findings(reader, 'damaged')
    assert.deepEqual(during.map((item) => [item.note, item.code]).sort(), [['A.fanote', word], ['B.famd', word], ['E.famd', word], ['E.fanote', word]], code)
    assert.ok(during.every((item) => (code === 'EIO' ? item.severity === 'high' : ['low', 'medium'].includes(item.severity))), JSON.stringify(during))
    const integrity = (await named(reader, 'check_integrity', {})).data
    if (['in-use', 'cannot-be-read'].includes(word)) assert.deepEqual([integrity.problems, integrity.changingOrInUse, integrity.checked], [[], 6, 0], code)
    else assert.ok(integrity.problems.every((item) => item.code === word), code)
    const all = (await named(reader, 'vault_audit', {})).data.findings
    assert.deepEqual(all.filter((item) => /damaged|unused|same-content|empty|missing/u.test(item.code) || (item.severity === 'high' && item.code !== 'disk-error' && !item.code.endsWith('-disk-error'))), [], code)
    held = null
    for (const id of ['damaged', 'ink', 'links', 'duplicate', 'leftovers', 'aliases']) assert.deepEqual((await findings(reader, id)).filter((item) => item.code !== 'belongs'), [], `${code}, free again: ${id}`)
    assert.deepEqual((await named(reader, 'check_integrity', {})).data.problems, [], code)
    assert.deepEqual((await findings(reader, 'ink')).map((item) => item.code), ['belongs'], code)
  }
})

test('work that goes on is not unfinished, and an old name whose note was renamed is no fault', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const now = new Date().toISOString()
  area.put('A.fanote', await archive({}))
  area.put('.fanotes/fanote-migration.json', JSON.stringify({ v: 1, id: RUNS.convert, migrations: { [RUNS.convert]: { startedAt: now, mode: 'initial', notes: 2 } }, items: [{ migrationId: RUNS.convert, kind: 'markdown', mainPath: 'A.md', target: 'A.fanote', state: 'written', legacy: {} }] }), 0)
  area.put(`.fanotes/legacy-backup/${RUNS.first}/.backup-info.json`, JSON.stringify({ id: RUNS.first, kind: 'import', createdAt: now }), 0)
  area.put(`.fanotes/legacy-backup/${RUNS.first}/.leaving/B.md`, 'x', 0)
  area.put('.fanotes/fanote-aliases.json', JSON.stringify({ v: 1, aliases: { 'A.md': 'Umbenannt.fanote' } }))
  const codes = async (later) => (await findings(readerOf(area, later), 'leftovers')).map((item) => item.code).sort()
  assert.deepEqual(await codes(0), [])
  assert.deepEqual(await codes(0.9 * HOUR), [])
  assert.deepEqual(await codes(1.1 * HOUR), ['conversion-unfinished', 'import-unfinished', 'notes-in-conversion'])
  // It began long ago and still works: the last change counts, not the start.
  area.put('.fanotes/fanote-migration.json', JSON.stringify({ v: 1, migrations: { [RUNS.convert]: { startedAt: '2026-01-01T00:00:00.000Z' } }, items: [] }), 0)
  assert.deepEqual(await codes(0), [])
  // A clock that was wrong does not hide it for ever.
  area.put('.fanotes/fanote-migration.json', JSON.stringify({ v: 1, migrations: { [RUNS.convert]: { startedAt: '2099-01-01T00:00:00.000Z' } }, items: [] }), 0)
  assert.deepEqual(await codes(0), ['conversion-unfinished'])
  assert.deepEqual((await findings(readerOf(area), 'aliases')).map((item) => [item.code, item.severity]), [['target-missing', 'info']])
  // The real importer at work: not one of its moments looks like a fault.
  const other = space(context)
  for (let index = 0; index < 60; index += 1) { other.put(`O${index % 5}/N${index}.md`, `# N${index}\n`); if (index % 5 === 0) other.put(`O${index % 5}/N${index}.pdf`, pdfBytes(index, 20_000)) }
  other.put('Schon.fanote', await archive({}))
  const importer = spawn(process.execPath, ['-e', `
    const { createImporter } = require(${JSON.stringify(require.resolve('../fanote-import.cjs'))})
    createImporter({ appVersion: 'test', deviceName: 'Testgerät', settleMs: 0 }).run(process.argv[1], { exclude: [] }).catch((error) => { console.error(error); process.exit(1) })
  `, other.vault], { stdio: ['ignore', 'ignore', 'inherit'] })
  let end = null
  importer.on('close', (code) => { end = code })
  const seen = new Set()
  let rounds = 0
  while (end === null) {
    for (const item of (await named(readerOf(other), 'vault_audit', { checks: ['damaged', 'leftovers', 'aliases', 'same-stem', 'ink'] })).data.findings) if (['high', 'medium'].includes(item.severity)) seen.add(`${item.code} ${item.note ?? ''}`)
    rounds += 1
    await new Promise((next) => setImmediate(next))
  }
  assert.equal(end, 0)
  assert.deepEqual([...seen], [], `${rounds} rounds`)
  assert.ok(rounds > 1)
})

test('names in a circle, empty notes, long notes, deep folders, times to come, more behind the end of a PDF', { timeout: 40_000 }, async (context) => {
  const circle = space(context)
  circle.put('R.story/story.json', '{}'); circle.put('S.story/story.json', '{}')
  circle.put('.fanotes/fanote-aliases.json', JSON.stringify({ v: 1, aliases: { 'R.story': 'S.story', 'S.story': 'R.story' } }))
  for (const tool of ['vault_list', 'audit', 'overview', 'vault_audit', 'log_search']) assert.equal((await readerOf(circle).run(tool, {})).ok, true, tool)
  assert.deepEqual((await named(readerOf(circle), 'vault_list', { sort: 'path' })).data.notes.map((item) => item.note), ['R.story', 'S.story'])

  const area = space(context)
  area.put('N1.fanote', await archive({ text: '' })); area.put('N2.fanote', await archive({ text: '' }))
  area.put('G1.fanote', await archive({ text: 'gleich' })); area.put('G2.fanote', await archive({ text: 'gleich' }))
  assert.deepEqual((await findings(readerOf(area), 'duplicate')).map((item) => item.notes.sort()), [['G1.fanote', 'G2.fanote']])

  area.put('Lang.md', `${'wort '.repeat(210_000)} ganzhinten`)
  const reader = readerOf(area)
  const [none, some] = [await reader.run('vault_search', { query: 'ganzhinten', names: true }), await reader.run('vault_search', { query: 'kommtnichtvor', names: true })]
  assert.deepEqual([none.complete, none.data.matches.length, none.data.longerNotes, none.data.searchedToCharacter], [false, 0, 1, 1_000_000])
  // It does not say that there is something behind.
  assert.deepEqual(none.data, some.data)
  fs.rmSync(path.join(area.vault, 'Lang.md'))
  assert.equal((await readerOf(area).run('vault_search', { query: 'kommtnichtvor', names: true })).complete, true)

  // As deep as the app shows them all is well; what is deeper has its own word and does not cost the others their answer.
  const at = (depth) => `${Array.from({ length: depth }, () => 't').join('/')}/N.md`
  area.put(at(70), 'x')
  const well = await readerOf(area).run('vault_audit', { checks: ['names'] })
  assert.deepEqual([well.complete, well.data.findings.length], [true, 0])
  area.put(at(90), 'x')
  const deep = await readerOf(area).run('vault_audit', { checks: ['names'] })
  assert.deepEqual([deep.complete, deep.data.findings.map((item) => item.code), deep.data.hint], [true, ['too-deep'], undefined])

  // A clock ahead, or a network drive with its own: what was read stays good once it stood still for a while.
  let clock = 0
  context.mock.method(performance, 'now', () => clock)
  for (const ahead of [0, 5 * 60_000, 400 * DAY]) {
    const info = { size: 1, mtimeMs: Date.now() + ahead, ctimeMs: ahead, ino: ahead }
    const first = versionOf(info)
    assert.notEqual(versionOf(info), first, `${ahead} just seen`)
    clock += 2000
    assert.notEqual(versionOf(info), versionOf(info), `${ahead} two seconds later`)
    clock += 2000
    assert.equal(versionOf(info), versionOf(info), `${ahead} four seconds later`)
  }
  context.mock.restoreAll()

  // The same rule as the importer, which leaves such a PDF as it is.
  const pdf = space(context)
  const { pdfProblem } = require('../fanote-import.cjs')
  const cases = { 'gut.pdf': [pdfBytes(5), null], 'kurzer Anhang.pdf': [Buffer.concat([pdfBytes(6), Buffer.alloc(1500)]), null], 'Anhang.pdf': [Buffer.concat([pdfBytes(7), Buffer.alloc(3000)]), 'pdf-more-after-end'], 'ab.pdf': [pdfBytes(8, 9000).subarray(0, 5000), 'pdf-incomplete'], 'web ab.pdf': [Buffer.concat([Buffer.from('%PDF-1.5\n1 0 obj <</Linearized 1/L 90000>>\n%%EOF\n'), Buffer.alloc(9000, 1)]), 'pdf-incomplete'], 'web.pdf': [Buffer.concat([Buffer.from('%PDF-1.5\n1 0 obj <</Linearized 1/L 5009>>\n%%EOF\n'), Buffer.alloc(4955, 1), Buffer.from('%%EOF\n'), Buffer.alloc(3000)]), 'pdf-more-after-end'], 'web im Bild.pdf': [Buffer.concat([Buffer.from('%PDF-1.5\n1 0 obj <</Linearized 1/L 9000>>\n%%EOF\n'), Buffer.alloc(12_000, 1)]), 'pdf-incomplete'], 'Zusatz ab.pdf': [Buffer.concat([pdfBytes(9), Buffer.from('\n12 0 obj\n<</Type/Annot>>\nstream\n'), Buffer.alloc(3000, 1)]), 'pdf-incomplete'], 'Zusatz ganz.pdf': [Buffer.concat([pdfBytes(9), Buffer.from('\n12 0 obj\n<<>>\nendobj\nstartxref\n9\n%%EOF\n'), Buffer.alloc(3000)]), 'pdf-more-after-end'], 'null.pdf': [Buffer.alloc(5000), 'pdf-incomplete'], 'kein.pdf': [Buffer.from('Hallo'), 'pdf-damaged'] }
  for (const [name, [bytes]] of Object.entries(cases)) { pdf.put(name, bytes); pdf.put(`${name.slice(0, -4)}-archiv.fanote`, await archive({ kind: 'pdf', pdf: bytes })) }
  const problems = (await named(readerOf(pdf), 'check_integrity', {})).data.problems
  for (const [name, [bytes, code]] of Object.entries(cases)) {
    const found = (note) => problems.filter((item) => item.note === note).map((item) => [item.code, item.severity])
    const expected = code ? [[code, code === 'pdf-more-after-end' ? 'low' : 'high']] : []
    assert.deepEqual([found(name), found(`${name.slice(0, -4)}-archiv.fanote`)], [expected, expected], name)
    assert.equal(pdfProblem(bytes) !== null, code !== null, `${name}: the importer`)
  }
})

test('what could not be judged stands under notChecked, never under ok', { timeout: 30_000 }, async (context) => {
  const area = space(context)
  area.put('A.md', '# A\n[[B]]\n')
  area.put('B.md', '# B\n[[A]]\n')
  syncState(area, ['A.md', 'B.md'])
  const why = async () => {
    const { data } = await readerOf(area).run('vault_audit', {})
    const { data: whole } = await readerOf(area).run('audit', { depth: 'full' })
    const silent = data.notChecked.filter((item) => item.why === 'part-not-seen').map((item) => item.check)
    for (const id of silent) assert.equal(whole.ok.includes(`vault: ${id}`), false, id)
    assert.deepEqual(whole.notChecked.filter((item) => item.why === 'part-not-seen' && item.area !== 'vault: integrity').map((item) => item.area.slice(7)).sort(), silent.filter((id) => id !== 'orphans').sort())
    return { silent: silent.sort(), found: data.findings.map((item) => `${item.check}:${item.code}`), whole }
  }
  const all = Object.keys(CHECKS)
  const sound = await why()
  assert.deepEqual([sound.silent, sound.whole.ok.filter((item) => item.startsWith('vault: ')).length], [[], all.length], 'everything seen, orphans left out, integrity added')

  // A folder nobody can look into: nothing of the whole vault can be said, but that the folder is away.
  fs.mkdirSync(path.join(area.vault, 'Weg'))
  area.own('folder-locations.json', JSON.stringify({ version: 1, vaults: { [area.vault]: { Weg: [path.join(area.base, 'usb-nicht-da')] } } }))
  const away = await why()
  assert.deepEqual(away.silent, all.filter((id) => id !== 'linked-folders').sort())
  assert.deepEqual(away.whole.ok.filter((item) => item.startsWith('vault')), [])
  assert.deepEqual(away.whole.findings.filter((item) => item.area.startsWith('vault')).map((item) => item.codes), [{ offline: 1 }])
  for (const [tool, args] of [['vault_overview', {}], ['vault_list', {}], ['vault_search', { query: 'A', names: true }], ['check_integrity', {}]]) {
    const { data } = await readerOf(area).run(tool, args)
    assert.deepEqual(data.notChecked, [{ check: 'vault', why: 'part-not-seen' }], tool)
  }
  fs.rmSync(path.join(area.profile, 'folder-locations.json'))
  assert.equal((await readerOf(area).run('vault_overview', {})).data.notChecked, undefined)

  // One damaged archive: the checks that would have to know what is in it.
  area.put('C.fanote', Buffer.concat([(await archive({ text: '# C\n' })).subarray(0, 60), Buffer.alloc(200)]))
  area.put('A.md', '# A\n[[B]] [[C]] [[C.md]]\n')
  const one = await why()
  assert.deepEqual(one.silent, ['duplicate', 'empty', 'links', 'loose-files', 'orphans', 'placeholder-preview'])
  assert.deepEqual(one.found.filter((item) => !item.startsWith('damaged:') && !item.startsWith('sync-gap:')), ['loose-files:old-format', 'loose-files:old-format'], 'and nothing is said of a link to it')
  fs.rmSync(path.join(area.vault, 'C.fanote'))

  // Records that cannot be read: who renamed a note, and where an old name leads.
  area.put('A (2).md', '# anders\n[[Alter Name]]\n')
  area.put('.fanotes/fanote-migration.json', '{')
  area.put('.fanotes/fanote-aliases.json', '{')
  const records = await why()
  assert.ok(['leftovers', 'links', 'renamed'].every((id) => records.silent.includes(id)), records.silent.join())
  assert.deepEqual(records.found.filter((item) => /^(?:renamed|links):/u.test(item)), [])

  // Nothing recorded is not the same as no errors, and no sync not the same as in step.
  const empty = space(context)
  const { data: bare } = await readerOf(empty).run('audit', {})
  assert.deepEqual(bare.notChecked.filter((item) => ['errors', 'performance', 'sync', 'vault: sync-gap'].includes(item.area)).map((item) => [item.area, item.why]), [['errors', 'journal-empty'], ['performance', 'no-figures'], ['sync', 'never-synced-here'], ['vault: sync-gap', 'no-sync-record']])
  assert.deepEqual(bare.ok.filter((item) => ['errors', 'performance', 'sync', 'vault: sync-gap'].includes(item)), [])
  area.config({ syncVaultEnabled: false })
  assert.ok((await readerOf(area).run('vault_audit', { checks: ['sync-gap'] })).data.notChecked.some((item) => item.why === 'sync-off'))
})

// Windows looks again for a missing file (readJson): that must not take the time the notes need. Tested on every system.
for (const [label, swaps] of [['', process.platform === 'win32'], ...(process.platform === 'win32' ? [] : [[' (as on Windows)', true]])]) test(`on a slow disk every call ends in time, keeps what it read, and the next one goes on${label}`, { timeout: 60_000 }, async (context) => {
  const before = parts.swaps
  parts.swaps = swaps
  context.after(() => { parts.swaps = before })
  const area = space(context)
  const COUNT = 36
  for (let index = 0; index < COUNT; index += 1) area.put(`O${index % 3}/N${index}.fanote`, await archive({ text: `# ${index}\n[[N${(index + 1) % COUNT}]]\n` }))
  // By the clock: a sleep of 2 ms takes about 16 on Windows, and then no number of calls would be enough.
  const wait = () => { const until = performance.now() + 2; while (performance.now() < until) { /* the disk is slow */ } }
  const [openSync, open] = [fs.openSync, fsp.open]
  context.mock.method(fs, 'openSync', (...args) => { wait(); return openSync(...args) })
  context.mock.method(fsp, 'open', (...args) => { wait(); return open(...args) })
  const list = fs.readdirSync
  context.mock.method(fs, 'readdirSync', (...args) => { wait(); return list(...args) })
  const budgetMs = 60
  for (const [tool, args] of [['vault_audit', { checks: ['duplicate'] }], ['vault_audit', { checks: ['empty', 'placeholder-preview'] }], ['vault_overview', {}], ['vault_list', { kind: 'markdown' }], ['vault_audit', { checks: ['links'] }], ['audit', {}]]) {
    const reader = readerOf(area)
    let answer
    let rounds = 0
    let longest = 0
    do {
      const from = performance.now()
      answer = await reader.run(tool, args, { budgetMs })
      longest = Math.max(longest, performance.now() - from)
      rounds += 1
      const said = JSON.stringify(answer.data)
      assert.equal(/"(?:damaged|unused|missing|unknown)"/u.test(said), false, `${tool} ${JSON.stringify(args)}: ${said.slice(0, 300)}`)
    } while (!answer.complete && rounds < 60)
    assert.ok(answer.complete, `${tool} ${JSON.stringify(args)}: not complete after ${rounds} calls`)
    assert.ok(rounds > 1, `${tool}: once was enough, so nothing was tested`)
    assert.ok(longest < budgetMs + 1500, `${tool}: ${Math.round(longest)} ms`)
    if (tool === 'vault_overview') assert.deepEqual(answer.data.kinds, { markdown: COUNT })
  }
  // The list of files alone takes longer than a call.
  const lstat = fs.lstatSync
  context.mock.method(fs, 'lstatSync', (...args) => { if (/fanote$/u.test(String(args[0]))) wait(); return lstat(...args) })
  const reader = readerOf(area)
  const seen = []
  for (let round = 0; round < 80; round += 1) { const { data, complete } = await reader.run('vault_overview', {}, { budgetMs: 40 }); seen.push(data.notes); if (complete) break; assert.match(data.hint, /goes further/u) }
  assert.equal(seen.at(-1), COUNT)
  assert.ok(seen.length > 2 && seen.every((value, index) => !index || value >= seen[index - 1]), seen.join())
})

// ---------------------------------------------------------------- the end of a call

const rpc = (id, name = 'vault_audit', args = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
/** An MCP session in this process: `say(message)`, `replies`, `ended`. */
const session = (options) => {
  const [input, output] = [new PassThrough(), new PassThrough()]
  const replies = []
  let rest = ''
  output.on('data', (part) => { rest += part; const lines = rest.split('\n'); rest = lines.pop(); for (const line of lines) replies.push(JSON.parse(line)) })
  const ended = runCli(['mcp'], { input, output, ...options })
  return { input, output, replies, ended, say: (message) => input.write(`${JSON.stringify(message)}\n`) }
}
const answerOf = (reply) => JSON.parse(reply.result.content[0].text)
const until = async (test_, ms = 5000) => { const from = Date.now(); while (!test_()) { if (Date.now() - from > ms) throw new Error('It did not happen.'); await new Promise((done) => setTimeout(done, 5)) } return Date.now() - from }
/** Calls that never end by themselves. */
const endless = () => {
  const open = new Set()
  return { open, close: async () => {}, call: (name, args, { signal } = {}) => new Promise((done) => { const item = {}; open.add(item); signal?.addEventListener('abort', () => { open.delete(item); done(failure(signal.reason)) }, { once: true }) }) }
}

test('taking the access away ends calls that wait or run, and nothing they found goes out', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  let state = { ok: true }
  const { say, input, replies, ended } = session({ access: async () => state, userData: area.profile, runner: endless(), watchMs: 20 })
  for (let id = 1; id <= 5; id += 1) say(rpc(id))
  await new Promise((done) => setTimeout(done, 100))
  assert.equal(replies.length, 0)
  state = { code: 'stopped-by-owner' }
  await until(() => replies.length === 5)
  assert.ok(replies.every((item) => answerOf(item).error.code === 'stopped-by-owner'))
  input.end()
  assert.equal(await ended, 0)
  // Taken away while the last bytes of an answer are made: it stays here.
  let asked = 0
  const late = session({ access: async () => ((asked += 1) === 1 ? { ok: true } : { code: 'expired' }), userData: area.profile, runner: { call: async () => ({ ok: true, data: 'gefunden' }), close: async () => {} } })
  late.say(rpc(1))
  await until(() => late.replies.length === 1)
  assert.deepEqual([answerOf(late.replies[0]).error.code, JSON.stringify(late.replies).includes('gefunden')], ['expired', false])
  late.input.end(); await late.ended
  // Whatever the other side says instead of a yes.
  for (const odd of [{ code: 'no-such-code' }, { code: '__proto__' }, { code: 5 }, 'yes', null]) {
    const one = session({ access: async () => odd, userData: area.profile })
    one.say(rpc(9, 'overview'))
    one.input.end()
    assert.equal(await one.ended, 0)
    assert.deepEqual([one.replies[0].id, answerOf(one.replies[0]).error.code], [9, 'audit-off'])
  }
})

test('cancel ends the one call and no other; a mistake inside keeps the number of the request', { timeout: 20_000 }, async (context) => {
  const area = space(context)
  const runner = endless()
  const { say, input, replies, ended } = session({ access: async () => ({ ok: true }), userData: area.profile, runner, lastMs: 50 })
  for (const id of [1, 'zwei', 3]) say(rpc(id))
  await until(() => runner.open.size === 3)
  say({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'zwei' } })
  for (const odd of [{ requestId: 77 }, {}, undefined, { requestId: null }]) say({ jsonrpc: '2.0', method: 'notifications/cancelled', params: odd })
  await until(() => runner.open.size === 2)
  say({ jsonrpc: '2.0', id: 4, method: 'ping' })
  say(rpc(1))
  await until(() => replies.length === 2)
  assert.deepEqual(replies.map((item) => [item.id, item.error?.code]), [[4, undefined], [1, -32600]])
  input.end()
  await ended
  assert.equal(replies.some((item) => item.id === 'zwei'), false)
  const server = createMcpServer({ call: async () => { throw new Error('geheim') } })
  assert.deepEqual(await server.handle(rpc(8)), { jsonrpc: '2.0', id: 8, error: { code: -32603, message: 'Internal error.' } })
})

test('the worker stops a cancelled call soon, goes on with the next, and keeps what it read', { timeout: 60_000 }, async (context) => {
  const area = space(context)
  for (let index = 0; index < 1500; index += 1) area.put(`N${index}.md`, `# ${index}\n${'[[N1]] Text '.repeat(200)}`)
  const runner = createRunner({ userData: area.profile })
  context.after(() => runner.close())
  assert.equal((await runner.call('overview', {})).ok, true)
  const [first, second] = [new AbortController(), new AbortController()]
  const running = runner.call('vault_audit', { checks: ['links'] }, { signal: first.signal })
  const waiting = runner.call('vault_audit', { checks: ['links'] }, { signal: second.signal })
  const other = runner.call('overview', {})
  await new Promise((done) => setTimeout(done, 40))
  const from = performance.now()
  second.abort('cancelled')
  assert.equal((await waiting).error.code, 'cancelled')
  first.abort('stopped-by-owner')
  assert.equal((await running).error.code, 'stopped-by-owner')
  assert.ok(performance.now() - from < 200, 'the one who asked hears it at once')
  assert.equal((await other).ok, true)
  assert.equal((await runner.call('overview', {}, { signal: AbortSignal.abort('expired') })).error.code, 'expired')
  assert.equal((await runner.call('vault_audit', { checks: ['links'] })).complete, true)
})

test('the process ends when the agent closes its side, also while a call runs, and with a reader that is gone', { timeout: 40_000 }, async (context) => {
  const area = space(context)
  area.put('A.md', 'x')
  for (const way of ['end', 'close', 'output']) {
    const one = session({ access: async () => ({ ok: true }), userData: area.profile, runner: endless(), lastMs: 60 })
    one.say(rpc(1))
    await new Promise((done) => setTimeout(done, 30))
    const from = Date.now()
    if (way === 'end') one.input.end()
    else if (way === 'close') one.input.destroy()
    else one.output.destroy(Object.assign(new Error('EPIPE'), { code: 'EPIPE' }))
    assert.equal(await one.ended, 0, way)
    assert.ok(Date.now() - from < 3000, way)
  }
  // A short question gets its answer although the agent has closed its side already.
  const quick = session({ access: async () => ({ ok: true }), userData: area.profile })
  quick.say(rpc(1, 'overview')); quick.input.end()
  await quick.ended
  assert.equal(answerOf(quick.replies[0]).ok, true)
  // The real program: help into a closed pipe, and an agent that dies with its pipe open.
  const script = path.join(__dirname, 'fanotes-audit.cjs')
  const ends = (child) => new Promise((done) => { let err = ''; child.stderr.on('data', (part) => { err += part }); child.on('close', (code, signal) => done([code, signal, err])) })
  const help = spawn(process.execPath, [script, 'help'], { stdio: ['ignore', 'pipe', 'pipe'] })
  help.stdout.destroy()
  assert.deepEqual(await ends(help), [0, null, ''])
  const mcp = spawn(process.execPath, [script, 'mcp'], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, XDG_CONFIG_HOME: area.base, HOME: area.base } })
  mcp.stdin.write(`${JSON.stringify(rpc(1))}\n`)
  await new Promise((done) => mcp.stdout.once('data', done))
  mcp.stdout.destroy(); mcp.stdin.destroy()
  assert.deepEqual(await ends(mcp), [0, null, ''])
})

test('a large file is read in parts with a pause, whole and of one version, and the app can save meanwhile', { timeout: 60_000 }, async (context) => {
  const area = space(context)
  const MB = 1024 * 1024
  const SIZE = 24 * MB
  const file = area.put('Groß.pdf', Buffer.alloc(SIZE, 1))
  const place = rootOf(area.vault).at('Groß.pdf')
  const before = parts.apart
  context.after(() => { parts.apart = before })
  parts.apart = true
  let longest = 0
  let opened = 0
  const [openSync, closeSync] = [fs.openSync, fs.closeSync]
  context.mock.method(fs, 'openSync', (...args) => { opened = performance.now(); return openSync(...args) })
  context.mock.method(fs, 'closeSync', (fd) => { longest = Math.max(longest, performance.now() - opened); return closeSync(fd) })
  const hash = sha(readBytes(place, SIZE).bytes)
  assert.equal(hash, sha(Buffer.alloc(SIZE, 1)))
  context.mock.restoreAll()
  // The app's own way to put a new version in its place: on Windows it gives up after about 2.3 seconds.
  const writer = spawn(process.execPath, ['-e', `
    const { renameWithRetry } = require(${JSON.stringify(require.resolve('../fs-retry.cjs'))})
    const fs = require('node:fs')
    const [file] = process.argv.slice(1)
    ;(async () => {
      let longest = 0
      for (let round = 2; round < 14; round += 1) {
        fs.writeFileSync(file + '.neu', Buffer.alloc(${SIZE}, round))
        const from = Date.now()
        await renameWithRetry(file + '.neu', file)
        longest = Math.max(longest, Date.now() - from)
        await new Promise((done) => setTimeout(done, 60))
      }
      process.stdout.write('longest ' + longest)
    })().catch((error) => { process.stdout.write('FAILED ' + error.code); process.exitCode = 1 })
  `, file], { stdio: ['ignore', 'pipe', 'inherit'] })
  let said = ''
  writer.stdout.on('data', (part) => { said += part })
  let end = false
  const gone = new Promise((done) => writer.on('close', () => { end = true; done() }))
  let whole = 0
  let changing = 0
  while (!end) {
    try { const { bytes } = readBytes(place, SIZE); assert.ok(bytes.length === SIZE && bytes.every((value) => value === bytes[0]), 'a mixture'); whole += 1 } catch (error) { if (error.name === 'AssertionError') throw error; assert.ok(['changing', 'ENOENT', 'EPERM', 'EBUSY', 'EACCES'].includes(error.code), error.code); changing += 1 }
    await new Promise((done) => setImmediate(done))
  }
  await gone
  assert.match(said, /^longest \d+$/u)
  context.diagnostic(`open for ${Math.round(longest)} ms at most; ${said} ms for a rename; ${whole} times read whole, ${changing} times it was replaced meanwhile`)
})
