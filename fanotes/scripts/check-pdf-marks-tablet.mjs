// A mark made on the tablet is painted at the same place on the desktop, and the other way round, also when the word
// stands on the page many times. The fixture holds one page as each side reads it; PdfSelectionPlaceTest.kt (Android)
// checks that the tablet writes exactly these marks and paints them at these places.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const fixture = JSON.parse(readFileSync(new URL('./fixtures/pdf-marks/tablet-desktop.json', import.meta.url), 'utf8'))
// Exact marks on the desktop came with pdfSelectionMarks.ts; a desktop without them has nothing to compare yet.
if (!existsSync(new URL('../src/lib/pdfSelectionMarks.ts', import.meta.url))) {
  console.log('PDF marks, tablet and desktop: NOT compared, this desktop has no exact marks yet')
  process.exit(0)
}
const server = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})
const bare = (text) => text.replace(/\s+/gu, '')

try {
  const lib = await server.ssrLoadModule('/src/lib/pdfTextMarks.ts')
  const { norm } = lib.pageTextIndex(fixture.desktopSpans)
  assert.equal(bare(norm), bare(fixture.androidText), 'both sides read the same characters')
  // Characters without white space before each span: the count both sides share.
  const before = []
  let count = 0
  for (const span of fixture.desktopSpans) {
    before.push(count)
    count += bare(span).length
  }
  for (const { start, end, mark, desktopQuote } of fixture.cases) {
    const from = bare(fixture.androidText.slice(0, start)).length
    const to = from + bare(fixture.androidText.slice(start, end)).length
    const note = lib.writePdfMarks('# Note\n', [mark])
    const read = lib.readPdfMarks(note)
    assert.equal(read.length, 1)
    assert.equal(read[0].nth, mark.nth)
    const painted = []
    for (const [span, segments] of lib.markSegmentsForQuotes(fixture.desktopSpans, read)) {
      for (const segment of segments) {
        const raw = fixture.desktopSpans[span]
        const at = before[span] + bare(raw.slice(0, segment.from)).length
        for (let offset = 0; offset < bare(raw.slice(segment.from, segment.to)).length; offset += 1) painted.push(at + offset)
      }
    }
    painted.sort((left, right) => left - right)
    assert.deepEqual(painted, Array.from({ length: to - from }, (_, index) => from + index), `desktop paints "${mark.quote}" (${mark.id}) where it was made`)

    // The same place marked on the desktop: the same occurrence and surroundings, the quote as its glyph runs join it.
    let at = 0
    while (norm[at] === ' ' || bare(norm.slice(0, at)).length < from) at += 1
    let stop = at
    while (bare(norm.slice(at, stop)).length < to - from) stop += 1
    const quote = norm.slice(at, stop)
    assert.equal(quote, desktopQuote)
    assert.equal(lib.quoteStarts(norm, quote).indexOf(at), mark.nth)
    assert.deepEqual(lib.contextAround(norm, at, quote.length), { pre: mark.pre ?? '', post: mark.post ?? '' })
  }
  console.log(`PDF marks, tablet and desktop: ${fixture.cases.length} places agree`)
} finally {
  await server.close()
}
