// Fixtures for the website viewer (fanotes-site/test-fixtures/viewer): one archive per kind of content, written with the
// app's own format core and famd serializer, plus a note converted from a legacy vault by the app's own converter and a
// set of hostile archives. Deterministic: running it twice gives the same bytes.
//
//   node scripts/build-site-viewer-fixtures.mjs
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, cpSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'

const require = createRequire(import.meta.url)
const here = path.dirname(fileURLToPath(import.meta.url))
const outDir = path.resolve(here, '../../fanotes-site/test-fixtures/viewer')
const core = require('../electron/fanote-core.bundle.cjs')
const famd = require('../electron/famd.cjs')
const convert = require('../electron/fanote-convert.cjs')

const CREATED = '2026-12-01T08:00:00.000Z'
const MODIFIED = '2026-12-05T17:30:00.000Z'
const generator = { app: 'FaNotes', version: '2026.12.1', platform: 'linux' }
const enc = (text) => new TextEncoder().encode(text)
mkdirSync(outDir, { recursive: true })
for (const name of readdirSync(outDir)) rmSync(path.join(outDir, name), { recursive: true, force: true })

// ---- helpers ---------------------------------------------------------------------------------------------------------
let seed = 7
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 }
const point = (x, y, pressure = 0.6, t = 0) => ({ x, y, t, pressure, tiltX: 0, tiltY: 0, pointerType: 'pen' })
const squiggle = (x0, y0, x1, y1, { n = 40, amp = 0.012, waves = 5, pressure = (u) => 0.25 + 0.7 * Math.sin(Math.PI * u) } = {}) => (
  Array.from({ length: n }, (_u, i) => {
    const u = i / (n - 1)
    return point(x0 + (x1 - x0) * u, y0 + (y1 - y0) * u + Math.sin(u * waves * Math.PI * 2) * amp, pressure(u), i * 8)
  })
)
const stroke = (points, extra = {}) => ({
  points, baseWidth: 4, pressureEnabled: true, color: '#20222b', purpose: 'handwriting', colorEffect: 'solid', opacity: 1, textureSeed: 11, ...extra,
})
const art = (brush, points, extra = {}) => stroke(points, { purpose: 'art', brush, ...extra })

const crcTable = Array.from({ length: 256 }, (_u, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (bytes) => { let c = 0xffffffff; for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
/** A solid-colour PNG with a stripe pattern, so a picture is easy to tell from paper. */
const png = (width, height, [r, g, b]) => {
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 3 + 1)] = 0
    for (let x = 0; x < width; x += 1) {
      const stripe = ((x >> 3) + (y >> 3)) % 2
      const o = y * (width * 3 + 1) + 1 + x * 3
      raw[o] = stripe ? r : r * 0.7; raw[o + 1] = stripe ? g : g * 0.7; raw[o + 2] = stripe ? b : b * 0.7
    }
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type), data])
    const check = Buffer.alloc(4); check.writeUInt32BE(crc(body))
    return Buffer.concat([length, body, check])
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]))
}

const textPdf = async (title, pages, { rotate = [] } = {}) => {
  const doc = await PDFDocument.create()
  doc.setCreationDate(new Date(CREATED)); doc.setModificationDate(new Date(CREATED))
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  pages.forEach((lines, index) => {
    const page = doc.addPage([595, 842])
    page.drawText(`${title} - page ${index + 1}`, { x: 50, y: 780, size: 20, font: bold, color: rgb(0.1, 0.1, 0.2) })
    lines.forEach((line, row) => page.drawText(line, { x: 50, y: 730 - row * 26, size: 14, font, color: rgb(0.15, 0.15, 0.15) }))
    page.drawRectangle({ x: 50, y: 560, width: 495, height: 70, borderColor: rgb(0.2, 0.4, 0.7), borderWidth: 1.5 })
    if (rotate.includes(index + 1)) page.setRotation({ type: 'degrees', angle: 90 })
  })
  return new Uint8Array(await doc.save({ useObjectStreams: false }))
}

const write = async (name, input) => {
  const { bytes } = await core.writeFanote({ created: CREATED, modified: MODIFIED, generator, ...input })
  writeFileSync(path.join(outDir, name), bytes)
  return bytes
}
const payload = (ink, extra = {}) => ({ schema: 'fanotes-famd-v1', updatedAt: MODIFIED, ink, worksheets: [], ...extra })

