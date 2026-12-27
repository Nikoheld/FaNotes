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
if (skipReason) { console.log(`laser fill electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('laser fill electron: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const report = process.env.LASERFILL_REPORT === '1'
const check = (name, pass, detail = '') => reporter.ok(name, report ? true : pass, `${pass ? '' : '(would fail) '}${detail}`)
const shots = process.env.LASERFILL_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const theme = process.env.LASERFILL_THEME || 'light'
const part = process.env.LASERFILL_PART || 'all' // fill | laser | all
const zoomList = (process.env.LASERFILL_ZOOMS || '0.5,0.6,1,2').split(',').map(Number)
const shapeFilter = process.env.LASERFILL_SHAPES ? process.env.LASERFILL_SHAPES.split(',') : null
const heldOnly = process.env.LASERFILL_ONLY === 'held'

const at = '2026-12-01T00:00:00.000Z'
const W = 900
const H = 1273
const toStroke = (pts, extra = {}) => ({
  color: '#1b1b22', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: pts.map(([x, y], k) => ({ x: x / W, y: y / H, t: k * 6, pressure: 0.5 })),
  ...extra,
})
// A heavy page for the laser frame times: 700 handwriting strokes of 24 points in the lower part.
const heavy = Array.from({ length: 700 }, (_, n) => {
  const row = n % 35
  const base = 560 + row * 18
  const left = 60 + Math.floor(n / 35) * 40
  return toStroke(Array.from({ length: 24 }, (__, k) => [left + k * 1.4, base + 7 * Math.sin(k / 2.5 + n)]), { baseWidth: 2.2, pressureEnabled: true })
})
const profile = createProfile('laser-fill-electron-', { theme })
const writeNote = (name, strokes) => fs.writeFileSync(path.join(profile.vault, `${name}.famd`), serializeFamd(`# ${name}\n\n`, {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: name, paperStyle: 'plain', sourceWidth: W, sourceHeight: H, createdAt: at, updatedAt: at, strokes },
  paperStyle: 'plain',
  textFields: [],
}))
// One ordinary stroke keeps the blank note an ink note from the start.
writeNote('Fuellen', [toStroke(Array.from({ length: 20 }, (_, k) => [60 + 5 * k, 1200]))])
writeNote('Schwer', heavy)
const notePath = path.join(profile.vault, 'Schwer.famd')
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
  const openNote = async (name) => {
    await page.locator('.file-tree__row', { hasText: name }).first().click()
    await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
    await sleep(2500)
    if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
      await page.keyboard.press('Control+d')
      await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
      await sleep(700)
    }
  }
  await openNote('Fuellen')
  // The injected counter only covers frames requested after the page loaded; count again from here.
  await page.evaluate(() => { window.__raf = { calls: 0 }; const original = window.requestAnimationFrame; if (!window.__rafWrapped) { window.__rafWrapped = true; window.requestAnimationFrame = (cb) => { window.__raf.calls += 1; return original.call(window, cb) } } })

  const pen = (type, p, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', pointerType: 'pen', force: 0.5, ...extra })
  const hover = (p) => pen('mouseMoved', p, { buttons: 0, button: 'none' })
  const down = (p) => pen('mousePressed', p, { buttons: 1, clickCount: 1 })
  const move = (p) => pen('mouseMoved', p, { buttons: 1 })
  const up = (p) => pen('mouseReleased', p, { buttons: 0, clickCount: 1, force: 0 })
  const tap = async (p) => { await hover(p); await down(p); await sleep(40); await up(p); await sleep(700) }
  const zoomNow = () => page.evaluate(() => { const paper = document.querySelector('.paper-view .unified-paper'); return paper.getBoundingClientRect().width / paper.offsetWidth })
  const zoomTo = async (target, anchor = null) => {
    const box = anchor ?? await page.evaluate(() => { const b = document.querySelector('.paper-view').getBoundingClientRect(); return { x: b.left + 40, y: b.top + 40 } })
    await page.mouse.move(box.x, box.y)
    let current = await zoomNow()
    for (let attempt = 0; attempt < 40 && Math.abs(Math.log(current / target)) > 0.07; attempt += 1) {
      const deltaY = current > target ? 100 : -100
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: deltaY * (Math.abs(Math.log(current / target)) > 0.3 ? 3 : 1), modifiers: 2 }); await sleep(60)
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
  const analyse = (png, mode, close = 0) => page.evaluate(async ({ data, mode, close }) => {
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
      cls[i] = Math.max(r, g, b) < 100 ? 1 : (Math.min(r, g, b) > 222 ? 2 : (b > r + 100 && b > 150 ? 3 : 0))
    }
    // The paper may be dark in the dark theme: light = the paper colour at the clip corner.
    const flood = (allowed, seeds, grid = cls) => {
      const seen = new Uint8Array(width * height); const q = new Int32Array(width * height); let h = 0, t = 0
      for (const s of seeds) if (allowed(grid[s]) && !seen[s]) { seen[s] = 1; q[t++] = s }
      while (h < t) { const i = q[h++]; const x = i % width
        if (x > 0 && !seen[i - 1] && allowed(grid[i - 1])) { seen[i - 1] = 1; q[t++] = i - 1 }
        if (x < width - 1 && !seen[i + 1] && allowed(grid[i + 1])) { seen[i + 1] = 1; q[t++] = i + 1 }
        if (i >= width && !seen[i - width] && allowed(grid[i - width])) { seen[i - width] = 1; q[t++] = i - width }
        if (i < width * (height - 1) && !seen[i + width] && allowed(grid[i + width])) { seen[i + width] = 1; q[t++] = i + width } }
      return seen
    }
    const edge = []
    for (let x = 0; x < width; x += 1) edge.push(x, (height - 1) * width + x)
    for (let y = 0; y < height; y += 1) edge.push(y * width, y * width + width - 1)
    // A border drawn with an opening lets the outside reach the inside: close openings of up to 2 * close device px first.
    let wall = cls
    if (close) {
      const dil = new Uint8Array(width * height); const tmp = new Uint8Array(width * height)
      for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) if (cls[y * width + x] === 1) for (let k = Math.max(0, x - close); k <= Math.min(width - 1, x + close); k += 1) tmp[y * width + k] = 1
      for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) if (tmp[y * width + x]) for (let k = Math.max(0, y - close); k <= Math.min(height - 1, y + close); k += 1) dil[k * width + x] = 1
      wall = dil.map((v, i) => (v ? 1 : cls[i]))
    }
    const outside = flood((c) => c !== 1, edge, wall)
    let slit = 0, spill = 0, fill = 0, dark = 0
    for (let i = 0; i < width * height; i += 1) {
      if (cls[i] === 1) dark += 1
      if (cls[i] === 3) { fill += 1; if (outside[i]) spill += 1 }
      if (cls[i] === 2 && !outside[i] && !(close && wall[i] === 1)) slit += 1
    }
    return { slit, spill, fill, dark }
  }, { data: png.toString('base64'), mode, close })
  const shotShape = async (name, clipBox, file, close = 0) => {
    const png = await page.screenshot({ clip: clipBox })
    if (shots && file) fs.writeFileSync(path.join(shots, `${file}.png`), png)
    return analyse(png, 'shape', close)
  }

  // ---------------------------------------------------------------- FILL
  if (part !== 'laser') {
  // The shapes are drawn with the pen, as a person would, at each zoom, then filled with a tap.
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 2, mobile: false })
  await sleep(1200)
  const blue = await page.evaluate(() => {
    const list = [...document.querySelectorAll('.lw-colors > button[aria-label^="Farbe"]')]
    const hit = list.find((b) => { const m = /^#([0-9a-f]{6})$/.exec((b.style.getPropertyValue('--ink-color') || '').trim().toLowerCase()); if (!m) return false; const v = parseInt(m[1], 16); return (v & 255) > (v >> 16) + 60 && (v & 255) > 150 })
    return hit ? hit.getAttribute('aria-label') : null
  })
  check('a blue pen colour exists for the fill', Boolean(blue), String(blue))
  // Outlines in screen px relative to a corner. Corners are sharp: the pen dwells there.
  const S = 200
  // A person closes a shape by going a little past the start. The first and last few pixels of a pen stroke are not drawn
  // at low zoom (seen on main as well: a stroke that starts in the apex of the triangle leaves it open at 48-61 %, so the triangle starts in the middle of its base), so the outline overlaps itself like a real one.
  const closed = (pts) => [...pts, pts[0], [pts[0][0] + (pts[1][0] - pts[0][0]) * 0.25, pts[0][1] + (pts[1][1] - pts[0][1]) * 0.25]]
  const arcPts = (cx, cy, r, a0, n = 8) => Array.from({ length: n + 1 }, (_, i) => [cx + r * Math.cos(a0 + i * Math.PI / 2 / n), cy + r * Math.sin(a0 + i * Math.PI / 2 / n)])
  const outlinesMain = [
    { name: 'triangle', at: [70, 120], seed: [0.5 * S, 0.7 * S], pts: closed([[0.5 * S, S], [0, S], [0.5 * S, 0], [S, S]]) },
    { name: 'star', at: [300, 120], seed: [0.5 * S, 0.52 * S], pts: closed(Array.from({ length: 10 }, (_, i) => { const a = -Math.PI / 2 + i * Math.PI / 5; const r = (i % 2 ? 0.2 : 0.5) * S; return [0.5 * S + r * Math.cos(a), 0.52 * S + r * Math.sin(a)] })) },
    { name: 'box', at: [70, 360], seed: [0.5 * S, 0.4 * S], pts: closed([...arcPts(0.85 * S, 0.15 * S, 0.15 * S, -Math.PI / 2), ...arcPts(0.85 * S, 0.65 * S, 0.15 * S, 0), ...arcPts(0.15 * S, 0.65 * S, 0.15 * S, Math.PI / 2), ...arcPts(0.15 * S, 0.15 * S, 0.15 * S, Math.PI)]) },
    { name: 'wedge', at: [300, 400], seed: [0.9 * S, 0.17 * S], pts: closed([[0, 0.15 * S], [1.1 * S, 0], [1.1 * S, 0.3 * S]]) },
  ]
  // The same triangle drawn from its apex (start and end meet in a sharp corner), and with a 3 px opening at the apex.
  const apexPts = [[0.5 * S, 0], [S, S], [0, S]]
  const outlinesVar = [
    { name: 'apex-triangle', at: [70, 120], seed: [0.5 * S, 0.7 * S], pts: closed(apexPts) },
    { name: 'apex-triangle-overshoot-free', at: [300, 120], seed: [0.5 * S, 0.7 * S], pts: [...apexPts, [0.5 * S, 0]] },
    { name: 'gap-triangle', at: [70, 360], seed: [0.5 * S, 0.7 * S], pts: [...apexPts, [0.5 * S - 3 * 0.45, 3 * 0.9]] },
  ]
  const densify = (pts, step = 4) => {
    const out = []
    for (let i = 0; i < pts.length - 1; i += 1) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1]
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step))
      for (let k = 0; k < n; k += 1) out.push({ x: ax + (bx - ax) * k / n, y: ay + (by - ay) * k / n })
    }
    out.push({ x: pts.at(-1)[0], y: pts.at(-1)[1] })
    return out
  }
  const fillRows = []
  const fillOn = () => page.evaluate(() => Boolean(document.querySelector('[data-ink-tool="fill"][aria-pressed="true"]')))
  const usePen = async () => {
    if (await fillOn()) { await page.locator('[data-ink-tool="fill"]').first().click(); await sleep(300) }
    const direct = page.locator('[data-ink-tool="pen"]')
    if (await direct.count()) await direct.first().click()
    await sleep(300)
  }
  for (const zoom of zoomList) {
    await zoomTo(zoom)
    for (const outlines of [outlinesMain, outlinesVar]) {
    const reached = await zoomNow()
    await page.evaluate(() => document.querySelector('.unified-paper')?.scrollIntoView({ block: 'start', inline: 'start' }))
    await sleep(400)
    const rect = await page.evaluate(() => { const r = document.querySelector('.unified-paper').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
    // At 100 % and more the sheet is tall: the outlines start below the note title (its letters would enclose light counters). Zoomed out they stay clear of the bottom edge instead.
    const origin = { x: Math.max(rect.x, 310) + 20, y: Math.max(rect.y, 140) + 20 + (reached >= 0.9 ? 100 : 0) }
    await usePen()
    await page.locator('.lw-colors > button[aria-label="Farbe #000000"]').first().click()
    for (const shape of outlines.filter((o) => !shapeFilter || shapeFilter.includes(o.name))) {
      const list = densify(shape.pts).map((q) => ({ x: origin.x + shape.at[0] + q.x, y: origin.y + shape.at[1] + q.y }))
      if (process.env.LASERFILL_PTRLOG) await page.evaluate(() => { window.__ptr = []; const rc = () => { const r = document.querySelector('.unified-paper').getBoundingClientRect(); const pl = document.querySelector('.paper-sheet-plane'); const sc = document.querySelector('.paper-view'); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), pl?.className.replace('paper-sheet-plane', '').trim(), pl?.style.cssText.slice(0, 90), sc?.scrollLeft, sc?.scrollTop, sc?.clientWidth, document.querySelector('.unified-paper')?.style.cssText.slice(0, 90)] }; let lastKey = ''; for (const t of ['pointerdown', 'pointermove', 'pointerup']) document.addEventListener(t, (e) => { if (!(e.buttons || t === 'pointerup')) return; const k = JSON.stringify(rc()); if (k !== lastKey) { window.__ptr.push([t[7], Math.round(performance.now()), Math.round(e.clientX), Math.round(e.clientY), ...rc()]); lastKey = k } }, true) })
      await hover(list[0]); await down(list[0])
      for (const q of list.slice(1)) await move(q)
      await up(list.at(-1))
      if (process.env.LASERFILL_PTRLOG) { const ptr = await page.evaluate(() => window.__ptr); for (const q of ptr.slice(0, 6)) console.log('PTR change', JSON.stringify(q)) }
      await sleep(250)
    }
    if (blue) await page.locator(`.lw-colors > button[aria-label="${blue}"]`).first().click()
    await page.evaluate(() => document.querySelector('.lw-drawing-board')?.focus())
    if (!await fillOn()) { await page.keyboard.press('f'); await sleep(300) }
    for (const shape of outlines.filter((o) => !shapeFilter || shapeFilter.includes(o.name))) {
      const seed = { x: origin.x + shape.at[0] + shape.seed[0], y: origin.y + shape.at[1] + shape.seed[1] }
      await tap(seed)
      await sleep(400)
      const xs = shape.pts.map((q) => q[0]), ys = shape.pts.map((q) => q[1])
      const clip = { x: origin.x + shape.at[0] + Math.min(...xs) - 14, y: origin.y + shape.at[1] + Math.min(...ys) - 14, width: Math.max(...xs) - Math.min(...xs) + 28, height: Math.max(...ys) - Math.min(...ys) + 28 }
      const measured = await shotShape(shape.name, clip, shots && (zoom === 1 || process.env.LASERFILL_SHOTZOOM) ? `fill-${shape.name}${zoom === 1 ? '' : '-z' + zoom}` : '', shape.name === 'gap-triangle' ? 5 : 0)
      fillRows.push({ shape: shape.name, zoom: Number(reached.toFixed(2)), ...measured })
    }
    if (shots) fs.writeFileSync(path.join(shots, `fill-page-zoom${Math.round(reached * 100)}.png`), await page.screenshot())
    // Back to the empty page: 8 steps (4 outlines, 4 fills).
    await page.evaluate(() => document.querySelector('.lw-drawing-board')?.focus())
    for (let n = 0; n < 2 * outlines.filter((o) => !shapeFilter || shapeFilter.includes(o.name)).length; n += 1) { await page.keyboard.press('Control+z'); await sleep(150) }
    }
  }
  for (const row of fillRows) console.log('FILL', JSON.stringify(row))
  check('all shapes were measured', fillRows.length === zoomList.length * [...outlinesMain, ...outlinesVar].filter((o) => !shapeFilter || shapeFilter.includes(o.name)).length, String(fillRows.length))
  const worstSlit = Math.max(0, ...fillRows.map((row) => row.slit / Math.max(1, row.fill + row.slit)))
  const worstSpill = Math.max(0, ...fillRows.map((row) => row.spill))
  console.log('FILL worst slit share', worstSlit.toFixed(4), 'worst spill px', worstSpill)
  check('no light slit between fill and border (worst share of the filled area)', worstSlit < 0.004, worstSlit.toFixed(4))
  check('no fill beyond the outer edge of the border', worstSpill < 12, String(worstSpill))
  check('every tap filled something', fillRows.every((row) => row.fill > 200), JSON.stringify(fillRows.filter((row) => row.fill <= 200)))
  await cdp.send('Emulation.clearDeviceMetricsOverride')
  await sleep(800)
  }

  // ---------------------------------------------------------------- LASER
  if (part !== 'fill') {
  const openLaser = async () => {
    if (await page.evaluate(() => Boolean(document.querySelector('[data-ink-tool="laser"][aria-pressed="true"]')))) return
    const direct = page.locator('[data-ink-tool="laser"]')
    if (await direct.count()) { await direct.first().click(); return }
    await page.locator('.lw-ink-more button').first().click()
    await page.getByRole('menuitem', { name: 'Laserpointer' }).first().click()
  }
  await openNote('Schwer')
  await openLaser()
  await sleep(600)
  await zoomTo(1)
  await page.evaluate(() => document.querySelector('.unified-paper')?.scrollIntoView({ block: 'start', inline: 'start' }))
  await sleep(400)
  const strokesBefore = savedStrokes().length
  const bytesBefore = noteBytes()
  const anchor = { x: 700, y: 800 }
  // Hover: a plain dot.
  await page.evaluate(() => { window.__outs = []; for (const type of ['pointerout', 'pointerleave']) document.addEventListener(type, (e) => window.__outs.push({ type, rel: e.relatedTarget === null, t: Math.round(performance.now()), x: e.clientX, y: e.clientY, tag: e.target?.className?.toString?.().slice(0, 30) }), true) })
  const dotState = () => page.evaluate(() => { const d = document.querySelector('.lw-laser-dot'); return d ? { opacity: getComputedStyle(d).opacity, transform: d.style.transform } : null })
  await hover({ x: anchor.x - 6, y: anchor.y - 6 })
  await sleep(150)
  await hover(anchor)
  console.log('LASER dot right after hover', JSON.stringify(await dotState()), 'over', await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.className?.toString?.().slice(0, 60), [anchor.x, anchor.y]))
  await sleep(400)
  console.log('LASER dot 400 ms later', JSON.stringify(await dotState()), 'outs', JSON.stringify(await page.evaluate(() => window.__outs.splice(0))))
  // The dot is read from the page, not from a screenshot: under Xvfb the real X pointer sits in the window centre and
  // moves the dot there whenever a screenshot takes the focus (seen: pointerout/leave with a null relatedTarget, then a move to the centre).
  const hoverDot = await page.evaluate(() => { const d = document.querySelector('.lw-laser-dot'); return d ? { opacity: getComputedStyle(d).opacity, shadow: getComputedStyle(d).boxShadow, at: d.style.transform } : null })
  check('hovering shows a dot of the laser colour', Boolean(hoverDot) && hoverDot.opacity === '1' && hoverDot.shadow.includes('255, 45, 45') && /translate3d\(7\d\dpx, 8\d\dpx/.test(hoverDot.at), JSON.stringify(hoverDot))
  const dotInfo = await page.evaluate(() => { const d = document.querySelector('.lw-laser-dot'); if (!d) return null; const r = d.getBoundingClientRect(); return { w: r.width, h: r.height } })
  if (dotInfo) check('the dot has a fixed small size', dotInfo.w >= 12 && dotInfo.w <= 20, JSON.stringify(dotInfo))
  // Idle frames: nothing runs while the pointer rests.
  const idle0 = await page.evaluate(() => window.__raf.calls)
  await sleep(1500)
  const idle1 = await page.evaluate(() => window.__raf.calls)
  console.log('LASER idle rAF calls in 1.5 s with the dot resting:', idle1 - idle0)
  check('no animation frames while the dot rests', idle1 - idle0 <= 2, String(idle1 - idle0))

  if (heldOnly) { await heldPenCase(); await stop(app, browser); profile.dispose(); process.exit(reporter.failed() ? 1 : 0) }
  // A long fast stroke: three loops around words, 900 samples sent as fast as CDP takes them.
  await page.evaluate(() => {
    window.__frames = []
    let last = performance.now()
    const tick = (t) => { window.__frames.push(t - last); last = t; if (window.__frameRun) requestAnimationFrame(tick) }
    window.__frameRun = true
    requestAnimationFrame(tick)
  })
  const center = { x: 700, y: 800 }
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

  // Draw, hold still for 1.6 s without lifting, go on: the line is still there (from its first sample) and keeps growing.
  // Geometry: 20 samples of 5 px = a 100 px line. The bright core is 4.2 px wide with a 1.5 px white highlight in the middle,
  // so the strictly red band is 2.7 px: about 270 red pixels for 100 px; the limit is 60 % of that, and the extent must reach
  // the whole 100 px, which is what shows a missing start.
  async function heldPenCase() {
    const a = { x: 600, y: 850 }
    const box = { x: 520, y: 800, width: 360, height: 160 }
    const layerRed = () => page.evaluate((b) => {
      const c = document.querySelector('.lw-laser-layer'); if (!c) return { n: 0, x0: 0, x1: 0 }
      const ratio = c.width / c.clientWidth
      const px = c.getContext('2d').getImageData(Math.round(b.x * ratio), Math.round(b.y * ratio), Math.round(b.width * ratio), Math.round(b.height * ratio)).data
      const w = Math.round(b.width * ratio)
      let n = 0, x0 = 1e9, x1 = -1
      for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 200 && px[i] > 200 && px[i + 1] < 120) { n += 1; const x = (i / 4) % w; if (x < x0) x0 = x; if (x > x1) x1 = x }
      return { n, x0: x0 / ratio, x1: x1 / ratio }
    }, box)
    await hover(a); await down(a)
    for (let k = 1; k <= 20; k += 1) await move({ x: a.x + k * 5, y: a.y })
    const fresh = await layerRed()
    await sleep(2400)
    const held = await layerRed()
    for (let k = 1; k <= 20; k += 1) await move({ x: a.x + 100 + k * 5, y: a.y + 20 })
    await sleep(100)
    const grown = await layerRed()
    await up({ x: a.x + 200, y: a.y + 20 })
    console.log('LASER held pen', JSON.stringify({ fresh, held, grown }))
    check('a held pen keeps its line while standing still for 2.4 s (red pixels, about 270 expected)', held.n >= 160, JSON.stringify(held))
    check('the held line still reaches from its first sample to its last (100 px)', held.x1 - held.x0 >= 95, `${held.x0}..${held.x1}`)
    check('and goes on drawing afterwards', grown.n > held.n * 1.5 && grown.x1 - grown.x0 >= 195, JSON.stringify(grown))
    await sleep(2800)
  }
  if (!heldOnly) await heldPenCase()
  // The dot leaves with the pointer.
  await hover({ x: 700, y: 400 })
  await sleep(200)
  await page.evaluate(() => document.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: null, pointerType: 'pen' })))
  await sleep(100)
  check('the dot is hidden when the pointer leaves', await page.evaluate(() => { const d = document.querySelector('.lw-laser-dot'); return !d || getComputedStyle(d).opacity === '0' }))
  await hover({ x: 700, y: 420 })

  // Never ink, never a change.
  await sleep(1500)
  check('the laser wrote no ink', savedStrokes().length === strokesBefore, `${savedStrokes().length} vs ${strokesBefore}`)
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
    const p2 = { x: 700, y: 930 }
    await hover(p2)
    await sleep(200)
    const color = await page.evaluate(() => getComputedStyle(document.querySelector('.lw-laser-dot')).boxShadow)
    check('the colour choice recolours the dot', /25, 214, 92/.test(color), color.slice(0, 80))
    if (shots) fs.writeFileSync(path.join(shots, `laser-${theme}-green.png`), await page.screenshot({ clip: { x: p2.x - 80, y: p2.y - 60, width: 160, height: 120 } }))
    await page.locator('.lw-colors[aria-label="Laserfarbe"] > button[aria-label="Laserfarbe Rot"]').first().click()
  } else console.log('LASER colour swatches: not present in this build')
  }
} finally {
  await stop(app, browser)
  profile.dispose()
}
process.exit(reporter.failed() ? 1 : 0)
