// Regression checks for the old-code review of small lib modules (legacy-lib chunk 4):
// simple LaTeX/PDF export, send-data size limit, PDF text marks, drafting tools, the add-on worker SDK,
// the AI highlighter's page text and the pdf.js loading task. Pure Node, synthetic data only.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const vm = createRequire(import.meta.url)('node:vm')
const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
try {
  const load = (path) => server.ssrLoadModule(path)

  // ── simpleLatex: a tab in a note must not print as "?" in the PDF export ───────────────────────────
  {
    const { exportNotePdf } = await load('/src/lib/simpleLatex.ts')
    const pdf = Buffer.from(exportNotePdf('\tindented\tline', 'Tabs')).toString('latin1')
    assert.ok(!pdf.includes('\\077'), 'the PDF text has no "?" substitute for a tab')
    assert.ok(pdf.includes('(    indented    line) Tj'), 'a tab becomes four spaces')
  }

  // ── sendData: the size limit counts bytes, like the server ───────────────────────────────────────
  {
    const { decideSendDataTick, SEND_DATA_MAX_BYTES } = await load('/src/lib/sendData.ts')
    const umlauts = JSON.stringify({ logs: ['ä'.repeat(30_000)] })
    assert.ok(umlauts.length < SEND_DATA_MAX_BYTES && new TextEncoder().encode(umlauts).byteLength > SEND_DATA_MAX_BYTES, 'fixture: fewer characters than the limit, more bytes')
    assert.equal(decideSendDataTick({ enabled: true, now: 1_000_000, body: umlauts }).reason, 'oversized', 'a body above 48 KiB in UTF-8 is not sent')
    assert.equal(decideSendDataTick({ enabled: true, now: 1_000_000, body: JSON.stringify({ logs: ['a'.repeat(1000)] }) }).send, true, 'a small body still goes out')
  }

  // ── pdfTextMarks: unique ids, and only the seam of the removed block is tidied ─────────────────────
  {
    const marks = await load('/src/lib/pdfTextMarks.ts')
    let list = []
    for (let index = 0; index < 5; index += 1) list = marks.addPdfMark(list, { page: 1, quote: `quote number ${index}` })
    assert.equal(new Set(list.map((mark) => mark.id)).size, 5, 'marks added in the same millisecond get different ids')
    const text = 'Intro\n\n\n\n```\nkeep\n\n\n\nthis\n```\n'
    const withMarks = marks.writePdfMarks(text, list)
    assert.deepEqual(marks.readPdfMarks(withMarks).map((mark) => mark.quote), list.map((mark) => mark.quote), 'round trip')
    const without = marks.writePdfMarks(withMarks, [])
    assert.ok(without.startsWith(text), 'removing the last mark leaves the text before the block untouched')
    assert.ok(!without.includes('fanotes-pdf-marks'), 'the block is gone')
    assert.equal(marks.writePdfMarks(text, []), text, 'no marks and no block: the text is returned as it is')
    const between = marks.writePdfMarks(`before\n\n${marks.PDF_MARKS_START}\n{"marks":[]}\n-->\n\n\n\nafter`, [])
    assert.ok(!/\n{4,}/u.test(between), 'blank lines around the removed block are limited to one blank line')
  }

  // ── draftingTools: a non-finite or huge angle difference must return ──────────────────────────────
  {
    const { shortestAngleDelta } = await load('/src/lib/draftingTools.ts')
    assert.equal(shortestAngleDelta(0, Number.POSITIVE_INFINITY), 0)
    assert.equal(shortestAngleDelta(Number.NEGATIVE_INFINITY, 1), 0)
    const huge = shortestAngleDelta(0, 1e17)
    assert.ok(Number.isFinite(huge) && Math.abs(huge) <= Math.PI + 1e-9, 'a huge angle is folded in one step')
    assert.ok(Math.abs(shortestAngleDelta(0, 5 * Math.PI) - Math.PI) < 1e-9, 'old behaviour kept: 5π folds to π')
    assert.ok(Math.abs(shortestAngleDelta(0.1, 0.1 + 4.5 * Math.PI) - 0.5 * Math.PI) < 1e-9)
    assert.ok(Math.abs(shortestAngleDelta(Math.PI * 0.9, -Math.PI * 0.9) - Math.PI * 0.2) < 1e-9, 'across the ±π seam')
  }

  // ── homeworkApi: one malformed entry from the server does not throw ────────────────────────────────
  {
    const api = await load('/src/lib/homeworkApi.ts')
    const realFetch = globalThis.fetch
    globalThis.fetch = async () => new Response(JSON.stringify({ tasks: [null, 'x', { id: 'a', title: 'T', notes: '', subject: '', dueDate: null, dueTime: null, done: false, kind: 'homework', priority: 'normal', createdAt: '', updatedAt: '' }] }), { status: 200 })
    try {
      const result = await api.queryHomeworkList({ channelId: 'a'.repeat(32), secret: 'secret-secret-1' })
      assert.equal(result.ok, true)
      assert.deepEqual(result.payload.tasks.map((task) => task.id), ['a'])
    } finally {
      globalThis.fetch = realFetch
    }
  }

  // ── pdfPageText: the stored recognition is matched against the file bytes from before pdf.js took them ──
  {
    const { readPdfPageTexts } = await load('/src/lib/pdfPageText.ts')
    const { pdfByteStamp, PDF_OCR_FORMAT } = await load('/src/lib/pdfOcr.ts')
    const bytes = new Uint8Array(4096).map((_, index) => (index * 7) % 251)
    const scanned = 'Recognised text of a scanned page about photosynthesis.'
    // Built before the open: the stored recognition belongs to the file as it was on disk.
    const stored = { format: PDF_OCR_FORMAT, path: 'Scan.pdf', size: bytes.byteLength, mtimeMs: 0, stamp: pdfByteStamp(bytes), pages: [{ page: 1, text: scanned }] }
    globalThis.window = { fanotes: { readPdfOcr: async () => stored } }
    let destroyed = 0
    const open = async (data) => {
      // pdf.js transfers the buffer to its worker: the caller's view is empty afterwards.
      structuredClone(data.buffer, { transfer: [data.buffer] })
      const page = { getTextContent: async () => ({ items: [] }), cleanup: () => undefined }
      return { pdf: { numPages: 1, getPage: async () => page }, task: { destroy: async () => { destroyed += 1 } } }
    }
    const result = await readPdfPageTexts('Scan.pdf', { loadBytes: async () => bytes, open })
    assert.deepEqual(result.pages, [{ page: 1, text: scanned }], 'the recognised text of a scanned page reaches the AI highlighter')
    assert.equal(destroyed, 1, 'the loading task is destroyed')
    delete globalThis.window
  }

  // ── pdfDocument: a failed or refused loading task is destroyed ───────────────────────────────────────
  {
    const { settlePdfLoadingTask, MAX_PDF_NOTE_PAGES } = await load('/src/lib/pdfDocument.ts')
    let destroyed = 0
    const task = (promise) => ({ promise, destroy: async () => { destroyed += 1 } })
    const failure = new Error('InvalidPDFException')
    await assert.rejects(settlePdfLoadingTask(task(Promise.reject(failure))), (error) => error === failure)
    assert.equal(destroyed, 1, 'a damaged PDF does not leave its worker running')
    await assert.rejects(settlePdfLoadingTask(task(Promise.resolve({ numPages: MAX_PDF_NOTE_PAGES + 1 }))), /mehr als/u)
    assert.equal(destroyed, 2)
    const document = { numPages: 3 }
    assert.equal(await settlePdfLoadingTask(task(Promise.resolve(document))), document)
    assert.equal(destroyed, 2, 'a good document keeps its task')
  }

  // ── add-on worker SDK: what cannot be sent fails at once; odd thrown values still get a reply ──────────
  {
    const { ADDON_WORKER_BOOTSTRAP } = await load('/src/lib/addons/workerBootstrap.ts')
    class WorkerGlobalScope {}
    Object.setPrototypeOf(WorkerGlobalScope.prototype, EventTarget.prototype)
    const scope = new WorkerGlobalScope()
    const sent = []
    const listeners = new Map()
    // Like a real worker: the message is structured-cloned, so a function inside it throws a DataCloneError.
    scope.postMessage = (message) => { sent.push(structuredClone(message)) }
    scope.addEventListener = (type, handler) => { listeners.set(type, handler) }
    class Navigator {}
    vm.runInContext(ADDON_WORKER_BOOTSTRAP, vm.createContext({ self: scope, navigator: new Navigator(), console: { log() {}, info() {}, warn() {}, error() {} }, EventTarget, Error, Promise, JSON, Object, Map, Set, Array, String, Number, Boolean, Symbol, Math, Date, Reflect, Proxy }))
    const dispatch = (data) => listeners.get('message')({ data })
    dispatch({ t: 'init', context: {}, addon: { id: 'x', name: 'X', version: '1', permissions: [] }, codeUrl: 'data:text/javascript,export default 1' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    const fanotes = scope.fanotes
    assert.ok(fanotes, 'the SDK is installed on init')

    // A call with a function argument is rejected in the worker; the host never sees it and would not answer.
    const callsBefore = sent.filter((message) => message.t === 'call').length
    await assert.rejects(Promise.race([
      fanotes.notes.write('a.md', () => 'not cloneable'),
      new Promise((_, reject) => setTimeout(() => reject(new Error('the call is still pending')), 200)),
    ]), (error) => error.code === 'E_ARGS')
    assert.equal(sent.filter((message) => message.t === 'call').length, callsBefore, 'nothing was sent')

    // A command that throws a circular object and one that returns a function both still answer the invoke.
    fanotes.commands.register({ id: 'circular', title: 'c', run: () => { const loop = {}; loop.self = loop; throw loop } })
    fanotes.commands.register({ id: 'function', title: 'f', run: () => () => 1 })
    const invoke = async (id, name) => {
      dispatch({ t: 'invoke', id, kind: 'command', payload: { id: name, args: [] } })
      await new Promise((resolve) => setTimeout(resolve, 20))
      return sent.find((message) => message.t === 'result' && message.id === id)
    }
    const circular = await invoke(101, 'circular')
    assert.ok(circular && circular.ok === false, 'a circular thrown object still produces a result')
    const returned = await invoke(102, 'function')
    assert.ok(returned && returned.ok === false && returned.error.code === 'E_RESULT', 'an uncloneable return value produces an error result')
  }

  console.log('lib misc regression checks passed')
} finally {
  await server.close()
}
