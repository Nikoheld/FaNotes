// "Insert a note into this note" when the app dies in the middle: killed before and after every single write of an
// insertion, its undo, its redo and its correction, for a typed note and a PDF note, loose and in a .fanote archive.
// After the next start the note is exactly as before the step or exactly as after it, with no half picture left over; a file
// that somebody changed between the kill and the start is never touched. (electron/note-insert/pending.cjs)
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { PDF, PNG, companion, createTestHost, encode, famd, ink, store, worksheetJson, writeArchive } from './lib/note-insert-host.mjs'

const { createNoteInsert } = createRequire(import.meta.url)('../electron/note-insert/host.cjs')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-note-insert-kill-'))
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const sender = { isDestroyed: () => false, send: () => {} }
const geometry = { pane: 900, sheetHeight: 1273, lineHeight: 27.52, textBottom: 106, contentBottom: 500 }
const killed = () => Object.assign(new Error('killed'), { code: 'EKILLED' })
const box = (id, text, page = 1) => ({ id, page, x: 0.2, y: 0.4, width: 0.3, fontSize: 16, text, color: '#111111', bold: false, updatedAt: 5, aspect: 1273 / 900 })
const OLD_PDF = PDF('alt')
const NEW_PDF = PDF('zusammen')
const PICTURE = Buffer.concat([PNG, Buffer.from('linked')])

const SOURCE_BODY = '# Quelle\n\n![Bild](assets/skizze.png)\n\n<!-- fanotes-worksheet:pic -->\n'
const typedSource = await writeArchive(path.join(root, 'Quelle.fanote'), 'markdown', {
  'note.md': encode(SOURCE_BODY), 'note.famd': encode(companion(SOURCE_BODY, { ink: ink([[100, 100], [200, 180]]), worksheets: ['pic'], textFields: [box('quelle', 'Kasten')] })),
  'pictures/pic.json': encode(worksheetJson('pic')), 'pictures/pic.png': new Uint8Array(PNG), 'assets/skizze.png': new Uint8Array(PICTURE),
})
const PAGES_BODY = '<!-- fanotes-worksheet:pic -->\n'
const pagesSource = await writeArchive(path.join(root, 'Seiten.fanote'), 'pdf', {
  'document.pdf': new Uint8Array(PDF('quelle')), 'note.famd': encode(companion(PAGES_BODY, { textFields: [box('seite', 'Kasten')], worksheets: ['pic'] })),
  'pictures/pic.json': encode(worksheetJson('pic', '.png', { placement: { page: 1, x: 0.1, y: 0.3, width: 0.3 } })), 'pictures/pic.png': new Uint8Array(PNG),
})

const TARGET_TEXT = 'Ziel\n\nText\n\n<!-- fanotes-worksheet:eigen -->\n'
const targetFiles = {
  note: () => ({ text: TARGET_TEXT, companion: companion(TARGET_TEXT, { ink: ink([[50, 50], [60, 480]]), textFields: [box('ziel', 'Eigener')], worksheets: ['eigen'] }) }),
  pdf: () => ({ companion: companion('<!-- fanotes-worksheet:eigen -->\n', { textFields: [box('ziel', 'Eigener', 2)], worksheets: ['eigen'] }) }),
}
const picture = () => worksheetJson('eigen', '.png', { placement: { page: 2, x: 0.1, y: 0.2, width: 0.3 } })

/** One start of the app on a vault. `kill` ends it: `{ nth, after }` the n-th write from `arm()` on, before or after it is done. */
const startApp = (base, inkInside = false, folder = 'vault') => {
  const state = { armed: 0, after: false, count: 0, dead: false }
  const gate = async (target, operation) => {
    if (state.dead) throw killed()
    if (!state.armed) return operation()
    state.count += 1
    if (state.count !== state.armed) return operation()
    if (state.after) await operation()
    state.dead = true
    state.at = path.basename(target)
    throw killed()
  }
  const app = createTestHost({ vault: path.join(base, folder), profile: path.join(base, 'profile'), gate, inkInside })
  return { ...app, state, inserts: createNoteInsert(app.host), arm: (nth, after) => Object.assign(state, { armed: nth, after, count: 0 }), stop: () => { state.dead = true; app.archives.stop() } }
}