// ---- 1. rich text note with every kind of ink -------------------------------------------------------------------------
const richMarkdown = `# Cell biology: overview

A paragraph with **bold**, *italic*, ~~strike~~, <u>underline</u>, <mark>highlight</mark>, H<sub>2</sub>O and x<sup>2</sup>, plus \`inline code\` and a [link](https://example.org/cells).

## Lists

- first item
- second item
  - nested item
- [x] done task
- [ ] open task

1. one
2. two

## Table

| Organelle | Function | Size |
| --- | --- | --- |
| Nucleus | DNA storage | 6 um |
| Mitochondrion | Energy | 1 um |

## Formulas

Inline math $E = mc^2$ and a display formula:

$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$

> A quote from the lab book.

\`\`\`js
const cells = 42
\`\`\`

Footnote reference[^1] and a note link [[Other note]].

[^1]: The footnote text.

<details><summary>More</summary>Hidden until opened.</details>

![A striped picture](pictures/inline.png)

![Remote tracker](https://tracker.invalid/pixel.png)

<!-- fanotes-worksheet:ws-inline -->

<script>window.__pwned = 1</script>
<img src="x" onerror="window.__pwned = 2">
[evil](javascript:window.__pwned=3)
`

const sections = [
  { id: 'sec-1', top: 0.62, bodyTop: 0.66, collapsed: true, title: 'Collapsed section', hidden: { widthPx: 820, heightPx: 160, strokes: [stroke(squiggle(0.1, 0.2, 0.7, 0.2, { amp: 0.05 }), { color: '#1f8a5b', baseWidth: 5 })] } },
  { id: 'sec-0', top: 0.5, bodyTop: 0.54, collapsed: false, title: 'Open section' },
]
const inkDoc = {
  schemaVersion: 1, title: 'Cell biology', paperStyle: 'grid', sourceWidth: 820, sourceHeight: 1160, createdAt: CREATED, updatedAt: MODIFIED,
  sections,
  strokes: [
    stroke(squiggle(0.08, 0.30, 0.60, 0.30), { baseWidth: 3.5 }),
    stroke(squiggle(0.08, 0.34, 0.50, 0.35, { waves: 7 }), { color: '#c62f4a', baseWidth: 6 }),
    art('fineliner', squiggle(0.08, 0.38, 0.55, 0.38), { color: '#2563c9', baseWidth: 2.5 }),
    art('pencil', squiggle(0.08, 0.42, 0.55, 0.43), { color: '#3a3a3a', baseWidth: 6 }),
    art('marker', squiggle(0.08, 0.46, 0.55, 0.46), { color: '#1f8a5b', baseWidth: 12, opacity: 0.9 }),
    art('paintbrush', squiggle(0.08, 0.50, 0.55, 0.51), { color: '#7a4bc4', baseWidth: 12 }),
    art('calligraphy', squiggle(0.08, 0.55, 0.55, 0.57), { color: '#8b1a1a', baseWidth: 12 }),
    art('watercolor', squiggle(0.08, 0.60, 0.55, 0.60), { color: '#1f8fd1', baseWidth: 18, opacity: 0.8 }),
    art('spray', squiggle(0.08, 0.66, 0.55, 0.66), { color: '#c8741a', baseWidth: 14 }),
    art('highlighter', [point(0.06, 0.075), point(0.7, 0.075)], { color: '#f5d90a', baseWidth: 26, opacity: 0.55, pressureEnabled: false }),
    art('highlighter', [point(0.3, 0.07), point(0.3, 0.2)], { color: '#f5a30a', baseWidth: 26, opacity: 0.55, pressureEnabled: false }),
    stroke(squiggle(0.08, 0.72, 0.85, 0.72, { waves: 3 }), { colorEffect: 'rainbow', baseWidth: 8 }),
    stroke(squiggle(0.08, 0.76, 0.85, 0.76, { waves: 4 }), { colorEffect: 'neon', color: '#45ffe6', baseWidth: 6 }),
    stroke(squiggle(0.08, 0.80, 0.85, 0.80, { waves: 4 }), { colorEffect: 'gold', baseWidth: 8 }),
    art('fill', [point(0.62, 0.30), point(0.9, 0.30), point(0.9, 0.38), point(0.62, 0.38)], { color: '#9fd3ff', opacity: 0.5 }),
    art('fineliner', [point(0.7, 0.55), point(0.7, 0.55)], { color: '#d11a1a', baseWidth: 72, symbolId: 'star', symbolRotation: 15 }),
    art('fineliner', [point(0.82, 0.58), point(0.82, 0.58)], { color: '#2563c9', baseWidth: 90, figureId: 'triangle', figureParams: {}, symbolRotation: 0 }),
    art('fineliner', [point(0.3, 0.9), point(0.3, 0.9)], { color: '#1f8a5b', baseWidth: 160, graphExpression: 'sin(x)', graphXMin: -6.2832, graphXMax: 6.2832 }),
    stroke(squiggle(0.1, 0.94, 0.9, 0.94, { amp: 0.004, waves: 14, n: 90 }), { color: '#0a0a0a', baseWidth: 2.2 }),
  ],
}
const richFamd = famd.serializeFamd(richMarkdown, payload(inkDoc, {
  paperStyle: 'grid',
  worksheets: ['ws-inline', 'ws-placed'],
  textFields: [
    { id: 'tf-1', page: 1, x: 0.55, y: 0.12, width: 0.38, text: 'Typed **box** with $x^2$ and a [[link]]', fontSize: 18, color: '#2563c9', aspect: 1.4146 },
    { id: 'tf-2', page: 1, x: 0.1, y: 0.86, width: 0.4, text: 'Second box, bold', fontSize: 16, bold: true, aspect: 1.4146 },
    // Empty lines: two between the lines, one more at the end (the app shows each of them).
    { id: 'tf-3', page: 1, x: 0.55, y: 0.3, width: 0.38, text: 'First line\n\n\nAfter two blank lines\n- item\n- item two\n', fontSize: 16, aspect: 1.4146 },
  ],
  annotations: [
    { kind: 'callout', id: 'an-1', page: 1, ax: 0.2, ay: 0.3, lx: 0.55, ly: 0.2, text: 'Look here', color: '#1d4ed8', num: 1 },
    { kind: 'stamp', id: 'an-2', page: 1, x: 0.9, y: 0.05, stamp: 'check', size: 36 },
    { kind: 'legend', id: 'an-3', page: 1, x: 0.62, y: 0.42, names: { check: 'true', loss: 'reduced' } },
    { kind: 'stroke', id: 'an-4', page: 1, pts: [[0.1, 0.12], [0.3, 0.13], [0.5, 0.12]], color: '#facc15', width: 18, opacity: 0.4 },
    { kind: 'measure', id: 'an-5', page: 1, mode: 'angle', pts: [[0.75, 0.62], [0.85, 0.7], [0.95, 0.62]], color: '#dc2626' },
  ],
  noteLinks: [{ id: 'nl-1', sourcePath: 'Cell biology.md', targetPath: 'Biology/Other note.md', page: 1, x: 0.7, y: 0.9, style: 'symbol-text', label: 'Other note' }],
}), 'v2')
const stripe = png(160, 60, [60, 140, 200])
const placed = png(120, 90, [220, 120, 60])
const inlineSheet = png(200, 80, [90, 170, 90])
await write('rich-note.fanote', {
  kind: 'markdown', title: 'Cell biology: overview', preview: null,
  entries: {
    'note.md': enc(richMarkdown),
    'note.famd': enc(richFamd),
    'pictures/inline.png': stripe,
    'pictures/ws-inline.png': inlineSheet,
    'pictures/ws-inline.json': enc(JSON.stringify({ schemaVersion: 1, id: 'ws-inline', title: 'Inline sheet', kind: 'image', mimeType: 'image/png', textBoxes: [{ id: 'b1', page: 1, x: 0.05, y: 0.1, width: 0.5, text: 'On the picture', fontSize: 14 }], highlights: [{ id: 'h1', page: 1, x: 0.5, y: 0.5, width: 0.4, height: 0.2, color: '#ffe066' }], aspect: 0.4 })),
    'pictures/ws-placed.png': placed,
    'pictures/ws-placed.json': enc(JSON.stringify({ schemaVersion: 1, id: 'ws-placed', title: 'Placed picture', kind: 'image', mimeType: 'image/png', textBoxes: [], placement: { x: 0.62, y: 0.78, width: 0.3 }, aspect: 0.75 })),
    'pictures/hostile.svg': enc('<svg xmlns="http://www.w3.org/2000/svg"><script>window.__pwned=4</script><rect width="10" height="10"/></svg>'),
    'files/handout.txt': enc('Handout text\n'),
    'files/data.csv': enc('a,b\n1,2\n'),
    'assets/drawing.json': enc('{}'),
  },
})

