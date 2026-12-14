// Real Electron (Xvfb): the fill reaches every corner of the shapes drawn on a page, and the laser pointer behaves.
// Pen gestures through CDP (Input.dispatchMouseEvent with pointerType pen), measurements from real screenshots at 2x.
//   FILL: triangle, star, narrow wedge and a rounded box are filled with a tap at 100 %, 50 % and 200 %. In each screenshot
//     `slit` = light pixels enclosed by the border (paper showing between fill and border) and `spill` = fill pixels
//     that touch the outside without a border stroke between them.
//   LASER: hover is a plain dot; a fast long stroke stays whole while drawing, fades as one piece after the rest, leaves
//     no ink or unsaved change, costs no animation frames at rest, keeps wheel scroll and zoom working, and frame times on a heavy page.
// Env: LASERFILL_REPORT=1 prints the numbers and never fails (use it on a build of main for the "before" values),
//      LASERFILL_SHOTS=<dir> saves screenshots, LASERFILL_THEME=light|dark.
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
if (skipReason) { console.log(`laser fill electron: skipped (${skipReason})`); process.exit(0) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('laser fill electron: skipped (no playwright-core)'); process.exit(0) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const report = process.env.LASERFILL_REPORT === '1'
const check = (name, pass, detail = '') => reporter.ok(name, report ? true : pass, `${pass ? '' : '(would fail) '}${detail}`)
const shots = process.env.LASERFILL_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const theme = process.env.LASERFILL_THEME || 'light'

const at = '2026-12-01T00:00:00.000Z'
const W = 900
const H = 1273
const densify = (pts, step = 2.5) => {
  const out = []
  for (let i = 0; i < pts.length - 1; i += 1) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1]
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step))
    for (let k = 0; k < n; k += 1) out.push([ax + (bx - ax) * k / n, ay + (by - ay) * k / n])
  }
  out.push(pts.at(-1))
  return out
}
const toStroke = (pts, extra = {}) => ({
  color: '#1b1b22', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: densify(pts).map(([x, y], k) => ({ x: x / W, y: y / H, t: k * 6, pressure: 0.5 })),
  ...extra,
})
const closedPath = (pts) => [...pts, pts[0]]
const star = (cx, cy, ro, ri) => closedPath(Array.from({ length: 10 }, (_, i) => { const a = -Math.PI / 2 + i * Math.PI / 5; const r = i % 2 ? ri : ro; return [cx + r * Math.cos(a), cy + r * Math.sin(a)] }))
const rounded = (x, y, w, h, r) => {
  const arc = (cx, cy, a0) => Array.from({ length: 9 }, (_, i) => [cx + r * Math.cos(a0 + i * Math.PI / 16), cy + r * Math.sin(a0 + i * Math.PI / 16)])
  return closedPath([...arc(x + w - r, y + r, -Math.PI / 2), ...arc(x + w - r, y + h - r, 0), ...arc(x + r, y + h - r, Math.PI / 2), ...arc(x + r, y + r, Math.PI)])
}
// Shapes in sheet pixels, all in the upper left so that a zoom around the top left keeps them in view.
const DY = 130
const shift = (stroke) => ({ ...stroke, points: stroke.points.map((p) => ({ ...p, y: p.y + DY / H })) })
const shapes = [
  { name: 'triangle', seed: [150, 190], strokes: [toStroke(closedPath([[150, 70], [240, 260], [60, 260]]))] },
  { name: 'star', seed: [400, 170], strokes: [toStroke(star(400, 170, 95, 40))] },
  { name: 'wedge', seed: [260, 400], strokes: [toStroke(closedPath([[60, 400], [420, 376], [420, 424]]), { baseWidth: 2.4 })] },
  { name: 'box', seed: [640, 170], strokes: [toStroke(rounded(540, 90, 200, 160, 28), { baseWidth: 5 })] },
].map((shape) => ({ ...shape, seed: [shape.seed[0], shape.seed[1] + DY], strokes: shape.strokes.map(shift) }))
// A heavy page for the laser frame times: many handwriting strokes in the lower part.
const heavy = Array.from({ length: 700 }, (_, n) => {
  const row = n % 35
  const base = 560 + row * 18
  const left = 60 + Math.floor(n / 35) * 40
  return toStroke(Array.from({ length: 24 }, (__, k) => [left + k * 1.4, base + 7 * Math.sin(k / 2.5 + n)]), { baseWidth: 2.2, pressureEnabled: true })
})
const profile = createProfile('laser-fill-electron-', { theme })
const notePath = path.join(profile.vault, 'Laser.famd')
fs.writeFileSync(notePath, serializeFamd('# Laser\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Laser', paperStyle: 'plain', sourceWidth: W, sourceHeight: H, createdAt: at, updatedAt: at, strokes: [...shapes.flatMap((s) => s.strokes), ...heavy] },
  paperStyle: 'plain',
  textFields: [],
}))
const savedStrokes = () => parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink?.strokes ?? []
const noteBytes = () => fs.readFileSync(notePath)

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  await page.addInitScript(() => {
    window.__raf = { calls: 0 }
    const original = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = (callback) => { window.__raf.calls += 1; return original(callback) }
  })
  await page.locator('.file-tree__row', { hasText: 'Laser' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(3000)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
  // The injected counter only covers frames requested after the page loaded; count again from here.
  await page.evaluate(() => { window.__raf = { calls: 0 }; const original = window.requestAnimationFrame; if (!window.__rafWrapped) { window.__rafWrapped = true; window.requestAnimationFrame = (cb) => { window.__raf.calls += 1; return original.call(window, cb) } } })

  const pen = (type, p, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', pointerType: 'pen', force: 0.5, ...extra })
  const hover = (p) => pen('mouseMoved', p, { buttons: 0, button: 'none' })
  const down = (p) => pen('mousePressed', p, { buttons: 1, clickCount: 1 })
  const move = (p) => pen('mouseMoved', p, { buttons: 1 })
  const up = (p) => pen('mouseReleased', p, { buttons: 0, clickCount: 1, force: 0 })
  const tap = async (p) => { await hover(p); await down(p); await sleep(40); await up(p); await sleep(700) }
  // The sheet the ink lives on (the paper element has a margin around it).
  const paperRect = () => page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  const toScreen = async ([x, y]) => { const r = await paperRect(); return { x: r.x + x / W * r.w, y: r.y + y / H * r.h } }
  const zoomNow = () => page.evaluate(() => { const paper = document.querySelector('.paper-view .unified-paper'); return paper.getBoundingClientRect().width / paper.offsetWidth })
  const zoomTo = async (target, anchor = null) => {
    const box = anchor ?? await page.evaluate(() => { const b = document.querySelector('.paper-view').getBoundingClientRect(); return { x: b.left + 40, y: b.top + 40 } })
    await page.mouse.move(box.x, box.y)
    let current = await zoomNow()
    for (let attempt = 0; attempt < 40 && Math.abs(Math.log(current / target)) > 0.06; attempt += 1) {
      const deltaY = current > target ? 100 : -100
      for (let n = 0; n < 3; n += 1) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY, modifiers: 2 }); await sleep(60) }
      await sleep(350)
      const next = await zoomNow()
      if (Math.abs(next - current) < 0.005) break
      current = next
    }
    await sleep(900)
    return current
  }
  const scrollTop = () => page.evaluate(() => { const v = document.querySelector('.paper-view'); return v ? v.scrollTop : -1 })
  /** Runs inside the page: pixel counts of one PNG screenshot. */
  const analyse = (png, mode) => page.evaluate(async ({ data, mode }) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const { width, height } = bitmap
    const canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.drawImage(bitmap, 0, 0)
    const px = ctx.getImageData(0, 0, width, height).data
    if (mode === 'red') {
      let n = 0
      for (let i = 0; i < width * height; i += 1) { const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2]; if (r - (g + b) / 2 > 70 && r > 170) n += 1 }
      return { red: n }
    }
    const cls = new Uint8Array(width * height) // 1 dark, 2 light, 3 fill (blue-ish), 0 other
    for (let i = 0; i < width * height; i += 1) {
      const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2]
      const lum = 0.3 * r + 0.59 * g + 0.11 * b
      cls[i] = lum < 85 ? 1 : (Math.min(r, g, b) > 222 ? 2 : (b > r + 40 && b > 150 ? 3 : 0))
    }
    // The paper may be dark in the dark theme: light = the paper colour at the clip corner.
    const flood = (allowed, seeds) => {
      const seen = new Uint8Array(width * height); const q = new Int32Array(width * height); let h = 0, t = 0
      for (const s of seeds) if (allowed(cls[s]) && !seen[s]) { seen[s] = 1; q[t++] = s }
      while (h < t) { const i = q[h++]; const x = i % width
        if (x > 0 && !seen[i - 1] && allowed(cls[i - 1])) { seen[i - 1] = 1; q[t++] = i - 1 }
        if (x < width - 1 && !seen[i + 1] && allowed(cls[i + 1])) { seen[i + 1] = 1; q[t++] = i + 1 }
        if (i >= width && !seen[i - width] && allowed(cls[i - width])) { seen[i - width] = 1; q[t++] = i - width }
        if (i < width * (height - 1) && !seen[i + width] && allowed(cls[i + width])) { seen[i + width] = 1; q[t++] = i + width } }
      return seen
    }
    const edge = []
    for (let x = 0; x < width; x += 1) edge.push(x, (height - 1) * width + x)
    for (let y = 0; y < height; y += 1) edge.push(y * width, y * width + width - 1)
    const outside = flood((c) => c !== 1, edge)
    let slit = 0, spill = 0, fill = 0, dark = 0
    for (let i = 0; i < width * height; i += 1) {
      if (cls[i] === 1) dark += 1
      if (cls[i] === 3) { fill += 1; if (outside[i]) spill += 1 }
      if (cls[i] === 2 && !outside[i]) slit += 1
    }
    return { slit, spill, fill, dark }
  }, { data: png.toString('base64'), mode })
  const shotShape = async (name, clipBox, file) => {
    const png = await page.screenshot({ clip: clipBox })
    if (shots && file) fs.writeFileSync(path.join(shots, `${file}.png`), png)
    return analyse(png, 'shape')
  }

  // ---------------------------------------------------------------- FILL
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 2, mobile: false })
  await sleep(1200)
  // Fill colour: the blue swatch of the pen colours.
  const blue = await page.evaluate(() => {
    const list = [...document.querySelectorAll('.lw-colors > button[aria-label^="Farbe"]')]
    const hit = list.find((b) => { const c = (b.style.getPropertyValue('--ink-color') || '').trim().toLowerCase(); const m = /^#([0-9a-f]{6})$/.exec(c); if (!m) return false; const v = parseInt(m[1], 16); const r = v >> 16, g = (v >> 8) & 255, bl = v & 255; return bl > r + 60 && bl > 150 })
    return hit ? hit.getAttribute('aria-label') : null
  })
  check('a blue pen colour exists for the fill', Boolean(blue), String(blue))
  if (blue) await page.locator(`.lw-colors > button[aria-label="${blue}"]`).first().click()

  const fillRows = []
  await page.evaluate(() => { const v = document.querySelector('.paper-view'); if (v) v.scrollTop = 0 })
  await sleep(300)
  for (const zoom of [1, 0.5, 2]) {
    for (const shape of shapes) {
      // Zoom around the shape so it stays under the pointer.
      const reached = await zoomTo(zoom, await toScreen(shape.seed))
      const rect = await paperRect()
      const s = await toScreen(shape.seed)
      // Is this shape on screen at this zoom?
      const xs = shape.strokes[0].points.map((p) => p.x * W), ys = shape.strokes[0].points.map((p) => p.y * H)
      const lo = await toScreen([Math.min(...xs) - 12, Math.min(...ys) - 12]), hi = await toScreen([Math.max(...xs) + 12, Math.max(...ys) + 12])
      const view = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
      if (lo.x < 0 || lo.y < 0 || hi.x > view.w || hi.y > view.h) { fillRows.push({ shape: shape.name, zoom: reached, skipped: 'off screen', lo, hi, view, rect }); continue }
      if (!await page.evaluate(() => Boolean(document.querySelector('[data-ink-tool="fill"][aria-pressed="true"]')))) {
        await page.evaluate(() => document.querySelector('.lw-drawing-board')?.focus())
        await page.keyboard.press('f')
        await sleep(250)
      }
      await tap(s)
      if (shots && !fillRows.some((row) => row.debugShot)) {
        fs.writeFileSync(path.join(shots, 'debug-after-first-tap.png'), await page.screenshot())
        console.log('FILL debug', JSON.stringify({ seed: s, tool: await page.evaluate(() => [...document.querySelectorAll('[data-ink-tool][aria-pressed="true"]')].map((b) => b.dataset.inkTool)), notice: await page.evaluate(() => document.querySelector('[role="status"], .lw-notice, .notice')?.textContent ?? null) }))
        fillRows.push({ debugShot: true })
      }
      const measured = await shotShape(shape.name, { x: Math.max(0, lo.x), y: Math.max(0, lo.y), width: hi.x - lo.x, height: hi.y - lo.y }, shots && zoom === 1 ? `fill-${shape.name}` : '')
      fillRows.push({ shape: shape.name, zoom: Number(reached.toFixed(2)), ...measured, rect: rect.w })
    }
  }
  for (const row of fillRows) console.log('FILL', JSON.stringify(row))
  const ok = fillRows.filter((row) => !row.skipped && !row.debugShot)
  check('shapes were measured', ok.length >= 8, String(ok.length))
  const worstSlit = Math.max(0, ...ok.map((row) => row.slit / Math.max(1, row.fill + row.slit)))
  const worstSpill = Math.max(0, ...ok.map((row) => row.spill))
  check('no light slit between fill and border (worst share of the filled area)', worstSlit < 0.004, worstSlit.toFixed(4))
  check('no fill beyond the outer edge of the border', worstSpill < 12, String(worstSpill))
  check('every tap filled something', ok.every((row) => row.fill > 200), JSON.stringify(ok.filter((row) => row.fill <= 200)))
  await page.keyboard.press('Control+z').catch(() => {})
  await cdp.send('Emulation.clearDeviceMetricsOverride')
  await sleep(800)

  // ---------------------------------------------------------------- LASER
  const openLaser = async () => {
    if (await page.evaluate(() => Boolean(document.querySelector('[data-ink-tool="laser"][aria-pressed="true"]')))) return
    const direct = page.locator('[data-ink-tool="laser"]')
    if (await direct.count()) { await direct.first().click(); return }
    await page.locator('.lw-ink-more button').first().click()
    await page.getByRole('menuitem', { name: 'Laserpointer' }).first().click()
  }
  await openLaser()
  await sleep(600)
  await zoomTo(1, await toScreen([430, 720]))
  const strokesBefore = savedStrokes().length
  const bytesBefore = noteBytes()
  const anchor = await toScreen([430, 720])
  // Hover: a plain dot.
  const clip = { x: anchor.x - 30, y: anchor.y - 30, width: 60, height: 60 }
  const emptyShot = await analyse(await page.screenshot({ clip }), 'red')
  await hover(anchor)
  await sleep(250)
  const hoverShot = await analyse(await page.screenshot({ clip }), 'red')
  check('hovering shows a dot of the laser colour', hoverShot.red > emptyShot.red + 40, JSON.stringify({ emptyShot, hoverShot }))
  const dotInfo = await page.evaluate(() => { const d = document.querySelector('.lw-laser-dot'); if (!d) return null; const r = d.getBoundingClientRect(); return { w: r.width, h: r.height } })
  if (dotInfo) check('the dot has a fixed small size', dotInfo.w >= 12 && dotInfo.w <= 20, JSON.stringify(dotInfo))
  // Idle frames: nothing runs while the pointer rests.
  const idle0 = await page.evaluate(() => window.__raf.calls)
  await sleep(1500)
  const idle1 = await page.evaluate(() => window.__raf.calls)
  console.log('LASER idle rAF calls in 1.5 s with the dot resting:', idle1 - idle0)
  check('no animation frames while the dot rests', idle1 - idle0 <= 2, String(idle1 - idle0))

  // A long fast stroke: three loops around words, 900 samples sent as fast as CDP takes them.
  await page.evaluate(() => {
    window.__frames = []
    let last = performance.now()
    const tick = (t) => { window.__frames.push(t - last); last = t; if (window.__frameRun) requestAnimationFrame(tick) }
    window.__frameRun = true
    requestAnimationFrame(tick)
  })
  const center = await toScreen([430, 720])
  const loop = Array.from({ length: 900 }, (_, k) => {
    const a = k / 900 * Math.PI * 6
    const r = 90 + 25 * Math.sin(a * 2.3)
    return { x: center.x + r * Math.cos(a) * 1.6, y: center.y + r * Math.sin(a) * 0.9 }
  })
  const started = Date.now()
  await hover(loop[0])
  await down(loop[0])
  for (const p of loop.slice(1)) await move(p)
  const drawMs = Date.now() - started
  const lastP = loop.at(-1)
  const trailBox = { x: Math.max(0, center.x - 260), y: Math.max(0, center.y - 140), width: 520, height: 280 }
  const tDraw = await analyse(await page.screenshot({ clip: trailBox }), 'red')
  await page.evaluate(() => { window.__frameRun = false })
  const frames = await page.evaluate(() => window.__frames.slice(2))
  frames.sort((a, b) => a - b)
  const pct = (q) => frames[Math.min(frames.length - 1, Math.floor(frames.length * q))] ?? 0
  console.log('LASER stroke', JSON.stringify({ drawMs, frames: frames.length, p50: +pct(0.5).toFixed(1), p95: +pct(0.95).toFixed(1), max: +(frames.at(-1) ?? 0).toFixed(1), over33: frames.filter((f) => f > 33).length }))
  await up(lastP)
  const timeline = {}
  const t0 = Date.now()
  for (const at of [100, 700, 1300, 1900, 3000]) {
    const wait = at - (Date.now() - t0)
    if (wait > 0) await sleep(wait)
    timeline[at] = (await analyse(await page.screenshot({ clip: trailBox }), 'red')).red
    if (shots && (at === 100 || at === 1300)) fs.writeFileSync(path.join(shots, `laser-${theme}-t${at}.png`), await page.screenshot({ clip: { x: 0, y: 0, width: 1440, height: 1000 } }))
  }
  console.log('LASER trail red pixels after release (ms:count, while drawing end =', tDraw.red, ')', JSON.stringify(timeline))
  const base = Math.max(1, tDraw.red)
  check('the trail is bright while drawing', tDraw.red > 500, String(tDraw.red))
  check('what was drawn stays after the pen rests (700 ms)', timeline[700] > 0.85 * base, `${timeline[700]} of ${base}`)
  check('the whole trail has faded after about two seconds', timeline[1900] < 0.1 * base, `${timeline[1900]} of ${base}`)
  check('nothing is left of the trail after three seconds', timeline[3000] < 0.02 * base, String(timeline[3000]))
  const settleFrames = await page.evaluate(() => window.__raf.calls)
  await sleep(1500)
  const afterFrames = await page.evaluate(() => window.__raf.calls)
  console.log('LASER idle rAF calls in 1.5 s after the fade:', afterFrames - settleFrames)
  check('no animation frames after the trail is gone', afterFrames - settleFrames <= 2, String(afterFrames - settleFrames))
  if (!report) {
    check('frame times of the long fast stroke: 95th percentile under 25 ms', pct(0.95) < 25, pct(0.95).toFixed(1))
  }

  // Never ink, never a change.
  await sleep(1500)
  check('the laser wrote no ink', savedStrokes().length === strokesBefore, `${savedStrokes().length} vs ${strokesBefore}`)
  check('the note file did not change', Buffer.compare(bytesBefore, noteBytes()) === 0)
  const dirty = await page.evaluate(() => Boolean(document.querySelector('[data-dirty="true"], .is-dirty, .unsaved-indicator')))
  check('the note is not marked changed', !dirty)

  // Scroll and zoom still work with the laser on.
  const scroll0 = await scrollTop()
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: anchor.x, y: anchor.y, deltaX: 0, deltaY: 240 })
  await sleep(500)
  const scroll1 = await scrollTop()
  const z0 = await zoomNow()
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: anchor.x, y: anchor.y, deltaX: 0, deltaY: -120, modifiers: 2 })
  await sleep(600)
  const z1 = await zoomNow()
  check('wheel scrolling still works', scroll1 !== scroll0, `${scroll0} -> ${scroll1}`)
  check('ctrl+wheel zoom still works', Math.abs(z1 - z0) > 0.01, `${z0.toFixed(2)} -> ${z1.toFixed(2)}`)

  // Colour choice.
  const greenButton = page.locator('.lw-colors[aria-label="Laserfarbe"] > button[aria-label="Laserfarbe Grün"]')
  if (await greenButton.count()) {
    await greenButton.first().click()
    const p2 = await toScreen([430, 700])
    await hover(p2)
    await sleep(200)
    const color = await page.evaluate(() => getComputedStyle(document.querySelector('.lw-laser-dot')).boxShadow)
    check('the colour choice recolours the dot', /25, 214, 92/.test(color), color.slice(0, 80))
    if (shots) fs.writeFileSync(path.join(shots, `laser-${theme}-green.png`), await page.screenshot({ clip: { x: p2.x - 80, y: p2.y - 60, width: 160, height: 120 } }))
    await page.locator('.lw-colors[aria-label="Laserfarbe"] > button[aria-label="Laserfarbe Rot"]').first().click()
  } else console.log('LASER colour swatches: not present in this build')
} finally {
  await stop(app, browser)
  profile.dispose()
}
process.exit(reporter.failed() ? 1 : 0)
