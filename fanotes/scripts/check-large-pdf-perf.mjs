// Long and scanned PDFs must stay responsive: text recognition waits for quiet input and reads no more
// pages than it will use, zoomed page bitmaps stay bounded, and page boxes are neither re-rendered nor
// animated all at once.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (...parts) => readFileSync(join(root, ...parts), 'utf8')
const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

try {
  const { PDF_FULL_DETAIL_PIXEL_BUDGET, planPdfPagePaint } = await server.ssrLoadModule('/src/lib/pdfDocument.ts')
  const view = { viewWidth: 1200, viewHeight: 800, scrollLeft: 900, scrollTop: 1500, pageOffsetLeft: 0, pageOffsetTop: 0 }
  const detailFor = (dpr, viewZoom) => planPdfPagePaint(
    { cssWidth: 900, cssHeight: 1273, rotation: 0, dpr, viewZoom, view },
    { baseKey: '', detail: null },
  ).detail
  const moderate = detailFor(1, 2)
  assert.deepEqual([moderate.box.cssWidth, moderate.box.cssHeight], [900, 1273], 'a moderate zoom keeps the whole page sharp')
  for (const [dpr, zoom] of [[2, 3], [2, 5], [1, 5], [3, 2]]) {
    const detail = detailFor(dpr, zoom)
    assert.ok(detail.box.pixelWidth * detail.box.pixelHeight < PDF_FULL_DETAIL_PIXEL_BUDGET, `${dpr}x at zoom ${zoom} stays inside the budget`)
    assert.ok(detail.box.cssWidth < 900 || detail.box.cssHeight < 1273, `${dpr}x at zoom ${zoom} paints the viewport window`)
    assert.ok(detail.box.pixelWidth / detail.box.cssWidth >= dpr * zoom * 0.92, `${dpr}x at zoom ${zoom} keeps device pixels`)
  }

  const listeners = new Map()
  const documentStub = { hidden: false }
  globalThis.window = { addEventListener: (type, listener) => listeners.set(type, listener), setTimeout, fanotes: {} }
  globalThis.document = documentStub
  const { inputQuietWait, waitForQuietInput } = await server.ssrLoadModule('/src/lib/inputQuiet.ts')
  assert.equal(inputQuietWait(1_000, 900, 500), 400)
  assert.equal(inputQuietWait(2_000, 900, 500), 0)
  let done = false
  const waiting = waitForQuietInput(() => false, 250).then(() => { done = true })
  for (let index = 0; index < 4; index += 1) {
    await sleep(100)
    listeners.get('wheel')()
  }
  assert.equal(done, false, 'background work waits while the reader scrolls')
  await waiting
  let cancelled = false
  listeners.get('keydown')()
  const dropped = waitForQuietInput(() => cancelled, 60_000)
  cancelled = true
  await dropped

  // A hidden window never waits, so the scan below runs straight through.
  documentStub.hidden = true
  const { runLocalPdfOcr } = await server.ssrLoadModule('/src/lib/pdfOcrRun.ts')
  const scanned = async (textOfPage) => {
    const readPages = []
    let readAtStart = 0
    await runLocalPdfOcr({
      path: 'Buch.pdf',
      size: 1,
      stamp: '00000000',
      pdf: {
        numPages: 500,
        getPage: async (number) => {
          readPages.push(number)
          return { getTextContent: async () => ({ items: [{ str: textOfPage(number) }] }), cleanup: () => {} }
        },
      },
      signal: { cancelled: () => readAtStart > 0 },
      onPages: () => {},
      onState: (running) => { if (running) readAtStart = readPages.length },
    })
    return readAtStart || readPages.length
  }
  assert.equal(await scanned(() => ''), 60, 'a long scan is only looked at up to the recognition cap')
  assert.equal(await scanned(() => 'Diese Seite hat einen eigenen Text.'), 500, 'a text PDF needs no recognition')

  const component = read('src', 'components', 'PdfNoteView.tsx')
  assert.match(component, /const PdfPage = memo\(function PdfPage\(/u)
  assert.match(component, /quotes=\{pageQuotes\.get\(page\) \?\? NO_QUOTES\}/u, 'unmarked pages keep one quotes list')
  assert.match(component, /\}, SHOW_DELAY_MS\)/u, 'pages flown past are not painted')
  // A page larger than the viewport has an intersection ratio below 1 %: threshold 0 keeps it "visible" at 800 % on a
  // 2x screen, and a busy frame delivers several entries, the newest one counts.
  assert.match(component, /threshold: \[0, 0\.01, /u, 'a huge zoomed page stays mounted while any of it is on screen')
  assert.match(component, /const latest = entries\[entries\.length - 1\]/u, 'the newest intersection entry decides, so flown-past pages unmount')
  const motion = read('src', 'motion.css')
  assert.match(motion, /:root\.motion-off :is\(\.pdf-note-pages, \.pdf-note-pages \*, \.pdf-note-sidebar \*\) \{ transition-property: none !important; \}/u)
  assert.match(motion, /\.pdf-note-pages, \.pdf-note-pages \*, \.pdf-note-sidebar \* \{ transition-property: none !important; \}\n\}/u)
  console.log('large-pdf-perf: ok')
} finally {
  await server.close()
}
