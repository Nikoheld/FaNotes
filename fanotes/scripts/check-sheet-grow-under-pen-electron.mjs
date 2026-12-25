// Real Electron: the ink stays exactly under the pen when a stroke near the edge of the sheet grows it.
//   Regression: at a zoom where the sheet fits the pane (about 45-65 %) it is held in the middle of the pane. A stroke
//   within about 50 screen px of the left edge grew the sheet to the left while the pen was down: the stay-put pan kept
//   the old paper where it was for one frame, then the centring hold moved the wider sheet back into the middle. The
//   ink drawn before the growth slid right by half the new width (26 px at 47 %) while the pen kept going, so the
//   first stroke near the left edge was bent or had a gap and a triangle drawn there no longer closed.
// At 52, 64, 100 and about 200 % zoom this draws, with pen and with mouse, a triangle whose corner touches the left,
// top and right edge, and a V that starts right at that edge. The screen is captured while the pen is still down and
// after it lifts; every ink pixel must lie on the path the pointer took, and every part of that path must be inked
// (no gap). A stroke in the middle of the sheet at the same zoom gives the baseline (pen width, smoothing).
// SHEET_GROW_MEASURE=1 prints every measurement and never fails; SHEET_GROW_SHOTS=<dir> keeps screenshots,
// SHEET_GROW_THEME=dark draws in the dark theme, SHEET_GROW_ONLY=<zoom label> runs one zoom.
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
if (skipReason) { console.log(`sheet grow under pen: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('sheet grow under pen: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const measureOnly = process.env.SHEET_GROW_MEASURE === '1'
const shots = process.env.SHEET_GROW_SHOTS || ''
const theme = process.env.SHEET_GROW_THEME === 'dark' ? 'dark' : 'light'
const only = process.env.SHEET_GROW_ONLY || ''
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, measureOnly || pass, detail)

const at = '2026-11-01T00:00:00.000Z'
const ZOOMS = [{ label: '52%', zoom: 0.52 }, { label: '64%', zoom: 0.64 }, { label: '100%', zoom: 1 }, { label: '200%', zoom: 2 }]
  .filter((entry) => !only || entry.label === only)
const profile = createProfile('sheet-grow-under-pen-', { theme })
const noteName = (label) => `Rand ${label.replace('%', '')}`
for (const { label } of ZOOMS) {
  fs.writeFileSync(path.join(profile.vault, `${noteName(label)}.famd`), serializeFamd(`# ${noteName(label)}\n\n`, {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title: noteName(label), paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [] },
    paperStyle: 'grid',
  }))
}

