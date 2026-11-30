// Document search: folding, ranking, snippets, the page-text contract and the
// indexer lifecycle (incremental, resumable, retries, deletions, duplicates).
// Run from fanotes/: node scripts/check-doc-search.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import zlib from 'node:zlib'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { PDFDocument } from 'pdf-lib'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, ws: false },
  resolve: {
    alias: [
      { find: /^pdfjs-dist$/u, replacement: path.join(appRoot, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs') },
      { find: /^\.\.\/pdfOcrRun$/u, replacement: path.join(appRoot, 'scripts/fixtures/doc-search/pdf-ocr-run-stub.mjs') },
    ],
  },
})

const results = []
const test = async (name, fn) => {
  try {
    await fn()
    results.push([name, true])
  } catch (error) {
    results.push([name, false, error])
  }
}

try {
  const text = await server.ssrLoadModule('/src/lib/docSearch/text.ts')
  const { DocIndex } = await server.ssrLoadModule('/src/lib/docSearch/docIndex.ts')
  const indexer = await server.ssrLoadModule('/src/lib/docSearch/indexer.ts')
  const contract = await server.ssrLoadModule('/src/lib/docSearch/pageText.ts')
  const orientation = await server.ssrLoadModule('/src/lib/docSearch/ocrOrientation.ts')
  const { DocIndexer, EXTRACTOR_VERSION, retryDelay } = indexer
  const { listSearchDocuments, chunk, pageUnits } = await server.ssrLoadModule('/src/lib/docSearch/extract.ts')

  await test('vault listing keeps .markdown notes and hides their .famd companion', () => {
    const file = (relativePath) => ({
      name: relativePath.split('/').pop(),
      relativePath,
      kind: 'file',
      size: 12,
      modifiedAt: '2026-11-01T00:00:00.000Z',
    })
    const listed = listSearchDocuments([
      file('Essay.markdown'),
      file('Essay.famd'),
      file('Kurs/Heft.md'),
      file('Kurs/Heft.famd'),
      file('Scan.pdf'),
      file('Scan.famd'),
      file('Skizze.famd'),
    ]).map((source) => source.path).sort()
    assert.deepEqual(listed, ['Essay.markdown', 'Kurs/Heft.md', 'Scan.pdf', 'Skizze.famd'])
  })

  await test('long text: chunks lose nothing, long pages keep all their text, words in different units still match', () => {
    const filler = (n, tag) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join(' ')
    const long = `anfang ${filler(3000, 'fuell')} ende`
    const parts = chunk(long)
    assert.ok(parts.length >= 3 && parts.length <= Math.ceil(long.length / 5500), `${parts.length} chunks`)
    assert.ok(parts.every((part) => part.length <= 6100))
    // Nothing is lost.
    assert.ok(parts[0].startsWith('anfang') && parts.at(-1).endsWith(' ende'))
    assert.equal(parts.join('').replace(/\s/gu, ''), long.replace(/\s/gu, ''))
    assert.deepEqual(chunk('kurz'), ['kurz'])
    assert.deepEqual(chunk('   '), [])
    // A page of 6826 characters: the last word is searchable.
    const page = `${filler(1100, 'seite')} schlusswort`
    assert.ok(page.length > 6000)
    const units = pageUnits({ id: 'Buch.pdf#pdf-page:1', path: 'Buch.pdf', kind: 'pdf-page', page: 1, source: 'text-layer' }, page)
    assert.ok(units.length >= 2 && units[0].id === 'Buch.pdf#pdf-page:1' && units[1].id === 'Buch.pdf#pdf-page:1~2')
    const index = new DocIndex()
    index.setDoc({ path: 'Buch.pdf', title: 'Buch', kind: 'pdf', fingerprint: 'a', extractor: 1, status: 'indexed', attempts: 0, issues: [], ocrPages: 0, updatedAt: 1 })
    for (const unit of units) index.addUnit(unit)
    const hits = index.search('schlusswort')
    assert.equal(hits.length, 1)
    assert.equal(hits[0].page, 1)
    // Whole-page query that spans both units: one result for the page.
    assert.equal(index.search('seite5 schlusswort').length, 1)
    // A note whose words sit in different units is found by both words.
    index.setDoc({ path: 'Notiz.md', title: 'Notiz', kind: 'note', fingerprint: 'b', extractor: 1, status: 'indexed', attempts: 0, issues: [], ocrPages: 0, updatedAt: 1 })
    chunk(long).forEach((part, i) => index.addUnit({ id: `Notiz.md#note:${i + 1}`, path: 'Notiz.md', kind: 'note', source: 'text', text: part }))
    const both = index.search('anfang ende').filter((hit) => hit.path === 'Notiz.md')
    assert.equal(both.length, 1, 'one result for the note')
    assert.equal(index.search('anfang nirgendwo').length, 0)
  })

  await test('German folding matches Kanti+ rules', () => {
    const f = text.foldPlain
    assert.equal(f('Straße'), f('STRASSE'))
    assert.equal(f('Straße'), 'strasse')
    assert.equal(f('Übung'), f('Uebung'))
    assert.equal(f('Übung'), f('ubung'))
    assert.equal(f('München'), f('Muenchen'))
    assert.equal(f('Größe'), f('GROESSE'))
    assert.equal(f('FInanzen'), 'finanzen')
    assert.equal(f('Café'), 'cafe')
    assert.equal(f('Integral-\nrechnung'), 'integralrechnung')
    assert.equal(f('Ab-\n  sätze'), 'absatze')
    assert.equal(f('Nord-Süd'), 'nord sud')
    assert.equal(f('soft­hyphen'), 'softhyphen')
    assert.equal(f('  E = m·c²!  '), 'e m c2')
  })

  await test('origin map points back into the original text', () => {
    const folded = text.foldSearch('Größe ändern')
    assert.equal(folded.text, 'grosse andern')
    assert.equal(folded.text.length, folded.origin.length)
    assert.equal(folded.origin[folded.text.indexOf('andern')], 'Größe ändern'.indexOf('ändern'))
  })

  await test('queries: distinct folded terms, at most 8, punctuation ignored', () => {
    assert.deepEqual(text.parseDocQuery('  Straße, STRASSE; Übung ').terms, ['strasse', 'ubung'])
    assert.equal(text.parseDocQuery('a b c d e f g h i j').terms.length, 8)
    assert.deepEqual(text.parseDocQuery('"); DROP TABLE --').terms, ['drop', 'table'])
    assert.deepEqual(text.parseDocQuery('').terms, [])
  })

  await test('snippets highlight the original words, umlauts and ß included', () => {
    const original = 'Einleitung. ' + 'Füllwort '.repeat(30) + 'Die Größe der Straße ist gemessen. ' + 'Ende '.repeat(30)
    const snippet = text.makeSnippet(original, text.parseDocQuery('grosse strasse').terms)
    assert.ok(snippet.text.length <= 170, snippet.text.length)
    const marked = snippet.highlights.map(([a, b]) => snippet.text.slice(a, b))
    assert.deepEqual(marked, ['Größe', 'Straße'])
    assert.ok(snippet.text.startsWith('… '))
  })

  const unit = (path, kind, n, textValue, extra = {}) => ({ id: `${path}#${kind}:${n}`, path, kind, source: 'text', text: textValue, ...extra })
  const doc = (path, title, kind = 'pdf', extra = {}) => ({ path, title, kind, fingerprint: 'f1', extractor: EXTRACTOR_VERSION, status: 'indexed', attempts: 0, issues: [], ocrPages: 0, updatedAt: 0, ...extra })

  await test('status: the text-recognition page count covers every recognised page, not only the last run', () => {
    const index = new DocIndex()
    index.setDoc(doc('Scan.pdf', 'Scan'))
    for (const page of [1, 2, 3]) index.addUnit(unit('Scan.pdf', 'pdf-page', page, `Gescannte Seite ${page} Text`, { page, source: 'ocr' }))
    index.addUnit(unit('Scan.pdf', 'pdf-page', 4, 'Textebene Seite vier', { page: 4, source: 'text-layer' }))
    assert.equal(index.ocrUnitCount, 3)
    index.removeUnit('Scan.pdf#pdf-page:3')
    assert.equal(index.ocrUnitCount, 2)
    index.clear()
    assert.equal(index.ocrUnitCount, 0)
  })

  await test('search: AND of terms, prefixes, case and umlauts, page numbers', () => {
    const index = new DocIndex()
    index.setDoc(doc('Physik/Energie.pdf', 'Energie'))
    index.addUnit(unit('Physik/Energie.pdf', 'pdf-page', 1, 'Kapitel 1. Die Lageenergie hängt von der Höhe ab.', { page: 1, source: 'text-layer' }))
    index.addUnit(unit('Physik/Energie.pdf', 'pdf-page', 2, 'Kapitel 2. Bewegungsenergie und Geschwindigkeit.', { page: 2, source: 'text-layer' }))
    index.setDoc(doc('Deutsch/Aufsatz.md', 'Aufsatz', 'note'))
    index.addUnit(unit('Deutsch/Aufsatz.md', 'note', 1, 'Über die Straße gehen wir zur Übung.'))
    let hits = index.search('hoehe lageenergie')
    assert.equal(hits.length, 1)
    assert.equal(hits[0].page, 1)
    assert.equal(hits[0].path, 'Physik/Energie.pdf')
    hits = index.search('BEWEGUNG')
    assert.equal(hits[0].page, 2, 'prefix match on a word start')
    assert.deepEqual(hits[0].snippet.highlights.map(([a, b]) => hits[0].snippet.text.slice(a, b)), ['Bewegungsenergie'])
    hits = index.search('strasse uebung')
    assert.equal(hits.length, 1)
    assert.equal(hits[0].kind, 'note')
    assert.equal(index.search('energie geschwindigkeit nichtda').length, 0, 'all terms required')
    assert.equal(index.search('ergie').length, 0, 'no infix matches')
  })

  await test('ranking: exact word above prefix, text layer above weak OCR, title boost', () => {
    const index = new DocIndex()
    index.setDoc(doc('a.pdf', 'Notizen A'))
    index.addUnit(unit('a.pdf', 'pdf-page', 1, 'Zelle Zellmembran Zellkern', { page: 1, source: 'text-layer' }))
    index.addUnit(unit('a.pdf', 'pdf-page', 2, 'Zellenteilung und Mitose', { page: 2, source: 'text-layer' }))
    index.setDoc(doc('b.pdf', 'Scan B'))
    index.addUnit(unit('b.pdf', 'pdf-page', 1, 'Zelle Zellmembran Zellkern', { page: 1, source: 'ocr', confidence: 0.3 }))
    index.setDoc(doc('Biologie/Zelle.md', 'Zelle', 'note'))
    index.addUnit(unit('Biologie/Zelle.md', 'note', 1, 'Eine Übersicht über die Zelle und Organellen.'))
    const hits = index.search('zelle')
    assert.equal(hits[0].path, 'Biologie/Zelle.md', 'title match first')
    const ordered = hits.map((hit) => `${hit.path}:${hit.page ?? ''}`)
    assert.ok(ordered.indexOf('a.pdf:1') < ordered.indexOf('a.pdf:2'), 'exact word above prefix-only')
  })

  await test('duplicates: identical page text in several files shows once', () => {
    const index = new DocIndex()
    for (const name of ['Kopie 1.pdf', 'Kopie 2.pdf', 'Kopie 3.pdf']) {
      index.setDoc(doc(name, name))
      index.addUnit(unit(name, 'pdf-page', 1, 'Arbeitsblatt Photosynthese mit Chlorophyll und Licht', { page: 1 }))
    }
    index.setDoc(doc('Buch.pdf', 'Buch'))
    index.addUnit(unit('Buch.pdf', 'pdf-page', 4, 'Wiederholung Photosynthese', { page: 4 }))
    index.addUnit(unit('Buch.pdf', 'pdf-page', 5, 'Wiederholung Photosynthese', { page: 5 }))
    const hits = index.search('photosynthese')
    const copies = hits.filter((hit) => hit.path.startsWith('Kopie'))
    assert.equal(copies.length, 1)
    assert.equal(copies[0].alsoIn, 2)
    assert.equal(hits.filter((hit) => hit.path === 'Buch.pdf').length, 2, 'repeated pages inside one file stay')
  })

  await test('title-only matches return one result per document', () => {
    const index = new DocIndex()
    index.setDoc(doc('Mathe/Integralrechnung.pdf', 'Integralrechnung'))
    index.addUnit(unit('Mathe/Integralrechnung.pdf', 'pdf-page', 1, 'Seite eins', { page: 1 }))
    index.addUnit(unit('Mathe/Integralrechnung.pdf', 'pdf-page', 2, 'Seite zwei', { page: 2 }))
    const hits = index.search('integral')
    assert.equal(hits.length, 1)
    assert.equal(hits[0].titleOnly, true)
    assert.equal(hits[0].page, 1)
  })

  await test('handwriting transcripts give a y position for the matched line', () => {
    const index = new DocIndex()
    index.setDoc(doc('Bio.md', 'Bio', 'note'))
    index.addUnit(unit('Bio.md', 'ink', 1, '0.1000\tPhotosynthese\n0.6200\tChlorophyll ist grün', { source: 'transcript' }))
    const [hit] = index.search('chlorophyll')
    assert.equal(hit.inkY, 0.62)
    assert.ok(!hit.snippet.text.includes('0.62'))
  })

  await test('snapshot round trip keeps results', () => {
    const index = new DocIndex()
    index.setDoc(doc('x.pdf', 'X'))
    index.addUnit(unit('x.pdf', 'pdf-page', 3, 'Mitochondrien sind Kraftwerke', { page: 3, source: 'ocr', confidence: 0.8 }))
    const copy = DocIndex.fromSnapshot(JSON.parse(JSON.stringify(index.snapshot())))
    assert.deepEqual(copy.search('kraftwerk').map((hit) => [hit.path, hit.page, hit.source]), [['x.pdf', 3, 'ocr']])
  })

  await test('page-text contract: a record above 4 MiB keeps its leading pages instead of being dropped', () => {
    const page = (n) => ({ page: n, source: 'ocr', status: 'ok', text: `${n} ${'wort '.repeat(1190)}` })
    const pages = Array.from({ length: 1000 }, (_, i) => page(i + 1))
    const base = { path: 'Buch.pdf', size: 9, stamp: 'a1b2c3d4', pageCount: 1000, producer: 'test', pages }
    const record = contract.buildPageTextRecord(base)
    assert.ok(record, 'record is kept')
    assert.ok(record.pages.length > 500 && record.pages.length < 1000, `${record.pages.length} pages kept`)
    assert.ok(new TextEncoder().encode(JSON.stringify(record)).length <= contract.PAGE_TEXT_MAX_BYTES)
    assert.deepEqual(record.pages.map((entry) => entry.page), Array.from({ length: record.pages.length }, (_, i) => i + 1))
    assert.ok(contract.sanitizePageTextRecord(JSON.parse(JSON.stringify(record))))
    // The desktop writer applies the same rule.
    const host = createRequire(import.meta.url)('../electron/page-text.cjs')
    const built = host.buildForWrite({ ...record, format: 'fanotes-page-text-v1', createdAt: record.createdAt, pages }, { path: 'Buch.pdf', size: 9 })
    assert.ok(built, 'main process keeps the leading pages too')
    assert.ok(built.record.pages.length > 500 && built.record.pages.length < 1000)
    assert.ok(Buffer.byteLength(built.serialized) <= host.MAX_BYTES)
  })

  await test('page-text contract: valid records round-trip, invalid ones are rejected', () => {
    const record = contract.buildPageTextRecord({
      path: 'Schule/Scan.pdf', size: 1234, stamp: 'a1b2c3d4', pageCount: 3, producer: 'test',
      ocrEngine: 'fanotes-trocr-v1',
      pages: [
        { page: 2, source: 'ocr', status: 'ok', text: 'Größe', confidence: 0.7, rotation: 90 },
        { page: 1, source: 'text-layer', status: 'ok', text: 'x'.repeat(7000) },
        { page: 3, source: 'ocr', status: 'failed', text: '', reason: 'ocr-error' },
      ],
      now: new Date('2026-11-09T10:00:00Z'),
    })
    assert.ok(record)
    assert.deepEqual(record.pages.map((page) => page.page), [1, 2, 3])
    assert.equal(record.pages[0].text.length, contract.PAGE_TEXT_MAX_PAGE_CHARS)
    assert.deepEqual(contract.sanitizePageTextRecord(JSON.parse(JSON.stringify(record))), record)
    assert.ok(contract.pageTextRecordMatches(record, { path: 'Schule/Scan.pdf', size: 1234, stamp: 'a1b2c3d4' }))
    assert.ok(!contract.pageTextRecordMatches(record, { path: 'Schule/Scan.pdf', size: 1235, stamp: 'a1b2c3d4' }))
    for (const broken of [
      { ...record, format: 'fanotes-page-text-v2' },
      { ...record, path: '../escape.pdf' },
      { ...record, path: 'a\\b.pdf' },
      { ...record, stamp: 'XYZ' },
      { ...record, pages: [{ ...record.pages[0], page: 4 }] },
      { ...record, pages: [record.pages[0], record.pages[0]] },
      { ...record, pages: [{ ...record.pages[1], confidence: 2 }] },
      { ...record, pages: [{ ...record.pages[1], rotation: 45 }] },
      { ...record, pages: [{ ...record.pages[1], source: 'magic' }] },
    ]) assert.equal(contract.sanitizePageTextRecord(broken), null)
  })

  await test('page-text contract: a page longer than 6000 chars keeps its whole text in the additive fullText field', () => {
    const long = `${'Seitenanfang '.repeat(700)}Endwort${'x'.repeat(10)}`
    assert.ok(long.length > contract.PAGE_TEXT_MAX_PAGE_CHARS)
    const input = { path: 'Lang.pdf', size: 5, stamp: 'a1b2c3d4', pageCount: 2, producer: 'test', pages: [{ page: 1, source: 'ocr', status: 'ok', text: long.slice(0, 6000), fullText: long }, { page: 2, source: 'ocr', status: 'ok', text: 'kurz' }] }
    const record = contract.buildPageTextRecord(input)
    assert.equal(record.pages[0].text, long.slice(0, 6000), 'the old field keeps the first 6000 chars')
    assert.equal(record.pages[0].fullText, long)
    assert.equal(record.pages[1].fullText, undefined, 'short pages carry no extra field')
    const copy = JSON.parse(JSON.stringify(record))
    assert.equal(contract.pageTextOf(contract.sanitizePageTextRecord(copy).pages[0]), long)
    assert.equal(contract.pageTextOf(contract.sanitizePageTextRecord(copy).pages[1]), 'kurz')
    // An older reader only knows text: it still accepts the record.
    for (const page of copy.pages) assert.ok(typeof page.text === 'string' && page.text.length <= 6000)
    // A malformed fullText is dropped, the record stays valid.
    const bad = JSON.parse(JSON.stringify(record))
    bad.pages[0].fullText = 'does not start with the text'
    assert.equal(contract.sanitizePageTextRecord(bad).pages[0].fullText, undefined)
    // The desktop main process keeps the field too.
    const host = createRequire(import.meta.url)('../electron/page-text.cjs')
    const built = host.buildForWrite({ ...record, format: 'fanotes-page-text-v1' }, { path: 'Lang.pdf', size: 5 })
    assert.equal(built.record.pages[0].fullText, long)
    assert.equal(host.sanitize(bad).pages[0].fullText, undefined)
  })

  await test('PDF extraction: long OCR pages keep their whole text on reuse; a page cut at the cap is recognised once more', async () => {
    const { createBrowserExtractor } = await server.ssrLoadModule('/src/lib/docSearch/extract.ts')
    const doc = await PDFDocument.create()
    for (let page = 0; page < 7; page += 1) doc.addPage([200, 200])
    const bytes = new Uint8Array(await doc.save())
    const { pdfByteStamp } = await server.ssrLoadModule('/src/lib/pdfOcr.ts')
    const stamp = pdfByteStamp(bytes)
    const words = (count, tag) => Array.from({ length: count }, (_, index) => `${tag}${index}`).join(' ')
    const fullLong = `${words(1500, 'lang')} Schlusswort`
    const cut = words(900, 'kante').slice(0, 5950)
    const longer = `${words(2200, 'neu')} Endmarke`
    const sharedPages = [
      { page: 1, source: 'ocr', status: 'ok', text: fullLong.slice(0, 6000), fullText: fullLong },
      { page: 2, source: 'ocr', status: 'ok', text: cut },
      { page: 3, source: 'ocr', status: 'ok', text: cut, textComplete: true },
      { page: 4, source: 'ocr', status: 'ok', text: 'Kurze Seite mit Text' },
    ]
    const record = { format: 'fanotes-page-text-v1', path: 'Buch.pdf', size: bytes.byteLength, stamp, pageCount: 7, producer: 'test', createdAt: '2026-11-30T00:00:00.000Z', pages: sharedPages }
    const sidecar = { format: 'fanotes-pdf-ocr-v1', path: 'Buch.pdf', size: bytes.byteLength, mtimeMs: 1, stamp, pages: [{ page: 5, text: cut }, { page: 6, text: 'Kurze Seite sechs' }, { page: 7, text: 'Kurze Seite sieben' }] }
    const run = async ({ budget, ocrText, shared = record, cache = sidecar }) => {
      const written = []
      const api = {
        platform: 'linux',
        getTree: async () => [],
        readFile: async () => { throw new Error('none') },
        readAssetBytes: async () => bytes.slice(),
        readWorksheet: async () => null,
        readFamdInk: async () => null,
        readPdfOcr: async () => cache,
        writePdfOcr: async (value) => { written.push(['ocr', value]) },
        readPageText: async () => shared,
        writePageText: async (value) => { written.push(['text', value]); return value },
      }
      const previous = { window: globalThis.window, document: globalThis.document }
      globalThis.window = { fanotes: api, setTimeout, clearTimeout }
      globalThis.document = { baseURI: `file://${path.join(appRoot, 'node_modules/pdfjs-dist/')}/` }
      try {
        const extractor = createBrowserExtractor({
          api,
          recognize: async () => '',
          producer: 'test',
          engine: 'test-engine',
          cache: async () => ({ getPage: async () => (ocrText ? { text: ocrText, confidence: 0.9, lines: 1 } : undefined), putPage: async () => undefined, getLine: async () => undefined, putLine: async () => undefined }),
        })
        const units = []
        let ocrPages = 0
        const issues = []
        const outcome = await extractor.extract({ path: 'Buch.pdf', title: 'Buch', kind: 'pdf' }, {
          resumePage: 1,
          ocrBudget: budget,
          shouldStop: () => false,
          pause: async () => undefined,
          previousUnits: () => units,
          commit: async (batch, progress) => { units.push(...batch); ocrPages += progress?.ocrPages ?? 0 },
          issue: (issue) => issues.push(issue),
        })
        return { outcome, units, ocrPages, issues, written }
      } finally {
        globalThis.window = previous.window
        globalThis.document = previous.document
      }
    }
    const wholeOf = (units, page) => units.filter((unit) => unit.page === page).map((unit) => unit.text).join('')
    const pageOf = (written, page) => written.find(([kind]) => kind === 'text')[1].pages.find((entry) => entry.page === page)

    // Recognition finds more text than the cut copy: the page gets all of it, marked complete, and nothing was lost.
    const fresh = await run({ budget: 10, ocrText: longer })
    assert.equal(fresh.outcome.status, 'done')
    assert.equal(fresh.ocrPages, 2, 'only the two pages that may be cut are recognised again (2: record without fullText, 5: sidecar copy)')
    assert.equal(wholeOf(fresh.units, 1), fullLong, 'a page with fullText is indexed whole, without OCR')
    assert.equal(wholeOf(fresh.units, 2), longer)
    assert.equal(wholeOf(fresh.units, 3), cut, 'textComplete pages are trusted')
    assert.equal(wholeOf(fresh.units, 5), longer)
    assert.equal(wholeOf(fresh.units, 4), 'Kurze Seite mit Text')
    assert.equal(pageOf(fresh.written, 1).fullText, fullLong, 'the reuse path writes fullText')
    assert.equal(pageOf(fresh.written, 2).fullText, longer)
    assert.equal(pageOf(fresh.written, 3).textComplete, true)
    assert.equal(pageOf(fresh.written, 4).textComplete, undefined, 'short pages need no marker')
    const sidecarWrite = fresh.written.find(([kind]) => kind === 'ocr')[1]
    assert.ok(sidecarWrite.pages.every((entry) => entry.text.length <= 6000), 'the sidecar keeps its 6000 character cap')

    // Recognition returns a page that really is near the cap: it is marked, so the next pass does not repeat it.
    const exact = await run({ budget: 10, ocrText: cut })
    assert.equal(wholeOf(exact.units, 2), cut)
    assert.equal(pageOf(exact.written, 2).textComplete, true)
    const again = await run({ budget: 10, ocrText: cut, shared: exact.written.find(([kind]) => kind === 'text')[1] })
    assert.equal(again.ocrPages, 0, 'every re-read page carries the marker now: nothing is recognised twice')

    // No OCR budget (busy machine): the old text stays, the pass still finishes, nothing is dropped.
    const idle = await run({ budget: 0, ocrText: longer })
    assert.equal(idle.outcome.status, 'done')
    assert.equal(idle.ocrPages, 0)
    assert.equal(wholeOf(idle.units, 2), cut)
    assert.equal(wholeOf(idle.units, 5), cut)
    assert.equal(pageOf(idle.written, 2).textComplete, undefined, 'not marked complete when it was not re-read')
    assert.equal(pageOf(idle.written, 2).fullText, undefined)

    // Recognition fails or finds less: the old text is kept and the page stays unmarked.
    const failed = await run({ budget: 10, ocrText: '' })
    assert.equal(wholeOf(failed.units, 2), cut)
    const shorter = await run({ budget: 10, ocrText: 'Viel weniger Text hier' })
    assert.equal(wholeOf(shorter.units, 2), cut, 'never replaced by a shorter reading')
  })

  await test('OCR orientation: upright, 90°, 180° and 270° scans are turned back before recognition', async () => {
    const meta = JSON.parse(fs.readFileSync(new URL('./fixtures/doc-search/lines.json', import.meta.url), 'utf8'))
    const pixels = new Uint8ClampedArray(zlib.inflateSync(fs.readFileSync(new URL('./fixtures/doc-search/lines.rgba.z', import.meta.url))))
    for (const turned of [0, 90, 180, 270]) {
      const input = orientation.rotatePixels(pixels, meta.width, meta.height, turned)
      let calls = 0
      // Fake recognizer: the orientation must be found from the letters' shape, not from the model.
      const result = await orientation.recognizeOriented(input, async () => { calls += 1; return 'Wort Text Zeile' })
      assert.equal((result.rotation + turned) % 360, 0, `scan turned ${turned}° was read at ${result.rotation}°`)
      assert.equal(result.lines, meta.lines)
      assert.equal(calls, meta.lines, 'no extra recognition calls to find the orientation')
    }
  })

  await test('OCR orientation: word-quality estimate separates words from noise', () => {
    assert.ok(orientation.wordQuality('Die Lageenergie hängt von der Höhe ab') > 0.8)
    assert.ok(orientation.wordQuality('# # 9 % N D a n # 5 - -') < 0.2)
    assert.equal(orientation.letterCount('a1 ö#'), 2)
  })

  // ---------- Indexer lifecycle with a fake vault ----------
  const memoryStore = () => {
    const docs = new Map()
    const units = new Map()
    let writes = 0
    return {
      docs, units, get writes() { return writes },
      load: async () => ({ docs: [...docs.values()].map((value) => structuredClone(value)), units: [...units.values()].map((value) => structuredClone(value)) }),
      saveDoc: async (value) => { writes += 1; docs.set(value.path, structuredClone(value)) },
      addUnits: async (list) => { writes += 1; for (const value of list) units.set(value.id, structuredClone(value)) },
      removeUnits: async (path) => { for (const [id, value] of units) if (value.path === path) units.delete(id) },
      removeDoc: async (path) => { docs.delete(path); for (const [id, value] of units) if (value.path === path) units.delete(id) },
      clear: async () => { docs.clear(); units.clear() },
    }
  }

  // A fake vault: PDFs are lists of pages; a page is { text } (text layer) or { scan } (needs OCR).
  const makeVault = () => {
    const files = new Map()
    const calls = { ocr: 0, extract: [] }
    const failures = new Map()
    const extractor = {
      extract: async (source, context) => {
        calls.extract.push(source.path)
        const file = files.get(source.path)
        if (!file) return { status: 'failed', reason: 'missing' }
        if (file.encrypted) return { status: 'unsupported', reason: 'encrypted' }
        if (failures.get(source.path) > 0) {
          failures.set(source.path, failures.get(source.path) - 1)
          return { status: 'failed', reason: 'transient' }
        }
        if (source.kind === 'note') {
          await context.commit([{ id: `${source.path}#note:1`, path: source.path, kind: 'note', source: 'text', text: file.text }])
          return { status: 'done' }
        }
        let ocrBudget = context.ocrBudget
        const pageCount = file.pages.length
        let batch = []
        let ocrPages = 0
        for (let page = context.resumePage; page <= pageCount; page += 1) {
          if (context.shouldStop()) {
            if (batch.length) await context.commit(batch, { nextPage: page, pageCount, ocrPages })
            return { status: 'partial', resumePage: page, pageCount }
          }
          const entry = file.pages[page - 1]
          if (entry.scan !== undefined) {
            if (ocrBudget <= 0) {
              if (batch.length) await context.commit(batch, { nextPage: page, pageCount, ocrPages })
              return { status: 'partial', resumePage: page, pageCount }
            }
            ocrBudget -= 1
            ocrPages += 1
            calls.ocr += 1
            if (entry.scan === null) context.issue({ kind: 'pdf-page', page, status: 'failed', reason: 'ocr-error' })
            else if (entry.scan === '') context.issue({ kind: 'pdf-page', page, status: 'empty', reason: 'no-letters' })
            else batch.push({ id: `${source.path}#pdf-page:${page}`, path: source.path, kind: 'pdf-page', page, source: 'ocr', confidence: 0.7, text: entry.scan })
          } else {
            batch.push({ id: `${source.path}#pdf-page:${page}`, path: source.path, kind: 'pdf-page', page, source: 'text-layer', text: entry.text })
          }
          if (batch.length >= 4) {
            await context.commit(batch, { nextPage: page + 1, pageCount, ocrPages })
            batch = []
            ocrPages = 0
          }
        }
        await context.commit(batch, { nextPage: pageCount + 1, pageCount, ocrPages })
        return { status: 'done', pageCount }
      },
    }
    let version = 0
    const list = async () => [...files.entries()].map(([path, file]) => ({
      path, title: path.split('/').pop().replace(/\.[^.]+$/u, ''), kind: path.endsWith('.pdf') ? 'pdf' : 'note',
      fingerprint: `${file.version}`, modifiedAt: file.version,
    }))
    const put = (path, value) => { version += 1; files.set(path, { ...value, version }) }
    return { files, calls, failures, extractor, list, put }
  }

  await test('indexer: text, scanned and mixed PDFs; OCR issues are reported, not hidden', async () => {
    const vault = makeVault()
    vault.put('Bio/Text.pdf', { pages: [{ text: 'Zellatmung findet in Mitochondrien statt.' }, { text: 'Glykolyse im Zytoplasma.' }] })
    vault.put('Bio/Scan.pdf', { pages: [{ scan: 'Die Fotosynthese braucht Licht.' }, { scan: '' }, { scan: null }] })
    vault.put('Bio/Gemischt.pdf', { pages: [{ text: 'Einleitung Ökologie' }, { scan: 'Nahrungskette und Räuber' }] })
    const store = memoryStore()
    const run = new DocIndexer({ store, list: vault.list, extractor: vault.extractor })
    await run.schedule()
    const progress = run.progress()
    assert.equal(progress.counts.indexed, 3)
    assert.equal(progress.counts.issues, 2)
    assert.equal(run.index.search('mitochondrien')[0].page, 1)
    assert.equal(run.index.search('fotosynthese')[0].source, 'ocr')
    assert.equal(run.index.search('rauber')[0].page, 2)
    assert.deepEqual(run.index.getDoc('Bio/Scan.pdf').issues.map((issue) => `${issue.page}:${issue.status}`), ['2:empty', '3:failed'])
  })

  await test('indexer: Retry re-reads a finished PDF whose page recognition failed (QA-010)', async () => {
    const vault = makeVault()
    vault.put('Bio/Scan.pdf', { pages: [{ scan: null }, { scan: 'Die Fotosynthese braucht Licht.' }] })
    const run = new DocIndexer({ store: memoryStore(), list: vault.list, extractor: vault.extractor })
    await run.schedule()
    assert.equal(run.index.getDoc('Bio/Scan.pdf').status, 'indexed')
    assert.deepEqual(run.index.getDoc('Bio/Scan.pdf').issues.map((issue) => `${issue.page}:${issue.status}`), ['1:failed'])
    assert.equal(run.index.search('zellkern').length, 0)
    const reads = vault.calls.extract.length
    // The page now recognises fine; unchanged files are not read again, but Retry must.
    vault.files.get('Bio/Scan.pdf').pages[0] = { scan: 'Der Zellkern steuert die Zelle.' }
    await run.schedule()
    assert.equal(vault.calls.extract.length, reads, 'no retry without the button')
    await run.retryFailed()
    assert.equal(vault.calls.extract.length, reads + 1, 'Retry read the document again')
    assert.equal(run.index.search('zellkern')[0].page, 1)
    assert.deepEqual(run.index.getDoc('Bio/Scan.pdf').issues, [])
  })

  await test('indexer: unchanged documents are not read again; edits replace old text', async () => {
    const vault = makeVault()
    vault.put('a.md', { text: 'alter Inhalt Vulkan' })
    vault.put('b.md', { text: 'bleibt gleich' })
    const store = memoryStore()
    const run = new DocIndexer({ store, list: vault.list, extractor: vault.extractor })
    await run.schedule()
    vault.calls.extract.length = 0
    await run.schedule()
    assert.deepEqual(vault.calls.extract, [], 'nothing re-read')
    vault.put('a.md', { text: 'neuer Inhalt Gletscher' })
    await run.schedule()
    assert.deepEqual(vault.calls.extract, ['a.md'])
    assert.equal(run.index.search('vulkan').length, 0, 'stale text removed')
    assert.equal(run.index.search('gletscher').length, 1)
  })

  await test('indexer: deleted and moved documents leave the index and the store', async () => {
    const vault = makeVault()
    vault.put('Ordner/x.md', { text: 'Pyramide' })
    const store = memoryStore()
    const run = new DocIndexer({ store, list: vault.list, extractor: vault.extractor })
    await run.schedule()
    const moved = vault.files.get('Ordner/x.md')
    vault.files.delete('Ordner/x.md')
    vault.files.set('Neu/x.md', moved)
    await run.schedule()
    assert.deepEqual(run.index.search('pyramide').map((hit) => hit.path), ['Neu/x.md'])
    vault.files.delete('Neu/x.md')
    await run.schedule()
    assert.equal(run.index.search('pyramide').length, 0)
    assert.equal(store.docs.size, 0)
    assert.equal(store.units.size, 0)
  })

  await test('indexer: OCR budget per pass, resume without lost or repeated pages', async () => {
    const vault = makeVault()
    const pages = Array.from({ length: 30 }, (_, index) => ({ scan: `Seite Nummer ${index + 1} Wort${index + 1}` }))
    vault.put('Buch.pdf', { pages })
    const store = memoryStore()
    const run = new DocIndexer({ store, list: vault.list, extractor: vault.extractor, ocrPagesPerPass: 8 })
    await run.schedule()
    assert.equal(vault.calls.ocr, 30, 'every page recognised exactly once across passes')
    for (let page = 1; page <= 30; page += 1) assert.equal(run.index.search(`wort${page}`).filter((hit) => hit.page === page).length, 1)
    assert.equal(run.index.getDoc('Buch.pdf').status, 'indexed')
  })

  await test('indexer: pause and cancel lose at most one batch; resume continues', async () => {
    const vault = makeVault()
    vault.put('Gross.pdf', { pages: Array.from({ length: 40 }, (_, index) => ({ text: `Abschnitt ${index + 1} Begriff${index + 1}x` })) })
    const store = memoryStore()
    let commits = 0
    let run
    run = new DocIndexer({ store, list: vault.list, extractor: vault.extractor, gate: async () => { commits += 1; if (commits === 3) run.pause() } })
    await run.schedule()
    const doc = run.index.getDoc('Gross.pdf')
    assert.equal(doc.status, 'partial')
    assert.ok(doc.resumePage > 1 && doc.resumePage <= 40)
    // Simulate an app restart from the store, then resume.
    const restarted = new DocIndexer({ store, list: vault.list, extractor: vault.extractor })
    await restarted.load()
    assert.equal(restarted.index.getDoc('Gross.pdf').status, 'partial')
    await restarted.schedule()
    for (let page = 1; page <= 40; page += 1) assert.equal(restarted.index.search(`begriff${page}x`).length, 1, `page ${page}`)
    assert.equal(restarted.index.unitsOf('Gross.pdf').length, 40, 'no duplicated pages')
  })

  await test('indexer: transient failures back off; unsupported waits for a file change', async () => {
    let now = 1_000_000
    const vault = makeVault()
    vault.put('kaputt.pdf', { pages: [{ text: 'Hallo Welt' }] })
    vault.put('geheim.pdf', { encrypted: true, pages: [] })
    vault.failures.set('kaputt.pdf', 2)
    const store = memoryStore()
    const run = new DocIndexer({ store, list: vault.list, extractor: vault.extractor, now: () => now })
    await run.schedule()
    let record = run.index.getDoc('kaputt.pdf')
    assert.equal(record.status, 'failed')
    assert.equal(record.nextRetryAt, now + retryDelay(1))
    assert.equal(run.index.getDoc('geheim.pdf').status, 'unsupported')
    vault.calls.extract.length = 0
    await run.schedule()
    assert.deepEqual(vault.calls.extract, [], 'nothing retried before the backoff')
    now += retryDelay(1)
    await run.schedule()
    record = run.index.getDoc('kaputt.pdf')
    assert.equal(record.attempts, 2)
    assert.equal(record.nextRetryAt, now + retryDelay(2))
    assert.equal(retryDelay(2), 2 * retryDelay(1))
    assert.equal(retryDelay(30), 6 * 60 * 60 * 1000, 'capped at 6 h')
    now += retryDelay(2)
    await run.schedule()
    assert.equal(run.index.getDoc('kaputt.pdf').status, 'indexed')
    assert.ok(!vault.calls.extract.includes('geheim.pdf'), 'unsupported is not retried')
    vault.put('geheim.pdf', { pages: [{ text: 'jetzt lesbar' }] })
    await run.schedule()
    assert.equal(run.index.getDoc('geheim.pdf').status, 'indexed')
  })

  await test('indexer: concurrent schedule calls never run two passes at once', async () => {
    const vault = makeVault()
    for (let index = 0; index < 20; index += 1) vault.put(`n${index}.md`, { text: `Inhalt ${index}` })
    let active = 0
    let maxActive = 0
    const extractor = { extract: async (source, context) => {
      active += 1; maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 1))
      const result = await vault.extractor.extract(source, context)
      active -= 1
      return result
    } }
    const run = new DocIndexer({ store: memoryStore(), list: vault.list, extractor })
    await Promise.all([run.schedule(), run.schedule(), run.schedule()])
    assert.equal(maxActive, 1)
    assert.equal(vault.calls.extract.length, 20, 'each document read once')
  })

  await test('indexer: a damaged store is cleared and rebuilt', async () => {
    const vault = makeVault()
    vault.put('a.md', { text: 'Rettung' })
    const store = memoryStore()
    store.load = async () => { throw new Error('corrupt') }
    const run = new DocIndexer({ store, list: vault.list, extractor: vault.extractor })
    await run.schedule()
    assert.equal(run.index.search('rettung').length, 1)
  })

  // Best-of time of the reference workload on an idle machine (see the performance test).
  const REFERENCE_MS = 20
  await test('performance: 2,000 pages index and query quickly', async () => {
    const words = ['Energie', 'Zelle', 'Mitochondrien', 'Integral', 'Ableitung', 'Gleichung', 'Straße', 'Übung', 'Fotosynthese', 'Revolution', 'Demokratie', 'Grammatik', 'Vokabeln', 'Säure', 'Base', 'Molekül']
    let seed = 7
    const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }
    const pageText = (n) => Array.from({ length: 350 }, () => words[Math.floor(random() * words.length)] + (random() < 0.3 ? `${Math.floor(random() * 500)}` : '')).join(' ') + ` Seitenmarke${n}`
    const vault = makeVault()
    for (let file = 0; file < 100; file += 1) vault.put(`Fach${file % 8}/Dokument${file}.pdf`, { pages: Array.from({ length: 20 }, (_, index) => ({ text: pageText(file * 20 + index) })) })
    const heapBefore = process.memoryUsage().heapUsed
    const started = performance.now()
    const run = new DocIndexer({ store: memoryStore(), list: vault.list, extractor: vault.extractor })
    await run.schedule()
    const buildMs = performance.now() - started
    const heapMb = (process.memoryUsage().heapUsed - heapBefore) / 1024 / 1024
    const queries = ['energie', 'zelle mitochondrien', 'strasse', 'ubung gleichung', 'seitenmarke1234', 'integral ableitung molekul', 'demo', 'x']
    // Query times are normalised by how slow this machine is at that moment: a fixed CPU workload (string keys, a map,
    // a sort, the same flavour as a query) takes REFERENCE_MS on an idle box. It is timed right before each round of
    // queries, so a burst of load (CI neighbours, parallel agents) slows the reference and the queries alike and
    // cancels out, while a real regression (a query slower than 150 ms of idle-machine time) still fails.
    const reference = (runs) => {
      let best = Infinity
      for (let run = 0; run < runs; run += 1) {
        const begin = performance.now()
        const map = new Map()
        for (let i = 0; i < 60000; i += 1) map.set(`k${(i * 7919) % 60000}`, i)
        const keys = [...map.keys()].sort()
        if (keys.length !== 60000) throw new Error('reference workload broke')
        best = Math.min(best, performance.now() - begin)
      }
      return best
    }
    // Warm-up: the first queries pay for JIT compilation and cold caches, which is not what the budget is about.
    for (const query of queries) run.index.search(query)
    const times = []
    const raw = []
    for (let round = 0; round < 25; round += 1) {
      const slowBefore = reference(3) / REFERENCE_MS
      const took = []
      for (const query of queries) {
        const begin = performance.now()
        run.index.search(query)
        took.push(performance.now() - begin)
      }
      // The slower of the two readings around the round: a burst that ends mid-round still counts.
      const factor = Math.max(1, slowBefore, reference(3) / REFERENCE_MS)
      for (const ms of took) {
        raw.push(ms)
        times.push(ms / factor)
      }
    }
    raw.sort((a, b) => a - b)
    times.sort((a, b) => a - b)
    const p = (q) => times[Math.min(times.length - 1, Math.floor(times.length * q))].toFixed(1)
    console.log(`  2,000 pages / 700k words: build ${buildMs.toFixed(0)} ms, heap +${heapMb.toFixed(0)} MB, query p50 ${p(0.5)} ms, p95 ${p(0.95)} ms, max ${times.at(-1).toFixed(1)} ms (idle-machine time; raw p95 ${raw[Math.floor(raw.length * 0.95)].toFixed(1)} ms)`)
    assert.equal(run.index.search('seitenmarke1234')[0].page, 1234 % 20 + 1)
    assert.ok(Number(p(0.95)) < 150, 'p95 query under 150 ms (idle-machine time)')
  })

  await test('OS search sync: an emptied note loses its sidecar text; deferred documents are sent again', async () => {
    const { docSearch } = await server.ssrLoadModule('/src/lib/docSearch/service.ts')
    const timers = []
    globalThis.window = { setTimeout: (fn, ms) => { timers.push(ms); return timers.length }, clearTimeout: () => undefined, fanotes: {} }
    const sent = []
    let deferNext = ['b.md']
    window.fanotes.syncOsSearch = async (payload) => {
      sent.push(payload)
      if (payload.upserts && deferNext.length) { const deferred = deferNext; deferNext = []; return { changed: 0, total: 0, deferred } }
      return { changed: 1, total: 1 }
    }
    const docs = [{ path: 'a.md', title: 'A', fingerprint: 'f1', status: 'indexed', ocrPages: 0, updatedAt: 1 }, { path: 'b.md', title: 'B', fingerprint: 'f1', status: 'indexed', ocrPages: 0, updatedAt: 1 }]
    const units = { 'a.md': [{ kind: 'note', source: 'text', text: 'alpha' }], 'b.md': [{ kind: 'note', source: 'text', text: 'beta' }] }
    docSearch.indexer = { index: { listDocs: () => docs, unitsOf: (path) => units[path] ?? [] } }
    docSearch.latest = { state: 'idle', pending: 0 }
    docSearch.osEnabled = true
    await docSearch.runOsSync()
    assert.ok(timers.includes(3000), 'a deferred document schedules a retry')
    assert.deepEqual([...docSearch.osSent.keys()], ['a.md'], 'the deferred document is not marked as sent')
    await docSearch.runOsSync()
    assert.deepEqual([...docSearch.osSent.keys()].sort(), ['a.md', 'b.md'])
    // The note is emptied after it was indexed: the empty upsert goes out, so the main process deletes the sidecar.
    units['a.md'] = []
    docs[0] = { ...docs[0], fingerprint: 'f2', updatedAt: 2 }
    sent.length = 0
    await docSearch.runOsSync()
    const upsert = sent.flatMap((payload) => payload.upserts ?? []).find((entry) => entry.path === 'a.md')
    assert.ok(upsert && upsert.units.length === 0, 'the emptied note is sent with no units')
    // A partial read with no text yet keeps the old sidecar.
    units['b.md'] = []
    docs[1] = { ...docs[1], fingerprint: 'f3', status: 'partial', updatedAt: 3 }
    sent.length = 0
    await docSearch.runOsSync()
    assert.ok(!sent.flatMap((payload) => payload.upserts ?? []).some((entry) => entry.path === 'b.md'))
    docSearch.osEnabled = false
    delete globalThis.window
  })
  await test('OS search sync: a note deleted after an exclusion change still loses its sidecar', async () => {
    const { docSearch } = await server.ssrLoadModule('/src/lib/docSearch/service.ts')
    globalThis.window = { setTimeout: () => 1, clearTimeout: () => undefined, fanotes: {} }
    const sent = []
    window.fanotes.syncOsSearch = async (payload) => { sent.push(payload); return { changed: 0, total: 0 } }
    const docs = [{ path: 'a.md', title: 'A', fingerprint: 'f1', status: 'indexed', ocrPages: 0, updatedAt: 1 }, { path: 'b.md', title: 'B', fingerprint: 'f1', status: 'indexed', ocrPages: 0, updatedAt: 1 }]
    docSearch.indexer = { index: { listDocs: () => docs, unitsOf: () => [{ kind: 'note', source: 'text', text: 'x' }] } }
    docSearch.latest = { state: 'idle', pending: 0 }
    docSearch.osEnabled = true
    docSearch.osExclusions = ''
    docSearch.osSent.clear()
    docSearch.osPruned = false
    await docSearch.runOsSync()
    assert.equal(docSearch.osPruned, true)
    docSearch.setOsExclusions('Privat')
    docs.splice(1, 1)
    sent.length = 0
    await docSearch.runOsSync()
    const keep = sent.find((payload) => payload.keep)?.keep
    assert.deepEqual(keep, ['a.md'], 'the keep list goes out so the main process drops the deleted note\'s sidecar')
    docSearch.osEnabled = false
    delete globalThis.window
  })
  await test('PDF find: the previous note\'s companion hits are cleared and a late read of another note is dropped', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(new URL('../src/components/usePdfFind.ts', import.meta.url), 'utf8')
    assert.match(source, /companionRef\.current = \{ annotations: \[\], transcriptLines: \[\] \}\n\s+void readCompanionFind\(companionPath\)/u, 'reset before the read starts')
    assert.match(source, /if \(optionsRef\.current\.path !== companionPath\) return/u, 'a read for another path is dropped')
    assert.match(source, /companionRef\.current = \{ annotations: \[\], transcriptLines: \[\] \}\n\s+if \(openRef\.current\) close\(false\)/u, 'reset when the document changes')
  })
} finally {
  await server.close()
}

let failed = 0
for (const [name, ok, error] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  if (!ok) { failed += 1; console.log('      ', error?.stack?.split('\n').slice(0, 9).join('\n       ')) }
}
console.log(`${results.length - failed}/${results.length} passed`)
if (failed) process.exitCode = 1
