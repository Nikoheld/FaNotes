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
// FANOTES_PDF_PERF_JSON=<file> writes the numbers, FANOTES_PDF_PERF_SUITES="2:scanjpeg,vector;1.5:scan" picks device scale and cases.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`pdf-render-perf: skipped (${why})`); process.exit(77) }
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, dismissNotices, openFile } = flow
const shots = process.env.FANOTES_PDF_PERF_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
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
  flingLongTaskMs: 600,
  lingerMs: 1200,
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

/** A worksheet scan: one real JPEG per page (colour camera photos, 2-4 MP), a copy per page so nothing is shared. */
const jpegPdf = (jpegs, count) => {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, index) => `${3 + index * 3} 0 R`).join(' ')}] /Count ${count} >>`]
  for (let index = 0; index < count; index += 1) {
    const { data, width, height } = jpegs[index % jpegs.length]
    const content = 'q 595 0 0 842 0 0 cm /Im0 Do Q'
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 ${5 + index * 3} 0 R >> >> /Contents ${4 + index * 3} 0 R >>`)
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
    objects.push(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${data.length} >>\nstream\n`, 'latin1'), Buffer.from(data), Buffer.from('\nendstream', 'latin1')]))
  }
  return assemble(objects)
}

/** Vector-heavy lecture: many curves and fills with three font families on every page. */
const vectorPdf = (count) => {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, index) => `${6 + index * 2} 0 R`).join(' ')}] /Count ${count} >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>']
  let seed = 777
  const random = () => { seed = (seed * 1_103_515_245 + 12_345) >>> 0; return seed / 4_294_967_296 }
  for (let index = 0; index < count; index += 1) {
    const ops = []
    for (let path = 0; path < 700; path += 1) {
      const x = 30 + random() * 530
      const y = 40 + random() * 760
      ops.push(`${(random()).toFixed(2)} ${(random()).toFixed(2)} ${(random()).toFixed(2)} ${path % 3 ? 'rg' : 'RG'} ${x.toFixed(1)} ${y.toFixed(1)} m ${(x + 30).toFixed(1)} ${(y + 40 * random()).toFixed(1)} ${(x + 60 * random()).toFixed(1)} ${(y - 30).toFixed(1)} ${(x + 20).toFixed(1)} ${(y + 10).toFixed(1)} c ${(x - 20).toFixed(1)} ${(y + 25).toFixed(1)} l ${path % 3 ? 'f' : 'S'}`)
    }
    for (let line = 0; line < 24; line += 1) ops.push(`0 g BT /F${1 + (line % 3)} 10 Tf 40 ${800 - line * 30} Td (Formel ${index + 1}.${line + 1}: Integral der Funktion und ihre Ableitung) Tj ET`)
    const stream = ops.join('\n')
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${7 + index * 2} 0 R >>`)
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
  }
  return assemble(objects)
}

/** Real JPEG streams of camera-like pages (noise, gradient, text lines), made with pdf.js's optional canvas package. */
const makeJpegs = async (sizes) => {
  let canvasModule
  try { canvasModule = await import('@napi-rs/canvas') } catch { return null }
  return sizes.map(([width, height], index) => {
    const canvas = canvasModule.createCanvas(width, height)
    const context = canvas.getContext('2d')
    const gradient = context.createLinearGradient(0, 0, width, height)
    gradient.addColorStop(0, '#f4f1e8')
    gradient.addColorStop(1, '#d9d5c9')
    context.fillStyle = gradient
    context.fillRect(0, 0, width, height)
    context.fillStyle = 'rgba(40,40,40,0.9)'
    context.font = `${Math.round(width / 38)}px sans-serif`
    for (let line = 0; line < 38; line += 1) context.fillText(`Arbeitsblatt ${index + 1}: Aufgabe ${line + 1}) Berechne die Flaeche und notiere den Weg.`, width * 0.08, height * 0.07 + line * (height * 0.023))
    let seed = 99 + index
    const noise = context.getImageData(0, 0, width, height)
    for (let at = 0; at < noise.data.length; at += 4) {
      seed = (seed * 1_103_515_245 + 12_345) >>> 0
      const grain = ((seed >>> 16) & 31) - 16
      noise.data[at] = Math.max(0, Math.min(255, noise.data[at] + grain))
      noise.data[at + 1] = Math.max(0, Math.min(255, noise.data[at + 1] + grain))
      noise.data[at + 2] = Math.max(0, Math.min(255, noise.data[at + 2] + grain))
    }
    context.putImageData(noise, 0, 0)
    return { width, height, data: canvas.toBuffer('image/jpeg', 85) }
  })
}

