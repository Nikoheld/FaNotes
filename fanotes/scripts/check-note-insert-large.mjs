// "Notiz einfügen" with a large source in the real app (Electron under Xvfb, temp profile, synthetic vault), dark theme,
// French: a PDF note of 200 pages and 50 MB goes into another PDF note and into a typed note. The window and the main
// process keep answering, progress shows, cancelling leaves every file as it was, and the whole insertion can be undone.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). FANOTES_SHOTS=<folder> keeps screenshots.
import { spawnSync } from 'node:child_process'
import { createHash, randomFillSync } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { PDFDocument, PDFName } from 'pdf-lib'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFile, root, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run']).status === 0
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !xvfb ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`note insert large: skipped (${skip})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('note insert large: skipped (no playwright-core; set PLAYWRIGHT_CORE)'); process.exit(77) }

const { ok, failed, count } = createReporter()
const PAGES = 200
/** Longest time the window or the main process may stay silent. A busy CI machine gets more. */
const SILENT_MS = process.env.CI ? 2500 : 1500
const AT = '2026-12-01T10:00:00.000Z'
const words = Object.fromEntries(['Notiz einfügen', 'Abbrechen', 'Weitere Notizaktionen'].map((key) => [key, JSON.parse(fs.readFileSync(path.join(root, 'resources', 'i18n', 'fr.json'), 'utf8'))[key]]))
const profile = createProfile('note-insert-large-', { uiLanguage: 'fr', theme: 'dark' })
const inVault = (name) => path.join(profile.vault, name)
const shots = process.env.FANOTES_SHOTS
const shot = async (page, name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`) }) } }

const big = await PDFDocument.create()
for (let index = 0; index < PAGES; index += 1) {
  const page = big.addPage([595, 842])
  // Noise cannot be compressed, so the file really has its 50 MB.
  const image = big.context.register(big.context.stream(randomFillSync(new Uint8Array(296 * 296 * 3)), { Type: 'XObject', Subtype: 'Image', Width: 296, Height: 296, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }))
  page.node.setXObject(PDFName.of('Im0'), image)
  page.node.set(PDFName.of('Contents'), big.context.register(big.context.stream('q 200 0 0 200 60 560 cm /Im0 Do Q')))
}
fs.writeFileSync(inVault('Gross.pdf'), await big.save({ useObjectStreams: false }))
const box = (page) => ({ id: `tf-${page}`, page, x: 0.2, y: 0.5, width: 0.4, text: `Seite ${page}`, fontSize: 16, updatedAt: 1760000000000 })
fs.writeFileSync(inVault('Gross.famd'), famd.serializeFamd('', { ...famd.emptyFamdPayload(AT), pdfFrame: 2, textFields: Array.from({ length: 150 }, (_u, index) => box(index + 1)) }, 'v1'))
fs.writeFileSync(inVault('Klein.pdf'), makePdf(['[0 0 595 842]', '[0 0 595 842]'], 'Klein'))
fs.writeFileSync(inVault('Klein.famd'), famd.serializeFamd('', { ...famd.emptyFamdPayload(AT), pdfFrame: 2, textFields: [box(2)] }, 'v1'))
fs.writeFileSync(inVault('Text.md'), '# Text\n\nEigene Zeile.\n')
ok('the source is as large as meant', fs.statSync(inVault('Gross.pdf')).size > 50_000_000, String(fs.statSync(inVault('Gross.pdf')).size))

const sha = (name) => createHash('sha256').update(fs.readFileSync(inVault(name))).digest('hex')
/** Every file of the vault except history and caches the app keeps for itself. */
const vault = () => Object.fromEntries(fs.readdirSync(profile.vault, { recursive: true }).map(String).filter((name) => fs.statSync(inVault(name)).isFile() && !/history|cache|index/iu.test(name)).sort().map((name) => [name, sha(name)]))
const pages = async (name) => (await PDFDocument.load(fs.readFileSync(inVault(name)))).getPageCount()

