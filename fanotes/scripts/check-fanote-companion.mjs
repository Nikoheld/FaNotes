// The handwriting of a typed note in a `.fanote` (docs/FANOTE_FORMAT.md 11.6): `X.famd` is found in `X.fanote`, never
// stands for the whole note, and a loose `X.famd` an earlier version wrote beside the archive goes into it. Nothing is
// lost: what cannot be united stays as a visible conflict copy; a kill at every point ends like an uninterrupted run.
// Synthetic data in temp directories only. The same in the real app: check-fanote-typed-ink-app.mjs.
// Run: node scripts/check-fanote-companion.mjs
// Child mode (internal): node scripts/check-fanote-companion.mjs --child <vault> <faultJson>
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { createRequire } from 'node:module'
import { availableParallelism, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { armFault, fakePdf, noise, sha, snapshot, T0, utf8, walkFiles, write } from './lib/old-format-vault.mjs'

const require = createRequire(import.meta.url)
const { createImporter } = require('../electron/fanote-import.cjs')
const { createConverter } = require('../electron/fanote-convert.cjs')
const { FanoteVault } = require('../electron/fanote-mount.cjs')
const { createVault } = require('../electron/local-mcp-vault.cjs')
const famd = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
const { core } = store
const NOW = T0 + 86_400_000
const importAll = (root, extra = {}, options = {}) => createImporter({ appVersion: 'test', deviceName: 'Testgerät', now: () => NOW, settleMs: 0, ...extra }).run(root, { exclude: [], ...options })

if (process.argv[2] === '--child') {
  armFault(JSON.parse(process.argv[4]))
  await importAll(process.argv[3])
  process.exit(0)
}

const results = []
const test = async (name, body) => { try { await body(); results.push(['PASS', name]) } catch (error) { results.push(['FAIL', name, error]) } }
const scratch = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanote-companion-'))
let counter = 0
const at = (root, relative) => path.join(root, ...relative.split('/'))
const EARLY = '2026-02-01T10:00:00.000Z'
const LATE = '2026-02-02T10:00:00.000Z'
const TEXT = '# Bio\n\nZellen\n\n<!-- fanotes-ink:ink-bio -->\n'
const placeOf = (id) => (id.codePointAt(0) - 90) / 50
const stroke = (id) => ({ id, tool: 'pen', color: '#111111', width: 2, points: [{ x: 0.1, y: placeOf(id), pressure: 0.5, t: 1000 * placeOf(id) }, { x: 0.3, y: 0.1 + placeOf(id), pressure: 0.5, t: 1000 * placeOf(id) + 90 }] })
const box = (id, text, updatedAt = 1000) => ({ id, page: 0, x: 0.1, y: 0.1, width: 0.3, height: 0.1, text, updatedAt })
const handwriting = (strokes, updatedAt, { text = TEXT, inkId = 'ink-bio', ...payload } = {}) => utf8(famd.serializeFamd(text, { updatedAt, ink: strokes ? { id: inkId, updatedAt, strokes: strokes.map(stroke) } : null, ...payload }, 'v2'))
const archive = async (entries, { kind = 'markdown', legacyExtension } = {}) => Buffer.from((await core.writeFanote({
  kind, title: 'Bio', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-05T00:00:00.000Z', generator: { app: 'FaNotes', version: 'x', platform: 'linux' },
  entries: new Map([...Object.entries(entries), ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE }, ...(legacyExtension ? { legacyExtension } : {}),
})).bytes)
const vaultOf = async (files) => {
  const root = path.join(scratch, `vault-${counter += 1}`)
  await fsp.mkdir(root, { recursive: true })
  for (const [relative, data] of Object.entries(files)) await write(root, relative, data, 3)
  return root
}
/** The archive `X.fanote` of a typed note with `held` in it, and a loose `X.famd`. */
const typed = async (held, loose, more = {}) => vaultOf({ 'Fach/Bio.fanote': await archive({ 'note.md': utf8(TEXT), ...(held ? { 'note.famd': held } : {}) }), ...(loose ? { 'Fach/Bio.famd': loose } : {}), ...more })
const opened = async (root, relative) => {
  const { archive: file } = await store.readFanoteFile(at(root, relative))
  const entries = await file.readAll()
  const text = (name) => (entries.has(name) ? Buffer.from(entries.get(name)).toString('utf8') : null)
  const payload = entries.has('note.famd') ? famd.parseFamd(text('note.famd')).payload : null
  return { kind: file.kind, names: [...entries.keys()].sort(), text: text('note.md'), strokes: (payload?.ink?.strokes ?? []).map((item) => item.id), boxes: (payload?.textFields ?? []).map((item) => item.text).sort(), payload }
}
const visible = (root) => walkFiles(root, '', (file) => file.startsWith('.'))
const conflictsOf = async (root) => (await visible(root)).filter((file) => file.includes('(Konflikt alte Datei '))

// The rule ----------------------------------------------------------------------------------------------------------------

const mountOf = async (root) => {
  const vault = new FanoteVault({ userDataDir: path.join(scratch, `user-${counter += 1}`), appVersion: 'test', deviceName: () => 'Testgerät', timings: { tickMs: 1_000_000 } })
  const resolve = async (relative) => { const target = at(root, relative); if (!(await fsp.lstat(target)).isFile()) throw new Error('no file'); return { root, target, relativePath: relative } }
  return { vault, find: (logical) => vault.resolve(logical, resolve), whole: (logical) => vault.archiveFor(logical, resolve) }
}

await test('the handwriting of a typed note is found in its archive, also of a .markdown note and before there is any', async () => {
  const ink = handwriting(['a'], EARLY)
  const root = await vaultOf({
    'Mit.fanote': await archive({ 'note.md': utf8(TEXT), 'note.famd': ink }), 'Ohne.fanote': await archive({ 'note.md': utf8(TEXT) }),
    'Alt.fanote': await archive({ 'note.md': utf8(TEXT), 'note.famd': ink }, { legacyExtension: '.markdown' }),
    'Hand.fanote': await archive({ 'note.famd': ink }, { kind: 'famd' }), 'Blatt.fanote': await archive({ 'document.pdf': fakePdf(400, 1), 'note.famd': ink }, { kind: 'pdf' }),
  })
  const mount = await mountOf(root)
  try {
    for (const [logical, note] of [['Mit.famd', 'Mit.md'], ['Alt.famd', 'Alt.markdown'], ['Hand.famd', 'Hand.famd'], ['Blatt.famd', 'Blatt.pdf']]) {
      const found = await mount.find(logical)
      assert.equal(found?.entry, 'note.famd', logical)
      assert.equal(found.logicalNote, note)
      assert.deepEqual(await fsp.readFile(found.target), ink, logical)
    }
    const none = await mount.find('Ohne.famd')
    assert.equal(none?.entry, 'note.famd')
    await assert.rejects(fsp.lstat(none.target), { code: 'ENOENT' })
    assert.equal(await mount.find('Alt.md'), null, 'the text keeps its extension')
    assert.equal(await mount.find('Fehlt.famd'), null)
  } finally { mount.vault.stop() }
})

await test('a rename, move or delete of the handwriting of a note never means its whole archive', async () => {
  const ink = handwriting(['a'], EARLY)
  const root = await vaultOf({
    'Mit.fanote': await archive({ 'note.md': utf8(TEXT), 'note.famd': ink }), 'Hand.fanote': await archive({ 'note.famd': ink }, { kind: 'famd' }),
    'Blatt.fanote': await archive({ 'document.pdf': fakePdf(400, 1), 'note.famd': ink }, { kind: 'pdf' }),
  })
  const mount = await mountOf(root)
  try {
    assert.equal(await mount.whole('Mit.famd'), null)
    assert.equal(await mount.whole('Blatt.famd'), null)
    assert.equal(await mount.whole('.fanotes/pdf-side/Blatt.pdf.famd'), null)
    assert.equal((await mount.whole('Mit.md'))?.kind, 'markdown')
    assert.equal((await mount.whole('Blatt.pdf'))?.kind, 'pdf')
    assert.equal((await mount.whole('Hand.famd'))?.kind, 'famd')
  } finally { mount.vault.stop() }
})

await test('a loose note of the same name does not get the handwriting of the archive it hides', async () => {
  const root = await vaultOf({ 'Bio.fanote': await archive({ 'note.md': utf8(TEXT), 'note.famd': handwriting(['a'], EARLY) }), 'Bio.md': utf8('# Andere\n') })
  const mount = await mountOf(root)
  try { assert.equal(await mount.find('Bio.famd'), null) } finally { mount.vault.stop() }
})

await test('the AI access reads the handwriting of a typed note from its archive', async () => {
  const root = await vaultOf({ 'Mit.fanote': await archive({ 'note.md': utf8(TEXT), 'note.famd': handwriting(['a'], EARLY) }) })
  const local = createVault({ root })
  assert.match(JSON.stringify(await local.noteContent('Mit.famd')), /Zellen/u)
  await write(root, 'Mit.md', utf8('# Andere\n'))
  await assert.rejects(local.noteContent('Mit.famd'), /not found/u)
})

// The repair --------------------------------------------------------------------------------------------------------------

await test('an archive without handwriting gets the loose one, with its pictures; the loose file is in the backup', async () => {
  const id = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
  const text = `${TEXT}\n<!-- fanotes-worksheet:${id} -->\n`
  const loose = handwriting(['a', 'b'], EARLY, { text, textFields: [box('one', 'Kasten')] })
  const root = await vaultOf({
    'Fach/Bio.fanote': await archive({ 'note.md': utf8(text) }), 'Fach/Bio.famd': loose,
    [`.fanotes/worksheets/${id}.json`]: utf8('{}'), [`.fanotes/worksheets/${id}.png`]: noise(300, 1), '.fanotes/assets/ink-bio.json': utf8('{"strokes":[]}'),
  })
  const result = await importAll(root)
  assert.deepEqual(await visible(root), ['Fach/Bio.fanote'])
  const note = await opened(root, 'Fach/Bio.fanote')
  assert.deepEqual([note.kind, note.text, note.strokes, note.boxes], ['markdown', text, ['a', 'b'], ['Kasten']])
  assert.deepEqual(note.names, ['assets/ink-bio.json', 'note.famd', 'note.md', `pictures/${id}.json`, `pictures/${id}.png`, 'preview.pdf'])
  assert.ok(result.removedPaths.includes('Fach/Bio.famd'), 'the sync hears that the loose file went')
  assert.deepEqual([result.left, result.renamed, result.reread, result.conflicts], [[], [], ['Fach/Bio.fanote'], 0])
  assert.deepEqual(await fsp.readFile(at(root, `${result.backup}/Fach/Bio.famd`)), loose)
  const before = await snapshot(root, () => false)
  const again = await importAll(root)
  assert.deepEqual([again.imported, again.duplicates, again.backup], [0, 0, null])
  assert.deepEqual(await snapshot(root, () => false), before, 'a second run changes nothing')
})

await test('the same for a .markdown note', async () => {
  const root = await vaultOf({ 'Bio.fanote': await archive({ 'note.md': utf8(TEXT) }, { legacyExtension: '.markdown' }), 'Bio.famd': handwriting(['a'], EARLY) })
  await importAll(root)
  assert.deepEqual(await visible(root), ['Bio.fanote'])
  assert.deepEqual((await opened(root, 'Bio.fanote')).strokes, ['a'])
  assert.equal((await store.readFanoteFile(at(root, 'Bio.fanote'))).archive.manifest.legacyExtension, '.markdown')
})

await test('the same handwriting in both: only the loose file goes, the archive is not written', async () => {
  const root = await typed(handwriting(['a'], EARLY), handwriting(['a'], LATE, { pageStats: { pages: { 1: { seconds: 4 } } } }))
  const before = await snapshot(root)
  await importAll(root)
  assert.deepEqual(await visible(root), ['Fach/Bio.fanote'])
  assert.equal((await snapshot(root))['Fach/Bio.fanote'], before['Fach/Bio.fanote'])
})

await test('drawn on from what the archive has: one note, with the text boxes of both', async () => {
  const root = await typed(
    handwriting(['a'], EARLY, { textFields: [box('one', 'Archiv'), box('gone', 'Gelöscht', 1000)] }),
    handwriting(['a', 'b'], LATE, { textFields: [box('two', 'Lose')], textFieldTombstones: [{ id: 'gone', deletedAt: 2000 }] }),
  )
  await importAll(root)
  assert.deepEqual(await visible(root), ['Fach/Bio.fanote'])
  const note = await opened(root, 'Fach/Bio.fanote')
  assert.deepEqual([note.strokes, note.boxes], [['a', 'b'], ['Archiv', 'Lose']])
})

await test('the tablet drew on in the archive: its strokes stay and the older loose file goes', async () => {
  const root = await typed(handwriting(['a', 'b'], LATE), handwriting(['a'], EARLY, { textFields: [box('two', 'Lose')] }))
  await importAll(root)
  assert.deepEqual(await visible(root), ['Fach/Bio.fanote'])
  const note = await opened(root, 'Fach/Bio.fanote')
  assert.deepEqual([note.strokes, note.boxes], [['a', 'b'], ['Lose']])
})

await test('each case of the list for desktop and tablet: once, with the same loose file again, and on a second device', async () => {
  const { markdown, cases } = JSON.parse(await fsp.readFile(new URL('./fixtures/fanote-companion-cases.json', import.meta.url), 'utf8'))
  const failed = []
  for (const { name, held, loose, looseText = markdown, expect } of cases) {
    try {
      const looseFile = utf8(famd.serializeFamd(looseText, loose, 'v2'))
      const start = async () => vaultOf({ 'Bio.fanote': await archive({ 'note.md': utf8(markdown), 'note.famd': utf8(famd.serializeFamd(markdown, held, 'v1')) }), 'Bio.famd': looseFile })
      const read = async (root, file) => {
        const { payload, text, boxes } = await opened(root, file)
        return { text, boxes, strokes: (payload.ink?.strokes ?? []).map((item) => Math.round(item.points[0].t / 1000)), ink: payload.ink }
      }
      const root = await start()
      const before = await snapshot(root)
      await importAll(root)
      const note = await read(root, 'Bio.fanote')
      const copies = await conflictsOf(root)
      assert.deepEqual([note.text, note.strokes, note.boxes, copies.length], [markdown, expect.strokes, expect.boxes, expect.copy ? 1 : 0])
      assert.equal((await visible(root)).length, 1 + copies.length, 'the loose file went')
      if (expect.unchanged) assert.equal((await snapshot(root))['Bio.fanote'], before['Bio.fanote'], 'the archive is not written')
      if (expect.paper) assert.equal(note.ink.paperStyle, expect.paper)
      if (expect.height) assert.equal(note.ink.sourceHeight, expect.height)
      if (expect.copy) {
        const source = expect.copy === 'held' ? held : loose
        assert.deepEqual((await read(root, copies[0])).strokes, source.ink.strokes.map((item) => Math.round(item.points[0].t / 1000)), 'the copy')
      }
      // Every stroke is where it was on the paper.
      const at = (item, ink) => [item.points[0].x * (ink.sourceWidth ?? 900), item.points[0].y * (ink.sourceHeight ?? 1273)]
      const seen = [note, ...await Promise.all(copies.map((file) => read(root, file)))].flatMap(({ ink }) => (ink?.strokes ?? []).map((item) => [item, at(item, ink)]))
      for (const side of [held, loose]) for (const item of side.ink?.strokes ?? []) {
        const [x, y] = at(item, side.ink)
        assert.ok(seen.some(([other, [ox, oy]]) => other.color === item.color && other.points.length === item.points.length && Math.abs(ox - x) < 0.5 && Math.abs(oy - y) < 0.5), `stroke ${item.points[0].t / 1000} is lost or elsewhere`)
      }
      const settled = await snapshot(root)
      for (let again = 0; again < 2; again += 1) {
        await write(root, 'Bio.famd', looseFile, 3)
        await importAll(root)
        assert.deepEqual(await snapshot(root), settled, 'the same loose file again changes nothing')
      }
      const other = await start()
      await importAll(other, { deviceName: 'Tablet', now: () => NOW + 4e9 })
      assert.deepEqual(await snapshot(other), settled, 'a second device writes the same')
    } catch (error) { failed.push(`${name}: ${String(error.message).split('\n').slice(0, 14).join(' ')}`) }
  }
  assert.deepEqual(failed, [])
})

await test('an old desktop goes on writing the loose file while this one joins it: it settles, without copies', async () => {
  const root = await typed(handwriting(['a', 'b', 'c'], EARLY), null)
  // Its empty sheet, drawn on; a stroke erased there; the same file brought once more; begun anew.
  const rounds = [['k'], ['k', 'l'], ['k', 'l', 'm'], ['l', 'm'], ['l', 'm'], [], ['n']]
  const all = ['a', 'b', 'c']
  for (const [round, strokes] of rounds.entries()) {
    await write(root, 'Fach/Bio.famd', handwriting(strokes, `2026-02-${String(3 + round).padStart(2, '0')}T10:00:00.000Z`), 3)
    await importAll(root, { now: () => Date.now() + 86_400_000 })
    all.push(...strokes.filter((id) => !all.includes(id)))
    assert.deepEqual(await visible(root), ['Fach/Bio.fanote'], `round ${round + 1}`)
    assert.deepEqual((await opened(root, 'Fach/Bio.fanote')).strokes, all, `round ${round + 1}`)
  }
})

await test('a damaged or empty loose file never wins and makes no copy: it stays as it is, and the archive too', async () => {
  const whole = handwriting(['b'], LATE)
  for (const loose of [whole.subarray(0, -40), Buffer.alloc(0), Buffer.concat([whole, Buffer.from([0])])]) {
    const root = await typed(handwriting(['a'], EARLY), loose)
    const before = await snapshot(root)
    for (let run = 0; run < 3; run += 1) await importAll(root)
    assert.deepEqual(await snapshot(root), before)
  }
})

await test('two drawings that cannot be put together: the archive keeps its name, whichever is newer', async () => {
  const other = { text: `${TEXT}\nAlt\n` }
  for (const [held, loose] of [[EARLY, LATE], [LATE, EARLY]]) {
    const root = await typed(handwriting(['a'], held), handwriting(['b'], loose, other))
    const before = await snapshot(root)
    const result = await importAll(root)
    const [copy, ...others] = await conflictsOf(root)
    assert.deepEqual(others, [])
    assert.deepEqual(await visible(root), [copy, 'Fach/Bio.fanote'].sort())
    assert.equal((await snapshot(root))['Fach/Bio.fanote'], before['Fach/Bio.fanote'], 'byte for byte')
    assert.deepEqual((await opened(root, copy)).strokes, ['b'])
    assert.equal(result.conflicts, 1)
  }
})

await test('one side has all of the other: it is the note, whatever the times say', async () => {
  // Only opened later, and written with a new time: the archive has a stroke more from the tablet.
  const tablet = await typed(handwriting(['a', 'b'], EARLY, { textFields: [box('one', 'Kasten')] }), handwriting(['a'], LATE))
  const before = await snapshot(tablet)
  await importAll(tablet)
  assert.deepEqual(await visible(tablet), ['Fach/Bio.fanote'])
  assert.equal((await snapshot(tablet))['Fach/Bio.fanote'], before['Fach/Bio.fanote'])
  // The other way round: the archive was only opened later.
  const desktop = await typed(handwriting(['a'], LATE), handwriting(['a', 'b'], EARLY, { textFields: [box('one', 'Kasten')] }))
  await importAll(desktop)
  assert.deepEqual(await visible(desktop), ['Fach/Bio.fanote'])
  const note = await opened(desktop, 'Fach/Bio.fanote')
  assert.deepEqual([note.strokes, note.boxes, note.payload.updatedAt], [['a', 'b'], ['Kasten'], LATE])
  // The same file again (a second device brought it): nothing changes.
  const settled = await snapshot(desktop)
  await write(desktop, 'Fach/Bio.famd', handwriting(['a', 'b'], EARLY, { textFields: [box('one', 'Kasten')] }))
  await importAll(desktop)
  assert.deepEqual(await visible(desktop), ['Fach/Bio.fanote'])
  assert.equal((await snapshot(desktop))['Fach/Bio.fanote'], settled['Fach/Bio.fanote'])
})

await test('a text box deleted on one side stays deleted, also when the other side has more strokes and still has the box', async () => {
  const gone = { textFieldTombstones: [{ id: 'one', deletedAt: 2000 }] }
  const there = (updatedAt) => ({ textFields: [box('one', 'Kasten', updatedAt), box('two', 'Bleibt')] })
  const kept = { textFields: [box('two', 'Bleibt')], ...gone }
  for (const [deleting, having] of [[EARLY, LATE], [LATE, EARLY]]) for (const archiveDeleted of [true, false]) {
    const run = async (boxTime) => {
      const [short, long] = [handwriting(['a'], deleting, kept), handwriting(['a', 'b'], having, there(boxTime))]
      const [held, loose] = archiveDeleted ? [short, long] : [long, short]
      const root = await typed(held, loose)
      await importAll(root)
      const first = await opened(root, 'Fach/Bio.fanote')
      const settled = await snapshot(root)
      // The same loose file once more: the box does not come back by it, and nothing is written.
      await write(root, 'Fach/Bio.famd', loose)
      await importAll(root)
      assert.deepEqual(await visible(root), ['Fach/Bio.fanote'], 'one note, no conflict copy')
      assert.equal((await snapshot(root))['Fach/Bio.fanote'], settled['Fach/Bio.fanote'])
      return [first.strokes, first.boxes]
    }
    const label = `deleted ${archiveDeleted ? 'in the archive' : 'in the loose file'}, ${deleting === LATE ? 'newer' : 'older'} side`
    assert.deepEqual(await run(1000), [['a', 'b'], ['Bleibt']], label)
    assert.deepEqual(await run(3000), [['a', 'b'], ['Bleibt', 'Kasten']], `${label}, but the box was changed after that`)
  }
})

await test('the paper chosen last stays, also when the other side has more strokes; no copy for it', async () => {
  const more = (style, inInk) => handwriting(['a', 'b'], EARLY, style ? (inInk ? { ink: { id: 'ink-bio', updatedAt: EARLY, paperStyle: style, sourceWidth: 900, strokes: ['a', 'b'].map(stroke) } } : { paperStyle: style }) : {})
  const less = (style, inInk) => handwriting(['a'], LATE, inInk ? { ink: { id: 'ink-bio', updatedAt: LATE, paperStyle: style, sourceWidth: 700, strokes: [stroke('a')] } } : { paperStyle: style })
  for (const [what, older, newer] of [['the note', more(null), less('grid')], ['the note, changed', more('lines'), less('grid')], ['the drawing', more('lines', true), less('grid', true)], ['note, then drawing', more('lines'), less('grid', true)]]) {
    for (const [held, loose] of [[older, newer], [newer, older]]) {
      const root = await typed(held, loose)
      await importAll(root)
      const note = await opened(root, 'Fach/Bio.fanote')
      const payload = famd.parseFamd(Buffer.from(await (await store.readFanoteFile(at(root, 'Fach/Bio.fanote'))).archive.read('note.famd')).toString('utf8')).payload
      assert.deepEqual([note.strokes, payload.paperStyle || payload.ink.paperStyle, await conflictsOf(root)], [['a', 'b'], 'grid', []], what)
      if (what === 'the drawing') assert.equal(payload.ink.sourceWidth, 900, 'the size the strokes were drawn at goes with the strokes')
    }
  }
})

await test('a link moved since stays where the newer side has it', async () => {
  const link = (x) => ({ id: 'link-one', sourcePath: 'Fach/Bio.md', targetPath: 'A.md', page: 1, x, y: 0.2, style: 'symbol', label: 'A', aspect: 1, appearance: 'symbol' })
  const root = await typed(handwriting(['a'], EARLY, { textFields: [box('one', 'Kasten')], noteLinks: [link(0.2)] }), handwriting(['a'], LATE, { noteLinks: [link(0.6)] }))
  await importAll(root)
  assert.deepEqual(await visible(root), ['Fach/Bio.fanote'])
  const note = await opened(root, 'Fach/Bio.fanote')
  assert.deepEqual([note.boxes, note.payload.noteLinks.map((item) => item.x)], [['Kasten'], [0.6]])
})

await test('more strokes, but a box or a stroke of the other one is different: the time decides and both stay', async () => {
  const moved = famd.parseFamd(handwriting(['a', 'b'], EARLY).toString('utf8'))
  moved.payload.ink.strokes[0].points[0].x += 0.1
  const cases = [
    [handwriting(['a'], LATE, { textFields: [box('one', 'neu')] }), handwriting(['a', 'b'], EARLY, { textFields: [box('one', 'alt')] })],
    [handwriting(['a', 'c'], LATE), utf8(famd.serializeFamd(TEXT, moved.payload, 'v2'))],
  ]
  for (const [held, loose] of cases) {
    const root = await typed(held, loose)
    const before = await snapshot(root)
    await importAll(root)
    assert.equal((await snapshot(root))['Fach/Bio.fanote'], before['Fach/Bio.fanote'], 'the newer archive is the note')
    assert.deepEqual((await opened(root, (await conflictsOf(root))[0])).strokes, ['a', 'b'])
  }
})

await test('the same text box changed on both sides: both stay', async () => {
  const root = await typed(handwriting(['a'], EARLY, { textFields: [box('one', 'alt')] }), handwriting(['a'], LATE, { textFields: [box('one', 'neu')] }))
  await importAll(root)
  const [copy] = await conflictsOf(root)
  assert.deepEqual([(await opened(root, 'Fach/Bio.fanote')).boxes, (await opened(root, copy)).boxes], [['neu'], ['alt']])
})

await test('handwriting with another text and nothing that ties it to the note: its text stays visible too', async () => {
  const root = await typed(null, handwriting(['x'], LATE, { text: 'Ganz andere Notiz', inkId: 'ink-other' }))
  await importAll(root)
  const [copy] = await conflictsOf(root)
  const note = await opened(root, copy)
  assert.match(note.text, /Ganz andere Notiz/u)
  assert.deepEqual([note.strokes, (await opened(root, 'Fach/Bio.fanote')).strokes], [['x'], ['x']])
})

await test('the text was changed on another device since: still the handwriting of this note', async () => {
  const root = await typed(null, handwriting(['a'], EARLY, { text: '# Bio\n\nAlter Stand\n' }))
  await importAll(root)
  assert.deepEqual(await visible(root), ['Fach/Bio.fanote'])
  const note = await opened(root, 'Fach/Bio.fanote')
  assert.deepEqual([note.text, note.strokes], [TEXT, ['a']])
})

await test('handwriting in the archive that cannot be read is not thrown away', async () => {
  const broken = Buffer.concat([handwriting(['a'], EARLY).subarray(0, -40), utf8('xx\n')])
  const root = await typed(broken, handwriting(['b'], LATE))
  const before = await snapshot(root)
  await importAll(root)
  const copies = await conflictsOf(root)
  assert.equal(copies.length, 1)
  assert.equal((await snapshot(root))[copies[0]], before['Fach/Bio.fanote'])
  assert.deepEqual((await opened(root, 'Fach/Bio.fanote')).strokes, ['b'])
})

await test('beside a PDF or a handwriting note nothing changes: those names were always found', async () => {
  const root = await vaultOf({ 'Hand.fanote': await archive({ 'note.famd': handwriting(['a'], EARLY) }, { kind: 'famd' }), 'Hand.famd': handwriting(['a'], EARLY), 'Allein.famd': handwriting(['c'], EARLY) })
  await importAll(root)
  assert.deepEqual(await visible(root), ['Allein.fanote', 'Hand.fanote'])
  assert.equal((await opened(root, 'Allein.fanote')).kind, 'famd')
})

await test('it waits, with every file as it was: note just saved, being written, changed meanwhile, shared, damaged, of a newer version, too large, locked', async () => {
  const start = () => typed(handwriting(['a'], EARLY), handwriting(['b'], LATE))
  const stays = async (label, extra, options, reason, prepare = async () => undefined) => {
    const root = await start()
    await prepare(root)
    const before = await snapshot(root)
    const result = await importAll(root, typeof extra === 'function' ? extra(root) : extra, options)
    assert.deepEqual(result.left.map((item) => item.reason), reason ? [reason] : [], label)
    assert.deepEqual(await snapshot(root), before, label)
  }
  await stays('just saved', {}, {}, 'busy', (root) => fsp.utimes(at(root, 'Fach/Bio.fanote'), new Date(NOW), new Date(NOW)))
  await stays('being written', { isBusy: async (relative) => relative === 'Fach/Bio.md' }, {}, 'busy')
  await stays('shared', {}, { exclude: ['Fach/Bio.fanote'] }, null)
  await stays('damaged', {}, {}, 'unreadable', (root) => fsp.writeFile(at(root, 'Fach/Bio.fanote'), noise(900, 4)).then(() => fsp.utimes(at(root, 'Fach/Bio.fanote'), new Date(T0), new Date(T0))))
  await stays('too large', {}, { maxArchiveBytes: 700 }, 'too-large')
  const root = await start()
  const newer = await archive({ 'note.md': utf8(`${TEXT}neu\n`), 'note.famd': handwriting(['a'], EARLY) })
  const result = await importAll(root, { replaceArchive: async (_root, _archive, operation) => { await fsp.writeFile(at(root, 'Fach/Bio.fanote'), newer); return operation() } })
  assert.deepEqual(result.left.map((item) => item.reason), ['changed'])
  assert.deepEqual(await fsp.readFile(at(root, 'Fach/Bio.fanote')), newer, 'never over newer content')
  assert.deepEqual(await visible(root), ['Fach/Bio.famd', 'Fach/Bio.fanote'], 'no conflict copy stays behind')
})

await test('the loose file is drawn in while it is put away: it stays, and the next run takes the rest', async () => {
  const root = await typed(null, handwriting(['a'], EARLY))
  const later = handwriting(['a', 'b'], LATE)
  const result = await importAll(root, { replaceArchive: async (_root, _archive, operation) => { await operation(); await fsp.writeFile(at(root, 'Fach/Bio.famd'), later) } })
  assert.deepEqual(result.left.map((item) => item.reason), ['changed'])
  assert.deepEqual(await fsp.readFile(at(root, 'Fach/Bio.famd')), later)
  await importAll(root, { now: () => Date.now() + 86_400_000 })
  assert.deepEqual(await visible(root), ['Fach/Bio.fanote'])
  assert.deepEqual((await opened(root, 'Fach/Bio.fanote')).strokes, ['a', 'b'])
})

await test('two devices that repair the same vault write the same notes', async () => {
  for (const [held, loose] of [[null, handwriting(['a'], EARLY)], [handwriting(['a'], EARLY), handwriting(['b'], LATE)], [handwriting(['a'], LATE), handwriting(['b'], EARLY)]]) {
    const [first, second] = [await typed(held, loose), await typed(held, loose)]
    await fsp.utimes(at(second, 'Fach/Bio.famd'), new Date(T0 - 9e9), new Date(T0 - 9e9))
    await importAll(first)
    await importAll(second, { deviceName: 'Tablet', now: () => NOW + 4e9 })
    assert.deepEqual(await snapshot(second), await snapshot(first))
  }
})

await test('the repaired archive reaches a device that still has the loose file: only that goes', async () => {
  for (const [held, loose] of [[null, handwriting(['a'], EARLY)], [handwriting(['a'], EARLY), handwriting(['b'], LATE)], [handwriting(['a'], LATE), handwriting(['b'], EARLY)]]) {
    const first = await typed(held, loose)
    await importAll(first)
    const files = Object.fromEntries(await Promise.all((await visible(first)).map(async (file) => [file, await fsp.readFile(at(first, file))])))
    const second = await vaultOf({ ...files, 'Fach/Bio.famd': loose })
    await importAll(second)
    assert.deepEqual(await snapshot(second), await snapshot(first))
  }
})

await test('undo: the note and its text stay, and converting everything back gives one text file and one handwriting file', async () => {
  const root = await typed(null, handwriting(['a'], EARLY))
  const { backup } = await importAll(root)
  const converter = createConverter({ now: () => NOW })
  await assert.rejects(converter.revertVault(root, path.posix.basename(backup)))
  assert.deepEqual(await visible(root), ['Fach/Bio.fanote'])
  await converter.revertVault(root, null, { allArchives: true })
  assert.deepEqual(await visible(root), ['Fach/Bio.famd', 'Fach/Bio.md'])
  assert.equal(await fsp.readFile(at(root, 'Fach/Bio.md'), 'utf8'), TEXT)
  assert.equal(famd.parseFamd(await fsp.readFile(at(root, 'Fach/Bio.famd'), 'utf8')).payload.ink.strokes.length, 1)
})

await test('undo of the import of a note that was drawn in since: the handwriting comes back with it', async () => {
  const root = await vaultOf({ 'Bio.md': utf8(TEXT), 'Bio.famd': handwriting(['a'], EARLY) })
  await importAll(root)
  await write(root, 'Bio.famd', handwriting(['a', 'b'], LATE), 1)
  await fsp.utimes(at(root, 'Bio.fanote'), new Date(T0), new Date(T0))
  await importAll(root)
  assert.deepEqual((await opened(root, 'Bio.fanote')).strokes, ['a', 'b'])
  const undone = await createConverter({ now: () => NOW }).revertVault(root)
  assert.deepEqual(undone.failed, [])
  assert.deepEqual(await visible(root), ['Bio.famd', 'Bio.md'])
  assert.equal(famd.parseFamd(await fsp.readFile(at(root, 'Bio.famd'), 'utf8')).payload.ink.strokes.length, 2)
})

await test('the conversion of 11.3 leaves such a file to the importer too', async () => {
  const root = await typed(null, handwriting(['a'], EARLY), { 'Neu.md': utf8('neu\n') })
  await createConverter({ now: () => NOW }).convertVault(root, { exclude: [] })
  assert.deepEqual(await visible(root), ['Fach/Bio.famd', 'Fach/Bio.fanote', 'Neu.fanote'])
})

// Killed at every point ---------------------------------------------------------------------------------------------------
const buildAll = async () => vaultOf({
  'Ohne.fanote': await archive({ 'note.md': utf8(TEXT) }), 'Ohne.famd': handwriting(['a'], EARLY),
  'Neuer.fanote': await archive({ 'note.md': utf8(TEXT), 'note.famd': handwriting(['a'], EARLY) }), 'Neuer.famd': handwriting(['b'], LATE),
  'Aelter.fanote': await archive({ 'note.md': utf8(TEXT), 'note.famd': handwriting(['a'], LATE) }), 'Aelter.famd': handwriting(['b'], EARLY),
  'Beide.fanote': await archive({ 'note.md': utf8(TEXT), 'note.famd': handwriting(['a'], EARLY, { textFields: [box('one', 'Archiv')] }) }), 'Beide.famd': handwriting(['a', 'b'], LATE, { textFields: [box('two', 'Lose')] }),
})
const wanted = await (async () => { const root = await buildAll(); await importAll(root); return snapshot(root) })()
const counts = {}
{
  const probe = await buildAll()
  const originals = {}
  for (const fn of ['link', 'unlink', 'rename', 'open', 'writeFile', 'rmdir']) { originals[fn] = fsp[fn]; fsp[fn] = (...args) => { counts[fn] = (counts[fn] || 0) + 1; return originals[fn].apply(fsp, args) } }
  try { await importAll(probe) } finally { Object.assign(fsp, originals) }
}
const faults = Object.entries(counts).flatMap(([fn, calls]) => Array.from({ length: calls }, (_, index) => ['before', 'after'].map((when) => ({ fn, when, n: index + 1 })))).flat()
const total = faults.length
let killed = 0
const bad = []
const killAt = async (fault) => {
  const root = await buildAll()
  const label = JSON.stringify(fault)
  try {
    const originals = await Promise.all((await visible(root)).map(async (file) => [file, await fsp.readFile(at(root, file))]))
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--child', root, label], { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    const [code, signal] = await new Promise((resolve) => child.on('close', (...values) => resolve(values)))
    if (signal === 'SIGKILL') killed += 1
    else assert.equal(code, 0, stderr)
    // Right after the kill: every drawing and box is in a file the app shows, or where the next run finds it.
    const held = new Set()
    for (const file of (await walkFiles(root)).filter((name) => !name.endsWith('.tmp'))) {
      held.add(sha(await fsp.readFile(at(root, file))))
      if (file.endsWith('.fanote')) for (const bytes of (await (await store.readFanoteFile(at(root, file))).archive.readAll()).values()) held.add(sha(bytes))
    }
    for (const [file, bytes] of originals) if (file.endsWith('.famd')) assert.ok(held.has(sha(bytes)), `${file} is lost`)
    for (const name of ['Ohne', 'Neuer', 'Aelter', 'Beide']) assert.equal((await opened(root, `${name}.fanote`)).text, TEXT)
    const resumed = await importAll(root)
    assert.deepEqual(resumed.left, [])
    assert.deepEqual(await snapshot(root), wanted)
  } catch (error) { bad.push(`${label}: ${String(error?.message || error).split('\n').slice(0, 12).join('\n')}`) }
  await fsp.rm(root, { recursive: true, force: true })
}
const queue = [...faults]
await Promise.all(Array.from({ length: Math.min(4, Math.max(2, availableParallelism() - 2)) }, async () => { while (queue.length) await killAt(queue.shift()) }))
await test(`killed at each of ${total} points: nothing is lost and the next run ends like an uninterrupted one`, async () => {
  assert.deepEqual(bad.slice(0, 5), [])
  assert.ok(killed >= total * 0.9, `killed ${killed} of ${total}`)
})

rmSync(scratch, { recursive: true, force: true })
for (const [status, name, error] of results) console.log(`${status} ${name}${error ? `\n    ${String(error.stack || error).split('\n').slice(0, 24).join('\n    ')}` : ''}`)
const failed = results.filter(([status]) => status === 'FAIL').length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
