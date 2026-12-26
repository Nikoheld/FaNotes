// "Insert a note into this note": the main-process side (electron/note-insert/host.cjs + worker.mjs) on real files in a
// temporary folder: damaged, encrypted, newer and story archives, size limits, undo/redo, and a disk that fails halfway.
import { inkHistoryFits, withInkHistoryMark } from '../electron/inkHistoryMark.mjs'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { PDF, PNG, companion, createTestHost, encode, famd, ink, store, toLf, worksheetJson, writeArchive } from './lib/note-insert-host.mjs'

const require = createRequire(import.meta.url)
const { createNoteInsert } = require('../electron/note-insert/host.cjs')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-note-insert-'))
const vault = path.join(root, 'vault')
const outside = path.join(root, 'outside')
fs.mkdirSync(vault); fs.mkdirSync(outside)
let count = 0
const check = async (name, run) => { await run(); count += 1; console.log(`ok - ${name}`) }
/** The n-th write from now on that fails (a full disk). */
let failIn = 0
const gate = async (_target, operation) => {
  if (failIn && (failIn -= 1) === 0) throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
  return operation()
}
const profile = path.join(root, 'profile')
const { at, host, journal, worksheetsDirectory } = createTestHost({ vault, profile, gate })
const journaled = async () => (await journal.read()).length
const inserts = createNoteInsert(host)
const sender = { isDestroyed: () => false, send: () => {} }
const codeOf = async (promise) => promise.then(() => null, (error) => error.insertCode ?? `unexpected: ${error.stack}`)