// preview.pdf version of the rich note: the same file with a preview
const previewPdf = await textPdf('Cell biology preview', [['Preview of the finished note.', 'It carries every mark in the app.']])
await write('rich-note-with-preview.fanote', {
  kind: 'markdown', title: 'Cell biology: overview', preview: 'current',
  entries: { 'note.md': enc(richMarkdown), 'note.famd': enc(richFamd), 'pictures/inline.png': stripe, 'pictures/ws-inline.png': inlineSheet, 'pictures/ws-inline.json': enc(JSON.stringify({ schemaVersion: 1, id: 'ws-inline', kind: 'image', textBoxes: [], aspect: 0.4 })), 'preview.pdf': previewPdf },
})

// ---- 2. handwriting page ----------------------------------------------------------------------------------------------
const pageInk = {
  schemaVersion: 1, title: 'Sketch', paperStyle: 'dots', sourceWidth: 900, sourceHeight: 1273, createdAt: CREATED, updatedAt: MODIFIED,
  strokes: [
    stroke(squiggle(0.1, 0.1, 0.8, 0.1, { waves: 8 }), { baseWidth: 4 }),
    stroke(squiggle(0.1, 0.18, 0.7, 0.2, { waves: 5 }), { baseWidth: 4, color: '#2563c9' }),
    art('highlighter', [point(0.1, 0.095), point(0.8, 0.095)], { color: '#f5d90a', baseWidth: 24, opacity: 0.5, pressureEnabled: false }),
    stroke([point(0.2, 0.4), point(0.5, 0.4, 0.9), point(0.5, 0.6, 0.3), point(0.2, 0.6), point(0.2, 0.4)], { color: '#c62f4a', baseWidth: 5 }),
  ],
}
await write('handwriting-page.fanote', {
  kind: 'famd', title: 'Sketch', preview: null,
  entries: { 'note.famd': enc(famd.serializeFamd('', payload(pageInk, { paperStyle: 'dots' }), 'v2')) },
})

