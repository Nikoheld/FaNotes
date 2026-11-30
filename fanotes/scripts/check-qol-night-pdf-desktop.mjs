// Real Electron check of the PDF QoL round: zoom menu (presets), Alt+Left/Right through page jumps, Space paging.
// Needs `vite build` (dist/), xvfb-run, playwright-core. FANOTES_QOL_PDF_SHOTS=<dir> saves screenshots.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`qol-night-pdf-desktop: skipped (${why})`); process.exit(0) }
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, dismissNotices, openFile, waitPdfRendered, makePdf } = flow
const shots = process.env.FANOTES_QOL_PDF_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const profile = createProfile('qol-pdf-', {})
fs.writeFileSync(path.join(profile.vault, 'Blatt.pdf'), makePdf(Array.from({ length: 12 }, () => '[0 0 595 842]')))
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
  const pageField = () => page.locator('input[aria-label="Seitennummer"]').inputValue()
  const waitPage = async (expected, what) => {
    for (let i = 0; i < 40; i += 1) { if (await pageField() === String(expected)) return; await sleep(150) }
    assert.equal(await pageField(), String(expected), what)
  }
  const zoomButton = page.locator('button[aria-label="Zoomstufe"]')

  // Zoom menu: opens, lists presets, applies 150 %, closes on Escape.
  await zoomButton.click()
  await page.waitForSelector('.pdf-zoom-menu')
  const items = await page.locator('.pdf-zoom-menu button').allTextContents()
  assert.ok(items.includes('Breite') && items.includes('Seite') && items.includes('150 %'), `menu items: ${items.join('|')}`)
  if (shots) await page.screenshot({ path: path.join(shots, 'zoom-menu.png') })
  await page.locator('.pdf-zoom-menu button', { hasText: '150 %' }).click()
  await sleep(500)
  assert.equal(await page.locator('.pdf-zoom-menu').count(), 0, 'menu closes after a choice')
  assert.equal((await zoomButton.textContent()).trim(), '150 %', 'the toolbar shows the chosen zoom')
  await zoomButton.click()
  await page.keyboard.press('Escape')
  await sleep(150)
  assert.equal(await page.locator('.pdf-zoom-menu').count(), 0, 'Escape closes the menu')
  console.log('PASS zoom menu')

  // Back / forward through jumps.
  await page.locator('.pdf-note-view').focus()
  await page.keyboard.press('Control+g')
  await page.keyboard.type('9')
  await page.keyboard.press('Enter')
  await waitPage(9, 'go to page 9')
  await page.locator('.pdf-note-view').focus()
  await page.keyboard.press('Alt+ArrowLeft')
  await waitPage(1, 'Alt+Left returns to page 1')
  await page.keyboard.press('Alt+ArrowRight')
  await waitPage(9, 'Alt+Right goes forward again')
  console.log('PASS jump history')

  // Space pages down, Shift+Space up.
  await page.keyboard.press('Space')
  await waitPage(10, 'Space next page')
  await page.keyboard.press('Shift+Space')
  await waitPage(9, 'Shift+Space previous page')
  console.log('PASS space paging')
  if (shots) await page.screenshot({ path: path.join(shots, 'pdf-toolbar.png') })
} finally {
  await stop(app, browser)
  profile.dispose()
}
