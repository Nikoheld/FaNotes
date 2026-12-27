// Real Electron check: a worksheet imported "into the current note" must still land in that note when the user
// switches to another tab while the file is being imported, and it must not cost the text typed there just before
// (the note's autosave is still pending). And a picture replaced in a note that is left before the new picture is read
// changes that note, not the one open by then (which got the whole text of the first). Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFile, openFileTab, root, sleep, stop } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`worksheet-import-inactive: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
const { ok, failed } = createReporter()

// A long autosave delay keeps the typed text pending (unsaved) for the whole import.
const profile = createProfile('worksheet-inactive-', { autosaveDelay: 4000 })
fs.writeFileSync(path.join(profile.vault, 'Alpha.md'), '# Alpha\n\nStart.\n')
fs.writeFileSync(path.join(profile.vault, 'Beta.md'), '# Beta\n\nAnderes.\n')
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const sheets = path.join(profile.vault, '.fanotes', 'worksheets')
fs.mkdirSync(sheets, { recursive: true })
fs.writeFileSync(path.join(sheets, 'altes-bild.png'), PNG)
fs.writeFileSync(path.join(sheets, 'altes-bild.json'), JSON.stringify({
  schemaVersion: 1, id: 'altes-bild', title: 'Skizze', kind: 'image', mimeType: 'image/png',
  sourceRelativePath: '.fanotes/worksheets/altes-bild.png', dataRelativePath: '.fanotes/worksheets/altes-bild.json',
  createdAt: '2026-11-24T10:00:00.000Z', updatedAt: '2026-11-24T10:00:00.000Z', textBoxes: [], highlights: [],
}))
fs.writeFileSync(path.join(profile.vault, 'Gamma.md'), '# Gamma\n\nMit Bild.\n\n<!-- fanotes-worksheet:altes-bild -->\n')
const sheet = path.join(profile.temporary, 'Blatt.pdf')
// Many pages keep the import running while the tab switch below completes.
fs.writeFileSync(sheet, makePdf(Array.from({ length: 2500 }, () => '[0 0 595 842]')))
profile.answerDialogs({ open: [sheet] })

const app = launch(profile)
let browser
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await sleep(1200)
  await dismissNotices(page)
  for (let tries = 0; tries < 6 && await page.locator('.wn-backdrop').count(); tries += 1) { await page.keyboard.press('Escape'); await sleep(300) }
  await openFileTab(page, 'Beta')
  await sleep(800)
  await openFile(page, 'Alpha')
  await sleep(1200)
  await page.locator('.cm-content').first().click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' ZUSATZ-TEXT')
  await sleep(300)
  await page.keyboard.press('Control+Shift+I')
  await page.waitForSelector('.worksheet-import-options', { timeout: 10_000 })
  // The import starts, and the user's click moves to the other tab before it is done.
  await page.evaluate(() => {
    const importButton = [...document.querySelectorAll('.worksheet-import-options button')].find((node) => /aktuelle Notiz/u.test(node.textContent || ''))
    const betaTab = [...document.querySelectorAll('.note-tab-main')].find((node) => /Beta/u.test(node.textContent || ''))
    importButton.click()
    window.setTimeout(() => betaTab.click(), 0)
  })
  // The switch has completed while the import is still running.
  await page.waitForFunction(() => document.querySelector('.note-tab.active')?.textContent?.includes('Beta'), null, { timeout: 5000 })
  await sleep(7000)
  const disk = fs.readFileSync(path.join(profile.vault, 'Alpha.md'), 'utf8')
  ok('the typed text is saved', disk.includes('ZUSATZ-TEXT'), JSON.stringify(disk.slice(-120)))
  ok('the worksheet marker is in the note', /<!--\s*fanotes-worksheet:[\w-]+\s*-->/u.test(disk), JSON.stringify(disk.slice(-160)))
  await openFile(page, 'Alpha')
  await sleep(1500)
  const shown = await page.locator('.worksheet-layer, .worksheet-sheet, [data-worksheet-id]').count()
  ok('the worksheet shows when the note is opened again', shown > 0, `${shown} worksheet nodes`)

  await openFileTab(page, 'Beta')
  await sleep(800)
  await openFile(page, 'Gamma')
  await page.locator('[data-sheet-image-file]').first().waitFor({ state: 'attached', timeout: 15_000 })
  // Reading the new picture takes two seconds, the click on the other tab comes right after it was chosen.
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer
    File.prototype.arrayBuffer = async function slow() { await new Promise((resolve) => { window.setTimeout(resolve, 2000) }); return read.call(this) }
  })
  await page.locator('[data-sheet-image-file]').first().setInputFiles({ name: 'Neu.png', mimeType: 'image/png', buffer: PNG })
  await page.evaluate(() => { [...document.querySelectorAll('.note-tab-main')].find((node) => /Beta/u.test(node.textContent || '')).click() })
  await page.waitForFunction(() => document.querySelector('.note-tab.active')?.textContent?.includes('Beta'), null, { timeout: 5000 })
  await sleep(8000)
  const beta = fs.readFileSync(path.join(profile.vault, 'Beta.md'), 'utf8')
  const gamma = fs.readFileSync(path.join(profile.vault, 'Gamma.md'), 'utf8')
  ok('the note open by then keeps its own text', beta.includes('Anderes.') && !beta.includes('Mit Bild.'), JSON.stringify(beta))
  ok('the picture is replaced in its own note', gamma.includes('Mit Bild.') && /fanotes-worksheet:/u.test(gamma) && !gamma.includes('altes-bild'), JSON.stringify(gamma))
} finally {
  await stop(app, browser)
  profile.dispose?.()
}
if (failed()) { console.log(`worksheet-import-inactive: ${failed()} failed`); process.exit(1) }
console.log('worksheet-import-inactive ok')
