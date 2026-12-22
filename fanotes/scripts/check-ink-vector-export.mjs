// Vector export of handwriting notes and annotated PDF notes, and the DOCX wrapper.
// Run: node scripts/check-note-export.mjs [filter]
// Reads every produced PDF back with pdf.js (text, operators) and pdf-lib (graphics states, page count).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
const JSZip = require('jszip')
const sax = require('sax')
const pdfLib = require('pdf-lib')
const pdfjs = await import(path.join(appRoot, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs'))
const filter = process.argv[2] ?? ''
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false } })
const load = (file) => vite.ssrLoadModule(file)
const results = []
const test = async (name, body) => {
  if (filter && !name.includes(filter)) return
  try {
    await body()
    results.push(['PASS', name])
  } catch (error) {
    results.push(['FAIL', name, error])
  }
}

const loadFont = async (key) => {
  const [dir, file] = key.split('/')
  const base = dir === 'writing' ? path.join(appRoot, 'public/writing/fonts') : path.join(appRoot, 'node_modules/pdfjs-dist/standard_fonts')
  return new Uint8Array(fs.readFileSync(path.join(base, file)))
}
const options = { format: 'pdf', pageSize: 'a4', margins: 'normal', includeTitle: true, pageNumbers: false, paperBackground: false, annotations: true }

const openPdf = async (bytes) => {
  const data = new Uint8Array(bytes)
  return pdfjs.getDocument({ data, useSystemFonts: false, standardFontDataUrl: path.join(appRoot, 'node_modules/pdfjs-dist/standard_fonts/'), verbosity: 0 }).promise
}
const pageText = async (pdf, number) => (await (await pdf.getPage(number)).getTextContent()).items.map((item) => item.str).join('').replace(/\s+/gu, ' ')
/** Counts path painting operators and image paints on a page. */
const opCounts = async (pdf, number) => {
  const list = await (await pdf.getPage(number)).getOperatorList()
  const counts = { stroke: 0, fill: 0, image: 0, constructPath: 0 }
  const paint = (op) => {
    if (op === pdfjs.OPS.stroke || op === pdfjs.OPS.closeStroke || op === pdfjs.OPS.fillStroke) counts.stroke += 1
    if (op === pdfjs.OPS.fill || op === pdfjs.OPS.eoFill || op === pdfjs.OPS.fillStroke) counts.fill += 1
  }
  list.fnArray.forEach((fn, index) => {
    // pdf.js folds the painting operator into the path it paints.
    if (fn === pdfjs.OPS.constructPath) paint(list.argsArray[index][0])
    paint(fn)
    if (fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject || fn === pdfjs.OPS.paintImageMaskXObject) counts.image += 1
    if (fn === pdfjs.OPS.constructPath) counts.constructPath += 1
  })
  return counts
}
const wave = (row, rows, points = 60, extra = {}) => ({
  points: Array.from({ length: points }, (_unused, index) => ({ x: 0.1 + index * 0.012, y: row / rows + Math.sin(index / 5) * 0.004, pressure: 0.3 + 0.5 * Math.abs(Math.sin(index / 9)) })),
  baseWidth: 3,
  pressureEnabled: true,
  color: '#1f3a8a',
  ...extra,
})
const baseSheet = (strokes, extra = {}) => ({
  title: 'Test note',
  width: 900,
  height: 2400,
  strokes,
  smoothing: 0.5,
  paper: { style: 'grid', squareMm: 0 },
  fields: [],
  ...extra,
})

await test('stroke outline: pressure widths become stroked path runs with curves', async () => {
  const geometry = await load('/src/lib/noteExport/inkGeometry.ts')
  const res = { gs: () => 'G1', group: () => 'Gr1' }
  const pressure = []
  assert.equal(geometry.emitStroke(pressure, res, wave(10, 100), 900, 1000, 0.5), true)
  const text = pressure.join('\n')
  const widths = [...text.matchAll(/([\d.]+) w/gu)].map((match) => Number(match[1]))
  assert.ok(new Set(widths).size > 3, 'pressure produces several line widths')
  assert.ok(/ c\n/u.test(`${text}\n`) && /\nS/u.test(text), 'smoothed segments are curves and are stroked')
  assert.ok(text.includes('1 J') || text.includes('1 j'), 'round caps and joins like the screen')
  const constant = []
  geometry.emitStroke(constant, res, { ...wave(10, 100), pressureEnabled: false }, 900, 1000, 0.5)
  assert.equal(constant.join('\n').match(/ w\n/gu)?.length ?? 0, 1, 'constant width is one path')
  assert.equal(geometry.parseInkColor('#ff0000')[0], 1)
})

await test('pagination: a stroke over a break is on both pages, strokes clear of it only on one', async () => {
  const { exportInkPdfDetailed } = await load('/src/lib/noteExport/inkPdf.ts')
  const height = 3000
  const at = (y) => y / height
  const strokes = [
    { points: [{ x: 0.1, y: at(100) }, { x: 0.8, y: at(110) }], baseWidth: 3, color: '#1f3a8a' },
    // 800 px tall: longer than the room a cut may move, so the cut has to cross it.
    { points: [{ x: 0.5, y: at(800) }, { x: 0.5, y: at(1700) }], baseWidth: 4, color: '#c62f4a' },
    { points: [{ x: 0.1, y: at(2000) }, { x: 0.8, y: at(2010) }], baseWidth: 3, color: '#1f3a8a' },
  ]
  const result = await exportInkPdfDetailed(baseSheet(strokes, { height }), { ...options, includeTitle: false }, loadFont)
  assert.equal(result.pages.length, 2, `pages ${JSON.stringify(result.pages)}`)
  const pdf = await openPdf(result.bytes)
  assert.equal(pdf.numPages, result.pages.length)
  const counts = [await opCounts(pdf, 1), await opCounts(pdf, 2)]
  assert.equal(counts[0].stroke, 2, 'page 1: the first stroke and the tall one')
  assert.equal(counts[1].stroke, 2, 'page 2: the rest of the tall one and the last stroke')
  const cut = result.pages[0].y1
  assert.ok(cut > 800 && cut < 1700 && cut > 1300, `cut at ${cut} runs through the tall stroke`)
  // A free row within the last quarter of the page is taken instead.
  const free = await exportInkPdfDetailed(baseSheet([strokes[0], { points: [{ x: 0.5, y: at(1200) }, { x: 0.5, y: at(1700) }], baseWidth: 4, color: '#c62f4a' }], { height }), { ...options, includeTitle: false }, loadFont)
  assert.ok(free.pages[0].y1 <= 1200, `cut ${free.pages[0].y1} keeps the stroke whole`)
})

await test('page cuts prefer empty rows', async () => {
  const { planInkPages } = await load('/src/lib/noteExport/inkPdf.ts')
  const rows = new Int32Array(3000).fill(1)
  for (let row = 1100; row < 1130; row += 1) rows[row] = 0
  const pages = planInkPages({ height: 3000, rows, usedBottom: 2500 }, 1280, 1280, false)
  assert.equal(pages[0].y0, 0)
  assert.ok(pages[0].y1 >= 1100 && pages[0].y1 < 1130, `cut ${pages[0].y1}`)
  assert.equal(pages[pages.length - 1].y1, 2500)
  const own = planInkPages({ height: 3000, rows, usedBottom: 2500 }, 1000, 1000, true)
  assert.equal(own[0].y1, 1000)
})