// ── In the page: frames, long tasks, bitmap census, blank/soft time per page ──
const installRecorder = () => {
  if (window.__pdfPerf) return
  const state = { on: false, frames: [], tasks: [], clicks: [], blank: {}, soft: {}, seen: {} }
  window.__pdfPerf = state
  window.addEventListener('pointerdown', () => { state.clicks.push(performance.now()) }, true)
  try {
    new PerformanceObserver((list) => { for (const entry of list.getEntries()) if (state.on) state.tasks.push({ start: entry.startTime, ms: entry.duration }) }).observe({ type: 'longtask', buffered: false })
  } catch { /* long tasks are not reported */ }
  const scrollerBox = () => (document.querySelector('.paper-view') || document.scrollingElement).getBoundingClientRect()
  /** Per mounted page that is at least 40 px on screen: the best bitmap (0 = none) and the largest bitmap ratio. */
  const pagesOnScreen = () => {
    const view = scrollerBox()
    const dpr = window.devicePixelRatio || 1
    const out = []
    for (const host of document.querySelectorAll('[data-pdf-page]')) {
      const rect = host.getBoundingClientRect()
      if (rect.bottom < view.top + 40 || rect.top > view.bottom - 40 || rect.right < view.left || rect.left > view.right) continue
      const visible = { left: Math.max(rect.left, view.left), right: Math.min(rect.right, view.right), top: Math.max(rect.top, view.top), bottom: Math.min(rect.bottom, view.bottom) }
      let best = 0
      let over = 0
      let any = false
      for (const canvas of host.querySelectorAll('canvas')) {
        if (!canvas.width || getComputedStyle(canvas).visibility === 'hidden' || canvas.closest('.lw-drawing-board')) continue
        const box = canvas.getBoundingClientRect()
        if (box.width < 4) continue
        any = true
        const ratio = canvas.width / (box.width * dpr)
        const covers = box.left <= visible.left + 2 && box.right >= visible.right - 2 && box.top <= visible.top + 2 && box.bottom >= visible.bottom - 2
        if (covers && ratio > best) best = ratio
        over = Math.max(over, ratio)
      }
      out.push({ page: Number(host.dataset.pdfPage), best, over, any })
    }
    return out
  }
  let last = performance.now()
  const tick = (now) => {
    if (state.on) {
      const dt = now - last
      state.frames.push(dt)
      for (const entry of pagesOnScreen()) {
        state.seen[entry.page] = true
        if (!entry.any) state.blank[entry.page] = (state.blank[entry.page] || 0) + dt
        else if (entry.best < 0.5) state.soft[entry.page] = (state.soft[entry.page] || 0) + dt
      }
    }
    last = now
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  window.__pdfCensus = () => {
    let total = 0
    for (const canvas of document.querySelectorAll('[data-pdf-page] canvas')) total += canvas.width * canvas.height
    const sheet = document.querySelector('.unified-paper')
    const viewRect = scrollerBox()
    const hostRects = [...document.querySelectorAll('[data-pdf-page]')].slice(0, 3).map((host) => { const rect = host.getBoundingClientRect(); return [host.dataset.pdfPage, Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)] })
    let oversampled = 0
    for (const canvas of document.querySelectorAll('[data-pdf-page] canvas')) {
      if (!canvas.width || canvas.closest('.lw-drawing-board')) continue
      const box = canvas.getBoundingClientRect()
      if (box.width >= 4) oversampled = Math.max(oversampled, canvas.width / (box.width * (window.devicePixelRatio || 1)))
    }
    return { oversampled, mounted: document.querySelectorAll('.pdf-note-page.is-visible').length, mountedList: [...document.querySelectorAll('.pdf-note-page.is-visible')].map((host) => { const rect = host.getBoundingClientRect(); return [host.dataset.pdfPage, Math.round(rect.top - viewRect.top), Math.round(rect.bottom - viewRect.top)] }), debug: { view: [viewRect.left, viewRect.top, viewRect.width, viewRect.height].map(Math.round), hostRects, hosts: document.querySelectorAll('[data-pdf-page]').length, scrollTop: (document.querySelector('.paper-view') || {}).scrollTop }, pages: pagesOnScreen(), total, dpr: window.devicePixelRatio || 1, zoom: sheet && sheet.offsetWidth ? sheet.getBoundingClientRect().width / sheet.offsetWidth : 1 }
  }
}

