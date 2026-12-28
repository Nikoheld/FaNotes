import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'

// PDF toolbar zoom is the sheet camera: "Breite" fills the viewport width on
// first open (no empty stage beside a 900px column), "Seite" shows one whole
// page, ± step the camera, and a user's own zoom is never re-fitted.

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

const {
  PDF_FIT_GUTTER,
  clampPdfZoom,
  pdfColumnCentreScrollLeft,
  pdfFitPageZoom,
  pdfFitWidthZoom,
  pdfPageInView,
  pdfPageTopScrollTop,
  pdfScrollTopWithoutGap,
  pdfZoomModeForZoom,
  pdfZoomStep,
} = await server.ssrLoadModule('/src/lib/pdfCamera.ts')
const {
  PAPER_CENTRED_ATTR,
  PDF_PAGE_COLUMN_SELECTOR,
  centredScrollLeftForPage,
  paperSidewaysPanHeld,
  syncPaperCentreHold,
} = await server.ssrLoadModule('/src/lib/paperView.ts')

// --- fit factors --------------------------------------------------------------
// 1600px window: 1252px scroller, 820px page column (900px paper − 2 × 18px + border).
const wide = { viewWidth: 1252, viewHeight: 860, columnWidth: 820, pageHeight: 1176, min: 0.25, max: 5 }
assert.equal(pdfFitWidthZoom(wide), 1.483, 'fit width fills the viewport minus the gutters')
assert.equal((1252 - 2 * PDF_FIT_GUTTER) / 1.483 > 819 && (1252 - 2 * PDF_FIT_GUTTER) / 1.483 < 821, true)
assert.equal(pdfFitPageZoom(wide), 0.701, 'fit page is the tighter (height) fit')
assert.equal(pdfFitPageZoom({ ...wide, viewHeight: 4000 }), 1.483, 'a very tall viewport: fit page = fit width')
assert.equal(pdfFitWidthZoom({ ...wide, viewWidth: 952 }), 1.117, 'narrower window → smaller fit')
assert.equal(pdfFitWidthZoom({ ...wide, columnWidth: 0 }), 1, 'unmeasured column → 1')
assert.equal(pdfFitWidthZoom({ ...wide, viewWidth: 20000 }), 5, 'clamped to the zoom max')
assert.equal(pdfFitWidthZoom({ ...wide, viewWidth: 40 }), 0.25, 'clamped to the zoom min')
assert.equal(pdfFitPageZoom({ ...wide, pageHeight: 0 }), 1.483, 'no page box yet → width fit')

// --- clamp / step / mode ------------------------------------------------------
assert.equal(clampPdfZoom(1.48349, 0.25, 5), 1.483)
assert.equal(clampPdfZoom(Number.NaN, 0.25, 5), 1)
assert.equal(clampPdfZoom(9, 0.25, 5), 5)
assert.equal(pdfZoomStep(1.483, 1, 0.25, 5), 1.78, '+ is one multiplicative step, rounded to 1/100')
assert.equal(pdfZoomStep(1.78, -1, 0.25, 5), 1.48, '− undoes a + up to label rounding')
assert.equal(pdfZoomStep(4.9, 1, 0.25, 5), 5, 'never past the max')
assert.equal(pdfZoomStep(0.26, -1, 0.25, 5), 0.25, 'never below the min')
const fit = { width: 1.483, page: 0.701 }
assert.equal(pdfZoomModeForZoom(1.483, fit), 'fit-width')
assert.equal(pdfZoomModeForZoom(1.4801, fit), 'fit-width', 'within 1/1000 rounding tolerance')
assert.equal(pdfZoomModeForZoom(0.701, fit), 'fit-page')
assert.equal(pdfZoomModeForZoom(1.78, fit), 'custom')
assert.equal(pdfZoomModeForZoom(1, fit), 'custom', '100% is a custom zoom for a PDF')

// --- camera scroll after a fit -----------------------------------------------
// Column visually 1216px wide starting 18px into a 1252px scroller: already centred.
assert.equal(pdfColumnCentreScrollLeft({ clientWidth: 1252, scrollLeft: 1133 }, 300, { left: 318, width: 1216 }), 1133)
// Column starts 218px in: shift the camera right by 200px.
assert.equal(pdfColumnCentreScrollLeft({ clientWidth: 1252, scrollLeft: 1133 }, 300, { left: 518, width: 1216 }), 1333)
assert.equal(pdfColumnCentreScrollLeft({ clientWidth: 1252, scrollLeft: 100 }, 0, { left: -2000, width: 1216 }), 0, 'never negative')
assert.equal(pdfColumnCentreScrollLeft({ clientWidth: 0, scrollLeft: 7 }, 0, { left: 0, width: 0 }), 7, 'unmeasured → unchanged')
// Page top 184px above the viewport top: scroll up so it sits one gutter below it.
assert.equal(pdfPageTopScrollTop({ scrollTop: 1041 }, 100, { top: -84 }), 839)
assert.equal(pdfPageTopScrollTop({ scrollTop: 5 }, 100, { top: 90 }), 0, 'never negative')

