// The version history of `.fanote` notes in the real app: versions of the archive are listed beside the text versions,
// also those kept under a former name; one is restored with its handwriting and pictures after the current state was
// kept; versions of a deleted note open as a new note; a rename and a deletion with undo lose none; a note with more than
// 16 MB of handwriting is kept before a restore. Text versions: a deleted note keeps all of them over a restart and its
// clean-up, and they open as a new note; an undo gives them back without those of a note that had the name meanwhile. Electron under Xvfb, temp profile, synthetic vault.
// Needs `npx vite build` first. FANOTES_SHOTS=<folder> keeps pictures.
import crypto from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const textHistory = require('../electron/note-history.cjs')
const famd = require('../electron/famd.cjs')
const { FanoteVault } = require('../electron/fanote-mount.cjs')
const { connect, createProfile, createReporter, describeApp, dismissNotices, launch, makePdf, openFile, quit, sleep, stop, until, waitPdfRendered } = await import('./lib/desktop-flow.mjs')

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_000, previewIdleMs: 600_000 })
const { ok, failed } = createReporter()
const profile = createProfile('fanotes-versions-', { experimentalFanoteFormat: true })
const shots = process.env.FANOTES_SHOTS || null
const file = (relative) => path.join(profile.vault, ...relative.split('/'))
const historyOf = (relative) => path.join(profile.vault, '.fanotes', 'history', crypto.createHash('sha1').update(relative).digest('hex'))
const utf8 = (value) => new TextEncoder().encode(value)
const MARK = '<!-- fanotes-ink:11111111-2222-4333-8444-555555555555 -->'
const inkOf = (id) => ({ id: '11111111-2222-4333-8444-555555555555', strokes: [{ id, points: [{ x: 0.1, y: 0.1, p: 0.5 }, { x: 0.3, y: 0.2, p: 0.6 }], color: '#112233', width: 2, tool: 'pen' }], sourceWidth: 800, sourceHeight: 1000 })
const note = (text, stroke, extra = {}) => ({ 'note.md': `${text}\n\n${MARK}\n`, 'note.famd': famd.serializeFamd(`${text}\n\n${MARK}\n`, { ink: inkOf(stroke), updatedAt: '2026-12-01T08:00:00.000Z' }), ...extra })
const archive = async (created, entries) => (await store.core.writeFanote({
  kind: 'document.pdf' in entries ? 'pdf' : 'markdown', title: 'N', created, modified: created, generator: store.generatorFor('2026.12.1'),
  entries: new Map([...Object.entries(entries).map(([name, data]) => [name, typeof data === 'string' ? utf8(data) : new Uint8Array(data)]), ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})).bytes
const keeper = Object.assign(Object.create(FanoteVault.prototype), { options: {}, lastSnapshotAt: new Map() })
const keep = async (relative, created, entries) => {
  const bytes = await archive(created, entries)
  await keeper.snapshotPrevious(profile.vault, file(relative), bytes, store.core.openFanote(bytes).manifest, { force: true })
}
const put = async (relative, created, entries) => { fs.mkdirSync(path.dirname(file(relative)), { recursive: true }); fs.writeFileSync(file(relative), await archive(created, entries)) }
const read = async (relative) => {
  const { archive: opened } = await store.readFanoteFile(file(relative))
  const has = (name) => opened.names.includes(name)
  const ink = has('note.famd') ? famd.parseFamd(new TextDecoder().decode(await opened.read('note.famd'))).payload?.ink : null
  return { names: opened.names, text: has('note.md') ? new TextDecoder().decode(await opened.read('note.md')) : '', strokes: ((typeof ink === 'string' ? JSON.parse(ink) : ink)?.strokes ?? []).map((stroke) => stroke.id) }
}

const [mine, deleted, big] = ['2026-11-01T08:00:00.000Z', '2026-11-02T08:00:00.000Z', '2026-11-03T08:00:00.000Z']
// `Alt` was renamed to `Neu` by a version that left its history behind.
await keep('Fach/Alt.fanote', mine, note('Fassung unter dem alten Namen', 'old-stroke', { 'pictures/bild1.json': '{}' }))
await put('Fach/Neu.fanote', mine, note('Fassung von heute', 'new-stroke'))
await keep('Fach/Weg.fanote', deleted, note('Text der gelöschten Notiz', 'gone-stroke'))
await put('Fach/Gross.fanote', big, { 'note.md': 'Gross\n', 'note.famd': famd.serializeFamd('Gross\n', { ink: { ...inkOf('big'), title: 'x'.repeat(17 * 1024 * 1024) }, updatedAt: big }) })
// A PDF note: its versions hold the handwriting and the PDF.
const paper = makePdf(['[0 0 595 842]'], 'Blatt')
const pdfNote = (stroke) => ({ 'document.pdf': paper, 'note.famd': famd.serializeFamd(`# Blatt\n\n${MARK}\n`, { ink: inkOf(stroke), updatedAt: '2026-12-01T08:00:00.000Z' }) })
const sheet = '2026-11-04T08:00:00.000Z'
await keep('Fach/Blatt.fanote', sheet, pdfNote('old-pdf-stroke'))
await put('Fach/Blatt.fanote', sheet, pdfNote('new-pdf-stroke'))
const [{ id: sheetVersion }] = JSON.parse(fs.readFileSync(path.join(historyOf('Fach/Blatt.fanote'), 'fanote-index.json'), 'utf8')).snapshots
// A note with a weekly and a 12-hour text version; writing in it adds the next one.
const [short, namesake] = ['2026-11-05T08:00:00.000Z', '2026-11-06T08:00:00.000Z']
const HOUR = 60 * 60 * 1000
await put('Fach/Kurz.fanote', short, { 'note.md': 'Stand vom Mittwoch\n' })
await textHistory.recordNoteHistorySnapshot(profile.vault, 'Fach/Kurz.md', 'Stand vom Montag\n', { now: Date.now() - 30 * HOUR, noteCreated: short })
await textHistory.recordNoteHistorySnapshot(profile.vault, 'Fach/Kurz.md', 'Stand vom Dienstag\n', { now: Date.now() - 15 * HOUR, noteCreated: short })
const kurzIndex = path.join(historyOf('Fach/Kurz.md'), 'index.json')
const kurzVersions = () => { try { return JSON.parse(fs.readFileSync(kurzIndex, 'utf8')).snapshots } catch { return [] } }

/** A version in the list by its id: right after another note was chosen, the list still shows the one before for a moment. */
const entryOf = (inside, id) => inside.locator(`.bb-entry[data-entry-key*="${id}"]`)

let app
let browser
let page
try {
  app = launch(profile)
  ;({ browser, page } = await connect(app))
  await dismissNotices(page)

  await openFile(page, 'Neu', 'Fach')
  await until(async () => /Fassung von heute/u.test(await page.locator('.cm-content').first().innerText().catch(() => '')), 'the open note', 30_000)
  await sleep(2_000)
  await page.keyboard.press('Control+p')
  await page.locator('.command-palette input').first().fill('Versionsverlauf')
  await page.locator('.palette-results button', { hasText: 'Versionsverlauf' }).first().click()
  const dialog = page.locator('.backup-browser')
  const entry = dialog.locator('.bb-entry', { hasText: 'früher „Fach/Alt“' })
  await entry.waitFor({ state: 'visible', timeout: 20_000 })
  ok('FN-28/29: the version kept under the former name is in the history of the note', await entry.count() === 1)
  await entry.click()
  await until(async () => /alten Namen/u.test(await dialog.locator('.bb-text').innerText().catch(() => '')), 'the preview', 20_000)
  ok('its text and handwriting are shown', await dialog.locator('.bb-ink').count() === 1)
  if (shots) await page.screenshot({ path: path.join(shots, 'versions.png') })
  await dialog.getByText('Wiederherstellen…').click()
  await dialog.getByText('Ja, wiederherstellen').click()
  const back = await until(async () => { const now = await read('Fach/Neu.fanote'); return /alten Namen/u.test(now.text) && now.strokes.includes('old-stroke') ? now : null }, 'the restored note on disk', 40_000, 500).catch(() => null)
  const now = back ?? await read('Fach/Neu.fanote')
  ok('it is restored with its handwriting', Boolean(back), JSON.stringify(now))
  ok('and the picture the note had lost', now.names.includes('pictures/bild1.json'), now.names.join())
  const kept = await page.evaluate(async () => { const list = await window.fanotes.listNoteHistory('Fach/Neu.md'); return Promise.all(list.map(({ id }) => window.fanotes.readNoteHistory('Fach/Neu.md', id))) })
  ok('the state before is in the history, with its handwriting', kept.some((item) => /von heute/u.test(item.content) && /new-stroke/u.test(JSON.stringify(famd.parseFamd(item.companion ?? '').payload?.ink ?? ''))), kept.length)

  const row = dialog.locator('.bb-others .bb-note', { hasText: 'Weg' })
  ok('the versions of the deleted note are listed, those of the renamed one are not', await row.count() === 1 && await dialog.locator('.bb-others .bb-note').count() === 1, await dialog.locator('.bb-others').innerText().catch(() => ''))
  await row.click()
  await until(async () => /gelöschten Notiz/u.test(await dialog.locator('.bb-text').innerText().catch(() => '')), 'the preview of the deleted note', 20_000)
  if (shots) await page.screenshot({ path: path.join(shots, 'without-note.png') })
  await dialog.getByText('Als neue Notiz', { exact: true }).click()
  const copy = await until(() => fs.readdirSync(file('Fach')).find((name) => /^Weg \(Version .*\.fanote$/u.test(name)), 'the new note', 20_000)
  const copied = await read(`Fach/${copy}`)
  ok('FN-28: it opens as a new note with its handwriting', /gelöschten Notiz/u.test(copied.text) && copied.strokes.includes('gone-stroke'), JSON.stringify(copied))
  await until(async () => /gelöschten Notiz/u.test(await page.locator('.cm-content').first().innerText().catch(() => '')), 'the new note in the editor', 20_000)

  const before = await page.evaluate(() => window.fanotes.listNoteHistory('Fach/Neu.md', { archive: true }))
  const renamed = await page.evaluate(() => window.fanotes.renameEntry('Fach/Neu.md', 'Anders.md'))
  const after = await page.evaluate((target) => window.fanotes.listNoteHistory(target, { archive: true }), renamed)
  ok('FN-29: a rename loses no version', before.length > 1 && before.every(({ createdAt }) => after.some((item) => item.createdAt === createdAt)), `${before.length} -> ${after.length}`)
  ok('FN-29: the versions of the archive move to its new name', fs.existsSync(path.join(historyOf('Fach/Anders.fanote'), 'fanote-index.json')) && !fs.existsSync(historyOf('Fach/Neu.fanote')))
  const token = await page.evaluate((target) => window.fanotes.trashEntry(target), renamed)
  ok('the versions stay when the note is deleted', fs.existsSync(historyOf('Fach/Anders.fanote')) && await page.evaluate(async () => (await window.fanotes.listOtherNoteHistories()).some((item) => item.path === 'Fach/Anders.fanote')))
  await page.evaluate((value) => window.fanotes.restoreTrashed(value), token)
  const undone = await page.evaluate((target) => window.fanotes.listNoteHistory(target, { archive: true }), renamed)
  ok('and are all there after the undo', undone.length >= after.length, `${after.length} -> ${undone.length}`)

  await dialog.locator('button[aria-label="Schließen"], button[title="Schließen"]').first().click({ timeout: 3_000 }).catch(() => page.keyboard.press('Escape'))
  await openFile(page, 'Blatt', 'Fach')
  await waitPdfRendered(page)
  await page.keyboard.press('Control+p')
  await page.locator('.command-palette input').first().fill('Versionsverlauf')
  await page.locator('.palette-results button', { hasText: 'Versionsverlauf' }).first().click()
  await entryOf(dialog, sheetVersion).click({ timeout: 20_000 })
  await until(async () => await dialog.locator('.bb-ink').count() === 1, 'the preview of the PDF version', 20_000)
  await dialog.getByText('Wiederherstellen…').click()
  await dialog.getByText('Ja, wiederherstellen').click()
  const sheetBack = await until(async () => { const note = await read('Fach/Blatt.fanote'); return note.strokes.includes('old-pdf-stroke') ? note : null }, 'the restored PDF note on disk', 40_000, 500).catch(() => null)
  ok('a version of a PDF note is restored with its handwriting', Boolean(sheetBack), JSON.stringify(sheetBack ?? await read('Fach/Blatt.fanote')))
  const { archive: sheetNow } = await store.readFanoteFile(file('Fach/Blatt.fanote'))
  ok('its PDF is the same, byte for byte, and it is still the same note', paper.equals(Buffer.from(await sheetNow.read('document.pdf'))) && sheetNow.manifest.created === sheet, sheetNow.manifest.created)
  const sheetKept = await page.evaluate(async () => { const list = await window.fanotes.listNoteHistory('Fach/Blatt.famd'); return Promise.all(list.map(({ id }) => window.fanotes.readNoteHistory('Fach/Blatt.famd', id))) })
  ok('the handwriting it had before is in the history', sheetKept.some((item) => JSON.stringify(famd.parseFamd(item.companion ?? item.content ?? '').payload?.ink ?? '').includes('new-pdf-stroke')), sheetKept.length)

  const large = await page.evaluate(async () => { await window.fanotes.keepNoteHistoryPoint('Fach/Gross.md'); const [first] = await window.fanotes.listNoteHistory('Fach/Gross.md'); return (await window.fanotes.readNoteHistory('Fach/Gross.md', first.id)).companion?.length ?? 0 })
  ok('FN-04: more than 16 MB of handwriting are kept before a restore', large > 17 * 1024 * 1024, large)

  await dialog.locator('button[aria-label="Schließen"], button[title="Schließen"]').first().click({ timeout: 3_000 }).catch(() => page.keyboard.press('Escape'))
  await openFile(page, 'Kurz', 'Fach')
  await until(async () => /Mittwoch/u.test(await page.locator('.cm-content').first().innerText().catch(() => '')), 'the short note', 30_000)
  await page.locator('.cm-content').first().click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type('und heute geschrieben')
  await until(async () => /heute geschrieben/u.test((await read('Fach/Kurz.fanote')).text), 'the typed words on disk', 40_000, 500)
  const written = kurzVersions()
  ok('writing keeps a text version that names its note', written.length === 3 && written.every(({ noteCreated }) => noteCreated === short), JSON.stringify(written))

  // Deleted, the name taken by another note with a version of its own, that one deleted too, then the undo of the first.
  const first = await page.evaluate(() => window.fanotes.trashEntry('Fach/Kurz.md'))
  await put('Fach/Kurz.fanote', namesake, { 'note.md': 'Ganz andere Notiz\n' })
  await page.evaluate(async () => { await window.fanotes.keepNoteHistoryPoint('Fach/Kurz.md') })
  const shown = await page.evaluate(async () => ({ own: await Promise.all((await window.fanotes.listNoteHistory('Fach/Kurz.md')).map(async ({ id }) => (await window.fanotes.readNoteHistory('Fach/Kurz.md', id)).content)), without: (await window.fanotes.listOtherNoteHistories()).find((row) => row.path?.startsWith('Fach/Kurz.'))?.versions.filter(({ id }) => id.startsWith('text.')).length }))
  ok('its history shows its own version only, those of the deleted note are listed without a note', shown.own.length === 1 && /andere Notiz/u.test(shown.own[0]) && shown.without === 3, JSON.stringify(shown))
  await page.evaluate(() => window.fanotes.trashEntry('Fach/Kurz.md'))
  ok('the other note kept a version under the same name', kurzVersions().some(({ noteCreated }) => noteCreated === namesake), kurzVersions().length)
  await page.evaluate((value) => window.fanotes.restoreTrashed(value), first)
  ok('the undo gives the note its own text versions back, and only those', JSON.stringify(kurzVersions().map(({ id }) => id)) === JSON.stringify(written.map(({ id }) => id)), kurzVersions().length)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))

  const kurz = page.locator('.file-tree__row:not([data-kind="folder"])', { has: page.getByText('Kurz', { exact: true }).and(page.locator('.file-tree__name')) }).first()
  await kurz.click({ button: 'right', timeout: 20_000 })
  await page.locator('[role=menuitem], .context-menu button', { hasText: 'In Papierkorb' }).first().click()
  await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
  await until(() => !fs.existsSync(file('Fach/Kurz.fanote')), 'the note in the trash', 20_000)
  await page.locator('.toast-action', { hasText: 'Rückgängig' }).first().waitFor({ state: 'visible', timeout: 20_000 })
  await quit(app, page)
  await stop(app, browser)
  // Three days later: the 12-hour versions are over their time.
  if (fs.existsSync(kurzIndex)) fs.writeFileSync(kurzIndex, JSON.stringify({ ...JSON.parse(fs.readFileSync(kurzIndex, 'utf8')), snapshots: kurzVersions().map((entry) => ({ ...entry, createdAt: new Date(Date.parse(entry.createdAt) - 72 * HOUR).toISOString() })) }))
  app = launch(profile)
  ;({ browser, page } = await connect(app))
  await dismissNotices(page)
  await openFile(page, 'Neu', 'Fach').catch(() => openFile(page, 'Anders', 'Fach'))
  await sleep(4_000)
  await page.keyboard.press('Control+p')
  await page.locator('.command-palette input').first().fill('Versionsverlauf')
  await page.locator('.palette-results button', { hasText: 'Versionsverlauf' }).first().click()
  const again = page.locator('.backup-browser')
  const gone = again.locator('.bb-others .bb-note', { hasText: 'Kurz' })
  await gone.first().waitFor({ state: 'visible', timeout: 20_000 }).catch(() => undefined)
  ok('after a restart every text version of the deleted note is there', kurzVersions().length === 3 && await gone.count() === 1, `${kurzVersions().length} ${await again.locator('.bb-others').innerText().catch(() => '')}`)
  await gone.click()
  await entryOf(again, written[1].id).click({ timeout: 20_000 })
  const found = await until(async () => /vom Dienstag/u.test(await again.locator('.bb-text').innerText().catch(() => '')), 'the 12-hour version', 20_000).then(() => true, () => false)
  ok('its 12-hour version is shown', found)
  if (shots) await page.screenshot({ path: path.join(shots, 'text-versions.png') })
  await again.getByText('Als neue Notiz', { exact: true }).click()
  const reopened = await until(() => fs.readdirSync(file('Fach')).find((name) => /^Kurz \(Version .*\.fanote$/u.test(name)), 'the new note of the text version', 20_000)
  ok('and opens as a new note', /vom Dienstag/u.test((await read(`Fach/${reopened}`)).text), reopened)
  await quit(app, page)
} catch (error) {
  ok('ran through', false, String(error?.stack || error))
  if (app) console.log(describeApp(app))
  if (shots) await page?.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => undefined)
} finally {
  if (app) await stop(app, browser).catch(() => undefined)
  profile.dispose()
}
if (failed()) process.exit(1)
console.log('note versions app ok')
