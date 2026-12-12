// The worked example of the public format page (fanotes-site/public/developers/fanote-format/): a small handwriting
// page built with the app's own code (writeFanote, serializeFamd, the section fold of inkSections and, for
// preview.pdf, the PDF export), plus the two sample readers shown on the page, run against it.
// Run: node scripts/check-fanote-dev-example.mjs           (check: rebuild, compare byte for byte, run the readers)
//      node scripts/check-fanote-dev-example.mjs --write   (rewrite example.fanote, the reader's SVG and the
//                                                           generated blocks of index.html after an intended
//                                                           change; preview.pdf is rendered again)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const pageDir = path.join(appRoot, '..', 'fanotes-site', 'public', 'developers', 'fanote-format')
const examplePath = path.join(pageDir, 'example.fanote')
const svgPath = path.join(pageDir, 'example-sheet-1.svg')
const writeMode = process.argv.includes('--write')
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false } })
const load = (file) => vite.ssrLoadModule(file)
const results = []
const test = async (name, body) => {
  try { await body(); results.push(['PASS', name]) } catch (error) { results.push(['FAIL', name, error]) }
}

// ---- deterministic inputs ---------------------------------------------------------------------------------------
const WIDTH = 900
const HEIGHT = 1273
const CREATED = '2026-12-11T09:00:00.000Z'
const MODIFIED = '2026-12-11T09:30:00.000Z'
const GENERATOR = { app: 'FaNotes', version: '2026.12.1', platform: 'example' }
const PICTURE_SHOWN = '3f6c2a9e-5b1d-4c7a-9e2f-1a2b3c4d5e6f'
const PICTURE_FOLDED = '8d1e4b7c-2a3f-4e5d-8c9b-0f1e2d3c4b5a'
const round = (value, digits = 4) => Math.round(value * 10 ** digits) / 10 ** digits

