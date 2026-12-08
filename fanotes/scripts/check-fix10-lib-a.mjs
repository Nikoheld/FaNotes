// Desktop library fixes of the beta8 round (group lib-a): add-on uninstall failure, OCR prep error replies,
// LM Studio address errors, DOCX formula quotes, text-field line start, Qwen preamble, PDF mark cap,
// lesson folder match, share edits at leave, revoke key rotation. Synthetic data only.
//   node scripts/check-fix10-lib-a.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const source = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
})
const server = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const load = (rel) => server.ssrLoadModule(rel)
const results = []
const test = async (name, body) => {
  try { await body(); results.push(['PASS', name]) } catch (error) { results.push(['FAIL', name, error]) }
}

await test('57: a failed add-on removal throws and keeps the record', async () => {
  const { AddonRuntime } = await load('/src/lib/addons/runtime.ts')
  const runtime = new AddonRuntime()
  const record = { id: 'gone', manifest: { id: 'gone', name: 'Gone', version: '1.0.0', permissions: [] }, enabled: true }
  runtime.setState((current) => ({ ...current, installed: [record], statuses: { gone: { state: 'stopped', logs: [] } } }))
  runtime.port = { remove: async () => { throw new Error('disk full') } }
  const quiet = console.error
  console.error = () => undefined
  try {
    await assert.rejects(() => runtime.uninstall('gone'), /disk full/u)
  } finally { console.error = quiet }
  assert.equal(runtime.getState().installed.length, 1, 'still listed')
  runtime.port = { remove: async () => undefined }
  await runtime.uninstall('gone')
  assert.equal(runtime.getState().installed.length, 0)
})

await test('62: an error reply without rotation rejects the lines waiters of that id', async () => {
  const { pendingKeysForError } = await load('/src/lib/docSearch/ocrPrepKeys.ts')
  assert.deepEqual(pendingKeysForError(['7', '7:90', '7:180', '70', '70:90', '8:90'], 7), ['7', '7:90', '7:180'])
  const worker = source('src/lib/docSearch/ocrPrepWorker.ts')
  assert.match(worker, /rotation: request\.rotation/u, 'the worker error reply carries the rotation')
})

await test('60: a refused LM Studio address is reported as such, not as an unreachable server', async () => {
  const { listBrowserLmStudioModels } = await load('/src/lib/lmStudioBrowser.ts')
  const realFetch = globalThis.fetch
  let fetched = false
  globalThis.fetch = async () => { fetched = true; throw new TypeError('network') }
  try {
    await assert.rejects(() => listBrowserLmStudioModels('https://example.com:1234'), (error) => !/nicht erreichbar/u.test(error.message))
    assert.equal(fetched, false)
    await assert.rejects(() => listBrowserLmStudioModels('http://127.0.0.1:1234'), /nicht erreichbar/u, 'a real network failure keeps the hint')
  } finally { globalThis.fetch = realFetch }
})