await test('text fields are real selectable text (Unicode, markdown, wrapping)', async () => {
  const { exportInkPdfDetailed } = await load('/src/lib/noteExport/inkPdf.ts')
  const sheet = baseSheet([wave(100, 1000)], {
    fields: [
      { id: 'a', left: 100, top: 300, width: 220, fontSize: 18, text: 'x ≤ 1 α' },
      { id: 'b', left: 100, top: 400, width: 200, fontSize: 16, text: '# Heading\nSome **bold** and *italic* words that must wrap inside the narrow field width.\n- one\n- two' },
    ],
  })
  const result = await exportInkPdfDetailed(sheet, options, loadFont)
  const pdf = await openPdf(result.bytes)
  const text = await pageText(pdf, 1)
  assert.ok(text.includes('x ≤ 1 α'), `extracted: ${text}`)
  assert.ok(text.includes('Heading') && text.includes('bold') && text.includes('italic'), text)
  assert.ok(text.includes('Test note'), 'title is text')
  assert.deepEqual(result.pages[0].fieldIds, ['a', 'b'])
  const doc = await pdfLib.PDFDocument.load(result.bytes)
  assert.equal(doc.getTitle(), 'Test note')
  const lines = (await (await pdf.getPage(1)).getTextContent()).items.filter((item) => item.str.trim())
  const wrapped = lines.filter((item) => /wrap|narrow|words|field/u.test(item.str))
  assert.ok(new Set(wrapped.map((item) => Math.round(item.transform[5]))).size >= 2, 'long text wraps to several lines')
  const ink = await opCounts(pdf, 1)
  assert.equal(ink.image, 0, 'no raster images')
})

await test('highlighter uses a constant-alpha graphics state with Multiply', async () => {
  const { exportInkPdfDetailed } = await load('/src/lib/noteExport/inkPdf.ts')
  const marker = { points: [{ x: 0.1, y: 0.1 }, { x: 0.8, y: 0.1 }], baseWidth: 22, color: '#ffe600', purpose: 'art', brush: 'highlighter', opacity: 1 }
  const result = await exportInkPdfDetailed(baseSheet([marker, wave(300, 1000)]), options, loadFont)
  const doc = await pdfLib.PDFDocument.load(result.bytes)
  const states = []
  const resources = doc.getPage(0).node.Resources()
  const extGState = resources.lookup(pdfLib.PDFName.of('ExtGState'), pdfLib.PDFDict)
  for (const key of extGState.keys()) {
    const dict = extGState.lookup(key, pdfLib.PDFDict)
    states.push({ CA: dict.lookup(pdfLib.PDFName.of('CA'))?.asNumber(), BM: dict.lookup(pdfLib.PDFName.of('BM'))?.toString() })
  }
  assert.ok(states.some((state) => Math.abs(state.CA - 0.34) < 0.001 && state.BM === '/Multiply'), JSON.stringify(states))
  // A pressure marker is one transparency group composited once.
  const pressureMarker = { ...marker, pressureEnabled: true, points: Array.from({ length: 30 }, (_u, i) => ({ x: 0.1 + i * 0.02, y: 0.2, pressure: 0.3 + (i % 5) * 0.1 })) }
  const second = await exportInkPdfDetailed(baseSheet([pressureMarker]), options, loadFont)
  const loaded = await pdfLib.PDFDocument.load(second.bytes)
  const xobjects = loaded.getPage(0).node.Resources().lookup(pdfLib.PDFName.of('XObject'), pdfLib.PDFDict)
  const group = xobjects.lookup(xobjects.keys()[0])
  assert.equal(group.dict.lookup(pdfLib.PDFName.of('Group'), pdfLib.PDFDict).lookup(pdfLib.PDFName.of('S')).toString(), '/Transparency')
})

await test('pictures are embedded as PNG, paper background as vector lines', async () => {
  const { exportInkPdfDetailed } = await load('/src/lib/noteExport/inkPdf.ts')
  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  const sheet = baseSheet([], { images: [{ x: 100, y: 100, width: 200, height: 150, bytes: png, mime: 'image/png' }] })
  const result = await exportInkPdfDetailed(sheet, { ...options, paperBackground: true }, loadFont)
  const pdf = await openPdf(result.bytes)
  const counts = await opCounts(pdf, 1)
  assert.equal(counts.image, 1)
  assert.ok(counts.stroke >= 1, 'ruling is stroked lines')
  const plain = await exportInkPdfDetailed(sheet, options, loadFont)
  assert.ok((await opCounts(await openPdf(plain.bytes), 1)).stroke === 0, 'no ruling without the option')
})

const buildTwoPagePdf = async () => {
  const doc = await pdfLib.PDFDocument.create()
  const font = await doc.embedFont(pdfLib.StandardFonts.Helvetica)
  for (const label of ['First page text', 'Second page text']) {
    const page = doc.addPage([600, 800])
    page.drawText(label, { x: 60, y: 700, size: 24, font })
  }
  return new Uint8Array(await doc.save())
}

