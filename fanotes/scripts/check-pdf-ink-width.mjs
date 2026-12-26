// Regression check: handwriting on a PDF note stays on the page spot it was written on, whatever the window width
// and the content-width setting are when the note is opened again.
//
// The ink of a PDF note is stored in sheet pixels (0-1 of sourceWidth/sourceHeight). The sheet is as wide as the
// editor area while the page column (min(900 px, content width)) is centred in it, so a note written in one window
// and reopened in a wider or narrower one moved its ink sideways off the text. The board now records the column it
// wrote with (`ink.pdfLayout`) and maps saved ink onto the column it shows (src/lib/pdfInkLayout.ts).
//
// Real Chromium over raw CDP, driving the production web build (`?web`): import a blank PDF, write a short stroke on
// a known page spot, let it save, then reload at other window widths and content widths and read back where the
// stroke is painted relative to the page box (the ink canvases' pixels, mapped to client coordinates). Opening or
// resizing must not write: no page record, the stored note unchanged (reading statistics aside), nothing unsaved.
// After each stroke the check waits until the app holds nothing unsaved (its leave-the-page guard), as a user who
// writes and then waits; a reload that still meets the guard's prompt is a failure.
// Set FANOTES_SKIP_BROWSER=1 to skip, FANOTES_CHROMIUM to pick the browser, PDF_INK_WIDTH_DIST=<dir> to reuse a
// build, PDF_INK_WIDTH_VERBOSE=1 for every measurement.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const verbose = process.env.PDF_INK_WIDTH_VERBOSE === '1'