// Below the point where the sheet fills the window, centre the page column
// even if the write plane is still wider than the viewport.
assert.equal(PDF_PAGE_COLUMN_SELECTOR, '.pdf-note-pages')
const narrowColumn = centredScrollLeftForPage(
  { clientWidth: 1190, scrollLeft: 200 },
  0,
  { left: 400, width: 574 },
)
assert.equal(narrowColumn, 292, 'a sheet narrower than the window moves to the middle')
const widePlaneStays = centredScrollLeftForPage(
  { clientWidth: 1190, scrollLeft: 240 },
  0,
  { left: 40, width: 1600 },
)
assert.equal(widePlaneStays, 240, 'a page wider than the window keeps its pan')

// --- a held sheet takes no sideways pan ---------------------------------------
{
  const attributes = new Map()
  let pageWidth = 574
  const column = { getBoundingClientRect: () => ({ left: 400 - scroller.scrollLeft + 200, width: pageWidth }) }
  const scroller = {
    clientWidth: 1190,
    scrollLeft: 200,
    getBoundingClientRect: () => ({ left: 0 }),
    querySelector: () => column,
    getAttribute: (name) => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: (name) => attributes.delete(name),
  }
  assert.equal(paperSidewaysPanHeld(scroller), false, 'nothing is held before the sheet is measured')
  assert.equal(syncPaperCentreHold(scroller, null, true), true)
  assert.equal(attributes.get(PAPER_CENTRED_ATTR), '574')
  assert.equal(scroller.scrollLeft, 292, 'a sheet that gets held is centred')
  assert.equal(paperSidewaysPanHeld(scroller), true)
  assert.equal(paperSidewaysPanHeld(scroller, 2), true, 'a pinch that keeps the sheet inside the window')
  assert.equal(paperSidewaysPanHeld(scroller, 2.2), false, 'a pinch past the window pans again')
  assert.equal(syncPaperCentreHold(scroller, null, false), false, 'a typed note at 100% pans freely')
  assert.equal(attributes.has(PAPER_CENTRED_ATTR), false)
  syncPaperCentreHold(scroller, null, true)
  pageWidth = 1600
  assert.equal(syncPaperCentreHold(scroller, null, true), false, 'a page wider than the window pans')
  assert.equal(paperSidewaysPanHeld(scroller), false)
}

