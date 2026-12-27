// Pictures on PDF notes: pasted (Ctrl+V, the X11 clipboard, a copied file), dropped or picked from the right-click menu (no toolbar button),
// they show on the PDF page the user is looking at, stay anchored to that page, can be moved, resized (aspect kept),
// undone and deleted, survive a restart and a reload, and are in the exported PDF at their spot.
//
// Owner request (2026-12-02): "make sure that i can paste pictures into pdfs and so on." Until now a picture pasted
// into a PDF note was stored as a worksheet of the companion, but worksheet layers were never drawn on PDF notes:
// the picture was invisible, also in the export. Older pastes (placement in paper widths, no page) must show at once.
//
// Driven in the real app (Electron under Xvfb, playwright-core over CDP, temp profile, synthetic vault and a 12-page
// A4 PDF). FANOTES_PDF_PICTURES_SCALE=2 runs it at device scale factor 2. FANOTES_PDF_PICTURES_SHOTS=<dir> saves
// screenshots. Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE).
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import {
  connect, createProfile, createReporter, dismissNotices, electronBinary, makePdf, openFile, quit, root, sleep, stop, until, waitPdfRendered,
} from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const xclip = spawnSync('sh', ['-c', 'command -v xclip'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) {
  console.log(`pdf pictures: skipped (${skipReason})`)
  process.exit(77)
}
let pdfLib
try {
  await import(process.env.PLAYWRIGHT_CORE || 'playwright-core')
  pdfLib = await import('pdf-lib')
} catch {
  console.log('pdf pictures: skipped (no playwright-core; set PLAYWRIGHT_CORE)')
  process.exit(77)
}

const scale = Number(process.env.FANOTES_PDF_PICTURES_SCALE) || 1
const shots = process.env.FANOTES_PDF_PICTURES_SHOTS || ''
const { ok, failed, count } = createReporter()
const profile = createProfile('flow-pdf-pictures-')
fs.mkdirSync(path.join(profile.vault, 'Bio'))
fs.writeFileSync(path.join(profile.vault, 'Start.md'), '# Start\n\nText\n')
const pdfName = 'Biologie'
fs.writeFileSync(path.join(profile.vault, 'Bio', `${pdfName}.pdf`), makePdf(Array.from({ length: 12 }, () => '[0 0 595 842]')))
const companion = path.join(profile.vault, 'Bio', `${pdfName}.famd`)
const sheets = path.join(profile.vault, '.fanotes', 'worksheets')
const readFamd = () => (fs.existsSync(companion) ? famd.parseFamd(fs.readFileSync(companion, 'utf8')) : null)
const markerIds = () => [...(readFamd()?.markdown ?? '').matchAll(/fanotes-worksheet:([a-zA-Z0-9_-]+)/gu)].map((match) => match[1])
const readSheet = (id) => JSON.parse(fs.readFileSync(path.join(sheets, `${id}.json`), 'utf8'))
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
// Dwell-time statistics are written while a note is open; everything else must not change.
const companionHash = () => {
  const parsed = readFamd()
  if (!parsed) return ''
  const { pageStats: _stats, ...rest } = parsed.payload ?? {}
  return sha(`${parsed.markdown}\u0000${JSON.stringify(rest)}`)
}
const sheetsHash = () => (fs.existsSync(sheets) ? sha(fs.readdirSync(sheets).sort().map((name) => `${name}:${sha(fs.readFileSync(path.join(sheets, name)))}`).join('\n')) : '')
const shot = async (page, name) => {
  if (!shots) return
  fs.mkdirSync(shots, { recursive: true })
  await page.screenshot({ path: path.join(shots, name) }).catch(() => {})
}

/** Launches the app like desktop-flow's `launch`, but writes the Xvfb display to a file (for xclip). */
const displayFile = path.join(profile.temporary, 'display')
const launchApp = () => {
  const port = 19_300 + Math.floor(Math.random() * 600)
  const args = ['-a', '-s', '-screen 0 1440x1000x24', 'sh', '-c', `printf '%s\\n%s' "$DISPLAY" "$XAUTHORITY" > '${displayFile}'; exec "$@"`, 'sh', electronBinary, '-r', path.join(root, 'scripts', 'electron-test-stub.cjs'), root,
    `--remote-debugging-port=${port}`, '--no-sandbox', ...(scale !== 1 ? [`--force-device-scale-factor=${scale}`] : [])]
  const child = spawn('xvfb-run', args, {
    env: { ...process.env, HOME: profile.home, XDG_CONFIG_HOME: profile.configHome, XDG_RUNTIME_DIR: profile.runtime, FANOTES_TEST_DIALOGS: profile.dialogs, FANOTES_TEST_EXTERNAL: profile.external, FANOTES_TEST_DIAG: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  const app = { child, port, output: () => output, exit: null, startedAt: Date.now() }
  child.on('exit', (code, signal) => { app.exit = { code, signal, afterMs: Date.now() - app.startedAt } })
  return app
}

const session = async (body) => {
  const app = launchApp()
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const { page } = connected
    await dismissNotices(page)
    await body(page)
    await sleep(1500)
    await quit(app, page)
  } finally {
    await stop(app, browser)
  }
}

/** Every picture on the PDF sheet with its page box, read from the DOM (screen px). */
const readPictures = (page) => page.evaluate(() => {
  const paper = document.querySelector('.unified-paper.is-pdf-note')
  if (!paper) return null
  const pages = {}
  for (const node of paper.querySelectorAll('[data-pdf-page]')) {
    const rect = node.getBoundingClientRect()
    pages[node.getAttribute('data-pdf-page')] = { x: rect.left, y: rect.top, w: rect.width, h: rect.height }
  }
  const view = document.querySelector('.paper-view')?.getBoundingClientRect()
  const pictures = [...paper.querySelectorAll('[data-worksheet-id] .sheet-image')].map((node) => {
    const rect = node.getBoundingClientRect()
    const style = getComputedStyle(node)
    const image = node.querySelector('img')
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    const top = document.elementFromPoint(cx, cy)
    const inView = view ? cy > view.top && cy < view.bottom : false
    return {
      id: node.closest('[data-worksheet-id]').getAttribute('data-worksheet-id'),
      x: rect.left, y: rect.top, w: rect.width, h: rect.height,
      visible: style.visibility !== 'hidden' && Number(style.opacity) > 0.5 && rect.width > 4,
      onTop: inView ? Boolean(top && node.contains(top)) : null,
      loaded: Boolean(image && image.complete && image.naturalWidth > 0),
      natural: image ? { w: image.naturalWidth, h: image.naturalHeight } : null,
    }
  })
  return { pages, pictures, view: view ? { top: view.top, bottom: view.bottom } : null }
})

/** A picture's spot as fractions of the page it is on: u, w of the page width; v of the page height. */
const onPage = (state, picture, number) => {
  const host = state.pages[String(number)]
  if (!host || !picture) return null
  return { u: (picture.x - host.x) / host.w, v: (picture.y - host.y) / host.h, w: picture.w / host.w, cu: (picture.x + picture.w / 2 - host.x) / host.w, cv: (picture.y + picture.h / 2 - host.y) / host.h }
}
const near = (a, b, tolerance = 0.015) => Math.abs(a - b) <= tolerance

const scrollToPage = (page, number, block = 'center') => page.evaluate(({ number, block }) => {
  document.querySelector(`[data-pdf-page="${number}"]`)?.scrollIntoView({ block })
}, { number, block })

/** Makes a picture in the page and returns its bytes (base64); kept on window for the paste or drop. */
const makePicture = (page, { type, width, height, color }) => page.evaluate(async ({ type, width, height, color }) => {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  context.fillStyle = color
  context.fillRect(0, 0, width, height)
  context.fillStyle = '#fff'
  context.fillRect(width * 0.1, height * 0.1, width * 0.3, height * 0.3)
  context.fillStyle = '#111'
  context.font = `${Math.round(height / 6)}px sans-serif`
  context.fillText('FaNotes', width * 0.45, height * 0.7)
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.9))
  const bytes = new Uint8Array(await blob.arrayBuffer())
  window.__picture = new File([bytes], type === 'image/jpeg' ? 'foto.jpg' : 'image.png', { type })
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return btoa(binary)
}, { type, width, height, color })

const pastePicture = (page) => page.evaluate(() => {
  const data = new DataTransfer()
  data.items.add(window.__picture)
  const target = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.querySelector('.paper-view')
  target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
})

const dropPicture = (page, point) => page.evaluate(({ x, y }) => {
  const data = new DataTransfer()
  data.items.add(window.__picture)
  const target = document.elementFromPoint(x, y) ?? document.body
  target.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, clientX: x, clientY: y, bubbles: true, cancelable: true }))
  target.dispatchEvent(new DragEvent('drop', { dataTransfer: data, clientX: x, clientY: y, bubbles: true, cancelable: true }))
}, point)

