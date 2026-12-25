// "Insert a note into this note" for a note whose handwriting is only in the drawing library (`.fanotes/assets/<id>.json`,
// named by the hidden ink line): no .famd, one without a page, one with an empty page, and an archive like that. The app
// shows that handwriting, so an insertion must never write over it. Also: undo to nothing never brings the insert back.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { companion, createTestHost, encode, famd, ink, store, writeArchive } from './lib/note-insert-host.mjs'

const { createNoteInsert } = createRequire(import.meta.url)('../electron/note-insert/host.cjs')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-note-insert-library-'))
let count = 0
const failed = []
const check = async (name, run) => {
  try { await run(); count += 1; console.log(`ok - ${name}`) } catch (error) { failed.push(name); console.log(`FAILED - ${name}: ${String(error.message).split('\n')[0]}`) }
}
const sender = { isDestroyed: () => false, send: () => {} }
const geometry = { pane: 900, sheetHeight: 1273, lineHeight: 27.52, textBottom: 106, contentBottom: 500 }
/** One page with a stroke per entry; `t0` makes a stroke recognisable wherever it is moved. */
const page = (...names) => ({ ...ink([[0, 0]]), strokes: names.map((name) => ({ baseWidth: 4, color: '#112233', points: [0, 1, 2].map((step) => ({ x: 0.1 + step / 50, y: 0.05 + name / 1000, pressure: 0.5, t: name * 1000 + step })) })) })
const namesOf = (document) => (document?.strokes ?? []).map((stroke) => Math.round(stroke.points[0].t / 1000)).sort((a, b) => a - b)
const OWN = [1, 2, 3]
const INSERTED = [11, 12]
const MARKER = '<!-- fanotes-ink:alt-1 -->\n'
const BODY = `Ziel\n\nText\n\n${MARKER}`
const EMPTY = { ...page(), strokes: [] }

let serial = 0
/** A vault with one source and one target; `archive` puts the target into a .fanote. */
const setUp = async ({ payload = null, record = page(...OWN), archive = false, body = BODY, inside = null } = {}) => {
  const base = path.join(root, String(serial += 1))
  const vault = path.join(base, 'vault')
  fs.mkdirSync(vault, { recursive: true })
  const test = createTestHost({ vault, profile: path.join(base, 'profile'), inkInside: true })
  const { at, host } = test
  const inserts = createNoteInsert(host)
  fs.writeFileSync(at('Quelle.md'), 'Quelle\n')
  fs.writeFileSync(at('Quelle.famd'), companion('Quelle\n', { ink: page(...INSERTED) }))
  if (archive) await writeArchive(at('Ziel.fanote'), 'markdown', { 'note.md': encode(body), ...(inside ? { 'assets/alt-1.json': encode(JSON.stringify(inside)) } : {}), ...(payload ? { 'note.famd': encode(companion(body, payload)) } : {}) })
  else {
    fs.writeFileSync(at('Ziel.md'), body)
    if (payload) fs.writeFileSync(at('Ziel.famd'), companion(body, payload))
  }
  const library = at('.fanotes', 'assets', 'alt-1.json')
  if (record !== null) fs.writeFileSync(library, typeof record === 'string' ? record : JSON.stringify(record))
  const text = async () => fs.readFileSync((await host.resolveVaultPath('Ziel.md', { expected: 'file' })).target, 'utf8')
  const inkFile = async () => (await host.noteInkFile('Ziel.md')).target
  const own = async () => { const file = await inkFile(); return fs.existsSync(file) ? famd.parseFamd(fs.readFileSync(file, 'utf8')).payload?.ink ?? null : null }
  const recordNow = () => (fs.existsSync(library) ? fs.readFileSync(library, 'utf8') : null)
  /** What the app shows: the note's own page, else the record its ink line names (App.tsx readNoteInk). */
  const shown = async () => {
    const page = await own()
    if (page?.strokes?.length) return namesOf(page)
    const id = /fanotes-ink:([\w-]+)/u.exec(await text())?.[1]
    const file = id && at('.fanotes', 'assets', `${id}.json`)
    return file && fs.existsSync(file) ? namesOf(JSON.parse(fs.readFileSync(file, 'utf8'))) : []
  }
  const insert = async (source = 'Quelle.md', into = 'Ziel.md') => {
    const opened = await inserts.open({ notePath: source })
    try { return await inserts.apply({ sessionId: opened.sessionId, notePath: into, text: await text(), options: { mode: 'note', geometry } }, sender) } finally { inserts.close(opened.sessionId) }
  }
  return { ...test, inserts, insert, own, shown, text, inkFile, recordNow, library, base, vault, change: (id, op) => inserts.change(id, op) }
}
const codeOf = async (promise) => promise.then(() => 'done', (error) => error.insertCode ?? `unexpected: ${error.stack}`)
const BOTH = [...OWN, ...INSERTED]

