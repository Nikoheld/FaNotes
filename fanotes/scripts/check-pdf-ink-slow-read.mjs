// Regression check: a pen stroke drawn while a note's saved page is still being read is not lost.
//
// Bug (web build and desktop): switching to a note in pen mode mounts its ink board at once, empty; the note's saved
// page arrives a read later and was then taken as the board's page, replacing every stroke written meanwhile. The
// stroke was neither painted nor saved, with no sign. Real Chromium over raw CDP, driving the production web build
// (`?web`): import a blank PDF, write one stroke, hold the read of the note's saved ink back, reload, write a second
// stroke the moment the page shows, let the read go on, and require both strokes painted and in the note's record.
// Set FANOTES_SKIP_BROWSER=1 to skip, FANOTES_CHROMIUM to pick the browser, PDF_INK_SLOW_READ_DIST=<dir> to reuse a
// build, PDF_INK_THROTTLE=<rate> to slow the page down.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
/** The read goes on by itself after this long, so that a hang ends in a message. */
const HOLD_LIMIT_MS = 120_000
const AUTOSAVE_WAIT_MS = 4_000
const verbose = process.env.PDF_INK_SLOW_READ_VERBOSE === '1'

const chromiumCandidates = [process.env.FANOTES_CHROMIUM, '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].filter(Boolean)
const chromium = chromiumCandidates.find((path) => existsSync(path))
if (process.env.FANOTES_SKIP_BROWSER === '1' || !chromium) {
  console.log('pdf-ink-slow-read: browser part skipped (no chromium)')
  process.exit(77)
}

const freePort = () => new Promise((resolve, reject) => {
  const probe = createNetServer()
  probe.once('error', reject)
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address()
    probe.close(() => resolve(port))
  })
})

// Blank A4 pages: every dark pixel on the ink canvases is the stroke.
const buildPdf = (count) => {
  const objs = []
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>'
  objs[2] = `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, i) => `${3 + i} 0 R`).join(' ')}] /Count ${count} >>`
  for (let i = 0; i < count; i += 1) objs[3 + i] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>'
  let out = '%PDF-1.4\n'
  const offsets = []
  for (let i = 1; i < objs.length; i += 1) {
    offsets[i] = out.length
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`
  }
  const xref = out.length
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

const { build, preview } = await import('vite')
const ownDist = !process.env.PDF_INK_SLOW_READ_DIST
const dist = process.env.PDF_INK_SLOW_READ_DIST || mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fanotes-pdf-ink-slow-read-web-'))
if (!existsSync(join(dist, 'index.html'))) {
  await build({ root, logLevel: 'error', build: { outDir: dist, emptyOutDir: true, reportCompressedSize: false } })
}
const server = await preview({
  root,
  logLevel: 'error',
  build: { outDir: dist },
  preview: { host: '127.0.0.1', port: await freePort(), strictPort: false },
})
const appUrl = `http://127.0.0.1:${server.httpServer.address().port}/?web`

const profile = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fanotes-pdf-ink-slow-read-'))
const fixtures = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fanotes-pdf-ink-slow-read-files-'))
const chrome = spawn(chromium, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run',
  '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--window-size=1900,1000', '--lang=de-CH', '--accept-lang=de-CH,de', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] })
const browserWs = await new Promise((resolve, reject) => {
  let stderr = ''
  const timer = setTimeout(() => reject(new Error(`chromium did not start\n${stderr}`)), 30_000)
  chrome.stderr.on('data', (chunk) => {
    stderr += chunk
    const match = stderr.match(/DevTools listening on (ws:\/\/\S+)/)
    if (match) { clearTimeout(timer); resolve(match[1]) }
  })
  chrome.on('exit', (code) => { clearTimeout(timer); reject(new Error(`chromium exited ${code}\n${stderr}`)) })
})
const debugPort = new URL(browserWs).port