// A PNG with stored (uncompressed) deflate blocks: the same bytes on every zlib version.
const crcTable = Array.from({ length: 256 }, (_unused, n) => {
  let c = n
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (bytes) => {
  let c = 0xffffffff
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const png = (width, height, pixel) => {
  const raw = []
  for (let y = 0; y < height; y += 1) {
    raw.push(0)
    for (let x = 0; x < width; x += 1) raw.push(...pixel(x, y))
  }
  assert.ok(raw.length < 65535, 'one stored block')
  let a = 1
  let b = 0
  for (const byte of raw) { a = (a + byte) % 65521; b = (b + a) % 65521 }
  const zlibBytes = [0x78, 0x01, 0x01, raw.length & 0xff, raw.length >>> 8, ~raw.length & 0xff, (~raw.length >>> 8) & 0xff, ...raw,
    (b >>> 8) & 0xff, b & 0xff, (a >>> 8) & 0xff, a & 0xff]
  const chunk = (type, data) => {
    const body = [...Buffer.from(type, 'latin1'), ...data]
    const crc = crc32(body)
    return [(data.length >>> 24) & 0xff, (data.length >>> 16) & 0xff, (data.length >>> 8) & 0xff, data.length & 0xff, ...body, crc >>> 24, (crc >>> 16) & 0xff, (crc >>> 8) & 0xff, crc & 0xff]
  }
  const ihdr = [0, 0, 0, width, 0, 0, 0, height, 8, 2, 0, 0, 0]
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk('IHDR', ihdr), ...chunk('IDAT', zlibBytes), ...chunk('IEND', [])])
}
// A small blue-to-teal card with a white disc, and a smaller orange one.
const shownPng = png(48, 32, (x, y) => ((x - 14) ** 2 + (y - 16) ** 2 < 64 ? [255, 255, 255] : [40 + x * 2, 110 + y * 3, 200 - x]))
const foldedPng = png(24, 16, (x, y) => (Math.abs(x - 12) + Math.abs(y - 8) < 6 ? [255, 255, 255] : [235, 140 + y * 4, 60]))

const point = (x, y, t, pressure) => ({ x: round(x / WIDTH, 5), y: round(y / HEIGHT, 5), t, pressure: round(pressure, 3), tiltX: 12, tiltY: -8, pointerType: 'pen' })
const pen = (color, baseWidth, points) => ({
  points, baseWidth, pressureEnabled: true, color, purpose: 'handwriting', brush: 'fineliner', colorEffect: 'solid', opacity: 1,
})
// Handwriting-like loops along a line, written left to right.
const loops = (x0, y0, length, loopsCount, height, t0) => Array.from({ length: loopsCount * 12 + 1 }, (_unused, index) => {
  const phase = (index / 12) * Math.PI * 2
  return point(x0 + (index / (loopsCount * 12)) * length - Math.sin(phase) * 18, y0 - (1 - Math.cos(phase)) * height / 2, t0 + index * 8, 0.35 + 0.4 * Math.abs(Math.sin(phase / 2)))
})
const line = (x0, y0, x1, y1, count, t0, pressure = 0.55) => Array.from({ length: count }, (_unused, index) => (
  point(x0 + (x1 - x0) * index / (count - 1), y0 + (y1 - y0) * index / (count - 1), t0 + index * 8, pressure)
))
const circle = (cx, cy, r, count, t0) => Array.from({ length: count + 1 }, (_unused, index) => (
  point(cx + Math.cos(index / count * Math.PI * 2) * r, cy + Math.sin(index / count * Math.PI * 2) * r, t0 + index * 8, 0.5)
))

const SECTION_TOP = 560
const SECTION_HEADER = 72
const visibleStrokes = () => [
  pen('#20222b', 3, loops(80, 250, 360, 7, 34, 1000)),
  pen('#c62f4a', 2.5, line(80, 272, 450, 268, 12, 3000)),
  { ...pen('#ffd43b', 18, line(80, 236, 450, 236, 10, 5000, 0.5)), pressureEnabled: false, purpose: 'art', brush: 'highlighter' },
  pen('#1f3a8a', 3, loops(80, 420, 280, 5, 30, 7000)),
]
const foldedStrokes = () => [
  pen('#1f3a8a', 3, circle(200, 760, 60, 32, 9000)),
  pen('#1f3a8a', 3, line(280, 760, 420, 760, 10, 9500)),
  pen('#1f3a8a', 3, line(400, 745, 420, 760, 4, 9700)),
  pen('#1f3a8a', 3, line(400, 775, 420, 760, 4, 9800)),
]
// Placed pictures: x and width are fractions of the sheet width, y is in sheet widths from the top.
const pictureRecord = (id, title, ext, placement, aspect) => ({
  schemaVersion: 1,
  id,
  title,
  kind: 'image',
  mimeType: 'image/png',
  sourceRelativePath: `.fanotes/worksheets/${id}.${ext}`,
  dataRelativePath: `.fanotes/worksheets/${id}.json`,
  createdAt: CREATED,
  updatedAt: CREATED,
  textBoxes: [],
  highlights: [],
  placement,
  aspect,
})
const SHOWN_PLACEMENT = { x: 0.6, y: 0.2, width: 0.28 }
const FOLDED_PLACEMENT = { x: 0.62, y: 700 / WIDTH, width: 0.2 }

const MARKDOWN = '# Example page'

/** The ink document as the drawing board saves it, with the section folded by the app's own section code. */
const buildInk = async () => {
  const sectionsLib = await load('/src/lib/inkSections.ts')
  const sheet = { width: WIDTH, height: HEIGHT }
  const live = [...visibleStrokes(), ...foldedStrokes()]
  // A picture rides along a fold as a two-point stand-in (DrawingBoard pictureStandIn).
  const standInTop = FOLDED_PLACEMENT.y * WIDTH / HEIGHT
  const standInBottom = (FOLDED_PLACEMENT.y + FOLDED_PLACEMENT.width * 0.5) * WIDTH / HEIGHT
  const standIn = { sheetPictureId: PICTURE_FOLDED, points: [sectionsLib.sectionPoint(0.5, standInTop), sectionsLib.sectionPoint(0.5, standInBottom)] }
  const strokes = [...live, standIn]
  const sections = sectionsLib.deserializeSections([
    { id: 'section-1', top: SECTION_TOP / HEIGHT, bodyTop: (SECTION_TOP + SECTION_HEADER) / HEIGHT, collapsed: false, title: 'Folded part', hidden: null },
  ], (raw) => raw)
  const section = sections[0]
  const plan = sectionsLib.planCollapse(strokes, sections, section, sheet)
  assert.ok(plan && plan.hiddenStrokes.length === 5, 'the fold takes the four sketch strokes and the picture')
  const visit = (fn) => strokes.forEach(fn)
  const remaining = sectionsLib.collapseSection(plan, strokes, sections, sheet, visit, (stroke, points) => ({ ...stroke, points }))
  // The board then shrinks the page by the folded height (setPageExtent keeps every point on its pixel)...
  const height = Math.max(144, Math.round(HEIGHT - plan.hiddenPx))
  const scale = HEIGHT / height
  for (const stroke of remaining) for (const p of stroke.points) p.y *= scale
  for (const other of sections) { other.top.y *= scale; other.bodyTop.y *= scale }
  // ...and turns stand-ins inside a folded body into that body's picture places (finishSectionPictures).
  const hidden = section.hidden
  const inside = hidden.strokes.filter((stroke) => stroke.sheetPictureId)
  hidden.strokes = hidden.strokes.filter((stroke) => !stroke.sheetPictureId)
  hidden.pictures = inside.map((stroke) => ({ id: stroke.sheetPictureId, y: Math.min(1, Math.max(0, sectionsLib.strokeTop(stroke))) }))
  return {
    height,
    ink: {
      schemaVersion: 1,
      title: 'Example page',
      paperStyle: 'lines',
      sourceWidth: WIDTH,
      sourceHeight: height,
      sourceOriginX: 0,
      sourceOriginY: 0,
      overlayQuality: 1.75,
      overlayQualityZoom: 6,
      createdAt: CREATED,
      updatedAt: MODIFIED,
      strokes: remaining.filter((stroke) => !stroke.sheetPictureId),
      searchTranscript: '',
      transcriptMode: 'text-and-math',
      sections: sectionsLib.serializeSections(sections),
    },
  }
}

const buildEntries = async (previewBytes) => {
  const famd = await load('/src/lib/famd.ts')
  const { ink, height } = await buildInk()
  const payload = { schema: 'fanotes-famd-v1', updatedAt: MODIFIED, ink, worksheets: [PICTURE_SHOWN, PICTURE_FOLDED], paperStyle: 'lines' }
  const noteFamd = famd.serializeFamd(MARKDOWN, payload, 'v2')
  const json = (value) => new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`)
  const entries = new Map([
    ['note.famd', new TextEncoder().encode(noteFamd)],
    [`pictures/${PICTURE_SHOWN}.png`, shownPng],
    [`pictures/${PICTURE_SHOWN}.json`, json(pictureRecord(PICTURE_SHOWN, 'Blue card', 'png', SHOWN_PLACEMENT, 32 / 48))],
    [`pictures/${PICTURE_FOLDED}.png`, foldedPng],
    [`pictures/${PICTURE_FOLDED}.json`, json(pictureRecord(PICTURE_FOLDED, 'Orange card', 'png', FOLDED_PLACEMENT, 16 / 24))],
  ])
  if (previewBytes) entries.set('preview.pdf', previewBytes)
  return { entries, ink, height, noteFamd }
}

/** preview.pdf: the visible page through the app's PDF export (the folded part stays folded, as on screen). */
const renderPreview = async (ink, height) => {
  const { exportInkPdfDetailed } = await load('/src/lib/noteExport/inkPdf.ts')
  const loadFont = async (key) => {
    const [dir, file] = key.split('/')
    const base = dir === 'writing' ? path.join(appRoot, 'public/writing/fonts') : path.join(appRoot, 'node_modules/pdfjs-dist/standard_fonts')
    return new Uint8Array(readFileSync(path.join(base, file)))
  }
  const sheet = {
    title: 'Example page',
    width: WIDTH,
    height,
    strokes: ink.strokes,
    smoothing: 0.68,
    paper: { style: 'lines', squareMm: 0 },
    fields: [],
    body: [{ x: 72, baseline: 120, size: 30, text: 'Example page', bold: true }],
    images: [{ x: SHOWN_PLACEMENT.x * WIDTH, y: SHOWN_PLACEMENT.y * WIDTH, width: SHOWN_PLACEMENT.width * WIDTH, height: SHOWN_PLACEMENT.width * WIDTH * 32 / 48, bytes: shownPng, mime: 'image/png' }],
  }
  const options = { format: 'pdf', pageSize: 'a4', margins: 'normal', includeTitle: true, pageNumbers: false, paperBackground: true, annotations: true }
  return (await exportInkPdfDetailed(sheet, options, loadFont, null)).bytes
}

const writeArchive = async (entries) => {
  const { writeFanote } = await load('/src/lib/fanote/index.ts')
  return writeFanote({ kind: 'famd', title: 'Example page', created: CREATED, modified: MODIFIED, generator: GENERATOR, entries, preview: 'current' })
}

const run = (command, args) => {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.error) throw result.error
  assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`)
  return result.stdout
}

