// A picture opened from the tree becomes a one-page PDF note (src/lib/imagePdf.ts).
// Checks the JPEG header reader, the EXIF placement matrices, the PDF itself (read
// back with pdf.js), the lossless pixel stream, the source link in the `.famd` and
// the wiring in the main process and the app.
// Run: npm run check:image-pdf
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'
import { buildImagePdf, canEmbedJpeg, deflateRgbRows, imagePageSize, orientationMatrix, readJpegInfo } from '../src/lib/imagePdf.ts'
import { isImageSourcePath, parseOfficeSource } from '../electron/officeSource.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')

// JPEG header: size, channels, EXIF orientation (both byte orders) and rejects.
const segment = (marker, body) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body]
const ascii = (value) => [...value].map((char) => char.charCodeAt(0))
const exif = (orientation, little) => {
  const u16 = (value) => (little ? [value & 0xff, value >> 8] : [value >> 8, value & 0xff])
  const u32 = (value) => (little ? [...u16(value & 0xffff), ...u16(value >>> 16)] : [...u16(value >>> 16), ...u16(value & 0xffff)])
  return segment(0xe1, [...ascii('Exif'), 0, 0, ...ascii(little ? 'II' : 'MM'), ...u16(42), ...u32(8), ...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, ...u32(0)])
}
const jpeg = ({ width = 400, height = 300, components = 3, frame = 0xc0, extra = [] } = {}) => Uint8Array.from([
  0xff, 0xd8, ...extra,
  ...segment(frame, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, components, ...new Array(components * 3).fill(1)]),
  0xff, 0xd9,
])
assert.deepEqual(readJpegInfo(jpeg()), { width: 400, height: 300, components: 3, precision: 8, frame: 0xc0, orientation: 1, icc: null })
for (const little of [true, false]) assert.equal(readJpegInfo(jpeg({ extra: exif(6, little) })).orientation, 6)
assert.equal(readJpegInfo(jpeg({ extra: exif(42, true) })).orientation, 1, 'a nonsense orientation counts as upright')
assert.equal(readJpegInfo(Uint8Array.from([0x89, 0x50, 0x4e, 0x47])), null)
assert.equal(readJpegInfo(jpeg().subarray(0, 8)), null, 'a cut-off file is not embedded')
assert.equal(canEmbedJpeg(readJpegInfo(jpeg({ frame: 0xc2 }))), true)
assert.equal(canEmbedJpeg(readJpegInfo(jpeg({ components: 4 }))), false, 'CMYK is redrawn')
assert.equal(canEmbedJpeg(readJpegInfo(jpeg({ frame: 0xc3 }))), false, 'lossless JPEG is redrawn')
assert.equal(canEmbedJpeg(readJpegInfo(jpeg({ width: 12000, height: 9000 }))), false, 'huge pictures are scaled down')

// Page size follows the picture's shape and stays within PDF limits.
assert.deepEqual(imagePageSize(3000, 4000), { width: 595, height: 595 * (4000 / 3000) })
assert.deepEqual(imagePageSize(4000, 3000), { width: 842, height: 631.5 })
for (const [width, height] of [[100, 40000], [40000, 100], [1, 1]]) {
  const page = imagePageSize(width, height)
  assert.ok(page.width <= 14400.001 && page.height <= 14400.001, `${width}x${height} fits`)
  assert.ok(Math.abs(page.height / page.width - height / width) < 1e-6 * (height / width), `${width}x${height} keeps its shape`)
}

// EXIF placement: where the stored top-left and top-right corners land on the shown page (x right, y down).
const shown = (orientation, s, t) => {
  const [a, b, c, d, e, f] = orientationMatrix(orientation, 1, 1)
  const u = s
  const v = 1 - t
  return [a * u + c * v + e, 1 - (b * u + d * v + f)]
}
const corners = { 1: [[0, 0], [1, 0]], 2: [[1, 0], [0, 0]], 3: [[1, 1], [0, 1]], 4: [[0, 1], [1, 1]], 5: [[0, 0], [0, 1]], 6: [[1, 0], [1, 1]], 7: [[1, 1], [1, 0]], 8: [[0, 1], [0, 0]] }
for (const [orientation, [topLeft, topRight]] of Object.entries(corners)) {
  assert.deepEqual(shown(Number(orientation), 0, 0), topLeft, `orientation ${orientation}: top left`)
  assert.deepEqual(shown(Number(orientation), 1, 0), topRight, `orientation ${orientation}: top right`)
}