const watch = (page) => page.evaluate(() => {
  const seen = { window: 0, main: 0, at: performance.now(), values: [], on: true }
  window.__silence = seen
  seen.timer = setInterval(() => {
    const now = performance.now()
    seen.window = Math.max(seen.window, now - seen.at)
    seen.at = now
    const value = document.querySelector('.insert-note-progress')?.getAttribute('aria-valuenow')
    if (value && seen.values.at(-1) !== value) seen.values.push(value)
  }, 20)
  void (async () => {
    while (seen.on) {
      const start = performance.now()
      await window.fanotes.noteInsert.forget([])
      seen.main = Math.max(seen.main, performance.now() - start)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  })()
})
const silence = (page) => page.evaluate(() => { const seen = window.__silence; seen.on = false; clearInterval(seen.timer); return { window: Math.round(seen.window), main: Math.round(seen.main), values: seen.values } })
const choose = async (page) => {
  await page.locator(`.menu-trigger[aria-label="${words['Weitere Notizaktionen']}"]`).first().click()
  await page.locator('.editor-more-menu button', { hasText: words['Notiz einfügen'] }).click()
  await page.locator('.insert-note-dialog input[type="search"]').fill('gross')
}
const finished = (page) => until(async () => {
  const error = await page.locator('.insert-note-status.is-error').innerText().catch(() => '')
  if (error) throw new Error(`insertion refused: ${error}`)
  return await page.locator('.insert-note-dialog').count() === 0
}, 'insertion done', 180_000)
const answering = (label, seen) => {
  console.log(`  ${label}: window silent ${seen.window} ms at most, main process ${seen.main} ms, progress ${seen.values.join(' ')}`)
  ok(`${label}: the window keeps answering`, seen.window < SILENT_MS, `${seen.window} ms`)
  ok(`${label}: the main process keeps answering`, seen.main < SILENT_MS, `${seen.main} ms`)
}

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await page.setViewportSize({ width: 1380, height: 950 }).catch(() => {})
  await dismissNotices(page)
  await openFile(page, 'Klein')
  await waitPdfRendered(page, 1)

  // ---- cancel ------------------------------------------------------------------------------------------------------
  const before = vault()
  await choose(page)
  await shot(page, '12-dark-french')
  await page.locator('.insert-note-dialog input[type="search"]').press('Enter')
  await page.locator('.insert-note-progress').waitFor({ state: 'visible' })
  await shot(page, '13-progress')
  await until(() => page.locator('.insert-note-progress').getAttribute('aria-valuenow').then((value) => Number(value) >= 12), 'work under way', 60_000)
  const pressed = Date.now()
  await page.locator('.insert-note-dialog button', { hasText: words.Abbrechen }).click()
  await until(() => page.locator('.insert-note-dialog').count().then((n) => n === 0), 'dialog gone after cancelling', 20_000)
  ok('cancelling answers soon', Date.now() - pressed < 3000, `${Date.now() - pressed} ms`)
  ok('after cancelling every file is as before', JSON.stringify(vault()) === JSON.stringify(before))

  // ---- into a PDF note -----------------------------------------------------------------------------------------------
  const small = sha('Klein.pdf')
  await choose(page)
  await watch(page)
  await page.locator('.insert-note-dialog input[type="search"]').press('Enter')
  await finished(page)
  const first = await silence(page)
  answering('200 pages into a PDF note', first)
  ok('progress moves on', first.values.length >= 3, first.values.join(' '))
  ok('all pages and text boxes are there', await pages('Klein.pdf') === PAGES + 2 && famd.parseFamd(fs.readFileSync(inVault('Klein.famd'), 'utf8')).payload.textFields.length === 151)
  await shot(page, '14-large-in-pdf')
  await page.locator('.pdf-note-page').first().click({ position: { x: 20, y: 20 } }).catch(() => {})
  await page.keyboard.press('Control+z')
  await until(() => Promise.resolve(sha('Klein.pdf') === small), 'large insertion undone', 60_000)
  ok('one undo brings the old PDF back, byte for byte', true)

  // ---- into a typed note ------------------------------------------------------------------------------------------------
  await openFile(page, 'Text')
  await page.locator('.cm-line', { hasText: 'Eigene Zeile.' }).first().waitFor({ state: 'visible' })
  await choose(page)
  await watch(page)
  await page.locator('.insert-note-dialog input[type="search"]').press('Enter')
  // A note cannot be as tall as 200 pages of a PDF: then one sentence, and nothing is changed.
  const typedBefore = fs.readFileSync(inVault('Text.md'), 'utf8')
  const end = await until(async () => {
    if (await page.locator('.insert-note-status.is-error').count()) return 'refused'
    return await page.locator('.insert-note-dialog').count() === 0 ? 'inserted' : ''
  }, 'an answer for the typed note', 180_000)
  answering('200 pages into a typed note', await silence(page))
  await shot(page, '15-large-in-note')
  console.log(`  typed note: ${end}${end === 'refused' ? ` (${await page.locator('.insert-note-status').innerText()})` : ''}`)
  ok('a typed note takes all of it or nothing', end === 'inserted' ? fs.readFileSync(inVault('Text.md'), 'utf8').includes('fanotes-worksheet:') : fs.readFileSync(inVault('Text.md'), 'utf8') === typedBefore)
  ok('the source is byte for byte as before', sha('Gross.pdf') === before['Gross.pdf'] && sha('Gross.famd') === before['Gross.famd'])
} catch (error) {
  ok('the flow ran to its end', false, error?.stack ?? error)
  if (browser && shots) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: path.join(shots, 'large-failure.png') }).catch(() => {})
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`note insert large: ${count() - failed()} of ${count()} passed`)
process.exit(failed() ? 1 : 0)