// ---- the generated blocks of the page (index.html, <code id="...">): rewritten by --write, compared otherwise -----
const pagePath = path.join(pageDir, 'index.html')
const escapeHtml = (text) => text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
const pageBlocks = async (bytes, f) => {
  const reader = await import(pathToFileURL(path.join(pageDir, 'read-fanote.mjs')).href)
  const archive = f.openFanote(bytes)
  const text = (name) => archive.readText(name)
  const famdText = await text('note.famd')
  const { payload } = reader.parseFamd(famdText)
  const { strokes, sections, ...rest } = payload.ink
  const first = strokes[0]
  const inkExcerpt = {
    ...rest,
    sections: [`… ${sections.length} section, shown below`],
    strokes: [{ ...first, famdPts: `${first.famdPts.slice(0, 30)}… (${first.famdPts.length} characters)` }, `… ${strokes.length - 1} more strokes`],
  }
  const section = sections[0]
  const hiddenStroke = section.hidden.strokes[0]
  const sectionExcerpt = {
    ...section,
    hidden: {
      ...section.hidden,
      strokes: [{ ...hiddenStroke, points: [...hiddenStroke.points.slice(0, 2), `… ${hiddenStroke.points.length - 2} more points`] }, `… ${section.hidden.strokes.length - 1} more strokes`],
    },
  }
  const width = Math.max(...archive.directory.entries.map((entry) => entry.name.length))
  const tree = archive.directory.entries.map((entry) => `${entry.name.padEnd(width)}  ${String(entry.size).padStart(6)} bytes  ${entry.method === 0 ? 'stored' : `deflated to ${entry.compressedSize}`}`)
  const headerEnd = famdText.indexOf('\n', famdText.indexOf('<!-- fanotes-famd:')) + 1
  const out = mkdtempSync(path.join(tmpdir(), 'fanote-dev-page-'))
  let listing
  try {
    listing = run(process.execPath, [path.join(pageDir, 'read-fanote.mjs'), examplePath, path.join(out, 'x')])
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
  return {
    'example-manifest': new TextDecoder().decode((await reader.unzip(bytes)).get('manifest.json')).trimEnd(),
    'example-tree': `${tree.join('\n')}\n${String(bytes.length).padStart(width + 8)} bytes  example.fanote`,
    'example-famd-head': `${famdText.slice(0, headerEnd)}${famdText.slice(headerEnd, headerEnd + 150)}…`,
    'example-ink': JSON.stringify(inkExcerpt, null, 2),
    'example-section': JSON.stringify(sectionExcerpt, null, 2),
    'example-picture': (await text(`pictures/${PICTURE_SHOWN}.json`)).trimEnd(),
    'source-js': readFileSync(path.join(pageDir, 'read-fanote.mjs'), 'utf8').trimEnd(),
    'source-py': readFileSync(path.join(pageDir, 'read_fanote.py'), 'utf8').trimEnd(),
    'reader-output-text': `$ node read-fanote.mjs example.fanote\n${listing}$ python3 read_fanote.py example.fanote\n${listing}`.trimEnd(),
  }
}
const withBlocks = (html, blocks, svgHeight) => html
  .replace(/(<code id="([a-z-]+)">)([\s\S]*?)(<\/code>)/gu, (all, open, id, _body, close) => (id in blocks ? `${open}${escapeHtml(blocks[id])}${close}` : all))
  .replace(/(<img src="\/developers\/fanote-format\/example-sheet-1\.svg" width="900" height=")\d+(")/u, `$1${svgHeight}$2`)

try {
  if (writeMode) {
    const draft = await buildEntries(null)
    const preview = await renderPreview(draft.ink, draft.height)
    const { entries } = await buildEntries(preview)
    const { bytes } = await writeArchive(entries)
    writeFileSync(examplePath, bytes)
    console.log(`wrote ${path.relative(process.cwd(), examplePath)} (${bytes.length} bytes)`)
  }

  const committed = new Uint8Array(readFileSync(examplePath))
  const f = await load('/src/lib/fanote/index.ts')
  const famd = await load('/src/lib/famd.ts')

  await test('example.fanote is what the app writer produces from the example content (byte for byte)', async () => {
    // preview.pdf embeds a date, so it is taken from the committed file; everything else is rebuilt.
    const preview = await f.openFanote(committed).read('preview.pdf')
    const { entries } = await buildEntries(preview)
    const { bytes } = await writeArchive(entries)
    assert.equal(Buffer.compare(Buffer.from(bytes), Buffer.from(committed)), 0, 'run with --write after an intended change')
  })

  await test('example.fanote opens cleanly with the app reader and stays small', async () => {
    assert.ok(committed.length < 100 * 1024, `${committed.length} bytes`)
    const archive = f.openFanote(committed)
    await archive.readAll()
    assert.equal(await archive.actualContentHash(), archive.manifest.contentHash)
    assert.deepEqual(archive.warnings, [])
    assert.equal(archive.kind, 'famd')
    assert.equal(archive.readOnly, false)
    assert.equal(archive.manifest.preview.stale, false)
    assert.deepEqual(archive.names, ['note.famd', `pictures/${PICTURE_SHOWN}.json`, `pictures/${PICTURE_SHOWN}.png`, `pictures/${PICTURE_FOLDED}.json`, `pictures/${PICTURE_FOLDED}.png`, 'preview.pdf'])
    const preview = await archive.read('preview.pdf')
    assert.equal(new TextDecoder().decode(preview.subarray(0, 5)), '%PDF-')
    const parsed = famd.parseFamd(await archive.readText('note.famd'))
    assert.equal(parsed.markdown, MARKDOWN)
    assert.equal(parsed.payload.ink.strokes.length, 4)
    assert.equal(parsed.payload.ink.sections[0].hidden.strokes.length, 4)
    assert.deepEqual(parsed.payload.ink.sections[0].hidden.pictures.map((picture) => picture.id), [PICTURE_FOLDED])
  })

  await test('unfolding the section with the website viewer code puts the ink back where it was written', async () => {
    const ink = await load('/src/siteViewer/ink.ts')
    const { deserializeSections } = await load('/src/lib/inkSections.ts')
    const parsed = famd.parseFamd(await f.openFanote(committed).readText('note.famd'))
    const doc = parsed.payload.ink
    const sections = deserializeSections(doc.sections, (raw) => JSON.parse(JSON.stringify(raw)))
    // Every placed picture, as the viewer passes them (buildSheet): the folded one comes back from hidden.pictures.
    const spans = [
      { id: PICTURE_SHOWN, top: SHOWN_PLACEMENT.y, bottom: SHOWN_PLACEMENT.y + SHOWN_PLACEMENT.width * 32 / 48 },
      { id: PICTURE_FOLDED, top: FOLDED_PLACEMENT.y, bottom: FOLDED_PLACEMENT.y + FOLDED_PLACEMENT.width * 16 / 24 },
    ]
    const opened = ink.openSections(JSON.parse(JSON.stringify(doc.strokes)), sections, doc.sourceWidth, doc.sourceHeight, spans)
    assert.ok(Math.abs(opened.height - HEIGHT) < 0.5, `unfolded height ${opened.height}`)
    const expected = [...visibleStrokes(), ...foldedStrokes()]
    assert.equal(opened.strokes.length, expected.length)
    for (let index = 0; index < expected.length; index += 1) {
      for (let at = 0; at < expected[index].points.length; at += 1) {
        // v2 stores x and y in 1/65535 steps.
        assert.ok(Math.abs(opened.strokes[index].points[at].x - expected[index].points[at].x) < 2e-5)
        assert.ok(Math.abs(opened.strokes[index].points[at].y - expected[index].points[at].y) < 2e-5)
      }
    }
    assert.ok(Math.abs(opened.pictureTops[PICTURE_FOLDED] - FOLDED_PLACEMENT.y) < 1e-6, `folded picture back at ${opened.pictureTops[PICTURE_FOLDED]}`)
  })

  await test('both sample readers run against the example and draw the same SVG', async () => {
    const out = mkdtempSync(path.join(tmpdir(), 'fanote-dev-example-'))
    try {
      const jsOut = path.join(out, 'js')
      const pyOut = path.join(out, 'py')
      const jsText = run(process.execPath, [path.join(pageDir, 'read-fanote.mjs'), examplePath, jsOut])
      const pyText = run('python3', ['-I', path.join(pageDir, 'read_fanote.py'), examplePath, pyOut])
      assert.equal(pyText, jsText, 'both readers print the same listing')
      assert.match(jsText, /kind famd, "Example page"/u)
      assert.match(jsText, /note\.famd: 900 x \d+ sheet px, 4 strokes, 4 folded in collapsed sections/u)
      const jsSvg = readFileSync(`${jsOut}-1.svg`, 'utf8')
      assert.equal(readFileSync(`${pyOut}-1.svg`, 'utf8'), jsSvg)
      assert.equal((jsSvg.match(/<polyline /gu) ?? []).length, 4)
      if (writeMode) writeFileSync(svgPath, jsSvg)
      assert.equal(readFileSync(svgPath, 'utf8'), jsSvg, 'the SVG on the page is what the readers draw (run with --write)')
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })

  await test('the readers also take a v1 page, PDF side pages and non-ASCII text (UTF-16 lengths)', async () => {
    const { serializePdfSidePages } = await load('/src/lib/pdfSidePages.ts')
    const tinyPdf = new TextEncoder().encode('%PDF-1.4\n1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj\n2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1>> endobj\n3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>> endobj\ntrailer <</Root 1 0 R>>\n%%EOF\n')
    const ink = { schemaVersion: 1, title: 'Zellbiologie – Überblick 🧬', sourceWidth: 900, sourceHeight: 1273, searchTranscript: 'Größe ≈ 10 µm 🧫', strokes: visibleStrokes() }
    const noteFamd = famd.serializeFamd('Text mit Umlauten: äöü 🧬\n\nZweite Zeile', { schema: 'fanotes-famd-v1', updatedAt: MODIFIED, ink, worksheets: [] }, 'v1')
    assert.match(noteFamd, /<!-- fanotes-famd:v1 chars=\d+ -->/u)
    const sidePages = serializePdfSidePages({
      schemaVersion: 1, kind: 'fanotes-pdf-side-pages', pdf: 'Blatt 🧪.pdf', updatedAt: MODIFIED,
      ink: [2, 5].map((page) => ({ page, width: 595, height: 842, ink: { sourceWidth: 900, sourceHeight: 1273, strokes: foldedStrokes() } })),
    })
    const { writeFanote } = await load('/src/lib/fanote/index.ts')
    const pdfNote = (await writeFanote({
      kind: 'pdf', title: 'Blatt 🧪', created: CREATED, modified: MODIFIED, generator: GENERATOR,
      entries: new Map([['document.pdf', tinyPdf], ['note.famd', new TextEncoder().encode(noteFamd)], ['side-pages.famd', new TextEncoder().encode(sidePages)]]),
    })).bytes
    const out = mkdtempSync(path.join(tmpdir(), 'fanote-dev-example-'))
    try {
      const file = path.join(out, 'pdf-note.fanote')
      writeFileSync(file, pdfNote)
      const jsText = run(process.execPath, [path.join(pageDir, 'read-fanote.mjs'), file, path.join(out, 'js')])
      const pyText = run('python3', ['-I', path.join(pageDir, 'read_fanote.py'), file, path.join(out, 'py')])
      assert.equal(pyText, jsText)
      assert.match(jsText, /3 sheet\(s\)\nnote\.famd: 900 x 1273 sheet px, 4 strokes, 0 folded[^\n]*\nside-pages\.famd page 2: 900 x 1273 sheet px, 4 strokes[^\n]*\nside-pages\.famd page 5: /u)
      for (const index of [1, 2, 3]) assert.equal(readFileSync(path.join(out, `py-${index}.svg`), 'utf8'), readFileSync(path.join(out, `js-${index}.svg`), 'utf8'), `sheet ${index}`)
      const reader = await import(pathToFileURL(path.join(pageDir, 'read-fanote.mjs')).href)
      const parsed = reader.parseFamd(noteFamd)
      assert.equal(parsed.markdown, famd.parseFamd(noteFamd).markdown)
      assert.equal(parsed.payload.ink.searchTranscript, 'Größe ≈ 10 µm 🧫')
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })

  await test('the JavaScript reader decodes the same points as the app (v2 packed columns)', async () => {
    const reader = await import(pathToFileURL(path.join(pageDir, 'read-fanote.mjs')).href)
    const files = await reader.unzip(committed)
    const appFiles = f.openFanote(committed)
    for (const name of appFiles.names) assert.deepEqual([...files.get(name)], [...await appFiles.read(name)], name)
    const { payload } = reader.parseFamd(new TextDecoder().decode(files.get('note.famd')))
    const appPayload = famd.parseFamd(await appFiles.readText('note.famd')).payload
    payload.ink.strokes.forEach((stroke, index) => {
      const mine = reader.strokePoints(stroke)
      const theirs = appPayload.ink.strokes[index].points
      assert.equal(mine.length, theirs.length)
      mine.forEach((p, at) => {
        assert.equal(p.x, theirs[at].x)
        assert.equal(p.y, theirs[at].y)
        assert.equal(p.pressure, theirs[at].pressure)
      })
    })
  })

  await test('the generated blocks of the page show the example and the readers as they are', async () => {
    const blocks = await pageBlocks(committed, f)
    const svgHeight = /viewBox="0 0 900 (\d+)"/u.exec(readFileSync(svgPath, 'utf8'))[1]
    const html = readFileSync(pagePath, 'utf8')
    const next = withBlocks(html, blocks, svgHeight)
    for (const id of Object.keys(blocks)) assert.ok(html.includes(`<code id="${id}">`), `index.html has <code id="${id}">`)
    if (writeMode && next !== html) writeFileSync(pagePath, next)
    assert.equal(readFileSync(pagePath, 'utf8'), next, 'run with --write to refresh the page')
  })
} finally {
  await vite.close()
}

let failed = 0
for (const [status, name, error] of results) {
  console.log(`${status} ${name}`)
  if (error) { failed += 1; console.log(`  ${error.stack?.split('\n').slice(0, 8).join('\n  ') ?? error}`) }
}
console.log(`\nfanote developer example: ${results.length - failed}/${results.length} passed`)
if (failed) process.exit(1)