await test('annotated PDF note: original pages and text stay, ink lands on the marked page', async () => {
  const { exportAnnotatedPdfNote, exportAnnotatedPdfNoteDetailed } = await load('/src/lib/noteExport/pdfNote.ts')
  const original = await buildTwoPagePdf()
  // Paper 600 x 1616: page 1 at top 0, page 2 at top 816 (16 px gap).
  const snapshot = {
    paperWidth: 600,
    paperHeight: 1632,
    smoothing: 0.5,
    strokes: [{ points: [{ x: 0.2, y: (816 + 200) / 1632 }, { x: 0.8, y: (816 + 220) / 1632 }, { x: 0.5, y: (816 + 300) / 1632 }], baseWidth: 4, color: '#c62f4a' }],
    pages: [
      { page: 1, side: false, left: 0, top: 0, width: 600, height: 800, rotation: 0 },
      { page: 2, side: false, left: 0, top: 816, width: 600, height: 800, rotation: 0 },
    ],
    fields: [{ id: 'f', page: 2, left: 60, top: 816 + 400, width: 300, fontSize: 18, text: 'Margin note ≤ α', color: '#1f8a5b' }],
  }
  const marks = [{ id: 'm', page: 1, quote: 'First page text', kind: 'highlight' }]
  const pageText2 = async (number) => {
    const page = await (await openPdf(original)).getPage(number)
    const content = await page.getTextContent()
    return content.items.map((item) => ({ str: item.str, transform: item.transform, width: item.width, height: item.height }))
  }
  const bytes = await exportAnnotatedPdfNote({ original, snapshot, marks, pageText: pageText2, loadFont })
  const pdf = await openPdf(bytes)
  assert.equal(pdf.numPages, 2)
  assert.ok((await pageText(pdf, 1)).includes('First page text'), 'original text still selectable')
  assert.ok((await pageText(pdf, 2)).includes('Second page text'))
  assert.ok((await pageText(pdf, 2)).includes('Margin note ≤ α'), 'text box text')
  const one = await opCounts(pdf, 1)
  const two = await opCounts(pdf, 2)
  assert.ok(two.stroke >= 1, 'ink on page 2')
  assert.equal(one.stroke, 0, 'no ink on page 1')
  assert.ok(one.fill >= 1, 'highlight fill on page 1')
  // The highlight multiplies with light paper; on a dark page it is screened, so white letters stay white.
  const blends = async (file) => {
    const states = (await pdfLib.PDFDocument.load(file)).getPage(0).node.Resources().lookup(pdfLib.PDFName.of('ExtGState'), pdfLib.PDFDict)
    return states.keys().map((key) => String(states.lookup(key, pdfLib.PDFDict).get(pdfLib.PDFName.of('BM')))).filter((name) => name !== 'undefined')
  }
  assert.deepEqual(await blends(bytes), ['/Multiply'])
  const darkTones = async () => ({ width: 2, height: 2, luma: new Uint8Array(4).fill(20) })
  assert.deepEqual(await blends(await exportAnnotatedPdfNote({ original, snapshot, marks, pageText: pageText2, pageTones: darkTones, loadFont })), ['/Screen'])
  assert.deepEqual(await blends(await exportAnnotatedPdfNote({ original, snapshot, marks, pageText: pageText2, pageTones: async () => { throw new Error('no canvas') }, loadFont })), ['/Multiply'], 'an unreadable page is taken as light')
  // Ink at the right place: the stroke's first point is 200 px below the top of page 2.
  const doc = await pdfLib.PDFDocument.load(bytes)
  assert.equal(doc.getPageCount(), 2)
  // Side pages: an extra page after their PDF page.
  const withSide = await exportAnnotatedPdfNoteDetailed({
    original,
    snapshot: { ...snapshot, pages: [...snapshot.pages, { page: 1, side: true, left: 0, top: 1700, width: 600, height: 800, rotation: 0 }], paperHeight: 2600, strokes: [{ points: [{ x: 0.3, y: 1900 / 2600 }, { x: 0.6, y: 2000 / 2600 }], baseWidth: 3, color: '#000000' }], fields: [] },
    marks: [],
    loadFont,
  })
  assert.equal((await pdfLib.PDFDocument.load(withSide.bytes)).getPageCount(), 3)
  assert.deepEqual(withSide.pages, [{ page: 1, side: false }, { page: 1, side: true }, { page: 2, side: false }])
  // A text box on a side page alone (no ink) brings that page along and is drawn there, not on the PDF page.
  const sideField = { id: 'tf-side', page: 2, side: true, left: 40, top: 900, width: 240, fontSize: 16, text: 'daneben' }
  const textOnly = await exportAnnotatedPdfNoteDetailed({
    original,
    snapshot: { ...snapshot, pages: [...snapshot.pages, { page: 2, side: true, left: 0, top: 850, width: 600, height: 800, rotation: 0 }], paperHeight: 2600, strokes: [], fields: [sideField] },
    marks: [],
    loadFont,
  })
  assert.deepEqual(textOnly.pages, [{ page: 1, side: false }, { page: 2, side: false }, { page: 2, side: true }])
  const textPdf = await openPdf(textOnly.bytes)
  assert.ok((await pageText(textPdf, 3)).includes('daneben'), 'the text is on the side page')
  assert.ok(!(await pageText(textPdf, 2)).includes('daneben'), 'and not on the PDF page')
  // `blankSidePages`: side pages without writing are exported too, each after its PDF page, with its size.
  const bothSides = {
    ...snapshot,
    paperWidth: 1216,
    // The same ink in paper px: it stays on PDF page 2, left of the side column.
    strokes: snapshot.strokes.map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, x: point.x * 600 / 1216 })) })),
    pages: [...snapshot.pages, ...snapshot.pages.map((box) => ({ ...box, side: true, left: 616 }))],
  }
  const everyPair = [{ page: 1, side: false }, { page: 1, side: true }, { page: 2, side: false }, { page: 2, side: true }]
  const writtenOnPdfOnly = await exportAnnotatedPdfNoteDetailed({ original, snapshot: bothSides, marks: [], loadFont })
  assert.deepEqual(writtenOnPdfOnly.pages, [{ page: 1, side: false }, { page: 2, side: false }], 'empty side pages stay out without the option')
  const withBlank = await exportAnnotatedPdfNoteDetailed({ original, snapshot: bothSides, marks: [], loadFont, blankSidePages: true })
  assert.deepEqual(withBlank.pages, everyPair)
  // A note with nothing written at all still gets its blank side pages.
  const untouched = await exportAnnotatedPdfNoteDetailed({ original, snapshot: { ...bothSides, strokes: [], fields: [] }, marks: [], loadFont, blankSidePages: true })
  assert.deepEqual(untouched.pages, everyPair)
  const untouchedDoc = await pdfLib.PDFDocument.load(untouched.bytes)
  assert.equal(untouchedDoc.getPageCount(), 4)
  assert.deepEqual(untouchedDoc.getPage(1).getSize(), untouchedDoc.getPage(0).getSize())
  const untouchedPdf = await openPdf(untouched.bytes)
  assert.equal((await opCounts(untouchedPdf, 2)).stroke, 0, 'the blank side page is blank')
  assert.ok((await pageText(untouchedPdf, 3)).includes('Second page text'), 'the next PDF page follows its side page')
  // The paper pattern alone no longer decides which side pages exist.
  const patternOnly = await exportAnnotatedPdfNoteDetailed({ original, snapshot: { ...bothSides, strokes: [], fields: [], paperStyle: 'grid' }, marks: [], loadFont, paperBackground: true, blankSidePages: true })
  assert.ok((await opCounts(await openPdf(patternOnly.bytes), 2)).stroke >= 1, 'ruling on a blank side page')
  // Original without marks is returned as a valid PDF with the same pages.
  const clean = await exportAnnotatedPdfNote({ original, snapshot: null, marks: [], loadFont })
  assert.equal((await pdfLib.PDFDocument.load(clean)).getPageCount(), 2)
})

await test('annotated PDF note: rotated and cropped pages map ink onto the crop box', async () => {
  const { exportAnnotatedPdfNote } = await load('/src/lib/noteExport/pdfNote.ts')
  const doc = await pdfLib.PDFDocument.create()
  const page = doc.addPage([600, 800])
  page.setCropBox(100, 100, 400, 600)
  const original = new Uint8Array(await doc.save())
  const snapshot = {
    paperWidth: 400,
    paperHeight: 600,
    smoothing: 0,
    strokes: [{ points: [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }], baseWidth: 2, color: '#000000' }],
    pages: [{ page: 1, side: false, left: 0, top: 0, width: 400, height: 600, rotation: 0 }],
    fields: [],
  }
  const bytes = await exportAnnotatedPdfNote({ original, snapshot, marks: [], loadFont })
  const pdfDoc = await pdfLib.PDFDocument.load(bytes)
  const contents = pdfDoc.getPage(0).node.Contents()
  const streams = contents.asArray().map((ref) => pdfDoc.context.lookup(ref))
  const decoded = streams.map((stream) => Buffer.from(pdfLib.decodePDFRawStream(stream).decode()).toString('latin1')).join('\n')
  // Paper px -> crop box: scale 1, origin at the crop box's top-left (100, 700).
  assert.match(decoded, /1 0 0 -1 100 700 cm/u)
})

