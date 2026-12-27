// Real Electron: marker overlap, per-brush width persistence and hairline pen widths.
//   - Two same-colour Marker strokes that overlap are one even surface: no darker or lighter line in the
//     overlap or along its edge (pixel test on the committed canvas).
//   - The Marker width survives a tool switch and an app restart.
//   - A shown pen width of 1.2 (stored 0.28, the hairline range) can be set on the width slider, is drawn thinner than 1 px and is saved.
//     The slider shows widths from 1 up; the stored width is the shown one minus 1 (hairlines are stretched over 1 to 2).
// Needs `vite build`, xvfb-run and playwright-core. Synthetic vault and temp profile only.
//   PEN_MARKER_SHOTS=<dir> saves screenshots.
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
if (skipReason) { console.log(`pen marker electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('pen marker electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
// A stuck app must fail the check, not hold the CI job.
setTimeout(() => { console.error('pen marker electron: timed out'); process.exit(1) }, 420_000).unref()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const shots = process.env.PEN_MARKER_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const at = '2026-12-07T00:00:00.000Z'
const profile = createProfile('pen-marker-electron-', { theme: 'light' })
const notePath = path.join(profile.vault, 'Marker.famd')
fs.writeFileSync(notePath, serializeFamd('# Marker\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Marker', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [] },
  paperStyle: 'plain',
  textFields: [],
}))

const MARKER_WIDTH = 14 // stored; the slider and the chip show 15
const MARKER_SHOWN = MARKER_WIDTH + 1
const HAIR_SHOWN = 1.2
const HAIR_STORED = 0.28
const session = async (run) => {
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const { page } = connected
    await dismissNotices(page)
    const cdp = await page.context().newCDPSession(page)
    const drag = async (points) => {
      const base = { button: 'left', pointerType: 'pen', force: 0.5 }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType: 'pen' })
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
      for (const point of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...base }); await sleep(16) }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
      await sleep(400)
    }
    const steps = (from, to, count = 24) => Array.from({ length: count + 1 }, (_, k) => ({ x: from.x + (to.x - from.x) * k / count, y: from.y + (to.y - from.y) * k / count }))
    const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
    await page.locator('.file-tree__row', { hasText: 'Marker' }).first().click()
    await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
    await sleep(2500)
    if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
      await page.keyboard.press('Control+d')
      await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
      await sleep(700)
    }
    const strokesOnDisk = () => parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink?.strokes ?? []
    const waitStrokes = async (count) => {
      const end = Date.now() + 12_000
      while (Date.now() < end && strokesOnDisk().length < count) await sleep(500)
      return strokesOnDisk()
    }
    const canvasBox = () => page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
    // Sets a range input inside an open size chip the way a drag would.
    const setChipWidth = async (value) => {
      await page.locator('.lw-size-chip button').first().click()
      await sleep(250)
      await page.evaluate((next) => {
        const input = [...document.querySelectorAll('.lw-size-pop input[type="range"]')].at(-1)
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(input, String(next))
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
      }, value)
      await sleep(250)
      await page.keyboard.press('Escape')
      await sleep(200)
    }
    const chipText = () => page.locator('.lw-size-chip').first().innerText()
    await run({ page, drag, steps, shot, waitStrokes, canvasBox, setChipWidth, chipText, strokesOnDisk })
    await sleep(800)
    await quit(app, page)
  } finally {
    await stop(app, browser)
  }
}

try {
  await session(async ({ page, drag, steps, shot, waitStrokes, canvasBox, setChipWidth, chipText }) => {
    const canvas = await canvasBox()
    // ---- Hairline pen: 0.3 ----------------------------------------------------------------
    await drag(steps({ x: canvas.x + canvas.w * 0.2, y: 130 }, { x: canvas.x + canvas.w * 0.6, y: 130 }))
    await waitStrokes(1)
    await setChipWidth(HAIR_SHOWN)
    check('the pen width chip shows 1.2', (await chipText()).includes('1.2'), await chipText())
    await drag(steps({ x: canvas.x + canvas.w * 0.2, y: 170 }, { x: canvas.x + canvas.w * 0.6, y: 170 }))
    let strokes = await waitStrokes(2)
    check('a shown pen width of 1.2 is saved as the stored 0.28', strokes.length === 2 && Math.abs(strokes[1].baseWidth - HAIR_STORED) < 1e-6, JSON.stringify(strokes.map((stroke) => stroke.baseWidth)))
    // Thinner than a pixel: the line's alpha stays well under a full pixel's, and the control line is solid.
    const lineAlpha = (y) => page.evaluate((screenY) => {
      const el = document.querySelector('.paper-view .lw-tablet-canvas-committed')
      const rect = el.getBoundingClientRect()
      const sx = el.width / rect.width
      const data = el.getContext('2d', { willReadFrequently: true }).getImageData(Math.round((window.innerWidth * 0.45 - rect.left) * sx), Math.round((screenY - rect.top) * sx) - 6, 1, 12).data
      let sum = 0
      for (let i = 3; i < data.length; i += 4) sum += data[i]
      return sum / 255 / sx
    }, y)
    const controlCoverage = await lineAlpha(130)
    const hairCoverage = await lineAlpha(170)
    check('a 0.3 pen line is about 0.3 px thick, the 3.5 line about 3.5', hairCoverage > 0.12 && hairCoverage < 0.6 && controlCoverage > 2.8, `hair=${hairCoverage.toFixed(2)} control=${controlCoverage.toFixed(2)}`)
    await shot('hairline-pen')

    // ---- Marker: width and overlap --------------------------------------------------------
    await page.locator('button[aria-label="Marker"]').first().click()
    await sleep(500)
    await setChipWidth(MARKER_SHOWN)
    const y0 = 300
    await drag(steps({ x: canvas.x + canvas.w * 0.2, y: y0 }, { x: canvas.x + canvas.w * 0.7, y: y0 }))
    await drag(steps({ x: canvas.x + canvas.w * 0.3, y: y0 + MARKER_WIDTH * 0.45 }, { x: canvas.x + canvas.w * 0.8, y: y0 + MARKER_WIDTH * 0.45 }))
    await drag(steps({ x: canvas.x + canvas.w * 0.25, y: y0 + MARKER_WIDTH * 1.2 }, { x: canvas.x + canvas.w * 0.75, y: y0 + MARKER_WIDTH * 1.2 }))
    await shot('marker-overlap')
    // The 0.3 line is thinner than the control line.
    // Column through the overlap of all three strokes: every pixel between the outer edges is the same solid colour.
    const column = await page.evaluate(([topY, x]) => {
      const canvasEl = document.querySelector('.paper-view .lw-tablet-canvas-committed')
      const rect = canvasEl.getBoundingClientRect()
      const sx = canvasEl.width / rect.width
      const px = Math.round((x - rect.left) * sx)
      const data = canvasEl.getContext('2d', { willReadFrequently: true }).getImageData(px, Math.max(0, Math.round((topY - rect.top) * sx) - 40), 1, 160).data
      const rows = []
      for (let i = 0; i < data.length; i += 4) rows.push([data[i], data[i + 1], data[i + 2], data[i + 3]])
      return rows
    }, [y0, canvas.x + canvas.w * 0.5])
    const inked = column.map((pixel, index) => (pixel[3] > 0 ? index : -1)).filter((index) => index >= 0)
    const first = inked[0]
    const last = inked.at(-1)
    const inner = column.slice(first + 2, last - 1)
    const reference = inner[Math.floor(inner.length / 2)]
    const worst = inner.reduce((acc, pixel) => Math.max(acc, Math.abs(pixel[3] - reference[3]), Math.abs(pixel[0] - reference[0]), Math.abs(pixel[1] - reference[1]), Math.abs(pixel[2] - reference[2])), 0)
    check('overlapping marker strokes read as one surface', inner.length > 10 && inner.every((pixel) => pixel[3] >= 250) && worst <= 3, `rows=${inner.length} worst=${worst} ref=${reference}`)
    strokes = await waitStrokes(5)
    check('the marker strokes keep the chosen width', strokes.slice(2).every((stroke) => Math.abs(stroke.baseWidth - MARKER_WIDTH) < 1e-6), JSON.stringify(strokes.map((stroke) => stroke.baseWidth)))

    // ---- Width survives a tool switch -----------------------------------------------------
    await page.locator('button[aria-label="Schreiben"], button[aria-label="Stift"]').first().click().catch(() => {})
    await sleep(400)
    await page.locator('button[aria-label="Marker"]').first().click()
    await sleep(500)
    check('the marker width survives a tool switch', (await chipText()).includes(String(MARKER_SHOWN)), await chipText())
  })

  // ---- Restart ------------------------------------------------------------------------
  await session(async ({ page, shot, chipText }) => {
    await page.locator('button[aria-label="Marker"]').first().click()
    await sleep(500)
    check('the marker width survives a restart', (await chipText()).includes(String(MARKER_SHOWN)), await chipText())
    await shot('marker-after-restart')
  })
} finally {
  profile.dispose()
}
console.log(`pen marker electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