const prepare = async (base, kind, stored) => {
  fs.mkdirSync(path.join(base, 'vault', '.fanotes', 'worksheets'), { recursive: true })
  const file = (...parts) => path.join(base, 'vault', ...parts)
  const made = targetFiles[kind]()
  if (stored === 'archive') {
    await writeArchive(file('Ziel.fanote'), kind === 'pdf' ? 'pdf' : 'markdown', {
      ...(kind === 'pdf' ? { 'document.pdf': new Uint8Array(OLD_PDF) } : { 'note.md': encode(made.text) }),
      'note.famd': encode(made.companion), 'pictures/eigen.json': encode(picture()), 'pictures/eigen.png': new Uint8Array(PNG),
    })
    return
  }
  if (kind === 'pdf') fs.writeFileSync(file('Ziel.pdf'), OLD_PDF)
  else fs.writeFileSync(file('Ziel.md'), made.text.replaceAll('\n', '\r\n'))
  fs.writeFileSync(file('Ziel.famd'), made.companion)
  fs.writeFileSync(file('.fanotes', 'worksheets', 'eigen.json'), picture())
  fs.writeFileSync(file('.fanotes', 'worksheets', 'eigen.png'), PNG)
}

/** Everything that syncs, by content; an archive by its entries. The history and an archive's own header are not the note. */
/** Linked pictures are shared by their content and never deleted: a step taken back leaves them. */
const notLinked = (files) => Object.fromEntries(Object.entries(files).filter(([name]) => !name.startsWith('.fanotes/assets/inserted/')))
/** The files without the whole new sheet pictures, which may stay after a kill. A half one stays in, and fails. */
const withoutNew = (now, before) => {
  const whole = (name) => { const sheet = /^\.fanotes\/worksheets\/[^/.]+\./u.exec(name)?.[0]; return Boolean(sheet) && Object.keys(now).filter((other) => other.startsWith(sheet)).length === 2 }
  return Object.fromEntries(Object.entries(notLinked(now)).filter(([name]) => name in before || !whole(name)))
}
const contents = async (base, folder = 'vault') => {
  const found = {}
  const vault = path.join(base, folder)
  const walk = async (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name)
      const name = path.relative(vault, file).split(path.sep).join('/')
      if (entry.isDirectory()) { if (name !== '.fanotes/history') await walk(file); continue }
      if (!name.endsWith('.fanote')) { found[name] = sha256(fs.readFileSync(file)); continue }
      const { archive } = await store.readFanoteFile(file)
      for (const [part, data] of await archive.readAll()) if (!['manifest.json', 'mimetype', 'preview.pdf'].includes(part)) found[`${name}/${part}`] = sha256(data)
    }
  }
  await walk(vault)
  return found
}
/** The note's own pictures in an archive may lie beside it too (they are taken in from there). */
const pictureOf = (name) => /(?:pictures|worksheets)\/([^/.]+)\./u.exec(name)?.[1]
const picturesIn = (files) => new Set(Object.keys(files).map(pictureOf).filter(Boolean))
const notePath = { note: 'Ziel.md', pdf: 'Ziel.pdf' }

const insert = async (app, kind) => {
  const source = await app.inserts.open({ file: kind === 'pdf' ? pagesSource : typedSource })
  const request = kind === 'pdf'
    ? { text: '<!-- fanotes-worksheet:eigen -->\n', options: { mode: 'pages', sourceRatios: [1.4], targetRatios: [1.4, 1.4], after: 1, frame: 2 }, pdf: { bytes: NEW_PDF, expectedSha256: sha256(OLD_PDF) } }
    : { text: TARGET_TEXT, options: { mode: 'note', geometry } }
  try { return await app.inserts.apply({ sessionId: source.sessionId, notePath: notePath[kind], ...request }, sender) } finally { app.inserts.close(source.sessionId) }
}
const pack = (app) => app.archives.packAll({ reason: 'test' })

const STEPS = {
  insert: { before: async () => null, run: (app, _id, kind) => insert(app, kind) },
  undo: { before: async (app, kind) => (await insert(app, kind)).stepId, run: (app, id) => app.inserts.change(id, 'undo') },
  redo: { before: async (app, kind) => { const { stepId } = await insert(app, kind); await app.inserts.change(stepId, 'undo'); return stepId }, run: (app, id) => app.inserts.change(id, 'redo') },
  adjust: { before: async (app, kind) => (await insert(app, kind)).stepId, run: (app, id) => app.inserts.adjust(id, 40) },
}