// ---- 3. PDF note ------------------------------------------------------------------------------------------------------
const pdfBytes = await textPdf('Biology handout', [
  ['Mitochondria are the powerhouse of the cell.', 'The nucleus stores the genetic information.'],
  ['Ribosomes build proteins.', 'The Golgi apparatus packages them.'],
  ['Photosynthesis happens in chloroplasts.', 'Light energy becomes chemical energy.'],
])
const column = 820
const pageH = (842 / 595) * (column - 2)
const topOf = (i) => 18 + 1 + i * (pageH + 2 + 16)
const sheetH = Math.round(topOf(3) + 40)
const toSheet = (page, u, v) => [((900 - column) / 2 + 1 + u * (column - 2)) / 900, (topOf(page - 1) + v * pageH) / sheetH]
const onPage = (page, [u0, v0], [u1, v1], extra = {}, opts = {}) => stroke(squiggle(...toSheet(page, u0, v0), ...toSheet(page, u1, v1), opts), extra)
const pdfInk = {
  schemaVersion: 1, title: 'Biology handout', paperStyle: 'blank', sourceWidth: 900, sourceHeight: sheetH, createdAt: CREATED, updatedAt: MODIFIED,
  pdfLayout: { column, top: 18, gap: 16, border: 1 },
  strokes: [
    onPage(1, [0.1, 0.18], [0.7, 0.18], { color: '#c62f4a', baseWidth: 3.5 }),
    art('highlighter', [point(...toSheet(1, 0.1, 0.205)), point(...toSheet(1, 0.62, 0.205))], { color: '#f5d90a', baseWidth: 20, opacity: 0.5, pressureEnabled: false }),
    onPage(2, [0.1, 0.5], [0.8, 0.52], { color: '#2563c9', baseWidth: 4 }),
    onPage(3, [0.15, 0.3], [0.85, 0.3], { color: '#1f8a5b', baseWidth: 5 }, { waves: 9 }),
  ],
}
const pdfMd = `Notes on the handout.\n\n<!-- fanotes-pdf-marks-v1\n${JSON.stringify({ marks: [{ id: 'm1', page: 1, quote: 'powerhouse of the cell', kind: 'highlight' }, { id: 'm2', page: 2, quote: 'build proteins', kind: 'underline' }] }, null, 2)}\n-->\n`
const pdfFamd = famd.serializeFamd(pdfMd, payload(pdfInk, {
  pdfFrame: 2,
  worksheets: ['pic-1', 'pic-side'],
  textFields: [
    { id: 'tf-p2', page: 2, x: 0.1, y: 0.72, width: 0.5, text: 'Remember: **ribosomes** make proteins', fontSize: 16, color: '#c62f4a' },
    { id: 'tf-side', page: 1, side: true, x: 0.1, y: 0.1, width: 0.6, text: 'Side page note', fontSize: 18 },
  ],
  annotations: [{ kind: 'stamp', id: 'an-pdf', page: 3, x: 0.8, y: 0.2, stamp: 'event', size: 30 }],
}), 'v2')
const sideStore = famd.serializeFamd('', payload({
  schemaVersion: 1, kind: 'fanotes-pdf-side-pages', pdf: 'Biology handout.pdf', updatedAt: MODIFIED,
  ink: [{ page: 1, width: 595, height: 842, ink: { schemaVersion: 1, paperStyle: 'blank', sourceWidth: 820, sourceHeight: 1160, strokes: [stroke(squiggle(0.1, 0.3, 0.9, 0.35, { waves: 6 }), { color: '#7a4bc4', baseWidth: 4 })] } }],
}), 'v1')
await write('pdf-note.fanote', {
  kind: 'pdf', title: 'Biology handout', preview: 'current',
  entries: {
    'document.pdf': pdfBytes,
    'note.md': enc(pdfMd), // kept as the companion text for pdf marks
    'note.famd': enc(pdfFamd),
    'side-pages.famd': enc(sideStore),
    'pictures/pic-1.png': placed,
    'pictures/pic-1.json': enc(JSON.stringify({ schemaVersion: 1, id: 'pic-1', kind: 'image', textBoxes: [], aspect: 0.75, placement: { x: 0.6, y: 0.9, width: 0.3, page: 3 } })),
    'preview.pdf': await textPdf('Biology handout (preview)', [['Finished preview with all marks.'], ['Page two.'], ['Page three.']]),
  },
})

