// Real Electron check for PDF rendering speed and sharpness (synthetic PDFs in a temp vault).
//
// Fixtures: a 40 page scan (one full-page grey image per page), a 40 page text-heavy lecture and a short
// text PDF with pen ink. For each it measures, in the running app:
//   first page   click on the file until page 1 shows a bitmap
//   scroll       long main-thread tasks and frame times while wheeling through the document
//   zoom         long tasks and frame times while pinching to the maximum zoom, and the time until sharp
//   sharp        every visible page has a bitmap of at least ~CSS width * DPR * zoom device pixels
//   memory       canvas backing-store pixels alive at the end (must stay bounded at max zoom)
// The default maximum zoom must be at least 800 %. Thresholds are deliberately loose (CI is slow); they catch
// a page render that blocks the main thread, a bitmap that stays blurry after zoom settles, or a runaway canvas.
// Needs `vite build` (dist/), xvfb-run, playwright-core. FANOTES_PDF_PERF_SHOTS=<dir> saves screenshots,
// FANOTES_PDF_PERF_JSON=<file> writes the numbers, FANOTES_PDF_PERF_DPR=2 runs at device scale 2.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`pdf-render-perf: skipped (${why})`); process.exit(0) }
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, dismissNotices, openFile } = flow
const shots = process.env.FANOTES_PDF_PERF_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const DPR = Number(process.env.FANOTES_PDF_PERF_DPR) || 1
const PAGES = 40
const MAX_ZOOM_PERCENT = 800
// Baseline runs on old builds: FANOTES_PDF_PERF_TOP=6 FANOTES_PDF_PERF_SET_MAX=600 pins the zoom range.
const TOP = Number(process.env.FANOTES_PDF_PERF_TOP) || 8
const SET_MAX = Number(process.env.FANOTES_PDF_PERF_SET_MAX) || 0

// Limits. Generous on purpose: they fail on a stalled main thread, not on a slow runner.
const LIMITS = {
  firstPageMs: 6000,
  scrollLongTaskMs: 400,
  zoomLongTaskMs: 500,
  sharpAfterZoomMs: 4000,
  sharpRatio: 0.85,
  /** Oversampling: a bitmap more than this many times the device pixels it needs is wasted memory. */
  overRatio: 2.2,
  canvasPixels: 150_000_000,
}

// ── Fixtures ────────────────────────────────────────────────────────────────
const assemble = (objects) => {
  const chunks = [Buffer.from('%PDF-1.4\n', 'latin1')]
  let length = chunks[0].length
  const offsets = []
  objects.forEach((body, index) => {
    offsets.push(length)
    const head = Buffer.from(`${index + 1} 0 obj\n`, 'latin1')
    const tail = Buffer.from('\nendobj\n', 'latin1')
    const data = Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1')
    chunks.push(head, data, tail)
    length += head.length + data.length + tail.length
  })
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`
  chunks.push(Buffer.from(xref, 'latin1'))
  return Buffer.concat(chunks)
}

/** Text-heavy lecture: 46 lines of body text plus a title on every page. */
const lecturePdf = (count) => {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, index) => `${4 + index * 2} 0 R`).join(' ')}] /Count ${count} >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  for (let index = 0; index < count; index += 1) {
    const lines = Array.from({ length: 46 }, (_, line) => `BT /F1 11 Tf 50 ${790 - line * 16} Td (Kapitel ${index + 1} Zeile ${line + 1}: Die Zellatmung wandelt Glucose und Sauerstoff in Energie um.) Tj ET`)
    const stream = `BT /F1 22 Tf 50 815 Td (Vorlesung ${index + 1}) Tj ET ${lines.join(' ')}`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`)
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
  }
  return assemble(objects)
}