let count = 0
const stats = { kills: 0, back: 0, forward: 0 }
let serial = 0
const folder = () => { const base = path.join(root, `run-${serial += 1}`); fs.mkdirSync(path.join(base, 'vault'), { recursive: true }); fs.mkdirSync(path.join(base, 'profile')); return base }
const pendingFiles = (base) => { try { return fs.readdirSync(path.join(base, 'profile', 'pending-note-inserts')) } catch { return [] } }

/** Runs `step` up to the kill, with what the note was before it and what the step had planned. Null when the kill point is past the end. */
const killIn = async (step, kind, stored, nth, after, { packing = false, inkInside = false } = {}) => {
  const base = folder()
  await prepare(base, kind, stored)
  const app = startApp(base, inkInside)
  const id = await STEPS[step].before(app, kind)
  await pack(app)
  const before = await contents(base)
  let planned = null
  const { begin } = app.host.pending
  app.host.pending.begin = (record) => { planned = record; return begin(record) }
  // The archive is packed between any two files of the step, as a pack that falls due at that moment does.
  if (packing) { const { atomicWrite } = app.host; app.host.atomicWrite = async (...args) => { await pack(app); return atomicWrite(...args) } }
  app.arm(nth, after)
  const outcome = await STEPS[step].run(app, id, kind).then(() => 'done', (error) => error)
  const { dead, at } = app.state
  app.stop()
  if (!dead) { assert.equal(outcome, 'done', `${step} ${kind} ${stored}: ${outcome?.stack}`); fs.rmSync(base, { recursive: true, force: true }); return null }
  return { base, before, planned, at }
}

const inVault = (base, stored, kind, target) => {
  if (stored === 'loose' || target.startsWith(path.join(base, 'vault'))) return path.relative(path.join(base, 'vault'), target).split(path.sep).join('/')
  return `Ziel.fanote/${target.split(`${path.sep}entries${path.sep}`)[1].split(path.sep).join('/')}`
}

const killEverywhere = async (step, kind, stored, how = {}) => {
  const label = `${how.packing ? ', packed in between' : ''}${how.inkInside ? ', ink inside' : ''}`
  const seen = { back: 0, forward: 0 }
  for (const after of [false, true]) {
    for (let nth = 1; ; nth += 1) {
      const run = await killIn(step, kind, stored, nth, after, how)
      if (!run) { assert.ok(nth > 4, `${step} ${kind} ${stored}: only ${nth} writes`); break }
      const { base, before, planned, at } = run
      const where = `${step} ${kind} ${stored}${label}, killed ${after ? 'after' : 'before'} write ${nth} (${at})`
      const app = startApp(base, how.inkInside)
      const { problems } = await app.start()
      app.stop()
      const now = await contents(base)
      const shown = new Set(await shownPictures(base, kind, stored))
      const there = picturesIn(now)
      // An undone insertion keeps its pictures for a redo; the start after a kill clears them away.
      const back = Object.keys(before).every((name) => now[name] === before[name] || (pictureOf(name) && !shown.has(pictureOf(name))))
      const own = planned?.files.filter((file) => !file.soft).map((file) => [inVault(base, stored, kind, file.target), sha256(file.after)]) ?? []
      const forward = own.length > 0 && own.every(([name, hash]) => now[name] === hash)
      assert.ok(back || forward, `${where}: neither before nor after: ${JSON.stringify(Object.keys({ ...before, ...now }).filter((name) => before[name] !== now[name]))}`)
      assert.deepEqual(problems, [], where)
      assert.deepEqual(pendingFiles(base), [], `${where}: the record is gone`)
      // Pictures: after an insertion that did not happen none is new; a note that shows one has it.
      for (const id of shown) assert.ok(there.has(id), `${where}: picture ${id} is missing`)
      // A whole sheet picture may stay after a kill (a copy may name it); a half one, or one in the note's archive, not.
      const left = Object.keys(notLinked(now)).filter((name) => !(name in before))
      if (back && step === 'insert') for (const name of left) {
        assert.ok(name.startsWith('.fanotes/worksheets/'), `${where}: ${name} is left over`)
        assert.ok(left.includes(name.replace(/\.[^.]+$/u, name.endsWith('.json') ? '.png' : '.json')), `${where}: half a picture ${name}`)
      }
      if (back && step === 'insert') assert.deepEqual(Object.keys(notLinked(now)).filter((name) => !left.includes(name)).sort(), Object.keys(notLinked(before)).sort(), `${where}: files missing`)
      seen[back ? 'back' : 'forward'] += 1
      fs.rmSync(base, { recursive: true, force: true })
    }
  }
  stats.kills += seen.back + seen.forward; stats.back += seen.back; stats.forward += seen.forward
  assert.ok(seen.back && seen.forward, `${step} ${kind} ${stored}: both ends are reached (${JSON.stringify(seen)})`)
  count += 1
  console.log(`ok - ${step}, ${kind === 'pdf' ? 'PDF note' : 'typed note'}, ${stored}${label}: ${seen.back + seen.forward} kills, ${seen.back} back to before, ${seen.forward} complete`)
}

