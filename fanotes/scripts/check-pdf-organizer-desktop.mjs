// Real Electron check of the PDF page organizer: duplicate a page, insert a lined page, rotate a page, undo once,
// save as a new PDF note; the original PDF stays byte-identical. Ctrl+G focuses the page field.
// Needs `vite build` (dist/), xvfb-run, playwright-core. FANOTES_ORGANIZER_SHOTS=<dir> saves screenshots.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { PDFDocument } from 'pdf-lib'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`pdf-organizer-desktop: skipped (${why})`); process.exit(77) }
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, dismissNotices, openFile, waitPdfRendered, makePdf } = flow
const shots = process.env.FANOTES_ORGANIZER_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

const profile = createProfile('pdf-organizer-', {})
const original = path.join(profile.vault, 'Blatt.pdf')
fs.writeFileSync(original, makePdf(['[0 0 595 842]', '[0 0 595 842]', '[0 0 595 842]']))
const before = sha(original)
const app = launch(profile)
let browser
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await sleep(1000)
  await dismissNotices(page)
  await openFile(page, 'Blatt')
  await waitPdfRendered(page, 1)
  await sleep(800)

  // Ctrl+G focuses (and selects) the page field.
  await page.locator('.pdf-note-view').focus()
  await page.keyboard.press('Control+g')
  await sleep(200)
  const focus = await page.evaluate(() => ({ label: document.activeElement?.getAttribute('aria-label'), selected: document.activeElement?.selectionEnd - document.activeElement?.selectionStart }))
  assert.equal(focus.label, 'Seitennummer', 'Ctrl+G focuses the page field')
  assert.ok(focus.selected >= 1, 'the page number is selected')
  await page.keyboard.type('2')
  await page.keyboard.press('Enter')
  await sleep(400)
  assert.notEqual(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Seitennummer', 'Enter leaves the field')
  console.log('PASS Ctrl+G go to page')

  await page.locator('.pdf-note-toolbar button[aria-label="Weitere PDF-Aktionen"]').first().click(); await page.locator('.ftb-popover button[aria-label="Seiten verwalten"]').click()
  await page.waitForSelector('.pdf-organizer__tile')
  await sleep(800)
  const tiles = () => page.locator('.pdf-organizer__tile').count()
  assert.equal(await tiles(), 3)
  const act = (index, label) => page.locator('.pdf-organizer__tile').nth(index).locator(`button[aria-label="${label}"]`).click()
  if (shots) await page.screenshot({ path: path.join(shots, 'organizer-before.png') })
  await act(0, 'Seite duplizieren')                       // 4 pages
  await page.locator('select[aria-label="Muster neuer leerer Seiten"]').selectOption('lined')
  await act(1, 'Leere Seite danach einfügen')             // 5 pages: 1 1 blank 2 3
  await act(0, 'Seite drehen')                            // page 1 rotated
  await act(4, 'Seite löschen')                           // 4 pages
  assert.equal(await tiles(), 4)
  await page.keyboard.press('Control+z')                  // undo the delete
  await sleep(300)
  assert.equal(await tiles(), 5, 'undo brings the deleted page back')
  assert.ok(await page.locator('.pdf-organizer__blank.is-lined').count() === 1, 'lined blank tile shown')
  if (shots) await page.screenshot({ path: path.join(shots, 'organizer-edited.png') })
  const known = new Set(fs.readdirSync(profile.vault))
  await page.locator('.pdf-organizer__footer .primary-button').click()
  let created = null
  for (let tries = 0; tries < 80 && !created; tries += 1) {
    created = fs.readdirSync(profile.vault).find((name) => /\.pdf$/iu.test(name) && !known.has(name)) ?? null
    if (!created) await sleep(250)
  }
  assert.ok(created, 'a new PDF note is created')
  const result = await PDFDocument.load(fs.readFileSync(path.join(profile.vault, created)))
  assert.equal(result.getPageCount(), 5)
  assert.deepEqual(result.getPages().map((p) => p.getRotation().angle), [90, 0, 0, 0, 0])
  assert.equal(sha(original), before, 'the original PDF is byte-identical')
  console.log(`PASS organizer: ${created} has 5 pages, first rotated 90, original untouched`)
  await sleep(1500)
  if (shots) await page.screenshot({ path: path.join(shots, 'organizer-saved.png') })
} finally {
  await stop(app, browser)
  profile.dispose()
}