// --- wiring ------------------------------------------------------------------
const here = dirname(fileURLToPath(import.meta.url))
const pdfView = readFileSync(join(here, '../src/components/PdfNoteView.tsx'), 'utf8')
const paperViewSource = readFileSync(join(here, '../src/lib/paperView.ts'), 'utf8')
const paperViewUi = readFileSync(join(here, '../src/components/PaperView.tsx'), 'utf8')
assert.match(paperViewSource, /PDF_PAGE_COLUMN_SELECTOR/, 'zoom centres the PDF page column, not the wide plane')
assert.match(paperViewUi, /syncPaperCentreHold\(scroller, plane, true, pointerHeld\)/, 'a scroll while the sheet fits the window keeps it centred')
assert.match(paperViewUi, /if \(!sidewaysHeld\(\)\) root\.scrollLeft -= dx/u, 'two fingers do not pan a held sheet sideways')
assert.match(paperViewUi, /if \(!sidewaysHeld\(\)\) root\.scrollLeft = left - step\.dx/u, 'nor does the coast after them')
assert.match(readFileSync(join(here, '../src/components/DrawingBoard.tsx'), 'utf8'), /if \(dx && !paperSidewaysPanHeld\(scroller\)\) scroller\.scrollLeft -= dx/u, 'nor one finger in pen mode')
assert.match(pdfView, /const camera = usePaperView\(\)/u, 'the PDF view reads the sheet camera')
assert.match(pdfView, /style=\{\{ width: cameraHosted \? '100%' : `\$\{Math\.round\(appliedScale \* 100\)\}%` \}\}/u, 'camera-hosted column keeps its layout width (ink is 0–1 of the paper)')
assert.match(pdfView, /if \(cam\) \{\s*\/\/ First open/u, 'first open fits the column')
assert.match(pdfView, /applyCameraZoom\(measured\.width, 'fit-width', \{ pageTop: currentPageRef\.current \}\)/u, 'first open: fit width, start page at the top')
assert.match(pdfView, /if \(\(cam \? cam\.recalled : remembered\) && !\(cam && remembered\?\.fit\)\) \{/u, 'a remembered camera is never re-fitted, unless it was a fit')
assert.match(pdfView, /const derived = pdfZoomModeForZoom\(cameraZoom, fit\)/u, 'wheel/pinch/HUD zoom shows as the toolbar mode')
assert.match(pdfView, /if \(mode === 'fit-width'\) applyCameraZoom\(fit\.width, 'fit-width', \{ hold: 'top' \}\)/u, 'fit modes follow a viewport resize')
assert.match(pdfView, /\{loading && !pdf && <div className="pdf-note-status">/u, 'loading placeholder leaves the flow once the document exists')
const app = readFileSync(join(here, '../src/App.tsx'), 'utf8')
assert.match(app, /viewKey=\{`split:\$\{splitTab\.path\}`\}[^>]*?store=\{splitPaperViewStore\}/u, 'the second pane has its own camera, so its first open fits too')
const paperView = readFileSync(join(here, '../src/components/PaperView.tsx'), 'utf8')
assert.match(paperView, /zoomTo: \(zoom: number, originClient\?: \{ x: number; y: number \}\) => void/u, 'camera exposes absolute zoom')
assert.match(paperView, /setRecalled\(remembered !== null\)/u, 'camera reports whether a memory came back')
const css = readFileSync(join(here, '../src/styles.css'), 'utf8')
assert.match(css, /\.paper-view\.unified-note-view\[data-page-centred\] \{ overflow-x: hidden; \}/u, 'the wheel and native touch do not pan a held sheet sideways')
assert.match(css, /\.unified-note-view\.is-pdf-note \.paper-sheet-plane \{\s*background: var\(--shell-bg-elevated\);/u, 'one stage colour around PDF pages')

// A PDFium frame read from the pipe 64 KiB at a time used to be concatenated
// onto everything already buffered, once per read: a 73 MB zoom window took
// about 20 s. Frames cut at odd offsets must still arrive byte for byte.
{
  const { createPdfiumHost } = createRequire(import.meta.url)('../electron/pdfium.cjs')
  const encodeFrame = (header, payload = Buffer.alloc(0)) => {
    const json = Buffer.from(JSON.stringify(header))
    const frame = Buffer.alloc(8 + json.length + payload.length)
    frame.writeUInt32LE(json.length, 0)
    json.copy(frame, 4)
    frame.writeUInt32LE(payload.length, 4 + json.length)
    if (payload.length) payload.copy(frame, 8 + json.length)
    return frame
  }
  const readFrames = (buffer) => {
    const frames = []
    let offset = 0
    while (buffer.length >= offset + 4) {
      const headerLength = buffer.readUInt32LE(offset)
      if (buffer.length < offset + 8 + headerLength) break
      const payloadLength = buffer.readUInt32LE(offset + 4 + headerLength)
      const end = offset + 8 + headerLength + payloadLength
      if (buffer.length < end) break
      frames.push(JSON.parse(buffer.toString('utf8', offset + 4, offset + 4 + headerLength)))
      offset = end
    }
    return { frames, rest: buffer.subarray(offset) }
  }
  const chunkedSidecar = (payload, cut) => {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => {}
    let buffered = Buffer.alloc(0)
    child.stdin.on('data', (chunk) => {
      buffered = Buffer.concat([buffered, chunk])
      const parsed = readFrames(buffered)
      buffered = Buffer.from(parsed.rest)
      for (const header of parsed.frames) {
        const reply = header.op === 'render'
          ? encodeFrame({ id: header.id, ok: true, width: payload.length / 4, height: 1 }, payload)
          : encodeFrame({ id: header.id, ok: true })
        for (let offset = 0, index = 0; offset < reply.length; index += 1) {
          const size = Math.max(1, Math.min(reply.length - offset, cut(index)))
          child.stdout.write(reply.subarray(offset, offset + size))
          offset += size
        }
      }
    })
    return child
  }
  const patterned = (bytes) => {
    const out = Buffer.allocUnsafe(bytes)
    for (let index = 0; index < bytes; index += 1) out[index] = (index * 31 + (index >>> 12)) & 255
    return out
  }
  const stub = join(mkdtempSync(join(tmpdir(), 'fanotes-pdfium-')), 'fanotes-pdfium')
  writeFileSync(stub, '#!/bin/sh\nexit 0\n')
  chmodSync(stub, 0o755)
  process.env.FANOTES_PDFIUM_BIN = stub
  const request = (key) => ({
    key, pageIndex: 0, pixelWidth: 1, pixelHeight: 1, pagePixelWidth: 1, pagePixelHeight: 1,
    originX: 0, originY: 0, rotation: 0, password: '', readBytes: async () => Buffer.from('%PDF'),
  })
  const small = patterned(4 * 4099)
  const sizes = [1, 2, 3, 5, 7, 11, 13, 4096, 1, 9000]
  const oddHost = createPdfiumHost(() => chunkedSidecar(small, (index) => sizes[index % sizes.length]))
  for (let pass = 0; pass < 3; pass += 1) {
    const result = await oddHost.renderPdfPage(request('odd.pdf'))
    assert.equal(Buffer.compare(result.rgba, small), 0, 'a frame cut at odd offsets keeps every byte')
  }
  // 5400 × 3400 RGBA: the window a zoom-3 page asks for at DPR 2.
  const window = patterned(5400 * 3400 * 4)
  const pipeHost = createPdfiumHost(() => chunkedSidecar(window, () => 64 * 1024))
  const started = performance.now()
  const result = await pipeHost.renderPdfPage(request('zoom.pdf'))
  const elapsed = performance.now() - started
  assert.equal(Buffer.compare(result.rgba, window), 0, 'a 73 MB window keeps every byte')
  assert.ok(elapsed < 3_000, `a 73 MB frame read 64 KiB at a time is copied once, not per read (took ${elapsed.toFixed(0)} ms)`)
}

// PDFium bytes that own their buffer reach ImageData without another copy.
// A view into a larger buffer, or a shared one, is still copied, because
// ImageData takes only a whole plain ArrayBuffer.
{
  const { rasterizePdfPage } = await server.ssrLoadModule('/src/lib/pdfiumRaster.ts')
  const previousWindow = globalThis.window
  let reply = null
  globalThis.window = { fanotes: { renderPdfPage: async () => reply } }
  const request = { path: 'a.pdf', pageIndex: 0, pixelWidth: 2, pixelHeight: 1, pagePixelWidth: 2, pagePixelHeight: 1, originX: 0, originY: 0, rotation: 0 }
  try {
    const owned = new Uint8Array([1, 2, 3, 255, 4, 5, 6, 255])
    reply = { width: 2, height: 1, rgba: owned }
    const viewed = await rasterizePdfPage(request)
    assert.ok(viewed instanceof Uint8ClampedArray)
    assert.equal(viewed.buffer, owned.buffer, 'bytes that own their buffer are not copied again')
    assert.deepEqual([...viewed], [1, 2, 3, 255, 4, 5, 6, 255])
    const backing = new Uint8Array(16)
    backing.set([9, 9, 9, 255, 8, 8, 8, 255], 4)
    reply = { width: 2, height: 1, rgba: backing.subarray(4, 12) }
    const copied = await rasterizePdfPage(request)
    assert.notEqual(copied.buffer, backing.buffer, 'a view into a larger buffer is copied out')
    assert.deepEqual([...copied], [9, 9, 9, 255, 8, 8, 8, 255])
    const shared = new Uint8Array(new SharedArrayBuffer(8))
    shared.set([7, 7, 7, 255, 6, 6, 6, 255])
    reply = { width: 2, height: 1, rgba: shared }
    const unshared = await rasterizePdfPage(request)
    assert.ok(unshared.buffer instanceof ArrayBuffer, 'a shared buffer is copied into a plain one')
    reply = { width: 3, height: 1, rgba: owned }
    assert.equal(await rasterizePdfPage(request), null, 'a size that does not match the bytes is refused')
  } finally {
    globalThis.window = previousWindow
  }
}

// Nothing is above the first page: room between it and the top of the view is closed, any other place is kept.
assert.equal(pdfScrollTopWithoutGap({ scrollTop: 40 }, 55, { top: 197, height: 520 }), 40 + 197 - 55 - PDF_FIT_GUTTER)
assert.equal(pdfScrollTopWithoutGap({ scrollTop: 40 }, 55, { top: 55 + PDF_FIT_GUTTER, height: 520 }), 40)
assert.equal(pdfScrollTopWithoutGap({ scrollTop: 900 }, 55, { top: -400, height: 520 }), 900)
assert.equal(pdfScrollTopWithoutGap({ scrollTop: 40 }, 55, { top: 197, height: 0 }), 40, 'a page without a size moves nothing')

// The page number names the page that is seen best. Pages of 1000 px with a gap of 10, a window of 600 px.
{
  const at = (scroll, current, height = 1000, window = 600) => pdfPageInView(20, (index) => ({ top: index * (height + 10) - scroll, bottom: index * (height + 10) + height - scroll }), 0, window, current)
  assert.equal(at(0, 1), 1)
  assert.equal(at(600, 1), 1, 'page 1 still fills more')
  assert.equal(at(800, 1), 2)
  assert.equal(at(1010 * 19, 1), 20)
  assert.equal(at(0, 1, 250), 1, 'two whole pages in view: the current one stays')
  assert.equal(at(0, 2, 250), 2, 'two whole pages in view: the current one stays')
}

await server.close()
console.log('pdf-camera ok')