const pagePoint = async (page, number, u, v) => {
  const state = await readPictures(page)
  const host = state.pages[String(number)]
  return { x: host.x + host.w * u, y: host.y + host.h * v }
}

/** Waits for the n-th picture of the note (in marker order) to be on the sheet, loaded. */
const waitPictures = (page, n, what) => until(async () => {
  const state = await readPictures(page)
  return state && state.pictures.length >= n && state.pictures.every((picture) => picture.loaded && picture.visible) ? state : null
}, what, 20_000, 200)

const exportPdf = async (page) => {
  await page.evaluate(() => {
    window.__downloads = []
    const blobs = new Map()
    const create = URL.createObjectURL.bind(URL)
    URL.createObjectURL = (blob) => { const url = create(blob); blobs.set(url, blob); return url }
    HTMLAnchorElement.prototype.click = function click() {
      const name = this.download
      blobs.get(this.href)?.arrayBuffer().then((buffer) => window.__downloads.push({ name, bytes: Array.from(new Uint8Array(buffer)) }))
    }
  })
  await page.keyboard.press('Control+Shift+X')
  await page.waitForSelector('.note-export-dialog', { timeout: 8000 })
  await page.locator('[data-format="pdf"]').click().catch(() => {})
  await page.locator('.note-export-dialog__body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.__downloads.length >= 1, null, { timeout: 60_000 })
  const download = await page.evaluate(() => window.__downloads[0])
  await page.waitForSelector('.note-export-dialog', { state: 'detached', timeout: 10_000 }).catch(() => {})
  return Uint8Array.from(download.bytes)
}

/** The pictures drawn on each page of an exported PDF: page number, the image's size and its box in page fractions. */
const exportedPictures = async (bytes) => {
  const { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } = pdfLib
  const doc = await PDFDocument.load(bytes)
  const found = []
  doc.getPages().forEach((pdfPage, index) => {
    const { width: pw, height: ph } = pdfPage.getSize()
    const xobjects = pdfPage.node.Resources()?.lookup(PDFName.of('XObject'))
    const images = new Map()
    for (const [name, ref] of xobjects?.entries() ?? []) {
      const object = doc.context.lookup(ref)
      if (object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image') {
        images.set(name.toString().slice(1), {
          width: object.dict.get(PDFName.of('Width'))?.asNumber?.() ?? Number(object.dict.get(PDFName.of('Width'))?.toString()),
          height: object.dict.get(PDFName.of('Height'))?.asNumber?.() ?? Number(object.dict.get(PDFName.of('Height'))?.toString()),
          filter: object.dict.get(PDFName.of('Filter'))?.toString() ?? '',
          raw: object.contents,
        })
      }
    }
    if (!images.size) return
    const contents = pdfPage.node.Contents()
    const streams = contents ? ('asArray' in contents ? contents.asArray().map((ref) => doc.context.lookup(ref)) : [contents]) : []
    const text = streams.map((stream) => Buffer.from(stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents?.() ?? []).toString('latin1')).join('\n')
    for (const match of text.matchAll(/([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) cm\s+\/(\S+)\s+Do/gu)) {
      const [a, b, c, d, e, f] = match.slice(1, 7).map(Number)
      const image = images.get(match[7])
      if (!image) continue
      // Upright pictures: a = width, d = -height (drawn top-down) or height; e, f the lower-left corner.
      const left = Math.min(e, e + a + c)
      const bottom = Math.min(f, f + b + d)
      found.push({ page: index + 1, ...image, u: left / pw, v: 1 - (bottom + Math.abs(d)) / ph, w: Math.abs(a) / pw, hFrac: Math.abs(d) / ph, b, c })
    }
  })
  return found
}

let pngBase64 = ''
let jpegBase64 = ''
let firstId = ''
let secondId = ''
let thirdId = ''
const positions = {}
try {
  // 1. Paste a PNG and a JPEG into page 6, drop one on page 7, move, resize, undo, zoom, delete, export.
  await session(async (page) => {
    await openFile(page, pdfName, 'Bio')
    await waitPdfRendered(page)
    await page.waitForSelector('.unified-paper.is-pdf-note.is-pdf-sized', { timeout: 30_000 })
    await scrollToPage(page, 6)
    await sleep(900)

    // PNG by Ctrl+V with the sheet focused (no click on a page yet: it lands in the middle of what is shown).
    pngBase64 = await makePicture(page, { type: 'image/png', width: 600, height: 400, color: '#2a7' })
    await pastePicture(page)
    await until(() => markerIds().length >= 1, 'the pasted PNG is attached to the companion', 20_000).catch(() => {})
    firstId = markerIds()[0] ?? ''
    ok('paste PNG: the picture is attached to the PDF note', Boolean(firstId), readFamd()?.markdown?.slice(0, 200))
    let state = await waitPictures(page, 1, 'the PNG shows on the sheet').catch(() => null) ?? await readPictures(page)
    const png = state?.pictures[0]
    ok('paste PNG: the picture is shown on the PDF note', Boolean(png?.visible && png.loaded), JSON.stringify(png))
    const pngSpot = onPage(state, png, 6)
    ok('paste PNG: it lands on page 6, the page in view', Boolean(pngSpot && pngSpot.cv > 0 && pngSpot.cv < 1 && pngSpot.cu > 0 && pngSpot.cu < 1), JSON.stringify(pngSpot))
    ok('paste PNG: it is in the visible part of the window', Boolean(png && state.view && png.y + png.h / 2 > state.view.top && png.y + png.h / 2 < state.view.bottom))
    ok('paste PNG: nothing covers it (above the PDF page)', png?.onTop === true)
    ok('paste PNG: a good size (15-75% of the page width)', Boolean(pngSpot && pngSpot.w > 0.15 && pngSpot.w < 0.76), pngSpot?.w)
    ok('paste PNG: aspect kept', Boolean(png && near(png.h / png.w, 400 / 600, 0.02)), png && png.h / png.w)
    ok('paste PNG: full resolution in the view', png?.natural?.w === 600 && png?.natural?.h === 400, JSON.stringify(png?.natural))
    const pngSheet = firstId ? readSheet(firstId) : null
    ok('paste PNG: stored anchored to page 6', pngSheet?.placement?.page === 6, JSON.stringify(pngSheet?.placement))
    const pngStored = pngSheet ? fs.readFileSync(path.join(profile.vault, pngSheet.sourceRelativePath)) : null
    ok('paste PNG: the stored file is the pasted PNG, byte for byte', Boolean(pngStored && sha(pngStored) === sha(Buffer.from(pngBase64, 'base64'))))
    await shot(page, 'pasted-png.png')

    // JPEG by Ctrl+V after a click low on page 6: it goes where the click was.
    await page.keyboard.press('Escape')
    await page.evaluate(() => {
      const view = document.querySelector('.paper-view')
      const rect = document.querySelector('[data-pdf-page="6"]').getBoundingClientRect()
      const port = view.getBoundingClientRect()
      view.scrollTop += rect.top + rect.height * 0.82 - (port.top + port.height * 0.6)
    })
    await sleep(500)
    const clickAt = await pagePoint(page, 6, 0.5, 0.82)
    await page.mouse.click(clickAt.x, clickAt.y)
    await sleep(300)
    jpegBase64 = await makePicture(page, { type: 'image/jpeg', width: 800, height: 600, color: '#c63' })
    await pastePicture(page)
    await until(() => markerIds().length >= 2, 'the pasted JPEG is attached', 20_000).catch(() => {})
    secondId = markerIds().find((id) => id !== firstId) ?? ''
    state = await waitPictures(page, 2, 'the JPEG shows on the sheet').catch(() => null) ?? await readPictures(page)
    const jpeg = state?.pictures.find((picture) => picture.id === secondId)
    const jpegSpot = onPage(state, jpeg, 6)
    ok('paste JPEG: shown on page 6', Boolean(jpeg?.visible && jpeg.loaded && jpegSpot && jpegSpot.cv > 0.5 && jpegSpot.cv < 1), JSON.stringify(jpegSpot))
    ok('paste JPEG: at the clicked spot (centre, kept on the page)', Boolean(jpegSpot && near(jpegSpot.cu, 0.5, 0.03) && near(jpegSpot.cv, 0.82, 0.03)), JSON.stringify(jpegSpot))
    const jpegSheet = secondId ? readSheet(secondId) : null
    ok('paste JPEG: stored as the original JPEG (no PNG re-encoding)', Boolean(jpegSheet && /\.jpe?g$/u.test(jpegSheet.sourceRelativePath)
      && sha(fs.readFileSync(path.join(profile.vault, jpegSheet.sourceRelativePath))) === sha(Buffer.from(jpegBase64, 'base64'))), jpegSheet?.sourceRelativePath)

    // Move the PNG by dragging it, then resize from its lower-right corner. (A fresh picture scrolls itself into
    // view: let that settle first.)
    await page.keyboard.press('Escape')
    await sleep(800)
    await page.evaluate((id) => document.querySelector(`[data-worksheet-id="${id}"] .sheet-image`)?.scrollIntoView({ block: 'center' }), firstId)
    await sleep(500)
    state = await readPictures(page)
    let first = state.pictures.find((picture) => picture.id === firstId)
    const before = onPage(state, first, 6)
    // A spot of the picture that nothing covers (a small window at scale 2 shows only part of it under the toolbar).
    const grab = await page.evaluate((id) => {
      const frame = document.querySelector(`[data-worksheet-id="${id}"] .sheet-image`)
      const rect = frame.getBoundingClientRect()
      for (const v of [0.5, 0.65, 0.8, 0.35, 0.2]) {
        for (const u of [0.3, 0.5, 0.7]) {
          const x = rect.left + rect.width * u
          const y = rect.top + rect.height * v
          if (frame.contains(document.elementFromPoint(x, y)) && frame.contains(document.elementFromPoint(x + 60, y - 40))) return { x, y }
        }
      }
      return { x: rect.left + rect.width * 0.3, y: rect.top + rect.height * 0.5 }
    }, firstId)
    await page.mouse.move(grab.x, grab.y)
    await page.mouse.down()
    for (let step = 1; step <= 8; step += 1) await page.mouse.move(grab.x + 7.5 * step, grab.y - 5 * step)
    await page.mouse.up()
    await sleep(1200)
    state = await readPictures(page)
    first = state.pictures.find((picture) => picture.id === firstId)
    const moved = onPage(state, first, 6)
    const host6 = state.pages['6']
    ok('move: the picture follows the pointer', Boolean(moved && near(moved.u - before.u, 60 / host6.w, 0.01) && near(moved.v - before.v, -40 / host6.h, 0.01)), JSON.stringify({ before, moved }))
    await until(() => near(readSheet(firstId).placement?.x ?? -1, moved.u, 0.01), 'the move is saved', 8000).catch(() => {})
    ok('move: saved to the worksheet', !near(moved.u, before.u, 0.001) && near(readSheet(firstId).placement?.x ?? -1, moved.u, 0.01) && readSheet(firstId).placement?.page === 6, JSON.stringify(readSheet(firstId).placement))
    await page.evaluate((id) => {
      const frame = document.querySelector(`[data-worksheet-id="${id}"] .sheet-image`)
      const view = document.querySelector('.paper-view')
      const rect = frame.getBoundingClientRect()
      const port = view.getBoundingClientRect()
      if (rect.bottom > port.bottom - 40) view.scrollTop += rect.bottom - port.bottom + 80
    }, firstId)
    await sleep(400)
    const handle = page.locator(`[data-worksheet-id="${firstId}"] .sheet-image-handle.is-se`)
    const handleBox = await handle.boundingBox()
    ok('resize: corner handles on the selected picture', Boolean(handleBox))
    if (handleBox) {
      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2)
      await page.mouse.down()
      for (let step = 1; step <= 8; step += 1) await page.mouse.move(handleBox.x + handleBox.width / 2 + 10 * step, handleBox.y + handleBox.height / 2 + 3 * step)
      await page.mouse.up()
      await sleep(1200)
    }
    state = await readPictures(page)
    first = state.pictures.find((picture) => picture.id === firstId)
    const resized = onPage(state, first, 6)
    ok('resize: wider, aspect kept, top-left corner stays', Boolean(resized && resized.w > moved.w + 40 / host6.w && near(first.h / first.w, 400 / 600, 0.02) && near(resized.u, moved.u, 0.005) && near(resized.v, moved.v, 0.005)), JSON.stringify({ moved, resized }))
    await until(() => near(readSheet(firstId).placement?.width ?? -1, resized.w, 0.01), 'the resize is saved', 8000).catch(() => {})
    ok('resize: saved to the worksheet', near(readSheet(firstId).placement?.width ?? -1, resized.w, 0.01), JSON.stringify(readSheet(firstId).placement))

    // Undo and redo the resize with the keyboard.
    await page.keyboard.press('Control+z')
    await sleep(500)
    state = await readPictures(page)
    const undone = onPage(state, state.pictures.find((picture) => picture.id === firstId), 6)
    ok('undo (Ctrl+Z): the resize is taken back', Boolean(undone && near(undone.w, moved.w, 0.005) && near(undone.u, moved.u, 0.005)), JSON.stringify(undone))
    await page.keyboard.press('Control+Shift+z')
    await sleep(500)
    state = await readPictures(page)
    const redone = onPage(state, state.pictures.find((picture) => picture.id === firstId), 6)
    ok('redo (Ctrl+Shift+Z): the resize is back', Boolean(redone && near(redone.w, resized.w, 0.005)), JSON.stringify(redone))
    await until(() => near(readSheet(firstId).placement?.width ?? -1, resized.w, 0.01), 'the redo is saved', 8000).catch(() => {})
    positions.first = { ...redone }
    positions.second = onPage(state, state.pictures.find((picture) => picture.id === secondId), 6)
    await shot(page, 'moved-resized.png')

    // Zoom in: both pictures keep their spot on page 6.
    // (A narrow window folds the zoom buttons away: press it through the DOM.)
    await page.evaluate(() => document.querySelector('button[aria-label="Vergrößern"]')?.click())
    await sleep(1500)
    await scrollToPage(page, 6)
    await sleep(600)
    state = await readPictures(page)
    const zoomed = onPage(state, state.pictures.find((picture) => picture.id === firstId), 6)
    ok('zoom: the picture stays at its spot on page 6', Boolean(zoomed && near(zoomed.u, positions.first.u, 0.006) && near(zoomed.v, positions.first.v, 0.006) && near(zoomed.w, positions.first.w, 0.006)), JSON.stringify({ zoomed, was: positions.first }))
    await page.keyboard.press('Control+0').catch(() => {})
    await sleep(1200)

    // Drag and drop of a picture file onto page 7.
    await scrollToPage(page, 7)
    await sleep(700)
    await makePicture(page, { type: 'image/png', width: 300, height: 300, color: '#36c' })
    const dropAt = await pagePoint(page, 7, 0.3, 0.4)
    await dropPicture(page, dropAt)
    await until(() => markerIds().length >= 3, 'the dropped picture is attached', 20_000).catch(() => {})
    thirdId = markerIds().find((id) => id !== firstId && id !== secondId) ?? ''
    state = await waitPictures(page, 3, 'the dropped picture shows').catch(() => null) ?? await readPictures(page)
    const dropped = onPage(state, state.pictures.find((picture) => picture.id === thirdId), 7)
    ok('drop: the picture lands centred on the drop point on page 7', Boolean(dropped && near(dropped.cu, 0.3, 0.02) && near(dropped.cv, 0.4, 0.02)), JSON.stringify(dropped))
    ok('drop: stored anchored to page 7', thirdId ? readSheet(thirdId).placement?.page === 7 : false)
    positions.third = dropped

    // Delete the dropped picture with the key, and bring it back from the undo toast.
    const third = state.pictures.find((picture) => picture.id === thirdId)
    if (third) {
      await page.mouse.click(third.x + third.w / 2, third.y + third.h / 2)
      await sleep(300)
      await page.keyboard.press('Delete')
      await sleep(700)
      state = await readPictures(page)
      ok('delete: the picture is gone from the sheet', !state.pictures.some((picture) => picture.id === thirdId))
      await page.locator('button', { hasText: 'Rückgängig' }).first().click({ timeout: 5000 }).catch(() => {})
      state = await waitPictures(page, 3, 'the picture is back').catch(() => null) ?? await readPictures(page)
      const back = onPage(state, state.pictures.find((picture) => picture.id === thirdId), 7)
      ok('delete: undo brings it back at its spot', Boolean(back && near(back.cu, dropped.cu, 0.01) && near(back.cv, dropped.cv, 0.01)), JSON.stringify(back))
    }

    // Owner 2026-12-03: pasting (Ctrl+V) and dropping is enough, the PDF toolbar has no picture button any more.
    // The file input behind the page's right-click menu ("Bild aus Datei") still imports a picture: an SVG (with a
    // script and an outside reference) becomes a plain PNG picture on the page in view.
    ok('no picture button in the PDF toolbar', (await page.locator('button[aria-label="Bild einfügen"]').count()) === 0)
    const svgFile = path.join(profile.temporary, 'Skizze.svg')
    fs.writeFileSync(svgFile, '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200" height="100"><script>window.__svgRan = true</script>'
      + '<image xlink:href="http://127.0.0.1:9/x.png" width="10" height="10"/><rect width="200" height="100" fill="#e33"/><circle cx="100" cy="50" r="30" fill="#fff"/></svg>')
    await page.evaluate(() => document.activeElement?.blur?.())
    await page.locator('input[data-pdf-picture-file]').setInputFiles(svgFile)
    await until(() => markerIds().length >= 4, 'the SVG is attached', 20_000).catch(() => {})
    const svgId = markerIds().find((id) => ![firstId, secondId, thirdId].includes(id)) ?? ''
    const svgSheet = svgId ? readSheet(svgId) : null
    ok('picture tool: the SVG is stored as a PNG picture', Boolean(svgSheet && svgSheet.mimeType === 'image/png' && /\.png$/u.test(svgSheet.sourceRelativePath)), svgSheet?.sourceRelativePath)
    ok('picture tool: on the page in view (7)', svgSheet?.placement?.page === 7, JSON.stringify(svgSheet?.placement))
    ok('picture tool: the SVG\'s script never ran', !(await page.evaluate(() => Boolean(window.__svgRan))))
    state = await waitPictures(page, 4, 'the SVG picture shows').catch(() => null) ?? await readPictures(page)
    const svgShown = state?.pictures.find((picture) => picture.id === svgId)
    ok('picture tool: shown, sharp (drawn larger than its 200 px)', Boolean(svgShown?.visible && svgShown.natural && svgShown.natural.w >= 1000 && near(svgShown.natural.h / svgShown.natural.w, 0.5, 0.01)), JSON.stringify(svgShown?.natural))
    if (svgShown) {
      await page.mouse.click(svgShown.x + svgShown.w / 2, svgShown.y + svgShown.h / 2)
      await page.keyboard.press('Delete')
      await sleep(600)
    }
    await page.evaluate(() => [...document.querySelectorAll('.toast button')].forEach((button) => { if (/Schliessen|Schließen/u.test(button.getAttribute('aria-label') ?? '')) button.click() }))
    await until(() => !markerIds().includes(svgId), 'the SVG is removed again', 8000).catch(() => {})

    // Export: the PDF has both pictures on page 6 at their spots, the JPEG as the original JPEG.
    await page.keyboard.press('Escape')
    const exported = await exportPdf(page).catch((error) => { ok('export ran', false, error.message); return null })
    if (exported) {
      const pictures = await exportedPictures(exported)
      const pngOut = pictures.find((picture) => picture.page === 6 && picture.width === 600 && picture.height === 400)
      const jpegOut = pictures.find((picture) => picture.page === 6 && picture.width === 800 && picture.height === 600)
      const dropOut = pictures.find((picture) => picture.page === 7 && picture.width === 300)
      ok('export: the PNG is on page 6 at full resolution', Boolean(pngOut), JSON.stringify(pictures.map(({ raw: _raw, ...rest }) => rest)).slice(0, 300))
      ok('export: the PNG is at its spot on the page', Boolean(pngOut && near(pngOut.u, positions.first.u, 0.01) && near(pngOut.v, positions.first.v, 0.01) && near(pngOut.w, positions.first.w, 0.01)), JSON.stringify({ out: pngOut && { u: pngOut.u, v: pngOut.v, w: pngOut.w }, screen: positions.first }))
      ok('export: the JPEG is on page 6, embedded as the original JPEG', Boolean(jpegOut && /DCTDecode/u.test(jpegOut.filter) && sha(Buffer.from(jpegOut.raw)) === sha(Buffer.from(jpegBase64, 'base64'))), jpegOut?.filter)
      ok('export: the JPEG is at its spot', Boolean(jpegOut && near(jpegOut.u, positions.second.u, 0.01) && near(jpegOut.v, positions.second.v, 0.01)), JSON.stringify({ out: jpegOut && { u: jpegOut.u, v: jpegOut.v }, screen: positions.second }))
      ok('export: the dropped picture is on page 7', Boolean(dropOut && near(dropOut.u + dropOut.w / 2, 0.3, 0.02)))
      ok('export: no picture on any other page', pictures.every((picture) => picture.page === 6 || picture.page === 7), pictures.map((picture) => picture.page).join(','))
    }
  })

  // 2. Restart: the tab comes back with its pictures at the same spots; opening writes nothing.
  const companionBefore = companionHash()
  const sheetsBefore = sheetsHash()
  await session(async (page) => {
    await page.waitForSelector('.unified-paper.is-pdf-note', { timeout: 60_000 })
    await waitPdfRendered(page).catch(() => {})
    await scrollToPage(page, 6)
    await sleep(1500)
    let state = await waitPictures(page, 3, 'pictures after restart').catch(() => null) ?? await readPictures(page)
    const first = onPage(state, state?.pictures.find((picture) => picture.id === firstId), 6)
    ok('restart: the PNG is back at its spot on page 6', Boolean(first && near(first.u, positions.first.u, 0.006) && near(first.v, positions.first.v, 0.006) && near(first.w, positions.first.w, 0.006)), JSON.stringify({ first, was: positions.first }))
    const second = onPage(state, state?.pictures.find((picture) => picture.id === secondId), 6)
    ok('restart: the JPEG is back at its spot', Boolean(second && near(second.u, positions.second.u, 0.006) && near(second.v, positions.second.v, 0.006)))
    ok('restart: the picture is on top of the PDF page', state?.pictures.find((picture) => picture.id === firstId)?.onTop === true)
    await page.reload()
    await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 90_000 })
    await page.waitForSelector('.unified-paper.is-pdf-note.is-pdf-sized', { timeout: 60_000 })
    await scrollToPage(page, 7)
    await sleep(1500)
    state = await waitPictures(page, 3, 'pictures after reload').catch(() => null) ?? await readPictures(page)
    const third = onPage(state, state?.pictures.find((picture) => picture.id === thirdId), 7)
    ok('reload: the dropped picture is back on page 7', Boolean(third && near(third.cu, positions.third.cu, 0.006) && near(third.cv, positions.third.cv, 0.006)), JSON.stringify(third))
    // Side pages: the pictures stay on their PDF page.
    const side = page.locator('button[aria-label="Leere Seiten daneben"]').first()
    if (await side.isVisible().catch(() => false)) {
      await side.click()
      await sleep(2000)
      await scrollToPage(page, 6)
      await sleep(800)
      state = await readPictures(page)
      const withSide = onPage(state, state?.pictures.find((picture) => picture.id === firstId), 6)
      ok('side pages on: the picture stays at its spot on page 6', Boolean(withSide && near(withSide.u, positions.first.u, 0.006) && near(withSide.v, positions.first.v, 0.006)), JSON.stringify(withSide))
      await shot(page, 'side-pages.png')
      await side.click()
      await sleep(1500)
    }
  })
  ok('restart and reload write neither the companion nor the pictures', companionHash() === companionBefore && sheetsHash() === sheetsBefore)

  // 3. A picture pasted by an older build: stored in paper widths from the sheet's top (no page). It shows at once,
  // on the page that spot is on, and opening the note writes nothing.
  const legacyId = '0f7c4e1a-1111-4c2b-9d3e-5a6b7c8d9e0f'
  const legacyY = 9.2
  fs.writeFileSync(path.join(sheets, `${legacyId}.png`), Buffer.from(pngBase64, 'base64'))
  const now = new Date().toISOString()
  fs.writeFileSync(path.join(sheets, `${legacyId}.json`), `${JSON.stringify({
    schemaVersion: 1, id: legacyId, title: 'Bild', kind: 'image', mimeType: 'image/png',
    sourceRelativePath: `.fanotes/worksheets/${legacyId}.png`, dataRelativePath: `.fanotes/worksheets/${legacyId}.json`,
    createdAt: now, updatedAt: now, textBoxes: [], highlights: [], placement: { x: 0.3, y: legacyY, width: 0.4 }, aspect: 400 / 600,
  }, null, 2)}\n`)
  {
    const parsed = readFamd()
    // As the older build saved it: the marker in the text and the id in the payload's list.
    const markdown = `${parsed.markdown.replace(/\s*$/u, '')}\n<!-- fanotes-worksheet:${legacyId} -->\n`
    fs.writeFileSync(companion, famd.serializeFamd(markdown, { ...parsed.payload, worksheets: [...(parsed.payload.worksheets ?? []), legacyId] }))
  }
  const legacyBefore = sheetsHash()
  const companionLegacy = companionHash()
  await session(async (page) => {
    await page.waitForSelector('.unified-paper.is-pdf-note.is-pdf-sized', { timeout: 60_000 })
    await sleep(1500)
    const expected = await page.evaluate((y) => {
      const paper = document.querySelector('.unified-paper.is-pdf-note')
      const probe = document.createElement('div')
      probe.style.cssText = 'position:absolute;left:0;top:0;width:var(--paper-width,900px);height:0'
      paper.appendChild(probe)
      const rect = probe.getBoundingClientRect()
      probe.remove()
      const top = rect.top + y * rect.width
      const pages = [...paper.querySelectorAll('[data-pdf-page]')].map((node) => ({ page: Number(node.getAttribute('data-pdf-page')), rect: node.getBoundingClientRect() }))
      const hit = pages.find((item) => top >= item.rect.top && top <= item.rect.bottom + 16)
      return hit ? { page: hit.page, v: (top - hit.rect.top) / hit.rect.height } : null
    }, legacyY)
    ok('legacy: the old placement is on a PDF page', Boolean(expected), JSON.stringify(expected))
    if (expected) {
      await scrollToPage(page, expected.page)
      await sleep(1000)
      const state = await waitPictures(page, 4, 'the legacy picture shows').catch(() => null) ?? await readPictures(page)
      const legacy = state?.pictures.find((picture) => picture.id === legacyId)
      const spot = onPage(state, legacy, expected.page)
      ok('legacy: the picture pasted by an older build is shown', Boolean(legacy?.visible && legacy.loaded), JSON.stringify(legacy))
      ok('legacy: on the page the old placement points at, at that height', Boolean(spot && near(spot.v, expected.v, 0.03) && spot.cu > 0.2 && spot.cu < 0.8), JSON.stringify({ spot, expected }))
      await shot(page, 'legacy.png')
    }
  })
  ok('legacy: opening wrote neither the picture nor the companion', sheetsHash() === legacyBefore && companionHash() === companionLegacy,
    `${sheetsHash() === legacyBefore ? '' : `pictures changed: ${JSON.stringify(readSheet(legacyId)).slice(0, 300)}`} ${companionHash() === companionLegacy ? '' : `companion changed: ${JSON.stringify(readFamd()?.payload?.worksheets)} ${JSON.stringify(readFamd()?.markdown).slice(0, 300)}`}`)

  // 4. The X11 clipboard: a screenshot tool's image/png, then a file copied in the file manager (text/uri-list).
  if (!xclip) {
    console.log('pdf pictures: X11 clipboard part skipped (no xclip)')
  } else {
    const shotFile = path.join(profile.temporary, 'screenshot.png')
    fs.writeFileSync(shotFile, Buffer.from(pngBase64, 'base64'))
    const photoFile = path.join(profile.home, 'Foto vom Handy.jpg')
    fs.writeFileSync(photoFile, Buffer.from(jpegBase64, 'base64'))
    const clips = []
    const offer = (type, input) => {
      const [display, xauthority] = fs.readFileSync(displayFile, 'utf8').split('\n')
      const child = spawn(xclip, ['-selection', 'clipboard', '-t', type, '-i', ...(input.file ? [input.file] : [])], { env: { ...process.env, DISPLAY: display, XAUTHORITY: xauthority }, stdio: [input.text ? 'pipe' : 'ignore', 'ignore', 'ignore'] })
      if (input.text) child.stdin.end(input.text)
      clips.push(child)
    }
    try {
      await session(async (page) => {
        await page.waitForSelector('.unified-paper.is-pdf-note.is-pdf-sized', { timeout: 60_000 })
        await scrollToPage(page, 9)
        await sleep(1200)
        const before = markerIds().length
        offer('image/png', { file: shotFile })
        await sleep(600)
        const at = await pagePoint(page, 9, 0.5, 0.3)
        await page.mouse.click(at.x, at.y)
        await page.keyboard.press('Control+v')
        await until(() => markerIds().length > before, 'the X11 clipboard picture is attached', 15_000).catch(() => {})
        const id = markerIds().find((item) => item !== legacyId && ![firstId, secondId, thirdId].includes(item))
        ok('X11 clipboard image/png (Ctrl+V): attached', Boolean(id))
        const state = await waitPictures(page, before + 1, 'the X11 picture shows').catch(() => null) ?? await readPictures(page)
        const spot = onPage(state, state?.pictures.find((picture) => picture.id === id), 9)
        ok('X11 clipboard image/png: shown on page 9 at the clicked spot', Boolean(spot && near(spot.cu, 0.5, 0.03) && near(spot.cv, 0.3, 0.05)), JSON.stringify(spot))
        await page.keyboard.press('Escape')
        const count = markerIds().length
        offer('text/uri-list', { text: `file://${photoFile.split('/').map(encodeURIComponent).join('/')}\r\n` })
        await sleep(600)
        const at2 = await pagePoint(page, 9, 0.5, 0.75)
        await page.mouse.click(at2.x, at2.y)
        await page.keyboard.press('Control+v')
        await until(() => markerIds().length > count, 'the copied file is attached', 15_000).catch(() => {})
        const fileId = markerIds().find((item) => item !== id && item !== legacyId && ![firstId, secondId, thirdId].includes(item))
        ok('copied picture file (text/uri-list, Ctrl+V): placed on the page', Boolean(fileId))
        if (fileId) ok('copied picture file: stored as the original JPEG', sha(fs.readFileSync(path.join(profile.vault, readSheet(fileId).sourceRelativePath))) === sha(Buffer.from(jpegBase64, 'base64')))
        // The page's right-click menu: "Bild einfügen" puts the clipboard picture where the click was.
        await page.keyboard.press('Escape')
        const known = markerIds()
        offer('image/png', { file: shotFile })
        await sleep(600)
        const at3 = await pagePoint(page, 9, 0.3, 0.5)
        await page.mouse.click(at3.x, at3.y, { button: 'right' })
        const item = page.getByRole('menuitem', { name: 'Bild einfügen' })
        ok('right-click on a PDF page opens the menu with "Bild einfügen"', await item.isVisible({ timeout: 3000 }).catch(() => false))
        await item.click({ timeout: 3000 }).catch(() => {})
        await until(() => markerIds().length > known.length, 'the menu paste is attached', 15_000).catch(() => {})
        const menuId = markerIds().find((entry) => !known.includes(entry))
        const after = await waitPictures(page, known.length - 0, 'the menu picture shows').catch(() => null) ?? await readPictures(page)
        const menuSpot = onPage(after, after?.pictures.find((picture) => picture.id === menuId), 9)
        ok('menu paste: the picture lands at the right-clicked spot', Boolean(menuSpot && near(menuSpot.cu, 0.3, 0.03) && near(menuSpot.cv, 0.5, 0.05)), JSON.stringify(menuSpot))
        await shot(page, 'x11-clipboard.png')
      })
    } finally {
      for (const child of clips) { try { child.kill() } catch { /* gone */ } }
    }
  }
} catch (error) {
  ok('flow ran', false, error instanceof Error ? error.stack ?? error.message : String(error))
} finally {
  profile.dispose()
}

console.log(`pdf pictures: ${count() - failed()}/${count()} passed${scale !== 1 ? ` (scale ${scale})` : ''}`)
process.exit(failed() ? 1 : 0)
