// "Insert a note" deletes no picture that another note may name. Only an insertion that fails before any file of the note
// names its pictures takes them away, at once and by their own paths. After a kill in the middle, after an undo whose step
// is dropped and after a later failure they stay (a picture nothing uses does no harm), and no save ever waits for them.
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
const failures = []
const check = async (what, run) => {
  try { await run(); count += 1; console.log(`ok - ${what}`) } catch (error) { failures.push(what); console.log(`not ok - ${what}: ${error.message.split('\n')[0]}`) }
}
/** `promise`, or 'held' when it has not ended in time. */
const soon = (promise) => new Promise((resolve) => { const timer = setTimeout(() => resolve('held'), 10_000); void promise.then(() => 'done', () => 'refused').then((how) => { clearTimeout(timer); resolve(how) }) })
/** A vault whose insertion cannot write the file `name`. */
const failingAt = (name, during = () => {}) => {
  const base = vault()
  const app = start(base)
  const { atomicWrite } = app.host
  app.host.atomicWrite = async (target, ...rest) => {
    if (path.basename(target) === name) { app.host.atomicWrite = atomicWrite; during(base, app); throw new Error('No space left on device') }
    return atomicWrite(target, ...rest)
  }
  return { base, app }
}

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
  await check('killed in the middle, then a conflict copy names the pictures: they stay', async () => {
    const base = vault()
    const app = start(base, { kill: 'Ziel.md' })
    await assert.rejects(insert(app))
    app.stop()
    const half = text(base)
    const made = { sheets: sheets(base), linked: linked(base) }
    assert.ok(made.sheets.length === 2 && made.linked.length === 1 && half.includes('fanotes-worksheet:'), 'the kill left half an insertion')
    fs.writeFileSync(path.join(base, 'vault', 'Ziel (Konflikt).md'), half)
    const next = start(base)
    await next.start()
    next.stop()
    assert.equal(text(base), TARGET, 'the note is as before')
    assert.deepEqual({ sheets: sheets(base), linked: linked(base) }, made)
  })

  await check('an undone insertion whose step is dropped keeps its pictures: a deleted note in the undo trash has no ending', async () => {
    const base = vault()
    const app = start(base)
    const { stepId } = await insert(app)
    const trashed = path.join(base, 'profile', 'undo-trash', 'token', 'files')
    fs.mkdirSync(trashed, { recursive: true })
    fs.writeFileSync(path.join(trashed, '0'), text(base))
    await app.inserts.change(stepId, 'undo')
    const made = sheets(base)
    await app.inserts.forget([stepId])
    app.stop()
    const next = start(base)
    await next.start()
    next.stop()
    assert.deepEqual(sheets(base), made)
  })

  await check('an insertion that fails ends at once: nothing of it waits for a search through the vault', async () => {
    const { base, app } = failingAt('Ziel.famd')
    app.host.clearPictures = () => new Promise(() => {})
    assert.equal(await soon(insert(app)), 'refused')
    assert.equal(await soon(app.host.queueLogicalFileWrite('Ziel.md', async () => {})), 'done', 'the note can be saved')
    app.stop()
    assert.equal(text(base), TARGET)
  })

  await check('it fails after the text was written: the pictures stay, a copy may name them by now', async () => {
    const { base, app } = failingAt('Ziel.famd', (at) => fs.writeFileSync(path.join(at, 'vault', 'Ziel (Konflikt).md'), text(at)))
    await assert.rejects(insert(app))
    app.stop()
    assert.equal(text(base), TARGET)
    assert.equal(sheets(base).length, 2)
    assert.equal(linked(base).length, 1)
  })

  await check('it fails before any file of the note names them: its sheet pictures go at once, the linked one stays', async () => {
    const { base, app } = failingAt('Ziel.md')
    await assert.rejects(insert(app))
    assert.deepEqual(sheets(base), [])
    assert.equal(linked(base).length, 1)
    app.stop()
  })

  await check('the vault is switched meanwhile: only the files this insertion wrote go, nothing of the other vault', async () => {
    let other = null
    const { base, app } = failingAt('Ziel.md', (at, running) => {
      other = path.join(at, 'other')
      fs.cpSync(path.join(at, 'vault'), other, { recursive: true })
      running.host.worksheetsDirectoryFor = async () => ({ worksheetsDirectory: path.join(other, '.fanotes', 'worksheets') })
    })
    await assert.rejects(insert(app))
    app.stop()
    assert.deepEqual(sheets(base), [])
    assert.equal(filesIn(path.join(other, '.fanotes', 'worksheets')).length, 2)
  })

  console.log(failures.length ? `note insert shared pictures FAILED: ${failures.length}` : `note insert shared pictures ok: ${count} checks`)
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
process.exit(failures.length ? 1 : 0)
