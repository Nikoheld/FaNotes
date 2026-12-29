// Text AND handwriting in one typed note, in the real app (docs/FANOTE_FORMAT.md 11.6). A note the app made in the old
// format is converted, a new one is typed and drawn in; both are closed, opened again, and opened after a restart and on
// a device that has only the archives. Every drawing is in `X.fanote`, none beside it. Then the files an earlier version
// left beside its archives: the app puts them in, and no version of a drawing is gone. A text box on the sheet goes with
// the drawing: both are in the first archive of the note and on the screen again after it. Rename, move, delete and undo of
// such a note take its handwriting along; its `.famd` alone never stands for the note. Handwriting that is not certainly the
// note's is neither shown nor written with it, and stands in the file list on its own, also beside a PDF that was converted.
// Electron under Xvfb, temp profile, synthetic vault. Needs `npx vite build` first. FANOTES_SHOTS=<folder> keeps pictures.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const { connect, createProfile, createReporter, dismissNotices, launch, makePdf, openFile, quit, showSidebar, sleep, stop, until } = await import('./lib/desktop-flow.mjs')
const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const famd = require('../electron/famd.cjs')

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 800, previewIdleMs: 600_000 })
const { ok, failed } = createReporter()
const shots = process.env.FANOTES_SHOTS || null
if (shots) fs.mkdirSync(shots, { recursive: true })

const strokesOf = (text) => famd.parseFamd(text).payload?.ink?.strokes?.length ?? 0
/** What lies in the folder `Kurs`: `Alt.fanote` -> its text and number of strokes, other files by name. */
const filesOf = async (profile, folder = 'Kurs') => {
  const result = {}
  const directory = path.join(profile.vault, folder)
  for (const name of fs.existsSync(directory) ? fs.readdirSync(directory).sort() : []) {
    if (!name.endsWith('.fanote')) { result[name] = 'loose'; continue }
    const opened = await store.readFanoteFile(path.join(directory, name)).catch(() => null)
    const entries = await opened?.archive.readAll()
    const text = (entry) => (entries?.has(entry) ? Buffer.from(entries.get(entry)).toString('utf8') : null)
    result[name] = { text: text('note.md') ?? '', strokes: text('note.famd') === null ? null : strokesOf(text('note.famd')) }
  }
  return result
}
/**
 * How long a stroke may take into its archive: 1.6 to 2.5 s measured with the timings above. A preview of a note opened
 * just before does not hold it up any more (it took 23 s with one), so this has to stay tight.
 */
const PACKED = 15_000
const packed = async (check, what) => {
  const began = Date.now()
  const files = await until(check, what, PACKED, 400).catch(() => null)
  console.log(`     ${what}: ${files ? 'in the archive' : 'not in the archive'} after ${((Date.now() - began) / 1000).toFixed(1)} s`)
  return files
}
/** The texts of the text boxes in the archive `Kurs/<name>`. */
const boxesIn = async (profile, name) => {
  const opened = await store.readFanoteFile(path.join(profile.vault, 'Kurs', name)).catch(() => null)
  const data = (await opened?.archive.readAll())?.get('note.famd')
  return data ? (famd.parseFamd(Buffer.from(data).toString('utf8')).payload.textFields ?? []).map((field) => field.text) : []
}
/** A crash keeps only what is in the working copy. Measured 0.6 s. */
const SAVED = 5_000
const workingStrokes = (profile, text) => {
  let found = null
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) if (entry.isDirectory()) walk(path.join(directory, entry.name))
    const [note, ink] = ['note.md', 'note.famd'].map((name) => path.join(directory, name))
    try { if (fs.readFileSync(note, 'utf8').includes(text)) found = strokesOf(fs.readFileSync(ink, 'utf8')) } catch { /* another folder, or no ink yet */ }
  }
  try { walk(path.join(profile.userData, 'fanote-work')) } catch { /* no working copy yet, or one that just closed */ }
  return found
}
const inWorkingCopy = async (profile, text, strokes, what) => {
  const began = Date.now()
  const saved = await until(() => workingStrokes(profile, text) === strokes, what, SAVED, 100).then(() => true, () => false)
  ok(`${what}: in the working copy within ${SAVED / 1000} s`, saved, `${((Date.now() - began) / 1000).toFixed(1)} s, strokes ${workingStrokes(profile, text)}`)
}
const onlyArchives = (files) => Object.keys(files).every((name) => name.endsWith('.fanote'))

