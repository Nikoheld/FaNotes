// Real Electron: the compass in a geometry lesson, with a real pen pointer (CDP, pointerType pen), counted in gestures.
//   Every task is done the way a student would, and measured on the ink that is saved (radius and centre in millimetres):
//   radius exactly 4 cm, needle on a stroke end / a crossing / a circle centre, a full circle in one move, a short arc,
//   a distance taken from two points as radius and used elsewhere, perpendicular bisector, angle bisector, equilateral
//   triangle, moving without changing the radius, concentric circles, at 50 %, 100 % and 300 % page zoom.
//   Every pen position is off by a fixed hand error (2.6 px right, 1.7 px up) so that snapping and detents matter.
// COMPASS_VARIANT=before drives the old compass (main before this change); the default drives the new one and asserts.
//   COMPASS_OUT=<file> writes the numbers as JSON, COMPASS_SHOTS=<dir> saves screenshots.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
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
if (skipReason) { console.log(`compass practical electron: skipped (${skipReason})`); process.exit(0) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('compass practical electron: skipped (no playwright-core)'); process.exit(0) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const VARIANT = process.env.COMPASS_VARIANT === 'before' ? 'before' : 'after'
const NEW = VARIANT === 'after'
const THEME = process.env.COMPASS_THEME === 'dark' ? 'dark' : 'light'
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const shots = process.env.COMPASS_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

// Geometry. Page zoom 100 % is 4.2857 screen px per millimetre (900 px = 210 mm). The seed drawing is made with the pen
// itself, so every target is a known screen position; how a stored 0-1 coordinate maps to the screen is calibrated
// from the first seed stroke (a diagonal with known end points) instead of being assumed.
const PX_PER_MM_100 = 900 / 210
// The drawing sits far enough from the top and left edge that no circle around a target comes near it (the sheet would
// grow there and shift the ink), and high enough that every circle stays in the window.
const L = 24 // |AB| and |PQ| in millimetres
const T = {
  A: [70, 95], B: [70 + L, 95], P: [145, 95], Q: [145 + L, 95], O: [70, 165],
  X: [150, 135], C0: [160, 180], G: [30, 60],
}
const rayEnd = [T.O[0] + 55 * Math.cos(35 * Math.PI / 180), T.O[1] + 55 * Math.sin(35 * Math.PI / 180)]
let rect = { left: 0, top: 0, width: 1154, height: 1273 }
let zoomPct = 100
const ppm = () => PX_PER_MM_100 * zoomPct / 100
/** Calibration of stored coordinates: screen px = offset + norm * scale (sheet at 100 %). */
let cal = null
// One short stroke far down the page: it only makes the note an ink note, so that the pen draws on open.
const seeded = [{ color: '#222222', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 6 }, (_, k) => ({ x: 0.1 + 0.03 * k, y: 0.97, t: k * 8, pressure: 0.5 })) }]
const at = '2026-12-01T00:00:00.000Z'
const profile = createProfile('compass-practical-', { theme: THEME })
const notePath = path.join(profile.vault, 'Geometrie.famd')
fs.writeFileSync(notePath, serializeFamd('# Geometrie\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Geometrie', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: seeded },
  paperStyle: 'plain',
  textFields: [],
}))
const savedInk = () => parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink ?? {}
const readStrokes = async (expected, timeout = 20_000) => {
  const end = Date.now() + timeout
  let ink = {}
  while (Date.now() < end) {
    ink = savedInk()
    if ((ink.strokes ?? []).length >= expected) return ink
    await sleep(400)
  }
  return ink
}