// Lossless pixels: the "Up" predictor stream inflates back to the picture, across strip borders.
const width = 7
const height = 600
const rgba = new Uint8Array(width * height * 4).map((_, index) => (index * 31 + (index >> 5)) & 0xff)
const data = await deflateRgbRows(width, height, (top, rows) => rgba.subarray(top * width * 4, (top + rows) * width * 4))
const raw = inflateSync(data)
assert.equal(raw.length, height * (width * 3 + 1))
const previous = new Uint8Array(width * 3)
for (let row = 0; row < height; row += 1) {
  const start = row * (width * 3 + 1)
  assert.equal(raw[start], 2)
  for (let x = 0; x < width * 3; x += 1) {
    previous[x] = (previous[x] + raw[start + 1 + x]) & 0xff
    assert.equal(previous[x], rgba[(row * width + Math.floor(x / 3)) * 4 + (x % 3)], `pixel ${x},${row}`)
  }
}

// The PDF reads back: one page of the shown shape that paints one image.
const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs')
const inspect = async (bytes) => {
  const text = Buffer.from(bytes).toString('latin1')
  const xref = Number(/startxref\n(\d+)\n%%EOF/u.exec(text)[1])
  assert.ok(text.slice(xref).startsWith('xref\n'), 'startxref points at the table')
  for (const [index, match] of [...text.slice(xref).matchAll(/(\d{10}) 00000 n/gu)].entries()) {
    assert.ok(text.slice(Number(match[1])).startsWith(`${index + 1} 0 obj`), `object ${index + 1} offset`)
  }
  const document = await getDocument({ data: new Uint8Array(bytes), disableFontFace: true, verbosity: 0 }).promise
  const page = await document.getPage(1)
  const operators = await page.getOperatorList()
  const result = { pages: document.numPages, width: page.view[2], height: page.view[3], images: operators.fnArray.filter((fn) => fn === OPS.paintImageXObject).length }
  await document.loadingTask.destroy()
  return result
}
// 7 x 600 is taller than a PDF page may be at 595 pt wide, so the width shrinks.
assert.deepEqual(await inspect(buildImagePdf({ width, height, data, encoding: 'flate', components: 3 })), { pages: 1, width: 168, height: 14400, images: 1 })
const photo = jpeg({ width: 400, height: 300 })
const turned = buildImagePdf({ width: 400, height: 300, data: photo, encoding: 'jpeg', components: 3, orientation: 6 })
assert.ok(Buffer.from(turned).includes(Buffer.from(photo)), 'the JPEG bytes are stored unchanged')
assert.match(Buffer.from(turned).toString('latin1'), /\/MediaBox \[0 0 595 793\.333\]/u, 'a rotated photo gets an upright page')

// The link from the PDF note back to its picture, and older kinds beside it.
for (const name of ['a.png', 'Ordner/b.JPG', 'c.jpeg', 'd.webp', 'e.gif', 'f.svg']) assert.ok(isImageSourcePath(name), name)
for (const name of ['a.pdf', 'b.docx', 'c.mp4', 'png', '']) assert.ok(!isImageSourcePath(name), name)
const source = { path: 'Schule/Tafel.png', size: 12, mtimeMs: 1_700_000_000_000, engine: 'image', convertedAt: '2026-11-30T10:00:00.000Z' }
assert.deepEqual(parseOfficeSource(source), source)
for (const encoding of ['v1', 'v2']) {
  const text = famd.serializeFamd('', { ...famd.emptyFamdPayload(), officeSource: source }, encoding)
  assert.deepEqual(famd.parseFamd(text).payload.officeSource, source, `${encoding} round trip`)
}
assert.equal(parseOfficeSource({ ...source, path: 'film.mp4' }), null)

// Wiring.
const main = readFileSync(join(root, 'electron/main.cjs'), 'utf8')
assert.match(main, /coerceWorksheetBytes\(options\.pdf, MAX_PDF_FILE_BYTES\)/u)
assert.match(main, /pdf: options\?\.pdf/u)
const app = readFileSync(join(root, 'src/App.tsx'), 'utf8')
assert.match(app, /isImageDocumentPath\(path\) && Boolean\(window\.fanotes\.importOfficeDocument\)/u, 'the web build keeps pictures as files')
assert.match(app, /importImageDocument\(window\.fanotes, sourcePath/u, '"Neu umwandeln" redraws a changed picture')

console.log('image to pdf: JPEG header, orientation, PDF structure, lossless pixels, source link and wiring passed')
