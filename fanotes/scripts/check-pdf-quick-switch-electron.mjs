// Quick switching between scanned PDFs with "Formularfelder" on (audit FN-07). All pdf.js painting shares one queue.
// The form field search of a PDF that was closed meanwhile asked pdf.js to paint a page of the destroyed document; that
// never settles, so the queue stood still and every PDF stayed white until a restart.
// 30 scans are clicked through quickly: first at the pace of a hand, then each one closed at the very moment its form
// field search waits for its picture (the pace alone hits that only by luck). After each round the last PDF must really show its picture
// (pixels of the canvas, not only its size), and at the end one that was opened before must show again too.
// Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE), @napi-rs/canvas for the scans.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, stop } from './lib/desktop-flow.mjs'
import { buildScanJpegPdf } from './lib/scan-pdf-fixture.mjs'

const skip = (why) => { console.log(`pdf-quick-switch-electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
// Several pages: their painting keeps the queue busy, so the search's own picture is still waiting in it when the PDF closes.
const scan = await buildScanJpegPdf(4)
if (!scan) skip('no @napi-rs/canvas')

const SCANS = 30
const ROUNDS = 2
/** Time on each PDF. The report's hand-made switching was 120-370 ms; the spread hits the paint at different moments. */
const DWELL_MS = [120, 180, 240, 300, 370]
const { ok, failed } = createReporter()
const profile = createProfile('pdf-switch-', { pdfFormFields: true })
const names = Array.from({ length: SCANS }, (_, index) => `Scan ${String(index + 1).padStart(2, '0')}`)
// A PDF comment behind %%EOF makes every file its own bytes: nothing is answered from the form field cache.
for (const name of names) fs.writeFileSync(path.join(profile.vault, `${name}.pdf`), Buffer.concat([scan, Buffer.from(`% ${name}\n`, 'latin1')]))

/** True once a canvas of page 1 of the open PDF holds a picture: a white page has no dark pixels. */
const pictureShown = (page, name, timeout) => page.waitForFunction((title) => {
  if (![...document.querySelectorAll('.file-tree__item.is-active .file-tree__name')].some((node) => node.textContent.includes(title))) return false
  return [...document.querySelectorAll('[data-pdf-page="1"] canvas')].some((canvas) => {
    if (!canvas.width || canvas.style.visibility === 'hidden') return false
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, Math.min(canvas.height, 400)).data
    let dark = 0
    for (let at = 0; at < data.length; at += 16) if (data[at] < 120) dark += 1
    return dark > 50
  })
}, name, { timeout, polling: 200 }).then(() => true, () => false)

/** What a failed round looked like: which PDF is open, its canvases, and how far the form field search came. */
const state = (page) => page.evaluate(() => ({
  active: [...document.querySelectorAll('.file-tree__item.is-active .file-tree__name')].map((node) => node.textContent),
  pages: document.querySelectorAll('[data-pdf-page]').length,
  canvases: [...document.querySelectorAll('[data-pdf-page="1"] canvas')].map((canvas) => `${canvas.width}x${canvas.height} ${canvas.style.visibility}`),
  form: window.__fanotesPdfForm?.stats() ?? null,
}))

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await openFile(page, names[0])
  ok('the first scan shows its picture', await pictureShown(page, names[0], 60_000))
  for (let round = 0; round < ROUNDS; round += 1) {
    // Clicked inside the page: a click over the debugging port takes up to a second here, which is not quick switching.
    const switched = await page.evaluate(async ([titles, dwell, atSearch]) => {
      let rows = 0
      let hits = 0
      let active = ''
      for (const [index, title] of titles.entries()) {
        const name = [...document.querySelectorAll('.file-tree__name')].find((node) => node.textContent === title)
        name?.click()
        if (!atSearch) await new Promise((resolve) => setTimeout(resolve, dwell[index % dwell.length]))
        else {
          // The risky moment: this PDF's search has read the page and now waits for its picture (nothing stored yet).
          const search = window.__fanotesPdfForm
          const from = performance.now()
          while (performance.now() - from < 1500) {
            const current = window.__fanotesPdfForm
            const stats = current && current !== search ? current.stats() : null
            if (stats && stats.workerMs > 0 && stats.pages === 0) { hits += 1; break }
            if (stats && stats.pages > 0) break
            await new Promise((resolve) => setTimeout(resolve, 4))
          }
        }
        const now = document.querySelector('.file-tree__item.is-active .file-tree__name')?.textContent ?? ''
        if (now && now !== active) rows += 1
        active = now
      }
      return { rows, hits }
    }, [names, DWELL_MS.map((_, index) => DWELL_MS[(index + round) % DWELL_MS.length]), round > 0])
    // The app may pass over a PDF that is clicked away at once (more so on a busy machine); some must have opened.
    ok(`round ${round + 1}: the clicks switch the PDF`, switched.rows >= 6, `${switched.rows} of ${SCANS} seen as the open one`)
    if (round > 0) ok(`round ${round + 1}: PDFs were closed while their form field search waited for a picture`, switched.hits >= 5, switched.hits)
    const last = names[SCANS - 1]
    // Under the 20 s after which the queue lets go of a stuck job: this must pass without that safety net.
    if (!ok(`round ${round + 1}: after ${SCANS} quick switches the last scan shows its picture`, await pictureShown(page, last, 15_000))) {
      console.log('state:', JSON.stringify(await state(page)))
      if (process.env.FANOTES_SHOT_DIR) await page.screenshot({ path: path.join(process.env.FANOTES_SHOT_DIR, 'quick-switch-failed.png') })
      break
    }
  }
  await openFile(page, names[3])
  ok('a scan opened before shows its picture again', await pictureShown(page, names[3], 15_000))
  await quit(app, page)
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `pdf-quick-switch-electron: ${failed()} failed` : 'pdf-quick-switch-electron: ok')
process.exit(failed() ? 1 : 0)
