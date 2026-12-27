// Real Electron check for "PDF einfügen" into an existing note (Electron under Xvfb, temp profile, synthetic vault):
//   - a PDF dropped on a text note opens the page dialog; a range becomes a PDF worksheet at the dropped text position,
//     drawn by the worksheet layer, with its own PDF of only those pages on disk and the note's text untouched
//   - "Rückgängig" takes marker and files away again; the menu entry picks a file; "Als Bilder" makes picture worksheets
//   - removing inserted pages is undoable; renaming the note keeps the pages
//   - a pasted PDF on a PDF note appends its pages: old pages, their text fields and the .famd stay as they were, the
//     previous PDF is kept and restored by the toast; a PDF that changed on disk is never overwritten
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib'
import { captureDownload, connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFile, root, sleep, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) {
  console.log(`pdf insert desktop: skipped (${skipReason})`)
  process.exit(77)
}
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch {
  console.log('pdf insert desktop: skipped (no playwright-core; set PLAYWRIGHT_CORE)')
  process.exit(77)
}

const { ok, failed, count } = createReporter()
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const pageWidths = async (file) => (await PDFDocument.load(fs.readFileSync(file))).getPages().map((page) => Math.round(page.getWidth()))

const profile = createProfile('pdf-insert-')
const NOTE = '# Notiz\n\nErste Zeile.\n\nZweite Zeile.\n\nDritte Zeile.\n'
fs.writeFileSync(path.join(profile.vault, 'Notiz.md'), NOTE)
// The PDF to insert: five pages, each a different width, so the pages in a result are told apart by size.
const source = makePdf(['[0 0 300 400]', '[0 0 310 400]', '[0 0 320 400]', '[0 0 330 400]', '[0 0 340 400]'], 'Quelle')
const sourcePath = path.join(profile.temporary, 'Quelle.pdf')
fs.writeFileSync(sourcePath, source)
// A PDF note with a text field on its page 2.
const skript = makePdf(['[0 0 595 842]', '[0 0 595 842]'], 'Skript')
fs.writeFileSync(path.join(profile.vault, 'Skript.pdf'), skript)
const famdBody = famd.serializeFamd('', { ...famd.emptyFamdPayload(), textFields: [{ id: 'tf-keep', page: 2, x: 0.2, y: 0.3, width: 0.4, text: 'Meine Notiz', fontSize: 16, color: '#112233', updatedAt: 1760000000000 }] })
fs.writeFileSync(path.join(profile.vault, 'Skript.famd'), famdBody)
// A handwriting (.famd) note: no Markdown file beside it, one text box on it.
const SKETCH_AT = '2026-11-24T10:00:00.000Z'
const sketchInk = {
  schemaVersion: 1, title: 'Seite', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1400, createdAt: SKETCH_AT, updatedAt: SKETCH_AT,
  strokes: [{ color: '#202333', baseWidth: 3.5, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 30 }, (_u, k) => ({ x: 0.1 + k * 0.01, y: 0.5 + Math.sin(k / 3) * 0.01, t: k * 8, pressure: 0.5 })) }],
}
fs.writeFileSync(path.join(profile.vault, 'Skizze.famd'), famd.serializeFamd('', { ...famd.emptyFamdPayload(SKETCH_AT), ink: sketchInk, textFields: [{ id: 'tf-skizze', page: 1, x: 0.3, y: 0.2, width: 0.4, text: 'Skizze bleibt', fontSize: 16, color: '#334455', updatedAt: 1760000000000 }] }))

const worksheetDir = path.join(profile.vault, '.fanotes', 'worksheets')
const sheetIds = () => (fs.existsSync(worksheetDir) ? fs.readdirSync(worksheetDir).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5)) : [])
const sheetJson = (id) => JSON.parse(fs.readFileSync(path.join(worksheetDir, `${id}.json`), 'utf8'))
const noteText = (name) => fs.readFileSync(path.join(profile.vault, name), 'utf8')
const markerIds = (text) => [...text.matchAll(/<!-- fanotes-worksheet:([a-zA-Z0-9_-]+) -->/gu)].map((match) => match[1])
const withoutMarkers = (text) => text.replace(/\n*<!-- fanotes-worksheet:[a-zA-Z0-9_-]+ -->\n?/gu, '')