const percentile = (values, fraction) => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))]
}
const round = (value) => Math.round(value * 10) / 10

// ── Process metrics: Linux only (Pss and CPU ticks of the app's process tree) ──
const processTree = (rootPid) => {
  const children = new Map()
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/u.test(entry)) continue
    try {
      const stat = fs.readFileSync(`/proc/${entry}/stat`, 'utf8')
      const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
      if (!children.has(parent)) children.set(parent, [])
      children.get(parent).push(Number(entry))
    } catch { /* process ended */ }
  }
  const out = []
  const walk = (pid) => { out.push(pid); for (const child of children.get(pid) ?? []) walk(child) }
  walk(rootPid)
  return out
}
const processMetrics = (rootPid) => {
  let pssKb = 0
  let ticks = 0
  for (const pid of processTree(rootPid)) {
    try {
      const rollup = fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8').match(/^Pss:\s+(\d+)/mu)
      if (rollup) pssKb += Number(rollup[1])
    } catch { /* no access */ }
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      ticks += Number(fields[11]) + Number(fields[12])
    } catch { /* process ended */ }
  }
  return { pssMb: Math.round(pssKb / 1024), ticks }
}

const CASES = {
  scan: { file: 'Scan', build: () => scanPdf(PAGES) },
  lecture: { file: 'Vorlesung', build: () => lecturePdf(PAGES) },
  ink: { file: 'Tinte', build: () => lecturePdf(12), ink: 6 },
  scanjpeg: { file: 'Arbeitsblaetter', jpeg: true, pages: 40 },
  vector: { file: 'Vektor', build: () => vectorPdf(40) },
  textbook: { file: 'Lehrbuch', build: () => lecturePdf(220) },
  inkheavy: { file: 'Tintenreich', build: () => lecturePdf(12), ink: 120 },
}