const session = (profile) => {
  const state = { app: null, browser: null, page: null }
  const inkPixels = () => state.page.evaluate(() => {
    let count = 0
    for (const canvas of document.querySelectorAll('.lw-drawing-board canvas')) {
      if (!canvas.width || !canvas.height) continue
      const data = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data
      for (let index = 3; data && index < data.length; index += 4) if (data[index] > 100) count += 1
    }
    return count
  })
  return {
    get page() { return state.page },
    get app() { return state.app },
    start: async () => { state.app = launch(profile); ({ browser: state.browser, page: state.page } = await connect(state.app)); await dismissNotices(state.page) },
    quit: async () => { await quit(state.app, state.page); await stop(state.app, state.browser); state.app = null },
    stop: async () => { if (state.app) await stop(state.app, state.browser).catch(() => undefined) },
    open: async (name, text) => {
      await openFile(state.page, name, 'Kurs')
      await state.page.locator('.cm-content', { hasText: text }).first().waitFor({ timeout: 30_000 })
    },
    /** By its path: loose handwriting has the name of the note it lies beside. */
    openPath: async (file, text = null) => {
      await showSidebar(state.page)
      const row = state.page.locator(`[data-path="${file}"]`).first()
      if (!await row.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false)) await state.page.locator(`[data-path="${file.split('/')[0]}"]`).first().click()
      await row.dblclick({ timeout: 10_000 })
      if (text) await state.page.locator('.cm-content', { hasText: text }).first().waitFor({ timeout: 30_000 })
    },
    /** Ink on the screen, not only in a file: it is painted a moment after the text. */
    seesInk: (wanted = true) => until(async () => ((await inkPixels()) > 50) === wanted, 'ink on the screen', 12_000, 250).then(() => true, () => false),
    type: async (text) => {
      await state.page.locator('.cm-content').first().click()
      await state.page.keyboard.press('Control+End')
      await state.page.keyboard.type(text, { delay: 12 })
    },
    draw: async (y) => {
      const { page } = state
      await page.locator('button[aria-label="Stift"]').first().click().catch(() => {})
      await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
      const box = await page.locator('.lw-drawing-board canvas').first().boundingBox()
      await page.mouse.move(box.x + 150, box.y + y)
      await page.mouse.down()
      for (let step = 1; step <= 20; step += 1) await page.mouse.move(box.x + 150 + step * 9, box.y + y + Math.sin(step / 2) * 12)
      await page.mouse.up()
      await sleep(400)
      await page.locator('button[aria-label="Tastatur"], button[aria-label="Zur Tastatur wechseln"]').first().click().catch(() => {})
    },
    /** A text box placed with the button of the toolbar, at this height of the sheet. */
    box: async (y, text) => {
      const { page } = state
      await page.locator('button.tool-text-field').first().click()
      const sheet = await page.locator('.lw-drawing-board canvas').first().boundingBox()
      await page.mouse.click(sheet.x + 420, sheet.y + y)
      await page.waitForFunction(() => Boolean(document.activeElement?.closest('.note-text-field')), null, { timeout: 10_000 })
      await page.keyboard.type(text, { delay: 12 })
      await page.keyboard.press('Escape')
    },
    seesBox: (text) => state.page.locator('.note-text-field', { hasText: text }).first().waitFor({ state: 'visible', timeout: 12_000 }).then(() => true, () => false),
    shot: async (name) => { if (shots) await state.page.screenshot({ path: path.join(shots, `${name}.png`) }) },
  }
}
const stopped = async (label, screen, error) => {
  ok(`${label}: ran through`, false, String(error?.stack || error))
  await screen.page?.screenshot({ path: path.join(process.env.TMPDIR || '/tmp', `fanotes-typed-ink-${label}.png`) }).catch(() => undefined)
}
const age = (file) => fs.utimesSync(file, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000))

