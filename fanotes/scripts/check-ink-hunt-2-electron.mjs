// Real Electron: ink hunt, round two.  Synthetic vault and temp profiles only.
//   Profile 1 (a note with an ordinary, a construction and a locked-layer stroke):
//     - drawing onto a locked active layer adds nothing and shows "Ebene ist gesperrt"; the active layer is saved with the next save
//     - "Färben" repaints ordinary strokes only; construction strokes keep their layer colour
//     - lasso Shift-stretch and even scale (east grip) and nudge on a mixed selection at several zooms: exact linear map,
//       nothing but the points changes, the locked-layer stroke stays untouched, undo restores everything
//   Profile 2 (pen width 0.4):
//     - the saved width stays 0.4 at 45 %, 100 % and the largest zoom, pressure is kept, the painted weight follows the zoom
//     - pen hover draws and erases nothing and the tip writes afterwards (the eraser end: check-pen-eraser-end.mjs)
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE).  Run: node scripts/check-ink-hunt-2-electron.mjs
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, quit, root, showSheetMiddle, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`ink hunt 2 electron: skipped (${skipReason})`); process.exit(0) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('ink hunt 2 electron: skipped (no playwright-core)'); process.exit(0) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)

const at = '2026-12-01T00:00:00.000Z'
const wave = (y, extra = {}, count = 60) => ({
  color: '#112233', baseWidth: 2.5, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: count }, (_, k) => ({ x: 0.1 + 0.2 * k / (count - 1), y: y + 0.01 * Math.sin(k / 4), t: k * 7, pressure: 0.25 + 0.5 * ((k * 7) % 11) / 11 })),
  ...extra,
})
const write = (profile, name, ink) => {
  const file = path.join(profile.vault, `${name}.famd`)
  fs.writeFileSync(file, serializeFamd(`# ${name}\n\n`, {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title: name, paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, ...ink },
    paperStyle: 'plain',
    textFields: [],
  }))
  return file
}
const saved = (file) => parseFamd(fs.readFileSync(file, 'utf8')).payload?.ink ?? {}
/** The note once its file stopped changing (the page layout may remap the ink after a zoom). */
const settled = async (file) => {
  let last = ''
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const now = JSON.stringify(saved(file).strokes ?? [])
    if (now === last) return saved(file)
    last = now
    await sleep(1200)
  }
  return saved(file)
}
const wait = async (predicate, timeout = 12_000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) { const value = predicate(); if (value) return value; await sleep(300) }
  return predicate()
}

const session = async (profile, name, body) => {
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const { page } = connected
    await dismissNotices(page)
    await page.locator('.file-tree__row', { hasText: name }).first().click()
    await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
    await sleep(2500)
    await showSheetMiddle(page)
    if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
      await page.keyboard.press('Control+d')
      await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
      await sleep(700)
    }
    const cdp = await page.context().newCDPSession(page)
    const tools = {
      page, cdp,
      pointer: (type, p, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', pointerType: 'pen', force: 0.5, ...extra }),
      steps: (from, to, count = 16) => Array.from({ length: count + 1 }, (_, k) => ({ x: from.x + (to.x - from.x) * k / count, y: from.y + (to.y - from.y) * k / count })),
      canvasBox: () => page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } }),
      zoomNow: () => page.evaluate(() => { const paper = document.querySelector('.paper-view .unified-paper'); return paper.getBoundingClientRect().width / paper.offsetWidth }),
      focusBoard: () => page.evaluate(() => document.querySelector('.lw-drawing-board')?.focus()),
    }
    tools.drag = async (points, { force = 0.5, buttons = 1, forceAt } = {}) => {
      await tools.pointer('mouseMoved', points[0], { buttons: 0 })
      await tools.pointer('mousePressed', points[0], { buttons, clickCount: 1, force: forceAt ? forceAt(0) : force })
      for (const [index, next] of points.slice(1).entries()) { await tools.pointer('mouseMoved', next, { buttons, force: forceAt ? forceAt(index + 1) : force }); await sleep(16) }
      await tools.pointer('mouseReleased', points.at(-1), { buttons: 0, clickCount: 1, force: 0 })
      await sleep(400)
    }
    /** Ctrl+wheel until the sheet zoom is near `target` (or stops changing at a limit). Returns the zoom reached. */
    tools.zoomTo = async (target) => {
      const box = await page.evaluate(() => { const b = document.querySelector('.paper-view').getBoundingClientRect(); return { x: b.left + b.width * 0.3, y: b.top + b.height * 0.3 } })
      await page.mouse.move(box.x, box.y)
      let current = await tools.zoomNow()
      for (let attempt = 0; attempt < 40 && Math.abs(Math.log(current / target)) > 0.06; attempt += 1) {
        const deltaY = current > target ? 100 : -100
        for (let n = 0; n < 3; n += 1) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY, modifiers: 2 }); await sleep(60) }
        await sleep(350)
        const next = await tools.zoomNow()
        if (Math.abs(next - current) < 0.005) break
        current = next
      }
      await sleep(900)
      return current
    }
    await body(tools)
    await quit(app, page).catch(() => {})
  } finally {
    await stop(app, browser)
  }
}

