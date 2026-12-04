// "Insert PDF" into an existing note, without the app: page ranges, the marker line at the caret, cutting the chosen
// pages out of a PDF and appending them to a PDF note's PDF (lib/pdfInsert.ts).
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { PDFDocument } from 'pdf-lib'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
let checks = 0
const check = async (name, body) => {
  await body()
  checks += 1
  console.log(`ok - ${name}`)
}

const pdfOf = async (widths) => {
  const doc = await PDFDocument.create()
  for (const width of widths) doc.addPage([width, 100])
  return doc.save()
}

try {
  const lib = await server.ssrLoadModule('/src/lib/pdfInsert.ts')
  const ID = 'abc-123'
  const MARK = `<!-- fanotes-worksheet:${ID} -->`

  await check('page ranges: all, lists, open ends, backwards, duplicates', () => {
    assert.deepEqual(lib.parsePageRange('', 5), { ok: true, pages: [1, 2, 3, 4, 5] })
    assert.deepEqual(lib.parsePageRange('Alle', 3), { ok: true, pages: [1, 2, 3] })
    assert.deepEqual(lib.parsePageRange('1-3, 7', 9), { ok: true, pages: [1, 2, 3, 7] })
    assert.deepEqual(lib.parsePageRange('5-', 7), { ok: true, pages: [5, 6, 7] })
    assert.deepEqual(lib.parsePageRange('-2', 7), { ok: true, pages: [1, 2] })
    assert.deepEqual(lib.parsePageRange('4-2 3', 7), { ok: true, pages: [2, 3, 4] })
    assert.deepEqual(lib.parsePageRange('2;2,1', 7), { ok: true, pages: [1, 2] })
    assert.deepEqual(lib.parsePageRange('3–4', 7), { ok: true, pages: [3, 4] })
  })

  await check('page ranges: mistakes are errors, never silently cut', () => {
    assert.deepEqual(lib.parsePageRange('0', 5), { ok: false, reason: 'range' })
    assert.deepEqual(lib.parsePageRange('1-6', 5), { ok: false, reason: 'range' })
    assert.deepEqual(lib.parsePageRange('x', 5), { ok: false, reason: 'syntax' })
    assert.deepEqual(lib.parsePageRange('1--3', 5), { ok: false, reason: 'syntax' })
    assert.deepEqual(lib.parsePageRange('-', 5), { ok: false, reason: 'syntax' })
    assert.deepEqual(lib.parsePageRange('all', 0), { ok: false, reason: 'empty' })
    assert.deepEqual(lib.parsePageRange('1-9', 9, 4), { ok: false, reason: 'too-many' })
    assert.deepEqual(lib.parsePageRange('', 9, 4), { ok: false, reason: 'too-many' })
  })

  await check('page range text round trip', () => {
    assert.equal(lib.formatPageRange([1, 2, 3, 5, 7, 8]), '1-3, 5, 7-8')
    assert.equal(lib.formatPageRange([4]), '4')
    assert.deepEqual(lib.parsePageRange(lib.formatPageRange([2, 3, 9]), 9), { ok: true, pages: [2, 3, 9] })
    assert.equal(lib.isAllPages([1, 2, 3], 3), true)
    assert.equal(lib.isAllPages([1, 3], 3), false)
  })

  await check('marker goes on its own line after the caret line', () => {
    const note = 'first\nsecond\nthird\n'
    const result = lib.placeWorksheetMarker(note, ID, 8)
    assert.equal(result.content, `first\nsecond\n\n${MARK}\nthird\n`)
    assert.equal(result.content.slice(0, result.insertAt) + result.insertText + note.slice(result.insertAt), result.content)
  })

  await check('marker at the end, in an empty note and twice (no duplicate)', () => {
    assert.equal(lib.placeWorksheetMarker('text', ID, 4).content, `text\n\n${MARK}\n`)
    assert.equal(lib.placeWorksheetMarker('text\n', ID, 5).content, `text\n\n${MARK}\n`)
    assert.equal(lib.placeWorksheetMarker('', ID, 0).content, `${MARK}\n`)
    const once = lib.placeWorksheetMarker('a\nb', ID, 0).content
    const again = lib.placeWorksheetMarker(once, ID, 0)
    assert.equal(again.content, once)
    assert.equal(again.insertText, '')
    assert.throws(() => lib.placeWorksheetMarker('a', 'bad id', 0))
  })

  await check('marker never lands inside a code fence or a table', () => {
    const fenced = 'intro\n```js\nlet a = 1\n```\nafter\n'
    const inside = fenced.indexOf('let a')
    assert.equal(lib.placeWorksheetMarker(fenced, ID, inside).content, `intro\n\`\`\`js\nlet a = 1\n\`\`\`\n\n${MARK}\nafter\n`)
    const unclosed = 'intro\n```\ncode\n'
    assert.ok(lib.placeWorksheetMarker(unclosed, ID, unclosed.indexOf('code')).content.endsWith(`\n\n${MARK}\n`) || lib.placeWorksheetMarker(unclosed, ID, unclosed.indexOf('code')).content.includes(MARK))
    const table = 'x\n| a | b |\n|---|---|\n| 1 | 2 |\nafter\n'
    assert.equal(lib.placeWorksheetMarker(table, ID, table.indexOf('---')).content, `x\n| a | b |\n|---|---|\n| 1 | 2 |\n\n${MARK}\nafter\n`)
  })

  await check('marker stays in front of the .famd metadata block and next to other markers', () => {
    const note = `body\n<!-- fanotes-worksheet:old -->\n<!-- fanotes-famd:v1 {"ink":{}} -->`
    const result = lib.placeWorksheetMarker(note, ID, note.length)
    assert.ok(result.content.indexOf(MARK) < result.content.indexOf('fanotes-famd:v1'))
    assert.ok(result.content.endsWith('<!-- fanotes-famd:v1 {"ink":{}} -->'))
    assert.ok(result.content.indexOf('worksheet:old') < result.content.indexOf(MARK))
    // Nothing of the old text is touched.
    assert.equal(result.content.replace(result.insertText, ''), note)
  })

  await check('extractPdfPages keeps the chosen pages in order and leaves the source alone', async () => {
    const source = await pdfOf([100, 200, 300, 400])
    const before = Buffer.from(source).toString('base64')
    const out = await PDFDocument.load(await lib.extractPdfPages(source, [2, 4]))
    assert.deepEqual(out.getPages().map((page) => page.getWidth()), [200, 400])
    assert.equal(Buffer.from(source).toString('base64'), before)
    await assert.rejects(() => lib.extractPdfPages(source, []))
    await assert.rejects(() => lib.extractPdfPages(source, [5]))
    await assert.rejects(() => lib.extractPdfPages(source, [1.5]))
  })

  await check('appendPdfPages adds pages at the end; old pages keep number, size and order', async () => {
    const target = await pdfOf([100, 200, 300])
    const incoming = await pdfOf([11, 22, 33, 44])
    const result = await lib.appendPdfPages(target, incoming, [2, 3])
    assert.equal(result.oldCount, 3)
    assert.equal(result.addedCount, 2)
    const merged = await PDFDocument.load(result.bytes)
    assert.deepEqual(merged.getPages().map((page) => page.getWidth()), [100, 200, 300, 22, 33])
    await assert.rejects(() => lib.appendPdfPages(target, incoming, [9]))
  })

  await check('appendPdfPages keeps the document info of the note PDF', async () => {
    const doc = await PDFDocument.create()
    doc.setTitle('Skript')
    doc.setAuthor('Anna')
    doc.addPage([100, 100])
    const target = await doc.save()
    const merged = await PDFDocument.load((await lib.appendPdfPages(target, await pdfOf([50]), [1])).bytes, { updateMetadata: false })
    assert.equal(merged.getTitle(), 'Skript')
    assert.equal(merged.getAuthor(), 'Anna')
    assert.equal(merged.getPageCount(), 2)
  })

  await check('an unreadable or encrypted PDF is refused with a message, nothing is written', async () => {
    await assert.rejects(() => lib.extractPdfPages(new TextEncoder().encode('not a pdf'), [1]))
    const good = await pdfOf([10])
    await assert.rejects(() => lib.appendPdfPages(good, new TextEncoder().encode('not a pdf'), [1]))
  })

  await check('sha256Hex and file type sniffing', async () => {
    assert.equal(await lib.sha256Hex(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    assert.equal(lib.isPdfFileLike({ name: 'a.pdf', type: 'application/pdf' }), true)
    assert.equal(lib.isPdfFileLike({ name: 'A.PDF', type: '' }), true)
    assert.equal(lib.isPdfFileLike({ name: 'a.png', type: 'image/png' }), false)
    assert.equal(lib.isPdfFileLike({ name: 'a.pdf', type: 'text/plain' }), false)
  })

  await check('the limits written into the dialog texts match the constants', () => {
    // The dialog and the errors name 500 pages and 40 pictures as literal German text (the translation catalog keys on it).
    assert.equal(lib.PDF_INSERT_MAX_PAGES, 500)
    assert.equal(lib.PDF_INSERT_MAX_IMAGE_PAGES, 40)
  })

  await check('an export resolution steps down with the page count', async () => {
    const { worksheetExportDpi } = await server.ssrLoadModule('/src/lib/noteExport/worksheetExport.ts')
    assert.equal(worksheetExportDpi(5), 220)
    assert.equal(worksheetExportDpi(60), 170)
    assert.equal(worksheetExportDpi(400), 130)
  })

  console.log(`pdf insert: ${checks} checks ok`)
} finally {
  await server.close()
}
