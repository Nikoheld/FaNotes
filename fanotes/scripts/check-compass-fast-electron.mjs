// Real Electron: a fast pen stroke around the compass stays on the circle.
//   A fast pen sends few, widely spaced samples. Each one is projected onto the circle, but the stroke between
//   two of them used to be a straight chord that cut inside the circle. Every stored point must lie on the circle,
//   and the gaps between neighbours must be short enough that no chord leaves it by more than half a pixel:
//   clockwise over 0°/360°, and a whole turn and a bit counter-clockwise.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
//   COMPASS_FAST_SHOTS=<dir> saves screenshots.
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
if (skipReason) { console.log(`compass fast electron: skipped (${skipReason})`); process.exit(0) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('compass fast electron: skipped (no playwright-core)'); process.exit(0) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const shots = process.env.COMPASS_FAST_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const at = '2026-12-01T00:00:00.000Z'
// One ordinary stroke low on the page keeps the note an ink note from the start.
const seeded = [{
  color: '#d62828', baseWidth: 4, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 20 }, (_, k) => ({ x: 0.1 + 0.3 * k / 19, y: 0.92, t: k * 8, pressure: 0.5 })),
}]
const profile = createProfile('compass-fast-electron-', { theme: 'light' })
const notePath = path.join(profile.vault, 'Zirkel.famd')
fs.writeFileSync(notePath, serializeFamd('# Zirkel\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Zirkel', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: seeded },
  paperStyle: 'plain',
  textFields: [],
}))
const savedInk = () => parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink ?? {}
const readStrokes = async (expected, timeout = 15_000) => {
  const end = Date.now() + timeout
  let list = []
  while (Date.now() < end) {
    list = savedInk().strokes ?? []
    if (list.length >= expected) return list
    await sleep(400)
  }
  return list
}

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
  // A fast pen: each sample is its own move event, far from the one before.
  const drag = async (points) => {
    const base = { button: 'left', pointerType: 'pen', force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType: 'pen' })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
    for (const next of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: next.x, y: next.y, buttons: 1, ...base }); await sleep(16) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...base })
    await sleep(500)
  }

  await page.locator('.file-tree__row', { hasText: 'Zirkel' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  await showSheetMiddle(page)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }

  await page.locator('.lw-ink-more button').first().click()
  await page.getByRole('menuitem', { name: 'Zirkel' }).first().click()
  await page.waitForSelector('.lw-compass-centre', { timeout: 10_000 })
  await sleep(600)
  const centreOf = (selector) => page.evaluate((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  }, selector)
  const needle = await centreOf('.lw-compass-centre')
  const lead = await centreOf('.lw-compass-handle-ring')
  const screenRadius = Math.hypot(lead.x - needle.x, lead.y - needle.y)
  const pencilAngle = Math.atan2(lead.y - needle.y, lead.x - needle.x)
  check('the compass is on the page with a usable radius', screenRadius > 60, `${screenRadius}`)

  // The compass's own circle (Kreis) is the reference: its points are the exact circle in sheet coordinates.
  const before = (await readStrokes(1)).length
  await page.locator('.lw-drafting-panel button', { hasText: /^Kreis$/ }).first().click()
  const circle = (await readStrokes(before + 1)).at(-1)
  const xs = circle.points.map((p) => p.x)
  const ys = circle.points.map((p) => p.y)
  const ref = {
    cx: (Math.min(...xs) + Math.max(...xs)) / 2,
    cy: (Math.min(...ys) + Math.max(...ys)) / 2,
    rx: (Math.max(...xs) - Math.min(...xs)) / 2,
    ry: (Math.max(...ys) - Math.min(...ys)) / 2,
  }
  const sourceWidth = savedInk().sourceWidth ?? 900
  // Radius in source pixels (sheet x is a share of the source width).
  const radiusPx = ref.rx * sourceWidth
  check('the reference circle was drawn', circle.points.length > 100 && radiusPx > 20, JSON.stringify({ n: circle.points.length, radiusPx }))

  // The pen turn below would draw this very circle again, which the app (rightly) refuses: take the reference back first.
  await page.locator('.lw-tablet-canvas-live').first().focus().catch(() => {})
  await page.keyboard.press('Control+z')
  for (let waited = 0; waited < 15_000 && (savedInk().strokes ?? []).length !== before; waited += 400) await sleep(400)
  check('the reference circle is undone in one step', (savedInk().strokes ?? []).length === before, `${(savedInk().strokes ?? []).length}`)

  /** Distances off the circle (px), the largest chord sagitta between neighbours (px) and the signed sweep (degrees). */
  const measure = (stroke) => {
    const unit = stroke.points.map((p) => ({ u: (p.x - ref.cx) / ref.rx, v: (p.y - ref.cy) / ref.ry }))
    const off = unit.map(({ u, v }) => Math.abs(Math.hypot(u, v) - 1) * radiusPx)
    let sagitta = 0
    let sweep = 0
    let reversals = 0
    let lastSign = 0
    for (let k = 1; k < unit.length; k += 1) {
      let delta = Math.atan2(unit[k].v, unit[k].u) - Math.atan2(unit[k - 1].v, unit[k - 1].u)
      while (delta > Math.PI) delta -= 2 * Math.PI
      while (delta < -Math.PI) delta += 2 * Math.PI
      sweep += delta
      sagitta = Math.max(sagitta, radiusPx * (1 - Math.cos(Math.abs(delta) / 2)))
      const sign = Math.sign(delta)
      if (sign && lastSign && sign !== lastSign) reversals += 1
      if (sign) lastSign = sign
    }
    return { points: stroke.points.length, maxOffPx: Math.max(...off), maxSagittaPx: sagitta, sweepDeg: sweep * 180 / Math.PI, reversals }
  }
  const around = (fromDeg, toDeg, samples) => Array.from({ length: samples + 1 }, (_, k) => {
    const angle = pencilAngle + (fromDeg + (toDeg - fromDeg) * k / samples) * Math.PI / 180
    return { x: needle.x + Math.cos(angle) * screenRadius, y: needle.y + Math.sin(angle) * screenRadius }
  })

  // Angles count from the pencil. The pen lands on the lower left of the circle, away from the compass legs and
  // the drafting panel on the right; once down, the pointer is captured and may pass under both.
  // 1. Clockwise 280° in 16 samples (17.5° apart: a 2 px chord gap at r 35 mm), over the sheet's ±180° seam.
  await drag(around(120, 400, 16))
  const fast = (await readStrokes(before + 1)).at(-1)
  const a = measure(fast)
  check('a fast stroke on the compass is stored', (await readStrokes(before + 1)).length === before + 1, JSON.stringify(a))
  check('every stored point lies on the compass circle (< 0.25 px)', a.maxOffPx < 0.25, JSON.stringify(a))
  check('no chord between stored points leaves the circle by 0.5 px or more', a.maxSagittaPx < 0.5, JSON.stringify(a))
  check('the stroke runs the whole 280° clockwise, without turning back', Math.abs(a.sweepDeg - 280) < 3 && a.reversals === 0, JSON.stringify(a))
  await shot('01-fast-arc')

  // 2. A whole turn and a bit, counter-clockwise, 20 samples 19° apart: over the seam and past the start.
  await drag(around(150, -230, 20))
  const loop = (await readStrokes(before + 2)).at(-1)
  const b = measure(loop)
  check('a fast full circle is stored', (await readStrokes(before + 2)).length === before + 2, JSON.stringify(b))
  check('every point of the full circle lies on the circle', b.maxOffPx < 0.25, JSON.stringify(b))
  check('the full circle has no chord gap of 0.5 px or more', b.maxSagittaPx < 0.5, JSON.stringify(b))
  // A turn past 94 % closes to one clean circle (360°), whichever way round it was drawn.
  check('the full circle closes to one turn without turning back', Math.abs(Math.abs(b.sweepDeg) - 360) < 3 && b.reversals === 0, JSON.stringify(b))
  await shot('02-fast-circle')
  console.log(JSON.stringify({ radiusPx, arc: a, circle: b }))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`compass fast electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
