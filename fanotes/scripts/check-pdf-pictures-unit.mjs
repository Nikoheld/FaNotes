// Pictures on PDF notes, without the app: the page geometry (lib/pdfSheetImage.ts), the clipboard rules
// (lib/clipboardImage.ts), picture sniffing and EXIF orientation (lib/pictureImport.ts) and the export of a PDF note
// with pictures (lib/noteExport/pdfNote.ts): each picture on its page at its box, a JPEG embedded as the original.
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from 'pdf-lib'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const load = (file) => server.ssrLoadModule(file)
let checks = 0
const check = (name, body) => {
  body()
  checks += 1
  console.log(`ok - ${name}`)
}

try {
  const geometry = await load('/src/lib/pdfSheetImage.ts')
  const { clipboardImageFile } = await load('/src/lib/clipboardImage.ts')
  const { sniffPicture, jpegOrientation } = await load('/src/lib/pictureImport.ts')
  const { exportAnnotatedPdfNoteDetailed } = await load('/src/lib/noteExport/pdfNote.ts')

  // Two A4 pages, 600 px wide, 16 px apart; a side page beside the first.
  const rects = [
    { page: 1, side: false, left: 100, top: 0, width: 600, height: 848 },
    { page: 1, side: true, left: 716, top: 0, width: 600, height: 848 },
    { page: 2, side: false, left: 100, top: 864, width: 600, height: 848 },
  ]
  const near = (a, b, tolerance = 1e-6) => Math.abs(a - b) <= tolerance

  check('a page placement counts in that page\'s width', () => {
    const box = geometry.pagePlacementBox({ page: 2, x: 0.25, y: 0.5, width: 0.5 }, 0.5, rects[2])
    assert.deepEqual(box, { left: 250, top: 1164, width: 300, height: 150 })
    assert.equal(geometry.isPagePlacement({ x: 0, y: 0, width: 1 }), false)
    assert.equal(geometry.isPagePlacement({ x: 0, y: 0, width: 1, page: 3 }), true)
  })

  check('a picture stays on its page: no wider or taller than it, never past an edge', () => {
    const wide = geometry.clampPagePlacement({ page: 1, x: 0.9, y: 5, width: 2 }, 0.5, 1.414)
    assert.equal(wide.width, 1)
    assert.equal(wide.x, 0)
    assert.ok(near(wide.y, 1.414 - 0.5))
    const tall = geometry.clampPagePlacement({ page: 1, x: 0, y: 0, width: 1 }, 3, 1.414)
    assert.ok(near(tall.width * 3, 1.414), 'a tall picture shrinks to the page height')
    assert.equal(geometry.clampPagePlacement({ page: 1, side: true, x: -1, y: -1, width: 0.3 }, 1, 1.4).side, true)
  })

  check('a box lands on the page under its middle (side pages too)', () => {
    const onSecond = geometry.placementOnPages(rects, { left: 220, top: 840, width: 120 }, 0.5)
    assert.equal(onSecond.page, 2, 'the middle is past the gap: page 2')
    assert.equal(onSecond.side, undefined)
    assert.ok(near(onSecond.y, 0))
    const onSide = geometry.placementOnPages(rects, { left: 800, top: 100, width: 200 }, 1)
    assert.deepEqual([onSide.page, onSide.side], [1, true])
    assert.ok(near(onSide.x, 84 / 600) && near(onSide.y, 100 / 600) && near(onSide.width, 200 / 600))
  })

  check('a legacy placement (paper widths from the sheet\'s top) is read onto the page it points at', () => {
    const frame = { left: 100, top: 0, unit: 600, zoom: 1 }
    const box = geometry.legacyPlacementBox({ x: 0.3, y: 1.6, width: 0.4 }, frame)
    const placed = geometry.placementOnPages(rects.filter((rect) => !rect.side), box, 0.5)
    assert.equal(placed.page, 2)
    assert.ok(near(placed.x, 0.3) && near(placed.y, (960 - 864) / 600) && near(placed.width, 0.4))
  })

  check('a hidden side page has no box; a page past the end falls back to the last page', () => {
    assert.equal(geometry.pageRectFor(rects.filter((rect) => !rect.side), 1, true), null)
    assert.equal(geometry.pageRectFor(rects, 9, false).page, 2)
    assert.equal(geometry.pageRectFor(rects, 2, false).page, 2)
  })

  check('a new picture: centred on the point, or on the visible part of the page in view, at a good size', () => {
    const view = { left: 0, top: 700, right: 1400, bottom: 1500 }
    const atPoint = geometry.newPdfImagePlacement(rects, view, { width: 300, height: 150 }, 1, { x: 400, y: 1288 })
    assert.equal(atPoint.placement.page, 2)
    assert.ok(near(atPoint.placement.x + atPoint.placement.width / 2, 0.5) && near(atPoint.placement.width, 0.5))
    assert.ok(near(atPoint.placement.y + atPoint.placement.width * 0.5 / 2, 424 / 600), 'centred on the point')
    const inView = geometry.newPdfImagePlacement(rects, view, { width: 6000, height: 4000 }, 1, null)
    assert.equal(inView.placement.page, 2, 'page 2 fills most of the view')
    assert.ok(near(inView.placement.width, geometry.PDF_IMAGE_START_WIDTH), 'a big photo starts at the start width')
    const small = geometry.newPdfImagePlacement(rects, view, { width: 120, height: 90 }, 1, null)
    assert.ok(near(small.placement.width, 120 / 600), 'a small picture keeps its natural size')
    const zoomed = geometry.newPdfImagePlacement(rects, view, { width: 120, height: 90 }, 2, null)
    assert.ok(near(zoomed.placement.width, 120 / 300), 'natural size in layout px (the view zoomed to 200%)')
  })

  check('clipboard: a copied file or a browser picture wins over its address; real text still wins', () => {
    const png = new File([Uint8Array.from([1])], 'shot.png', { type: 'image/png' })
    const svg = new File(['<svg/>'], 'zeichnung.svg', { type: '' })
    const source = (files, plain, html = '') => ({ files, items: [], getData: (type) => (type === 'text/plain' ? plain : type === 'text/html' ? html : '') })
    assert.equal(clipboardImageFile(source([png], '/home/anna/Bilder/shot.png')), png)
    assert.equal(clipboardImageFile(source([png], 'file:///home/anna/Bilder/shot%201.png\r\nfile:///home/anna/b.png')), png)
    assert.equal(clipboardImageFile(source([png], 'C:\\Users\\Anna\\Bilder\\shot.png')), png)
    assert.equal(clipboardImageFile(source([png], 'https://example.org/bild.png')), png)
    assert.equal(clipboardImageFile(source([png], 'Bild', '<meta charset="utf-8"><img src="https://example.org/bild.png" alt="Bild">')), png)
    assert.equal(clipboardImageFile(source([png], 'Ein Absatz Text')), null)
    assert.equal(clipboardImageFile(source([png], 'Text', '<p>Text <img src="x.png"></p>')), null)
    assert.equal(clipboardImageFile(source([svg], '')), svg)
  })

  check('pictures are named by their bytes; EXIF orientation is read from a JPEG', () => {
    assert.deepEqual(sniffPicture(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), { extension: 'png', mimeType: 'image/png' })
    assert.deepEqual(sniffPicture(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])), { extension: 'jpg', mimeType: 'image/jpeg' })
    assert.deepEqual(sniffPicture(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ')), { extension: 'webp', mimeType: 'image/webp' })
    assert.equal(sniffPicture(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), null)
    // SOI, APP1 Exif (big endian), IFD0 with one entry: Orientation = 6.
    const exif = [0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]
    const app1 = [0xff, 0xe1, 0x00, 2 + 6 + exif.length, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...exif]
    assert.equal(jpegOrientation(Uint8Array.from([0xff, 0xd8, ...app1, 0xff, 0xda, 0, 2])), 6)
    assert.equal(jpegOrientation(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 2])), 1)
  })

  // Export: a 2-page PDF note, a JPEG on page 2, a PNG on page 1 and one on a page that does not exist.
  const original = await PDFDocument.create()
  original.addPage([595, 842])
  original.addPage([595, 842])
  const originalBytes = await original.save()
  const jpeg = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAQDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDl6KKK+SP1I//Z', 'base64'))
  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGMUWRD1n4GBgQEADCkCD1zHFTEAAAAASUVORK5CYII=', 'base64'))
  const result = await exportAnnotatedPdfNoteDetailed({
    original: originalBytes,
    snapshot: null,
    marks: [],
    loadFont: async () => new Uint8Array(),
    pictures: [
      { page: 2, x: 0.25, y: 0.5, width: 0.5, aspect: 1, bytes: jpeg, mime: 'image/jpeg' },
      { page: 1, x: 0, y: 0, width: 1, aspect: 0.5, bytes: png, mime: 'image/png' },
      { page: 9, x: 0, y: 0, width: 1, aspect: 1, bytes: png, mime: 'image/png' },
    ],
  })
  const out = await PDFDocument.load(result.bytes)
  const drawn = (index) => {
    const page = out.getPages()[index]
    const contents = page.node.Contents()
    const streams = 'asArray' in contents ? contents.asArray().map((ref) => out.context.lookup(ref)) : [contents]
    const text = streams.map((stream) => Buffer.from(stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getContents()).toString('latin1')).join('\n')
    const images = [...(page.node.Resources()?.lookup(PDFName.of('XObject'))?.entries() ?? [])].map(([name, ref]) => ({ name: name.toString().slice(1), stream: out.context.lookup(ref) }))
    return { text, images }
  }
  check('export: a JPEG picture is on its page at its box, embedded as the original bytes', () => {
    const { text, images } = drawn(1)
    assert.equal(images.length, 1)
    assert.equal(images[0].stream.dict.get(PDFName.of('Filter')).toString(), '/DCTDecode')
    assert.deepEqual([...images[0].stream.contents], [...jpeg], 'the JPEG is not re-encoded')
    const match = /([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) cm\s+\/(\S+)\s+Do/u.exec(text)
    assert.ok(match, text.slice(0, 200))
    const [a, b, c, d, e, f] = match.slice(1, 7).map(Number)
    // x 0.25, width 0.5 of 595; top 0.5 page widths = 297.5 pt from the top, height 297.5 pt.
    assert.ok(near(a, 297.5, 0.01) && near(d, 297.5, 0.01) && b === 0 && c === 0, match[0])
    assert.ok(near(e, 148.75, 0.01) && near(f, 842 - 297.5 - 297.5, 0.01), match[0])
  })
  check('export: pictures of pages past the end are left out; the page count stays', () => {
    assert.equal(out.getPageCount(), 2)
    assert.equal(drawn(0).images.length, 1)
  })
} finally {
  await server.close()
}
console.log(`pdf pictures unit: ${checks} checks passed`)