try {
  const forms = [['no .famd', null], ['a .famd without a page', {}], ['a .famd with an empty page', { ink: EMPTY }]]
  for (const archive of [false, true]) for (const [name, payload] of forms) {
    await check(`${archive ? '.fanote' : '.md'}, ${name}: insert, undo, redo and a second insertion keep the own strokes`, async () => {
      const note = await setUp({ payload, archive })
      assert.deepEqual(await note.shown(), OWN)
      const first = await note.insert()
      assert.deepEqual(namesOf(await note.own()), BOTH, 'inserted')
      assert.deepEqual(namesOf(JSON.parse(note.recordNow())), BOTH, 'the library has the whole page')
      await note.change(first.stepId, 'undo')
      assert.deepEqual(await note.shown(), OWN, 'undone')
      await note.change(first.stepId, 'redo')
      assert.deepEqual(await note.shown(), BOTH, 'redone')
      const second = await note.insert()
      assert.deepEqual(await note.shown(), [...BOTH, ...INSERTED].sort((a, b) => a - b), 'twice')
      await note.change(second.stepId, 'undo')
      await note.change(first.stepId, 'undo')
      assert.deepEqual(await note.shown(), OWN, 'both undone')
      if (archive) {
        await note.archives.packAll({ reason: 'quit' })
        const again = createTestHost({ vault: note.vault, profile: path.join(note.base, 'other'), inkInside: true })
        const file = (await again.host.noteInkFile('Ziel.md')).target
        assert.deepEqual(namesOf(famd.parseFamd(fs.readFileSync(file, 'utf8')).payload.ink), OWN, 'in the archive itself')
      }
    })
  }

  for (const [name, payload] of forms) {
    await check(`.fanote, ${name}, the strokes only in the copy inside: insert and undo keep them, and that copy stays as it is`, async () => {
      const note = await setUp({ payload, archive: true, record: null, inside: page(...OWN) })
      const { stepId } = await note.insert()
      assert.deepEqual(namesOf(await note.own()), BOTH)
      assert.deepEqual(namesOf(JSON.parse(note.recordNow())), BOTH, 'the new library copy has the old strokes too')
      await note.change(stepId, 'undo')
      assert.deepEqual(namesOf(await note.own()), OWN)
      await note.change(stepId, 'redo')
      assert.deepEqual(namesOf(await note.own()), BOTH)
      await note.archives.packAll({ reason: 'quit' })
      const { archive } = await store.readFanoteFile(note.at('Ziel.fanote'))
      assert.equal(Buffer.from(await archive.read('assets/alt-1.json')).toString('utf8'), JSON.stringify(page(...OWN)))
    })
  }
  await check('a damaged copy inside stops the insertion', async () => {
    const note = await setUp({ archive: true, record: null, inside: [] })
    assert.equal(await codeOf(note.insert()), 'ink-record')
    assert.equal(await note.own(), null)
  })
  await check('an archive from outside the vault brings the strokes along that are only in the copy inside', async () => {
    const note = await setUp({ record: null, body: 'Ziel\n\nText\n' })
    const file = path.join(note.base, 'Fremd.fanote')
    await writeArchive(file, 'markdown', { 'note.md': encode(BODY), 'assets/alt-1.json': encode(JSON.stringify(page(...OWN))) })
    const opened = await note.inserts.open({ file })
    try { await note.inserts.apply({ sessionId: opened.sessionId, notePath: 'Ziel.md', text: await note.text(), options: { mode: 'note', geometry } }, sender) } finally { note.inserts.close(opened.sessionId) }
    assert.deepEqual(namesOf(await note.own()), OWN)
  })

  for (const payload of [null, {}]) {
    await check(`an archive with an older copy inside, ${payload ? 'a' : 'no'} note.famd: the newer library copy counts, and it never goes back`, async () => {
      const note = await setUp({ archive: true, payload, inside: page(1) })
      const { stepId } = await note.insert()
      await note.archives.packAll({ reason: 'idle' })
      assert.deepEqual(await note.shown(), BOTH)
      await note.change(stepId, 'undo')
      await note.archives.packAll({ reason: 'quit' })
      assert.deepEqual(await note.shown(), OWN)
      assert.deepEqual(namesOf(JSON.parse(note.recordNow())), OWN)
      const { archive } = await store.readFanoteFile(note.at('Ziel.fanote'))
      assert.deepEqual(namesOf(famd.parseFamd(Buffer.from(await archive.read('note.famd')).toString('utf8')).payload.ink), OWN)
    })
  }

  for (const [name, record] of [['damaged', '{"schemaVersion":1,"strokes":[{"poi'], ['not a drawing', '[]'], ['without strokes list', '{"schemaVersion":1}']]) {
    await check(`a library copy that is ${name} stops the insertion, nothing is written`, async () => {
      const note = await setUp({ record })
      assert.equal(await codeOf(note.insert()), 'ink-record')
      assert.equal(note.recordNow(), record)
      assert.equal(await note.text(), BODY)
      assert.equal(fs.existsSync(await note.inkFile()), false)
    })
  }
  await check('one that cannot be opened stops it as well', async () => {
    const note = await setUp({ record: null })
    fs.mkdirSync(note.library)
    assert.equal(await codeOf(note.insert()), 'ink-record')
    assert.equal(await note.text(), BODY)
  })
  await check('no library copy at all: the insertion works as before', async () => {
    const note = await setUp({ record: null })
    await note.insert()
    assert.deepEqual(await note.shown(), INSERTED)
  })

  await check('the note that is inserted brings its library handwriting along', async () => {
    const note = await setUp({ record: null, body: 'Ziel\n\nText\n' })
    fs.writeFileSync(note.at('Alt.md'), BODY)
    fs.writeFileSync(note.library, JSON.stringify(page(...OWN)))
    await note.insert('Alt.md')
    assert.deepEqual(namesOf(await note.own()), OWN)
    assert.deepEqual(namesOf(JSON.parse(note.recordNow())), OWN, 'its own copy is not touched')
  })

  await check('undo to an empty note: the old copy is not its page again', async () => {
    // The board gave the note an ink line of its own with the first stroke, and its save wrote the inserted strokes there.
    const note = await setUp({ record: null, body: 'Ziel\n\nText\n' })
    const { stepId } = await note.insert()
    const line = /<!-- fanotes-ink:[\w-]+ -->/u.exec(await note.text())[0]
    fs.writeFileSync(note.at('Ziel.md'), (await note.text()).replace(line, MARKER.trim()))
    fs.writeFileSync(await note.inkFile(), companion(await note.text(), { ink: await note.own() }))
    fs.writeFileSync(note.library, JSON.stringify(await note.own()))
    await note.change(stepId, 'undo')
    assert.deepEqual(await note.shown(), [])
    await note.change(stepId, 'redo')
    assert.deepEqual(await note.shown(), INSERTED)
    await note.change(stepId, 'undo')
    assert.deepEqual(await note.shown(), [])
  })
  await check('the same undo with strokes in the copy that are not from the insertion: they stay', async () => {
    const note = await setUp({ record: null, body: 'Ziel\n\nText\n' })
    const { stepId } = await note.insert()
    const id = /fanotes-ink:([\w-]+)/u.exec(await note.text())[1]
    const copy = note.at('.fanotes', 'assets', `${id}.json`)
    const inserted = JSON.parse(fs.readFileSync(copy, 'utf8'))
    fs.writeFileSync(copy, JSON.stringify({ ...inserted, strokes: [...page(...OWN).strokes, ...inserted.strokes] }))
    await note.change(stepId, 'undo')
    assert.deepEqual(await note.shown(), OWN)
  })

  await check('a note with a page of its own and an older copy: the copy with other strokes stays as it is', async () => {
    const note = await setUp({ payload: { ink: page(4) } })
    const before = note.recordNow()
    const { stepId } = await note.insert()
    assert.deepEqual(namesOf(await note.own()), [4, ...INSERTED])
    assert.equal(note.recordNow(), before)
    for (const [op, want] of [['undo', [4]], ['redo', [4, ...INSERTED]], ['undo', [4]]]) {
      await note.change(stepId, op)
      assert.deepEqual(namesOf(await note.own()), want, op)
      assert.equal(note.recordNow(), before, op)
    }
    await note.insert()
    assert.equal(note.recordNow(), before, 'inserted again')
  })

  await check('a file copied with its ink line: the insertion into the copy leaves the original as it is', async () => {
    const note = await setUp()
    fs.writeFileSync(note.at('Original.md'), BODY)
    fs.writeFileSync(note.at('Original.famd'), companion(BODY, { ink: page(...OWN) }))
    const files = () => ['Original.md', 'Original.famd'].map((name) => fs.readFileSync(note.at(name), 'utf8'))
    const before = files()
    const { stepId } = await note.insert()
    for (const op of ['undo', 'redo', 'undo']) {
      await note.change(stepId, op)
      assert.deepEqual(files(), before, op)
      assert.deepEqual(await note.shown(), op === 'undo' ? OWN : BOTH, 'the copy shows what the board showed')
    }
    assert.deepEqual(namesOf(JSON.parse(note.recordNow())), OWN, 'nothing of the insertion stays in the shared copy')
  })

  await check('after a restart the step is gone and nothing is touched', async () => {
    const note = await setUp()
    const { stepId } = await note.insert()
    const again = createNoteInsert(note.host)
    assert.equal(await codeOf(again.change(stepId, 'undo')), 'step-gone')
    assert.deepEqual(await note.shown(), BOTH)
    const second = await note.insert()
    await note.change(second.stepId, 'undo')
    assert.deepEqual(await note.shown(), BOTH)
  })

  const { keepsRecord } = await import('../electron/note-insert/record.mjs').catch(() => ({}))
  await check('the last guard counts every stroke, those of folded sections too', () => {
    const placed = { strokes: page(...INSERTED).strokes }
    const answer = (record, next, hadPage = false) => keepsRecord({ record, next, placed, hadPage })
    assert.equal(answer(page(...OWN), page(...BOTH)), 'write')
    assert.equal(answer(page(...OWN), page(1, 2, ...INSERTED)), 'stop')
    assert.equal(answer(page(...OWN), page(1, 2, ...INSERTED), true), 'keep')
    assert.equal(answer(page(1, 1), page(1)), 'stop', 'a double counts twice')
    assert.equal(answer(page(...BOTH), page(...OWN)), 'write', 'an undo takes only what the insertion brought')
  })
} finally { fs.rmSync(root, { recursive: true, force: true }) }
if (failed.length) { console.error(`${failed.length} failed`); process.exit(1) }
console.log(`note insert library ok: ${count} checks`)
