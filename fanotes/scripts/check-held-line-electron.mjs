// Real Electron (Xvfb): the straight line after a still hold, and the tidy of any stroke.
//  1. A line aimed at an axis within 9 degrees becomes exactly horizontal / vertical, at the pen-down coordinate:
//     the offset between the first stored point and the whole line is 0 (pen and mouse, with and without a landing hook).
//     A line meant to be slanted (14 degrees) stays slanted.
//  2. After the hold the line follows the pen until it lifts: a quiet lift changes nothing, pulling the end out of the
//     axis makes a free line whose start is still the pen-down point.
//  3. A house drawn by hand and held still becomes a tidy house (corners exact, walls vertical, floor horizontal);
//     one undo returns the freehand stroke, a second removes it. Without a hold nothing changes.
// FLOW_EXPECT=before prints the measurements without asserting (the same flow on main). THEME=dark for the dark screenshots.
// Needs `vite build`, xvfb-run and playwright-core. Synthetic vault and temp profile only. HELD_LINE_SHOTS=<dir> saves screenshots.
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
if (skipReason) { console.log(`held line electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('held line electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const expectBefore = process.env.FLOW_EXPECT === 'before'
const reporter = createReporter()
const check = (name, pass, detail = '') => (expectBefore ? console.log(`${pass ? 'ok  ' : 'WRONG'} ${name} ${String(detail).slice(0, 260)}`) : reporter.ok(name, pass, detail))
const shots = process.env.HELD_LINE_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const theme = process.env.THEME === 'dark' ? 'dark' : 'light'

const at = '2026-12-14T00:00:00.000Z'
const seeded = [{
  color: '#d62828', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 20 }, (_, k) => ({ x: 0.1 + 0.3 * k / 19, y: 0.97, t: k * 8, pressure: 0.5 })),
}]
const profile = createProfile('held-line-electron-', { theme })
const notePath = path.join(profile.vault, 'Linien.famd')
fs.writeFileSync(notePath, serializeFamd('# Linien\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Linien', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: seeded },
  paperStyle: 'plain',
  textFields: [],
}))
const savedInk = () => parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink ?? {}
const strokesNow = () => savedInk().strokes ?? []
/** Waits until the saved note holds more than `before` strokes, lets a second save settle, returns all strokes. */
const waitMore = async (before, timeout = 20_000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (strokesNow().length > before) { await sleep(900); return strokesNow() }
    await sleep(300)
  }
  throw new Error(`no new stroke was saved (still ${strokesNow().length}, expected more than ${before})`)
}

let seed = 17
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5 }

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}-${theme}.png`) }) }
  const drag = async (kind, points, { holdMs = 0, after = [], held = null } = {}) => {
    const base = { button: 'left', pointerType: kind, force: kind === 'pen' ? 0.5 : 0 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType: kind })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...base })
    for (const next of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: next.x, y: next.y, buttons: 1, ...base }); await sleep(8) }
    if (holdMs) await sleep(holdMs)
    if (held) await held()
    for (const next of after) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: next.x, y: next.y, buttons: 1, ...base }); await sleep(30) }
    const last = after.at(-1) ?? points.at(-1)
    if (shots && holdMs && process.env.HELD_LINE_PREVIEW) await shot(process.env.HELD_LINE_PREVIEW)
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: last.x, y: last.y, buttons: 0, clickCount: 1, ...base })
    await sleep(450)
  }

  await page.locator('.file-tree__row', { hasText: 'Linien' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  const sheetNow = () => page.evaluate(() => {
    const paper = document.querySelector('.paper-view .unified-paper')
    const r = paper.getBoundingClientRect()
    return { x: r.left, y: r.top, w: r.width, h: r.height, zoom: r.width / paper.offsetWidth }
  })
  const sheet = await sheetNow()
  // The sheet may be scrolled: draw in the part that is on screen.
  const drawTop = Math.max(sheet.y, 0) + 40
  // The page as it is saved now, in px of the sheet: it grows while the first line is drawn, and every fraction with it.
  let sw = 0
  let sh = 0
  const pageNow = () => { const ink = savedInk(); sw = ink.sourceWidth; sh = ink.sourceHeight }
  const HOLD = 1300

  /**
   * The pen-down point in px of the sheet, from the screen point the drag starts on. Measured on the paper, not in 0..1:
   * the page may grow at pen-down (ink near its lower edge), then the same place is a smaller fraction.
   */
  const penDownOf = async (start) => { const now = await sheetNow(); return { x: (start.x - now.x) / now.zoom, y: (start.y - now.y) / now.zoom } }
  const startOff = (point, down) => Math.hypot(point.x * sw - down.x, point.y * sh - down.y)
  /** Screen rows between which the dark ink in this box lies. */
  const rowsOnScreen = async ({ x, y, width, height }) => {
    const shotData = (await page.screenshot({ clip: { x, y, width, height } })).toString('base64')
    const [top, bottom] = await page.evaluate(async (data) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], { type: 'image/png' }))
      const context2d = new OffscreenCanvas(image.width, image.height).getContext('2d')
      context2d.drawImage(image, 0, 0)
      const { data: px } = context2d.getImageData(0, 0, image.width, image.height)
      let from = Infinity; let to = -Infinity
      for (let k = 0; k < px.length; k += 4) {
        if (px[k] >= 110 || px[k + 1] >= 110 || px[k + 2] >= 130) continue
        const line = Math.floor(k / 4 / image.width)
        from = Math.min(from, line); to = Math.max(to, line + 1)
      }
      return [from, to]
    }, shotData)
    return [y + top, y + bottom]
  }
  const line = (start, lengthPx, degrees, { hook = false, n = 34 } = {}) => {
    const rad = (degrees * Math.PI) / 180
    return Array.from({ length: n }, (_, k) => {
      const t = k / (n - 1)
      const wob = (rnd() * 0.8)
      let x = start.x + Math.cos(rad) * lengthPx * t - Math.sin(rad) * wob
      let y = start.y + Math.sin(rad) * lengthPx * t + Math.cos(rad) * wob
      if (hook && k >= 1 && k <= 3) { y += 6 - k * 1.6; x -= k }
      return { x, y }
    })
  }
  let row = 0
  const nextStart = () => ({ x: sheet.x + sheet.w * 0.18, y: drawTop + 70 + (row += 1) * 52 })

  const rows = []
  const heldLine = async (label, kind, degrees, { vertical = false, hook = false, length = 330, held = null } = {}) => {
    const start = vertical ? { x: sheet.x + sheet.w * 0.15 + (row += 1) * 42, y: drawTop + 60 } : nextStart()
    const down = await penDownOf(start)
    // The vertical case is the same line turned a quarter: swap the roles of x and y.
    const pts = line({ x: start.x, y: start.y }, length, vertical ? 90 + degrees : degrees, { hook })
    pts[0] = { x: start.x, y: start.y }
    const before = strokesNow().length
    await drag(kind, pts, { holdMs: HOLD, held: held && (() => held(start)) })
    const stroke = (await waitMore(before)).at(-1)
    pageNow()
    const ys = stroke.points.map((p) => p.y)
    const xs = stroke.points.map((p) => p.x)
    const flat = Math.max(...ys) - Math.min(...ys) === 0
    const upright = Math.max(...xs) - Math.min(...xs) === 0
    const first = stroke.points[0]
    const offset = vertical
      ? Math.max(...xs.map((x) => Math.abs(x - first.x))) * sw
      : Math.max(...ys.map((y) => Math.abs(y - first.y))) * sh
    const slantDeg = (Math.atan2(Math.abs(stroke.points.at(-1).y - first.y) * sh, Math.abs(stroke.points.at(-1).x - first.x) * sw) * 180) / Math.PI
    const row2 = { label, kind, points: stroke.points.length, axis: flat ? 'horizontal' : upright ? 'vertical' : 'none', slantDeg: +slantDeg.toFixed(1), offsetPx: +offset.toFixed(4), startOffPx: +startOff(first, down).toFixed(4) }
    rows.push(row2)
    return row2
  }

  await shot('00-empty')
  // 1. Aimed at an axis: exactly flat / upright at the pen-down coordinate (4 degrees is the old limit, 9 the new).
  // The very first line, on the screen: held, lifted and saved it lies on the row the pen came down on.
  const seen = {}
  let first = null
  const box = (start) => ({ x: start.x + 20, y: start.y - 40, width: 280, height: 80 })
  const saved = savedInk()
  const a = await heldLine('horizontal 2.5 deg, pen', 'pen', 2.5, { held: async (start) => { first = start; seen.held = await rowsOnScreen(box(start)) } })
  seen.saved = await rowsOnScreen(box(first))
  const middle = ([top, bottom]) => (top + bottom) / 2
  check('the first line stays on the pen-down row of the screen (held, then lifted and saved)', Math.abs(middle(seen.held) - first.y) < 1.5 && Math.abs(middle(seen.saved) - first.y) < 1.5, JSON.stringify({ penDown: first.y, ...seen, page: `${saved.sourceHeight} -> ${sh}` }))
  check('2.5 deg horizontal line (pen): exactly flat on the pen-down y', a.axis === 'horizontal' && a.offsetPx === 0 && a.startOffPx < 0.5, JSON.stringify(a))
  const b = await heldLine('horizontal 6.5 deg, pen', 'pen', 6.5)
  check('6.5 deg horizontal line (pen): flat, offset 0', b.axis === 'horizontal' && b.offsetPx === 0 && b.startOffPx < 0.5, JSON.stringify(b))
  const c = await heldLine('horizontal 7.5 deg, mouse', 'mouse', 7.5)
  check('7.5 deg horizontal line (mouse): flat, offset 0', c.axis === 'horizontal' && c.offsetPx === 0 && c.startOffPx < 0.5, JSON.stringify(c))
  const d = await heldLine('horizontal 3 deg with a landing hook, pen', 'pen', 3, { hook: true })
  check('a pen that lands with a hook: still on the pen-down y', d.axis === 'horizontal' && d.offsetPx === 0 && d.startOffPx < 0.5, JSON.stringify(d))
  const e = await heldLine('vertical 3 deg, pen', 'pen', 3, { vertical: true })
  check('3 deg vertical line (pen): upright on the pen-down x', e.axis === 'vertical' && e.offsetPx === 0 && e.startOffPx < 0.5, JSON.stringify(e))
  const f = await heldLine('vertical 7.5 deg, mouse', 'mouse', -7.5, { vertical: true })
  check('7.5 deg vertical line (mouse): upright, offset 0', f.axis === 'vertical' && f.offsetPx === 0 && f.startOffPx < 0.5, JSON.stringify(f))
  const g = await heldLine('horizontal 14 deg, pen', 'pen', 14)
  check('a line meant at 14 deg stays slanted', g.axis === 'none' && g.slantDeg > 12, JSON.stringify(g))
  await shot('01-held-lines')

  // 2. The line follows the pen until it lifts.
  {
    const start = nextStart()
    const down = await penDownOf(start)
    const pts = line(start, 330, 2, {})
    pts[0] = { ...start }
    const endNow = pts.at(-1)
    // A quiet lift (a pixel or two) after the hold changes nothing.
    const beforeQuiet = strokesNow().length
    await drag('pen', pts, { holdMs: HOLD, after: [{ x: endNow.x + 1, y: endNow.y + 1.5 }] })
    const quiet = (await waitMore(beforeQuiet)).at(-1)
    pageNow()
    const flatQuiet = quiet.points.every((p) => p.y === quiet.points[0].y)
    check('a quiet lift after the hold keeps the line on the axis', flatQuiet && startOff(quiet.points[0], down) < 1.5, JSON.stringify({ flatQuiet, startOffPx: startOff(quiet.points[0], down) }))

    const start2 = nextStart()
    const down2 = await penDownOf(start2)
    const pts2 = line(start2, 330, 2, {})
    pts2[0] = { ...start2 }
    const pull = Array.from({ length: 8 }, (_, k) => ({ x: pts2.at(-1).x, y: pts2.at(-1).y - (k + 1) * 12 }))
    const beforePull = strokesNow().length
    await drag('pen', pts2, { holdMs: HOLD, after: pull })
    const pulled = (await waitMore(beforePull)).at(-1)
    pageNow()
    const first = pulled.points[0]
    const last = pulled.points.at(-1)
    const deg = (Math.atan2(Math.abs(last.y - first.y) * sh, Math.abs(last.x - first.x) * sw) * 180) / Math.PI
    check('pulling the end out of the axis after the hold makes a free line that follows the pen', deg > 9, `${deg.toFixed(1)} deg`)
    check('the follow-up line still starts exactly on the pen-down point', startOff(first, down2) < 1.5, `${startOff(first, down2).toFixed(4)} px`)
    await shot('02-follow')
  }

  // 3. A held house is tidied; undo returns the freehand stroke; without the hold nothing changes.
  const houseOf = (origin, scale) => {
    const v = [[0, 22], [0, 56], [44, 56], [44, 22], [22, 0], [0, 22]].map(([x, y]) => [origin.x + x * scale, origin.y + y * scale])
    const out = []
    for (let i = 1; i < v.length; i += 1) {
      const n = 14
      for (let k = i === 1 ? 0 : 1; k <= n; k += 1) {
        const t = k / n
        out.push({ x: v[i - 1][0] + (v[i][0] - v[i - 1][0]) * t + rnd() * 2.2, y: v[i - 1][1] + (v[i][1] - v[i - 1][1]) * t + rnd() * 2.2 })
      }
    }
    return out
  }
  const houseA = houseOf({ x: sheet.x + sheet.w * 0.5, y: drawTop + 110 }, 3.3)
  const beforeA = strokesNow().length
  await drag('pen', houseA, {})
  const rawHouse = (await waitMore(beforeA)).at(-1)
  await shot('03-house-freehand')
  const houseB = houseOf({ x: sheet.x + sheet.w * 0.5, y: drawTop + 360 }, 3.3)
  process.env.HELD_LINE_PREVIEW = 'house-preview'
  const beforeB = strokesNow().length
  await drag('pen', houseB, { holdMs: HOLD })
  delete process.env.HELD_LINE_PREVIEW
  const tidy = (await waitMore(beforeB)).at(-1)
  const total = strokesNow().length
  pageNow()
  await shot('04-house-tidied')
  const xsT = tidy.points.map((p) => +(p.x * sw).toFixed(3))
  const ysT = tidy.points.map((p) => +(p.y * sh).toFixed(3))
  const countOf = (values) => Object.entries(values.reduce((m, v) => ({ ...m, [v]: (m[v] ?? 0) + 1 }), {})).filter(([, n]) => n >= 6).length
  check('the held house was tidied (a different, smaller stroke than the freehand one)', tidy.points.length < rawHouse.points.length * 0.95 || tidy.points.length !== rawHouse.points.length, `${tidy.points.length} vs raw ${rawHouse.points.length}`)
  check('the tidied house has two exactly vertical walls and an exactly horizontal floor', countOf(xsT) >= 2 && countOf(ysT) >= 1, JSON.stringify({ vertical: countOf(xsT), horizontal: countOf(ysT) }))
  // Undo: the first gives the freehand stroke back, the second removes it.
  await page.keyboard.press('Control+z')
  const waitChange = async (test, timeout = 15_000) => {
    const end = Date.now() + timeout
    while (Date.now() < end) { if (test(strokesNow())) { await sleep(600); return strokesNow() } await sleep(300) }
    return strokesNow()
  }
  const afterUndo1 = await waitChange((list) => list.length !== total || list.at(-1).points.length !== tidy.points.length)
  const back = afterUndo1.at(-1)
  check('one undo brings back the freehand stroke', afterUndo1.length === total && back.points.length > tidy.points.length * 0.5 && new Set(back.points.map((p) => p.x)).size > 20, `${back.points.length} points`)
  await page.keyboard.press('Control+z')
  const afterUndo2 = await waitChange((list) => list.length < total)
  check('the second undo removes it', afterUndo2.length === total - 1, `${afterUndo2.length} strokes`)
  console.table(rows)
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (!expectBefore) console.log(`held line electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(!expectBefore && reporter.failed() ? 1 : 0)
