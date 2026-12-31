// A PDF and a note with one name (docs/FANOTE_FORMAT.md 11.3 and 11.6) in the web app: whose `X.famd` is, is decided by what the
// files hold, and showing, writing, renaming, moving, deleting, undoing and searching keep to that answer. Drives the built web
// app in chromium over its own interface, with made-up files put into the browser's store, and looks at the store afterwards.
// Needs `vite build` (dist/), chromium and playwright-core.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createReporter, makePdf, root } from './lib/desktop-flow.mjs'

const dist = path.join(root, 'dist')
const skip = (why) => { console.log(`famd-owner-web: skipped (${why})`); process.exit(77) }
if (!fs.existsSync(path.join(dist, 'index.html'))) skip('no dist/ (run vite build)')
const executablePath = [process.env.FANOTES_CHROMIUM, process.env.CHROMIUM_PATH, '/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser'].find((file) => file && fs.existsSync(file))
if (!executablePath) skip('no chromium')
const playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core').catch(() => null)
if (!playwright) skip('no playwright-core')
const chromium = playwright.chromium ?? playwright.default.chromium
const { serializeFamd, parseFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed } = createReporter()

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.woff2': 'font/woff2' }
const server = http.createServer((request, response) => {
  const file = path.join(dist, path.normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname)).replace(/\/$/u, '/index.html'))
  if (!file.startsWith(dist) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { response.writeHead(404).end(); return }
  response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' })
  fs.createReadStream(file).pipe(response)
})
await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
const browser = await chromium.launch({ executablePath, args: ['--no-sandbox', '--disable-gpu'] })
setTimeout(() => { console.error('famd-owner-web: timed out'); process.exit(1) }, 150_000).unref()
const page = await (await browser.newContext({ locale: 'de-CH', serviceWorkers: 'block', viewport: { width: 1300, height: 850 } })).newPage()
page.on('pageerror', (error) => console.log('pageerror', String(error).slice(0, 200)))
const start = async () => { await page.goto(`http://127.0.0.1:${server.address().port}/`); await page.waitForFunction(() => Boolean(window.fanotes)); await page.evaluate(() => window.fanotes.bootstrap()) }