const chromiumCandidates = [process.env.FANOTES_CHROMIUM, '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].filter(Boolean)
const chromium = chromiumCandidates.find((path) => existsSync(path))
if (process.env.FANOTES_SKIP_BROWSER === '1' || !chromium) {
  console.log('pdf-ink-width: browser part skipped (no chromium)')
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
const ownDist = !process.env.PDF_INK_WIDTH_DIST
const dist = process.env.PDF_INK_WIDTH_DIST || mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fanotes-pdf-ink-width-web-'))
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

const profile = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fanotes-pdf-ink-width-'))
const fixtures = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fanotes-pdf-ink-width-files-'))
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
  // What the check is doing now (named in a failure).
  let step = 'start'
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
    } else if (message.method === 'Page.fileChooserOpened') {
      const file = nextFile.shift()
      if (file) void call('DOM.setFileInputFiles', { files: [file], backendNodeId: message.params.backendNodeId }).catch(() => {})
    } else if (message.method === 'Page.javascriptDialogOpening') {
      // A reload with an unsaved page asks first; the check waits for every save, so this is a failure.
      dialogs.push(step)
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
  // Resolves once the new page is there: the old one still answers for a moment after Page.reload, and a button found
  // on it is gone again when it is clicked.
  const reload = async () => {
    await evaluate('window.__beforeReload = true')
    await call('Page.reload', { ignoreCache: false })
    await waitFor('!window.__beforeReload', 60_000)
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
  const setContentWidth = async (contentWidth) => {
    await evaluate(`(async () => { const { settings } = await window.fanotes.bootstrap(); await window.fanotes.saveSettings({ ...settings, readableLineLength: true, contentWidth: ${contentWidth} }); return true })()`)
  }
  // Data the app writes (note text, page records), logged across reloads.
  const writes = async () => evaluate(`JSON.parse(sessionStorage.getItem('__dataWrites') ?? '[]')`)
  // The open note as stored: its text, its page record and every companion field except the reading statistics
  // (time spent on the page, recorded whenever the window is hidden, also when nothing else changed).
  const noteState = () => evaluate(`(async () => {
    const path = (await window.fanotes.bootstrap()).settings.lastOpenNotePath ?? ''
    const text = await window.fanotes.readFile(path.replace(/\\.pdf$/u, '.famd')).catch(() => null)
    const companion = await window.fanotes.readNoteCompanion?.(path).catch(() => null)
    const { pageStats: _stats, ...fields } = companion ?? {}
    const id = text?.match(/fanotes-ink:([a-zA-Z0-9-]+)/u)?.[1]
    const ink = id ? (await window.fanotes.readDrawing(id).catch(() => null))?.drawingJson ?? null : null
    return JSON.stringify({ path, text, fields, ink })
  })()`)
  // Opening or resizing must not change it: no page record written, the stored note the same.
  const unchanged = async (label, before) => {
    const inkWrites = (await writes()).filter((entry) => entry.kind === 'ink')
    if (inkWrites.length) failures.push(`${label}: wrote the page record ${inkWrites.length} time(s)`)
    const after = await noteState()
    if (after !== before) failures.push(`${label}: changed the stored note (${before.length} -> ${after.length} chars)`)
    if (await unsaved()) failures.push(`${label}: left the note with unsaved changes`)
  }
  // True while the app holds something unsaved: its own leave-the-page guard says so (and starts writing it).
  const unsaved = () => evaluate(`(() => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented })()`)
  // A user who writes and then waits: the note's own text save (the ink marker, 750 ms debounce) lands too.
  const settleWrites = async (label) => {
    const end = Date.now() + 15_000
    while (await unsaved()) {
      if (Date.now() > end) { failures.push(`${label}: still unsaved 15 s after writing`); return }
      await sleep(250)
    }
  }
  // Opening a note in another window or at another content width shows it; it must not write anything.
  // A window resized with the note open: shown again, nothing written.
  const resize = async (width) => {
    step = `resize to ${width}`
    const before = await noteState()
    await evaluate(`(sessionStorage.setItem('__dataWrites', '[]'), true)`)
    await viewport(width)
    await sleep(2500)
    await unchanged(step, before)
  }
  const reopen = async (width, contentWidth) => {
    step = `reopen ${width}/${contentWidth}`
    const before = await noteState()
    await setContentWidth(contentWidth)
    await viewport(width)
    await evaluate(`(sessionStorage.setItem('__dataWrites', '[]'), true)`)
    await reload()
    await waitFor(`Boolean(document.querySelector('.unified-paper.is-pdf-note'))`, 60_000)
    await settle()
    // The note opens where it was left, in a wider window further down the page; only what is near the view is painted.
    await evaluate(`(() => { const view = document.querySelector('.unified-note-view'); view.scrollTop += document.querySelector('[data-pdf-page="1"]').getBoundingClientRect().top - view.getBoundingClientRect().top - 18; return true })()`)
    await sleep(2500)
    await unchanged(step, before)
  }
  const importPdf = async (name, width, contentWidth) => {
    step = `import ${name} at ${width}/${contentWidth}`
    const pdf = join(fixtures, name)
    writeFileSync(pdf, buildPdf(3))
    await setContentWidth(contentWidth)
    await viewport(width)
    await reload()
    await waitFor(`Boolean(document.querySelector('button[aria-label="PDF importieren"], button[aria-label="Import PDF"]'))`, 60_000)
    await sleep(800)
    nextFile.push(pdf)
    // In a narrow window the sidebar with this button is folded away: shown for the import, folded again to write.
    const folded = await evaluate(`document.querySelector('.app-body > .sidebar').classList.contains('is-hidden')`)
    if (folded) { await click('button[aria-label="Seitenleiste einblenden"], button[aria-label="Show sidebar"]'); await sleep(600) }
    await click('button[aria-label="PDF importieren"], button[aria-label="Import PDF"]')
    // The previous round's note is still on screen (with its page 2) until the import has opened the new one: settle
    // on the new note, or the first stroke lands on the old one.
    await waitFor(`(document.querySelector('.unified-paper')?.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(`${name.replace(/\.pdf$/u, '')} · `)})`, 120_000)
    if (folded && await evaluate(`!document.querySelector('.app-body > .sidebar').classList.contains('is-hidden')`)) await click('button[aria-label="Seitenleiste einklappen"], button[aria-label="Collapse sidebar"]')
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
  const tick = async (fx, fy, label, strokes = 1) => {
    step = label
    const page = await rectOf('[data-pdf-page="1"]')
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
    // Autosave runs once the pen rests (900 ms, then an idle callback).
    await waitFor(`(async () => (await window.__pdfInkRecord())?.strokes === ${strokes})()`, 20_000).catch(async (error) => {
      throw new Error(`${label}: not saved (${JSON.stringify(await savedInk())}); press diagnosis ${await inkDropReport(pressedOn, pressedNote)}\n${error.message}`)
    })
    await settleWrites(label)
    await sleep(300)
    const region = { x0: fx - 0.08, y0: fy - 0.08, x1: fx + 0.2, y1: fy + 0.08 }
    const painted = await measure(region)
    assert.ok(painted && !painted.empty, `${label}: the stroke is not painted`)
    // Under the pen: its left end starts at fx (less half a pen width), its top 6 screen px above fy.
    const zoom = page.w / (painted.pageWidth + 2)
    assert.ok(Math.abs(painted.left - fx) * page.w < 4 && Math.abs(painted.top - fy) * page.w < 6 + 6 * zoom, `${label}: the stroke is not under the pen (${JSON.stringify(painted)})`)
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
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    let api
    const log = (entry) => {
      const list = JSON.parse(sessionStorage.getItem('__dataWrites') ?? '[]')
      list.push(entry)
      sessionStorage.setItem('__dataWrites', JSON.stringify(list))
    }
    Object.defineProperty(window, 'fanotes', {
      configurable: true,
      get: () => api,
      set: (value) => {
        if (!value || value.__widthCheck || typeof value.saveDrawing !== 'function') { api = value; return }
        const saveDrawing = value.saveDrawing.bind(value)
        const writeFile = value.writeFile?.bind(value)
        api = Object.assign(Object.create(value), {
          __widthCheck: true,
          saveDrawing: (payload) => { log({ kind: 'ink', id: payload.id || 'new' }); return saveDrawing(payload) },
          ...(writeFile ? { writeFile: (path, content) => { log({ kind: 'file', path }); return writeFile(path, content) } } : {}),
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

  const pairs = (text) => text.split(',').filter(Boolean).map((pair) => pair.split(':').map(Number))
  const only = process.env.PDF_INK_WIDTH_ONLY ? new Set(process.env.PDF_INK_WIDTH_ONLY.split(',')) : null
  let index = 0

  // 1. Written in these windows (width:content width), read back in every one of `views`.
  if (!only || only.has('matrix')) {
    const writes = pairs(process.env.PDF_INK_WIDTH_WRITES ?? '1000:820,1900:820,700:820,1400:1200,1000:560')
    const views = pairs(process.env.PDF_INK_WIDTH_VIEWS ?? '700:820,1000:820,1400:820,1900:820,1400:560,1400:1200,1900:1200')
    for (const [writeWidth, writeContent] of writes) {
      index += 1
      await importPdf(`Blatt-${index}.pdf`, writeWidth, writeContent)
      const mark = await tick(0.3, 0.2, `written ${writeWidth}/${writeContent}`)
      const record = await savedInk()
      if (verbose) console.log(mark.label, JSON.stringify(record), JSON.stringify(mark.painted))
      // The layout is recorded: the column is the page box (inner width plus the 1 px border on each side).
      assert.ok(record?.pdfLayout && Math.abs(record.pdfLayout.column - (mark.painted.pageWidth + 2)) < 1.5, `${mark.label}: pdfLayout ${JSON.stringify(record?.pdfLayout)} does not name the page column ${mark.painted.pageWidth + 2}`)
      assert.equal(record.pdfLayout.left, undefined, `${mark.label}: a centred column is saved without left`)
      for (const [viewWidth, viewContent] of views) {
        await reopen(viewWidth, viewContent)
        await check([mark], `opened ${viewWidth}/${viewContent}`)
      }
    }
  }

  // 2. Written, the window made wider and written again (saved in the new layout), then opened in other windows, also
  //    after the page lost its `pdfLayout` (a file from an older build: the column is guessed from the sheet height).
  if (!only || only.has('chain')) {
    index += 1
    await importPdf(`Blatt-${index}.pdf`, 1000, 820)
    const first = await tick(0.3, 0.2, 'first at 1000/820')
    await resize(1900)
    await check([first], 'window resized to 1900')
    const second = await tick(0.6, 0.55, 'second at 1900/820', 2)
    const record = await savedInk()
    if (verbose) console.log('chain record', JSON.stringify(record))
    assert.ok(record?.pdfLayout && Math.abs(record.pdfLayout.column - 820) < 1.5, `the second save names its column: ${JSON.stringify(record?.pdfLayout)}`)
    assert.ok(Math.abs(record.sourceWidth - 1614) <= 1, `the second save is in the 1900 px window's sheet: ${record.sourceWidth}`)
    for (const [width, content] of [[1000, 820], [700, 820], [1400, 560], [1400, 1200]]) {
      await reopen(width, content)
      await check([first, second], `opened ${width}/${content}`)
    }
    await dropLayout(record.id)
    // Without it the column is guessed from the sheet height, which this sheet (taller than its pages) does not
    // give, so the column shown now is taken: any window width, the same content width.
    for (const [width, content] of [[1400, 820], [700, 820], [1900, 820]]) {
      await reopen(width, content)
      await check([first, second], `without pdfLayout, opened ${width}/${content}`)
    }
  }

  // 3. The window changes while the note is open.
  if (!only || only.has('live')) {
    index += 1
    await importPdf(`Blatt-${index}.pdf`, 1000, 820)
    const mark = await tick(0.3, 0.2, 'live, written 1000/820')
    for (const width of [1900, 1400, 1000, 700, 1900]) {
      await resize(width)
      await check([mark], `window resized to ${width}`)
    }
    const after = await tick(0.6, 0.55, 'live, written after the resizes', 2)
    await reopen(1000, 820)
    await check([mark, after], 'reopened 1000/820')
  }
  // 4. The sheet gets narrower again right after the board took its wider size and before the page shows it: the
  //    sidebar is folded, and comes back the moment the board has measured (its 90 ms rest after a size change).
  if (!only || only.has('between')) {
    index += 1
    await importPdf(`Blatt-${index}.pdf`, 1000, 820)
    const mark = await tick(0.3, 0.2, 'between, written 1000/820')
    await resize(1900)
    await check([mark], 'window at 1900')
    const back = 'button[aria-label="Seitenleiste einblenden"], button[aria-label="Show sidebar"]'
    await evaluate(`(() => {
      const plain = window.setTimeout
      const narrow = document.querySelector('.unified-paper').offsetWidth
      window.__cameBack = 0
      window.setTimeout = (run, delay, ...rest) => plain(typeof run !== 'function' || delay !== 90 ? run : () => {
        run()
        if (window.__cameBack || document.querySelector('.unified-paper').offsetWidth <= narrow) return
        window.__cameBack = 1
        document.querySelector(${JSON.stringify(back)}).click()
      }, delay, ...rest)
      return true
    })()`)
    await click('button[aria-label="Seitenleiste einklappen"], button[aria-label="Collapse sidebar"]')
    await sleep(2500)
    assert.equal(await evaluate('window.__cameBack'), 1, 'the sidebar came back right after the board had measured')
    await check([mark], 'sidebar folded and back at once')
    const after = await tick(0.6, 0.55, 'between, written after it', 2)
    await reopen(1000, 820)
    await check([mark, after], 'reopened 1000/820')
  }
  if (dialogs.length) failures.push(`${dialogs.length} reload(s) found unsaved work: ${dialogs.join('; ')}`)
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
  console.error(`pdf-ink-width: ${failures.length} problem(s)\n${failures.join('\n')}`)
  process.exit(1)
}
console.log(`pdf-ink-width: ok (${table.length} reopenings)`)