const archive = (name, kind, entries, extra) => writeArchive(path.join(outside, `${name}.fanote`), kind, entries, extra)
const SOURCE_BODY = '# Quelle\n\n![Bild](assets/skizze.png)\n\n<!-- fanotes-worksheet:pic -->\n'
const sourceEntries = () => ({ 'note.md': encode(SOURCE_BODY), 'note.famd': encode(companion(SOURCE_BODY, { ink: ink([[100, 100], [200, 180]]), worksheets: ['pic'] })), 'pictures/pic.json': encode(worksheetJson('pic')), 'pictures/pic.png': new Uint8Array(PNG), 'assets/skizze.png': new Uint8Array(PNG) })
const geometry = { pane: 900, sheetHeight: 1273, lineHeight: 27.52, textBottom: 106, contentBottom: 500 }
const TARGET = 'Ziel\r\n\r\nText\r\n'
const writeTarget = () => {
  fs.writeFileSync(at('Ziel.md'), TARGET)
  fs.writeFileSync(at('Ziel.famd'), companion('Ziel\n\nText\n', { ink: ink([[50, 50], [60, 480]]) }))
}
/** Every file of the vault with its content, except the history and the shared pictures. */
const snapshot = () => {
  const found = {}
  const walk = (directory) => { for (const entry of fs.readdirSync(directory, { withFileTypes: true })) { const file = path.join(directory, entry.name); if (entry.isDirectory()) { if (!['history', 'assets'].includes(entry.name)) walk(file) } else found[path.relative(vault, file)] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') } }
  walk(vault)
  return found
}
const insert = async (file, extra = {}) => {
  const source = await inserts.open(typeof file === 'string' ? { file } : file)
  try { return { source, ...await inserts.apply({ sessionId: source.sessionId, notePath: 'Ziel.md', text: 'Ziel\n\nText\n', options: { mode: 'note', geometry }, ...extra }, sender) } } finally { inserts.close(source.sessionId) }
}

try {
  const good = await archive('Quelle', 'markdown', sourceEntries())
  await check('an archive goes into a note; the source file is not touched, its picture gets a file of its own', async () => {
    writeTarget()
    const before = fs.readFileSync(good)
    const info = fs.statSync(good)
    const { text, info: placed } = await insert(good)
    assert.deepEqual(fs.readFileSync(good), before)
    assert.equal(fs.statSync(good).mtimeMs, info.mtimeMs)
    const written = fs.readFileSync(at('Ziel.md'), 'utf8')
    assert.ok(written.startsWith('Ziel\r\n\r\nText\r\n'), 'the line endings of the note stay')
    assert.equal(toLf(written).trimEnd(), text.trimEnd())
    assert.match(text, /!\[Bild\]\(\/\.fanotes\/assets\/inserted\/[a-f0-9]{64}\.png\)/u)
    const payload = famd.parseFamd(fs.readFileSync(at('Ziel.famd'), 'utf8')).payload
    assert.equal(payload.ink.strokes.length, 2)
    assert.equal(placed.worksheetIds.length, 1)
    assert.deepEqual(fs.readFileSync(path.join(worksheetsDirectory, `${placed.worksheetIds[0]}.png`)), PNG)
    const marker = /fanotes-ink:([a-z0-9-]+)/u.exec(text)[1]
    assert.equal(JSON.parse(fs.readFileSync(at('.fanotes', 'assets', `${marker}.json`), 'utf8')).strokes.length, 2, 'the drawing library has the page too')
  })
  await check('the undo steps of the note stay its own: marked for the page as it is written, and left out when another device changed the strokes', async () => {
    const page = { ...ink([[50, 50], [60, 480]]), inkHistory: { extras: [], undo: [[]], redo: [] } }
    const history = () => famd.parseFamd(fs.readFileSync(at('Ziel.famd'), 'utf8')).payload.ink
    for (const [own, stored] of [[true, withInkHistoryMark(page)], [false, { ...withInkHistoryMark(page), strokes: [...page.strokes, ...ink([[90, 90], [120, 300]]).strokes] }], [false, page]]) {
      writeTarget()
      fs.writeFileSync(at('Ziel.famd'), companion('Ziel\n\nText\n', { ink: stored }))
      await insert(good)
      assert.equal(history().strokes.length, stored.strokes.length + 1)
      if (own) assert.deepEqual([inkHistoryFits(history()), history().inkHistory.undo], [true, [[{ live: 1 }]]], 'a step back keeps the inserted stroke')
      else assert.equal(history().inkHistory, undefined, 'steps that name other strokes are not carried along')
    }
  })
  await check('undo and redo; the same linked picture is stored once', async () => {
    fs.rmSync(worksheetsDirectory, { recursive: true }); fs.mkdirSync(worksheetsDirectory)
    writeTarget()
    const first = await insert(good)
    const after = fs.readFileSync(at('Ziel.md'), 'utf8')
    await inserts.change(first.stepId, 'undo')
    assert.equal(fs.readFileSync(at('Ziel.md'), 'utf8'), TARGET)
    assert.equal(famd.parseFamd(fs.readFileSync(at('Ziel.famd'), 'utf8')).payload.ink.strokes.length, 1)
    assert.equal(await journaled(), 0, 'nothing is handed to the next start: a copy may name the picture')
    assert.equal(fs.readdirSync(worksheetsDirectory).length, 2, 'but stays for the redo')
    await inserts.change(first.stepId, 'redo')
    assert.equal(fs.readFileSync(at('Ziel.md'), 'utf8').replace(/fanotes-ink:[a-z0-9-]+/u, ''), after.replace(/fanotes-ink:[a-z0-9-]+/u, ''))
    assert.equal(await journaled(), 0)
    assert.equal(await codeOf(inserts.change(first.stepId, 'redo')), 'step-gone')
    await inserts.change(first.stepId, 'undo')
    await inserts.forget([first.stepId])
    assert.equal(fs.readdirSync(worksheetsDirectory).length, 2, 'a dropped step deletes nothing')
    writeTarget()
    await insert(good)
    assert.equal(fs.readdirSync(at('.fanotes', 'assets', 'inserted')).length, 1)
  })
  await check('a disk that fails at any point leaves the note exactly as it was', async () => {
    let failures = 0
    for (let nth = 1; nth < 20; nth += 1) {
      fs.rmSync(worksheetsDirectory, { recursive: true }); fs.mkdirSync(worksheetsDirectory)
      writeTarget()
      const before = snapshot()
      failIn = nth
      const result = await insert(good).then(() => 'done', () => 'failed')
      const reached = failIn === 0
      failIn = 0
      if (!reached) break
      // The drawing record is a copy for other readers; the note itself is complete then.
      if (result === 'done') continue
      failures += 1
      // Whole sheet pictures may stay when a file that names them was on the disk; never a half one.
      const now = snapshot()
      const left = Object.keys(now).filter((name) => !(name in before))
      assert.ok(left.every((name) => name.startsWith(path.join('.fanotes', 'worksheets') + path.sep)), `write ${nth}: ${left}`)
      for (const name of left) assert.ok(left.includes(name.replace(/\.[^.]+$/u, name.endsWith('.json') ? '.png' : '.json')), `write ${nth}: half a picture ${name}`)
      assert.deepEqual(Object.fromEntries(Object.entries(now).filter(([name]) => !left.includes(name))), before, `write ${nth}`)
    }
    assert.ok(failures >= 4, `${failures} failing writes tried`)
  })
  await check('damaged, encrypted, newer, story and foreign files: a clear reason and no change', async () => {
    writeTarget()
    const before = snapshot()
    const bytes = fs.readFileSync(good)
    const broken = (name, change) => { const copy = Buffer.from(bytes); change(copy); const file = path.join(outside, `${name}.fanote`); fs.writeFileSync(file, copy); return file }
    const cut = path.join(outside, 'cut.fanote'); fs.writeFileSync(cut, bytes.subarray(0, bytes.length / 2))
    assert.equal(await codeOf(insert(cut)), 'damaged')
    const text = bytes.indexOf('note.md')
    assert.equal(await codeOf(insert(broken('flip', (copy) => { copy[text + 60] ^= 0xff }))), 'damaged')
    const locked = broken('locked', (copy) => { for (let index = 0; index + 4 < copy.length; index += 1) { if (copy.readUInt32LE(index) === 0x04034b50) copy[index + 6] |= 1; if (copy.readUInt32LE(index) === 0x02014b50) copy[index + 8] |= 1 } })
    assert.equal(await codeOf(insert(locked)), 'encrypted')
    const text2 = path.join(outside, 'text.fanote'); fs.writeFileSync(text2, 'no archive')
    assert.equal(await codeOf(insert(text2)), 'damaged')
    // Written the way a future writer would (as in check-fanote-web.mjs).
    const now = store.core.openFanote(new Uint8Array(bytes))
    const future = path.join(outside, 'Neuer.fanote')
    fs.writeFileSync(future, store.core.writeZip([
      { name: 'mimetype', data: encode(store.core.FANOTE_MIME_TYPE), method: store.core.METHOD_STORED },
      { name: 'manifest.json', data: encode(store.core.canonicalJson({ ...now.manifest, minReaderVersion: 99 })), method: store.core.METHOD_DEFLATED },
      ...[...await now.readAll()].map(([name, data]) => ({ name, data, method: store.core.METHOD_STORED })),
    ]))
    assert.equal(await codeOf(insert(future)), 'newer')
    assert.equal(await codeOf(insert(await archive('Geschichte', 'story', { 'story.json': encode('{}') }))), 'story')
    assert.equal(await codeOf(insert(path.join(outside, 'weg.fanote'))), 'source-gone')
    assert.equal(await codeOf(insert(path.join(outside, 'x.exe'))), 'not-a-note')
    const link = path.join(outside, 'link.fanote'); fs.symlinkSync(good, link)
    assert.equal(await codeOf(insert(link)), 'damaged')
    const noPicture = sourceEntries(); delete noPicture['pictures/pic.png']; delete noPicture['pictures/pic.json']
    assert.equal(await codeOf(insert(await archive('OhneBild', 'markdown', noPicture))), 'missing-picture')
    const program = sourceEntries(); program['assets/lauf.exe'] = encode('MZ'); program['note.md'] = encode('[x](assets/lauf.exe)')
    assert.equal(await codeOf(insert(await archive('Programm', 'markdown', program))), 'attachment')
    const fake = sourceEntries(); fake['pictures/pic.png'] = encode('<script>')
    assert.notEqual(await codeOf(insert(await archive('FalschesBild', 'markdown', fake))), null)
    assert.deepEqual(snapshot(), before)
  })
  await check('too large for the account: one reason, nothing written', async () => {
    writeTarget()
    const before = snapshot()
    assert.equal(await codeOf(insert(good, { maxBytes: 100 })), 'too-large')
    assert.deepEqual(snapshot(), before)
  })
  await check('pictures the text links to count for the size limit too', async () => {
    writeTarget()
    const entries = sourceEntries()
    entries['assets/skizze.png'] = new Uint8Array(Buffer.concat([PNG, Buffer.alloc(600_000)]))
    const heavy = await archive('Schwer', 'markdown', entries)
    const before = snapshot()
    assert.equal(await codeOf(insert(heavy, { maxBytes: 500_000 })), 'too-large')
    assert.deepEqual(snapshot(), before)
    await insert(heavy, { maxBytes: 700_000 })
  })
  await check('a redo whose picture is gone is refused and changes nothing', async () => {
    for (const gone of [(step) => path.join(worksheetsDirectory, `${step.info.worksheetIds[0]}.png`), () => { const folder = at('.fanotes', 'assets', 'inserted'); return path.join(folder, fs.readdirSync(folder).find((name) => fs.readFileSync(path.join(folder, name)).equals(PNG))) }]) {
      writeTarget()
      const step = await insert(good)
      await inserts.change(step.stepId, 'undo')
      fs.rmSync(gone(step))
      const before = snapshot()
      assert.equal(await codeOf(inserts.change(step.stepId, 'redo')), 'step-gone')
      assert.deepEqual(snapshot(), before)
    }
  })
  await check('a note that changed since it was measured is not written; ink that arrived meanwhile stays', async () => {
    writeTarget()
    fs.writeFileSync(at('Ziel.md'), 'anders\n')
    assert.equal(await codeOf(insert(good)), 'note-changed')
    writeTarget()
    const two = ink([[50, 50], [60, 480]]); two.strokes.push({ ...two.strokes[0], color: '#00ff00', points: [{ x: 0.5, y: 0.7, pressure: 0.5, t: 0 }] })
    fs.writeFileSync(at('Ziel.famd'), companion('Ziel\n\nText\n', { ink: two }))
    await insert(good)
    assert.equal(famd.parseFamd(fs.readFileSync(at('Ziel.famd'), 'utf8')).payload.ink.strokes.length, 3)
  })
  await check('a note into itself, and an older loose note as the source', async () => {
    writeTarget()
    const result = await insert({ notePath: 'Ziel.md' })
    assert.equal((result.text.match(/Ziel/gu) ?? []).length, 2)
    assert.equal(famd.parseFamd(fs.readFileSync(at('Ziel.famd'), 'utf8')).payload.ink.strokes.length, 2)
  })
  await check('a typed note with ink in one archive, as the note and as the source, with its ink beside it or inside', async () => {
    for (const inkInside of [false, true]) {
      const base = path.join(root, `archiv-${inkInside}`)
      fs.mkdirSync(path.join(base, 'vault'), { recursive: true })
      const app = createTestHost({ vault: path.join(base, 'vault'), profile: path.join(base, 'profile'), inkInside })
      const own = createNoteInsert(app.host)
      await writeArchive(app.at('Ziel.fanote'), 'markdown', { 'note.md': encode('Ziel\n\nText\n'), 'note.famd': encode(companion('Ziel\n\nText\n', { ink: ink([[50, 50], [60, 480]]) })) })
      await writeArchive(app.at('Quelle.fanote'), 'markdown', sourceEntries())
      const main = async (name) => (await app.host.resolveVaultPath(name)).target
      const inkFile = async () => (inkInside ? path.join(path.dirname(await main('Ziel.md')), 'note.famd') : app.at('Ziel.famd'))
      const inArchive = async () => fs.readFileSync(path.join(path.dirname(await main('Ziel.md')), 'note.famd'))
      const sourceFiles = [await main('Quelle.md'), path.join(path.dirname(await main('Quelle.md')), 'note.famd')].map((file) => [file, fs.readFileSync(file)])
      const before = await inArchive()
      const source = await own.open({ notePath: 'Quelle.md' })
      const { stepId, text } = await own.apply({ sessionId: source.sessionId, notePath: 'Ziel.md', text: 'Ziel\n\nText\n', options: { mode: 'note', geometry } }, sender)
      own.close(source.sessionId)
      assert.equal(fs.readFileSync(await main('Ziel.md'), 'utf8').trimEnd(), text.trimEnd())
      const strokes = () => inkFile().then((file) => famd.parseFamd(fs.readFileSync(file, 'utf8')).payload.ink?.strokes.length ?? 0)
      // Beside it: the note is shown without the archive's own ink, so only the source's is there. Inside: both.
      assert.equal(await strokes(), inkInside ? 2 : 1, 'the source brings its ink')
      if (!inkInside) assert.deepEqual(await inArchive(), before, 'what the archive holds is not touched')
      for (const [file, bytes] of sourceFiles) assert.deepEqual(fs.readFileSync(file), bytes)
      await own.change(stepId, 'undo')
      assert.equal(await strokes(), inkInside ? 1 : 0)
      assert.equal(fs.readFileSync(await main('Ziel.md'), 'utf8'), 'Ziel\n\nText\n')
      app.archives.stop()
    }
  })
  await check('cancelling before the write leaves the note untouched', async () => {
    writeTarget()
    const before = snapshot()
    const source = await inserts.open({ file: good })
    const running = codeOf(inserts.apply({ sessionId: source.sessionId, notePath: 'Ziel.md', text: 'Ziel\n\nText\n', options: { mode: 'note', geometry } }, sender))
    assert.equal(inserts.close(source.sessionId), true)
    assert.equal(await running, 'cancelled')
    assert.deepEqual(snapshot(), before)
  })
  await check('pages into a PDF note: the PDF and what is written on it change together, undo and redo swap both', async () => {
    const old = PDF('alt'); const merged = PDF('zusammen')
    fs.writeFileSync(at('Skript.pdf'), old)
    const pages = await archive('Seiten', 'pdf', { 'document.pdf': new Uint8Array(PDF('quelle')), 'note.famd': encode(companion('', { textFields: [{ id: 'a', page: 1, x: 0.1, y: 0.1, width: 0.3, fontSize: 16, text: 'Kasten', color: '#111111' }] })) })
    const source = await inserts.open({ file: pages })
    assert.equal(source.kind, 'pdf')
    const request = { sessionId: source.sessionId, notePath: 'Skript.pdf', text: '', options: { mode: 'pages', sourceRatios: [1.4], targetRatios: [1.4, 1.4], after: 1, frame: 2 }, pdf: { bytes: merged, expectedSha256: crypto.createHash('sha256').update(old).digest('hex') } }
    assert.equal(await codeOf(inserts.apply({ ...request, pdf: { ...request.pdf, expectedSha256: 'a'.repeat(64) } }, sender)), 'note-changed')
    const { stepId } = await inserts.apply(request, sender)
    inserts.close(source.sessionId)
    assert.deepEqual(fs.readFileSync(at('Skript.pdf')), merged)
    assert.deepEqual(famd.parseFamd(fs.readFileSync(at('Skript.famd'), 'utf8')).payload.textFields.map((box) => [box.page, box.text]), [[2, 'Kasten']])
    await inserts.change(stepId, 'undo')
    assert.deepEqual(fs.readFileSync(at('Skript.pdf')), old)
    assert.equal(famd.parseFamd(fs.readFileSync(at('Skript.famd'), 'utf8')).payload.textFields, undefined)
    await inserts.change(stepId, 'redo')
    assert.deepEqual(fs.readFileSync(at('Skript.pdf')), merged)
    fs.writeFileSync(at('Skript.pdf'), PDF('noch mehr Seiten'))
    assert.equal(await codeOf(inserts.change(stepId, 'undo')), 'undo-changed')
  })
  console.log(`note insert host ok: ${count} checks`)
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