await test('annotated PDF note: a page with /Rotate takes ink in the frame the viewer shows (same as a viewer turn)', async () => {
  const { exportAnnotatedPdfNote } = await load('/src/lib/noteExport/pdfNote.ts')
  const build = async (rotate) => {
    const doc = await pdfLib.PDFDocument.create()
    const page = doc.addPage([600, 800])
    if (rotate) page.setRotation(pdfLib.degrees(rotate))
    return new Uint8Array(await doc.save())
  }
  const snapshotFor = (turn) => ({
    paperWidth: 800,
    paperHeight: 600,
    smoothing: 0,
    strokes: [{ points: [{ x: 0.1, y: 0.1 }, { x: 0.6, y: 0.4 }], baseWidth: 2, color: '#000000' }],
    pages: [{ page: 1, side: false, left: 0, top: 0, width: 800, height: 600, rotation: turn }],
    fields: [],
  })
  const contentOf = async (bytes) => {
    const pdfDoc = await pdfLib.PDFDocument.load(bytes)
    const streams = pdfDoc.getPage(0).node.Contents().asArray().map((ref) => pdfDoc.context.lookup(ref))
    return streams.map((stream) => Buffer.from(pdfLib.decodePDFRawStream(stream).decode()).toString('latin1')).join('\n')
  }
  // Viewer shows the 600 x 800 page turned by 90 degrees (800 x 600). Either the page says so itself (/Rotate 90) or
  // the viewer turned it; the ink must end up at the same place in the page content.
  const ownRotate = await contentOf(await exportAnnotatedPdfNote({ original: await build(90), snapshot: snapshotFor(0), marks: [], loadFont }))
  const viewerTurn = await contentOf(await exportAnnotatedPdfNote({ original: await build(0), snapshot: snapshotFor(90), marks: [], loadFont }))
  assert.equal(ownRotate, viewerTurn, '/Rotate 90 + no turn == no /Rotate + turn 90')
  const both = await contentOf(await exportAnnotatedPdfNote({ original: await build(90), snapshot: snapshotFor(90), marks: [], loadFont }))
  const half = await contentOf(await exportAnnotatedPdfNote({ original: await build(0), snapshot: snapshotFor(180), marks: [], loadFont }))
  assert.equal(both, half, '/Rotate 90 + turn 90 == turn 180')
  const plainContent = await contentOf(await exportAnnotatedPdfNote({ original: await build(0), snapshot: { ...snapshotFor(0), paperWidth: 600, paperHeight: 800, pages: [{ page: 1, side: false, left: 0, top: 0, width: 600, height: 800, rotation: 0 }] }, marks: [], loadFont }))
  assert.notEqual(plainContent, ownRotate, 'control: the unrotated page is placed differently')

  // Existing notes (legacy frame): their ink was drawn on the page shown WITHOUT its own /Rotate, a 600 x 800 sheet.
  // It must land exactly where the same ink lands on an unrotated copy of that page, whatever /Rotate says.
  const legacySnapshot = (turn) => ({
    paperWidth: turn % 180 ? 800 : 600,
    paperHeight: turn % 180 ? 600 : 800,
    smoothing: 0,
    strokes: [{ points: [{ x: 0.3, y: 0.2 }, { x: 0.7, y: 0.5 }], baseWidth: 2, color: '#000000' }],
    pages: [{ page: 1, side: false, left: 0, top: 0, width: turn % 180 ? 800 : 600, height: turn % 180 ? 600 : 800, rotation: turn }],
    fields: [],
  })
  for (const rotate of [90, 180, 270]) {
    for (const turn of [0, 90]) {
      const legacy = await contentOf(await exportAnnotatedPdfNote({ original: await build(rotate), snapshot: legacySnapshot(turn), marks: [], loadFont, frame: 'legacy' }))
      const unrotated = await contentOf(await exportAnnotatedPdfNote({ original: await build(0), snapshot: legacySnapshot(turn), marks: [], loadFont }))
      assert.equal(legacy, unrotated, `legacy frame: /Rotate ${rotate} + turn ${turn} places old ink as on the unrotated page`)
    }
  }
})

await test('docx: zip structure, well-formed XML, one picture page per page, text fields as paragraphs', async () => {
  const { exportInkDocx } = await load('/src/lib/noteExport/inkDocx.ts')
  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  const bytes = await exportInkDocx([
    { png, widthPt: 595.28, heightPt: 841.89, fields: ['# Titel\nErste **fette** Zeile ≤ α\n- Punkt', 'Zweites Feld'] },
    { png, widthPt: 595.28, heightPt: 841.89, fields: [] },
  ], { margins: 'normal' }, 'Notiz & <Test>')
  const zip = await JSZip.loadAsync(bytes)
  for (const name of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/_rels/document.xml.rels', 'word/styles.xml', 'docProps/core.xml', 'word/media/page1.png', 'word/media/page2.png']) {
    assert.ok(zip.file(name), `${name} present`)
  }
  for (const name of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/_rels/document.xml.rels', 'word/styles.xml', 'docProps/core.xml', 'docProps/app.xml']) {
    const xml = await zip.file(name).async('string')
    const parser = sax.parser(true)
    parser.onerror = (error) => { throw new Error(`${name}: ${error.message.split('\n')[0]}`) }
    parser.write(xml).close()
  }
  const documentXml = await zip.file('word/document.xml').async('string')
  assert.equal(documentXml.match(/<w:drawing>/gu).length, 2)
  assert.ok(documentXml.includes('Textfelder') && documentXml.includes('fette') && documentXml.includes('≤ α'))
  assert.ok((documentXml.match(/<w:pgSz w:w="11906" w:h="16838"\/>/gu)?.length ?? 0) >= 2, 'A4 page size in twips')
  assert.ok(documentXml.includes('r:embed="rIdImg2"'))
  assert.ok((await zip.file('docProps/core.xml').async('string')).includes('Notiz &amp; &lt;Test&gt;'))
  const rels = await zip.file('word/_rels/document.xml.rels').async('string')
  assert.ok(rels.includes('media/page2.png'))
})

await test('performance: 300k points export in seconds and far smaller than a raster page', async () => {
  const { exportInkPdfDetailed } = await load('/src/lib/noteExport/inkPdf.ts')
  const strokes = []
  for (let row = 0; row < 600; row += 1) {
    strokes.push({
      points: Array.from({ length: 500 }, (_unused, index) => ({ x: 0.05 + index * 0.0018, y: 0.01 + (row / 600) * 0.97 + Math.sin(index / 7 + row) * 0.0016, pressure: 0.25 + 0.6 * Math.abs(Math.sin(index / 23 + row)) })),
      baseWidth: 3,
      pressureEnabled: true,
      color: '#1f3a8a',
    })
  }
  const started = performance.now()
  const result = await exportInkPdfDetailed(baseSheet(strokes, { height: 12000 }), options, loadFont)
  const ms = performance.now() - started
  console.log(`  300k points: ${Math.round(ms)} ms, ${(result.bytes.length / 1024).toFixed(0)} KB, ${result.pages.length} pages`)
  assert.ok(ms < 8000, `${ms} ms`)
  assert.ok(result.bytes.length < 12 * 1024 * 1024, `${result.bytes.length} bytes`)
})