/** Ink pixels of `after` that were not in `before` (both PNG data URLs of the same clip), against the path. */
const measureInPage = async (page, beforePng, afterPng, clip, pathPoints, gapPoints = pathPoints) => page.evaluate(async ({ beforePng, afterPng, clip, pathPoints, gapPoints }) => {
  const pixels = async (url) => {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    const context = canvas.getContext('2d', { willReadFrequently: true })
    context.drawImage(image, 0, 0)
    return { data: context.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height }
  }
  const a = await pixels(beforePng)
  const b = await pixels(afterPng)
  const scale = b.width / clip.width
  const segDist = (px, py) => {
    let best = Infinity
    for (let i = 1; i < pathPoints.length; i += 1) {
      const p = pathPoints[i - 1]
      const q = pathPoints[i]
      const dx = q.x - p.x
      const dy = q.y - p.y
      const len = dx * dx + dy * dy
      const t = len > 0 ? Math.max(0, Math.min(1, ((px - p.x) * dx + (py - p.y) * dy) / len)) : 0
      best = Math.min(best, Math.hypot(px - (p.x + dx * t), py - (p.y + dy * t)))
    }
    return best
  }
  // Ink is dark on the (always white) paper; the grid is far lighter. Ink that was already in the clip before the
  // stroke is left out with a 3 px margin: a grow re-rasterises it a fraction of a pixel off, which is not a move.
  const dark = (data, i) => 255 - Math.min(data[i], data[i + 1], data[i + 2]) > 110
  const old = new Uint8Array(a.width * a.height)
  const reach = Math.ceil(3 * scale)
  for (let y = 0; y < a.height; y += 1) {
    for (let x = 0; x < a.width; x += 1) {
      if (!dark(a.data, (y * a.width + x) * 4)) continue
      for (let dy = -reach; dy <= reach; dy += 1) {
        for (let dx = -reach; dx <= reach; dx += 1) {
          const yy = y + dy
          const xx = x + dx
          if (yy >= 0 && yy < a.height && xx >= 0 && xx < a.width) old[yy * a.width + xx] = 1
        }
      }
    }
  }
  const ink = []
  for (let y = 0; y < b.height; y += 1) {
    for (let x = 0; x < b.width; x += 1) {
      if (old[y * b.width + x] || !dark(b.data, (y * b.width + x) * 4)) continue
      ink.push({ x: clip.x + (x + 0.5) / scale, y: clip.y + (y + 0.5) / scale })
    }
  }
  let off = 0
  for (const point of ink) off = Math.max(off, segDist(point.x, point.y))
  // Walk the path every 2 px: the farthest walked point from any ink pixel is the widest gap.
  let gap = 0
  const grid = new Map()
  for (const point of ink) {
    const key = `${Math.floor(point.x / 8)},${Math.floor(point.y / 8)}`
    if (!grid.has(key)) grid.set(key, [])
    grid.get(key).push(point)
  }
  const nearestInk = (x, y) => {
    let best = Infinity
    for (let r = 0; r < 12 && best > r * 8; r += 1) {
      for (let gx = Math.floor(x / 8) - r; gx <= Math.floor(x / 8) + r; gx += 1) {
        for (let gy = Math.floor(y / 8) - r; gy <= Math.floor(y / 8) + r; gy += 1) {
          if (Math.max(Math.abs(gx - Math.floor(x / 8)), Math.abs(gy - Math.floor(y / 8))) !== r) continue
          for (const point of grid.get(`${gx},${gy}`) ?? []) best = Math.min(best, Math.hypot(point.x - x, point.y - y))
        }
      }
    }
    return best
  }
  // The very ends are rounded by the smoothing: skip 3 px at each end.
  let walked = 0
  for (let i = 1; i < gapPoints.length; i += 1) {
    const p = gapPoints[i - 1]
    const q = gapPoints[i]
    const len = Math.hypot(q.x - p.x, q.y - p.y)
    for (let s = 0; s < len; s += 2) {
      walked += 2
      const x = p.x + (q.x - p.x) * (s / len)
      const y = p.y + (q.y - p.y) * (s / len)
      if (walked < 3) continue
      // Where something dark was there before (the note's title, older ink), new ink cannot be told apart: skip.
      const px = Math.floor((x - clip.x) * scale)
      const py = Math.floor((y - clip.y) * scale)
      if (px >= 0 && py >= 0 && px < a.width && py < a.height && old[py * a.width + px]) continue
      gap = Math.max(gap, nearestInk(x, y))
    }
  }
  return { inkPx: ink.length, off: Math.round(off * 10) / 10, gap: gap === Infinity ? 999 : Math.round(gap * 10) / 10 }
}, { beforePng, afterPng, clip, pathPoints, gapPoints })

