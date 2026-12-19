// Real Electron: ruler capture band, compass/construction colour, construction mode and the visibility toggle.
//   - A pen-down on the middle of the ruler grabs it and never inks; a pen-down a hair inside the edge or a little
//     outside it inks and snaps onto the edge; one far outside inks freely.
//   - Compass circles and Konstruktionsmodus strokes are tagged `construction: true` and drawn in the construction
//     colour; the colour is changeable; hiding construction is view-only (the note on disk keeps every stroke).
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
//   INK_TOOLS_SHOTS=<dir> saves screenshots.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, showSheetMiddle, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`ink tools electron: skipped (${skipReason})`); process.exit(0) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('ink tools electron: skipped (no playwright-core)'); process.exit(0) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const shots = process.env.INK_TOOLS_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const at = '2026-11-01T00:00:00.000Z'
const line = (color, from, to, extra = {}) => ({
  color, baseWidth: 4, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 20 }, (_, k) => ({ x: from[0] + (to[0] - from[0]) * k / 19, y: from[1] + (to[1] - from[1]) * k / 19, t: k * 8, pressure: 0.5 })),
  ...extra,
})
// One ordinary stroke and one legacy construction stroke (stored colour is only the fallback for other apps).
const seeded = [
  line('#d62828', [0.1, 0.12], [0.4, 0.12]),
  line('#123456', [0.1, 0.2], [0.4, 0.2], { construction: true }),
]
const profile = createProfile('ink-tools-electron-', { theme: process.env.INK_TOOLS_THEME || 'light' })
const notePath = path.join(profile.vault, 'Konstruktion.famd')
fs.writeFileSync(notePath, serializeFamd('# Konstruktion\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Konstruktion', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: seeded },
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
  const cdp = await page.context().newCDPSession(page)
  const drag = async (points, pointerType = 'pen') => {
    const base = { button: 'left', pointerType, force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
    for (const point of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...base }); await sleep(16) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
    await sleep(400)
  }
  const steps = (from, to, count = 16) => Array.from({ length: count + 1 }, (_, k) => ({ x: from.x + (to.x - from.x) * k / count, y: from.y + (to.y - from.y) * k / count }))
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
  const readStrokes = async (expected, timeout = 12_000) => {
    const end = Date.now() + timeout
    let list = []
    while (Date.now() < end) {
      list = parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink?.strokes ?? []
      if (list.length >= expected) return list
      await sleep(500)
    }
    return list
  }

  await page.locator('.file-tree__row', { hasText: 'Konstruktion' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  await showSheetMiddle(page)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  // The committed canvas: count pixels near a colour.
  const pixels = (rgb, tolerance = 40) => page.evaluate(([target, tol]) => {
    const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data
    let n = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 200 && Math.abs(data[i] - target[0]) < tol && Math.abs(data[i + 1] - target[1]) < tol && Math.abs(data[i + 2] - target[2]) < tol) n += 1
    }
    return n
  }, [rgb, tolerance])
  const GREY = [0x9a, 0xa3, 0xb0]

  // Seeded construction stroke: drawn in the construction colour, not its stored fallback.
  check('a legacy construction stroke is drawn in the construction colour', await pixels(GREY) > 30 && await pixels([0x12, 0x34, 0x56]) === 0)

  // ---- Ruler capture band -----------------------------------------------------------------
  await page.locator('.lw-draw-toolbar button[aria-label="Lineal"]').first().click()
  await page.waitForSelector('.lw-drafting-body', { timeout: 10_000 })
  await sleep(600)
  const body = () => page.evaluate(() => { const r = document.querySelector('.lw-drafting-body').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  const before = await body()
  const pxPerMm = before.h / 26
  const midX = before.x + before.w * 0.5
  const startCount = (await readStrokes(2)).length
  // 1. Middle of the ruler: grabs and moves it, no stroke.
  await drag(steps({ x: midX, y: before.y + before.h * 0.5 }, { x: midX + 60, y: before.y + before.h * 0.5 + 90 }))
  const moved = await body()
  check('a pen-down in the middle of the ruler moves it', Math.abs(moved.x - before.x) > 30 && Math.abs(moved.y - before.y) > 50, JSON.stringify({ before, moved }))
  await sleep(2500)
  check('a pen-down in the middle of the ruler draws nothing', (await readStrokes(startCount)).length === startCount)
  // 2. 40% from the edge, still deep in the body: also grabs.
  const deep = await body()
  await drag(steps({ x: deep.x + deep.w * 0.3, y: deep.y + deep.h * 0.4 }, { x: deep.x + deep.w * 0.3 + 40, y: deep.y + deep.h * 0.4 }))
  const deepAfter = await body()
  check('a pen-down 40% in grabs the ruler too', Math.abs(deepAfter.x - deep.x) > 20)
  await sleep(2500)
  check('a pen-down 40% in draws nothing', (await readStrokes(startCount)).length === startCount)
  // 3. A hair inside the top edge: inks and snaps to the edge (a straight line along it).
  const edge = await body()
  const edgeY = edge.y
  const x0 = edge.x + edge.w * 0.25
  await drag(steps({ x: x0, y: edgeY + 0.6 * pxPerMm }, { x: x0 + 140, y: edgeY + 0.6 * pxPerMm + 3 }))
  let strokes = await readStrokes(startCount + 1)
  const rimStroke = strokes.at(-1)
  check('a pen-down just inside the edge inks', strokes.length === startCount + 1, `${strokes.length}`)
  const spread = (stroke) => Math.max(...stroke.points.map((p) => p.y)) - Math.min(...stroke.points.map((p) => p.y))
  check('and snaps onto the edge (straight)', spread(rimStroke) < 0.0006, `${spread(rimStroke)}`)
  // 4. 2 mm outside the edge: inks and snaps.
  await drag(steps({ x: x0, y: edgeY - 2 * pxPerMm }, { x: x0 + 140, y: edgeY - 2 * pxPerMm - 4 }))
  strokes = await readStrokes(startCount + 2)
  const outStroke = strokes.at(-1)
  check('a pen-down 2 mm outside the edge inks', strokes.length === startCount + 2)
  check('and snaps onto the edge', spread(outStroke) < 0.0006, `${spread(outStroke)}`)
  // 5. 15 mm outside: free ink, not pulled to the edge.
  await drag(steps({ x: x0, y: edgeY - 15 * pxPerMm }, { x: x0 + 140, y: edgeY - 15 * pxPerMm - 30 }))
  strokes = await readStrokes(startCount + 3)
  const freeStroke = strokes.at(-1)
  check('far outside the edge the pen draws freely', strokes.length === startCount + 3 && spread(freeStroke) > 0.005, `${spread(freeStroke)}`)
  await shot('ruler-band')

  // ---- Construction mode ------------------------------------------------------------------
  await page.locator('.lw-drafting-panel button', { hasText: 'Konstruktionsmodus' }).first().click()
  await sleep(300)
  const canvas = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  await drag(steps({ x: canvas.x + canvas.w * 0.55, y: canvas.y + canvas.h * 0.3 }, { x: canvas.x + canvas.w * 0.85, y: canvas.y + canvas.h * 0.33 }))
  strokes = await readStrokes(startCount + 4)
  const modeStroke = strokes.at(-1)
  check('in Konstruktionsmodus a pen stroke is tagged construction in the colour', modeStroke?.construction === true && modeStroke.color === '#9aa3b0', JSON.stringify([modeStroke?.construction, modeStroke?.color]))
  await page.locator('.lw-drafting-panel button', { hasText: 'Konstruktionsmodus' }).first().click()
  await drag(steps({ x: canvas.x + canvas.w * 0.55, y: canvas.y + canvas.h * 0.4 }, { x: canvas.x + canvas.w * 0.85, y: canvas.y + canvas.h * 0.43 }))
  strokes = await readStrokes(startCount + 5)
  check('with the mode off a stroke is a normal one', strokes.length === startCount + 5 && !strokes.at(-1).construction)
  check('the seeded construction flag survives the save', strokes.some((stroke) => stroke.construction === true && stroke.color === '#123456'))

  // ---- Change the colour, hide, show ------------------------------------------------------
  await page.locator('.lw-construction-swatch').nth(3).click()
  await sleep(800)
  const BLUE = [0x5b, 0x8d, 0xef]
  check('changing the construction colour recolours construction strokes', await pixels(BLUE) > 60 && await pixels(GREY, 12) === 0)
  await shot('construction-colour')
  const count = (await readStrokes(startCount + 5)).length
  await page.locator('.lw-drafting-panel button', { hasText: 'Konstruktion anzeigen' }).first().click()
  await sleep(900)
  check('hiding construction removes it from the view', await pixels(BLUE) === 0)
  await shot('construction-hidden')
  await sleep(2000)
  check('hiding is view-only: the note keeps every stroke', (await readStrokes(count)).length === count && (await readStrokes(count)).filter((stroke) => stroke.construction).length >= 2)
  await page.locator('.lw-drafting-panel button', { hasText: 'Konstruktion anzeigen' }).first().click()
  await sleep(900)
  check('showing construction brings it back', await pixels(BLUE) > 60)

  // ---- Compass --------------------------------------------------------------------------
  await page.locator('.lw-ink-more button').first().click()
  await page.getByRole('menuitem', { name: 'Zirkel' }).first().click()
  await page.waitForSelector('.lw-drafting-panel button:has-text("Kreis")', { timeout: 10_000 })
  await page.locator('.lw-drafting-panel button', { hasText: /^Kreis$/ }).first().click()
  await sleep(600)
  strokes = await readStrokes(count + 1)
  const circle = strokes.at(-1)
  check('a compass circle is a construction stroke in the construction colour', circle?.construction === true && circle.pointerType !== 'x' && circle.color === '#5b8def', JSON.stringify([circle?.construction, circle?.color]))
  await shot('compass-circle')
  console.log(JSON.stringify({ strokes: strokes.length }))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`ink tools electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
