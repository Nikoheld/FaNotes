// "Insert a note" deletes no picture that another note may name. Only an insertion that fails before any file of the note
// names its pictures takes them away, at once and by their own paths. After a kill in the middle, after an undo whose step
// is dropped and after a later failure they stay (a picture nothing uses does no harm), and no save ever waits for them.
// An undo takes the copy a `.fanote` holds of them out of the note, so that it is not shared with it.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { PDF, PNG, companion, createTestHost, encode, ink, store, worksheetJson, writeArchive } from './lib/note-insert-host.mjs'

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
    assert.equal(await soon(app.host.queueLogicalFileWrites(['Ziel.md', 'Ziel.famd'], async () => {})), 'done', 'the note can be saved')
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

  await check('a write of the text reports an error but went through: the pictures stay', async () => {
    const base = vault()
    const app = start(base)
    const { atomicWrite } = app.host
    app.host.atomicWrite = async (target, ...rest) => {
      await atomicWrite(target, ...rest)
      if (path.basename(target) !== 'Ziel.md') return
      app.host.atomicWrite = atomicWrite
      fs.writeFileSync(path.join(base, 'vault', 'Ziel (Konflikt).md'), text(base))
      throw new Error('Input/output error')
    }
    await assert.rejects(insert(app))
    app.stop()
    assert.equal(text(base), TARGET)
    assert.ok(text(base, 'Ziel (Konflikt).md').includes('fanotes-worksheet:'))
    assert.equal(sheets(base).length, 2)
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

  /** `Ziel.fanote` with the insertion in it, packed: the archive holds a copy of the sheet picture. */
  const packed = async () => {
    const base = path.join(root, `run-${serial += 1}`)
    fs.mkdirSync(path.join(base, 'vault'), { recursive: true })
    await writeArchive(path.join(base, 'vault', 'Ziel.fanote'), 'markdown', { 'note.md': encode(TARGET), 'note.famd': encode(companion(TARGET, { ink: ink([[50, 50], [60, 480]]) })) })
    const app = createTestHost({ vault: path.join(base, 'vault'), profile: path.join(base, 'profile'), inkInside: true })
    const running = { ...app, inserts: createNoteInsert(app.host) }
    const { stepId } = await insert(running)
    const inside = async () => {
      await app.archives.packAll({ reason: 'quit' })
      return (await store.readFanoteFile(path.join(base, 'vault', 'Ziel.fanote'))).archive.names.filter((name) => name.startsWith('pictures/')).length
    }
    assert.equal(await inside(), 2)
    return { base, app: running, stepId, inside }
  }

  /** The same for the other kinds of note: their first entry is not `note.md`. */
  const otherKinds = {
    'a handwriting note': { notePath: 'Ziel.famd', kind: 'famd', entries: { 'note.famd': encode(companion('', { ink: ink([[50, 50], [60, 480]]) })) }, request: () => ({ options: { mode: 'note', geometry } }) },
    'a PDF note': {
      notePath: 'Ziel.pdf', kind: 'pdf', entries: { 'document.pdf': new Uint8Array(PDF('alt')) },
      request: () => ({ options: { mode: 'pages', sourceRatios: [1.4], targetRatios: [1.4, 1.4], after: 1, frame: 2 }, pdf: { bytes: PDF('zusammen'), expectedSha256: createHash('sha256').update(PDF('alt')).digest('hex') } }),
    },
  }
  for (const [which, { notePath, kind, entries, request }] of Object.entries(otherKinds)) {
    await check(`an undo in ${which} takes the picture out of its .fanote, a redo brings it back`, async () => {
      const base = path.join(root, `run-${serial += 1}`)
      fs.mkdirSync(path.join(base, 'vault'), { recursive: true })
      await writeArchive(path.join(base, 'vault', 'Ziel.fanote'), kind, entries)
      const app = createTestHost({ vault: path.join(base, 'vault'), profile: path.join(base, 'profile'), inkInside: true })
      const inserts = createNoteInsert(app.host)
      const opened = await inserts.open({ file: source })
      const { stepId } = await inserts.apply({ sessionId: opened.sessionId, notePath, text: '', ...request() }, sender)
      inserts.close(opened.sessionId)
      const inside = async () => {
        await app.archives.packAll({ reason: 'quit' })
        return (await store.readFanoteFile(path.join(base, 'vault', 'Ziel.fanote'))).archive.names.filter((name) => name.startsWith('pictures/')).length
      }
      assert.equal(await inside(), 2)
      await inserts.change(stepId, 'undo')
      assert.equal(await inside(), 0)
      assert.equal(sheets(base).length, 2)
      await inserts.change(stepId, 'redo')
      assert.equal(await inside(), 2)
      app.archives.stop()
    })
  }

  await check('an undo in a .fanote takes the picture out of the note, a redo brings it back', async () => {
    const { base, app, stepId, inside } = await packed()
    const [data, record] = sheets(base).sort((a) => (a.endsWith('.json') ? 1 : -1))
    const id = record.slice(0, -'.json'.length)
    // Something marked on the picture since it was packed is in the copy only.
    const copy = path.join((await app.host.worksheetsDirectoryFor(id)).worksheetsDirectory, record)
    await app.host.atomicWrite(copy, JSON.stringify({ ...JSON.parse(fs.readFileSync(copy, 'utf8')), title: 'Markiert' }))
    const there = async () => {
      const { worksheetsDirectory } = await app.host.worksheetsDirectoryFor(id)
      return JSON.parse(fs.readFileSync(path.join(worksheetsDirectory, record), 'utf8')).title === 'Markiert' && fs.existsSync(path.join(worksheetsDirectory, data))
    }
    await app.inserts.change(stepId, 'undo')
    assert.equal(await inside(), 0)
    assert.equal(sheets(base).length, 2)
    await app.inserts.change(stepId, 'redo')
    assert.ok(await there(), 'shown at once')
    assert.equal(await inside(), 2)
    // Also when nothing was packed between the two.
    await app.inserts.change(stepId, 'undo')
    await app.inserts.change(stepId, 'redo')
    assert.ok(await there(), 'shown at once')
    assert.equal(await inside(), 2)
    app.archives.stop()
  })

  for (const [which, updatedAt] of [['newer', '2099-01-01T00:00:00.000Z'], ['older', '2000-01-01T00:00:00.000Z']]) {
    await check(`marks in the vault (${which} than the copy in the .fanote) stay at an undo, and so do those in the copy`, async () => {
      const { base, app, stepId, inside } = await packed()
      const record = sheets(base).find((name) => name.endsWith('.json'))
      const id = record.slice(0, -'.json'.length)
      const inVault = path.join(base, 'vault', '.fanotes', 'worksheets', record)
      const inNote = async () => path.join((await app.host.worksheetsDirectoryFor(id)).worksheetsDirectory, record)
      const mark = async (file, title, at) => app.host.atomicWrite(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), title, updatedAt: at }))
      const title = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).title
      // The same picture in another note, marked there or by another device.
      await mark(inVault, 'Im Vault markiert', updatedAt)
      await mark(await inNote(), 'In der Notiz markiert', '2050-01-01T00:00:00.000Z')
      await app.inserts.change(stepId, 'undo')
      assert.equal(title(inVault), 'Im Vault markiert')
      assert.equal(await inside(), 2)
      await app.inserts.change(stepId, 'redo')
      assert.equal(title(inVault), 'Im Vault markiert')
      assert.equal(title(await inNote()), 'In der Notiz markiert')
      app.archives.stop()
    })
  }

  await check('marks made between undo and redo and after it are in the vault after the next undo', async () => {
    const { base, app, stepId, inside } = await packed()
    const record = sheets(base).find((name) => name.endsWith('.json'))
    const inVault = path.join(base, 'vault', '.fanotes', 'worksheets', record)
    const mark = async (file, title) => app.host.atomicWrite(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), title }))
    await app.inserts.change(stepId, 'undo')
    await mark(inVault, 'Dazwischen')
    await app.inserts.change(stepId, 'redo')
    const inNote = path.join((await app.host.worksheetsDirectoryFor(record.slice(0, -'.json'.length))).worksheetsDirectory, record)
    assert.equal(JSON.parse(fs.readFileSync(inNote, 'utf8')).title, 'Dazwischen')
    await mark(inNote, 'Danach')
    await app.inserts.change(stepId, 'undo')
    assert.equal(JSON.parse(fs.readFileSync(inVault, 'utf8')).title, 'Danach')
    assert.equal(await inside(), 0)
    app.archives.stop()
  })

  await check('the vault does not hold the whole picture: the undo leaves the copy in the .fanote', async () => {
    const { base, app, stepId, inside } = await packed()
    for (const name of sheets(base)) if (!name.endsWith('.json')) fs.rmSync(path.join(base, 'vault', '.fanotes', 'worksheets', name))
    await app.inserts.change(stepId, 'undo')
    assert.equal(await inside(), 2)
    app.archives.stop()
  })

  console.log(failures.length ? `note insert shared pictures FAILED: ${failures.length}` : `note insert shared pictures ok: ${count} checks`)
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
process.exit(failures.length ? 1 : 0)