const AT = '2026-11-01T08:00:00.000Z'
const textOf = (name) => `# ${name}\n\nEigener Text von ${name}.\n`
const files = {}, drawings = [], pdfs = []
/** 'pdf': drawn on the PDF. 'note': the file repeats the text of the note. 'unclear': it says nothing about either. */
const make = (name, whose) => {
  const id = `ink-${name.toLowerCase()}`
  const box = { id: `box-${name}`, page: 1, x: 0.1, y: 0.1, width: 0.3, fontSize: 16, text: `Feld von ${name}`, updatedAt: 5 }
  const line = `<!-- fanotes-ink:${id} -->\n`
  files[`${name}.md`] = whose === 'note' ? `${textOf(name)}\n${line}` : textOf(name)
  files[`${name}.famd`] = serializeFamd(whose === 'note' ? files[`${name}.md`] : line, { ...emptyFamdPayload(), updatedAt: AT, textFields: [box], ink: null, ...(whose === 'pdf' ? { pdfFrame: 2 } : {}) })
  pdfs.push(`${name}.pdf`)
  drawings.push({ id, title: name, updatedAt: AT, imageRelativePath: `.fanotes/assets/${id}.png`, dataRelativePath: `.fanotes/assets/${id}.json`, drawingJson: JSON.stringify({ id, strokes: [{ id: 's1', points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] }] }) })
}
const WHOSE = ['pdf', 'note', 'unclear']
for (const kind of ['zeigen', 'schreiben', 'umbenennen', 'verschieben', 'loeschen', 'sichern', 'weg', 'name', 'ort']) for (const whose of WHOSE) make(`${kind}-${whose}`, whose)
// Read, but damaged, or written by a later version (`v3`, a header no version knows yet). `kaputt` and `v3`: a PDF is here, else none.
const CLOSED = ['kaputt', 'allein', 'v3', 'v3allein']
const withPdf = (kind) => !kind.endsWith('allein')
const later = (text) => text.replace(/fanotes-famd:v\d/u, 'fanotes-famd:v3')
for (const kind of CLOSED) for (const what of ['schreiben', 'umbenennen', 'verschieben', 'loeschen', 'doppelt']) {
  const name = `${kind}-${what}`
  make(name, 'note')
  files[`${name}.famd`] = kind.startsWith('v3') ? later(files[`${name}.famd`]) : files[`${name}.famd`].slice(0, -40)
  if (!withPdf(kind)) pdfs.splice(pdfs.indexOf(`${name}.pdf`), 1)
}
for (const whose of WHOSE) make(`statistik-${whose}`, whose)
for (const kind of CLOSED) files[`Kopie von ${kind}.md`] = '# Kopie\n'
// A PDF with a pasted picture and nothing drawn: its line in front of the payload is all there is.
const PICTURE = '<!-- fanotes-worksheet:bild-1 -->\n'
for (const what of ['schreiben', 'umbenennen', 'verschieben', 'loeschen', 'pdfname']) {
  const name = `bild-${what}`
  files[`${name}.md`] = textOf(name)
  files[`${name}.famd`] = serializeFamd(PICTURE, { ...emptyFamdPayload(), updatedAt: AT })
  pdfs.push(`${name}.pdf`)
}
const original = { ...files }
const stored = () => page.evaluate(async () => {
  const out = { files: {}, pdfs: [] }
  for (const { name } of await indexedDB.databases()) {
    const db = await new Promise((resolve, reject) => { const r = indexedDB.open(name); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
    const all = (store) => new Promise((resolve) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => resolve(r.result) })
    if (db.objectStoreNames.contains('files') && db.objectStoreNames.contains('assets')) {
      for (const { path: file, content } of await all('files')) out.files[file] = content
      out.pdfs = (await all('assets')).map((row) => row.path).filter((file) => file.endsWith('.pdf'))
    }
    db.close()
  }
  return out
})
const call = (name, ...args) => page.evaluate(async ([method, list]) => { try { return { value: await window.fanotes[method](...list) } } catch (error) { return { error: String(error?.message ?? error) } } }, [name, args])

try {
  await start()
  await page.evaluate(() => window.fanotes.completeOnboarding([]))
  await page.evaluate(async ([texts, inks, documents, base64, at]) => {
    const bytes = Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise((resolve, reject) => { const r = indexedDB.open(name); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
      if (db.objectStoreNames.contains('files') && db.objectStoreNames.contains('drawings')) {
        const change = db.transaction(['files', 'folders', 'assets', 'drawings'], 'readwrite')
        for (const [file, content] of Object.entries(texts)) change.objectStore('files').put({ path: file, content, modifiedAt: at })
        for (const document of inks) change.objectStore('drawings').put(document)
        for (const file of documents) change.objectStore('assets').put({ path: file, value: new Blob([bytes], { type: 'application/pdf' }) })
        change.objectStore('folders').put({ path: 'Ordner' })
        await new Promise((resolve, reject) => { change.oncomplete = resolve; change.onerror = () => reject(change.error) })
      }
      db.close()
    }
  }, [files, drawings, pdfs, makePdf().toString('base64'), AT])
  await start()

  for (const whose of WHOSE) {
    const name = `zeigen-${whose}`
    const ink = await call('readFamdInk', `${name}.pdf`)
    ok(`show, ${whose}: the PDF shows ink only when it is its own`, !ink.error && Boolean(ink.value) === (whose === 'pdf'), ink.error ?? Boolean(ink.value))
    const boxes = {}
    for (const [side, extension] of [['note', 'md'], ['pdf', 'pdf']]) boxes[side] = ((await call('readNoteCompanion', `${name}.${extension}`)).value?.textFields ?? []).length
    ok(`show, ${whose}: the boxes are shown with one of the two`, boxes.note === (whose === 'pdf' ? 0 : 1) && boxes.pdf === (whose === 'pdf' ? 1 : 0), JSON.stringify(boxes))
  }
  const box = { id: 'new-box', page: 1, x: 0.2, y: 0.3, width: 0.3, fontSize: 16, text: 'Neu', updatedAt: 9 }
  const drawing = (id, note) => ({ id, title: 'Neu', drawingJson: JSON.stringify({ id, strokes: [{ id: 'n1', points: [{ x: 0.1, y: 0.1 }] }] }), noteRelativePath: note })
  for (const whose of WHOSE) {
    const name = `schreiben-${whose}`
    const [blocked, may] = whose === 'pdf' ? ['md', 'pdf'] : ['pdf', 'md']
    const [refusedBox, refusedInk] = [await call('writeNoteTextFields', `${name}.${blocked}`, [box]), await call('saveDrawing', drawing(`new-${whose}`, `${name}.${blocked}`))]
    const after = await stored()
    ok(`write, ${whose}: box and stroke of the other one are refused, nothing is written`, Boolean(refusedBox.error && refusedInk.error) && after.files[`${name}.famd`] === original[`${name}.famd`] && after.files[`${name}.md`] === original[`${name}.md`], refusedInk.error)
    const own = await call('writeNoteTextFields', `${name}.${may}`, [box])
    const now = await stored()
    const copies = Object.keys(now.files).filter((file) => file.startsWith(`${name} (Konflikt`))
    const hash = createHash('sha256').update(original[`${name}.famd`]).digest('hex').slice(0, 8)
    ok(`write, ${whose}: its own side may write`, !own.error && parseFamd(now.files[`${name}.famd`]).payload.textFields.some((field) => field.id === 'new-box'), own.error)
    ok(`write, ${whose}: a copy is kept first only where nobody can say`, whose === 'unclear' ? copies.join() === `${name} (Konflikt ${hash}).famd` && now.files[copies[0]] === original[`${name}.famd`] : copies.length === 0, copies.join())
  }
  for (const [operation, target, run] of [
    ['umbenennen', (name) => `${name}-neu`, (file, name) => call('renameEntry', file, `${name}-neu.pdf`)],
    ['verschieben', (name) => `Ordner/${name}`, (file) => call('moveEntry', file, 'Ordner')],
    ['loeschen', () => null, (file) => call('trashEntry', file)],
  ]) for (const whose of WHOSE) {
    const name = `${operation}-${whose}`
    const done = await run(`${name}.pdf`, name)
    const there = target(name)
    const after = await stored()
    ok(`${operation}, ${whose}: the PDF is gone from its place`, !done.error && !after.pdfs.includes(`${name}.pdf`) && (there === null || after.pdfs.includes(`${there}.pdf`)), done.error)
    if (whose === 'pdf') ok(`${operation}, ${whose}: its ink goes along`, !(`${name}.famd` in after.files) && (there === null || after.files[`${there}.famd`] === original[`${name}.famd`]))
    else ok(`${operation}, ${whose}: the ink stays with the note`, after.files[`${name}.famd`] === original[`${name}.famd`] && (there === null || !(`${there}.famd` in after.files)))
    ok(`${operation}, ${whose}: the note is as before`, after.files[`${name}.md`] === original[`${name}.md`])
    if (whose === 'unclear' && operation !== 'loeschen') ok(`${operation}, ${whose}: a copy was kept first`, Object.entries(after.files).filter(([file, content]) => file.startsWith(`${name} (Konflikt`) && content === original[`${name}.famd`]).length === 1)
    if (operation === 'loeschen') {
      const back = await call('restoreTrashed', done.value)
      const again = await stored()
      ok(`undo, ${whose}: everything is back as it was`, !back.error && again.pdfs.includes(`${name}.pdf`) && again.files[`${name}.famd`] === original[`${name}.famd`], back.error)
    }
  }
  // Only a picture on the PDF: a copy before each change, by either side.
  for (const [what, act] of [
    ['schreiben', async (name) => { const text = await call('writeFile', `${name}.md`, `${textOf(name)}\nMehr.\n`); const same = (await stored()).files[`${name}.famd`] === original[`${name}.famd`]; ok('picture only: typing in the note leaves the file alone', !text.error && same, text.error); return call('writeNoteTextFields', `${name}.md`, [box]) }],
    ['umbenennen', (name) => call('renameEntry', `${name}.md`, `${name}-neu.md`)],
    ['verschieben', (name) => call('moveEntry', `${name}.md`, 'Ordner')],
    ['loeschen', (name) => call('trashEntry', `${name}.md`)],
    ['pdfname', (name) => call('renameEntry', `${name}.pdf`, `${name}-neu.pdf`)],
  ]) {
    const name = `bild-${what}`
    const done = await act(name)
    const kept = Object.entries((await stored()).files).filter(([file]) => file.startsWith(`${name} (Konflikt`))
    ok(`picture only, ${what}: the file is kept as a copy first`, !done.error && kept.length === 1 && kept[0][1] === original[`${name}.famd`], done.error ?? kept.map(([file]) => file).join())
  }
  // What went along with the note is told exactly: the sync marks nothing else as deleted (null would mean every usual companion).
  for (const [kind, act] of [['weg', (file) => call('trashEntry', file)], ['name', (file) => call('renameEntry', file, file.replace('.md', '-neu.md'))], ['ort', (file) => call('moveEntry', file, 'Ordner')]]) for (const whose of WHOSE) {
    const name = `${kind}-${whose}`
    const done = await act(`${name}.md`)
    const gone = await call('filesGoneWith', `${name}.md`)
    const there = `${name}.famd` in (await stored()).files
    ok(`${kind}, ${whose}: exactly what went along is said`, !done.error && there === (whose === 'pdf') && JSON.stringify(gone.value) === JSON.stringify(whose === 'pdf' ? [] : [`${name}.famd`]), `${done.error ?? ''} ${JSON.stringify(gone)}`)
  }
  // A backup is text: it is kept, also where the handwriting of the name is (or may be) the PDF's, and that file is not touched.
  for (const whose of WHOSE) {
    const name = `sichern-${whose}`
    const backup = (id) => ({ id, notePath: `${name}.md`, createdAt: AT, content: `${textOf(name)}${id}\n` })
    const first = await call('writeNoteBackups', `${name}.md`, [backup('nb-1')], [])
    await call('writeNoteBackups', `${name}.md`, [backup('nb-1'), backup('nb-2')], [backup('nb-1')])
    const read = async (file) => ((await call('readNoteBackups', file)).value ?? []).map((item) => item.id).join()
    ok(`backup, ${whose}: kept, read again, and not shown with the PDF`, !first.error && await read(`${name}.md`) === 'nb-1,nb-2' && (await call('readNoteBackupSummary', `${name}.md`)).value?.entries?.length === 2 && await read(`${name}.pdf`) === '', first.error)
    const now = (await stored()).files[`${name}.famd`]
    ok(`backup, ${whose}: in the .famd only when it is the note's`, whose === 'note' ? parseFamd(now).payload.noteBackups.length === 2 : now === original[`${name}.famd`])
    await start()
    const renamed = await call('renameEntry', `${name}.md`, `${name}-neu.md`)
    ok(`backup, ${whose}: there after a restart, and they go along with a rename`, !renamed.error && await read(`${name}-neu.md`) === 'nb-1,nb-2' && await read(`${name}.md`) === '', renamed.error)
  }
  // The statistics of a note that is only looked at stay in this browser, by the name both share.
  for (const whose of WHOSE) {
    const name = `statistik-${whose}`
    const stats = { ...emptyFamdPayload(), pageStats: { version: 1, createdAt: AT, firstOpenedAt: AT, lastOpenedAt: AT, modifiedAt: AT, dwellMs: 61_000, activeDays: ['2026-11-01'] } }
    const looked = await call('writeFile', `${name}.md`, serializeFamd(original[`${name}.md`], stats))
    const time = async (file) => Number((await call('readNotePageStats', file)).value?.dwellMs ?? 0)
    const mine = whose === 'pdf' ? 0 : 61_000
    const before = [await time(`${name}.md`), await time(`${name}.pdf`)]
    const renamed = await call('renameEntry', `${name}.pdf`, `${name}-neu.pdf`)
    const after = [await time(`${name}.md`), await time(`${name}-neu.pdf`)]
    ok(`statistics, ${whose}: those of the note are never shown as the PDF's, also after its rename`, !looked.error && !renamed.error && before.join() === `${mine},0` && after.join() === `${mine},0`, looked.error ?? renamed.error ?? `${before} / ${after}`)
  }
  // Read, but damaged: it goes along byte for byte, and nobody writes into it.
  for (const kind of CLOSED) {
    const kept = (after, name) => {
      const copies = Object.entries(after.files).filter(([file]) => file.startsWith(`${name} (Konflikt`))
      return withPdf(kind) ? copies.length === 1 && copies[0][1] === original[`${name}.famd`] : copies.length === 0
    }
    const name = (what) => `${kind}-${what}`
    const boxed = await call('mergeNoteTextFields', `${name('schreiben')}.md`, { upserts: [box], deletes: [] })
    const saved = await call('writeFile', `${name('schreiben')}.md`, 'Neuer Text\n')
    const renamed = await call('renameEntry', `${name('umbenennen')}.md`, `${name('umbenennen')}-neu.md`)
    const moved = await call('moveEntry', `${name('verschieben')}.md`, 'Ordner')
    const copyTo = `Kopie von ${kind}`
    const doubled = await call('famdOwner', `${name('doppelt')}.md`, 'duplicate', `${copyTo}.md`)
    const after = await stored()
    const same = (what, at) => after.files[at] === original[`${name(what)}.famd`]
    ok(`damaged, ${kind}: nobody writes into it, the text is saved`, Boolean(boxed.error) && !saved.error && same('schreiben', `${name('schreiben')}.famd`) && after.files[`${name('schreiben')}.md`] === 'Neuer Text\n', boxed.error ?? 'written')
    ok(`damaged, ${kind}: renamed with its note`, !renamed.error && same('umbenennen', `${name('umbenennen')}-neu.famd`) && kept(after, name('umbenennen')), renamed.error)
    ok(`damaged, ${kind}: moved with its note`, !moved.error && same('verschieben', `Ordner/${name('verschieben')}.famd`) && kept(after, name('verschieben')), moved.error)
    if (kind.startsWith('v3')) ok(`later version, ${kind}: not duplicated, says why, no copy is made`, /neueren Version der App\. Darum wird die Notiz nicht dupliziert/u.test(doubled.error ?? '') && !(`${copyTo}.famd` in after.files) && same('doppelt', `${name('doppelt')}.famd`) && !Object.keys(after.files).some((file) => file.startsWith(`${name('doppelt')} (Konflikt`)), doubled.error ?? 'duplicated')
    else ok(`damaged, ${kind}: duplicated byte for byte`, !doubled.error && same('doppelt', `${copyTo}.famd`) && same('doppelt', `${name('doppelt')}.famd`) && !Object.keys(after.files).some((file) => file.startsWith(`${name('doppelt')} (Konflikt`)), doubled.error)
    const trashed = await call('trashEntry', `${name('loeschen')}.md`)
    const without = await stored()
    const back = await call('restoreTrashed', trashed.value)
    const again = await stored()
    ok(`damaged, ${kind}: deleted with its note and back`, !trashed.error && !back.error && !(`${name('loeschen')}.famd` in without.files) && again.files[`${name('loeschen')}.famd`] === original[`${name('loeschen')}.famd`] && kept(again, name('loeschen')), trashed.error ?? back.error)
  }
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await browser.close().catch(() => {})
  server.close()
}
console.log(failed() ? `famd-owner-web: ${failed()} failed` : 'famd-owner-web: ok')
process.exit(failed() ? 1 : 0)
