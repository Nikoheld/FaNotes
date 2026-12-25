// The zoom of a PDF is kept however soon the PDF is left (FN-54): by key, wheel, menu and button; to another note, by closing
// the tab, and after a restart. A page that was not zoomed still opens fitted to the width.
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, makePdf, openFile, quit, sleep, stop, waitPdfRendered } from './lib/desktop-flow.mjs'

const { ok, failed } = createReporter()
const profile = createProfile('pdf-zoom-', {})
const NAMES = ['Taste', 'Rad', 'Menue', 'Knopf', 'Schliessen', 'Unberuehrt']
for (const name of NAMES) fs.writeFileSync(path.join(profile.vault, `${name}.pdf`), makePdf(['[0 0 595 842]', '[0 0 595 842]', '[0 0 595 842]'], name))
fs.writeFileSync(path.join(profile.vault, 'Text.md'), '# Text\n')
let app = launch(profile)
let browser = null
try {
  let connected = await connect(app)
  browser = connected.browser
  let { page } = connected
  await dismissNotices(page)
  const open = async (name) => { await openFile(page, name); await waitPdfRendered(page); await sleep(1800) }
  const zoom = () => page.evaluate(() => Number.parseFloat(document.querySelector('.paper-sheet-plane')?.style.zoom || '1'))
  /** What the note shows, a zoom still under way included. */
  const label = () => page.evaluate(() => Number.parseInt(document.querySelector('.pdf-zoom-button')?.textContent ?? '', 10) / 100)
  const steps = {
    Taste: async () => { for (let i = 0; i < 3; i += 1) { await page.keyboard.press('Control+='); await sleep(120) } },
    Rad: async () => {
      const box = await page.locator('.paper-view').boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + 300)
      await page.keyboard.down('Control')
      for (let i = 0; i < 5; i += 1) { await page.mouse.wheel(0, -120); await sleep(50) }
      await page.keyboard.up('Control')
    },
    Menue: async () => { await page.locator('.pdf-zoom-button').first().click(); await page.locator('.pdf-zoom-menu button', { hasText: '200' }).first().click() },
    Knopf: async () => { for (let i = 0; i < 2; i += 1) { await page.locator('button[aria-label="Vergrößern"]').first().click(); await sleep(120) } },
  }
  steps.Schliessen = steps.Menue
  const left = {}
  await open('Unberuehrt')
  left.Unberuehrt = await zoom()
  for (const name of NAMES.slice(0, 5)) {
    await open(name)
    const before = await zoom()
    await steps[name]()
    await sleep(60)
    // On a busy computer the number on the bar can be behind the zoom, never ahead of it.
    left[name] = await label()
    if (name === 'Schliessen') await page.keyboard.press('Control+w')
    else await openFile(page, 'Text')
    await sleep(700)
    await open(name)
    const after = await zoom()
    ok(`${name}: the zoom is kept`, after > before + 0.1 && after >= left[name] - 0.02, `${before} -> ${left[name]} -> ${after}`)
  }
  await quit(app, page)
  await stop(app, browser)
  app = launch(profile)
  connected = await connect(app)
  browser = connected.browser
  page = connected.page
  await dismissNotices(page)
  for (const name of ['Menue', 'Unberuehrt']) {
    await open(name)
    const now = await zoom()
    ok(`${name}: the same after a restart`, Math.abs(now - left[name]) < 0.02, `${left[name]} -> ${now}`)
  }
  await quit(app, page)
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `pdf-zoom-kept-electron: ${failed()} failed` : 'pdf-zoom-kept-electron: ok')
process.exit(failed() ? 1 : 0)
