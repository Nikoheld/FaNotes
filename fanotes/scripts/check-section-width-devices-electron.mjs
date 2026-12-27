// Real Electron: a narrowed section band keeps its place on the ink on every window, DPR and content width.
//   Regression: the sheet is as wide as the editor (never narrower than the saved page). Opening a note in a wider
//   window, at another display scale or content width makes the sheet wider, and the board rescales every stroke so
//   the ink keeps its paper pixel. The band's left and right edges (fractions of the same sheet) were not rescaled,
//   so the band stretched with the window while the ink stayed put, and the next save stored the stretched edges.
//   This writes a note whose band edges sit exactly on two vertical strokes, opens it in a narrow window, a wide
//   window with another content width, back in the narrow one and at a 125 % display scale, draws (and saves) in
//   each, and compares the drawn band edges with the drawn strokes on screen and in the saved file. A second band,
//   folded on the 900 px sheet, is unfolded on the wide one: its ink must come back on its band edges too. A second
//   note's untouched full-width band (edges 0 and 1) must reach both edges of the sheet on every window instead.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, quit, root, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`section width devices: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('section width devices: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const at = '2026-11-01T00:00:00.000Z'
const profile = createProfile('section-width-devices-')
const notePath = path.join(profile.vault, 'Breite.famd')
const SHEET_W = 900
const SHEET_H = 1273
const LEFT = 0.2
const RIGHT = 0.7
// A vertical pen line at sheet x (0–1), through the body of the band.
const vertical = (x) => ({
  color: '#000000', baseWidth: 3, tool: 'pen',
  points: Array.from({ length: 9 }, (_, k) => ({ x, y: 0.2 + k * 0.02, t: k * 16, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
})
fs.writeFileSync(notePath, serializeFamd('# Breite\n\n', {
  ...emptyFamdPayload(at),
  ink: {
    schemaVersion: 1, title: 'Breite', paperStyle: 'blank', sourceWidth: SHEET_W, sourceHeight: SHEET_H, createdAt: at, updatedAt: at,
    // The band's edges sit exactly on these two lines.
    strokes: [vertical(LEFT), vertical(RIGHT)],
    sections: [
      { id: 's1', top: 0.12, bodyTop: 0.17, collapsed: false, left: LEFT, width: RIGHT, title: 'Abschnitt', hidden: null },
      // Folded on the 900 px sheet: its ink is x 0–1 of that box. It is unfolded on a wider sheet below.
      {
        id: 's2', top: 0.45, bodyTop: 0.5, collapsed: true, left: LEFT, width: RIGHT, title: 'Eingeklappt',
        hidden: { widthPx: SHEET_W, heightPx: 240, strokes: [LEFT, RIGHT].map((x) => ({ ...vertical(x), points: vertical(x).points.map((point, k) => ({ ...point, y: 0.15 + k * 0.0875 })) })) },
      },
    ],
  },
  paperStyle: 'blank',
}))

const setConfig = (settings) => {
  const file = path.join(profile.userData, 'config.json')
  const config = JSON.parse(fs.readFileSync(file, 'utf8'))
  config.settings = { ...config.settings, ...settings }
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
}

const shots = process.env.SECTION_SHOTS || profile.temporary
fs.mkdirSync(shots, { recursive: true })
const readDisk = (file = notePath) => parseFamd(fs.readFileSync(file, 'utf8')).payload.ink
// A second note with an untouched full-width band (edges 0 and 1 are left out of the file): it reaches both sheet
// edges on every window, while its stroke keeps its pixel.
const fullPath = path.join(profile.vault, 'Voll.famd')
fs.writeFileSync(fullPath, serializeFamd('# Voll\n\n', {
  ...emptyFamdPayload(at),
  ink: {
    schemaVersion: 1, title: 'Voll', paperStyle: 'blank', sourceWidth: SHEET_W, sourceHeight: SHEET_H, createdAt: at, updatedAt: at,
    strokes: [vertical(0.5)],
    sections: [{ id: 'f1', top: 0.12, bodyTop: 0.17, collapsed: false, title: 'Ganze Breite', hidden: null }],
  },
  paperStyle: 'blank',
}))

/** A band header and the two lines in its body, in CSS px from the sheet's left edge, plus the sheet width. */
const measure = (page, index = 0) => page.evaluate((index) => {
  const header = document.querySelectorAll('.lw-ink-section-header')[index]
  const sections = document.querySelector('.lw-ink-sections')
  if (!header || !sections) return null
  const sheet = sections.getBoundingClientRect()
  const band = header.getBoundingClientRect()
  // One row through the body, composed from every ink canvas on the paper, scanned for the two dark lines.
  const rowY = band.bottom + 100
  const width = Math.round(sheet.width)
  const strip = document.createElement('canvas')
  strip.width = width
  strip.height = 1
  const context = strip.getContext('2d')
  const paper = header.closest('.unified-paper') ?? document
  for (const canvas of paper.querySelectorAll('canvas')) {
    const r = canvas.getBoundingClientRect()
    if (r.width < 1 || r.height < 1 || rowY < r.top || rowY > r.bottom) continue
    const sx = canvas.width / r.width
    const sy = canvas.height / r.height
    try { context.drawImage(canvas, (sheet.left - r.left) * sx, (rowY - r.top) * sy, width * sx, sy, 0, 0, width, 1) } catch { /* tainted or empty */ }
  }
  const data = context.getImageData(0, 0, width, 1).data
  const runs = []
  for (let x = 0; x < width; x += 1) {
    const alpha = data[x * 4 + 3]
    const dark = alpha > 80 && data[x * 4] < 90 && data[x * 4 + 1] < 90 && data[x * 4 + 2] < 90
    const last = runs.at(-1)
    if (!dark) continue
    if (last && x - last.to <= 2) { last.to = x; last.sum += x; last.n += 1 } else runs.push({ from: x, to: x, sum: x, n: 1 })
  }
  return {
    sheetW: sheet.width,
    bandLeft: band.left - sheet.left,
    bandRight: band.right - sheet.left,
    lines: runs.map((run) => run.sum / run.n + 0.5),
    dpr: window.devicePixelRatio,
    windowW: window.innerWidth,
  }
}, index)

/** Scrolls the pane so the first band is in view, centred: both of its edges are in the screenshot. */
const frame = (page) => page.evaluate(() => {
  const header = document.querySelector('.lw-ink-section-header')
  const scroller = header?.closest('.unified-note-view')
  if (!header || !scroller) return
  const h = header.getBoundingClientRect()
  const s = scroller.getBoundingClientRect()
  scroller.scrollLeft += (h.left + h.right) / 2 - (s.left + s.right) / 2
  scroller.scrollTop += h.top - s.top - 40
})

const openNote = async (page, name = 'Breite') => {
  await dismissNotices(page)
  await page.locator('.file-tree__row', { hasText: name }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas') && document.querySelector('.lw-ink-section-header'), null, { timeout: 60_000 })
  await sleep(3000)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(900)
  }
}

/** A short pen stroke low on the sheet, far from the band: the note is changed and saved by the app. */
const scribble = async (page) => {
  const cdp = await page.context().newCDPSession(page)
  // Inside the part of the sheet that is on screen, low in the pane and away from the scanned row.
  const box = await page.evaluate(() => {
    const sheet = document.querySelector('.lw-ink-sections').getBoundingClientRect()
    const pane = document.querySelector('.unified-paper').closest('.unified-note-view')?.getBoundingClientRect() ?? sheet
    const left = Math.max(sheet.left, pane.left)
    const right = Math.min(sheet.right, pane.right)
    return { x: (left + right) / 2, y: Math.min(sheet.bottom, pane.bottom) - 90 }
  })
  const points = Array.from({ length: 10 }, (_, k) => ({ x: box.x - 30 + k * 6, y: box.y + Math.sin(k) * 5 }))
  const base = { button: 'left', pointerType: 'pen', force: 0.5 }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType: 'pen' })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
  for (const point of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...base }); await sleep(16) }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
  await cdp.detach().catch(() => {})
}