// ---- Export quality round (2026-12) ----
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
/** A raster that "draws" any text as a 1x1 picture, 1 em per character wide. */
const stubRaster = { measure: (text) => [...text].length, render: () => ({ png: new Uint8Array(TINY_PNG), width: 1, ascent: 0.8, descent: 0.2 }) }
const textOps = async (pdf, number) => {
  const list = await (await pdf.getPage(number)).getOperatorList()
  const sizes = []
  const hScale = []
  list.fnArray.forEach((fn, index) => {
    if (fn === pdfjs.OPS.setFont) sizes.push(list.argsArray[index][1])
    if (fn === pdfjs.OPS.setHScale) hScale.push(list.argsArray[index][0])
  })
  return { sizes, hScale }
}

await test('text box layout: <u>, <mark>, <sup>, <sub> and $math$ become run formats, never tag text', async () => {
  const { inlineRuns, layoutMarkdown } = await load('/src/lib/noteExport/textLayout.ts')
  const runs = inlineRuns('<u>unter</u> <mark>hell</mark> H<sub>2</sub>O x<sup>2</sup> ~~weg~~ $\\frac{3}{4} + \\alpha^{2}$')
  const find = (text) => runs.find((run) => run.text === text)
  assert.ok(find('unter')?.underline && find('hell')?.highlight, JSON.stringify(runs))
  assert.equal(find('2')?.script, 'sub')
  assert.ok(runs.some((run) => run.script === 'sup' && run.text === '2'))
  assert.ok(!runs.some((run) => /<\/?(?:u|mark|sub|sup)>|\\frac|\$/u.test(run.text)), JSON.stringify(runs))
  assert.ok(runs.some((run) => run.text.includes('3/4') ) && runs.some((run) => run.text.includes('α')), 'linear math')
  const laid = layoutMarkdown('x<sup>2</sup>', 500, 20, (text, _face, _mono, size) => text.length * size * 0.5)
  const sup = laid.lines[0].runs.find((run) => run.text === '2')
  assert.ok(sup.size < 20 && sup.rise > 0, JSON.stringify(sup))
})

await test('text box layout: a table is rows of cells with a frame, tasks have a drawn box; no pipes, dashes or [ ] as text', async () => {
  const { layoutMarkdown } = await load('/src/lib/noteExport/textLayout.ts')
  const measure = (text, _face, _mono, size) => text.length * size * 0.5
  const laid = layoutMarkdown('Vor\n\n| Name | Wert |\n| :--- | ---: |\n| **Alpha** | 1 |\n| a \\| b<br>zweite Zeile | 22 |\n\n- [ ] offen\n- [x] fertig\n- Punkt', 600, 16, measure)
  const all = laid.lines.flatMap((line) => line.runs)
  const text = laid.lines.map((line) => line.runs.map((run) => run.text).join('')).join('\n')
  assert.ok(!/---|\[ \]|\[x\]|\| Name/u.test(text), text)
  assert.ok(text.includes('a | b') && text.includes('zweite Zeile'), `escaped pipe and line break: ${text}`)
  const find = (word) => all.find((run) => run.text === word)
  assert.equal(find('Name').face, 'bold', 'the first row is bold')
  assert.equal(find('Alpha').face, 'bold')
  assert.ok(Math.abs((find('1').x + find('1').width) - (find('22').x + find('22').width)) < 0.01 && find('1').x > find('22').x, 'right-aligned column')
  assert.equal(find('Name').x, find('Alpha').x, 'cells of a column start at the same place')
  const frames = laid.lines.filter((line) => line.shapes?.[0].points.length === 4 && line.runs.length && !['offen', 'fertig'].includes(line.runs[0].text))
  assert.equal(frames.length, 3, 'one frame per row')
  assert.ok(frames[0].shapes[0].fill && !frames[1].shapes[0].fill, 'the first row is tinted')
  assert.equal(laid.lines.find((line) => line.runs[0]?.text === 'offen').shapes.length, 1, 'an empty tick box')
  const done = laid.lines.find((line) => line.runs[0]?.text === 'fertig')
  assert.ok(done.shapes.length === 2 && done.runs[0].strike, 'a ticked box, its text struck through')
  for (let index = 1; index < laid.lines.length; index += 1) assert.ok(laid.lines[index].top >= laid.lines[index - 1].top, 'from top to bottom')
  // A table wider than its box keeps inside it.
  const narrow = layoutMarkdown(`| ${'Wort '.repeat(20)}| x | y |\n| --- | --- | --- |\n| 1 | ${'lang'.repeat(30)} | 3 |`, 240, 16, measure)
  assert.ok(narrow.lines.flatMap((line) => line.shapes ?? []).flatMap((shape) => shape.points).every(([x]) => x <= 240.5), 'inside the box')
  assert.ok(narrow.lines.flatMap((line) => line.runs).every((run) => run.x + run.width <= 240.5), 'words too')
})

await test('docx: a table of a text box is a Word table, tasks have a box sign', async () => {
  const { exportInkDocx } = await load('/src/lib/noteExport/inkDocx.ts')
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (char) => char.charCodeAt(0))
  const bytes = await exportInkDocx([{ png, widthPt: 595, heightPt: 842, fields: ['Vor\n| A & B | Wert |\n| --- | ---: |\n| **x** | 1<br>2 |\n- [ ] offen\n- [x] fertig'] }], { margins: 'normal' }, 'T')
  const { default: JSZip } = await import('jszip')
  const xml = await (await JSZip.loadAsync(bytes)).file('word/document.xml').async('string')
  assert.equal(xml.match(/<w:tbl>/gu)?.length, 1)
  assert.equal(xml.match(/<w:tr>/gu)?.length, 2)
  assert.ok(xml.includes('A &amp; B') && xml.includes('☐ ') && xml.includes('☑ ') && !xml.includes('| ') && !xml.includes('---'), xml)
  for (const tag of ['w:tbl', 'w:tr', 'w:tc', 'w:p']) assert.equal(xml.match(new RegExp(`<${tag}[ >/]`, 'gu')).length, xml.match(new RegExp(`</${tag}>|<${tag}/>`, 'gu')).length, tag)
})

