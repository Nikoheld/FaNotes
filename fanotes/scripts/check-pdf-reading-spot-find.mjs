// Real Electron check (Xvfb, temp profile, synthetic PDF): a PDF note reopens where it was left, also when the last move
// move was a find match revealed by the find bar (the bar's own scroll is not a wheel or key camera; it used to be
// forgotten, and the note came back at the top or about one page away from the match).
//   node scripts/check-pdf-reading-spot-find.mjs   (skips without xvfb, dist/ or playwright-core; set PLAYWRIGHT_CORE)
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`pdf reading spot with find: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (process.platform !== 'linux') skip('Linux only')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, until, dismissNotices, openFile, waitPdfRendered, makePdf } = flow

const failures = []
const expect = (condition, message) => { if (!condition) { failures.push(message); console.log(`  FAIL ${message}`) } }

const run = async () => {
  const label = 'with the find bar open'
  console.log(`reading spot ${label}`)
  const profile = createProfile('pdf-spot-find-')
  fs.writeFileSync(path.join(profile.vault, 'Lang.pdf'), makePdf(Array(8).fill('[0 0 595 842]')))
  const app = launch(profile)
  let browser
  try {
    const connected = await connect(app)
    browser = connected.browser
    const page = connected.page
    await sleep(1000)
    await dismissNotices(page)
    await openFile(page, 'Lang')
    await waitPdfRendered(page, 1)
    await sleep(1500)
    // The page number under the top edge and how far it is above/below it: the reading spot in page terms.
    const spot = () => page.evaluate(() => {
      const scroller = document.querySelector('.pdf-note-view')?.closest('.paper-view, .unified-note-view')
      const top = scroller?.getBoundingClientRect().top ?? 0
      const pages = [...document.querySelectorAll('[data-pdf-page]')].map((node) => ({ page: Number(node.dataset.pdfPage), top: node.getBoundingClientRect().top - top, height: node.getBoundingClientRect().height }))
      const hit = pages.find((entry) => entry.top + entry.height > 0) ?? pages[0]
      return hit ? { page: hit.page, offset: Math.round(-hit.top) } : null
    })
    await page.focus('.pdf-note-view')
    await page.keyboard.press('Control+f')
    await sleep(400)
    await page.keyboard.type('Seite 6')
    expect(await page.locator('.fanotes-find').count() === 1, 'the find bar is not open')
    // Wait for the camera to reach the match instead of a fixed pause: on a cold start the text extraction and the
    // first layout take a varying time, and a tab closed before the match was revealed proves nothing.
    await until(async () => ((await spot())?.page ?? 0) >= 5, 'the first match was not revealed', 30_000)
    // A second match step: the camera moves again, and the bar stays open while the tab closes.
    await page.locator('.fanotes-find input[name="search"]').fill('Seite 3')
    await until(async () => { const now = await spot(); return now && now.page >= 2 && now.page <= 3 }, 'the second match was not revealed', 30_000)
    // The camera stands still: two equal readings a beat apart.
    let before = await spot()
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await sleep(300)
      const next = await spot()
      const still = before && next && before.page === next.page && Math.abs(before.offset - next.offset) < 2
      before = next
      if (still) break
    }
    expect(before && before.page >= 2, `the match did not move the view (${JSON.stringify(before)})`)
    await page.keyboard.press('Control+Shift+W')
    await page.waitForFunction(() => !document.querySelector('.pdf-note-view'), null, { timeout: 15_000 }).catch(() => undefined)
    expect(await page.locator('.pdf-note-view').count() === 0, `${label}: the tab did not close`)
    await openFile(page, 'Lang')
    await waitPdfRendered(page, 1)
    // The remembered camera is re-applied while the pages lay out: wait until it has landed (bounded), then judge it.
    let after = await spot()
    const landed = (value) => value && before && value.page === before.page && Math.abs(value.offset - before.offset) < 40
    for (let attempt = 0; attempt < 50 && !landed(after); attempt += 1) {
      await sleep(300)
      after = await spot()
    }
    await sleep(700)
    after = await spot()
    console.log(`  before ${JSON.stringify(before)} after ${JSON.stringify(after)}`)
    expect(before && after && before.page === after.page && Math.abs(before.offset - after.offset) < 40, `${label}: reopened at ${JSON.stringify(after)}, left at ${JSON.stringify(before)}`)
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

await run()
if (failures.length) { console.error(`pdf reading spot with find: ${failures.length} failure(s)`); process.exit(1) }
console.log('pdf reading spot with find: ok')