// ---- 4. story, future version, legacy files ------------------------------------------------------------------------------
const storyJson = { format: 'fanotes-story-v1', id: 'st1', title: 'The Lighthouse', author: 'A. Writer', language: 'en-GB', binder: [{ id: 'ch1', kind: 'chapter', title: 'Chapter one', children: [{ id: 'sc1', kind: 'scene', title: 'Arrival' }] }] }
const para = (key, text, marks) => ({ id: `p${key}`, key, v: {}, style: 'body', runs: [{ text, ...(marks ? { m: marks } : {}) }] })
await write('story.fanote', {
  kind: 'story', title: 'The Lighthouse', preview: null,
  entries: {
    'story.json': enc(JSON.stringify(storyJson)),
    'scenes/sc1.json': enc(JSON.stringify({ format: 'fanotes-story-scene-v1', id: 'sc1', paragraphs: [para('a0', 'The boat reached the island at dusk.'), { ...para('a1', 'It was '), runs: [{ text: 'It was ' }, { text: 'colder', m: { i: true } }, { text: ' than expected.' }] }, para('a2', 'Deleted.'), { ...para('a3', 'gone'), deleted: true }] })),
  },
})
{
  // A newer writer: minReaderVersion 2 and a key this version does not know. The viewer shows only the preview.
  const made = await core.writeFanote({ kind: 'markdown', title: 'From the future', created: CREATED, modified: MODIFIED, generator, preview: 'current', entries: { 'note.md': enc('# Future\n\ntext'), 'preview.pdf': await textPdf('Future note', [['Only the preview can be shown.']]) } })
  const archive = core.openFanote(made.bytes)
  const manifest = { ...archive.manifest, minReaderVersion: 2, futureFeature: 'x' }
  const entries = [
    { name: 'mimetype', data: enc(core.FANOTE_MIME_TYPE), method: core.METHOD_STORED },
    { name: 'manifest.json', data: enc(core.canonicalJson(manifest)), method: core.METHOD_DEFLATED },
    ...await Promise.all(archive.names.map(async (name) => ({ name, data: await archive.read(name), method: core.isStoredByName(name) ? core.METHOD_STORED : core.METHOD_DEFLATED }))),
  ]
  writeFileSync(path.join(outDir, 'future-version.fanote'), core.writeZip(entries))
}
writeFileSync(path.join(outDir, 'legacy.famd'), famd.serializeFamd('# Legacy note\n\nWith **ink** below.', payload({ ...pageInk, title: 'Legacy' }, { paperStyle: 'lines' }), 'v1'))
writeFileSync(path.join(outDir, 'legacy-v2.famd'), famd.serializeFamd('# Legacy v2\n\nPacked points.', payload({ ...pageInk, title: 'Legacy v2' }), 'v2'))
writeFileSync(path.join(outDir, 'plain.md'), '# Plain markdown\n\nJust text, a table:\n\n| a | b |\n| - | - |\n| 1 | 2 |\n')
writeFileSync(path.join(outDir, 'side-pages-only.famd'), sideStore)

