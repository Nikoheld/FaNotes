// Real Electron: at a narrow window the docked pen toolbar is wider than its row and has no visible scrollbar. A plain mouse
// wheel (vertical only) over it must scroll it sideways, so the "Mehr Werkzeuge" menu at its end can be reached.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim() ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`toolbar wheel: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('toolbar wheel: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const at = '2026-12-01T00:00:00.000Z'
const profile = createProfile('toolbar-wheel-', { theme: 'light' })
// A note in a "Mathe" folder: its built-in subject profile has the longest pen bar.
fs.mkdirSync(path.join(profile.vault, 'Mathe'))
fs.writeFileSync(path.join(profile.vault, 'Mathe', 'Blatt.famd'), serializeFamd('# Blatt\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Blatt', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [] },
  paperStyle: 'plain',
  textFields: [],
}))

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await sleep(1500)
  if (!await page.locator('.file-tree__row', { hasText: 'Blatt' }).count()) { await page.locator('.file-tree__row', { hasText: 'Mathe' }).first().click(); await sleep(800) }
  await page.locator('.file-tree__row', { hasText: 'Blatt' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view canvas'), null, { timeout: 60_000 })
  await sleep(2000)
  if (!await page.evaluate(() => Boolean(document.querySelector('canvas.is-input-active')))) { await page.keyboard.press('Control+d'); await sleep(1500) }
  await page.setViewportSize({ width: 1000, height: 800 })
  await sleep(800)
  const state = () => page.evaluate(() => { const bar = document.querySelector('.lw-draw-toolbar'); return { left: bar.scrollLeft, wide: bar.scrollWidth > bar.clientWidth } })
  const box = await page.locator('.lw-draw-toolbar').boundingBox()
  check('the pen toolbar is wider than its row at 1000 px', (await state()).wide, JSON.stringify(await state()))
  await page.mouse.move(box.x + 100, box.y + box.height / 2)
  await page.mouse.wheel(0, 300)
  await sleep(500)
  check('a vertical mouse wheel scrolls the toolbar sideways', (await state()).left > 0, JSON.stringify(await state()))
  await page.mouse.wheel(0, 2000)
  await sleep(500)
  const reachable = await page.evaluate(() => {
    const bar = document.querySelector('.lw-draw-toolbar').getBoundingClientRect()
    const more = [...document.querySelectorAll('.lw-draw-toolbar button')].find((button) => button.getAttribute('aria-label') === 'Mehr Werkzeuge')?.getBoundingClientRect()
    return Boolean(more) && more.right <= bar.right + 1 && more.left >= bar.left - 1
  })
  check('scrolled to the end, the "Mehr Werkzeuge" button is inside the visible bar', reachable)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`toolbar wheel: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
