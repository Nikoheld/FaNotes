// Real Electron: the dial compass with the owner's own gestures (CDP pen pointer events, plus a mouse).
//   1. A pen lands on the band 1.2 degrees past south and turns to 1.6 degrees past west: the stored arc starts exactly
//      at 90 and ends exactly at 180 (start snap + sweep detent, 3 degree zone); the sweep pill reads 90° while the pen is held.
//   2. The same turn with Alt stays where the pen is (no snap at either end).
//   3. A mouse arc of 44.2 degrees lands on 45.
//   4. A tap on the band draws the whole circle.
//   5. The pen moves the compass by its centre dot, and resizes it by its handle.
//   6. A pen stroke inside the circle (where the old compass had its legs) and one starting on blank page outside the
//      band are saved as ordinary ink, and the compass stays where it is.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
//   COMPASS_DIAL_SHOTS=<dir> saves screenshots (also at 50, 300 and 800 % page zoom), COMPASS_DIAL_THEME=dark|oled for a dark theme (oled has black paper).
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`compass dial electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('compass dial electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const shots = process.env.COMPASS_DIAL_SHOTS || ''
const THEME = ['dark', 'oled'].includes(process.env.COMPASS_DIAL_THEME) ? process.env.COMPASS_DIAL_THEME : 'light'
if (shots) fs.mkdirSync(shots, { recursive: true })
// The centre and the pencil end, in the dial and (for a run against the old compass) the legged one.
const CENTRE = '.lw-compass-centre, .lw-compass-needle-ring'
const HANDLE = '.lw-compass-handle-ring, .lw-compass-lead-ring'

const at = '2026-12-01T00:00:00.000Z'
const seeded = [{
  color: '#d62828', baseWidth: 4, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 20 }, (_, k) => ({ x: 0.1 + 0.3 * k / 19, y: 0.92, t: k * 8, pressure: 0.5 })),
}]
// A 3 degree "Einrasten beim Drehen" zone: the pen ends 1.6 degrees past the detent (a sloppy hand). The default 1 degree
// zone is covered by check-compass-dial.mjs and check-turn-snap-electron.mjs.
const profile = createProfile('compass-dial-electron-', { theme: THEME, turnSnapDegrees: 3 })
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
    await sleep(300)
  }
  return list
}
const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits

const app = launch(profile)
let browser = null
const results = { theme: THEME }
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  /** A screenshot of the compass and a margin around it (the whole window when it is not on screen). */
  const shot = async (name) => {
    if (!shots) return
    const box = await page.evaluate(() => {
      const r = document.querySelector('.lw-drafting-tool.is-compass')?.getBoundingClientRect()
      return r ? { x: r.left, y: r.top, width: r.width, height: r.height } : null
    })
    const view = page.viewportSize() ?? { width: 1440, height: 1000 }
    let clip
    if (box) {
      const x = Math.max(0, box.x - 70)
      const y = Math.max(0, box.y - 70)
      clip = { x, y, width: Math.min(view.width - x, box.width + 140), height: Math.min(view.height - y, box.height + 140) }
      if (clip.width < 200 || clip.height < 200) clip = undefined
    }
    await page.screenshot({ path: path.join(shots, `${THEME}-${name}.png`), clip })
  }
  const send = (type, p, extra) => cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, ...extra })
  /** One gesture: pointerType pen (default) or mouse; `hold` runs while the pointer is still down at the last point. */
  const drag = async (points, { pointerType = 'pen', modifiers = 0, hold = null } = {}) => {
    const base = { button: 'left', pointerType, modifiers, ...(pointerType === 'pen' ? { force: 0.5 } : {}) }
    await send('mouseMoved', points[0], { pointerType, modifiers })
    await send('mousePressed', points[0], { buttons: 1, clickCount: 1, ...base })
    for (const next of points.slice(1)) { await send('mouseMoved', next, { buttons: 1, ...base }); await sleep(14) }
    if (hold) await hold()
    await send('mouseReleased', points.at(-1), { buttons: 0, clickCount: 1, ...base })
    await sleep(450)
  }
  const centreOf = (selector) => page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  }, selector)
  const dial = async () => {
    const c = await centreOf(CENTRE)
    const h = await centreOf(HANDLE)
    return { c, h, R: Math.hypot(h.x - c.x, h.y - c.y), pencil: Math.atan2(h.y - c.y, h.x - c.x) }
  }
  /** Screen point at page angle `deg` (0 = east, clockwise) and `off` px outside the circle. */
  const onRing = (d, deg, off = 0) => ({ x: d.c.x + Math.cos(deg * Math.PI / 180) * (d.R + off), y: d.c.y + Math.sin(deg * Math.PI / 180) * (d.R + off) })
  const turn = (d, fromDeg, toDeg, steps, off = 0) => Array.from({ length: steps + 1 }, (_, k) => onRing(d, fromDeg + (toDeg - fromDeg) * k / steps, off))
  const hitAt = (p) => page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y)
    return el ? `${el.tagName.toLowerCase()}.${String(el.getAttribute('class') ?? '').split(' ').join('.')}` : 'none'
  }, p)

  await page.locator('.file-tree__row', { hasText: 'Zirkel' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  await page.locator('.lw-ink-more button').first().click()
  await page.getByRole('menuitem', { name: 'Zirkel' }).first().click()
  await page.waitForSelector(CENTRE, { timeout: 10_000 })
  await sleep(600)

  // The reference circle (Kreis in the panel) gives centre and radii of the compass in stored coordinates.
  let count = (await readStrokes(1)).length
  await page.locator('.lw-drafting-panel button', { hasText: /^Kreis$/ }).first().click()
  const circle = (await readStrokes(count + 1)).at(-1)
  const xs = circle.points.map((p) => p.x)
  const ys = circle.points.map((p) => p.y)
  const ref = { cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2, rx: (Math.max(...xs) - Math.min(...xs)) / 2, ry: (Math.max(...ys) - Math.min(...ys)) / 2 }
  await page.locator('.lw-tablet-canvas-live').first().focus().catch(() => {})
  await page.keyboard.press('Control+z')
  for (let waited = 0; waited < 15_000 && (savedInk().strokes ?? []).length !== count; waited += 300) await sleep(300)
  check('the reference circle is taken back', (savedInk().strokes ?? []).length === count)
  const close = page.locator('.lw-drafting-panel button[aria-label="Optionen einklappen"]')
  if (await close.count()) { await close.first().click(); await sleep(400) }
  /** Page angle (degrees) of a stored point around the compass centre. */
  const angleOf = (p) => Math.atan2((p.y - ref.cy) / ref.ry, (p.x - ref.cx) / ref.rx) * 180 / Math.PI
  const ends = (stroke) => ({ start: angleOf(stroke.points[0]), end: angleOf(stroke.points.at(-1)), points: stroke.points.length, construction: stroke.construction === true })
  const gap = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180)

  let d = await dial()
  results.radiusPx = round(d.R)
  check('the compass is on the page with a usable radius', d.R > 60, `${d.R}`)
  results.onBand = await hitAt(onRing(d, 91.2, 4))
  await shot('100-idle')

  // 1. Pen: 91.2 -> 181.6 degrees, 4 px outside the circle (on the band). Held at the end: the pill reads 90°.
  let pill = ''
  await drag(turn(d, 91.2, 181.6, 30, 4), {
    hold: async () => {
      await sleep(250)
      pill = await page.evaluate(() => document.querySelector('.lw-compass-sweep-pill text')?.textContent ?? document.querySelector('.lw-compass-chip-text')?.textContent ?? '')
      await shot('100-mid-arc')
    },
  })
  let strokes = await readStrokes(count + 1)
  const snapped = strokes.length > count ? ends(strokes.at(-1)) : null
  count = strokes.length
  results.snapped = snapped && { ...snapped, start: round(snapped.start, 3), end: round(snapped.end, 3), pill }
  check('a pen arc from the band is stored as a compass arc', Boolean(snapped?.construction), JSON.stringify(results.snapped))
  check('the arc starts exactly on 90 degrees (pen at 91.2)', snapped && gap(snapped.start, 90) < 0.05, JSON.stringify(results.snapped))
  check('the arc ends exactly on 180 degrees (pen at 181.6)', snapped && gap(snapped.end, 180) < 0.05, JSON.stringify(results.snapped))
  check('the sweep pill reads 90° while the pen is held', pill === '90°', pill)

  // 2. The same with Alt: both ends where the pen is.
  d = await dial()
  await drag(turn(d, 271.2, 361.6, 30, 4), { modifiers: 1 })
  strokes = await readStrokes(count + 1)
  const free = strokes.length > count ? ends(strokes.at(-1)) : null
  count = strokes.length
  results.alt = free && { ...free, start: round(free.start, 3), end: round(free.end, 3) }
  check('with Alt the arc starts where the pen landed (271.2)', free && gap(free.start, 271.2) < 0.35, JSON.stringify(results.alt))
  check('with Alt the arc ends where the pen lifted (1.6)', free && gap(free.end, 1.6) < 0.35, JSON.stringify(results.alt))

  // 3. Mouse: 200 -> 244.2 degrees lands on a 45 degree sweep.
  d = await dial()
  await drag(turn(d, 200, 244.2, 16, -3), { pointerType: 'mouse' })
  strokes = await readStrokes(count + 1)
  const mouse = strokes.length > count ? ends(strokes.at(-1)) : null
  count = strokes.length
  results.mouse = mouse && { ...mouse, start: round(mouse.start, 3), end: round(mouse.end, 3) }
  check('a mouse arc of 44.2 degrees lands on 45', mouse && gap(mouse.start, 200) < 0.35 && gap(mouse.end - mouse.start, 45) < 0.05, JSON.stringify(results.mouse))

  // 4. Tap on the band: the whole circle.
  d = await dial()
  await drag([onRing(d, 135, 5)])
  strokes = await readStrokes(count + 1)
  const full = strokes.length > count ? strokes.at(-1) : null
  count = strokes.length
  let sweep = 0
  if (full) for (let k = 1; k < full.points.length; k += 1) { let step = angleOf(full.points[k]) - angleOf(full.points[k - 1]); if (step > 180) step -= 360; if (step < -180) step += 360; sweep += step }
  results.tap = { stored: Boolean(full), sweep: round(sweep, 1), construction: full?.construction === true }
  check('a tap on the band draws the whole circle', full && Math.abs(Math.abs(sweep) - 360) < 1 && full.construction === true, JSON.stringify(results.tap))

  // 5. Move by the centre (pen), resize by the handle (pen).
  d = await dial()
  await drag(Array.from({ length: 11 }, (_, k) => ({ x: d.c.x + 4 * k, y: d.c.y + 3 * k })))
  const moved = await dial()
  results.move = { dx: round(moved.c.x - d.c.x), dy: round(moved.c.y - d.c.y), radiusChange: round(moved.R - d.R) }
  check('dragging the centre moves the compass with the pen', Math.abs(moved.c.x - d.c.x - 40) < 2 && Math.abs(moved.c.y - d.c.y - 30) < 2 && Math.abs(moved.R - d.R) < 0.5, JSON.stringify(results.move))
  d = moved
  const out = { x: Math.cos(d.pencil), y: Math.sin(d.pencil) }
  await drag(Array.from({ length: 11 }, (_, k) => ({ x: d.h.x + out.x * 3.5 * k, y: d.h.y + out.y * 3.5 * k })))
  const resized = await dial()
  results.resize = { radiusBefore: round(d.R), radiusAfter: round(resized.R), centreShift: round(Math.hypot(resized.c.x - d.c.x, resized.c.y - d.c.y)) }
  check('dragging the handle out makes the radius larger by about the drag (35 px)', resized.R - d.R > 28 && resized.R - d.R < 42 && Math.hypot(resized.c.x - d.c.x, resized.c.y - d.c.y) < 0.5, JSON.stringify(results.resize))
  await shot('100-resized')

  // 6. Ink inside and outside the circle while the compass is shown.
  d = resized
  const inkStroke = async (from, label) => {
    const before = await dial()
    const hit = await hitAt(from)
    await drag(Array.from({ length: 9 }, (_, k) => ({ x: from.x + 4 * k, y: from.y + 2.5 * k })))
    const list = await readStrokes(count + 1)
    const stroke = list.length > count ? list.at(-1) : null
    count = list.length
    const after = await dial()
    const res = { hit, stored: Boolean(stroke), construction: stroke?.construction === true, pointerType: stroke?.points?.[0]?.pointerType, compassMoved: round(Math.hypot(after.c.x - before.c.x, after.c.y - before.c.y)) }
    results[label] = res
    return res
  }
  // Where the old compass had a leg: 60 % of the way from the needle to its hinge (above the needle-lead line).
  const u = { x: Math.cos(d.pencil), y: Math.sin(d.pencil) }
  const up = { x: u.y, y: -u.x }
  const legHeight = Math.min(Math.max(d.R * 0.42, 30), 120)
  const onLeg = { x: d.c.x + 0.6 * (u.x * d.R / 2 + up.x * legHeight), y: d.c.y + 0.6 * (u.y * d.R / 2 + up.y * legHeight) }
  const inside = await inkStroke(onLeg, 'inside')
  check('a pen stroke inside the circle is saved as ink and leaves the compass alone', inside.stored && !inside.construction && inside.compassMoved < 0.5, JSON.stringify(inside))
  d = await dial()
  // Outside the band, away from the handle and the pills: opposite the pencil, 36 px out.
  const outside = await inkStroke(onRing(d, d.pencil * 180 / Math.PI + 180, 36), 'outside')
  check('a pen stroke starting on the page outside the band is saved as ink', outside.stored && !outside.construction && outside.compassMoved < 0.5, JSON.stringify(outside))

  // Page zoom 50 % and 300 % (screenshots only, the gestures above are at 100 %).
  if (shots) {
    const zoomTo = async (percent) => {
      const here = await centreOf(CENTRE)
      await page.mouse.move(here.x, here.y)
      await page.keyboard.down('Control')
      for (let i = 0; i < 400; i += 1) {
        const now = Number((await page.locator('button', { hasText: /^\d+\s?%$/u }).first().textContent()).replace('%', ''))
        if (percent > 100 ? now >= percent : now <= percent) break
        await page.mouse.wheel(0, percent > now ? -24 : 24)
        await sleep(120)
      }
      await page.keyboard.up('Control')
      await sleep(900)
      // The compass comes back at the middle of what is visible.
      for (let k = 0; k < 2; k += 1) {
        await page.locator('.lw-ink-more button').first().click()
        await page.getByRole('menuitem', { name: 'Zirkel' }).first().click()
        await sleep(500)
      }
      await sleep(400)
    }
    for (const percent of [50, 300, 800]) {
      await zoomTo(percent)
      await shot(`${percent}-idle`)
      const z = await dial().catch(() => null)
      results[`zoom${percent}`] = z && { radiusPx: round(z.R) }
    }
  }
  console.log(JSON.stringify(results))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`compass dial electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