// 1 and 2: a converted note and a new one ------------------------------------------------------------------------------------
const profile = createProfile('fanotes-typed-ink-', { experimentalFanoteFormat: false })
fs.mkdirSync(path.join(profile.vault, 'Kurs'))
const desk = session(profile)
const archivesOnly = {}
try {
  await desk.start()
  await desk.page.evaluate(() => window.fanotes.createNote('Kurs', 'Alt'))
  await desk.open('Alt', 'Alt')
  await desk.type('Alter Text')
  await desk.draw(260)
  const oldInk = path.join(profile.vault, 'Kurs', 'Alt.famd')
  await desk.box(420, 'Alter Kasten')
  await until(() => {
    const data = fs.existsSync(oldInk) ? fs.readFileSync(oldInk, 'utf8') : null
    return data && strokesOf(data) === 1 && famd.parseFamd(data).payload.textFields?.[0]?.text === 'Alter Kasten'
  }, 'the old-format ink and text box', 20_000)
  await desk.quit()
  for (const name of ['Alt.md', 'Alt.famd']) age(path.join(profile.vault, 'Kurs', name))
  const config = path.join(profile.userData, 'config.json')
  const data = JSON.parse(fs.readFileSync(config, 'utf8'))
  data.settings.experimentalFanoteFormat = true
  fs.writeFileSync(config, JSON.stringify(data))

  await desk.start()
  await until(async () => (await filesOf(profile))['Alt.fanote']?.strokes === 1 && onlyArchives(await filesOf(profile)), 'the import', 90_000, 500)
  await desk.open('Alt', 'Alter Text')
  ok('converted: the drawing is there', await desk.seesInk())
  ok('converted: the text box is there beside it', await desk.seesBox('Alter Kasten') && (await boxesIn(profile, 'Alt.fanote')).join() === 'Alter Kasten', JSON.stringify(await boxesIn(profile, 'Alt.fanote')))
  await desk.shot('converted-box')
  await desk.draw(330)
  await inWorkingCopy(profile, 'Alter Text', 2, 'converted, a new stroke')
  const alt = await packed(async () => { const files = await filesOf(profile); return files['Alt.fanote']?.strokes === 2 ? files : null }, 'the second stroke')
  ok('converted: a new stroke goes into the archive, nothing beside it', Boolean(alt) && onlyArchives(alt), JSON.stringify(alt ?? await filesOf(profile)))

  const created = await desk.page.evaluate(() => window.fanotes.createNote('Kurs', 'Neu'))
  ok('a new note is an archive', created.relativePath === 'Kurs/Neu.md' && 'Neu.fanote' in await filesOf(profile), JSON.stringify(created.relativePath))
  await desk.open('Neu', 'Neu')
  ok('new: no drawing yet', await desk.seesInk(false))
  await desk.type('Neuer Text')
  await desk.draw(260)
  await inWorkingCopy(profile, 'Neuer Text', 1, 'new, the first stroke')
  await desk.box(420, 'Neuer Kasten')
  const neu = await packed(async () => { const files = await filesOf(profile); return files['Neu.fanote']?.strokes === 1 && files['Neu.fanote'].text.includes('Neuer Text') && (await boxesIn(profile, 'Neu.fanote')).join() === 'Neuer Kasten' ? files : null }, 'text, ink and text box')
  ok('new: text, drawing and text box are in one archive, nothing beside it', Boolean(neu) && onlyArchives(neu), JSON.stringify(neu ?? await filesOf(profile)))
  await desk.open('Alt', 'Alter Text')
  ok('converted: closed and opened again, the drawing is there', await desk.seesInk())
  await desk.open('Neu', 'Neuer Text')
  ok('new: closed and opened again, drawing and text box are there', await desk.seesInk() && await desk.seesBox('Neuer Kasten'))
  await desk.shot('reopened-new-box')
  await desk.quit()

  // The app could show the drawing from its own records (`.fanotes/assets`): another device has only the archives.
  for (const name of fs.readdirSync(path.join(profile.vault, 'Kurs'))) if (name.endsWith('.fanote')) archivesOnly[name] = fs.readFileSync(path.join(profile.vault, 'Kurs', name))
  await desk.start()
  await desk.open('Alt', 'Alter Text')
  ok('converted: after a restart the drawing is there', await desk.seesInk())
  await desk.shot('restart-converted')
  await desk.open('Neu', 'Neuer Text')
  ok('new: after a restart drawing and text box are there', await desk.seesInk() && await desk.seesBox('Neuer Kasten'))
  await desk.shot('restart-new')

  // Rename, move, delete, undo: the whole note, and never by the name of its handwriting.
  const refused = await desk.page.evaluate(() => Promise.all([window.fanotes.renameEntry('Kurs/Neu.famd', 'Weg.famd'), window.fanotes.trashEntry('Kurs/Alt.famd')].map((call) => call.then(() => 'done', () => 'refused'))))
  const whole = await filesOf(profile)
  ok('the handwriting of a note does not stand for the note', refused.join() === 'refused,refused' && whole['Neu.fanote']?.strokes === 1 && whole['Alt.fanote']?.strokes === 2, `${refused} ${JSON.stringify(whole)}`)
  const renamed = await desk.page.evaluate(() => window.fanotes.renameEntry('Kurs/Neu.md', 'Umbenannt'))
  const after = await filesOf(profile)
  ok('rename takes text and drawing', renamed === 'Kurs/Umbenannt.md' && after['Umbenannt.fanote']?.strokes === 1 && !('Neu.fanote' in after), JSON.stringify(after))
  fs.mkdirSync(path.join(profile.vault, 'Ziel'), { recursive: true })
  await desk.page.evaluate(() => window.fanotes.moveEntry('Kurs/Umbenannt.md', 'Ziel'))
  const target = await filesOf(profile, 'Ziel')
  ok('move takes text and drawing', target['Umbenannt.fanote']?.strokes === 1 && onlyArchives(target), JSON.stringify(target))
  await desk.quit()
} catch (error) { await stopped('notes', desk, error) } finally { await desk.stop(); profile.dispose() }