/** Scan: one 1240x1754 grey image per page (150 dpi A4) with text-like bars and noise, Flate compressed. */
const scanPdf = (count) => {
  const width = 1240
  const height = 1754
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, index) => `${3 + index * 3} 0 R`).join(' ')}] /Count ${count} >>`]
  let seed = 12_345
  const random = () => { seed = (seed * 1_103_515_245 + 12_345) >>> 0; return seed / 4_294_967_296 }
  for (let index = 0; index < count; index += 1) {
    const raw = Buffer.alloc(width * height)
    for (let y = 0; y < height; y += 1) {
      const bar = y % 34 < 18 && y > 120 && y < height - 120
      for (let x = 0; x < width; x += 1) {
        const ink = bar && x > 110 && x < width - 110 && ((x + index * 7) % 23 < 14)
        raw[y * width + x] = ink ? 40 + Math.floor(random() * 30) : 236 + Math.floor(random() * 14)
      }
    }
    const packed = zlib.deflateSync(raw, { level: 6 })
    const content = `q 595 0 0 842 0 0 cm /Im0 Do Q`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 ${5 + index * 3} 0 R >> >> /Contents ${4 + index * 3} 0 R >>`)
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
    objects.push(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`, 'latin1'), packed, Buffer.from('\nendstream', 'latin1')]))
  }
  return assemble(objects)
}

const profile = createProfile('pdf-render-perf-', SET_MAX ? { viewZoomMax: SET_MAX } : {})
fs.writeFileSync(path.join(profile.vault, 'Scan.pdf'), scanPdf(PAGES))
fs.writeFileSync(path.join(profile.vault, 'Vorlesung.pdf'), lecturePdf(PAGES))
fs.writeFileSync(path.join(profile.vault, 'Tinte.pdf'), lecturePdf(12))

// ── In the page: frames, long tasks, bitmap census ──────────────────────────
const installRecorder = () => {
  if (window.__pdfPerf) return
  const state = { on: false, frames: [], tasks: [], clicks: [] }
  window.__pdfPerf = state
  window.addEventListener('pointerdown', () => { state.clicks.push(performance.now()) }, true)
  try {
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) if (state.on) state.tasks.push({ start: entry.startTime, ms: entry.duration }) }).observe({ type: 'longtask', buffered: false })
  } catch { /* long tasks are not reported */ }
  let last = performance.now()
  const tick = (now) => { if (state.on) state.frames.push(now - last); last = now; requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  // Sharpness of what is on screen: per visible page the best visible bitmap against the device pixels it needs.
  window.__pdfCensus = () => {
    const scroller = document.querySelector('.paper-view') || document.scrollingElement
    const view = scroller.getBoundingClientRect()
    const dpr = window.devicePixelRatio || 1
    const pages = []
    let total = 0
    for (const canvas of document.querySelectorAll('[data-pdf-page] canvas')) total += canvas.width * canvas.height
    for (const host of document.querySelectorAll('[data-pdf-page]')) {
      const rect = host.getBoundingClientRect()
      if (rect.bottom < view.top + 40 || rect.top > view.bottom - 40 || rect.right < view.left || rect.left > view.right) continue
      const visible = { left: Math.max(rect.left, view.left), right: Math.min(rect.right, view.right), top: Math.max(rect.top, view.top), bottom: Math.min(rect.bottom, view.bottom) }
      let best = 0
      let over = 0
      let coversView = false
      for (const canvas of host.querySelectorAll('canvas')) {
        if (!canvas.width || getComputedStyle(canvas).visibility === 'hidden' || canvas.closest('.lw-drawing-board')) continue
        const box = canvas.getBoundingClientRect()
        if (box.width < 4) continue
        const ratio = canvas.width / (box.width * dpr)
        const covers = box.left <= visible.left + 2 && box.right >= visible.right - 2 && box.top <= visible.top + 2 && box.bottom >= visible.bottom - 2
        if (covers && ratio > best) { best = ratio; coversView = true }
        over = Math.max(over, ratio)
      }
      pages.push({ page: Number(host.dataset.pdfPage), best: coversView ? best : 0, over })
    }
    return { pages, total, dpr, zoom: (() => { const sheet = document.querySelector('.unified-paper'); return sheet && sheet.offsetWidth ? sheet.getBoundingClientRect().width / sheet.offsetWidth : 1 })() }
  }
}

const percentile = (values, fraction) => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))]
}
const round = (value) => Math.round(value * 10) / 10

const app = launch(profile, [`--force-device-scale-factor=${DPR}`])
let browser
const report = {}
const failures = []
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  await sleep(1000)
  await dismissNotices(page)
  await page.evaluate(`(${installRecorder.toString()})()`)
  const cdp = await page.context().newCDPSession(page)
  const censusNow = () => page.evaluate(() => window.__pdfCensus())

  const shot = (name) => (shots ? page.screenshot({ path: path.join(shots, name) }) : null)
  const startWatch = () => page.evaluate(() => { const state = window.__pdfPerf; state.frames = []; state.tasks = []; state.on = true })
  const stopWatch = async () => {
    const data = await page.evaluate(() => { const state = window.__pdfPerf; state.on = false; return { frames: state.frames, tasks: state.tasks } })
    return {
      frames: data.frames.length,
      p50: round(percentile(data.frames, 0.5)),
      p95: round(percentile(data.frames, 0.95)),
      max: Math.round(Math.max(0, ...data.frames)),
      tasks: data.tasks.length,
      taskMax: Math.round(Math.max(0, ...data.tasks.map((task) => task.ms))),
      taskTotal: Math.round(data.tasks.reduce((sum, task) => sum + task.ms, 0)),
    }
  }
  const scrollerBox = async () => page.evaluate(() => { const box = (document.querySelector('.paper-view') || document.body).getBoundingClientRect(); return { left: box.left, top: box.top, width: box.width, height: box.height } })
  const wheel = async (x, y, deltaY, modifiers = 0) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY, modifiers })
  const zoomNow = async () => (await censusNow()).zoom

  const sharpNow = async () => {
    const census = await censusNow()
    const worst = Math.min(...census.pages.map((entry) => entry.best), Infinity)
    return { ...census, worst: census.pages.length ? worst : 0 }
  }
  /** Time until every visible page is sharp (or the cap). */
  const untilSharp = async (since, cap = 15_000) => {
    const started = Date.now()
    while (Date.now() - started < cap) {
      const now = await sharpNow()
      if (now.worst >= LIMITS.sharpRatio) return { ms: Date.now() - since, ...now }
      await sleep(60)
    }
    return { ms: Date.now() - since, ...(await sharpNow()) }
  }

  const measureNote = async (name, file, { ink = false } = {}) => {
    const result = { name }
    // First page: from the click on the tree row to the first bitmap of page 1.
    await page.evaluate(() => { window.__pdfPerf.clicks = [] })
    const opened = Date.now()
    await openFile(page, file)
    const firstAt = await page.waitForFunction(() => {
      const canvases = [...document.querySelectorAll('[data-pdf-page="1"] canvas')].filter((canvas) => canvas.width > 0 && getComputedStyle(canvas).visibility !== 'hidden')
      return canvases.length ? performance.now() : false
    }, null, { timeout: 60_000, polling: 'raf' }).then((handle) => handle.jsonValue())
    const clickAt = await page.evaluate(() => window.__pdfPerf.clicks.at(-1) ?? 0)
    result.firstPageMs = Math.round(firstAt - clickAt)
    result.wallMs = Date.now() - opened
    await sleep(1500)
    result.pixelsAtOpen = (await censusNow()).total
    const box = await scrollerBox()
    const cx = Math.round(box.left + box.width * 0.5)
    const cy = Math.round(box.top + box.height * 0.5)
    await page.mouse.move(cx, cy)
    await shot(`${name}-1-open.png`)

    if (ink) {
      const pen = page.locator('button[aria-label="Stift"], button[aria-label="Mit Stift schreiben"]').first()
      await pen.click({ timeout: 10_000 }).catch(() => {})
      await page.waitForSelector('.lw-draw-toolbar.is-visible', { timeout: 20_000 }).catch(() => {})
      await sleep(600)
      const sheet = await page.evaluate(() => { const rect = document.querySelector('[data-pdf-page="1"]').getBoundingClientRect(); return { x: rect.x, y: rect.y, w: rect.width, h: rect.height } })
      for (let index = 0; index < 18; index += 1) {
        const y = sheet.y + Math.min(sheet.h - 20, 60 + index * 26)
        await page.mouse.move(sheet.x + sheet.w * 0.15, y)
        await page.mouse.down()
        for (let step = 1; step <= 12; step += 1) await page.mouse.move(sheet.x + sheet.w * (0.15 + step * 0.05), y + Math.sin(step + index) * 7)
        await page.mouse.up()
      }
      await sleep(800)
      result.inkCanvasCount = await page.locator('.lw-drawing-board canvas').count()
      // Back to the keyboard: the wheel scrolls and pinches the sheet, with the ink painted on the pages.
      await page.locator('button[aria-label="Tastatur"], button[aria-label="Zur Tastatur wechseln"]').first().click({ timeout: 10_000 })
      await sleep(900)
      await shot(`${name}-2-ink.png`)
    }

    // Scroll: wheel through the document.
    const sharpAtRest = await untilSharp(Date.now())
    result.sharpAtOpen = round(sharpAtRest.worst)
    await startWatch()
    for (let step = 0; step < 45; step += 1) { await wheel(cx, cy, 120); await sleep(16) }
    await sleep(300)
    result.scroll = await stopWatch()
    await shot(`${name}-2b-scrolled.png`)
    const scrolled = await untilSharp(Date.now())
    result.sharpAfterScrollMs = scrolled.ms
    result.sharpAfterScroll = round(scrolled.worst)

    // Zoom: pinch in to the maximum and back out, then in again to a mid level; time until sharp at each stop.
    const pinchTo = async (target, steps = 30) => {
      const from = await zoomNow()
      const delta = (-100 * Math.log(target / from)) / steps
      for (let step = 0; step < steps; step += 1) { await wheel(cx, cy, delta + 0.013, 2); await sleep(16) }
    }
    result.zoom = {}
    for (const [label, target] of [['to200', 2], ['toTop', TOP], ['to400', 4], ['to100', 1]]) {
      await startWatch()
      const begin = Date.now()
      await pinchTo(target)
      const lastInput = Date.now()
      const sharp = await untilSharp(lastInput)
      const stats = await stopWatch()
      const reached = await zoomNow()
      result.zoom[label] = { target, reached: round(reached), sharpMs: sharp.ms, sharpRatio: round(sharp.worst), gestureMs: lastInput - begin, canvasPixels: sharp.total, ...stats }
      await sleep(1500)
      const settled = await censusNow()
      result.zoom[label].settledPixels = settled.total
      result.zoom[label].settledOver = round(Math.max(0, ...settled.pages.map((entry) => entry.over)))
      if (label === 'toTop') await shot(`${name}-3-zoomTop.png`)
    }
    return result
  }

  const runs = [
    ['scan', 'Scan', {}],
    ['lecture', 'Vorlesung', {}],
    ['ink', 'Tinte', { ink: true }],
  ]
  report.notes = []
  for (const [name, file, options] of runs) {
    if (process.env.FANOTES_PDF_PERF_ONLY && process.env.FANOTES_PDF_PERF_ONLY !== name) continue
    const result = await measureNote(name, file, options)
    report.notes.push(result)
    console.log(JSON.stringify(result))
    assert.ok(result.firstPageMs < LIMITS.firstPageMs, `${name}: first page ${result.firstPageMs} ms (limit ${LIMITS.firstPageMs})`)
    assert.ok(result.scroll.taskMax < LIMITS.scrollLongTaskMs, `${name}: a scroll task blocked the main thread for ${result.scroll.taskMax} ms`)
    assert.ok(result.sharpAfterScroll >= LIMITS.sharpRatio, `${name}: pages are not sharp after scrolling (${result.sharpAfterScroll})`)
    for (const [label, zoom] of Object.entries(result.zoom)) {
      assert.ok(zoom.taskMax < LIMITS.zoomLongTaskMs, `${name} ${label}: a zoom task blocked the main thread for ${zoom.taskMax} ms`)
      assert.ok(zoom.sharpRatio >= LIMITS.sharpRatio, `${name} ${label}: bitmap ${zoom.sharpRatio} of the device pixels after settling (needs ${LIMITS.sharpRatio})`)
      assert.ok(zoom.sharpMs < LIMITS.sharpAfterZoomMs, `${name} ${label}: ${zoom.sharpMs} ms until sharp (limit ${LIMITS.sharpAfterZoomMs})`)
      assert.ok(zoom.settledOver <= LIMITS.overRatio, `${name} ${label}: a bitmap stays ${zoom.settledOver}x oversampled after settling (limit ${LIMITS.overRatio}x)`)
      assert.ok(zoom.canvasPixels < LIMITS.canvasPixels, `${name} ${label}: ${zoom.canvasPixels} canvas pixels alive (limit ${LIMITS.canvasPixels})`)
    }
    assert.ok(result.zoom.toTop.reached >= TOP - 0.5, `${name}: the zoom stopped at ${result.zoom.toTop.reached}x instead of ${TOP}x`)
  }
  assert.equal(errors.length, 0, `page errors: ${errors.join(' | ').slice(0, 300)}`)
  if (process.env.FANOTES_PDF_PERF_JSON) fs.writeFileSync(process.env.FANOTES_PDF_PERF_JSON, `${JSON.stringify(report, null, 2)}\n`)
  console.log('PASS pdf render perf')
} catch (error) {
  failures.push(error)
  if (process.env.FANOTES_PDF_PERF_JSON) fs.writeFileSync(process.env.FANOTES_PDF_PERF_JSON, `${JSON.stringify(report, null, 2)}\n`)
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await stop(app, browser)
  profile.dispose()
}