const runSuite = async (dpr, requested) => {
  let names = requested
  const profile = createProfile('pdf-render-perf-', SET_MAX ? { viewZoomMax: SET_MAX } : {})
  for (const name of names) {
    const entry = CASES[name]
    if (entry.build) fs.writeFileSync(path.join(profile.vault, `${entry.file}.pdf`), entry.build())
    if (entry.jpeg) {
      const jpegs = await makeJpegs([[1654, 2339], [1240, 1754], [1500, 2000], [1800, 2400]])
      if (!jpegs) { console.log('pdf-render-perf: JPEG scan case skipped (no @napi-rs/canvas)'); names = names.filter((other) => other !== name); continue }
      fs.writeFileSync(path.join(profile.vault, `${entry.file}.pdf`), jpegPdf(jpegs, entry.pages))
    }
  }
  const app = launch(profile, [`--force-device-scale-factor=${dpr}`])
  let browser
  const results = []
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

    // The app warms up its helper windows (handwriting model, indexing) for a while after launch; PDF idle
    // CPU is measured once that has calmed down (at most 40 s).
    let quietSince = Date.now()
    for (let waited = 0; waited < (process.env.FANOTES_PDF_PERF_BUSY ? 0 : 40_000); waited += 2000) {
      const before = processMetrics(app.child.pid).ticks
      await sleep(2000)
      if ((processMetrics(app.child.pid).ticks - before) / 100 / 2 < 0.4) { quietSince = Date.now(); break }
    }
    const startWatch = () => page.evaluate(() => { const state = window.__pdfPerf; state.frames = []; state.tasks = []; state.blank = {}; state.soft = {}; state.seen = {}; state.on = true })
    const stopWatch = async () => {
      const data = await page.evaluate(() => { const state = window.__pdfPerf; state.on = false; return { frames: state.frames, tasks: state.tasks, blank: state.blank, soft: state.soft, seen: state.seen } })
      const blank = Object.values(data.blank)
      const soft = Object.values(data.soft)
      return {
        frames: data.frames.length,
        p50: round(percentile(data.frames, 0.5)),
        p95: round(percentile(data.frames, 0.95)),
        max: Math.round(Math.max(0, ...data.frames)),
        tasks: data.tasks.length,
        taskMax: Math.round(Math.max(0, ...data.tasks.map((task) => task.ms))),
        taskTotal: Math.round(data.tasks.reduce((sum, task) => sum + task.ms, 0)),
        pagesSeen: Object.keys(data.seen).length,
        blankPages: blank.length,
        blankMaxMs: Math.round(Math.max(0, ...blank)),
        blankTotalMs: Math.round(blank.reduce((sum, value) => sum + value, 0)),
        softPages: soft.length,
        softMaxMs: Math.round(Math.max(0, ...soft)),
      }
    }
    const scrollerBox = () => page.evaluate(() => { const box = (document.querySelector('.paper-view') || document.body).getBoundingClientRect(); return { left: box.left, top: box.top, width: box.width, height: box.height } })
    const wheel = (x, y, deltaY, modifiers = 0) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY, modifiers })
    const zoomNow = async () => (await censusNow()).zoom
    const sharpNow = async () => {
      const census = await censusNow()
      const worst = census.pages.length ? Math.min(...census.pages.map((entry) => entry.best)) : 0
      return { ...census, worst }
    }
    /** Time until every visible page is sharp (or the cap). */
    const untilSharp = async (since, cap = 15_000) => {
      const started = Date.now()
      while (Date.now() - started < cap) {
        const now = await sharpNow()
        if (now.worst >= LIMITS.sharpRatio) return { ms: Date.now() - since, ...now }
        await sleep(40)
      }
      return { ms: Date.now() - since, ...(await sharpNow()) }
    }
    /** Time until no bitmap on any mounted page is more than 1.3x the device pixels it is shown at. */
    const untilNotOversampled = async (since, cap = 8000) => {
      const started = Date.now()
      while (Date.now() - started < cap) {
        if ((await censusNow()).oversampled <= 1.3) return Date.now() - since
        await sleep(40)
      }
      return Date.now() - since
    }

    for (const name of names) {
      const entry = CASES[name]
      const result = { name, dpr }
      await page.evaluate(() => { window.__pdfPerf.clicks = [] })
      const opened = Date.now()
      await openFile(page, entry.file)
      const times = await page.waitForFunction(() => {
        const census = window.__pdfCensus()
        const first = census.pages.find((item) => item.page === 1)
        if (!first || !first.any) return false
        return { bitmap: performance.now(), sharp: first.best >= 0.85 ? performance.now() : null }
      }, null, { timeout: 60_000, polling: 'raf' }).then((handle) => handle.jsonValue())
      const clickAt = await page.evaluate(() => window.__pdfPerf.clicks.at(-1) ?? 0)
      result.firstPageMs = Math.round(times.bitmap - clickAt)
      const sharp = await page.waitForFunction(() => { const first = window.__pdfCensus().pages.find((item) => item.page === 1); return first && first.best >= 0.85 ? performance.now() : false }, null, { timeout: 60_000, polling: 'raf' }).then((handle) => handle.jsonValue())
      result.firstSharpMs = Math.round(sharp - clickAt)
      result.wallMs = Date.now() - opened
      await sleep(1500)
      result.pixelsAtOpen = (await censusNow()).total
      const box = await scrollerBox()
      const cx = Math.round(box.left + box.width * 0.5)
      const cy = Math.round(box.top + box.height * 0.5)
      await page.mouse.move(cx, cy)
      await shot(`${name}-dpr${dpr}-1-open.png`)

      if (entry.ink) {
        const pen = page.locator('button[aria-label="Stift"], button[aria-label="Mit Stift schreiben"]').first()
        await pen.click({ timeout: 10_000 }).catch(() => {})
        await page.waitForSelector('.lw-draw-toolbar.is-visible', { timeout: 20_000 }).catch(() => {})
        await sleep(600)
        const sheet = await page.evaluate(() => { const rect = document.querySelector('[data-pdf-page="1"]').getBoundingClientRect(); return { x: rect.x, y: rect.y, w: rect.width, h: rect.height } })
        for (let index = 0; index < entry.ink; index += 1) {
          const y = sheet.y + Math.min(sheet.h - 20, 40 + (index % 40) * 14 + Math.floor(index / 40) * 4)
          await page.mouse.move(sheet.x + sheet.w * 0.1, y)
          await page.mouse.down()
          for (let step = 1; step <= 14; step += 1) await page.mouse.move(sheet.x + sheet.w * (0.1 + step * 0.05), y + Math.sin(step + index) * 6)
          await page.mouse.up()
        }
        await sleep(1000)
        result.inkCanvasCount = await page.locator('.lw-drawing-board canvas').count()
        // Back to the keyboard: the wheel scrolls and pinches the sheet, with the ink painted on the pages.
        await page.locator('button[aria-label="Tastatur"], button[aria-label="Zur Tastatur wechseln"]').first().click({ timeout: 10_000 })
        await sleep(900)
        await shot(`${name}-dpr${dpr}-2-ink.png`)
      }

      // Idle: CPU of the whole process tree over 4 s on the open PDF, and its memory.
      const idleFrom = processMetrics(app.child.pid)
      await sleep(4000)
      const idleTo = processMetrics(app.child.pid)
      result.idleCpuPercent = round(((idleTo.ticks - idleFrom.ticks) / 100 / 4) * 100)
      result.pssMbAtOpen = idleTo.pssMb
      // Background work that follows the open (text recognition of a scan): how long it keeps the CPU busy.
      if (result.idleCpuPercent > 30 && process.env.FANOTES_PDF_PERF_BUSY) {
        const busyFrom = Date.now()
        let last = processMetrics(app.child.pid).ticks
        while (Date.now() - busyFrom < 150_000) {
          await sleep(4000)
          const now = processMetrics(app.child.pid).ticks
          const percent = ((now - last) / 100 / 4) * 100
          last = now
          if (percent < 30) break
        }
        result.busyMs = Date.now() - busyFrom
      }
      let pssPeak = idleTo.pssMb

      // The sheet opens scrolled past the pad above it; every later reset goes back to that spot.
      const homeTop = await page.evaluate(() => document.querySelector('.paper-view').scrollTop)
      const goHome = (top) => page.evaluate((value) => { document.querySelector('.paper-view').scrollTop = value }, top)

      // Scroll: wheel through the document.
      await startWatch()
      for (let step = 0; step < 45; step += 1) { await wheel(cx, cy, 120); await sleep(16) }
      await sleep(300)
      result.scroll = await stopWatch()
      const scrolled = await untilSharp(Date.now())
      result.sharpAfterScrollMs = scrolled.ms
      result.sharpAfterScroll = round(scrolled.worst)
      pssPeak = Math.max(pssPeak, processMetrics(app.child.pid).pssMb)

      // Fling: a hard flick through ~50 pages (or the document), then time until the landing pages are sharp.
      await goHome(homeTop)
      await sleep(1200)
      await startWatch()
      const flingStart = Date.now()
      const flingSteps = Math.min(110, Math.max(6, (await page.evaluate(() => document.querySelectorAll('[data-pdf-page]').length)) - 4))
      for (let step = 0; step < flingSteps; step += 1) { await wheel(cx, cy, 900); await sleep(8) }
      const flingMs = Date.now() - flingStart
      result.fling = { flingMs, ...(await stopWatch()) }
      const landed = await untilSharp(Date.now())
      result.fling.sharpAfterMs = landed.ms
      result.fling.sharpRatio = round(landed.worst)
      pssPeak = Math.max(pssPeak, processMetrics(app.child.pid).pssMb)
      await shot(`${name}-dpr${dpr}-3-fling.png`)
      await goHome(homeTop)
      await sleep(1500)

      // Zoom: pinch in and out; time until sharp at each stop, and how long oversized bitmaps linger after zooming out.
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
        const sharpStop = await untilSharp(lastInput)
        const stats = await stopWatch()
        const reached = await zoomNow()
        const zoomEntry = { target, reached: round(reached), sharpMs: sharpStop.ms, sharpRatio: round(sharpStop.worst), gestureMs: lastInput - begin, canvasPixels: sharpStop.total, ...stats, ...(sharpStop.worst < LIMITS.sharpRatio ? { debug: sharpStop.debug, unsharpPages: sharpStop.pages.filter((item) => item.best < LIMITS.sharpRatio) } : {}) }
        result.zoom[label] = zoomEntry
        if (label === 'to400' || label === 'to100') zoomEntry.lingerMs = await untilNotOversampled(lastInput)
        pssPeak = Math.max(pssPeak, processMetrics(app.child.pid).pssMb)
        await sleep(1500)
        const settled = await censusNow()
        zoomEntry.settledPixels = settled.total
        zoomEntry.mounted = settled.mounted
        zoomEntry.mountedList = settled.mountedList
        zoomEntry.settledOver = round(Math.max(0, ...settled.pages.map((item) => item.over)))
        if (label === 'toTop') await shot(`${name}-dpr${dpr}-4-zoomTop.png`)
      }
      result.pssMbPeak = pssPeak
      results.push(result)
      console.log(JSON.stringify(result))
    }
    assert.equal(errors.length, 0, `page errors: ${errors.join(' | ').slice(0, 300)}`)
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
  return results
}