const setups = [
  { name: 'narrow', bounds: { width: 1000, height: 900 }, args: [], settings: { readableLineLength: false } },
  { name: 'wide-content', bounds: { width: 1440, height: 1000 }, unfold: true, args: [], settings: { readableLineLength: true, contentWidth: 1200 } },
  { name: 'narrow-again', bounds: { width: 1000, height: 900 }, args: [], settings: { readableLineLength: false } },
  // Windows at 125 % display scale with the app zoomed out (last: Chromium keeps a page zoom of its own).
  { name: 'scale-125-zoom-80', bounds: { width: 1440, height: 1000 }, zoom: 0.8, args: ['--force-device-scale-factor=1.25'], settings: { readableLineLength: true, contentWidth: 760 } },
]
let strokesBefore = 2
let unfolded = false
for (const setup of setups) {
  setConfig(setup.settings)
  // The window size (and app zoom) the main process restores at start.
  fs.writeFileSync(path.join(profile.userData, 'window-state.json'), JSON.stringify({ x: 0, y: 0, ...setup.bounds, maximized: false, uiZoom: setup.zoom ?? 1 }))
  const app = launch(profile, setup.args)
  let browser = null
  let page = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    page = connected.page
    await openNote(page)
    await frame(page)
    await sleep(600)
    const seen = await measure(page)
    if (!seen) { check(`${setup.name}: the band renders`, false); continue }
    const [lineLeft, lineRight] = [seen.lines[0], seen.lines.at(-1)]
    // Sheet px per CSS px: the sheet is drawn 1:1 unless the page is zoomed, so compare in sheet px of the sheet shown.
    const detail = JSON.stringify({ ...seen, lines: seen.lines.map((x) => Math.round(x * 10) / 10) })
    console.log(`  ${setup.name}: window ${seen.windowW} css px, dpr ${seen.dpr}, sheet ${Math.round(seen.sheetW)} px, band ${seen.bandLeft.toFixed(1)}–${seen.bandRight.toFixed(1)}, lines ${lineLeft?.toFixed(1)} / ${lineRight?.toFixed(1)}`)
    check(`${setup.name}: both lines are found`, seen.lines.length >= 2, detail)
    check(`${setup.name}: the band's left edge is on the left line (≤1 px)`, Math.abs(seen.bandLeft - lineLeft) <= 1, detail)
    check(`${setup.name}: the band's right edge is on the right line (≤1 px)`, Math.abs(seen.bandRight - lineRight) <= 1, detail)
    check(`${setup.name}: the band is as wide as on the first sheet (450 px)`, Math.abs(seen.bandRight - seen.bandLeft - (RIGHT - LEFT) * SHEET_W) <= 1, detail)
    // The folded band: unfolded here on the wide sheet (folded on the 900 px one), then open in every later setup.
    if (setup.unfold) {
      await page.locator('.lw-ink-section-header').nth(1).locator('.lw-ink-section-toggle').click()
      await sleep(1500)
    }
    const folded = await measure(page, 1)
    if (setup.unfold || unfolded) {
      unfolded = true
      const foldedDetail = JSON.stringify({ ...folded, lines: folded?.lines.map((x) => Math.round(x * 10) / 10) })
      console.log(`  ${setup.name} (unfolded band): band ${folded?.bandLeft.toFixed(1)}–${folded?.bandRight.toFixed(1)}, lines ${folded?.lines[0]?.toFixed(1)} / ${folded?.lines.at(-1)?.toFixed(1)}`)
      check(`${setup.name}: unfolded ink is found`, (folded?.lines.length ?? 0) >= 2, foldedDetail)
      check(`${setup.name}: the unfolded band's edges are on its own ink (≤1 px)`, Boolean(folded) && Math.abs(folded.bandLeft - folded.lines[0]) <= 1 && Math.abs(folded.bandRight - folded.lines.at(-1)) <= 1, foldedDetail)
    }
    await page.screenshot({ path: path.join(shots, `section-width-${setup.name}.png`) })
    await scribble(page)
    let disk = null
    for (let attempt = 0; attempt < 40; attempt += 1) {
      disk = readDisk()
      if (disk.strokes.length > strokesBefore) break
      await sleep(500)
    }
    strokesBefore = disk.strokes.length
    const band = disk.sections.find((section) => section.id === 's1')
    const xs = (stroke) => stroke.points.map((point) => (Array.isArray(point) ? point[0] : point.x))
    // The vertical lines (the band's own and, once unfolded, the folded band's): two distinct x positions.
    const columns = [...new Set(disk.strokes.filter((stroke) => { const x = xs(stroke); return Math.max(...x) - Math.min(...x) < 1e-6 }).map((stroke) => Math.round(xs(stroke)[0] * 1e6) / 1e6))].sort((a, b) => a - b)
    const savedDetail = JSON.stringify({ sourceWidth: disk.sourceWidth, left: band?.left ?? 0, right: band?.width ?? 1, columns })
    check(`${setup.name}: the change was saved`, disk.strokes.length >= 3, savedDetail)
    check(`${setup.name}: saved left edge on the saved left line (≤1 sheet px)`, columns.length === 2 && Math.abs(((band?.left ?? 0) - columns[0]) * disk.sourceWidth) <= 1, savedDetail)
    check(`${setup.name}: saved right edge on the saved right line (≤1 sheet px)`, columns.length === 2 && Math.abs(((band?.width ?? 1) - columns[1]) * disk.sourceWidth) <= 1, savedDetail)
    // The full-width band: on the sheet's edges, saved as full width; its stroke keeps its pixel (450 px).
    await openNote(page, 'Voll')
    await frame(page)
    await sleep(600)
    const full = await measure(page)
    const fullDetail = JSON.stringify({ ...full, lines: full?.lines.map((x) => Math.round(x * 10) / 10) })
    console.log(`  ${setup.name} (full-width band): sheet ${Math.round(full?.sheetW ?? 0)} px, band ${full?.bandLeft.toFixed(1)}–${full?.bandRight.toFixed(1)}, stroke ${full?.lines[0]?.toFixed(1)}`)
    check(`${setup.name}: the full-width band reaches both sheet edges (≤1 px)`, Boolean(full) && Math.abs(full.bandLeft) <= 1 && Math.abs(full.bandRight - full.sheetW) <= 1, fullDetail)
    check(`${setup.name}: the stroke under the full-width band keeps its pixel`, Boolean(full) && full.lines.length === 1 && Math.abs(full.lines[0] - 0.5 * SHEET_W) <= 1, fullDetail)
    await page.screenshot({ path: path.join(shots, `section-width-full-${setup.name}.png`) })
    const fullBefore = readDisk(fullPath).strokes.length
    await scribble(page)
    let fullDisk = null
    for (let attempt = 0; attempt < 40; attempt += 1) {
      fullDisk = readDisk(fullPath)
      if (fullDisk.strokes.length > fullBefore) break
      await sleep(500)
    }
    const fullBand = fullDisk.sections.find((section) => section.id === 'f1')
    check(`${setup.name}: the full-width band is saved as full width`, fullDisk.strokes.length > fullBefore && !fullBand?.left && (fullBand?.width ?? 1) === 1, JSON.stringify({ left: fullBand?.left, width: fullBand?.width, strokes: fullDisk.strokes.length }))
  } catch (error) {
    check(`${setup.name}: flow completed`, false, error instanceof Error ? error.message : String(error))
  } finally {
    await quit(app, page)
    await stop(app, browser)
  }
}
profile.dispose()
console.log(`section width devices: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