// ---- 5. a real converted note -------------------------------------------------------------------------------------------
{
  const vault = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'viewer-fixture-vault-'))
  try {
    const put = async (relative, data) => { const target = path.join(vault, ...relative.split('/')); await fsp.mkdir(path.dirname(target), { recursive: true }); await fsp.writeFile(target, data); const when = new Date('2026-12-01T10:00:00.000Z'); await fsp.utimes(target, when, when) }
    await put('Biology/Cells.md', `# Cells (legacy vault)\n\nWritten before the .fanote format, with a **worksheet** below.\n\n$a^2+b^2=c^2$\n\n<!-- fanotes-worksheet:legacy-ws -->\n`)
    await put('Biology/Cells.famd', famd.serializeFamd('# Cells (legacy vault)\n\nWritten before the .fanote format, with a **worksheet** below.', payload({ ...pageInk, title: 'Cells' }, { paperStyle: 'squares', worksheets: ['legacy-ws'] }), 'v2'))
    await put('.fanotes/worksheets/legacy-ws.png', placed)
    await put('.fanotes/worksheets/legacy-ws.json', JSON.stringify({ schemaVersion: 1, id: 'legacy-ws', title: 'Legacy picture', kind: 'image', mimeType: 'image/png', sourceRelativePath: '.fanotes/worksheets/legacy-ws.png', dataRelativePath: '.fanotes/worksheets/legacy-ws.json', createdAt: CREATED, updatedAt: CREATED, textBoxes: [], aspect: 0.75 }))
    const converter = convert.createConverter({ appVersion: '2026.12.1', deviceName: 'Fixture', now: () => Date.parse('2026-12-06T10:00:00.000Z'), renderPreview: async () => textPdf('Cells preview', [['Converted preview.']]) })
    await converter.convertVault(vault)
    cpSync(path.join(vault, 'Biology', 'Cells.fanote'), path.join(outDir, 'converted-from-legacy.fanote'))
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
}

// ---- 6. hostile archives (the format core's own vectors, plus a hostile but well-formed note) ----------------------
const golden = path.resolve(here, 'fixtures/fanote')
for (const name of readdirSync(golden)) if (/^(bad-|foreign|hand-edited|famd-sheet|markdown-)/u.test(name) && name.endsWith('.fanote')) cpSync(path.join(golden, name), path.join(outDir, name.startsWith('bad-') ? name : `golden-${name}`))
console.log(`wrote ${readdirSync(outDir).length} fixtures to ${outDir}`)