await test('63: a double-quote formula delimiter keeps the OMML well-formed', async () => {
  const { latexToOmml } = await load('/src/lib/noteExport/omml.ts')
  const xml = latexToOmml('\\left"x\\right.')
  const attributes = [...xml.matchAll(/m:val="([^"]*)"/gu)]
  assert.ok(xml.includes('&quot;'), xml)
  assert.ok(attributes.length > 0)
  assert.doesNotMatch(xml, /m:val="""/u)
  assert.match(xml, /m:begChr m:val="&quot;"/u)
})

await test('64: line formatting at caret 0 targets the first (empty) line', async () => {
  const { formatTextFieldText } = await load('/src/lib/noteTextFieldFormat.ts')
  assert.equal(formatTextFieldText('\nHello', 0, 0, 'heading1').text, '# \nHello')
  assert.equal(formatTextFieldText('a\nb', 2, 2, 'heading1').text, 'a\n# b')
  const { indentInTextField } = await load('/src/lib/noteTextFieldKeys.ts')
  assert.equal(indentInTextField('\n- a', 0, 0, false), null, 'the empty first line is no list item')
})

await test('65: the Qwen preamble is stripped only as a real preamble', async () => {
  const { cleanQwenVisionText: clean } = await load('/src/lib/qwenVisionRecognition.ts')
  assert.equal(clean('The content is ready for review'), 'The content is ready for review')
  assert.equal(clean('Hier ist der Text vom Meeting'), 'Hier ist der Text vom Meeting')
  assert.equal(clean('Transcription of the meeting'), 'Transcription of the meeting')
  assert.equal(clean('Here is the text:\nHallo Welt'), 'Hallo Welt')
  assert.equal(clean('Hier ist der Text: Hallo'), 'Hallo')
  assert.equal(clean('Transcription\nHallo'), 'Hallo')
  assert.equal(clean('```text\nHallo\n```'), 'Hallo')
})

await test('66: marks above the add cap survive a write and read', async () => {
  const marks = await load('/src/lib/pdfTextMarks.ts')
  const list = Array.from({ length: 201 }, (_, index) => ({ id: `m${index}`, page: 1, quote: `quote ${index}`, kind: 'highlight' }))
  const back = marks.readPdfMarks(marks.writePdfMarks('# PDF\n', list))
  assert.equal(back.length, 201)
  assert.equal(back[200].quote, 'quote 200')
  assert.equal(marks.readPdfMarks(marks.writePdfMarks('', Array.from({ length: 500 }, (_, i) => ({ ...list[0], id: `x${i}` })))).length, marks.PDF_MARKS_STORED_MAX)
})

await test('67: a one-letter subject does not pick a folder by prefix', async () => {
  const { subjectFolder, lessonNotePath } = await load('/src/lib/schulnetz/calendar.ts')
  assert.equal(subjectFolder('M', ['Musik', 'Mathematik']), null)
  assert.equal(lessonNotePath('M', '2026-12-08', ['Musik', 'Mathematik']).existingFolder, false)
  assert.equal(subjectFolder('Mathematik Grundlagenfach', ['Musik', 'Mathematik']), 'Mathematik')
  assert.equal(subjectFolder('Mat', ['Musik', 'Mathematik']), 'Mathematik')
})

await test('68: edits queued behind an in-flight POST reach the share before leave closes it', async () => {
  const { openShareEditor } = await load('/src/lib/sync/shareEdit.ts')
  const sent = []
  let release
  let stalled = false
  let revision = 1
  const port = {
    async exchange(request) {
      const json = (body) => ({ status: 200, headers: {}, body: JSON.stringify(body) })
      if (request.url.endsWith('/join')) return json({ editors: ['Carl'] })
      if (request.url.endsWith('/edit')) {
        if (!stalled) { stalled = true; await new Promise((resolve) => { release = resolve }) }
        const body = JSON.parse(request.body)
        sent.push(body.notes[0].content)
        revision += 1
        return json({ revision, notes: body.notes, editors: ['Carl'] })
      }
      return json({ revision, notes: [] })
    },
  }
  const share = { id: 'abcdefghij', mode: 'edit', stopped: false, revision: 1, notes: [{ path: 'Blatt.md', title: 'Blatt', content: 'eins\n' }] }
  const session = await openShareEditor({ share, name: 'Carl', port, origin: 'http://127.0.0.1', clientId: 'carl' })
  const one = session.editNote('Blatt.md', { content: 'eins\nzwei\n' })
  const two = session.editNote('Blatt.md', { content: 'eins\nzwei\ndrei\n' })
  while (!release) await new Promise((resolve) => setTimeout(resolve, 5))
  const leaving = session.leave()
  release()
  await Promise.all([one, two, leaving])
  assert.ok(sent.some((content) => content.includes('drei')), `sent: ${JSON.stringify(sent)}`)
})

await test('69: a failed key rotation is retried and reported, the revoke still happens', async () => {
  const { UserShareManager } = await load('/src/lib/sync/userShares.ts')
  const calls = []
  const manager = new UserShareManager({}, {
    removeShare: async (_session, id) => { calls.push(`remove:${id}`) },
  })
  manager.session = { token: 't' }
  manager.refresh = async () => undefined
  manager.closeLive = () => undefined
  let attempts = 0
  manager.rotateRoomsBefore = async () => { attempts += 1; throw new Error('409') }
  assert.equal(await manager.remove('s1'), false)
  assert.equal(attempts, 2)
  assert.deepEqual(calls, ['remove:s1'])
  attempts = 0
  manager.rotateRoomsBefore = async () => { attempts += 1; if (attempts === 1) throw new Error('net') }
  assert.equal(await manager.remove('s2'), true, 'the retry succeeds')
})

await test('70: a failed toolbar save keeps the layout and tells the user', async () => {
  const store = source('src/lib/toolbar/store.ts')
  assert.doesNotMatch(store, /\.catch\(\(\) => undefined\)\s*\.finally/u, 'a failed write must not reload the file')
  assert.match(store, /onSaveError/u)
  assert.match(source('src/App.tsx'), /useToolbarProfiles\([^\n]*toast\(message, 'error'\)/u)
})

await server.close()
let failed = 0
for (const [state, name, error] of results) {
  console.log(`${state} ${name}`)
  if (state === 'FAIL') { failed += 1; console.log(`  ${error?.stack ?? error}`) }
}
console.log(`${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
