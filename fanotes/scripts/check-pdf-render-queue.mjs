// The shared PDF paint queue (lib/pdfDocument.ts, audit FN-07) with the real pdf.js: a job that never settles must not
// hold up the PDFs after it. Covers the closed PDF (AbortSignal), the time limit, a slow job whose result still counts,
// the page-before-thumbnail order, and the refusal to paint a page of a destroyed document.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { makePdf } from './lib/desktop-flow.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({ root, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, watch: null, hmr: false }, optimizeDeps: { noDiscovery: true, include: [] } })
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const never = () => new Promise(() => {})
const within = (promise, ms, what) => Promise.race([promise, wait(ms).then(() => { throw new Error(`${what}: nothing after ${ms} ms`) })])
const cancelled = { name: 'RenderingCancelledException' }

try {
  const { enqueuePdfRender, renderLivePdfPage, PDF_RENDER_SLOT_MS, PDF_RENDER_GIVE_UP_MS } = await server.ssrLoadModule('/src/lib/pdfDocument.ts')

  // One at a time, a queued page before a queued thumbnail.
  const order = []
  let running = 0
  const job = (name) => async () => { running += 1; assert.equal(running, 1, 'one job at a time'); await wait(5); order.push(name); running -= 1 }
  await Promise.all([enqueuePdfRender(job('first')), enqueuePdfRender(job('thumb'), 'thumbnail'), enqueuePdfRender(job('page'))])
  assert.deepEqual(order, ['first', 'page', 'thumb'])

  // A closed PDF: its running job gives the queue back at once, its waiting job never runs.
  const closing = new AbortController()
  let ranAfterClose = false
  const stuck = assert.rejects(enqueuePdfRender(never, 'thumbnail', { signal: closing.signal }), cancelled)
  const waiting = assert.rejects(enqueuePdfRender(async () => { ranAfterClose = true }, 'thumbnail', { signal: closing.signal }), cancelled)
  await wait(20)
  closing.abort()
  await within(Promise.all([stuck, waiting]), 500, 'jobs of a closed PDF')
  assert.equal(await within(enqueuePdfRender(async () => 'next'), 500, 'the next PDF'), 'next')
  assert.equal(ranAfterClose, false)

  // Without a signal the time limit lets the next one start; a merely slow job still delivers; a dead one is reported.
  const slow = enqueuePdfRender(async () => { await wait(400); return 'slow' }, 'page', { slotMs: 40 })
  const dead = assert.rejects(enqueuePdfRender(never, 'page', { slotMs: 40, giveUpMs: 2500 }), /timed out/u)
  assert.equal(await within(enqueuePdfRender(async () => 'after'), 2000, 'the job after a stuck one'), 'after')
  assert.equal(await slow, 'slow')
  await within(dead, 4000, 'report of the dead job')
  assert.ok(PDF_RENDER_SLOT_MS <= 30_000 && PDF_RENDER_GIVE_UP_MS > PDF_RENDER_SLOT_MS)

  // A job that throws at once is a rejection, and the queue goes on.
  await assert.rejects(enqueuePdfRender(() => { throw new Error('at once') }), /at once/u)
  assert.equal(await within(enqueuePdfRender(async () => 'on'), 500, 'the job after a throw'), 'on')

  // The real pdf.js: a page of a destroyed document is refused instead of waiting for ever.
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = pdfjs.getDocument({ data: new Uint8Array(makePdf(['[0 0 595 842]'])), verbosity: 0 })
  const page = await (await task.promise).getPage(1)
  const parameters = { canvasContext: { canvas: null }, canvas: null, viewport: page.getViewport({ scale: 0.2 }) }
  await task.destroy()
  assert.throws(() => renderLivePdfPage(page, parameters), cancelled)
  await assert.rejects(within(enqueuePdfRender(async () => { await renderLivePdfPage(page, parameters).promise }), 500, 'closed document'), cancelled)
  assert.equal(await within(enqueuePdfRender(async () => 'alive'), 500, 'the PDF after a closed one'), 'alive')
  console.log('pdf-render-queue: ok')
} finally {
  await server.close()
}
process.exit(0)