await test('typed note: its text boxes go into the text where they stand, with their tables', async () => {
  const { placeWorksheetPagesInMarkdown } = await load('/src/lib/noteExport/worksheetExport.ts')
  const note = '# Titel\n\nErster Absatz\ngeht weiter.\n\nZweiter Absatz.'
  const boxes = [{ y: 0.5, row: 5, text: '| A | B |\n| --- | --- |\n| 1 | 2 |\n' }, { y: 0.1, row: 2, text: '- [ ] Aufgabe' }, { y: 0.9, row: null, text: 'Ganz unten' }, { y: 1, row: 2, text: '  ' }]
  assert.equal(placeWorksheetPagesInMarkdown(note, [], () => null, boxes).replace(/\n{3,}/gu, '\n\n').trim(),
    '# Titel\n\nErster Absatz\ngeht weiter.\n\n- [ ] Aufgabe\n\nZweiter Absatz.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nGanz unten')
  assert.equal(placeWorksheetPagesInMarkdown(note, [], () => null, []), note, 'without boxes nothing changes')
  const flat = (markdown, list) => placeWorksheetPagesInMarkdown(markdown, [], () => null, list).replace(/\n{3,}/gu, '\n\n').trim()
  assert.equal(flat('Eins\n\nZwei', [{ x: 0.6, y: 0.1, row: 0, text: 'rechts' }, { x: 0.1, y: 0.1, row: 0, text: 'links' }]), 'Eins\n\nlinks\n\nrechts\n\nZwei', 'at the same height: from left to right')
  assert.equal(flat('| A |\n| --- |\n| 1 |\n| 2 |\n\nDanach', [{ x: 0.6, y: 0.1, row: 1, text: 'daneben' }]), '| A |\n| --- |\n| 1 |\n| 2 |\n\ndaneben\n\nDanach', 'beside a table: after it, never inside')
  assert.equal(flat('Eins\n\nZwei', [{ y: 0.1, row: 0, text: '```js\nconst a = 1' }]), 'Eins\n\n```js\nconst a = 1\n```\n\nZwei', 'a code block left open ends with its box')
  assert.equal(flat('Eins\n\nZwei', [{ y: 0.1, row: 0, text: '~~~\na\n```\n~~~' }]), 'Eins\n\n~~~\na\n```\n~~~\n\nZwei', 'a closed one stays as it is')
  const many = Array.from({ length: 200 }, (_, index) => ({ x: 0, y: (200 - index) / 100, row: null, text: `Kasten ${200 - index}.` }))
  assert.deepEqual(flat('', many).split('\n\n'), Array.from({ length: 200 }, (_, index) => `Kasten ${index + 1}.`), '200 boxes and no text')
})

await test('typed note: a code block or formula left open in a box ends with the box, also in a list and a quote', async () => {
  const { placeWorksheetPagesInMarkdown } = await load('/src/lib/noteExport/worksheetExport.ts')
  const { parseNoteMarkdown } = await load('/src/lib/noteExport/ast.ts')
  const flat = (text) => placeWorksheetPagesInMarkdown('Eins\n\nZwei', [], () => null, [{ y: 0.1, row: 0, text }]).replace(/\n{3,}/gu, '\n\n').trim()
  const cases = [
    ['- Punkt\n\n  ```js\n  const a = 1', '- Punkt\n\n  ```js\n  const a = 1\n  ```'],
    ['- ```\n  a', '- ```\n  a\n  ```'],
    ['1. Eins\n   - Tief\n\n     ~~~~\n     ~~~\n     b', '1. Eins\n   - Tief\n\n     ~~~~\n     ~~~\n     b\n     ~~~~'],
    ['> ```\n> zitiert', '> ```\n> zitiert\n> ```'],
    ['Formel:\n\n$$\na + b\n\n= c', 'Formel:\n\n$$\na + b\n\n= c\n$$'],
    ['- Punkt\n\n  $$\n  x', '- Punkt\n\n  $$\n  x\n  $$'],
  ]
  for (const [text, closed] of cases) {
    const out = flat(text)
    assert.equal(out, `Eins\n\n${closed}\n\nZwei`)
    const last = parseNoteMarkdown(out).children.at(-1)
    assert.ok(last.type === 'paragraph' && last.children[0].value === 'Zwei', `the note goes on as text after ${JSON.stringify(text)}`)
  }
  for (const text of ['```\na\n```', '$$\nx\n$$', '$$ x + y $$', '- ```\n  a\n  ```', 'Preis 5 $', '    eingerückt']) assert.equal(flat(text), `Eins\n\n${text}\n\nZwei`, 'a closed one stays as it is')
  const open = placeWorksheetPagesInMarkdown('Eins\n\n```\noffen', [], () => null, [{ y: 1, row: null, text: 'Kasten' }])
  assert.equal(parseNoteMarkdown(open).children.at(-1).type, 'paragraph', 'a box after an open code block of the note is not code')
})

await test('typed note: HTML left open in a box takes nothing of the note or the other boxes with it', async () => {
  const { placeWorksheetPagesInMarkdown, noteWithTextBoxes } = await load('/src/lib/noteExport/worksheetExport.ts')
  const { renderMarkdownBody } = await load('/src/lib/noteExport/htmlBody.ts')
  const { noteToDocx } = await load('/src/lib/noteExport/docx.ts')
  const { noteToLatex } = await load('/src/lib/noteExport/latex.ts')
  const blocks = ['<script>', '<script>\nlet a = 1', '<SCRIPT src="x"', '<style>\np { }', '<pre>', '<textarea>', '<!--', '<!-- offen\n\nauch hier', '<?php', '<?php\necho 1;', '<!DOCTYPE', '<!DOCTYPE html', '<![CDATA[ x', '<title>', '<iframe>', '<template>', '<select>', '<plaintext>', '<div><!-- x', '<div><script>', '<!-- a --> <!-- b', '<script>\n<style>\n<!--', 'İ\n\n<div>İ<script>', '<script></scriptx>', '<textarea>a</textarea', '<title>a</titles>', '<script><!--<script></script>', '<script>a</script >', '<div><script>a</script ', '<pre>a</pre >']
  const openers = [...blocks, ...blocks.map((text) => `- ${text.replace(/\n/gu, '\n  ')}`), ...blocks.map((text) => `> ${text.replace(/\n/gu, '\n> ')}`), 'Text <script> innen', 'Text <template> innen', '**a <select> b**', 'Text <template></templatex> innen', 'Text <script><!--<script></script> innen']
  const word = /<w:rPr>(?:(?!<\/w:rPr>).)*<w:b\/>(?:(?!<\/w:rPr>).)*<\/w:rPr><w:t[^>]*>fett</u
  for (const text of openers) {
    const outputs = {
      'box in the note': placeWorksheetPagesInMarkdown('Anfang\n\nDanach **fett** hier', [], () => null, [{ y: 0.1, row: 0, text }]),
      'box before a box': noteWithTextBoxes('Anfang', [{ page: 1, x: 0, y: 0, text }, { page: 1, x: 0, y: 1, text: 'Danach **fett** hier' }]),
      'note before a box': noteWithTextBoxes(`Anfang\n\n${text}`, [{ page: 1, x: 0, y: 1, text: 'Danach **fett** hier' }]),
      'a marker line after it': noteWithTextBoxes(`Anfang\n\n${text}\n\n<!-- fanotes-worksheet:abc -->`, [{ page: 1, x: 0, y: 1, text: 'Danach **fett** hier' }]),
    }
    for (const [where, markdown] of Object.entries(outputs)) {
      const html = renderMarkdownBody(markdown, new Map())
      assert.ok(html.includes('Anfang') && /<p>Danach <strong>fett<\/strong> hier<\/p>/u.test(html), `PDF, ${where}, after ${JSON.stringify(text)}: ${html}`)
      const xml = await (await JSZip.loadAsync(await noteToDocx({ markdown, title: 'T' }, { ...options, format: 'docx' }))).file('word/document.xml').async('string')
      assert.match(xml, word, `Word, ${where}, after ${JSON.stringify(text)}`)
      assert.ok((await noteToLatex({ markdown, title: 'T' }, { ...options, format: 'latex' })).tex.includes('Danach \\textbf{fett} hier'), `LaTeX, ${where}, after ${JSON.stringify(text)}`)
    }
    assert.ok(renderMarkdownBody(outputs['box in the note'], new Map()).includes('&#x3C;') || renderMarkdownBody(outputs['box in the note'], new Map()).includes('&lt;'), `what was typed is shown: ${JSON.stringify(text)}`)
  }
  const flat = (text) => placeWorksheetPagesInMarkdown('Eins\n\nZwei', [], () => null, [{ y: 0.1, row: 0, text }]).replace(/\n{3,}/gu, '\n\n').trim()
  for (const text of ['<!-- a -->', '<!-->', '<script>1</script>', '<div><script>1</script ></div>', '<script><!-- 1 --></script>', '<script><!--<script></script></script>', '<title>a</title\n>', '<?php echo 1 ?>', '<!DOCTYPE html>', 'Wasser H<sub>2</sub>O und <u>wichtig</u>', 'Text <script>1</script> innen', '<details><summary>Mehr</summary>\n\nInhalt\n\n</details>', '`<script>`', '```html\n<script>\n<!--\n```', '5 < 6 und <3']) assert.equal(flat(text), `Eins\n\n${text}\n\nZwei`, 'closed HTML, code and signs stay as they are')
  // A box beside a comment or a script with blank lines goes after it, not into it.
  for (const block of ['<!-- a\n\nb -->', '<script>\na\n\nb\n</script>']) assert.ok(renderMarkdownBody(placeWorksheetPagesInMarkdown(`Eins\n\n${block}\n\nZwei`, [], () => null, [{ y: 0.1, row: 2, text: 'daneben' }]), new Map()).includes('<p>daneben</p>'), block)
  const started = performance.now()
  const many = noteWithTextBoxes('Eins', [{ page: 1, x: 0, y: 0, text: '<script>\n\n<!-- \n\n'.repeat(1000) }, { page: 1, x: 0, y: 1, text: 'Danach' }])
  assert.ok(renderMarkdownBody(many, new Map()).includes('<p>Danach</p>') && performance.now() - started < 10_000, `2000 openers: ${Math.round(performance.now() - started)} ms`)
})