const failures = []
const table = []
let ws
try {
  const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()
  ws = new WebSocket(target.find((entry) => entry.type === 'page').webSocketDebuggerUrl)
  let seq = 0
  const pending = new Map()
  const nextFile = []
  const pageErrors = []
  const dialogs = []
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
    } else if (message.method === 'Page.fileChooserOpened') {
      const file = nextFile.shift()
      if (file) void call('DOM.setFileInputFiles', { files: [file], backendNodeId: message.params.backendNodeId }).catch(() => {})
    } else if (message.method === 'Page.javascriptDialogOpening') {
      // A reload with an unsaved page asks first; answered with leave.
      dialogs.push(message.params.type)
      void call('Page.handleJavaScriptDialog', { accept: true }).catch(() => {})
    } else if (message.method === 'Runtime.exceptionThrown') {
      pageErrors.push(message.params.exceptionDetails?.exception?.description ?? message.params.exceptionDetails?.text)
    }
  })
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve)
    ws.addEventListener('error', () => reject(new Error('websocket failed')))
  })
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, (message) => (message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result)))
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async (expression) => {
    const result = await call('Runtime.evaluate', { expression: typeof expression === 'function' ? `(${expression})()` : expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw new Error(`${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`)
    return result.result.value
  }
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const waitFor = async (expression, timeout = 30_000) => {
    const end = Date.now() + timeout
    for (;;) {
      // A reload in flight answers with an error; that is "not yet".
      if (await evaluate(expression).catch(() => false)) return
      if (Date.now() > end) throw new Error(`timeout waiting for ${expression}`)
      await sleep(150)
    }
  }
  const rectOf = (selector) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })()`)
  const mouse = (type, x, y, extra = {}) => call('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !extra.buttons ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...extra })
  const click = async (selector) => {
    const r = await rectOf(selector)
    if (!r) throw new Error(`no ${selector}`)
    await mouse('mouseMoved', r.x + r.w / 2, r.y + r.h / 2)
    await mouse('mousePressed', r.x + r.w / 2, r.y + r.h / 2)
    await mouse('mouseReleased', r.x + r.w / 2, r.y + r.h / 2)
  }
  const key = async (keyName, code, keyCode, modifiers = 0) => {
    await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: keyName, code, windowsVirtualKeyCode: keyCode, modifiers })
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: keyCode, modifiers })
  }
  const penMode = async () => {
    if (await evaluate(`Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'))`)) return
    await key('d', 'KeyD', 68, 2)
    await waitFor(`Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'))`)
    await sleep(700)
  }
  const stroke = async (points) => {
    const pen = { pointerType: 'pen', force: 0.5 }
    const [first, ...rest] = points
    await mouse('mouseMoved', first.x, first.y, { pointerType: 'pen' })
    await mouse('mousePressed', first.x, first.y, { ...pen, buttons: 1 })
    for (const p of rest) {
      await mouse('mouseMoved', p.x, p.y, { ...pen, buttons: 1 })
      await sleep(8)
    }
    await mouse('mouseReleased', points.at(-1).x, points.at(-1).y, { ...pen, buttons: 0 })
  }
  // A 2x display: the ink bitmap then resolves about half a layout pixel even where the camera fits a page into a
  // narrow window.
  const viewport = (width) => call('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 2, mobile: false })
  const notePath = () => evaluate(`(async () => (await window.fanotes.bootstrap()).settings.lastOpenNotePath ?? '')()`)

  // Where the ink inside `region` (fractions of page 1's width, from its inner top-left corner) is painted, in the
  // same fractions: a page column of another width compares too.
  const measure = (region = { x0: -1, y0: -1, x1: 2, y1: 4 }) => evaluate(`(() => {
    const region = ${JSON.stringify(region)}
    const page = document.querySelector('[data-pdf-page="1"]')
    const paper = document.querySelector('.unified-paper.is-pdf-note')
    if (!page || !paper) return null
    const box = page.getBoundingClientRect()
    // The camera may zoom the sheet (fit to window): client px over layout px.
    const zoom = box.width / Math.max(1, page.offsetWidth)
    // The page inside its border, unrounded (clientWidth rounds, and a camera zoom leaves the column a fraction off).
    const border = (page.clientLeft || 0) * zoom
    const inner = { left: box.left + border, top: box.top + (page.clientTop || 0) * zoom, width: box.width - 2 * border }
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity; let n = 0
    for (const canvas of paper.querySelectorAll('canvas.lw-tablet-canvas')) {
      if (!canvas.width || !canvas.height) continue
      const r = canvas.getBoundingClientRect()
      if (!(r.width > 0) || !(r.height > 0)) continue
      const kx = r.width / canvas.width; const ky = r.height / canvas.height
      // Only the bitmap rows and columns under the region (page fractions to client px to bitmap px).
      const clamp = (value, max) => Math.max(0, Math.min(max, value))
      const bx0 = clamp(Math.floor((inner.left + Math.max(region.x0, -1) * inner.width - r.left) / kx), canvas.width)
      const bx1 = clamp(Math.ceil((inner.left + Math.min(region.x1, 2) * inner.width - r.left) / kx), canvas.width)
      const by0 = clamp(Math.floor((inner.top + Math.max(region.y0, -1) * inner.width - r.top) / ky), canvas.height)
      const by1 = clamp(Math.ceil((inner.top + Math.min(region.y1, 4) * inner.width - r.top) / ky), canvas.height)
      if (bx1 <= bx0 || by1 <= by0) continue
      const w = bx1 - bx0
      const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(bx0, by0, w, by1 - by0).data
      for (let y = by0; y < by1; y += 1) {
        const fy = (r.top + (y + 0.5) * ky - inner.top) / inner.width
        for (let x = bx0; x < bx1; x += 1) {
          if (data[((y - by0) * w + (x - bx0)) * 4 + 3] < 128) continue
          const fx = (r.left + (x + 0.5) * kx - inner.left) / inner.width
          x0 = Math.min(x0, fx); y0 = Math.min(y0, fy); x1 = Math.max(x1, fx); y1 = Math.max(y1, fy); n += 1
        }
      }
    }
    const base = { pageWidth: Math.round(inner.width / zoom * 10) / 10, sheetWidth: paper.offsetWidth }
    return n ? { ...base, left: x0, right: x1, top: y0, bottom: y1 } : { ...base, empty: true }
  })()`)

  const settle = async () => {
    await waitFor(`Boolean(document.querySelector('[data-pdf-page="2"]'))`, 60_000)
    await sleep(1200)
    await penMode()
    await sleep(900)
  }
  // Page.reload returns before the old document is gone, so a wait that starts right away can be answered by the OLD
  // page (its import button, its paper). Mark the old document and wait for one without the mark.
  const reloadPage = async () => {
    await evaluate(`(window.__beforeReload = true)`)
    await call('Page.reload', { ignoreCache: false })
    await waitFor(`!window.__beforeReload`, 60_000)
  }
  const setContentWidth = async (contentWidth) => {
    await evaluate(`(async () => { const { settings } = await window.fanotes.bootstrap(); await window.fanotes.saveSettings({ ...settings, readableLineLength: true, contentWidth: ${contentWidth} }); return true })()`)
  }
  const reopen = async (width, contentWidth) => {
    await setContentWidth(contentWidth)
    await viewport(width)
    await reloadPage()
    await waitFor(`Boolean(document.querySelector('.unified-paper.is-pdf-note'))`, 60_000)
    await settle()
  }
  const importPdf = async (name, width, contentWidth) => {
    const pdf = join(fixtures, name)
    writeFileSync(pdf, buildPdf(3))
    await setContentWidth(contentWidth)
    await viewport(width)
    await reloadPage()
    await waitFor(`Boolean(document.querySelector('button[aria-label="PDF importieren"], button[aria-label="Import PDF"]'))`, 60_000)
    await sleep(800)
    nextFile.push(pdf)
    await waitFor(`Boolean(document.querySelector('button[aria-label="PDF importieren"], button[aria-label="Import PDF"]'))`, 60_000)
    await click('button[aria-label="PDF importieren"], button[aria-label="Import PDF"]')
    await settle()
  }
  // What the page knows about a press that painted and saved nothing; printed on failure only.
  const inkDropReport = async (pressedOn, pressedNote) => JSON.stringify(await evaluate(`({
    pressedOn: ${JSON.stringify(pressedOn)},
    noteAtPress: ${JSON.stringify(pressedNote)},
    noteNow: document.querySelector('.unified-paper')?.getAttribute('aria-label') ?? null,
    guards: window.__inkDropTrace ?? null,
    events: window.__inkEvents ?? null,
    penActive: Boolean(document.querySelector('canvas.lw-tablet-canvas-live.is-input-active')),
    boards: document.querySelectorAll('.lw-drawing-board').length,
    ready: document.readyState,
  })`).catch((error) => ({ error: String(error.message).slice(0, 80) })))
  // A short tick with its left end at (fx, fy) of page 1 (fractions of the page width), saved as the page's
  // `strokes`-th stroke; returns its painted box.
  const tick = async (fx, fy, label, strokes = 1, { reloadOnSave = false } = {}) => {
    const page = await rectOf('[data-pdf-page="1"]')
    if (reloadOnSave) await evaluate(`(sessionStorage.setItem('__reloadOnSave', '1'), window.__beforeReload = true, true)`)
    const at = { x: page.x + page.w * fx, y: page.y + page.w * fy }
    const points = []
    for (let k = 0; k <= 24; k += 1) points.push({ x: at.x + k * 3, y: at.y + Math.sin(k / 3) * 6 })
    // Diagnosis for a lost first stroke: which guard of the board's pointer-down ended without a stroke (window.__inkDropTrace),
    // and what each press and release met on its way (target, whether prevented).
    await evaluate(`(() => {
      window.__inkDropTrace = []
      window.__inkEvents = []
      if (!window.__inkEventsHooked) {
        window.__inkEventsHooked = true
        for (const type of ['pointerdown', 'pointerup', 'pointercancel']) {
          window.addEventListener(type, (e) => window.__inkEvents.push(type + ':' + (e.target?.className?.baseVal ?? e.target?.className ?? e.target?.tagName) + (e.defaultPrevented ? ':prevented' : '')), true)
        }
      }
      return true
    })()`)
    const pressedOn = await evaluate(`(() => { const el = document.elementFromPoint(${at.x}, ${at.y}); return el ? String(el.className?.baseVal ?? el.className ?? el.tagName) : null })()`)
    const pressedNote = await evaluate(`document.querySelector('.unified-paper')?.getAttribute('aria-label') ?? null`)
    await stroke(points)
    const region = { x0: fx - 0.08, y0: fy - 0.08, x1: fx + 0.2, y1: fy + 0.08 }
    // With `reloadOnSave` the page reloads as soon as the record is written: measure the fresh stroke first.
    const early = reloadOnSave ? await measure(region) : null
    if (reloadOnSave) {
      await waitFor(`!window.__beforeReload && Boolean(document.querySelector('.unified-paper.is-pdf-note'))`, 60_000)
      await settle()
    } else {
      // Autosave runs once the pen rests (900 ms, then an idle callback).
      await waitFor(`(async () => (await window.__pdfInkRecord())?.strokes === ${strokes})()`, 60_000).catch(async (error) => {
        // The note's record does not hold every stroke: the loss this check is about. Go on to see what reopens.
        failures.push(`${label}: the note's ink record holds ${JSON.stringify(await savedInk())} after the save (${error.message.slice(0, 60)}); press diagnosis ${await inkDropReport(pressedOn, pressedNote)}`)
      })
      await sleep(300)
    }
    const painted = early ?? await measure(region)
    if (!painted || painted.empty) {
      failures.push(`${label}: the stroke is not painted under the pen; press diagnosis ${await inkDropReport(pressedOn, pressedNote)}`)
      return { label, region, painted: null }
    }
    // Under the pen: its left end starts at fx (less half a pen width), its top 6 screen px above fy.
    const zoom = page.w / (painted.pageWidth + 2)
    if (!(Math.abs(painted.left - fx) * page.w < 4 && Math.abs(painted.top - fy) * page.w < 6 + 6 * zoom)) failures.push(`${label}: the stroke is not under the pen (${JSON.stringify(painted)})`)
    return { label, region, painted }
  }
  // The open note's page record as last saved: the web build keeps it in its drawing store, under the id the
  // note's companion names (`<!-- fanotes-ink:<id> -->`).
  const savedInk = () => evaluate(`window.__pdfInkRecord()`)
  // A page saved by a build before `pdfLayout`.
  const dropLayout = (id) => evaluate(`(async () => {
    const row = await window.fanotes.readDrawing(${JSON.stringify(id)})
    const doc = JSON.parse(row.drawingJson)
    delete doc.pdfLayout
    await window.fanotes.saveDrawing({ id: row.id, title: row.title, drawingJson: JSON.stringify(doc) })
    return true
  })()`)
  const check = async (marks, label) => {
    for (const mark of marks) {
      if (!mark.painted) continue
      // A reopened note paints its ink a moment after its pages.
      let seen = await measure(mark.region)
      for (let attempt = 0; attempt < 40 && (!seen || seen.empty); attempt += 1) {
        await sleep(250)
        seen = await measure(mark.region)
      }
      const name = `${mark.label} -> ${label}`
      if (!seen || seen.empty) {
        failures.push(`${name}: the stroke is not painted`)
        table.push({ label: name, dx: NaN, dy: NaN })
        continue
      }
      // Offset in px of the page as shown now.
      const dx = (seen.left - mark.painted.left) * seen.pageWidth
      const dy = (seen.top - mark.painted.top) * seen.pageWidth
      const dw = (seen.right - seen.left - (mark.painted.right - mark.painted.left)) * seen.pageWidth
      table.push({ label: name, dx: Number(dx.toFixed(1)), dy: Number(dy.toFixed(1)), dw: Number(dw.toFixed(1)), page: seen.pageWidth, sheet: seen.sheetWidth })
      if (verbose) console.log(name, JSON.stringify(seen))
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1 || Math.abs(dw) > 2) failures.push(`${name}: the stroke moved by ${dx.toFixed(1)}, ${dy.toFixed(1)} px (width ${dw.toFixed(1)} px)`)
    }
  }

  await call('Page.enable')
  await call('Runtime.enable')
  if (process.env.PDF_INK_THROTTLE) await call('Emulation.setCPUThrottlingRate', { rate: Number(process.env.PDF_INK_THROTTLE) })
  await call('DOM.enable')
  await call('Page.setInterceptFileChooserDialog', { enabled: true })
  // Every write of a page record, before the app's own code sees the API object.
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    let api
    // The note's saved ink is read through readFamdInk and readDrawing: with __holdInk in sessionStorage, a page starts with
    // both held back until the check calls __releaseInk.
    let held = null
    if (sessionStorage.getItem('__holdInk') === '1') {
      held = new Promise((resolve) => {
        window.__releaseInk = resolve
        setTimeout(() => { window.__inkHoldExpired = true; resolve() }, ${HOLD_LIMIT_MS})
      })
    }
    Object.defineProperty(window, 'fanotes', {
      configurable: true,
      get: () => api,
      set: (value) => {
        if (!value || value.__reloadCheck || typeof value.saveDrawing !== 'function') { api = value; return }
        const saveDrawing = value.saveDrawing.bind(value)
        api = Object.assign(Object.create(value), {
          __reloadCheck: true,
          readFamdInk: async (...args) => { await held; window.__inkReadAnswered = true; return value.readFamdInk?.(...args) },
          readDrawing: async (...args) => { await held; window.__inkReadAnswered = true; return value.readDrawing(...args) },
          saveDrawing: async (payload) => {
            let strokes = -1
            try { strokes = JSON.parse(payload.drawingJson).strokes?.length ?? 0 } catch { /* logged as -1 */ }
            const result = await saveDrawing(payload)
            const log = JSON.parse(sessionStorage.getItem('__inkSaves') ?? '[]')
            log.push({ asked: payload.id || '', got: result?.id ?? '', strokes })
            sessionStorage.setItem('__inkSaves', JSON.stringify(log))
            // The page closes the moment the record is written (a reload, a closed tab): what the user sees as
            // "saved" must already be the note's.
            if (sessionStorage.getItem('__reloadOnSave') === '1') {
              sessionStorage.removeItem('__reloadOnSave')
              setTimeout(() => location.reload(), 0)
            }
            return result
          },
        })
      },
    })
  })()` })
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `window.__pdfInkRecord = async () => {
    const path = (await window.fanotes.bootstrap()).settings.lastOpenNotePath ?? ''
    const companion = await window.fanotes.readFile(path.replace(/\\.pdf$/u, '.famd')).catch(() => '')
    const id = companion.match(/fanotes-ink:([a-zA-Z0-9-]+)/u)?.[1]
    if (!id) return null
    const row = await window.fanotes.readDrawing(id).catch(() => null)
    if (!row) return null
    const doc = JSON.parse(row.drawingJson)
    return { id, sourceWidth: doc.sourceWidth, sourceHeight: doc.sourceHeight, pdfLayout: doc.pdfLayout ?? null, strokes: doc.strokes?.length ?? 0 }
  }` })
  await viewport(1000)
  await call('Emulation.setLocaleOverride', { locale: 'de-CH' }).catch(() => {})
  await call('Page.navigate', { url: appUrl })
  await waitFor(`Boolean(document.querySelector('.first-run-continue, .pdf-import-button'))`, 120_000)
  for (let step = 0; step < 6 && await evaluate(`Boolean(document.querySelector('.first-run-continue'))`); step += 1) {
    await click('.first-run-continue')
    await sleep(900)
  }
  await waitFor(`Boolean(document.querySelector('button[aria-label="PDF importieren"], button[aria-label="Import PDF"]'))`, 60_000)
  await sleep(800)

  const saves = () => evaluate(`JSON.parse(sessionStorage.getItem('__inkSaves') ?? '[]')`)
  const reload = async () => {
    await reloadPage()
    await waitFor(`Boolean(document.querySelector('.unified-paper.is-pdf-note'))`, 60_000)
    await settle()
  }

  await importPdf('Blatt-1.pdf', 1000, 820)
  const first = await tick(0.3, 0.2, 'first stroke', 1)
  await sleep(1500)
  await evaluate(`(sessionStorage.setItem('__holdInk', '1'), true)`)
  await reloadPage()
  // The page shows, its saved ink is still being read: write now, with no wait.
  await waitFor(`Boolean(document.querySelector('[data-pdf-page="1"]'))`, 60_000)
  const page = await rectOf('[data-pdf-page="1"]')
  const at = { x: page.x + page.w * 0.6, y: page.y + page.w * 0.55 }
  const points = []
  for (let k = 0; k <= 24; k += 1) points.push({ x: at.x + k * 3, y: at.y + Math.sin(k / 3) * 6 })
  await evaluate(`(window.__inkDropTrace = [], true)`)
  const readAnsweredBefore = await evaluate(`Boolean(window.__inkReadAnswered)`)
  await stroke(points)
  const readAnsweredAfter = await evaluate(`Boolean(window.__inkReadAnswered)`)
  const guards = await evaluate(`window.__inkDropTrace`)
  if (readAnsweredBefore || readAnsweredAfter) failures.push(`the note's ink was read before the stroke was finished: the check did not hit the window${await evaluate(`Boolean(window.__inkHoldExpired)`) ? ` (the read was held back for ${HOLD_LIMIT_MS / 1000} s, and the stroke was still not finished)` : ''}`)
  // The read goes on after the time an autosave takes (900 ms after the pen rests, then an idle callback): the page holds
  // only the new stroke then, and must not be written over the saved one. `inkPending` of DrawingBoard sees to that.
  const savesBefore = (await saves()).length
  await sleep(AUTOSAVE_WAIT_MS)
  const early = (await saves()).slice(savesBefore)
  if (early.length) failures.push(`the page was saved while the note's saved ink was still being read: ${JSON.stringify(early)}`)
  await evaluate(`(sessionStorage.removeItem('__holdInk'), window.__releaseInk(), true)`)
  // The note's ink arrives; autosave then writes the page.
  await waitFor(`Boolean(window.__inkReadAnswered)`, 30_000)
  await waitFor(`(async () => (await window.__pdfInkRecord())?.strokes === 2)()`, 30_000).catch(async () => {
    failures.push(`a stroke written while the saved ink was being read: the note's ink record holds ${JSON.stringify(await savedInk())}, not 2 strokes (press guards: ${JSON.stringify(guards)})`)
  })
  await sleep(500)
  const second = { label: 'stroke written while the saved ink is read', region: { x0: 0.52, y0: 0.47, x1: 0.8, y1: 0.63 } }
  const seen = await measure(second.region)
  if (!seen || seen.empty) failures.push(`${second.label}: not painted once the saved ink is in (press guards: ${JSON.stringify(guards)})`)
  // Neither stroke is lost, also after a reopen.
  await reloadPage()
  await waitFor(`Boolean(document.querySelector('.unified-paper.is-pdf-note'))`, 60_000)
  await settle()
  await check([first], 'reopened')
  const reopened = await measure(second.region)
  if (!reopened || reopened.empty) failures.push(`${second.label}: gone after a reopen`)
  table.push({ label: 'both strokes after the slow read', first: first.painted ? 'painted' : 'missing', second: seen && !seen.empty ? 'painted' : 'missing' })
  // A reload while the note's text save waits asks "leave the page?"; the check answers leave, like a user who
  // closes the tab. That is the case under test, so the prompt itself is not a failure: the ink must survive it.
  if (dialogs.length) console.log(`pdf-ink-slow-read: ${dialogs.length} reload(s) left the page with a save pending (answered leave)`)
  if (pageErrors.length) console.log('page errors:', pageErrors.slice(0, 3).join('\n'))
} finally {
  try { ws?.close() } catch { /* closed */ }
  const exited = new Promise((resolve) => chrome.once('exit', resolve))
  chrome.kill('SIGTERM')
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))])
  await server.close()
  for (const dir of [profile, fixtures, ...(ownDist ? [dist] : [])]) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* temp dir */ }
  }
}

console.table(table)
if (failures.length) {
  console.error(`pdf-ink-slow-read: ${failures.length} problem(s)\n${failures.join('\n')}`)
  process.exit(1)
}
console.log('pdf-ink-slow-read: ok')