const app = launch(profile)
let browser = null
const rows = []
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  // Straight from the compositor over CDP: Playwright's page.screenshot during a held mouse button ended the stroke.
  const shotUrl = async (clip) => `data:image/png;base64,${(await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } })).data}`
  const geometry = () => page.evaluate(() => {
    const paper = document.querySelector('.paper-view .unified-paper')
    const scroller = paper.closest('.unified-note-view')
    const r = paper.getBoundingClientRect()
    const s = scroller.getBoundingClientRect()
    return {
      paper: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
      pane: { left: s.left, top: s.top, right: s.right, bottom: s.bottom },
      zoom: r.width / Math.max(1, paper.offsetWidth),
      originX: paper.style.getPropertyValue('--text-origin-x'),
    }
  })
  const savedStrokes = (label) => {
    try { return parseFamd(fs.readFileSync(path.join(profile.vault, `${noteName(label)}.famd`), 'utf8')).payload.ink?.strokes?.length ?? 0 } catch { return -1 }
  }
  const press = async (kind, point) => {
    const base = { button: 'left', pointerType: kind, force: kind === 'pen' ? 0.5 : 0 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, pointerType: kind })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, buttons: 1, clickCount: 1, ...base })
  }
  const move = async (kind, points) => {
    const base = { button: 'left', pointerType: kind, force: kind === 'pen' ? 0.5 : 0 }
    for (const point of points) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...base }); await sleep(16) }
  }
  const release = async (kind, point) => {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, buttons: 0, clickCount: 1, button: 'left', pointerType: kind, force: 0 })
  }
  const segment = (from, to, count = 10) => Array.from({ length: count }, (_, k) => ({ x: from.x + (to.x - from.x) * (k + 1) / count, y: from.y + (to.y - from.y) * (k + 1) / count }))
  const clipAround = (points, margin = 70) => {
    const xs = points.map((p) => p.x)
    const ys = points.map((p) => p.y)
    const x = Math.max(0, Math.floor(Math.min(...xs) - margin))
    const y = Math.max(0, Math.floor(Math.min(...ys) - margin))
    return { x, y, width: Math.ceil(Math.max(...xs) + margin) - x, height: Math.ceil(Math.max(...ys) + margin) - y }
  }

  /**
   * One stroke along `corners` (screen points). `holdAfter` is the corner index after which the screen is captured
   * with the pointer still down. Returns the offsets while held and after the lift, and how far the sheet moved.
   */
  const stroke = async (kind, corners, holdAfter, name) => {
    const clip = clipAround(corners)
    const pane = (await geometry()).pane
    if (corners.some((p) => p.x < pane.left + 2 || p.x > pane.right - 2 || p.y < pane.top + 2 || p.y > pane.bottom - 2)) throw new Error(`${name}: the stroke would leave the note pane ${JSON.stringify({ corners, pane })}`)
    const blank = await shotUrl(clip)
    const before = await geometry()
    await press(kind, corners[0])
    const walked = [corners[0]]
    let held = null
    for (let i = 1; i < corners.length; i += 1) {
      const pts = segment(corners[i - 1], corners[i])
      await move(kind, pts)
      walked.push(...pts)
      // The picture is taken while the pointer keeps moving (a pen that rests for 700 ms snaps the stroke to a clean
      // shape). Every ink pixel in it must lie on the whole path; the path up to this corner must be inked. A mouse is
      // captured after its last move, button still down: under Xvfb a capture mid-drag ends a synthetic mouse drag.
      if (i === holdAfter) held = { png: shotUrl(clip), walked: [...walked] }
    }
    await release(kind, corners.at(-1))
    const releasedAt = await geometry()
    await sleep(1200)
    const settled = await geometry()
    const after = await shotUrl(clip)
    const lifted = await measureInPage(page, blank, after, clip, walked)
    if (held) {
      const during = await held.png
      if (shots) fs.writeFileSync(path.join(shots, `${name}-held.png`), Buffer.from(during.split(',')[1], 'base64'))
      held = await measureInPage(page, blank, during, clip, walked, held.walked)
    }
    if (shots) fs.writeFileSync(path.join(shots, `${name}-after.png`), Buffer.from(after.split(',')[1], 'base64'))
    return {
      held,
      lifted,
      grew: Math.round(settled.paper.width - before.paper.width),
      grewDown: Math.round(settled.paper.height - before.paper.height),
      liftJump: Math.round(Math.hypot(settled.paper.left - releasedAt.paper.left, settled.paper.top - releasedAt.paper.top) * 10) / 10,
    }
  }

  const setZoom = async (target) => {
    for (let tries = 0; tries < 80; tries += 1) {
      const now = (await geometry()).zoom
      if (Math.abs(now - target) / target < 0.015) return now
      const box = (await geometry()).pane
      const centre = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 }
      const big = Math.abs(Math.log(target / now)) > 0.15
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: centre.x, y: centre.y, deltaX: 0, deltaY: (now > target ? 1 : -1) * (big ? 60 : 8), modifiers: 2, pointerType: 'mouse' })
      await sleep(big ? 120 : 220)
    }
    await sleep(600)
    return (await geometry()).zoom
  }

  /** Scroll so that `edge` of the sheet is on screen with room to draw (a sheet held in the middle needs nothing). */
  const showEdge = async (edge) => {
    await page.evaluate((side) => {
      const paper = document.querySelector('.paper-view .unified-paper')
      const scroller = paper.closest('.unified-note-view')
      const r = paper.getBoundingClientRect()
      const s = scroller.getBoundingClientRect()
      if (side === 'left' && r.left < s.left + 140) scroller.scrollLeft -= (s.left + 160) - r.left
      if (side === 'right' && r.right > s.right - 140) scroller.scrollLeft += r.right - (s.right - 160)
      if (side === 'top' && r.top < s.top + 140) scroller.scrollTop -= (s.top + 160) - r.top
    }, edge)
    await sleep(500)
  }

  for (const { label, zoom } of ZOOMS) {
    await page.locator('.file-tree__row', { hasText: noteName(label) }).first().click()
    await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
    await sleep(2000)
    if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
      await page.keyboard.press('Control+d')
      await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
      await sleep(700)
    }
    const used = await setZoom(zoom)
    await sleep(800)
    let drawn = 0
    // Baseline: the same shapes in the middle of the sheet, where nothing grows.
    const g0 = await geometry()
    const mid = { x: (Math.max(g0.paper.left, g0.pane.left) + Math.min(g0.paper.right, g0.pane.right)) / 2, y: Math.min(Math.max(g0.paper.top, g0.pane.top) + 230, g0.pane.bottom - 380) }
    const base = []
    for (const kind of ['pen', 'mouse']) {
      const corners = [{ x: mid.x - 40, y: mid.y }, { x: mid.x + 30, y: mid.y + 50 }, { x: mid.x - 40, y: mid.y + 100 }, { x: mid.x - 40, y: mid.y }]
      const result = await stroke(kind, corners, kind === 'pen' ? 2 : corners.length - 1, `${label}-${kind}-middle`)
      drawn += 1
      base.push(result)
      rows.push({ zoom: label, used: Math.round(used * 100), edge: 'middle', kind, ...result })
      mid.y += 150
    }
    // Per pointer kind: the middle stroke of that kind (pen width, smoothing at this zoom) plus 3 px.
    const baseOf = (kind) => base[kind === 'pen' ? 0 : 1]
    const toleranceOf = (kind) => Math.max(baseOf(kind).lifted.off, baseOf(kind).held?.off ?? 0) + 3
    const gapToleranceOf = (kind) => Math.max(baseOf(kind).lifted.gap, baseOf(kind).held?.gap ?? 0) + 3
    for (const kind of ['pen', 'mouse']) check(`${label} ${kind}: a stroke in the middle of the sheet is drawn where the pointer went`, toleranceOf(kind) <= 9 && gapToleranceOf(kind) <= 6, JSON.stringify({ held: baseOf(kind).held, lifted: baseOf(kind).lifted }))
    for (const edge of ['left', 'top', 'right']) {
      for (const kind of ['pen', 'mouse']) {
        await showEdge(edge)
        const g = await geometry()
        const along = edge === 'top'
          // From the right: the note's title sits at the top left and moves with every left grow.
          ? Math.min(g.paper.right, g.pane.right) - (kind === 'mouse' ? 190 : 330)
          : Math.min(Math.max(g.paper.top, g.pane.top) + 120, g.pane.bottom - 460) + (kind === 'mouse' ? 220 : 0)
        // Inward unit vector and the edge line on screen.
        const edgeAt = edge === 'left' ? g.paper.left : edge === 'right' ? g.paper.right : g.paper.top
        const inward = edge === 'right' ? -1 : 1
        const pt = (depth, offset) => (edge === 'top'
          ? { x: along + offset, y: edgeAt + inward * depth }
          : { x: edgeAt + inward * depth, y: along + offset })
        // Pen: a triangle whose corner passes 4 px inside the edge. Mouse: a V that starts 6 px inside the edge.
        const corners = kind === 'pen'
          ? [pt(64, 0), pt(4, 50), pt(64, 100), pt(64, 0)]
          : [pt(6, 0), pt(70, 45), pt(10, 90)]
        const result = await stroke(kind, corners, kind === 'pen' ? 2 : corners.length - 1, `${label}-${kind}-${edge}`)
        drawn += 1
        if (shots && kind === 'pen' && edge === 'left') {
          fs.writeFileSync(path.join(shots, `${label}-${theme}-left-window.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
        }
        rows.push({ zoom: label, used: Math.round(used * 100), edge, kind, ...result })
        const where = `${label} ${edge} ${kind}`
        const tolerance = toleranceOf(kind)
        const gapTolerance = gapToleranceOf(kind)
        check(`${where}: the ink is under the pen while it is down`, result.held && result.held.off <= tolerance && result.held.gap <= gapTolerance, JSON.stringify({ held: result.held && { off: result.held.off, gap: result.held.gap }, tolerance, gapTolerance }))
        check(`${where}: the ink is under the pen after it lifts`, result.lifted.off <= tolerance && result.lifted.gap <= gapTolerance, JSON.stringify({ lifted: result.lifted, tolerance, gapTolerance }))
        check(`${where}: the sheet does not jump when the pen lifts`, result.liftJump <= 1.5, `${result.liftJump} px`)
      }
    }
    if (zoom < 0.8) check(`${label}: a stroke at the left edge really grew the sheet`, rows.some((row) => row.zoom === label && row.edge === 'left' && row.grew > 5), JSON.stringify(rows.filter((row) => row.zoom === label && row.edge === 'left').map((row) => row.grew)))
    let saved = -1
    for (let attempt = 0; attempt < 30 && saved < drawn; attempt += 1) { saved = savedStrokes(label); if (saved < drawn) await sleep(400) }
    check(`${label}: every stroke is saved`, saved === drawn, `${saved}/${drawn}`)
  }
} catch (error) {
  check('flow completed', false, error instanceof Error ? error.stack ?? error.message : String(error))
} finally {
  for (const row of rows) {
    console.log(`  ${row.zoom.padEnd(5)} (${row.used} %) ${row.edge.padEnd(6)} ${row.kind.padEnd(5)} held off ${row.held?.off ?? '-'} gap ${row.held?.gap ?? '-'} | lifted off ${row.lifted.off} gap ${row.lifted.gap} | grew ${row.grew}x${row.grewDown} px, jump on lift ${row.liftJump} px`)
  }
  await stop(app, browser)
  profile.dispose()
}
console.log(`sheet grow under pen: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