await test('typed note: a box beside a formula or a code block with blank lines comes after it', async () => {
  const { placeWorksheetPagesInMarkdown } = await load('/src/lib/noteExport/worksheetExport.ts')
  const flat = (markdown, row) => placeWorksheetPagesInMarkdown(markdown, [], () => null, [{ y: 0.1, row, text: 'daneben' }]).replace(/\n{3,}/gu, '\n\n').trim()
  for (const mark of ['$$', '```']) {
    const block = `${mark}\na = 1\n\nb = 2\n${mark}`
    for (const row of [2, 3, 4, 5, 6]) assert.equal(flat(`Eins\n\n${block}\n\nZwei`, row), `Eins\n\n${block}\n\ndaneben\n\nZwei`, `${mark}, line ${row}`)
    assert.equal(flat(`Eins\n${block}\n\nZwei`, 0), `Eins\n${block}\n\ndaneben\n\nZwei`, `${mark} directly below the paragraph`)
    assert.equal(flat(`Eins\n\n${block}\n\nZwei`, 0), `Eins\n\ndaneben\n\n${block}\n\nZwei`, `${mark}: a box above it stays above`)
  }
  assert.equal(flat('Kostet 5 $$ mehr\n\nZwei\n\nDrei', 0), 'Kostet 5 $$ mehr\n\ndaneben\n\nZwei\n\nDrei', 'dollar signs in a sentence open nothing')
})

await test('text box layout: columns of a very wide table never run into each other', async () => {
  const { layoutMarkdown } = await load('/src/lib/noteExport/textLayout.ts')
  const measure = (text, _face, _mono, size) => text.length * size * 0.5
  const line = (cells) => `| ${cells.join(' | ')} |`
  for (const [columns, width] of [[12, 300], [30, 300], [6, 200], [12, 1200], [3, 300]]) {
    for (const word of ['Messwert', 'x', 'Geschwindigkeitsmessung']) {
      const text = [line(Array.from({ length: columns }, (_, index) => `${word}${index + 1}`)), line(Array(columns).fill('---')), line(Array.from({ length: columns }, (_, index) => (index % 3 ? 'a b' : `${index},25 m/s`)))].join('\n')
      const laid = layoutMarkdown(text, width, 16, measure)
      const frame = laid.lines[0].shapes
      const edges = [0, ...frame.slice(1).map((shape) => shape.points[0][0]), Math.max(...frame[0].points.map(([x]) => x))]
      const label = `${columns} columns in ${width}, "${word}"`
      assert.equal(edges.length, columns + 1, label)
      assert.ok(edges.at(-1) <= width + 0.01, `${label}: inside the box`)
      for (const run of laid.lines.flatMap((item) => item.runs)) {
        const column = edges.findLastIndex((edge) => edge <= run.x + 0.01)
        assert.ok(run.x + run.width <= edges[column + 1] + 0.01, `${label}: "${run.text}" ends at ${run.x + run.width}, its column at ${edges[column + 1]}`)
      }
      if (columns === 3 && word === 'x') assert.equal(laid.lines[0].runs[0].size, 16 * 0.95, 'a table that fits keeps its text size')
    }
  }
})

await test('handwriting PDF: a table and tasks in a text box are drawn, not printed as Markdown', async () => {
  const { exportInkPdfDetailed } = await load('/src/lib/noteExport/inkPdf.ts')
  const field = { id: 'f', left: 60, top: 80, width: 620, fontSize: 20, text: '| Größe | Wert |\n| --- | ---: |\n| Kraft | 12 N |\n| Weg | 3 m |\n\n- [ ] offen\n- [x] fertig' }
  const result = await exportInkPdfDetailed(baseSheet([], { fields: [field] }), options, loadFont, null)
  if (process.env.FANOTES_SHOT_DIR) fs.writeFileSync(path.join(process.env.FANOTES_SHOT_DIR, 'box-table.pdf'), result.bytes)
  const pdf = await openPdf(result.bytes)
  const text = await pageText(pdf, 1)
  assert.ok(text.includes('Größe') && text.includes('12') && text.includes('fertig') && !/\||---|\[ ?x?\]/u.test(text), text)
  const counts = await opCounts(pdf, 1)
  assert.ok(counts.stroke + (counts.fillStroke ?? 0) >= 4, JSON.stringify(counts))
})