/** Circle through the points of a stroke in millimetres (Kåsa fit) and the stroke's closure gap. */
const fit = (ink, index) => {
  const s = ink.strokes[index]
  const pts = s.points.map((p) => [p.x * rect.width / ppm(), p.y * rect.height / ppm()])
  const n = pts.length
  const mx = pts.reduce((a, p) => a + p[0], 0) / n
  const my = pts.reduce((a, p) => a + p[1], 0) / n
  let suu = 0; let suv = 0; let svv = 0; let suuu = 0; let svvv = 0; let suvv = 0; let svuu = 0
  for (const [x, y] of pts) { const u = x - mx; const v = y - my; suu += u * u; suv += u * v; svv += v * v; suuu += u ** 3; svvv += v ** 3; suvv += u * v * v; svuu += v * u * u }
  const det = suu * svv - suv * suv
  const a = (suuu + suvv) / 2
  const b = (svvv + svuu) / 2
  const uc = (a * svv - b * suv) / det
  const vc = (b * suu - a * suv) / det
  const c = [uc + mx, vc + my]
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n)
  const gap = Math.hypot(pts[0][0] - pts[n - 1][0], pts[0][1] - pts[n - 1][1])
  const angle = (p) => Math.atan2(p[1] - c[1], p[0] - c[0]) * 180 / Math.PI
  return { c, r, gap, n, start: angle(pts[0]), end: angle(pts[n - 1]), constructionFlag: s.construction === true }
}
const crossings = (c1, c2) => {
  const d = Math.hypot(c2.c[0] - c1.c[0], c2.c[1] - c1.c[1])
  const a = (c1.r * c1.r - c2.r * c2.r + d * d) / (2 * d)
  const h = Math.sqrt(Math.max(0, c1.r * c1.r - a * a))
  const ux = (c2.c[0] - c1.c[0]) / d
  const uy = (c2.c[1] - c1.c[1]) / d
  const mid = [c1.c[0] + a * ux, c1.c[1] + a * uy]
  return [[mid[0] - h * uy, mid[1] + h * ux], [mid[0] + h * uy, mid[1] - h * ux]]
}
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1])
const round = (value, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits

const app = launch(profile)
let browser = null
const results = { variant: VARIANT, theme: THEME, tasks: {} }
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${VARIANT}-${THEME}-${name}.png`) }) }

  // ---- pen helpers: every call that is one gesture goes through gesture()
  let gestureCount = 0
  const HAND = { x: 2.6, y: -1.7 }
  const pen = { button: 'left', pointerType: 'pen', force: 0.5 }
  const penDrag = async (points, modifiers = 0) => {
    gestureCount += 1
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType: 'pen', modifiers })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, modifiers, ...pen })
    for (const next of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: next.x, y: next.y, buttons: 1, modifiers, ...pen }); await sleep(12) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, modifiers, ...pen })
    await sleep(350)
  }
  const penTap = async (point) => penDrag([point])
  const path2 = (from, to, steps = 14) => Array.from({ length: steps + 1 }, (_, k) => ({ x: from.x + (to.x - from.x) * k / steps, y: from.y + (to.y - from.y) * k / steps }))
  const centreOf = (selector) => page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  }, selector)
  const sheetRect = () => page.evaluate(() => {
    const r = (document.querySelector('.lw-drafting-layer') ?? document.querySelector('.unified-paper canvas')).getBoundingClientRect()
    return { left: r.left, top: r.top, width: r.width, height: r.height }
  })
  const refreshRect = async () => { rect = await sheetRect(); return rect }
  const toScreen = (m) => ({ x: rect.left + m[0] * ppm(), y: rect.top + m[1] * ppm() })
  const toMm = (p) => [(p.x - rect.left) / ppm(), (p.y - rect.top) / ppm()]
  const aim = (m) => { const p = toScreen(m); return { x: p.x + HAND.x, y: p.y + HAND.y } }
  const needle = async () => centreOf('.lw-compass-needle-ring')
  const lead = async () => centreOf('.lw-compass-lead-ring')
  const poseMm = async () => {
    await refreshRect()
    const n = await needle()
    const l = await lead()
    return { needle: toMm(n), lead: toMm(l), radius: dist(toMm(n), toMm(l)) }
  }
  const chipText = () => page.evaluate(() => document.querySelector('.lw-compass-chip-text')?.textContent ?? '')

  // ---- compass gestures (one call = one gesture unless noted)
  const moveNeedleTo = async (m) => {
    await refreshRect()
    const from = await needle()
    await penDrag(path2(from, aim(m)))
    if (process.env.COMPASS_DEBUG) {
      const got = await needle()
      console.log('  needle', JSON.stringify({ target: m, rectTop: Math.round(rect.top), rectH: Math.round(rect.height), from: [Math.round(from.x), Math.round(from.y)], aimed: [Math.round(aim(m).x), Math.round(aim(m).y)], got: [Math.round(got.x), Math.round(got.y)] }))
    }
  }
  /** Spread the compass to a point: the pencil goes to the pen. */
  const radiusToPoint = async (target) => {
    await refreshRect()
    if (NEW) {
      const from = await lead()
      await penDrag(path2(from, target))
    } else {
      const from = await centreOf('.lw-compass-chip')
      await penDrag(path2(from, target))
    }
  }
  /** Radius by dragging to `mm` away from the needle, to the right. */
  const radiusDrag = async (mm, firstDeg = 0) => {
    await refreshRect()
    const n = await needle()
    const spots = [0, 90, 180, 270].map((d) => (d + firstDeg) * Math.PI / 180).map((a) => ({ x: n.x + Math.cos(a) * mm * ppm() + HAND.x, y: n.y + Math.sin(a) * mm * ppm() + HAND.y }))
    // The first direction that stays on the visible sheet (at 300 % a 4 cm radius is wider than the window).
    await radiusToPoint(spots.find((q) => q.y > 130 && q.y < 900 && q.x > 320 && q.x < 1400) ?? spots[0])
  }
  const circleTap = async () => {
    await refreshRect()
    if (NEW) {
      const n = await needle()
      const l = await lead()
      // Tap the ring opposite the lead, or a quarter turn away when that spot is off the visible sheet.
      const R = Math.hypot(l.x - n.x, l.y - n.y)
      const a0 = Math.atan2(l.y - n.y, l.x - n.x)
      const spot = [180, 90, 270, 0].map((d) => ({ x: n.x + Math.cos(a0 + d * Math.PI / 180) * R, y: n.y + Math.sin(a0 + d * Math.PI / 180) * R })).find((q) => q.y > 130 && q.y < 900 && q.x > 320 && q.x < 1400)
      await penTap(spot)
    } else {
      const c = await centreOf('.lw-drafting-action.is-circle')
      await penTap(c)
    }
  }
  const typeRadius = async (text) => {
    if (NEW) {
      const c = await centreOf('.lw-compass-chip')
      await penTap(c)
      await page.waitForSelector('.lw-compass-input', { timeout: 5000 })
      gestureCount += 1
      await page.keyboard.type(text)
      await page.keyboard.press('Enter')
    } else {
      const field = page.locator('.lw-drafting-panel label.lw-drafting-field', { hasText: /^Radius/ }).locator('input').first()
      gestureCount += 1
      await field.click({ clickCount: 3 })
      gestureCount += 1
      await page.keyboard.type(text)
      await page.keyboard.press('Enter')
    }
    await sleep(300)
  }
  /**
   * A target of the drawing in millimetres of the sheet as it is now. The sheet may have grown (a circle near its top or
   * left edge adds room, and the ink is stored relative to the new size) or been zoomed, so the target is read from the
   * saved ink every time and mapped through the current size of the sheet.
   */
  const tgt = async (name) => {
    await refreshRect()
    const strokes = savedInk().strokes
    const mm = (p) => [p.x * rect.width / ppm(), p.y * rect.height / ppm()]
    const first = (i) => mm(strokes[i].points[0])
    const last = (i) => mm(strokes[i].points.at(-1))
    if (name === 'A') return first(1)
    if (name === 'B') return last(1)
    if (name === 'P') return first(2)
    if (name === 'Q') return last(2)
    if (name === 'O') return first(3)
    if (name === 'ray1') return last(3)
    if (name === 'ray2') return last(4)
    if (name === 'G') return first(7)
    if (name === 'C0') {
      const pts = strokes[8].points.slice(0, -1).map(mm)
      return [pts.reduce((a, q) => a + q[0], 0) / pts.length, pts.reduce((a, q) => a + q[1], 0) / pts.length]
    }
    if (name === 'X') {
      const [a, b, c, d] = [first(5), last(5), first(6), last(6)]
      const r = [b[0] - a[0], b[1] - a[1]]
      const q = [d[0] - c[0], d[1] - c[1]]
      const t = ((c[0] - a[0]) * q[1] - (c[1] - a[1]) * q[0]) / (r[0] * q[1] - r[1] * q[0])
      return [a[0] + t * r[0], a[1] + t * r[1]]
    }
    throw new Error(`no target ${name}`)
  }
  let known = seeded.length + 8
  const nextStroke = async () => {
    const ink = await readStrokes(known + 1)
    await refreshRect()
    if ((ink.strokes ?? []).length <= known) await shot(`err-${known}`)
    if ((ink.strokes ?? []).length <= known) throw new Error(`no new stroke stored (${(ink.strokes ?? []).length} strokes)`)
    known = ink.strokes.length
    return { ink, index: known - 1 }
  }
  const task = async (name, body) => {
    gestureCount = 0
    const out = await Promise.resolve(body()).catch((error) => ({ error: String(error).slice(0, 160) })) ?? {}
    results.tasks[name] = { gestures: gestureCount, ...out }
    console.log(`${name}: ${gestureCount} gestures ${JSON.stringify(out)}`)
    return results.tasks[name]
  }

  // ---- open the note, pen mode, compass
  await page.locator('.file-tree__row', { hasText: 'Geometrie' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  // ---- the drawing the lesson works on, drawn with the pen. The sheet is scrolled until its top is just under the toolbar first, so that the whole
  // drawing (and every circle around it) stays in view and the page never scrolls by itself during the lesson.
  await page.evaluate(() => {
    const canvas = document.querySelector('.unified-paper canvas')
    let node = canvas.parentElement
    while (node && !(node.scrollHeight > node.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(node).overflowY))) node = node.parentElement
    if (node) node.scrollTop += canvas.getBoundingClientRect().top - 20
  })
  await sleep(500)
  await refreshRect()
  const stroke2 = async (a, b) => penDrag(path2(toScreen(a), toScreen(b), 8))
  await stroke2(T.A, T.B)
  await stroke2(T.P, T.Q)
  await stroke2(T.O, [125, T.O[1]])
  await stroke2(T.O, rayEnd)
  await stroke2([130, 125], [170, 145])
  await stroke2([130, 145], [170, 125])
  await stroke2(T.G, [45, 60])
  await penDrag(Array.from({ length: 49 }, (_, k) => toScreen([T.C0[0] + 12 * Math.cos(2 * Math.PI * k / 48), T.C0[1] + 12 * Math.sin(2 * Math.PI * k / 48)])))
  {
    const ink = await readStrokes(9)
    await shot('00-seeded')
    if ((ink.strokes ?? []).length < 9) throw new Error(`seed drawing: ${(ink.strokes ?? []).length} of 9 strokes saved; rect ${JSON.stringify(rect)}`)
    const diagonal = ink.strokes[5].points
    const n1 = diagonal[0]
    const n2 = diagonal.at(-1)
    const s1 = toScreen([130, 125])
    const s2 = toScreen([170, 145])
    cal = { kx: (s2.x - s1.x) / (n2.x - n1.x), ky: (s2.y - s1.y) / (n2.y - n1.y) }
    cal.ox = s1.x - cal.kx * n1.x - rect.left
    cal.oy = s1.y - cal.ky * n1.y - rect.top
    results.calibration = cal
  }
  await page.locator('.lw-ink-more button').first().click()
  await page.getByRole('menuitem', { name: 'Zirkel' }).first().click()
  await page.waitForSelector('.lw-compass-needle-ring', { timeout: 10_000 })
  await sleep(600)
  await refreshRect()
  results.pxPerMm = ppm()
  const closePanel = async () => {
    const close = page.locator('.lw-drafting-panel button[aria-label="Optionen einklappen"]')
    if (await close.count()) { await close.first().click(); await sleep(400) }
  }
  const openPanel = async () => {
    if (!await page.locator('.lw-drafting-panel').count()) {
      gestureCount += 1
      await page.locator('.lw-ink-more button').first().click()
      await page.getByRole('menuitem', { name: /Optionen der Zeichenhilfen/ }).first().click()
      await sleep(400)
    }
  }
  await shot('00-start')

  // ---- 1. Radius exactly 4 cm
  await task('1 radius 4 cm, typed', async () => {
    await typeRadius('4')
    const p = await poseMm()
    return { radiusMm: round(p.radius), errorMm: round(Math.abs(p.radius - 40)), chip: await chipText() }
  })
  await closePanel()
  await task('1b radius 4 cm, dragged (hand error 0.6 mm)', async () => {
    await radiusDrag(20)
    await radiusDrag(40)
    const p = await poseMm()
    gestureCount -= 1 // the first drag only moves the pencil away from 4 cm
    return { radiusMm: round(p.radius), errorMm: round(Math.abs(p.radius - 40)), chip: await chipText() }
  })
  await shot('01-radius')

  // ---- 2. Needle exactly on a stroke end, a crossing, a circle centre
  for (const [label, key] of [['stroke end A', 'A'], ['crossing X', 'X'], ['circle centre C0', 'C0']]) {
    await task(`2 needle on ${label}`, async () => {
      const target = await tgt(key)
      await moveNeedleTo(target)
      const p = await poseMm()
      return { errorMm: round(dist(p.needle, target)) }
    })
  }
  await shot('02-needle-on-centre')

  // ---- 13. Writing next to the circle stays ink; a second tap on an existing circle adds nothing
  await task('13 pen next to the circle: label 12 px away is ink, 3 px away starts an arc, a second tap draws nothing', async () => {
    await moveNeedleTo(await tgt('C0'))
    await radiusDrag(30, 90)
    await circleTap()
    await nextStroke()
    await refreshRect()
    const n = await needle()
    const l = await lead()
    const R = Math.hypot(l.x - n.x, l.y - n.y)
    const a0 = Math.atan2(l.y - n.y, l.x - n.x)
    // A label at a quarter turn from the pencil: a short stroke across the tangent, `gap` px outside the circle.
    const along = (gap, quarter) => {
      const a = a0 + quarter * Math.PI / 2
      const base = { x: n.x + Math.cos(a) * (R + gap), y: n.y + Math.sin(a) * (R + gap) }
      const tangent = { x: -Math.sin(a), y: Math.cos(a) }
      return Array.from({ length: 6 }, (_, k) => ({ x: base.x + tangent.x * (k - 2.5) * 4, y: base.y + tangent.y * (k - 2.5) * 4 }))
    }
    await penDrag(along(12, 1))
    const label = await nextStroke()
    const labelStroke = label.ink.strokes[label.index]
    await penDrag(along(3, 3))
    const arc = await nextStroke()
    const arcStroke = arc.ink.strokes[arc.index]
    // A second tap on the same circle: nothing new is stored.
    const before = known
    await circleTap()
    await sleep(2500)
    const after = savedInk().strokes.length
    return { labelIsInk: labelStroke.construction !== true, arcIsCompass: arcStroke.construction === true, newStrokesFromSecondTap: after - before }
  })

  // ---- 12. A circle that crosses the top and left edge makes the sheet grow: nothing may jump
  await task('12 circle over the top and left edge (the sheet grows)', async () => {
    const directMm = (p) => [p.x * rect.width / ppm(), p.y * rect.height / ppm()]
    const oldInk = await readStrokes(known)
    const oldNorm = oldInk.strokes[1].points[0]
    await moveNeedleTo(await tgt('G'))
    await radiusDrag(24)
    const oldA = await tgt('A')
    const oldB = await tgt('B')
    const oldG = await tgt('G')
    await circleTap()
    const first = await nextStroke()
    const newNorm = first.ink.strokes[1].points[0]
    const grown = { inkShiftX: round(newNorm.x - oldNorm.x, 5), inkShiftY: round(newNorm.y - oldNorm.y, 5), sourceHeight: [oldInk.sourceHeight, first.ink.sourceHeight] }
    const f1 = fit(first.ink, first.index)
    const poseAfter = await poseMm()
    const gAfter = await tgt('G')
    const aAfter = await tgt('A')
    const bAfter = await tgt('B')
    // A second circle around the same needle: another radius, so it is not the same circle twice.
    await radiusDrag(30, 180)
    await circleTap()
    const second = await nextStroke()
    const f2 = fit(second.ink, second.index)
    const poseSecond = await poseMm()
    // An arc drawn by the pen over the grown sheet: no jump, every point on the circle.
    await refreshRect()
    const n = await needle()
    const R = poseSecond.radius * ppm()
    const arc = Array.from({ length: 25 }, (_, k) => {
      const a = (-70 + k * 8) * Math.PI / 180
      return { x: n.x + Math.cos(a) * R, y: n.y + Math.sin(a) * R }
    })
    await penDrag(arc)
    const third = await nextStroke()
    const pts = third.ink.strokes[third.index].points.map(directMm)
    const centre = poseAfter.needle
    let worstRadial = 0
    let worstStep = 0
    pts.forEach((p, k) => {
      worstRadial = Math.max(worstRadial, Math.abs(dist(p, centre) - poseSecond.radius))
      if (k) worstStep = Math.max(worstStep, dist(p, pts[k - 1]))
    })
    return {
      grown,
      needleVsInkPointMm: round(dist(poseAfter.needle, gAfter)),
      circleCentreVsNeedleMm: round(dist(f1.c, poseAfter.needle)),
      secondCircleCentreMm: round(dist(f1.c, f2.c)),
      secondCircleRadiusMm: round(Math.abs(f2.r - poseSecond.radius)),
      olderInkDistanceChangeMm: round(Math.abs(dist(aAfter, bAfter) - dist(oldA, oldB))),
      arcWorstRadialMm: round(worstRadial),
      arcWorstStepMm: round(worstStep),
      gAgainstAMm: round(Math.abs(dist(gAfter, aAfter) - dist(oldG, oldA))),
    }
  })
  await shot('12-grown')

  // ---- 3. Full circle in one move (free spot, r 2 cm)
  await moveNeedleTo([110, 118])
  await radiusDrag(20)
  let reference = (await poseMm()).radius
  await task('3 full circle, one tap', async () => {
    await circleTap()
    const { ink, index } = await nextStroke()
    const f = fit(ink, index)
    return { radiusErrMm: round(Math.abs(f.r - reference)), fitR: round(f.r), reference: round(reference), centreErrMm: round(dist(f.c, toMm(await needle()))), closureGapMm: round(f.gap), points: f.n, constructionFlag: f.constructionFlag }
  })
  await task('3b full circle drawn by a turn of the pen (hand error 0.4 mm)', async () => {
    if (NEW) {
      // The circle of task 3 is on the sheet already: a turn over it would (rightly) add nothing, so take another radius.
      await radiusDrag(25)
      gestureCount -= 1
      reference = (await poseMm()).radius
    }
    await refreshRect()
    const n = await needle()
    const l = await lead()
    const R = Math.hypot(l.x - n.x, l.y - n.y)
    const a0 = Math.atan2(l.y - n.y, l.x - n.x) + Math.PI / 2
    const pts = Array.from({ length: 41 }, (_, k) => {
      const a = a0 + (k / 40) * 2 * Math.PI * 1.06
      const rr = R + (k % 2 ? 1.2 : -1.2)
      return { x: n.x + Math.cos(a) * rr, y: n.y + Math.sin(a) * rr }
    })
    await penDrag(pts)
    const { ink, index } = await nextStroke()
    const f = fit(ink, index)
    return { radiusErrMm: round(Math.abs(f.r - reference)), closureGapMm: round(f.gap), points: f.n }
  })

  // ---- 4. Short arc of 60 degrees, from where the pen lands to where it lifts
  await task('4 arc 60 degrees from the pen', async () => {
    await refreshRect()
    const n = await needle()
    const R = reference * ppm()
    const start = 200 * Math.PI / 180
    const pts = Array.from({ length: 13 }, (_, k) => {
      const a = start + (k / 12) * 60 * Math.PI / 180
      return { x: n.x + Math.cos(a) * R, y: n.y + Math.sin(a) * R }
    })
    await penDrag(pts)
    const { ink, index } = await nextStroke()
    const f = fit(ink, index)
    const norm = (d) => ((d % 360) + 540) % 360 - 180
    return { startErrDeg: round(Math.abs(norm(f.start - 200))), endErrDeg: round(Math.abs(norm(f.end - 260))), sweepDeg: round(Math.abs(norm(f.end - f.start))), radiusErrMm: round(Math.abs(f.r - reference)) }
  })

  // ---- 5. Take the distance of two points as the radius and use it elsewhere
  await task('5 radius = |AB| (24 mm) from two points, circle around C0', async () => {
    await moveNeedleTo(await tgt('A'))
    await radiusToPoint(aim(await tgt('B')))
    const p = await poseMm()
    const taken = p.radius
    await moveNeedleTo(await tgt('C0'))
    await circleTap()
    const { ink, index } = await nextStroke()
    const f = fit(ink, index)
    const [A, B, C0] = [await tgt('A'), await tgt('B'), await tgt('C0')]
    return { takenErrMm: round(Math.abs(taken - dist(A, B))), radiusErrMm: round(Math.abs(f.r - dist(A, B))), centreErrMm: round(dist(f.c, C0)) }
  })

  /** Two circles of radius |PQ| around P and Q (bisector, equilateral triangle): their crossings against the ideal ones. */
  const twoCircles = async (kp, kq) => {
    await moveNeedleTo(await tgt(kp))
    await radiusToPoint(aim(await tgt(kq)))
    await circleTap()
    const first = await nextStroke()
    await moveNeedleTo(await tgt(kq))
    await circleTap()
    const second = await nextStroke()
    const c1 = fit(second.ink, first.index)
    const c2 = fit(second.ink, second.index)
    const [P, Q] = [await tgt(kp), await tgt(kq)]
    const len = dist(P, Q)
    const mid = [(P[0] + Q[0]) / 2, (P[1] + Q[1]) / 2]
    const normal = [-(Q[1] - P[1]) / len, (Q[0] - P[0]) / len]
    const h = len * Math.sqrt(3) / 2
    const ideal = [[mid[0] + normal[0] * h, mid[1] + normal[1] * h], [mid[0] - normal[0] * h, mid[1] - normal[1] * h]]
    const found = crossings(c1, c2)
    const apexErr = Math.max(...ideal.map((point) => Math.min(...found.map((q) => dist(q, point)))))
    return {
      radiusErrMm: round(Math.max(Math.abs(c1.r - len), Math.abs(c2.r - len))),
      centreErrMm: round(Math.max(dist(c1.c, P), dist(c2.c, Q))),
      apexErrMm: round(apexErr),
      sideErrMm: round(Math.max(...ideal.map((point) => Math.max(Math.abs(dist(point, P) - len), Math.abs(dist(point, Q) - len))))),
      lengthMm: round(len),
    }
  }

  // ---- 6. Perpendicular bisector of AB: two circles of radius |AB|, one around A, one around B
  await task('6 perpendicular bisector of AB (circles around A and B)', () => twoCircles('A', 'B'))
  await shot('06-bisector')

  // ---- 7. Angle bisector at O (rays 0 and 35 degrees): arc around O, then equal arcs around the two cut points
  await task('7 angle bisector at O', async () => {
    const geo = async () => {
      const O = await tgt('O')
      const e1 = await tgt('ray1')
      const e2 = await tgt('ray2')
      const unit = (e) => { const d = dist(e, O); return [(e[0] - O[0]) / d, (e[1] - O[1]) / d] }
      const d1 = unit(e1)
      const d2 = unit(e2)
      return { O, d1, d2, P: [O[0] + 28 * d1[0], O[1] + 28 * d1[1]], Q: [O[0] + 28 * d2[0], O[1] + 28 * d2[1]] }
    }
    await moveNeedleTo((await geo()).O)
    await radiusDrag(28)
    await circleTap()
    await nextStroke()
    await moveNeedleTo((await geo()).P)
    await radiusToPoint(aim((await geo()).Q))
    await circleTap()
    const first = await nextStroke()
    await moveNeedleTo((await geo()).Q)
    await circleTap()
    const second = await nextStroke()
    const c1 = fit(second.ink, first.index)
    const c2 = fit(second.ink, second.index)
    const g = await geo()
    const far = crossings(c1, c2).sort((p, q) => dist(q, g.O) - dist(p, g.O))[0]
    const ang = Math.atan2(far[1] - g.O[1], far[0] - g.O[0]) * 180 / Math.PI
    const want = (Math.atan2(g.d1[1], g.d1[0]) + Math.atan2(g.d2[1], g.d2[0])) / 2 * 180 / Math.PI
    return { bisectorAngleErrDeg: round(Math.abs(ang - want)), centreErrMm: round(Math.max(dist(c1.c, g.P), dist(c2.c, g.Q))) }
  })

  // ---- 8. Equilateral triangle on PQ
  await task('8 equilateral triangle on PQ', () => twoCircles('P', 'Q'))
  await shot('08-triangle')

  // ---- 9. Move the compass without changing the radius
  await task('9 move the compass, radius must stay', async () => {
    await radiusDrag(24)
    gestureCount = 0
    const before = (await poseMm()).radius
    let worst = 0
    for (const spot of [[110, 118], [108, 110], [102, 124]]) {
      await moveNeedleTo(spot)
      worst = Math.max(worst, Math.abs((await poseMm()).radius - before))
    }
    return { radiusChangeMm: round(worst) }
  })

  // ---- 10. Concentric circles around C0: r 8, 14, 20 mm
  await task('10 three concentric circles around C0', async () => {
    await moveNeedleTo(await tgt('C0'))
    const worst = { r: 0, c: 0 }
    for (const mm of [8, 14, 20]) {
      const dbg = async (what) => { if (process.env.COMPASS_DEBUG) console.log('  t10', mm, what, JSON.stringify({ n: await needle(), l: await lead() })) }
      await dbg('before')
      await radiusDrag(mm, 90) // downwards: the seed circle's pen start (a snap point) lies to the right of its centre
      await dbg('radius')
      await circleTap()
      await dbg('tap')
      const { ink, index } = await nextStroke()
      const f = fit(ink, index)
      worst.r = Math.max(worst.r, Math.abs(f.r - mm))
      worst.c = Math.max(worst.c, dist(f.c, await tgt('C0')))
    }
    return { radiusErrMm: round(worst.r), centreErrMm: round(worst.c) }
  })
  await shot('10-concentric')

  // ---- page zoom 50 % and 300 %: radius 4 cm by hand and the needle on the crossing
  const zoomTo = async (percent) => {
    const here = toScreen(await tgt('X'))
    await page.mouse.move(here.x, here.y)
    await page.keyboard.down('Control')
    for (let i = 0; i < 400; i += 1) {
      const now = Number((await page.locator('button', { hasText: /^\d+%$/ }).first().textContent()).replace('%', ''))
      if (percent > 100 ? now >= percent : now <= percent) break
      await page.mouse.wheel(0, percent > now ? -24 : 24)
      await sleep(150)
    }
    await page.keyboard.up('Control')
    await sleep(900)
    zoomPct = Number((await page.locator('button', { hasText: /^\d+%$/ }).first().textContent()).replace('%', ''))
    await refreshRect()
  }
  for (const percent of [50, 300]) {
    await refreshRect()
    await zoomTo(percent)
    // The compass comes back at the middle of what is visible once the page has been zoomed.
    await page.locator('.lw-ink-more button').first().click()
    await page.getByRole('menuitem', { name: 'Zirkel' }).first().click()
    await sleep(500)
    await page.locator('.lw-ink-more button').first().click()
    await page.getByRole('menuitem', { name: 'Zirkel' }).first().click()
    await page.waitForSelector('.lw-compass-needle-ring', { timeout: 10_000 })
    await sleep(500)
    await refreshRect()
    await shot(`11-zoom-${percent}`)
    await task(`11 at ${percent} %: needle on crossing X`, async () => {
      const target = await tgt('X')
      await moveNeedleTo(target)
      const p = await poseMm()
      return { errorMm: round(dist(p.needle, target)), pxPerMm: round(ppm(), 2) }
    })
    await task(`11 at ${percent} %: radius 4 cm by hand`, async () => {
      await radiusDrag(40)
      const p = await poseMm()
      return { errorMm: round(Math.abs(p.radius - 40)) }
    })
  }

  // ---- assertions for the new compass
  if (NEW) {
    const t = results.tasks
    check('typed radius 4 cm is exact in 2 gestures', t['1 radius 4 cm, typed'].errorMm < 0.01 && t['1 radius 4 cm, typed'].gestures <= 2, JSON.stringify(t['1 radius 4 cm, typed']))
    check('a dragged radius lands on 4 cm despite 0.6 mm of hand error', t['1b radius 4 cm, dragged (hand error 0.6 mm)'].errorMm < 0.01, JSON.stringify(t['1b radius 4 cm, dragged (hand error 0.6 mm)']))
    for (const key of Object.keys(t).filter((k) => k.startsWith('2 needle'))) check(`${key} is exact (< 0.01 mm), one gesture`, t[key].errorMm < 0.01 && t[key].gestures === 1, JSON.stringify(t[key]))
    check('a full circle is one tap, exact radius and centre, closed', t['3 full circle, one tap'].gestures === 1 && t['3 full circle, one tap'].radiusErrMm < 0.02 && t['3 full circle, one tap'].centreErrMm < 0.02 && t['3 full circle, one tap'].closureGapMm < 0.02, JSON.stringify(t['3 full circle, one tap']))
    check('a drawn turn closes to an exact circle', t['3b full circle drawn by a turn of the pen (hand error 0.4 mm)'].radiusErrMm < 0.02 && t['3b full circle drawn by a turn of the pen (hand error 0.4 mm)'].closureGapMm < 0.02, JSON.stringify(t['3b full circle drawn by a turn of the pen (hand error 0.4 mm)']))
    check('an arc starts and ends within 1 degree of the pen, 60 degrees wide', t['4 arc 60 degrees from the pen'].startErrDeg < 1 && t['4 arc 60 degrees from the pen'].endErrDeg < 1.01 && t['4 arc 60 degrees from the pen'].gestures === 1, JSON.stringify(t['4 arc 60 degrees from the pen']))
    const five = t['5 radius = |AB| (24 mm) from two points, circle around C0']
    check('the distance of two points is the radius, reused 3 gestures later at the right centre', five.takenErrMm < 0.01 && five.radiusErrMm < 0.02 && five.centreErrMm < 0.02 && five.gestures <= 4, JSON.stringify(five))
    const six = t['6 perpendicular bisector of AB (circles around A and B)']
    check('perpendicular bisector: apex points exact to 0.02 mm', six.apexErrMm < 0.02 && six.centreErrMm < 0.02, JSON.stringify(six))
    check('angle bisector exact to 0.05 degrees', t['7 angle bisector at O'].bisectorAngleErrDeg < 0.05 && t['7 angle bisector at O'].centreErrMm < 1.5, JSON.stringify(t['7 angle bisector at O']))
    check('equilateral triangle: sides exact to 0.02 mm', t['8 equilateral triangle on PQ'].sideErrMm < 0.02, JSON.stringify(t['8 equilateral triangle on PQ']))
    check('moving the compass never changes the radius', t['9 move the compass, radius must stay'].radiusChangeMm < 0.01, JSON.stringify(t['9 move the compass, radius must stay']))
    check('concentric circles share one exact centre', t['10 three concentric circles around C0'].centreErrMm < 0.02 && t['10 three concentric circles around C0'].radiusErrMm < 0.02, JSON.stringify(t['10 three concentric circles around C0']))
    for (const percent of [50, 300]) {
      check(`at ${percent} % the needle is exact on the crossing`, t[`11 at ${percent} %: needle on crossing X`].errorMm < 0.01, JSON.stringify(t[`11 at ${percent} %: needle on crossing X`]))
      check(`at ${percent} % a dragged 4 cm is 4 cm`, t[`11 at ${percent} %: radius 4 cm by hand`].errorMm < 0.5 + (percent === 50 ? 0.5 : 0), JSON.stringify(t[`11 at ${percent} %: radius 4 cm by hand`]))
    }
  }
  if (NEW) {
    const g = results.tasks['12 circle over the top and left edge (the sheet grows)']
    check('the sheet really grew at the top or left in this case (the ink was stored relative to the new size)', Math.abs(g.grown?.inkShiftX ?? 0) > 1e-4 || Math.abs(g.grown?.inkShiftY ?? 0) > 1e-4, JSON.stringify(g.grown))
    check('after the growth the needle is still on the same ink point', g.needleVsInkPointMm < 0.02, JSON.stringify(g))
    const w = results.tasks['13 pen next to the circle: label 12 px away is ink, 3 px away starts an arc, a second tap draws nothing']
    check('a label 12 px from the circle is ink, 3 px away starts an arc, and a second tap on the same circle draws nothing', w.labelIsInk === true && w.arcIsCompass === true && w.newStrokesFromSecondTap === 0, JSON.stringify(w))
    check('after the growth the circle is centred on the needle and the next circle is concentric', g.circleCentreVsNeedleMm < 0.02 && g.secondCircleCentreMm < 0.02 && g.secondCircleRadiusMm < 0.02, JSON.stringify(g))
    check('after the growth older ink keeps its size and place relative to the ink', g.olderInkDistanceChangeMm < 0.02 && g.gAgainstAMm < 0.02, JSON.stringify(g))
    check('an arc over the grown sheet has no jump and stays on the circle', g.arcWorstRadialMm < 0.05 && g.arcWorstStepMm < 4, JSON.stringify(g))
  }
  if (process.env.COMPASS_OUT) fs.writeFileSync(process.env.COMPASS_OUT, `${JSON.stringify(results, null, 2)}\n`)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`compass practical electron (${VARIANT}): ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(NEW && reporter.failed() ? 1 : 0)
