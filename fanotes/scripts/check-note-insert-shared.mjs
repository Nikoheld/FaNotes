// "Insert a note" never deletes a picture that another note shows: after a kill in the middle of an insertion, after an
// undo whose step is dropped, and after a failed insertion, a conflict copy or a second note that names a sheet picture
// keeps it, and a linked picture (named by its content, shared) always stays. (electron/note-insert/picture-use.cjs)
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { PNG, companion, createTestHost, encode, ink, worksheetJson, writeArchive } from './lib/note-insert-host.mjs'

const require = createRequire(import.meta.url)
const { createNoteInsert } = require('../electron/note-insert/host.cjs')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-note-insert-shared-'))
const sender = { isDestroyed: () => false, send: () => {} }
const geometry = { pane: 900, sheetHeight: 1273, lineHeight: 27.52, textBottom: 106, contentBottom: 500 }
const PICTURE = Buffer.concat([PNG, Buffer.from('linked')])
const SOURCE = '# Quelle\n\n![Bild](assets/skizze.png)\n\n<!-- fanotes-worksheet:pic -->\n'
const TARGET = 'Ziel\n\nText\n'
const source = await writeArchive(path.join(root, 'Quelle.fanote'), 'markdown', {
  'note.md': encode(SOURCE), 'note.famd': encode(companion(SOURCE, { ink: ink([[100, 100], [200, 180]]), worksheets: ['pic'] })),
  'pictures/pic.json': encode(worksheetJson('pic')), 'pictures/pic.png': new Uint8Array(PNG), 'assets/skizze.png': new Uint8Array(PICTURE),
})

let serial = 0
let count = 0
const ok = (what) => { count += 1; console.log(`ok - ${what}`) }

/** A vault with the note `Ziel.md`. `kill`: the app dies right after it has written that file. */
const vault = () => {
  const base = path.join(root, `run-${serial += 1}`)
  fs.mkdirSync(path.join(base, 'vault'), { recursive: true })
  fs.writeFileSync(path.join(base, 'vault', 'Ziel.md'), TARGET)
  fs.writeFileSync(path.join(base, 'vault', 'Ziel.famd'), companion(TARGET, { ink: ink([[50, 50], [60, 480]]) }))
  return base
}
const start = (base, { kill = null, fail = null } = {}) => {
  let dead = false
  const gate = async (target, operation) => {
    if (dead) throw new Error('killed')
    if (path.basename(target) === fail) { fail = null; throw new Error('No space left on device') }
    await operation()
    if (path.basename(target) === kill) { dead = true; throw new Error('killed') }
  }
  const app = createTestHost({ vault: path.join(base, 'vault'), profile: path.join(base, 'profile'), gate })
  return { ...app, inserts: createNoteInsert(app.host), stop: () => { dead = true; app.archives.stop() } }
}
const insert = async (app) => {
  const opened = await app.inserts.open({ file: source })
  try { return await app.inserts.apply({ sessionId: opened.sessionId, notePath: 'Ziel.md', text: TARGET, options: { mode: 'note', geometry } }, sender) } finally { app.inserts.close(opened.sessionId) }
}
const filesIn = (directory) => { try { return fs.readdirSync(directory).sort() } catch { return [] } }
const sheets = (base) => filesIn(path.join(base, 'vault', '.fanotes', 'worksheets'))
const linked = (base) => filesIn(path.join(base, 'vault', '.fanotes', 'assets', 'inserted'))
const text = (base, name = 'Ziel.md') => fs.readFileSync(path.join(base, 'vault', name), 'utf8')

/** The other note that names what the insertion brought: written by `write(half)` while the app is closed. */
const others = {
  'a conflict copy': (base, half) => fs.writeFileSync(path.join(base, 'vault', 'Ziel (Konflikt).md'), half),
  'a second note in a folder': (base, half) => { fs.mkdirSync(path.join(base, 'vault', 'Fach')); fs.writeFileSync(path.join(base, 'vault', 'Fach', 'Andere.markdown'), half) },
  'an archive note': (base, half) => writeArchive(path.join(base, 'vault', 'Kopie.fanote'), 'markdown', { 'note.md': encode(half) }),
  'a story': (base, half) => { fs.mkdirSync(path.join(base, 'vault', 'Roman.story')); fs.writeFileSync(path.join(base, 'vault', 'Roman.story', 'kapitel.json'), JSON.stringify({ text: half })) },
}