// ======================================================================================================================
// Profile 1: layers, recolour, stretch and move
// ======================================================================================================================
const profile = createProfile('ink-hunt-2-electron-', { theme: 'light' })
const layers = [
  { id: 'open', name: 'Offen', visible: true, locked: false, order: 0 },
  { id: 'locked', name: 'Fest', color: '#5b8def', visible: true, locked: true, order: 1 },
]
const ordinary = () => wave(0.3)
const construction = () => wave(0.34, { construction: true, layerId: 'open', color: '#9aa3b0', baseWidth: 2, pressureEnabled: false })
const lockedStroke = () => wave(0.38, { construction: true, layerId: 'locked', color: '#5b8def', baseWidth: 2, pressureEnabled: false })
const notePath = write(profile, 'Zwei', { strokes: [ordinary(), construction(), lockedStroke()], constructionLayers: layers, activeConstructionLayer: 'locked' })
// The three seeded strokes keep their place in the list (edits replace strokes in place).
const inkOf = (ink) => ({ plain: ink.strokes?.[0], open: ink.strokes?.[1], locked: ink.strokes?.[2] })
try {
  if (process.env.HUNT2_ONLY !== 'thin') await session(profile, 'Zwei', async (t) => {
    const { page } = t
    // ---- Locked active layer ----
    await page.locator('.lw-ink-more button').first().click()
    await page.getByRole('menuitem', { name: 'Konstruktionsebenen' }).first().click()
    await page.waitForSelector('.lw-layers-panel', { timeout: 10_000 })
    await page.locator('.lw-layers-panel .lw-layers-foot button[aria-pressed]').click()
    await sleep(300)
    let box = await t.canvasBox()
    await t.drag(t.steps({ x: box.x + box.w * 0.3, y: box.y + box.h * 0.7 }, { x: box.x + box.w * 0.6, y: box.y + box.h * 0.7 + 6 }))
    check('drawing onto a locked active layer shows the hint', await page.getByText(/Ebene ist gesperrt|Layer is locked/u).count() > 0)
    // The active layer is saved with the next save, whichever way it was changed (the panel or the pen-button commands).
    await page.locator('.lw-layers-panel [data-layer-row]').nth(0).locator('input.lw-layer-radio').check()
    await sleep(300)
    await t.drag(t.steps({ x: box.x + box.w * 0.3, y: box.y + box.h * 0.8 }, { x: box.x + box.w * 0.6, y: box.y + box.h * 0.8 + 6 }))
    let ink = await wait(() => { const doc = saved(notePath); return (doc.strokes ?? []).length >= 4 ? doc : null }) ?? saved(notePath)
    const ys = (ink.strokes ?? []).map((stroke) => Math.round(stroke.points[0].y * 100))
    check('the refused stroke is not in the note and the stroke on the open layer is', !ys.includes(55) && ink.strokes.length === 4 && ink.strokes.at(-1).layerId === 'open', JSON.stringify(ys))
    check('the active layer change is saved with the note', ink.activeConstructionLayer === 'open', String(ink.activeConstructionLayer))
    await page.locator('.lw-layers-panel .lw-layers-foot button[aria-pressed]').click()
    await sleep(300)

    // ---- Recolour on a mixed selection ----
    await page.locator('.lw-draw-toolbar button[aria-label="Lasso"]').first().click()
    await sleep(300)
    box = await t.canvasBox()
    const loop = [[0.05, 0.25], [0.4, 0.25], [0.4, 0.355], [0.05, 0.355], [0.05, 0.25]]
    await t.drag(loop.flatMap((corner, k) => (k === 0 ? [] : t.steps({ x: box.x + box.w * loop[k - 1][0], y: box.y + box.h * loop[k - 1][1] }, { x: box.x + box.w * corner[0], y: box.y + box.h * corner[1] }, 8))))
    await page.waitForSelector('.lw-selection-actions button[aria-label="Färben"]', { timeout: 8000 }).catch(() => {})
    await page.locator('.lw-selection-actions button[aria-label="Färben"]').click()
    ink = await wait(() => { const doc = saved(notePath); return inkOf(doc).plain?.color !== '#112233' ? doc : null }) ?? saved(notePath)
    const colours = inkOf(ink)
    check('recolour repaints the ordinary stroke', colours.plain?.color !== '#112233', String(colours.plain?.color))
    check('recolour leaves the construction stroke in its layer colour', colours.open?.color === '#9aa3b0', String(colours.open?.color))
    await page.keyboard.press('Escape')

    // ---- Stretch and nudge on a mixed selection at several zooms ----
    const sameExceptPoints = (a, b) => JSON.stringify({ ...a, points: undefined }) === JSON.stringify({ ...b, points: undefined }) && a.points.length === b.points.length
      && a.points.every((p, k) => p.pressure === b.points[k].pressure && p.t === b.points[k].t && p.y === b.points[k].y)
    const sameAll = (a, b) => JSON.stringify(a) === JSON.stringify(b)
    for (const target of [0.45, 1, 3, 8]) {
      const reached = await t.zoomTo(target)
      const label = `zoom ${Math.round(reached * 100)}%`
      await t.focusBoard()
      await page.keyboard.press('p')
      await page.locator('.lw-draw-toolbar button[aria-label="Lasso"]').first().click()
      await sleep(300)
      await t.focusBoard()
      await page.keyboard.press('Control+a')
      await sleep(600)
      // Shift + east grip stretches x only (the free stretch); the plain east grip scales both axes evenly.
      for (const mode of ['shift', 'even']) {
        if (mode === 'even') {
          await t.focusBoard()
          await page.keyboard.press('Control+a')
          await sleep(600)
        }
        const beforeDoc = await settled(notePath)
        const before = inkOf(beforeDoc)
        const selection = await page.evaluate(() => { const e = document.querySelector('.lw-selection-rect.is-editable'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
        check(`${label} ${mode}: select all takes the ordinary and the construction stroke`, Boolean(selection))
        if (!selection) continue
        const grip = await page.evaluate(() => { const r = document.querySelector('.lw-selection-scale.is-e')?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null })
        const inView = grip && grip.x + selection.w * 0.4 < 1400 && grip.x > 0 && grip.y > 0 && grip.y < 980
        if (!inView) continue
        const target = { x: grip.x + selection.w * 0.4, y: grip.y }
        const modifiers = mode === 'shift' ? 8 : 0
        await t.pointer('mouseMoved', grip, { buttons: 0, modifiers })
        await t.pointer('mousePressed', grip, { buttons: 1, clickCount: 1, modifiers })
        for (const next of t.steps(grip, target, 12).slice(1)) { await t.pointer('mouseMoved', next, { buttons: 1, modifiers }); await sleep(20) }
        await t.pointer('mouseReleased', target, { buttons: 0, clickCount: 1, modifiers })
        const after = await wait(() => { const doc = inkOf(saved(notePath)); return doc.plain && !sameAll(doc.plain.points, before.plain.points) ? doc : null }) ?? inkOf(saved(notePath))
        // x' = shift + factor * x, solved from the first and last point of the ordinary stroke.
        const p0 = before.plain.points[0].x
        const p1 = before.plain.points.at(-1).x
        // A zoom-out can widen the page when the board is touched; every stroke, the locked one too, is then scaled in x.
        const layout = after.locked.points[0].x / before.locked.points[0].x
        const factor = (after.plain.points.at(-1).x - after.plain.points[0].x) / (p1 - p0) / layout
        const shift = after.plain.points[0].x / layout - factor * p0
        const linear = (kind) => after[kind].points.every((p, k) => Math.abs(p.x / layout - (shift + factor * before[kind].points[k].x)) < 1e-9)
        // The same page re-layout can rescale y too (seen at 45 %); the locked stroke measures it.
        const layoutY = after.locked.points[0].y / before.locked.points[0].y
        const scaledXY = (stroke, kx, ky) => ({ ...stroke, points: stroke.points.map((p) => ({ ...p, x: Math.round(p.x * kx * 1e7) / 1e7, y: Math.round(p.y * ky * 1e7) / 1e7 })) })
        if (mode === 'shift') {
          check(`${label}: the Shift stretch grows the box (factor ${factor.toFixed(2)})`, factor > 1.05 && factor < 1.6, String(factor))
          check(`${label}: with Shift both strokes are the same exact linear map, only x moved`, linear('plain') && linear('open') && sameExceptPoints(after.plain, before.plain) && sameExceptPoints(after.open, before.open), `factor ${factor} shift ${shift}`)
        } else {
          // y' = centre + factor * (y - centre) with the same factor: the box stays centred vertically.
          // Select all takes every stroke but the one on the locked layer (index 2); the box is centred on all of them.
          const ys = (beforeDoc.strokes ?? []).filter((_, index) => index !== 2).flatMap((stroke) => stroke.points.map((p) => p.y))
          const centre = (after.plain.points[0].y / layoutY - factor * before.plain.points[0].y) / (1 - factor)
          const evenY = (kind) => after[kind].points.every((p, k) => Math.abs(p.y / layoutY - (centre + factor * (before[kind].points[k].y - centre))) < 1e-7)
          const kept = (a, b) => JSON.stringify({ ...a, points: undefined }) === JSON.stringify({ ...b, points: undefined }) && a.points.length === b.points.length
            && a.points.every((p, k) => p.pressure === b.points[k].pressure && p.t === b.points[k].t)
          check(`${label}: the even scale grows the box (factor ${factor.toFixed(2)})`, factor > 1.05 && factor < 1.6, String(factor))
          check(`${label}: the even scale maps x and y by the same factor and takes the pen width along (construction lines keep theirs)`, linear('plain') && linear('open') && evenY('plain') && evenY('open') && kept({ ...after.plain, baseWidth: 0 }, { ...before.plain, baseWidth: 0 }) && Math.abs(after.plain.baseWidth / before.plain.baseWidth - factor) < 1e-6 && kept(after.open, before.open), `factor ${factor} centre ${centre}`)
          check(`${label}: the even scale keeps the box centred vertically`, Math.abs(centre - (Math.min(...ys) + Math.max(...ys)) / 2) < 0.005, `centre ${centre} ink ${Math.min(...ys)}..${Math.max(...ys)} layoutY ${layoutY}`)
        }
        check(`${label} ${mode}: layer, colour and width of the construction stroke are kept`, after.open.layerId === 'open' && after.open.construction === true && after.open.color === '#9aa3b0' && after.open.baseWidth === 2)
        check(`${label} ${mode}: the stroke on the locked layer is untouched (layout scale ${layout.toFixed(3)} x ${layoutY.toFixed(3)} at most)`, sameAll(scaledXY(after.locked, 1 / layout, 1 / layoutY), scaledXY(before.locked, 1, 1)), JSON.stringify([after.locked.points[0], before.locked.points[0]]))
        await t.focusBoard()
        await page.keyboard.press('Control+z')
        const restored = (doc, kind) => sameAll(scaledXY(doc[kind], 1 / layout, 1 / layoutY), scaledXY(before[kind], 1, 1))
        const undone = await wait(() => { const doc = inkOf(saved(notePath)); return restored(doc, 'plain') ? doc : null }) ?? inkOf(saved(notePath))
        check(`${label} ${mode}: undo gives the original ink back`, restored(undone, 'plain') && restored(undone, 'open') && restored(undone, 'locked'))
      }
      // Move with the arrow keys (works at every zoom, also where the grip is off screen).
      await t.focusBoard()
      await page.keyboard.press('Control+a')
      await sleep(400)
      const beforeMove = inkOf(await settled(notePath))
      await page.keyboard.press('Shift+ArrowRight')
      await sleep(300)
      await page.keyboard.press('Shift+ArrowDown')
      const moved = await wait(() => { const doc = inkOf(saved(notePath)); return doc.plain && !sameAll(doc.plain.points, beforeMove.plain.points) ? doc : null }, 15_000) ?? inkOf(saved(notePath))
      const dx = moved.plain.points[0].x - beforeMove.plain.points[0].x
      const dy = moved.plain.points[0].y - beforeMove.plain.points[0].y
      const rigid = (kind) => moved[kind].points.every((p, k) => Math.abs(p.x - beforeMove[kind].points[k].x - dx) < 1e-9 && Math.abs(p.y - beforeMove[kind].points[k].y - dy) < 1e-9)
      check(`${label}: a move shifts both strokes rigidly (dx ${dx.toFixed(3)}, dy ${dy.toFixed(3)})`, dx > 0 && dy > 0 && rigid('plain') && rigid('open'))
      check(`${label}: a move leaves the stroke on the locked layer and the layer list alone`, sameAll(moved.locked, beforeMove.locked) && saved(notePath).constructionLayers?.find((layer) => layer.id === 'locked')?.locked === true)
      await t.focusBoard()
      await page.keyboard.press('Control+z')
      await sleep(600)
      await page.keyboard.press('Control+z')
      await sleep(900)
    }
  })
} finally {
  profile.dispose()
}

// ======================================================================================================================
// Profile 2: pen width below 1 at extreme zoom, hover and the eraser end
// ======================================================================================================================
const thin = createProfile('ink-hunt-2-thin-', { theme: 'light', penWidth: 0.4, pressureEnabled: true })
const thinPath = write(thin, 'Duenn', { strokes: [wave(0.12, { baseWidth: 2.5 }, 40)] })
try {
  await session(thin, 'Duenn', async (t) => {
    const { page } = t
    /** Painted weight (summed alpha) of a column of the committed canvas under a client position. */
    const coverage = (client) => page.evaluate(({ x, y }) => {
      const canvas = document.querySelector('.paper-view .lw-tablet-canvas-committed')
      const rect = canvas.getBoundingClientRect()
      const scale = canvas.width / rect.width
      const context = canvas.getContext('2d', { willReadFrequently: true })
      const cx = Math.max(0, Math.min(canvas.width - 1, Math.round((x - rect.left) * scale)))
      const top = Math.max(0, Math.round((y - rect.top) * scale) - 40)
      const data = context.getImageData(cx, top, 1, Math.min(80, canvas.height - top)).data
      let sum = 0
      for (let i = 3; i < data.length; i += 4) sum += data[i] / 255
      return { sum, scale }
    }, client)
    const lines = []
    for (const target of [1, 8, 0.45]) {
      const reached = await t.zoomTo(target)
      const box = await t.canvasBox()
      // The page is scrolled by the zoom; draw in the visible part of the sheet, near the vertical middle of the view.
      const view = await page.evaluate(() => { const b = document.querySelector('.paper-view').getBoundingClientRect(); return { left: b.left, top: b.top, width: b.width, height: b.height } })
      const y = Math.round(Math.min(Math.max(view.top + view.height * 0.5, box.y + 40), box.y + box.h - 40))
      const length = Math.min(300, view.width * 0.3)
      const from = { x: Math.round(Math.max(box.x, view.left) + 80), y }
      const count = lines.length
      await t.drag(t.steps(from, { x: from.x + length, y }, 30), { forceAt: () => 0.5 })
      const doc = await wait(() => { const ink = saved(thinPath); return (ink.strokes ?? []).length > count + 1 ? ink : null }) ?? saved(thinPath)
      const stroke = doc.strokes.at(-1)
      lines.push({ reached, stroke })
      const rise = stroke.points.map((p) => p.pressure)
      check(`zoom ${Math.round(reached * 100)}%: the saved pen width stays 0.4`, stroke.baseWidth === 0.4, String(stroke.baseWidth))
      check(`zoom ${Math.round(reached * 100)}%: pressure is kept (every sample in 0..1)`, rise.length >= 8 && rise.every((value) => value > 0 && value <= 1), JSON.stringify(rise.slice(0, 4)))
      const span = (stroke.points.at(-1).x - stroke.points[0].x) * box.w
      check(`zoom ${Math.round(reached * 100)}%: the stroke is as long as the pen moved`, Math.abs(span - length) / length < 0.1, `${span.toFixed(0)} px of ${length.toFixed(0)}`)
      const weight = await coverage({ x: from.x + length / 2, y })
      check(`zoom ${Math.round(reached * 100)}%: the thin stroke is painted (weight ${weight.sum.toFixed(2)})`, weight.sum > 0.2, JSON.stringify(weight))
      lines.at(-1).weight = weight.sum / weight.scale
    }
    const [one, big, small] = lines
    check('the painted weight grows with the zoom (800 % about 8x the 100 % weight)', big.reached > 4 && big.weight > one.weight * (big.reached / one.reached) * 0.5 && big.weight < one.weight * (big.reached / one.reached) * 2, JSON.stringify(lines.map((line) => [line.reached, line.weight])))
    check('at the smallest zoom the stroke is still painted', small.weight > 0.05, String(small.weight))

    // ---- Hover and the eraser end ----
    await t.zoomTo(1)
    await sleep(500)
    // Where the seeded stroke sits on screen: paper rectangle, saved page size, normalised coordinates.
    const pageSize = saved(thinPath)
    const paper = await page.evaluate(() => { const r = document.querySelector('.paper-view .unified-paper').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width } })
    const toClient = (nx, ny) => ({ x: paper.x + nx * paper.w, y: paper.y + ny * pageSize.sourceHeight * (paper.w / pageSize.sourceWidth) })
    const first = pageSize.strokes[0].points
    const seededAt = toClient(first[Math.floor(first.length / 2)].x, first[Math.floor(first.length / 2)].y)
    const left = toClient(first[0].x - 0.03, first[0].y)
    const right = toClient(first.at(-1).x + 0.03, first.at(-1).y)
    const count = saved(thinPath).strokes.length
    for (const p of t.steps({ x: seededAt.x - 60, y: seededAt.y - 30 }, { x: seededAt.x + 60, y: seededAt.y + 10 }, 20)) { await t.pointer('mouseMoved', p, { buttons: 0, force: 0 }); await sleep(16) }
    await sleep(800)
    check('pen hover over ink draws and erases nothing', saved(thinPath).strokes.length === count)
    // The eraser end itself is covered at handler level (check-pen-eraser-end.mjs): Chromium's CDP drops buttons bit 32.
    // After the hover the pen tip still writes.
    const drawn = saved(thinPath).strokes.length
    await t.drag(t.steps({ x: left.x, y: left.y + 120 }, { x: right.x, y: right.y + 128 }, 20))
    const final = await wait(() => { const ink = saved(thinPath); return ink.strokes.length > drawn ? ink : null }) ?? saved(thinPath)
    check('after the hover the pen tip writes at the thin width', final.strokes.length > drawn && final.strokes.at(-1).baseWidth === 0.4, JSON.stringify(final.strokes.map((stroke) => stroke.baseWidth)))
  })
} finally {
  thin.dispose()
}
console.log(`ink hunt 2 electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
