// Real Electron check: handwriting on a long PDF note survives closing and reopening the note.
//
// Bug: a PDF note's sheet is as tall as its pages. Past ~51,000 px (about 45 A4 pages) the sheet was taller than the
// board's page cap (WRITE_CAP_HEIGHT), so reopening the note rejected the saved `sourceHeight`, read every stroke's
// 0-1 height against a stand-in page of a few hundred px, and the next save wrote the strokes collapsed at the top
// of the document: the handwriting was gone for good.
// Synthetic 26 page PDF of tall pages (sheet ~64,000 px), a stroke on page 2 and one on page 24, then another note
// and back. The saved strokes must stay on their sheet pixel and on their pages.
// Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { PDFDocument } from 'pdf-lib'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, stop, waitPdfRendered } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')
const skip = (why) => { console.log(`pdf-ink-tall-sheet: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const { ok, failed } = createReporter()
const PAGES = 26
const profile = createProfile('pdf-ink-tall-')
const pdf = await PDFDocument.create()
for (let index = 0; index < PAGES; index += 1) pdf.addPage([200, 600]).drawText(`Seite ${index + 1}`, { x: 20, y: 30, size: 18 })
fs.writeFileSync(path.join(profile.vault, 'Lang.pdf'), await pdf.save())
fs.writeFileSync(path.join(profile.vault, 'Andere.md'), '# Andere\n\nText.\n')

const savedInk = () => {
  const { payload } = famd.parseFamd(fs.readFileSync(path.join(profile.vault, 'Lang.famd'), 'utf8'))
  const ink = payload.ink
  return { height: ink.sourceHeight, tops: ink.strokes.map((stroke) => Math.min(...stroke.points.map((point) => point.y)) * ink.sourceHeight).sort((a, b) => a - b) }
}

const app = launch(profile, ['--force-device-scale-factor=2'])
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await page.setViewportSize({ width: 1400, height: 950 }).catch(() => {})
  const cdp = await page.context().newCDPSession(page)
  const pen = async (points) => {
    const base = { button: 'left', pointerType: 'pen', force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType: 'pen' })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
    for (const point of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...base }); await sleep(10) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
  }
  const penMode = async () => {
    if (await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) return
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  const scrollTo = async (number) => {
    for (let round = 0; round < 5; round += 1) {
      await page.evaluate((n) => document.querySelector(`[data-pdf-page="${n}"]`)?.scrollIntoView({ block: 'center' }), number)
      await sleep(600)
    }
  }
  const pageRect = (number) => page.evaluate((n) => { const rect = document.querySelector(`[data-pdf-page="${n}"]`).getBoundingClientRect(); return { x: rect.left, y: rect.top, w: rect.width, h: rect.height } }, number)
  // Where the ink on page `number` is painted, as fractions of the page's height.
  const paintedFraction = (number) => page.evaluate((n) => {
    const element = document.querySelector(`[data-pdf-page="${n}"]`)
    const box = element.getBoundingClientRect()
    let top = Infinity
    for (const canvas of document.querySelectorAll('.unified-paper canvas.lw-tablet-canvas-committed')) {
      if (!canvas.width) continue
      const rect = canvas.getBoundingClientRect()
      const ky = rect.height / canvas.height
      const from = Math.max(0, Math.floor((box.top - rect.top) / ky))
      const to = Math.min(canvas.height, Math.ceil((box.bottom - rect.top) / ky))
      if (to <= from) continue
      const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, from, canvas.width, to - from).data
      for (let y = 0; y < to - from && top === Infinity; y += 1) {
        for (let x = 0; x < canvas.width; x += 1) if (data[(y * canvas.width + x) * 4 + 3] > 60) { top = (rect.top + (from + y) * ky - box.top) / box.height; break }
      }
    }
    return top === Infinity ? null : top
  }, number)

  await openFile(page, 'Lang')
  await waitPdfRendered(page, 1)
  await sleep(3000)
  await penMode()
  const sheetHeight = await page.evaluate(() => document.querySelector('.unified-paper').offsetHeight)
  ok('the sheet is taller than the old page cap', sheetHeight > 51_000, `${sheetHeight}px`)
  for (const number of [2, 24]) {
    await scrollTo(number)
    const rect = await pageRect(number)
    const y = Math.max(rect.y, 120) + 150
    await pen(Array.from({ length: 30 }, (_u, k) => ({ x: rect.x + rect.w * (0.2 + k * 0.01), y: y + 10 * Math.sin(k / 3) })))
    await sleep(400)
  }
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) { try { if (savedInk().tops.length === 2) break } catch { /* not written yet */ } await sleep(300) }
  const before = savedInk()
  ok('both strokes are saved', before.tops.length === 2, JSON.stringify(before))
  ok('the saved sheet is as tall as the pages', before.height > 51_000, String(before.height))
  await scrollTo(2)
  const paintedBefore = await paintedFraction(2)

  await openFile(page, 'Andere')
  await page.waitForSelector('.cm-content', { timeout: 30_000 })
  await sleep(2500)
  await openFile(page, 'Lang')
  await waitPdfRendered(page, 1)
  await sleep(5000)
  await scrollTo(24)
  await sleep(1500)
  await scrollTo(2)
  await sleep(1500)
  const after = savedInk()
  ok('reopening keeps the saved sheet height', Math.abs(after.height - before.height) < 2, `${before.height} -> ${after.height}`)
  ok('reopening leaves every stroke on its sheet pixel', after.tops.length === 2 && after.tops.every((top, index) => Math.abs(top - before.tops[index]) < 4), `${before.tops.map(Math.round)} -> ${after.tops.map(Math.round)}`)
  const paintedAfter = await paintedFraction(2)
  ok('the stroke on page 2 is painted at the same spot of its page', paintedBefore !== null && paintedAfter !== null && Math.abs(paintedBefore - paintedAfter) < 0.01, `${paintedBefore} -> ${paintedAfter}`)
} finally {
  await stop(app, browser)
  profile.dispose()
}
const bad = failed()
console.log(bad ? `pdf-ink-tall-sheet: ${bad} failed` : 'pdf-ink-tall-sheet: ok')
process.exit(bad ? 1 : 0)
