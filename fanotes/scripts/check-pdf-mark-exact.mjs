// Exact PDF text marks: one letter, a part of a word, the chosen occurrence of a repeated word, a colour, overlaps,
// a reader that splits the page text differently, and what older apps do with the stored marks.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const scratch = mkdtempSync(join(tmpdir(), 'pdf-mark-exact-'))
try {
  const m = await server.ssrLoadModule('/src/lib/pdfTextMarks.ts')
  const edit = await server.ssrLoadModule('/src/lib/pdfMarkEdit.ts')

  const spans = ['Energie bleibt erhalten.', 'Die Energie eines Systems', 'Elektrische Energie, Waerme']
  const painted = (texts, list) => {
    const out = []
    for (const [span, pieces] of m.markSegmentsForQuotes(texts, list)) for (const piece of pieces) out.push([span, texts[span].slice(piece.from, piece.to), piece.color])
    return out
  }
  const index = m.pageTextIndex(spans)
  const nthOf = (needle, at) => m.quoteStarts(index.norm, needle).indexOf(at)

  // 1. One letter: only that occurrence of "e", not the ~20 others on the page.
  const eAt = index.norm.indexOf('e', index.norm.indexOf('Energie') + 3)
  const letter = { quote: 'e', nth: nthOf('e', eAt) }
  assert.ok(letter.nth > 0)
  const one = painted(spans, [letter])
  assert.equal(one.length, 1, 'one painted piece')
  assert.equal(one[0][1], 'e')
  assert.equal(m.spanIndexesForQuotes(spans, [{ quote: 'e' }]).length, 0, 'a single letter without an occurrence is never every "e"')

  // 2. Part of a word, on the chosen one of three "Energie".
  const secondEnergie = index.norm.indexOf('Energie', index.norm.indexOf('Energie') + 1)
  const part = { quote: 'ner', nth: nthOf('ner', secondEnergie + 1), color: '#22c55e' }
  assert.deepEqual(painted(spans, [part]), [[1, 'ner', '#22c55e']])

  // 3. Two marks in one run keep their own pieces (the old union painted everything in between).
  const twin = painted(spans, [{ quote: 'En', nth: 0 }, { quote: 'ten', nth: 0 }])
  assert.deepEqual(twin.map((p) => p[1]), ['En', 'ten'])

  // 4. Overlap: the mark added last is on top, the other stays where it is not covered.
  const overlap = painted(spans, [{ quote: 'Energie bleibt', nth: 0, color: '#f97316' }, { quote: 'bleibt erhalten.', nth: 0, color: '#38bdf8' }])
  assert.deepEqual(overlap, [[0, 'Energie ', '#f97316'], [0, 'bleibt erhalten.', '#38bdf8']])

  // 5. A marked passage over several glyph runs (a word split by kerning): the page text joins runs with a space.
  const split = ['Kon', 'ten', 'Fi', 'nale']
  const splitIndex = m.pageTextIndex(split)
  const startAt = splitIndex.norm.indexOf('on ten F')
  assert.ok(startAt >= 0)
  const splitMark = { quote: 'on ten F', nth: 0, ...m.contextAround(splitIndex.norm, startAt, 'on ten F'.length) }
  assert.deepEqual(painted(split, [splitMark]).map((p) => p[1]), ['on', 'ten', 'F'])
  // A reader that joins the runs without a space, or in runs cut elsewhere, lands on the same letters.
  assert.deepEqual(painted(['Konten', 'Finale'], [splitMark]).map((p) => p[1]), ['onten', 'F'])
  assert.deepEqual(painted(['K', 'o', 'nt', 'enFi', 'nale'], [splitMark]).map((p) => p[1]), ['o', 'nt', 'enF'])

  // 6. Another reader extracts the page differently (an extra run with the word in front). nth alone moves to another
  //    "Energie"; the stored surroundings keep the mark on the chosen one.
  const here = ['Energie im Titel', 'und', 'Energie im Text', 'am Ende', 'Energie']
  const hereIndex = m.pageTextIndex(here)
  const starts = m.quoteStarts(hereIndex.norm, 'Energie')
  const chosen = starts[1]
  const anchored = { quote: 'Energie', nth: 1, ...m.contextAround(hereIndex.norm, chosen, 'Energie'.length) }
  assert.deepEqual(painted(here, [anchored]).map((p) => p[0]), [2], 'same reader: the chosen one')
  const there = ['Energie-Skript', 'Energie im Titel und', 'Energie im Text', 'am Ende', 'Energie']
  assert.deepEqual(painted(there, [anchored]).map((p) => p[0]), [2], 'other reader: still the chosen one')
  assert.deepEqual(painted(there, [{ quote: 'Energie', nth: 1 }]).map((p) => p[0]), [1], 'without the anchor, nth alone lands on another one')

  // 7. Round trip, colour, and the legacy block that has no new fields.
  const note = 'Text\n'
  const marked = edit.markPdfNote(note, [{ page: 1, quote: 'ner', nth: 2, pre: 'Die E', post: 'gie' }], '#f97316')
  const read = m.readPdfMarks(marked)
  assert.equal(read.length, 1)
  assert.deepEqual([read[0].color, read[0].nth, read[0].pre, read[0].post], ['#f97316', 2, 'DieE', 'gie'])
  const yellow = edit.markPdfNote(note, [{ page: 1, quote: 'ner', nth: 2 }], '#facc15')
  assert.ok(!/color/u.test(yellow), 'the default yellow is stored as no colour, exactly what older apps wrote')
  const legacy = `x\n<!-- fanotes-pdf-marks-v1\n{"marks":[{"id":"a","page":1,"quote":"Energie","kind":"highlight"}]}\n-->\n`
  const legacyMark = m.readPdfMarks(legacy)[0]
  assert.deepEqual(Object.keys(legacyMark).sort(), ['id', 'kind', 'page', 'quote'])
  assert.deepEqual(painted(spans, [legacyMark]).map((p) => p[1]), ['Energie', 'Energie', 'Energie'], 'an old mark still lights every occurrence, in the old colour')
  assert.equal(edit.changePdfNoteMark(legacy, 'a', { color: '#22c55e' }) !== null, true)
  assert.equal(m.readPdfMarks(edit.changePdfNoteMark(legacy, 'a', { color: '#22c55e' }))[0].color, '#22c55e')
  assert.equal(m.readPdfMarks(edit.changePdfNoteMark(legacy, 'a', { remove: true })).length, 0)

  // 8. The eraser / unmark of exactly the selected characters keeps the rest, pinned to its occurrence.
  const marks = [{ id: 'w', page: 1, quote: 'Energie bleibt', kind: 'highlight', nth: 0, color: '#38bdf8' }]
  const rest = m.unmarkPdfRange(marks, 1, spans, 0, 3)
  assert.equal(rest.length, 1)
  assert.equal(rest[0].quote, 'rgie bleibt')
  assert.equal(rest[0].color, '#38bdf8')
  assert.equal(rest[0].nth, 0)
  const oneLetterLeft = m.unmarkPdfRange([{ id: 'x', page: 1, quote: 'Energie', kind: 'highlight', nth: 0 }], 1, spans, 0, 6)
  assert.equal(oneLetterLeft[0].quote, 'e', 'one letter can stay a mark')

  // 8a. The eraser takes only the touched piece of a run, not the whole run.
  const cutPiece = m.unmarkPdfSpanRanges([{ id: 'p', page: 1, quote: 'Energie bleibt', kind: 'highlight', nth: 0, color: '#22c55e' }], 1, spans, [{ span: 0, from: 0, to: 3 }])
  assert.equal(cutPiece.length, 1)
  assert.equal(cutPiece[0].quote, 'rgie bleibt')
  assert.equal(cutPiece[0].color, '#22c55e')
  assert.deepEqual(painted(spans, cutPiece).map((p) => p[1]), ['rgie bleibt'])
  const untouched = [{ id: 'q', page: 1, quote: 'Energie', kind: 'highlight', nth: 0 }]
  assert.equal(m.unmarkPdfSpanRanges(untouched, 1, spans, [{ span: 0, from: 12, to: 20 }]), untouched, 'a piece with no mark on it changes nothing')

  // 8b. The export, preview.pdf and the web viewer paint the same characters and colour from the text items.
  const geometry = await server.ssrLoadModule('/src/lib/pdfMarkGeometry.ts')
  const items = spans.map((str) => ({ str }))
  const letterPieces = geometry.pdfMarkPieces(items, [{ id: 'a', page: 1, quote: 'n', kind: 'highlight', nth: 0, color: '#22c55e' }])
  assert.equal(letterPieces.length, 1)
  assert.equal(letterPieces[0].item, 0)
  assert.equal(letterPieces[0].color, '#22c55e')
  assert.ok(letterPieces[0].start > 0.02 && letterPieces[0].end - letterPieces[0].start < 0.08, `one letter is a narrow piece ${JSON.stringify(letterPieces[0])}`)
  const wholeItem = geometry.pdfMarkPieces(items, [{ id: 'b', page: 1, quote: 'Die Energie eines Systems', kind: 'underline' }])
  assert.deepEqual(wholeItem.map((p) => [p.item, p.start, p.end, p.kind]), [[1, 0, 1, 'underline']])
  const stacked = geometry.pdfMarkPieces(items, [{ id: 'c', page: 1, quote: 'Energie bleibt', nth: 0, color: '#f97316' }, { id: 'd', page: 1, quote: 'bleibt erhalten.', nth: 0, color: '#38bdf8' }])
  assert.equal(stacked.length, 2)
  assert.ok(stacked[0].end <= stacked[1].start + 1e-9, 'the pieces do not overlap')
  assert.deepEqual(stacked.map((p) => p.color), ['#f97316', '#38bdf8'])
  // The eraser keeps colour and anchor of what remains.
  const partly = m.unmarkPdfSpans([{ id: 'e', page: 1, quote: 'Energie bleibt erhalten. Die Energie eines Systems', kind: 'highlight', nth: 0, color: '#38bdf8' }], 1, spans, [1])
  assert.equal(partly.length, 1)
  assert.equal(partly[0].quote, 'Energie bleibt erhalten.')
  assert.equal(partly[0].color, '#38bdf8')

  // 8c. The exported PDF (and preview.pdf, which is written by the same function) paints the exact characters.
  {
    const { plainPdf } = await import('./lib/pdf-mark-fixtures.mjs')
    const { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream, PDFArray } = await import('pdf-lib')
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const exporter = await server.ssrLoadModule('/src/lib/noteExport/pdfNote.ts')
    const original = new Uint8Array(await plainPdf())
    const loaded = await pdfjs.getDocument({ data: original.slice(), useSystemFonts: true, isEvalSupported: false }).promise
    const pageText = async (number) => (await (await loaded.getPage(number)).getTextContent()).items.map((item) => ({ str: item.str, transform: item.transform, width: item.width, height: item.height }))
    const firstLine = (await pageText(1))[0]
    const cut = firstLine.str.indexOf('n')
    const out = await exporter.exportAnnotatedPdfNote({
      original,
      snapshot: null,
      marks: [
        { id: 'l', page: 1, quote: 'n', kind: 'highlight', nth: 0, color: '#22c55e' },
        { id: 'w', page: 1, quote: 'Die Energie eines Systems ist konstant,', kind: 'highlight', nth: 0 },
      ],
      pageText,
      loadFont: async () => new Uint8Array(),
    })
    const doc = await PDFDocument.load(out)
    const contents = doc.getPages()[0].node.Contents()
    const streams = contents instanceof PDFArray ? contents.asArray().map((ref) => doc.context.lookup(ref)) : [contents]
    const text = streams.map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1')).join('\n')
    const quads = [...text.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) rg ([-\d.]+) ([-\d.]+) m ([-\d.]+) ([-\d.]+) l/gu)].map((match) => ({ rgb: match.slice(1, 4).map(Number), x0: Number(match[4]), x1: Number(match[6]) }))
    assert.equal(quads.length, 2, `two quads in the exported page: ${text.slice(0, 300)}`)
    const [letterQuad, lineQuad] = quads
    assert.deepEqual(letterQuad.rgb.map((value) => Math.round(value * 255)), [34, 197, 94], 'the letter is green')
    assert.ok(letterQuad.x1 - letterQuad.x0 < firstLine.width * 0.1 && letterQuad.x0 > firstLine.transform[4], 'one letter wide, inside the line')
    assert.deepEqual(lineQuad.rgb.map((value) => Math.round(value * 255)), [255, 214, 90], 'no colour is the original yellow')
    assert.ok(cut === 1 && lineQuad.x1 - lineQuad.x0 > 100)
  }

  // 9. Older apps: run the new block through the previous reader and writer.
  // The reader/writer older apps run: a frozen copy of the file as it was before this change.
  const old = await server.ssrLoadModule(`/@fs${join(root, 'scripts/fixtures/pdf-marks/oldPdfTextMarks.ts')}`)
  const withLetter = edit.markPdfNote(edit.markPdfNote(note, [{ page: 1, quote: 'ner', nth: 2, pre: 'DieE', post: 'gie' }], '#f97316'), [{ page: 1, quote: 'e', nth: 7, pre: 'Die', post: 'nergie' }], '#22c55e')
  const seen = old.readPdfMarks(withLetter)
  assert.equal(seen.length, 2, 'an older app reads both marks, the one letter too')
  assert.deepEqual(seen.map((mark) => mark.quote), ['ner', 'e'])
  assert.deepEqual(seen.map((mark) => mark.nth), [2, 7], 'and the same occurrence')
  assert.deepEqual(old.spanIndexesForQuotes(spans, seen), [2], 'it shows the part-word mark and ignores the one letter')
  const saved = old.writePdfMarks(withLetter, old.addPdfMark(seen, { page: 2, quote: 'anderes' }))
  const after = m.readPdfMarks(saved)
  assert.deepEqual(after.map((mark) => mark.quote), ['ner', 'e', 'anderes'], 'an older app saving the note keeps the one-letter mark')
  assert.deepEqual(after.map((mark) => mark.nth), [2, 7, undefined])
  assert.ok(after.every((mark) => mark.color === undefined), 'older apps drop the colour and anchor, never the mark')

  // 10. The limit: a full note refuses the new mark and never deletes an existing one.
  {
    const full = Array.from({ length: m.PDF_MARKS_ADD_MAX }, (_, i) => ({ id: `f${i}`, page: 1, quote: `Wort${i}`, kind: 'highlight', nth: 0 }))
    const refused = m.addPdfMark(full, { page: 1, quote: 'neu', nth: 0 })
    assert.deepEqual(refused.map((mark) => mark.id), full.map((mark) => mark.id), 'the oldest mark is still there')
    assert.equal(m.addPdfMark(full.slice(1), { page: 1, quote: 'neu', nth: 0 }).length, full.length, 'room for one more below the limit')
    assert.equal(m.pdfMarksHaveRoom(full, [{ page: 1, quote: 'Wort3', nth: 0 }]), true, 'a passage that is marked already takes no room')
    assert.equal(m.pdfMarksHaveRoom(full, [{ page: 1, quote: 'neu', nth: 0 }]), false)
    assert.equal(edit.markPdfNote(m.writePdfMarks('x\n', full), [{ page: 1, quote: 'neu', nth: 0 }], '#22c55e'), null, 'nothing is written when the note is full')
    // A file with more marks than anyone can add (older apps, other devices, erased pieces) keeps all of them when saved.
    const many = Array.from({ length: 1500 }, (_, i) => ({ id: `g${i}`, page: 1 + (i % 7), quote: `Zitat ${i}`, kind: 'highlight' }))
    const text = m.writePdfMarks('x\n', many)
    assert.equal(m.readPdfMarks(text).length, 1500)
    assert.equal(m.readPdfMarks(m.writePdfMarks(text, m.readPdfMarks(text))).length, 1500, 'read, save, read: none lost')
    assert.equal(edit.changePdfNoteMark(text, 'g1499', { color: '#22c55e' }) !== null && m.readPdfMarks(edit.changePdfNoteMark(text, 'g1499', { color: '#22c55e' })).length, 1500)
    const pieces = m.unmarkPdfSpans([{ id: 'u', page: 1, quote: 'Energie bleibt erhalten.', kind: 'highlight' }], 1, spans, [0])
    assert.ok(pieces.length <= 1)
  }

  // 11. The look of a highlight follows the paper under it, in every painter.
  {
    const paint = await server.ssrLoadModule('/src/lib/pdfMarkPaint.ts')
    const { colorDistance, contrast } = await import('./lib/png-pixels.mjs')
    // Top half dark with light letters, bottom half light with dark letters.
    const [w, h] = [40, 40]
    const pixels = Array.from({ length: w * h }, (_, i) => {
      const letter = i % 5 < 2
      const value = (Math.floor(i / w) < h / 2) !== letter ? 24 : 250
      return [value, value, value, 255]
    }).flat()
    const tones = paint.tonesOfPixels(pixels, w, h)
    const box = (left, top, width, height) => [[left, top], [left + width, top], [left + width, top + height], [left, top + height]]
    assert.equal(paint.pdfMarkLook(tones, box(0.1, 0.1, 0.5, 0.2)), paint.PDF_MARK_ON_DARK)
    assert.equal(paint.pdfMarkLook(tones, box(0.1, 0.7, 0.5, 0.2)), paint.PDF_MARK_ON_LIGHT)
    assert.equal(paint.pdfMarkLook(tones, box(1.2, -3, 0, 0)), paint.PDF_MARK_ON_DARK, 'a box beside the page reads its edge')
    assert.equal(paint.pdfMarkLook(null, box(0, 0, 1, 1)), paint.PDF_MARK_ON_LIGHT)
    // A dark label on a slope over white paper: the box around it is mostly white, the label itself is dark.
    const slope = Array.from({ length: 100 * 100 }, (_, i) => { const v = Math.abs(i % 100 - Math.floor(i / 100)) < 8 ? 20 : 255; return [v, v, v, 255] }).flat()
    const label = [[0.13, 0.07], [0.93, 0.87], [0.87, 0.93], [0.07, 0.13]]
    assert.equal(paint.pdfMarkLook(paint.tonesOfPixels(slope, 100, 100), label), paint.PDF_MARK_ON_DARK)
    assert.equal(paint.pdfMarkLook(paint.tonesOfPixels(slope, 100, 100), box(0.07, 0.07, 0.86, 0.86)), paint.PDF_MARK_ON_LIGHT)
    const mix = (look, hex, under) => under.map((b, i) => {
      const c = Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16)
      return (1 - look.alpha) * b + look.alpha * (look.blend === 'multiply' ? c * b / 255 : 255 - (255 - c) * (255 - b) / 255)
    })
    const [black, white] = [[0, 0, 0], [255, 255, 255]]
    for (const hex of m.PDF_MARK_COLORS) {
      assert.ok(contrast(mix(paint.PDF_MARK_ON_LIGHT, hex, white), mix(paint.PDF_MARK_ON_LIGHT, hex, black)) >= 7, `${hex} on white`)
      for (const grey of [0, 24, 40]) {
        const paper = mix(paint.PDF_MARK_ON_DARK, hex, [grey, grey, grey])
        assert.ok(contrast(paper, mix(paint.PDF_MARK_ON_DARK, hex, white)) >= 7, `${hex} on grey ${grey}`)
        assert.ok(colorDistance(paper, [grey, grey, grey]) > 15, `${hex} shows on grey ${grey}`)
      }
    }
  }

  console.log('pdf-mark-exact: ok')
} finally {
  rmSync(scratch, { recursive: true, force: true })
  await server.close()
}