await test('handwriting PDF: a table row over the end of a page has its frame on both pages', async () => {
  const { exportInkPdfDetailed } = await load('/src/lib/noteExport/inkPdf.ts')
  // One row of about 100 lines, taller than a page.
  const field = { id: 'f', left: 60, top: 80, width: 620, fontSize: 20, text: `| Lang | Kurz |\n| --- | --- |\n| ${Array.from({ length: 100 }, (_, index) => `Zeile${index + 1}`).join('<br>')} | x |` }
  const result = await exportInkPdfDetailed(baseSheet([], { height: 4000, fields: [field] }), options, loadFont, null)
  if (process.env.FANOTES_SHOT_DIR) fs.writeFileSync(path.join(process.env.FANOTES_SHOT_DIR, 'box-table-pages.pdf'), result.bytes)
  const pdf = await openPdf(result.bytes)
  assert.ok(pdf.numPages >= 2, `${pdf.numPages} pages`)
  for (let number = 1; number <= pdf.numPages; number += 1) {
    assert.ok((await pageText(pdf, number)).includes('Zeile'), `text on page ${number}`)
    assert.ok((await opCounts(pdf, number)).stroke >= 2, `frame and column line on page ${number}`)
  }
})

await test('handwriting PDF: text box formats are drawn (highlight under the text, underline, smaller raised script)', async () => {
  const { exportInkPdfDetailed } = await load('/src/lib/noteExport/inkPdf.ts')
  const field = { id: 'f', left: 100, top: 100, width: 600, fontSize: 20, text: '<u>unter</u> <mark>hell</mark> x<sup>2</sup>' }
  const result = await exportInkPdfDetailed(baseSheet([], { fields: [field] }), options, loadFont, null)
  const pdf = await openPdf(result.bytes)
  const text = await pageText(pdf, 1)
  assert.ok(text.includes('unter') && text.includes('hell') && !text.includes('<mark>') && !text.includes('<u>'), text)
  const counts = await opCounts(pdf, 1)
  assert.ok(counts.fill >= 1 && counts.stroke >= 1, JSON.stringify(counts))
  const { sizes } = await textOps(pdf, 1)
  assert.ok(new Set(sizes.map((size) => Math.round(size * 10))).size >= 2, `script size: ${sizes}`)
})

await test('handwriting PDF: math in a text box picks fonts by the drawn characters (α ≤ β from the fallback font, not boxes)', async () => {
  const { latexToLinear } = await load('/src/lib/noteExport/omml.ts')
  const linear = latexToLinear('\\frac{3}{4} + x^{2} = \\sqrt{y}')
  assert.equal(linear.map((piece) => piece.text).join(''), '3/4 + x2 = √y', JSON.stringify(linear))
  assert.ok(linear.some((piece) => piece.text === 'y' && piece.italic), JSON.stringify(linear))
  const { exportInkPdfDetailed } = await load('/src/lib/noteExport/inkPdf.ts')
  const field = { id: 'f', left: 100, top: 100, width: 600, fontSize: 20, text: 'Formel $x \\le \\alpha$' }
  const bytes = (await exportInkPdfDetailed(baseSheet([], { fields: [field] }), options, loadFont, null)).bytes
  const doc = await pdfLib.PDFDocument.load(bytes)
  const fontNames = doc.context.enumerateIndirectObjects()
    .map(([, object]) => (object instanceof pdfLib.PDFDict ? object.lookup(pdfLib.PDFName.of('BaseFont'))?.toString() : null)).filter(Boolean)
  assert.ok(fontNames.some((name) => name.includes('LiberationSans')), `fallback font for α ≤ β: ${fontNames}`)
  assert.ok(fontNames.some((name) => name.includes('Italic')), `italic face for math letters: ${fontNames}`)
  const text = await pageText(await openPdf(bytes), 1)
  assert.ok(text.includes('α') && text.includes('≤') && !text.includes('\\alpha'), text)
})

await test('handwriting PDF: the typed heading that equals the title replaces the title band (no title twice)', async () => {
  const { exportInkPdfDetailed } = await load('/src/lib/noteExport/inkPdf.ts')
  const heading = { x: 20, baseline: 60, size: 32, text: 'Test note', bold: true, italic: false, mono: false, color: '#111111', width: 150 }
  const withHeading = await openPdf((await exportInkPdfDetailed(baseSheet([], { body: [heading] }), { ...options, includeTitle: true }, loadFont, null)).bytes)
  assert.equal((await pageText(withHeading, 1)).split('Test note').length - 1, 1)
  const other = await openPdf((await exportInkPdfDetailed(baseSheet([], { body: [{ ...heading, text: 'Something else' }] }), { ...options, includeTitle: true }, loadFont, null)).bytes)
  const otherText = await pageText(other, 1)
  assert.ok(otherText.includes('Test note') && otherText.includes('Something else'), otherText)
})

await test('handwriting PDF: characters without a bundled font (CJK, emoji) are drawn as pictures, the rest stays text', async () => {
  const { exportInkPdfDetailed } = await load('/src/lib/noteExport/inkPdf.ts')
  const field = { id: 'f', left: 100, top: 100, width: 600, fontSize: 20, text: 'CJK 日本語 und 😀 hier' }
  const drawn = await openPdf((await exportInkPdfDetailed(baseSheet([], { fields: [field] }), options, loadFont, stubRaster)).bytes)
  assert.ok((await opCounts(drawn, 1)).image >= 2, 'CJK and emoji pictures')
  const text = await pageText(drawn, 1)
  assert.ok(text.includes('CJK') && text.includes('und') && text.includes('hier'), text)
  // Without a raster (no browser) the export still works.
  const plain = await openPdf((await exportInkPdfDetailed(baseSheet([], { fields: [field] }), options, loadFont, null)).bytes)
  assert.equal((await opCounts(plain, 1)).image, 0)
})

await test('annotated PDF note: inline code, highlight and CJK in a text box are exported', async () => {
  const { exportAnnotatedPdfNoteDetailed } = await load('/src/lib/noteExport/pdfNote.ts')
  const original = await buildTwoPagePdf()
  const snapshot = {
    paperWidth: 600, paperHeight: 1632, smoothing: 0.5, strokes: [],
    pages: [{ page: 1, side: false, left: 0, top: 0, width: 600, height: 800, rotation: 0 }, { page: 2, side: false, left: 0, top: 816, width: 600, height: 800, rotation: 0 }],
    fields: [{ id: 'f', page: 1, left: 60, top: 300, width: 400, fontSize: 16, text: 'Mit `codewort` und <mark>hell</mark> 日本' }],
  }
  const result = await exportAnnotatedPdfNoteDetailed({ original, snapshot, marks: [], loadFont, raster: stubRaster })
  const pdf = await openPdf(result.bytes)
  const text = await pageText(pdf, 1)
  assert.ok(text.includes('codewort'), `inline code is kept: ${text}`)
  assert.ok(text.includes('hell') && !text.includes('<mark>'), text)
  const counts = await opCounts(pdf, 1)
  assert.ok(counts.fill >= 1 && counts.image >= 1, JSON.stringify(counts))
})

let failed = 0
for (const [status, name, error] of results) {
  console.log(`${status} ${name}`)
  if (status === 'FAIL') {
    failed += 1
    console.log(`  ${error?.stack ?? error}`)
  }
}
await vite.close()
if (failed) {
  console.log(`${failed} failed`)
  process.exit(1)
}
console.log(`${results.length} passed`)
process.exit(0)