const sendPdf = (page, kind, selector, point) => page.evaluate(async ({ base64, kind: how, selector: query, point: where }) => {
  const data = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
  const transfer = new DataTransfer()
  transfer.items.add(new File([data], 'Quelle.pdf', { type: 'application/pdf' }))
  const target = document.querySelector(query) ?? document.body
  if (how === 'paste') target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
  else target.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true, clientX: where?.x ?? 0, clientY: where?.y ?? 0 }))
}, { base64: source.toString('base64'), kind, selector, point })

const clickToast = async (page, text) => {
  await until(() => page.locator('.toast .toast-action', { hasText: text }).count().then((n) => n > 0), `toast action ${text}`)
  // The newest toast: an older one (the insert's) may still be on screen.
  await page.locator('.toast .toast-action', { hasText: text }).last().click()
}
const dialogOpen = (page) => until(() => page.locator('.insert-pdf-dialog').count().then((n) => n > 0), 'insert dialog')
const dialogGone = (page) => until(() => page.locator('.insert-pdf-dialog').count().then((n) => n === 0), 'insert dialog closed', 60_000)
const noteTop = (page) => page.evaluate(() => document.querySelector('.cm-content')?.getBoundingClientRect().top ?? 0)

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await page.setViewportSize({ width: 1280, height: 900 }).catch(() => {})
  await dismissNotices(page)

  // ---- A text note: drop at a text position --------------------------------------------------------------------
  await openFile(page, 'Notiz')
  await page.waitForSelector('.cm-content')
  const lineBox = await page.evaluate(() => {
    const line = [...document.querySelectorAll('.cm-line')].find((node) => node.textContent?.includes('Zweite Zeile'))
    const rect = line?.getBoundingClientRect()
    return rect ? { x: rect.left + 20, y: rect.top + rect.height / 2 } : null
  })
  ok('the note shows its second line', Boolean(lineBox))
  await sendPdf(page, 'drop', '.cm-content', lineBox)
  await dialogOpen(page)
  ok('a dropped PDF opens the dialog with its page count', /5 Seiten/u.test(await page.locator('.insert-pdf-dialog').innerText()))
  ok('a text note offers pages and pictures', await page.locator('input[name="insert-pdf-mode"]').count() === 2)
  const range = page.locator('.insert-pdf-range')
  await range.fill('9')
  ok('a page outside the PDF is an error and cannot be confirmed', /1 bis 5/u.test(await page.locator('.insert-pdf-note').innerText()) && await page.locator('.insert-pdf-dialog .primary-button').isDisabled())
  await range.fill('2-3')
  ok('a range shows what will be inserted', /2 von 5 Seiten \(2-3\)/u.test(await page.locator('.insert-pdf-note').innerText()))
  await page.locator('.insert-pdf-dialog .primary-button').click()
  await dialogGone(page)
  await until(() => page.locator('.worksheet-pdf-page').count().then((n) => n === 2), 'two worksheet pages')
  ok('the chosen pages are laid out as real pages of the note', true)
  const firstIds = sheetIds()
  ok('one worksheet was stored', firstIds.length === 1, JSON.stringify(firstIds))
  const first = sheetJson(firstIds[0])
  ok('it is a PDF worksheet named after the file and the pages', first.kind === 'pdf' && /Quelle \(S\. 2-3\)/u.test(first.title), first.title)
  const storedWidths = await pageWidths(path.join(worksheetDir, `${firstIds[0]}.pdf`))
  ok('the stored PDF holds exactly pages 2 and 3 of the source', storedWidths.join() === '310,320', storedWidths.join())
  await until(() => markerIds(noteText('Notiz.md')).length === 1, 'marker saved')
  const saved = noteText('Notiz.md')
  const markerAt = saved.indexOf('fanotes-worksheet')
  ok('the marker sits after the dropped-on line, before the next one', markerAt > saved.indexOf('Zweite Zeile.') && markerAt < saved.indexOf('Dritte Zeile.'), saved)
  ok('the note text is untouched', withoutMarkers(saved).replace(/\n+/gu, '\n') === NOTE.replace(/\n+/gu, '\n'), JSON.stringify(withoutMarkers(saved)))
  const painted = await until(() => page.evaluate(() => [...document.querySelectorAll('.worksheet-pdf-page canvas')].some((canvas) => {
    if (!canvas.width || !canvas.height) return false
    try {
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      for (let index = 0; index < data.length; index += 16) if (data[index] < 200 && data[index + 3] > 0) return true
    } catch { /* unreadable */ }
    return false
  })), 'inserted page painted', 30_000).catch(() => false)
  ok('the inserted page is painted (vector page, not a placeholder)', painted)

  // Undo takes the pages back.
  await clickToast(page, 'Rückgängig')
  await until(() => page.locator('.worksheet-pdf-page').count().then((n) => n === 0), 'pages gone after undo')
  await until(() => markerIds(noteText('Notiz.md')).length === 0, 'marker removed after undo')
  await until(() => sheetIds().length === 0, 'files removed after undo', 20_000)
  ok('undo removes the marker and the attachment and keeps the text', withoutMarkers(noteText('Notiz.md')).replace(/\n+/gu, '\n') === NOTE.replace(/\n+/gu, '\n'))

  // ---- The menu entry picks a file; all pages ----------------------------------------------------------------------
  profile.answerDialogs({ open: [sourcePath] })
  await page.locator('.menu-trigger[aria-label="Weitere Notizaktionen"]').click()
  await page.locator('.editor-more-menu button', { hasText: 'PDF einfügen' }).click()
  await dialogOpen(page)
  await page.locator('.insert-pdf-dialog .primary-button').click()
  await dialogGone(page)
  await until(() => page.locator('.worksheet-pdf-page').count().then((n) => n === 5), 'five worksheet pages')
  await until(() => markerIds(noteText('Notiz.md')).length === 1, 'marker saved (all pages)')
  const allId = sheetIds()[0]
  ok('all pages keep the original PDF byte for byte', sha(fs.readFileSync(path.join(worksheetDir, `${allId}.pdf`))) === sha(source))
  ok('the chip counts the pages', /5 Seiten/u.test(await page.locator('.sheet-doc-chip').first().innerText().catch(() => '')))

  // The PDF export carries the inserted pages as sharp pictures (220 dpi for a short PDF).
  const exportDialog = page.locator('.note-export-dialog')
  await page.locator('button[aria-label="Weitere Notizaktionen"]').first().click()
  await page.locator('[role=menuitem][aria-label="Exportieren …"]').click()
  await exportDialog.waitFor({ state: 'visible', timeout: 15_000 })
  await exportDialog.locator('[data-format="pdf"]').click()
  const exported = await captureDownload(page, profile, () => exportDialog.locator('.primary-button').click())
  await exportDialog.waitFor({ state: 'hidden', timeout: 30_000 })
  const exportedPdf = await PDFDocument.load(fs.readFileSync(exported))
  const images = [...exportedPdf.context.enumerateIndirectObjects()].map(([, object]) => object).filter((object) => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'))
  const widest = Math.max(0, ...images.map((image) => Number(image.dict.get(PDFName.of('Width'))?.toString() ?? 0)))
  ok('the PDF export holds the five inserted pages as pictures', images.length >= 5 && exportedPdf.getPageCount() >= 5, `${images.length} pictures, ${exportedPdf.getPageCount()} pages`)
  ok('they are rendered sharply (at least 900 px for a 300 pt page)', widest >= 900, String(widest))

  // Renaming the note keeps the link.
  await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Notiz' }).first().click({ button: 'right' })
  await page.locator('.file-tree__context-menu button', { hasText: 'Umbenennen' }).first().click()
  const renameInput = page.locator('.file-tree__rename-input')
  await renameInput.fill('Umbenannt')
  await renameInput.press('Enter')
  await until(() => fs.existsSync(path.join(profile.vault, 'Umbenannt.md')), 'note renamed')
  ok('the note was renamed', !fs.existsSync(path.join(profile.vault, 'Notiz.md')))
  await openFile(page, 'Umbenannt')
  await until(() => page.locator('.worksheet-pdf-page').count().then((n) => n === 5), 'pages after rename', 30_000)
  ok('after a rename the pages are still in the note', markerIds(noteText('Umbenannt.md')).join() === allId)

  // Removing the inserted pages is undoable; the files go only when the undo window is over.
  await page.mouse.move(400, 300)
  await page.locator('.worksheet-layer.is-document').first().hover()
  await page.locator('.sheet-doc-bar button').first().click()
  await page.locator('[role="alertdialog"] .danger-button').click()
  await until(() => page.locator('.worksheet-pdf-page').count().then((n) => n === 0), 'pages removed')
  ok('removing the pages leaves the attachment for the undo window', fs.existsSync(path.join(worksheetDir, `${allId}.pdf`)))
  await clickToast(page, 'Rückgängig')
  await until(() => page.locator('.worksheet-pdf-page').count().then((n) => n === 5), 'pages restored', 30_000).catch(async (error) => {
    console.log('DEBUG note', JSON.stringify(noteText('Umbenannt.md')), 'toasts', JSON.stringify(await page.locator('.toast').allInnerTexts()), 'layers', await page.locator('.worksheet-layer').count(), 'tabs', JSON.stringify(await page.locator('.note-tab-main').allInnerTexts()))
    throw error
  })
  ok('undo of the removal brings the pages and the marker back', markerIds(noteText('Umbenannt.md')).join() === allId || await until(() => markerIds(noteText('Umbenannt.md')).join() === allId, 'marker back', 10_000).catch(() => false))
  await page.locator('.worksheet-layer.is-document').first().hover()
  await page.locator('.sheet-doc-bar button').first().click()
  await page.locator('[role="alertdialog"] .danger-button').click()
  await until(() => sheetIds().length === 0, 'attachment deleted after the undo window', 30_000)
  ok('without undo the attachment is deleted', !fs.existsSync(path.join(worksheetDir, `${allId}.pdf`)))

  // ---- As pictures --------------------------------------------------------------------------------------------------
  await sendPdf(page, 'paste', '.cm-content')
  await dialogOpen(page)
  await page.locator('.insert-pdf-range').fill('1-2')
  await page.locator('input[name="insert-pdf-mode"]').nth(1).check()
  await page.locator('.insert-pdf-dialog .primary-button').click()
  await dialogGone(page)
  await until(() => sheetIds().length === 2, 'two picture worksheets', 60_000)
  ok('as pictures: one picture worksheet per page, PNG on disk', sheetIds().every((id) => sheetJson(id).kind === 'image' && fs.readFileSync(path.join(worksheetDir, `${id}.png`)).subarray(1, 4).toString() === 'PNG'))
  await until(() => markerIds(noteText('Umbenannt.md')).length === 2, 'two markers')
  await clickToast(page, 'Rückgängig')
  await until(() => sheetIds().length === 0, 'pictures removed by undo', 30_000)

  // ---- A handwriting (.famd) note --------------------------------------------------------------------------------
  const sheetsBefore = sheetIds().length
  await openFile(page, 'Skizze')
  await page.waitForSelector('.cm-content')
  await sendPdf(page, 'paste', '.cm-content')
  await dialogOpen(page)
  await page.locator('.insert-pdf-range').fill('4')
  await page.locator('.insert-pdf-dialog .primary-button').click()
  await dialogGone(page)
  await until(() => page.locator('.worksheet-pdf-page').count().then((n) => n === 1), 'one page in the handwriting note')
  await until(() => famd.parseFamd(fs.readFileSync(path.join(profile.vault, 'Skizze.famd'), 'utf8')).markdown.includes('fanotes-worksheet'), 'marker in the .famd', 20_000)
  const skizze = famd.parseFamd(fs.readFileSync(path.join(profile.vault, 'Skizze.famd'), 'utf8'))
  ok('the handwriting stroke is still there, point for point', skizze.payload?.ink?.strokes?.length === 1 && skizze.payload.ink.strokes[0].points.length === 30 && skizze.payload.ink.strokes[0].points[7].x === sketchInk.strokes[0].points[7].x, JSON.stringify(skizze.payload?.ink?.strokes?.length))
  ok('a handwriting note keeps its text box and gets the page', skizze.payload?.textFields?.some((item) => item.id === 'tf-skizze' && item.text === 'Skizze bleibt') && markerIds(skizze.markdown).length === 1 && sheetIds().length === sheetsBefore + 1, JSON.stringify(skizze.payload?.textFields))
  ok('and the stored page is page 4 of the source', (await pageWidths(path.join(worksheetDir, `${markerIds(skizze.markdown)[0]}.pdf`))).join() === '330')

  // ---- A PDF note: pages are appended, nothing else moves --------------------------------------------------------
  await openFile(page, 'Skript')
  await waitPdfRendered(page, 1)
  const before = fs.readFileSync(path.join(profile.vault, 'Skript.pdf'))
  const famdBefore = fs.readFileSync(path.join(profile.vault, 'Skript.famd'))
  await sendPdf(page, 'paste', '.pdf-note-view, body')
  await dialogOpen(page)
  const dialogText = await page.locator('.insert-pdf-dialog').innerText()
  ok('a PDF note says the pages go behind the last page and offers no picture mode', /hinter der letzten Seite/u.test(dialogText) && await page.locator('input[name="insert-pdf-mode"]').count() === 0, dialogText.slice(0, 200))
  await page.locator('.insert-pdf-range').fill('1, 3')
  await page.locator('.insert-pdf-dialog .primary-button').click()
  await dialogGone(page)
  await until(() => fs.existsSync(path.join(profile.vault, 'Skript.pdf')) && sha(fs.readFileSync(path.join(profile.vault, 'Skript.pdf'))) !== sha(before), 'pdf rewritten', 60_000)
  const widths = await pageWidths(path.join(profile.vault, 'Skript.pdf'))
  ok('the PDF note has its two pages and then the two appended ones', widths.join() === '595,595,300,320', widths.join())
  await until(() => page.locator('[data-pdf-page="4"]').count().then((n) => n === 1), 'four pages in the view', 60_000)
  ok('the view shows four pages', await page.locator('[data-pdf-page="5"]').count() === 0)
  const parsedAfter = famd.parseFamd(fs.readFileSync(path.join(profile.vault, 'Skript.famd'), 'utf8'))
  const field = (parsedAfter.payload?.textFields ?? []).find((item) => item.id === 'tf-keep')
  ok('the text field on page 2 is where it was', field?.page === 2 && field.text === 'Meine Notiz' && field.x === 0.2 && field.y === 0.3, JSON.stringify(field))
  ok('the companion bytes are unchanged', sha(fs.readFileSync(path.join(profile.vault, 'Skript.famd'))) === sha(famdBefore))
  const backups = fs.readdirSync(path.join(profile.vault, '.fanotes', 'history'), { recursive: true }).filter((name) => /append-\d+-[a-f0-9]{8}\.pdf$/u.test(String(name)))
  ok('the previous PDF is kept for the undo', backups.length === 1 && sha(fs.readFileSync(path.join(profile.vault, '.fanotes', 'history', String(backups[0])))) === sha(before))
  // A write based on a stale read is refused, and the file stays as it is.
  const staleWrite = await page.evaluate(async () => {
    try {
      const bytes = await window.fanotes.readAssetBytes('Skript.pdf')
      await window.fanotes.appendPdfNoteBytes({ relativePath: 'Skript.pdf', expectedSha256: '0'.repeat(64), bytes })
      return 'written'
    } catch (error) { return String(error) }
  })
  ok('a PDF that changed since it was read is not overwritten', /inzwischen geändert/u.test(staleWrite), staleWrite.slice(0, 160))
  await clickToast(page, 'Rückgängig')
  await until(() => sha(fs.readFileSync(path.join(profile.vault, 'Skript.pdf'))) === sha(before), 'pdf restored', 30_000)
  ok('undo restores the PDF byte for byte', true)
  await waitPdfRendered(page, 1).catch(async (error) => { console.log('DEBUG view', await page.locator('[data-pdf-page]').count(), JSON.stringify(await page.locator('.pdf-note-status, .pdf-note-error, .toast').allInnerTexts()), JSON.stringify(await page.locator('.note-tab-main').allInnerTexts()), await page.locator('.note-tab.active, .note-tab[aria-selected="true"]').allInnerTexts()); await page.screenshot({ path: path.join(process.env.TMPDIR, 'insert-pdf', 'fail.png') }); throw error })
  ok('and the view shows the two pages again', await until(() => page.locator('[data-pdf-page="3"]').count().then((n) => n === 0), 'page 3 gone', 20_000).catch(async () => { console.log('DEBUG pages', await page.locator('[data-pdf-page]').count(), JSON.stringify(await page.locator('.toast').allInnerTexts()), JSON.stringify(await page.locator('.note-tab-main').allInnerTexts())); return false }))
} catch (error) {
  console.log(`FAIL pdf insert desktop crashed: ${error?.stack ?? error}`)
  ok('flow completed', false)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`pdf insert desktop: ${count() - failed()}/${count()} checks passed`)
process.exit(failed() ? 1 : 0)