const shownPictures = async (base, kind, stored) => {
  let text
  if (stored === 'archive') {
    const { archive } = await store.readFanoteFile(path.join(base, 'vault', 'Ziel.fanote'))
    text = Buffer.from(await archive.read(kind === 'pdf' ? 'note.famd' : 'note.md')).toString('utf8')
  } else text = fs.readFileSync(path.join(base, 'vault', kind === 'pdf' ? 'Ziel.famd' : 'Ziel.md'), 'utf8')
  return famd.worksheetIdsFromMarkdown(famd.stripFamdPayload(text))
}

try {
  const runs = []
  for (const stored of ['loose', 'archive']) for (const kind of ['note', 'pdf']) for (const step of Object.keys(STEPS)) if (!(kind === 'pdf' && step === 'adjust')) runs.push([step, kind, stored])
  for (const kind of ['note', 'pdf']) for (const step of ['insert', 'undo']) runs.push([step, kind, 'archive', { packing: true }])
  for (const step of Object.keys(STEPS)) runs.push([step, 'note', 'archive', { inkInside: true }])
  // A few at a time: most of the time goes into starting the worker threads.
  let next = 0
  await Promise.all(Array.from({ length: Math.max(2, Math.min(4, os.availableParallelism() - 1)) }, async () => { while (next < runs.length) await killEverywhere(...runs[next++]) }))

  for (const stored of ['loose', 'archive']) {
    let cases = 0
    for (let nth = 1; ; nth += 1) {
      const run = await killIn('insert', 'note', stored, nth, true)
      if (!run) break
      const { base } = run
      const half = run.at === 'Ziel.md' || run.at === 'note.md'
      // Only between the text and its ink is the note half written. Then another program or a sync writes the note.
      if (!half) { fs.rmSync(base, { recursive: true, force: true }); continue }
      const directory = stored === 'loose' ? path.join(base, 'vault') : path.join(base, 'profile', 'fanote-work')
      const find = (folder, name) => fs.readdirSync(folder, { withFileTypes: true, recursive: true }).find((entry) => entry.name === name && !entry.parentPath.includes(`${path.sep}base`))
      const entry = find(directory, stored === 'loose' ? 'Ziel.md' : 'note.md')
      const file = path.join(entry.parentPath, entry.name)
      const newer = `${fs.readFileSync(file, 'utf8')}\nNeuer Satz\n`
      fs.writeFileSync(file, newer)
      const companionFile = path.join(entry.parentPath, stored === 'loose' ? 'Ziel.famd' : 'note.famd')
      const companionBefore = fs.readFileSync(companionFile)
      const app = startApp(base)
      const results = await app.pending.repair(app.host ? path.join(base, 'vault') : '')
      assert.equal(results[0]?.result, 'newer')
      assert.equal(fs.readFileSync(file, 'utf8'), newer, 'the newer text stays')
      assert.deepEqual(fs.readFileSync(companionFile), companionBefore)
      assert.deepEqual(pendingFiles(base), [])
      await app.start()
      app.stop()
      const pictures = picturesIn(await contents(base))
      for (const id of await shownPictures(base, 'note', stored)) assert.ok(pictures.has(id), 'the pictures the newer text shows stay')
      cases += 1
      fs.rmSync(base, { recursive: true, force: true })
    }
    assert.equal(cases, 1)
  }
  count += 1
  console.log('ok - an edit or a sync between the kill and the start: nothing is touched, its pictures stay, only the record goes')

  // The ink of a typed archive lay beside it when the app died; the version that starts next takes it into the archive
  // before this repair runs. The paths of the record then name a file that is gone: nothing may be written.
  let moved = 0
  for (let nth = 1; ; nth += 1) {
    const run = await killIn('insert', 'note', 'archive', nth, true)
    if (!run) break
    const { base } = run
    if (pendingFiles(base).some((name) => name.endsWith('.json'))) {
      const work = path.join(base, 'profile', 'fanote-work')
      const textFile = fs.readdirSync(work, { withFileTypes: true, recursive: true }).filter((entry) => entry.name === 'note.md' && path.basename(entry.parentPath) === 'entries').map((entry) => path.join(entry.parentPath, entry.name))[0]
      const inkFile = path.join(path.dirname(textFile), 'note.famd')
      const loose = path.join(base, 'vault', 'Ziel.famd')
      if (fs.existsSync(loose)) fs.renameSync(loose, inkFile)
      else fs.writeFileSync(inkFile, `${fs.readFileSync(inkFile, 'utf8')}\n`)
      const there = [textFile, inkFile].map((file) => sha256(fs.readFileSync(file)))
      const app = startApp(base, true)
      const results = await app.pending.repair(path.join(base, 'vault'))
      assert.equal(results[0]?.result, 'newer')
      assert.deepEqual([textFile, inkFile].map((file) => sha256(fs.readFileSync(file))), there, `ink taken into the archive after write ${nth}`)
      assert.equal(fs.existsSync(loose), false)
      app.stop()
      moved += 1
    }
    fs.rmSync(base, { recursive: true, force: true })
  }
  assert.ok(moved >= 5)
  count += 1
  console.log(`ok - the ink beside a typed archive was taken into it before the repair (${moved} kills): nothing is written`)

  // The vault folder was moved or renamed between the kill and the start. Everything lies in a folder of its own, so
  // the old place can be there, be gone, or be gone together with the drive it was on.
  let elsewhere = 0
  const seenMoved = { before: 0, complete: 0 }
  for (const stored of ['loose', 'archive']) {
    for (let nth = 1; ; nth += 1) {
      const run = await killIn('insert', 'note', stored, nth, true)
      if (!run) break
      const { base, before } = run
      const records = () => pendingFiles(base).filter((name) => name.endsWith('.json'))
      if (!records().length) { fs.rmSync(base, { recursive: true, force: true }); continue }
      const recordFile = path.join(base, 'profile', 'pending-note-inserts', records()[0])
      const at = (folder) => path.join(base, folder)
      const repair = async (folder) => { const app = startApp(base, false, folder); const results = await app.pending.repair(at(folder)); app.stop(); return results.map((item) => item.result) }
      const where = `${stored}, killed after write ${nth}`
      const half = await contents(base)
      // A copy of the vault while the vault itself is still there, and an unrelated vault: neither is touched.
      fs.cpSync(at('vault'), at('kopie'), { recursive: true })
      fs.mkdirSync(path.join(at('andere'), 'Fach'), { recursive: true })
      fs.writeFileSync(path.join(at('andere'), 'Ziel.md'), 'Ein anderes Ziel\n')
      assert.deepEqual([await repair('kopie'), await repair('andere')], [[], []], where)
      assert.deepEqual(await contents(base, 'kopie'), half)
      fs.renameSync(at('vault'), at('umgezogen'))
      assert.deepEqual(await repair('andere'), [], where)
      assert.equal(fs.readFileSync(path.join(at('andere'), 'Ziel.md'), 'utf8'), 'Ein anderes Ziel\n')
      assert.equal(records().length, 1, 'the record waits for its vault')
      // On a drive that is not connected the folder above is gone too: a copy of that vault is not the vault.
      const record = JSON.parse(fs.readFileSync(recordFile, 'utf8'))
      const away = (value) => (typeof value === 'string' ? value.replace(at('vault'), path.join(at('laufwerk'), 'vault')) : value)
      fs.writeFileSync(recordFile, JSON.stringify(record, (_key, value) => away(value)))
      assert.deepEqual(await repair('umgezogen'), [], `${where}: its drive is away`)
      fs.writeFileSync(recordFile, JSON.stringify(record))
      if (stored === 'loose') {
        // Edited at the new place since: not touched.
        const text = path.join(at('umgezogen'), 'Ziel.md')
        const there = fs.readFileSync(text)
        fs.writeFileSync(text, 'Neuer\n')
        assert.deepEqual(await repair('umgezogen'), [], `${where}: edited at the new place`)
        assert.equal(fs.readFileSync(text, 'utf8'), 'Neuer\n')
        fs.writeFileSync(text, there)
      }
      // Years old, or without a time: another vault does not end it. It is put right when its own vault comes back,
      // at the new place or (every second time) at the old one.
      const kept = pendingFiles(base).sort()
      for (const when of [Date.now() - 2000 * 864e5, undefined]) {
        fs.writeFileSync(recordFile, JSON.stringify({ ...record, at: when }))
        assert.deepEqual(await repair('andere'), [], `${where}: an old record`)
        assert.deepEqual(pendingFiles(base).sort(), kept, 'it stays with its copies')
      }
      const home = nth % 2 ? 'vault' : 'umgezogen'
      if (home === 'vault') fs.renameSync(at('umgezogen'), at('vault'))
      {
        const app = startApp(base, false, home)
        const { problems } = await app.start()
        app.stop()
        assert.deepEqual(problems, [], where)
        const now = await contents(base, home)
        const complete = record.files.filter((file) => !file.soft).every((file) => now[inVault(base, stored, 'note', file.target)] === file.after)
        if (!complete) assert.deepEqual(withoutNew(now, before), notLinked(before), `${where}: as before, in ${home}`)
        seenMoved[complete ? 'complete' : 'before'] += 1
        assert.deepEqual(pendingFiles(base), [], where)
      }
      elsewhere += 1
      fs.rmSync(base, { recursive: true, force: true })
    }
  }
  assert.ok(elsewhere >= 10 && seenMoved.before >= 4, `${elsewhere} kills before a move, ${JSON.stringify(seenMoved)}`)
  count += 1
  console.log(`ok - the vault was moved in between (${elsewhere} kills): put right at its new place; a copy, another vault, a missing drive and newer text are not touched; a very old record waits for its vault`)

  let repairs = 0
  for (let nth = 1; ; nth += 1) {
    let run = null
    for (let at = 1; !run; at += 1) { const tried = await killIn('insert', 'pdf', 'loose', at, true); if (tried?.at === 'Ziel.famd') run = tried; else if (tried) fs.rmSync(tried.base, { recursive: true, force: true }); else break }
    // Killed after the ink but before the drawing library or the end: complete. One file less makes it half again.
    const { base, before } = run
    const record = JSON.parse(fs.readFileSync(path.join(base, 'profile', 'pending-note-inserts', pendingFiles(base).find((name) => name.endsWith('.json'))), 'utf8'))
    const famdFile = record.files.find((file) => file.target.endsWith('Ziel.famd'))
    fs.writeFileSync(famdFile.target, fs.readFileSync(path.join(base, 'profile', 'pending-note-inserts', famdFile.copy)))
    const app = startApp(base)
    app.arm(nth, true)
    await app.pending.repair(path.join(base, 'vault'))
    const reached = app.state.dead
    app.stop()
    const again = startApp(base)
    await again.start()
    again.stop()
    assert.deepEqual(withoutNew(await contents(base), before), notLinked(before), `repair killed after write ${nth}`)
    assert.deepEqual(pendingFiles(base), [])
    fs.rmSync(base, { recursive: true, force: true })
    if (!reached) break
    repairs += 1
  }
  assert.ok(repairs >= 3, `${repairs} kills during the repair`)
  count += 1
  console.log(`ok - a repair that is killed too (${repairs} places) is finished by the next start`)

  console.log(`note insert kill ok: ${count} checks, ${stats.kills} kills, ${stats.back} back to before, ${stats.forward} complete`)
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
process.exit(0)