const other = createProfile('fanotes-typed-ink-b-', { experimentalFanoteFormat: true })
fs.mkdirSync(path.join(other.vault, 'Kurs'))
for (const [name, bytes] of Object.entries(archivesOnly)) fs.writeFileSync(path.join(other.vault, 'Kurs', name), bytes)
const second = session(other)
try {
  await second.start()
  await second.open('Alt', 'Alter Text')
  ok('a device with only the archives shows the drawing of the converted note', await second.seesInk())
  await second.open('Neu', 'Neuer Text')
  ok('and of the new one, with its text box', await second.seesInk() && await second.seesBox('Neuer Kasten'))
  await second.quit()
} catch (error) { await stopped('archives-only', second, error) } finally { await second.stop(); other.dispose() }

// 3: what an earlier version left beside the archives --------------------------------------------------------------------------
const box = { width: 1000, height: 1400 }
const stroke = (id, y) => ({ id, tool: 'pen', color: '#111111', width: 4, points: Array.from({ length: 20 }, (_, index) => ({ x: 0.15 + index * 0.02, y: y + (index % 4) * 0.004, pressure: 0.6 })) })
const companion = (text, strokes, updatedAt) => famd.serializeFamd(text, { updatedAt, ink: { version: 1, id: 'ink-lose', title: 'Tinte', paperStyle: 'blank', sourceWidth: box.width, sourceHeight: box.height, createdAt: updatedAt, updatedAt, strokes } }, 'v2')
const archive = async (title, text, held) => (await store.core.writeFanote({
  kind: 'markdown', title, created: '2026-12-03T08:00:00.000Z', modified: '2026-12-03T08:00:00.000Z', generator: store.generatorFor('2026.12.1'),
  entries: new Map([['note.md', Buffer.from(text)], ...(held ? [['note.famd', Buffer.from(held)]] : []), ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})).bytes
const broken = createProfile('fanotes-typed-ink-c-', { experimentalFanoteFormat: true })
fs.mkdirSync(path.join(broken.vault, 'Kurs'))
const put = (name, data) => { const file = path.join(broken.vault, 'Kurs', name); fs.writeFileSync(`${file}.tmp`, data); age(`${file}.tmp`); fs.renameSync(`${file}.tmp`, file) }
const [EARLY, LATE] = ['2026-12-04T10:00:00.000Z', '2026-12-05T10:00:00.000Z']
const body = (name) => `# ${name}\n\nText ${name}\n\n<!-- fanotes-ink:ink-lose -->\n`
put('Ohne.fanote', await archive('Ohne', body('Ohne'), null))
put('Ohne.famd', companion(body('Ohne'), [stroke('a', 0.2)], EARLY))
put('Gleich.fanote', await archive('Gleich', body('Gleich'), companion(body('Gleich'), [stroke('a', 0.2)], EARLY)))
put('Gleich.famd', companion(body('Gleich'), [stroke('a', 0.2)], EARLY))
put('Zwei.fanote', await archive('Zwei', body('Zwei'), companion(body('Zwei'), [stroke('a', 0.2), stroke('a2', 0.25)], EARLY)))
put('Zwei.famd', companion(body('Zwei'), [stroke('b', 0.3)], LATE))
// Here the two have a stroke in common, and each has one of its own. Strokes are told apart by how they were written.
const bent = (id, y, bend) => ({ ...stroke(id, y), points: stroke(id, y).points.map((point, index) => ({ ...point, y: point.y + (index * bend) / 1000, pressure: 0.4 + (index % (bend + 1)) * 0.05 })) })
put('Drei.fanote', await archive('Drei', body('Drei'), companion(body('Drei'), [bent('a', 0.2, 1), bent('a2', 0.3, 3)], EARLY)))
put('Drei.famd', companion(body('Drei'), [bent('a', 0.2, 1), bent('b', 0.45, 6)], LATE))
const third = session(broken)
try {
  await third.start()
  const files = await until(async () => { const now = await filesOf(broken); return onlyArchives(now) ? now : null }, 'the repair', 90_000, 500).catch(() => null)
  const now = files ?? await filesOf(broken)
  const copy = Object.keys(now).find((name) => name.startsWith('Zwei (Konflikt alte Datei '))
  ok('repair: nothing is left beside the archives and no note of handwriting alone appears', Boolean(files) && Object.keys(now).length === 5 && !Object.keys(now).some((name) => name.includes('Handschrift')), JSON.stringify(Object.keys(now)))
  ok('repair: the drawing went into the archive without one', now['Ohne.fanote']?.strokes === 1 && now['Ohne.fanote'].text === body('Ohne'))
  ok('repair: two drawings with nothing in common, the archive stays the note and the loose file is a conflict copy', now['Zwei.fanote']?.strokes === 2 && now[copy]?.strokes === 1, JSON.stringify(now))
  ok('repair: two drawings with a common stroke are put together, without a copy', now['Drei.fanote']?.strokes === 3 && !Object.keys(now).some((name) => name.startsWith('Drei (')), JSON.stringify(now))
  await third.open('Ohne', 'Text Ohne')
  ok('repair: the app shows the drawing from the archive', await third.seesInk())
  await third.shot('repaired')
  const rows = await third.page.locator('.file-tree__row:not([data-kind="folder"]) .file-tree__name').allInnerTexts()
  ok('repair: the sidebar has every note once and the conflict copy', ['Ohne', 'Gleich', 'Zwei', 'Drei'].every((name) => rows.filter((row) => row === name).length === 1) && rows.some((row) => row.startsWith('Zwei (Konflikt ')), JSON.stringify(rows))
  await third.draw(420)
  const drawn = await packed(async () => { const later = await filesOf(broken); return later['Ohne.fanote']?.strokes === 2 ? later : null }, 'a stroke after the repair')
  ok('repair: the next stroke goes into the archive', Boolean(drawn) && onlyArchives(drawn), JSON.stringify(drawn ?? await filesOf(broken)))
  await third.quit()
} catch (error) { await stopped('repair', third, error) } finally { await third.stop(); broken.dispose() }

// 4: where the import does not run (here: the format is switched off), the loose file goes with its note -------------------------
const waiting = createProfile('fanotes-typed-ink-d-', { experimentalFanoteFormat: false })
const inVault = (name) => path.join(waiting.vault, ...name.split('/'))
for (const folder of ['Kurs', 'Ziel']) fs.mkdirSync(inVault(folder))
fs.writeFileSync(inVault('Kurs/Lose.fanote'), await archive('Lose', body('Lose'), null))
fs.writeFileSync(inVault('Kurs/Lose.famd'), companion(body('Lose'), [stroke('a', 0.2)], EARLY))
// A PDF note with handwriting, and a loose text of the same name.
fs.writeFileSync(inVault('Kurs/Blatt.fanote'), (await store.core.writeFanote({
  kind: 'pdf', title: 'Blatt', created: '2026-12-03T08:00:00.000Z', modified: '2026-12-03T08:00:00.000Z', generator: store.generatorFor('2026.12.1'),
  entries: new Map([['document.pdf', makePdf()], ['note.famd', Buffer.from(companion('', [stroke('a', 0.2)], EARLY))], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})).bytes)
fs.writeFileSync(inVault('Kurs/Blatt.md'), '# Blatt\n\nText\n')
for (const name of ['Gelesen', 'Danach']) { fs.writeFileSync(inVault(`Kurs/${name}.md`), `# ${name}\n\nText ${name}\n`); age(inVault(`Kurs/${name}.md`)) }
const fourth = session(waiting)
try {
  await fourth.start()
  const call = (name, ...values) => fourth.page.evaluate(([method, args]) => window.fanotes[method](...args), [name, values])
  const inkOf = async (note) => { const ink = await call('readFamdInk', note).catch(() => null); return ink ? (typeof ink.drawingJson === 'string' ? JSON.parse(ink.drawingJson) : ink).strokes.length : 0 }
  // Looked at, not edited: the save of the page statistics when the note is left does not write the text file again. With a
  // new time each time, the importer took a note in the background for one somebody is at work on, and never got to it.
  const written = fs.statSync(inVault('Kurs/Gelesen.md')).mtimeMs
  await fourth.open('Gelesen', 'Text Gelesen')
  await sleep(4_500)
  await fourth.open('Danach', 'Text Danach')
  const counted = await until(() => call('readNotePageStats', 'Kurs/Gelesen.md'), 'the page statistics', 10_000, 200).catch(() => null)
  ok('a note that was only looked at: its statistics are saved and its file is not', Boolean(counted) && fs.statSync(inVault('Kurs/Gelesen.md')).mtimeMs === written, JSON.stringify({ statistics: Boolean(counted), age: Date.now() - fs.statSync(inVault('Kurs/Gelesen.md')).mtimeMs }))
  ok('loose: the app shows it with the note', await inkOf('Kurs/Lose.md') === 1)
  await call('renameEntry', 'Kurs/Lose.md', 'Anders')
  await call('moveEntry', 'Kurs/Anders.md', 'Ziel')
  ok('loose: rename and move take it along', fs.readdirSync(inVault('Ziel')).sort().join() === 'Anders.famd,Anders.fanote' && await inkOf('Ziel/Anders.md') === 1, fs.readdirSync(inVault('Ziel')).join())
  const token = await call('trashEntry', 'Ziel/Anders.md')
  const emptied = fs.readdirSync(inVault('Ziel')).join()
  await call('restoreTrashed', token)
  ok('loose: delete and undo too', emptied === '' && fs.readdirSync(inVault('Ziel')).sort().join() === 'Anders.famd,Anders.fanote', `${emptied} | ${fs.readdirSync(inVault('Ziel')).join()}`)
  ok('a PDF note has its handwriting', await inkOf('Kurs/Blatt.pdf') === 1)
  await call('renameEntry', 'Kurs/Blatt.md', 'Text zum Blatt')
  await call('trashEntry', 'Kurs/Text zum Blatt.md')
  ok('rename and delete of a text of the same name leave it there', await inkOf('Kurs/Blatt.pdf') === 1 && !fs.existsSync(inVault('Kurs/Text zum Blatt.famd')), fs.readdirSync(inVault('Kurs')).join())
  await fourth.quit()
} catch (error) { await stopped('loose', fourth, error) } finally { await fourth.stop(); waiting.dispose() }

// 5: loose handwriting the importer calls unclear is not the typed note's: the app does not show it there and, above all, no save of
// the app writes the note's text into it (the page statistics alone would, and the next import would take it for this note's).
const unsure = createProfile('fanotes-typed-ink-e-', { experimentalFanoteFormat: true })
const unsureFile = (name) => path.join(unsure.vault, ...name.split('/'))
fs.mkdirSync(unsureFile('Kurs'))
const place = (name, data) => { fs.writeFileSync(unsureFile(name), data); age(unsureFile(name)) }
const pdfArchive = async (title) => (await store.core.writeFanote({
  kind: 'pdf', title, created: '2026-12-03T08:00:00.000Z', modified: '2026-12-03T08:00:00.000Z', generator: store.generatorFor('2026.12.1'),
  entries: new Map([['document.pdf', makePdf()], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})).bytes
const FOREIGN = { 'Kurs/Zettel.famd': companion('', [stroke('fremd', 0.2)], EARLY), 'Kurs/Allein.famd': famd.serializeFamd('', { ...famd.parseFamd(companion('', [stroke('fremd', 0.2)], EARLY)).payload, pdfFrame: 2 }, 'v2') }
// Beside the archives of a text and of a PDF, no sign whose it is; and on a PDF that is not here.
place('Kurs/Zettel.fanote', await archive('Zettel', '# Zettel\n\nText Zettel\n', null))
place('Kurs/Zettel (PDF).fanote', await pdfArchive('Zettel'))
place('Kurs/Allein.fanote', await archive('Allein', '# Allein\n\nText Allein\n', null))
place('Kurs/Dritte.fanote', await archive('Dritte', '# Dritte\n\nText Dritte\n', null))
for (const [name, text] of Object.entries(FOREIGN)) place(name, text)
const untouched = () => Object.entries(FOREIGN).filter(([name, text]) => !fs.existsSync(unsureFile(name)) || fs.readFileSync(unsureFile(name), 'utf8') !== text).map(([name]) => name).join()
const fifth = session(unsure)
try {
  await fifth.start()
  const call = (name, ...values) => fifth.page.evaluate(([method, args]) => window.fanotes[method](...args), [name, values])
  for (const name of ['Zettel', 'Allein']) {
    await fifth.openPath(`Kurs/${name}.md`, `Text ${name}`)
    ok(`unclear, ${name}: the app does not show it with the text`, await fifth.seesInk(false) && await call('readFamdInk', `Kurs/${name}.md`) === null && await call('readNoteCompanion', `Kurs/${name}.md`).then((all) => !all?.ink))
    // Reading only. Leaving the note saves its page statistics.
    await sleep(4_500)
    await fifth.open('Dritte', 'Text Dritte')
    await sleep(1_500)
    const stats = await call('readNotePageStats', `Kurs/${name}.md`)
    ok(`unclear, ${name}: the page statistics are kept, not in the file`, Boolean(stats) && untouched() === '', JSON.stringify({ stats: Boolean(stats), changed: untouched() }))
    await fifth.openPath(`Kurs/${name}.md`, `Text ${name}`)
    await fifth.type(' getippt')
    await fifth.draw(260)
    const own = await packed(async () => { const now = (await filesOf(unsure))[`${name}.fanote`]; return now?.strokes === 1 && now.text.includes('getippt') ? now : null }, `${name}: text and a stroke`)
    ok(`unclear, ${name}: what is typed and drawn goes into the note's archive, not into the file`, Boolean(own) && untouched() === '', JSON.stringify({ own, changed: untouched() }))
    ok(`unclear, ${name}: it stands in the file list on its own`, await fifth.page.locator(`[data-path="Kurs/${name}.famd"]`).count() === 1)
    await call('mergeNoteTextFields', `Kurs/${name}.md`, { upserts: [], deletes: [] })
    await call('writeNoteLinks', `Kurs/${name}.md`, [])
    ok(`unclear, ${name}: nor do text boxes and links`, untouched() === '', untouched())
  }
  await fifth.quit()
  // The next start imports again: still nobody's.
  await fifth.start()
  await fifth.openPath('Kurs/Zettel.md', 'getippt')
  ok('unclear: the note has its own stroke after a restart', await fifth.seesInk() && (await call('readFamdInk', 'Kurs/Zettel.md'))?.drawingJson.includes('fremd') === false)
  await sleep(20_000)
  const files = await filesOf(unsure)
  ok('unclear: it stays where it is after the next import, and becomes neither note\'s', untouched() === '' && files['Zettel.fanote']?.strokes === 1 && files['Allein.fanote']?.strokes === 1 && files['Zettel (PDF).fanote']?.strokes === null && Object.keys(files).length === 6, JSON.stringify(files))
  await fifth.page.locator('button[aria-label="Einstellungen öffnen"]').first().click()
  await fifth.page.locator('.settings-nav button', { hasText: 'Experimentell' }).first().click()
  const list = fifth.page.locator('.fanote-format-devices', { hasText: 'Es ist unklar' }).first()
  const named = await list.innerText({ timeout: 15_000 }).catch(() => '')
  ok('unclear: Settings names both files', /Zettel\.famd/u.test(named) && /Allein\.famd/u.test(named), named)
  await fifth.shot('unclear-settings')
  await fifth.page.keyboard.press('Escape')
  // Rename, move and delete of the note leave it there.
  await call('renameEntry', 'Kurs/Allein.md', 'Umbenannt')
  await call('trashEntry', 'Kurs/Umbenannt.md')
  ok('unclear: rename and delete of the note leave it where it is', untouched() === '' && !fs.existsSync(unsureFile('Kurs/Umbenannt.famd')), fs.readdirSync(unsureFile('Kurs')).join())
  // A save of the statistics that carries text after all (it was refused once, and took in what was typed since) is an
  // edit: the importer leaves the note alone for as long as after any other.
  place('Kurs/Nebenher.md', '# Nebenher\n\nText Nebenher\n')
  await call('writeFile', 'Kurs/Nebenher.md', '# Nebenher\n\nText Nebenher, und getippt\n', { statisticsOnly: true })
  await sleep(3_000)
  let answer = null
  const pass = await until(async () => { answer = await fifth.page.evaluate((options) => window.fanotes.fanoteImport.run(options), { vault: crypto.createHash('sha256').update(fs.realpathSync(unsure.vault)).digest('hex').slice(0, 32), exclude: [] }); return answer.left ? answer : null }, 'an import run', 8_000, 300).catch(() => answer)
  ok('text saved along with the statistics counts as typed', pass.left?.some((entry) => entry.path === 'Kurs/Nebenher.md' && entry.reason === 'busy') && fs.existsSync(unsureFile('Kurs/Nebenher.md')), JSON.stringify(pass))
  await fifth.quit()
} catch (error) { await stopped('unclear', fifth, error) } finally { await fifth.stop(); unsure.dispose() }

// 6: a PDF that was converted here, and then files another device wrote for it: handwriting and side pages without the old strokes, and a
// new typed note of the same name. The handwriting is seen in the list and opens, no note takes it, and Settings goes on naming the pages.
const twin = createProfile('fanotes-typed-ink-f-', { experimentalFanoteFormat: true })
const twinFile = (name) => path.join(twin.vault, ...name.split('/'))
const SIDE = '.fanotes/pdf-side/Kurs/Plan.pdf.famd'
const later = (name, data) => { fs.mkdirSync(path.dirname(twinFile(name)), { recursive: true }); fs.writeFileSync(twinFile(name), data); age(twinFile(name)) }
const pagesWith = (id) => famd.serializeFamd('', { updatedAt: EARLY, ink: { schemaVersion: 1, kind: 'fanotes-pdf-side-pages', pdf: 'Kurs/Plan.pdf', updatedAt: EARLY, ink: [{ page: 1, width: 595, height: 842, ink: { sourceWidth: 595, sourceHeight: 842, strokes: [stroke(id, 0.3)] } }] } }, 'v1')
later('Kurs/Plan.pdf', makePdf())
later('Kurs/Plan.famd', companion('', [stroke('alt', 0.2)], EARLY))
later(SIDE, pagesWith('seite-alt'))
const sixth = session(twin)
try {
  await sixth.start()
  await until(() => fs.existsSync(twinFile('Kurs/Plan.fanote')) && !fs.existsSync(twinFile('Kurs/Plan.famd')) && !fs.existsSync(twinFile(SIDE)), 'the PDF is converted', 60_000, 300)
  await sixth.quit()
  const LATE_FILES = { 'Kurs/Plan.famd': companion('', [stroke('neu', 0.4)], LATE), [SIDE]: pagesWith('seite-neu') }
  for (const [name, text] of Object.entries(LATE_FILES)) later(name, text)
  const same = () => Object.entries(LATE_FILES).filter(([name, text]) => !fs.existsSync(twinFile(name)) || fs.readFileSync(twinFile(name), 'utf8') !== text).map(([name]) => name).join()
  await sixth.start()
  // Now, so it is open while it is still loose: it is converted 15 s after its last change.
  fs.writeFileSync(twinFile('Kurs/Plan.md'), '# Plan\n\nText Plan\n')
  const call = (name, ...values) => sixth.page.evaluate(([method, args]) => window.fanotes[method](...args), [name, values])
  const row = (name) => sixth.page.locator(`[data-path="${name}"]`).first()
  await sixth.openPath('Kurs/Plan.md', 'Text Plan')
  const shown = await until(async () => await row('Kurs/Plan.famd').count() === 1 && await row('Kurs/Plan.pdf').count() === 1, 'three rows', 20_000, 300).then(() => true, () => false)
  ok('converted PDF: the text, the PDF and the loose handwriting stand in the list', shown, await sixth.page.locator('[data-path^="Kurs/"]').evaluateAll((all) => all.map((one) => one.dataset.path).join()))
  ok('converted PDF: the text does not show the handwriting', await sixth.seesInk(false) && await call('readFamdInk', 'Kurs/Plan.md') === null)
  const looseText = () => (fs.existsSync(twinFile('Kurs/Plan.md')) ? fs.readFileSync(twinFile('Kurs/Plan.md'), 'utf8') : null)
  ok('converted PDF: that was the loose text', looseText() !== null)
  // The app opened the handwriting by itself at the start, as the first page of the list, and wrote that page's own statistics.
  await sleep(2_000)
  const page = fs.readFileSync(twinFile('Kurs/Plan.famd'), 'utf8')
  const contentOf = (source) => { const { markdown, payload: { pageStats, updatedAt, worksheets, ...rest } } = famd.parseFamd(source); return JSON.stringify([markdown, rest]) }
  ok('converted PDF: the page of the handwriting has its strokes and no text', contentOf(page) === contentOf(LATE_FILES['Kurs/Plan.famd']), page)
  LATE_FILES['Kurs/Plan.famd'] = page
  await sixth.type(' getippt')
  ok('converted PDF: what is typed is saved, and not into the handwriting', await until(() => looseText()?.includes('getippt'), 'the loose text', 10_000, 100).then(() => true, () => false) && same() === '', JSON.stringify({ text: looseText(), changed: same() }))
  // Then the text becomes an archive of another name, in the open window.
  const own = await until(async () => (await filesOf(twin))['Plan (Markdown).fanote'], 'the text is converted', 60_000, 500).catch(() => null)
  await sleep(3_000)
  ok('converted PDF: the text is converted without the handwriting', Boolean(own?.text.includes('getippt')) && !own.strokes && same() === '', JSON.stringify({ own, changed: same() }))
  ok('converted PDF: and still does not show it', await sixth.seesInk(false) && await call('readFamdInk', 'Kurs/Plan (Markdown).md') === null && await call('readFamdInk', 'Kurs/Plan.md') === null)
  await sixth.draw(300)
  await sixth.box(420, 'Kasten')
  const drawn = await packed(async () => { const now = (await filesOf(twin))['Plan (Markdown).fanote']; return now?.strokes === 1 && (await boxesIn(twin, 'Plan (Markdown).fanote')).join() === 'Kasten' ? now : null }, 'Plan: a stroke and a text box')
  ok('converted PDF: its own stroke and box go into its own archive', Boolean(drawn) && same() === '', JSON.stringify({ drawn, changed: same() }))
  await sixth.shot('twin-text')
  const strokeIds = async (note) => { const ink = await call('readFamdInk', note).catch(() => null); return ink ? (typeof ink.drawingJson === 'string' ? JSON.parse(ink.drawingJson) : ink).strokes.map((one) => one.id).join() : null }
  ok('converted PDF: the PDF shows its own handwriting', await strokeIds('Kurs/Plan.pdf') === 'alt', await strokeIds('Kurs/Plan.pdf'))
  await sixth.openPath('Kurs/Plan.famd')
  ok('converted PDF: the loose handwriting opens as a page', await sixth.seesInk() && await strokeIds('Kurs/Plan.famd') === 'neu')
  await sixth.shot('twin-handwriting')
  const settings = async () => {
    await sixth.page.locator('button[aria-label="Einstellungen öffnen"]').first().click()
    await sixth.page.locator('.settings-nav button', { hasText: 'Experimentell' }).first().click()
    const text = await until(async () => { const all = (await sixth.page.locator('.fanote-format-devices').allInnerTexts()).join('\n'); return all.includes(SIDE) ? all : null }, 'the side pages in Settings', 40_000, 500).catch(() => '')
    await sixth.shot('twin-settings')
    await sixth.page.keyboard.press('Escape')
    return text
  }
  const says = (text) => text.includes(`Kurs/Plan.pdf\n`) && text.includes(`„${SIDE}“`)
  const first = await settings()
  ok('converted PDF: Settings names the PDF and the file of its side pages', says(first), first)
  await sixth.quit()
  await sixth.start()
  const again = await settings()
  ok('converted PDF: and again after a restart', says(again) && fs.readFileSync(twinFile(SIDE), 'utf8') === LATE_FILES[SIDE], again)
  await sixth.quit()
} catch (error) { await stopped('twin', sixth, error) } finally { await sixth.stop(); twin.dispose() }

console.log(`handwriting of typed notes in the app: ${failed() ? `${failed()} failed` : 'ok'}`)
process.exit(failed() ? 1 : 0)