try {
  for (const [what, write] of Object.entries(others)) {
    const base = vault()
    const app = start(base, { kill: 'Ziel.md' })
    await assert.rejects(insert(app))
    app.stop()
    const half = text(base)
    const made = { sheets: sheets(base), linked: linked(base) }
    assert.ok(made.sheets.length === 2 && made.linked.length === 1 && half.includes('fanotes-worksheet:'), 'the kill left half an insertion')
    await write(base, half)
    const next = start(base)
    await next.start()
    next.stop()
    assert.equal(text(base), TARGET, 'the note is as before')
    assert.deepEqual(sheets(base), made.sheets, `${what}: the sheet picture it names stays`)
    assert.deepEqual(linked(base), made.linked, `${what}: the linked picture stays`)
    ok(`killed in the middle, then ${what} names the pictures: they stay`)
  }

  {
    const base = vault()
    const app = start(base, { kill: 'Ziel.md' })
    await assert.rejects(insert(app))
    app.stop()
    const made = linked(base)
    const next = start(base)
    await next.start()
    next.stop()
    assert.deepEqual(sheets(base), [], 'a sheet picture nothing names goes')
    assert.deepEqual(linked(base), made, 'a whole linked picture is never deleted')
    ok('killed in the middle and nothing else names it: the sheet picture goes, the linked one stays')
  }

  {
    const base = vault()
    const app = start(base)
    const { stepId } = await insert(app)
    const inserted = text(base)
    await app.inserts.change(stepId, 'undo')
    const made = sheets(base)
    fs.writeFileSync(path.join(base, 'vault', 'Abschrift.md'), inserted)
    await app.inserts.forget([stepId])
    app.stop()
    const next = start(base)
    await next.start()
    next.stop()
    assert.deepEqual(sheets(base), made)
    ok('an undone insertion whose step is dropped: a note that names the picture keeps it')
  }

  {
    const base = vault()
    const app = start(base)
    const { stepId } = await insert(app)
    await app.inserts.change(stepId, 'undo')
    await app.inserts.forget([stepId])
    app.stop()
    assert.deepEqual(sheets(base), [], 'nothing names it: it goes at once')
    ok('an undone insertion whose step is dropped and that nothing else shows: the sheet picture goes')
  }

  {
    const base = vault()
    let copy = null
    // The text is written, its ink cannot be: a sync reads the half note before it is taken back.
    const app = start(base)
    const { atomicWrite } = app.host
    app.host.atomicWrite = async (target, ...rest) => {
      if (path.basename(target) === 'Ziel.famd' && !copy) { copy = text(base); fs.writeFileSync(path.join(base, 'vault', 'Ziel (Konflikt).md'), copy); throw new Error('No space left on device') }
      return atomicWrite(target, ...rest)
    }
    await assert.rejects(insert(app))
    app.stop()
    assert.equal(text(base), TARGET)
    assert.equal(sheets(base).length, 2, 'the copy made meanwhile names the picture')
    ok('a failed insertion keeps what a copy made meanwhile names')
  }

  // ---- the reading of the vault itself ----
  const { scanForUnused } = require('../electron/note-insert/picture-use.cjs')
  const id = '0f9a1c2e-1111-4222-8333-944455556666'
  const marker = `<!-- fanotes-worksheet:${id} -->\n`
  const scan = async (prepare, extra = {}) => {
    const base = path.join(root, `scan-${serial += 1}`)
    const at = (...parts) => path.join(base, 'vault', ...parts)
    fs.mkdirSync(at('.fanotes', 'history', 'alt'), { recursive: true })
    fs.writeFileSync(at('.fanotes', 'history', 'alt', 'Ziel.md'), marker)
    fs.writeFileSync(at('Ziel.md'), marker)
    fs.writeFileSync(at('Ziel.famd'), companion(marker, { worksheets: [id] }))
    await prepare(at, base)
    return scanForUnused({ root: at(), wanted: [{ id, except: 'Ziel.md' }], ...extra(base) }).then((unused) => (unused.length ? 'unused' : 'named'), () => 'unsure')
  }
  const none = () => ({})
  assert.equal(await scan(() => {}, none), 'unused', 'the note itself, its ink and its history do not count')
  assert.equal(await scan((at) => fs.writeFileSync(at('Andere.famd'), companion('x\n', { worksheets: [id] })), none), 'named')
  assert.equal(await scan((at) => fs.writeFileSync(at('Kaputt.fanote'), 'kein Archiv'), none), 'unsure')
  assert.equal(await scan((at) => { fs.writeFileSync(at('Gesperrt.md'), 'x'); fs.chmodSync(at('Gesperrt.md'), 0) }, none), process.getuid?.() === 0 ? 'unused' : 'unsure')
  const links = (base) => ({ linked: { Extern: [path.join(base, 'extern')] } })
  assert.equal(await scan(() => {}, links), 'unsure', 'a linked folder that is away')
  assert.equal(await scan((_at, base) => { fs.mkdirSync(path.join(base, 'extern')); fs.writeFileSync(path.join(base, 'extern', 'Dort.md'), marker) }, links), 'named', 'a note in a linked folder')
  assert.equal(await scan((_at, base) => fs.mkdirSync(path.join(base, 'extern')), links), 'unused')
  const copies = (base) => ({ workRoot: path.join(base, 'work') })
  assert.equal(await scan((at, base) => {
    const session = path.join(base, 'work', 'v', 's')
    fs.mkdirSync(path.join(session, 'entries'), { recursive: true })
    fs.writeFileSync(path.join(session, 'session.json'), JSON.stringify({ archivePath: at('Buch.fanote') }))
    fs.writeFileSync(path.join(session, 'entries', 'note.md'), marker)
  }, copies), 'named', 'an unpacked archive note that is ahead of its archive')
  ok('the reading of the vault: history does not count; linked folders, stories, archives and working copies do; what cannot be read keeps all')

  console.log(`note insert shared pictures ok: ${count} checks`)
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
process.exit(0)