const failures = []
const check = (condition, message) => { if (!condition) failures.push(message) }
const verify = (result) => {
  const { name, dpr } = result
  const tag = `${name}@${dpr}x`
  check(result.firstPageMs < LIMITS.firstPageMs, `${tag}: first page ${result.firstPageMs} ms (limit ${LIMITS.firstPageMs})`)
  check(result.firstSharpMs < LIMITS.firstPageMs, `${tag}: first sharp page ${result.firstSharpMs} ms (limit ${LIMITS.firstPageMs})`)
  check(result.scroll.taskMax < LIMITS.scrollLongTaskMs, `${tag}: a scroll task blocked the main thread for ${result.scroll.taskMax} ms`)
  check(result.sharpAfterScroll >= LIMITS.sharpRatio, `${tag}: pages are not sharp after scrolling (${result.sharpAfterScroll})`)
  check(result.fling.taskMax < LIMITS.flingLongTaskMs, `${tag}: a fling task blocked the main thread for ${result.fling.taskMax} ms`)
  check(result.fling.sharpRatio >= LIMITS.sharpRatio, `${tag}: pages are not sharp after a fling (${result.fling.sharpRatio})`)
  check(result.fling.sharpAfterMs < LIMITS.sharpAfterZoomMs, `${tag}: ${result.fling.sharpAfterMs} ms until sharp after a fling`)
  for (const [label, zoom] of Object.entries(result.zoom)) {
    check(zoom.taskMax < LIMITS.zoomLongTaskMs, `${tag} ${label}: a zoom task blocked the main thread for ${zoom.taskMax} ms`)
    check(zoom.sharpRatio >= LIMITS.sharpRatio, `${tag} ${label}: bitmap ${zoom.sharpRatio} of the device pixels after settling (needs ${LIMITS.sharpRatio})`)
    check(zoom.sharpMs < LIMITS.sharpAfterZoomMs, `${tag} ${label}: ${zoom.sharpMs} ms until sharp (limit ${LIMITS.sharpAfterZoomMs})`)
    check(zoom.settledOver <= LIMITS.overRatio, `${tag} ${label}: a bitmap stays ${zoom.settledOver}x oversampled after settling (limit ${LIMITS.overRatio}x)`)
    check(zoom.canvasPixels < LIMITS.canvasPixels, `${tag} ${label}: ${zoom.canvasPixels} canvas pixels alive (limit ${LIMITS.canvasPixels})`)
  }
  check(result.zoom.toTop.reached >= TOP - 0.5, `${tag}: the zoom stopped at ${result.zoom.toTop.reached}x instead of ${TOP}x`)
  check(result.zoom.to100.lingerMs < LIMITS.lingerMs, `${tag}: bitmaps from the high zoom live ${result.zoom.to100.lingerMs} ms after zooming out (limit ${LIMITS.lingerMs})`)
}

// Default suites: the three DPR 1 notes, and a DPR 2 real-JPEG scan. FANOTES_PDF_PERF_SUITES="2:scanjpeg,vector;1.5:scanjpeg" overrides.
const suites = (process.env.FANOTES_PDF_PERF_SUITES || '1:scan,lecture,ink;2:scanjpeg')
  .split(';').filter(Boolean).map((part) => { const [dpr, list] = part.split(':'); return [Number(dpr), list.split(',')] })
const all = []
try {
  for (const [dpr, names] of suites) {
    for (const result of await runSuite(dpr, names)) { all.push(result); verify(result) }
  }
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error))
}
if (process.env.FANOTES_PDF_PERF_JSON) fs.writeFileSync(process.env.FANOTES_PDF_PERF_JSON, `${JSON.stringify(all, null, 2)}\n`)
if (failures.length) {
  console.error(failures.join('\n'))
  process.exitCode = 1
} else {
  console.log('PASS pdf render perf')
}
