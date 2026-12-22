/**
 * PDF note → PDF with the user's marks.
 *
 * The original file is loaded and kept as it is (its text stays selectable);
 * the highlights, underlines, ink strokes and text boxes are appended to each
 * page as vector operators in the page's own coordinates, through a matrix that
 * maps the sheet's paper pixels onto the page's crop box with the page turned
 * the way the note showed it. Side pages become extra pages after their PDF
 * page: those with writing on them always, empty ones with `blankSidePages`.
 */
import { PDFDocument, type PDFImage } from 'pdf-lib'
import { unrotatePagePoint } from '../pdfSidePages'
import { PDF_MARK_DEFAULT_FILL, pdfMarkLook, type PdfMarkCorners, type PdfPageTones } from '../pdfMarkPaint'
import { pdfMarkPieces } from '../pdfMarkGeometry'
import type { PdfTextMark } from '../pdfTextMarks'
import type { PaperStyle } from '../../types'
import { emitStroke, fmt, parseInkColor, rgbOperands, strokeBox, symbolStampLineWidth, type ExportInkStroke } from './inkGeometry'
import { HIGHLIGHT_RGB, paperOps, shapeOps, type SheetImage } from './inkPdf'
import { canvasGlyphRaster, PdfFontBook, type FontFace, type FontFileLoader, type GlyphRaster } from './pdfFonts'
import { PageSurface } from './pdfSurface'
import { svgPathOperators } from './svgPath'
import { drawnFieldText, layoutMarkdown } from './textLayout'
import { layoutFormBox, type FormBoxPx, type FormMeasure } from '../pdfForm/fit'

export type PdfNoteBox = { page: number; side: boolean; left: number; top: number; width: number; height: number; rotation: number }

export type PdfNoteFieldMark = {
  id: string
  page: number
  /** The box sits on the blank side page of `page`. */
  side?: boolean
  left: number
  top: number
  width: number
  fontSize: number
  color?: string
  bold?: boolean
  text: string
  /** The pictures the box shows, by their source as written. */
  pictures?: ReadonlyMap<string, SheetImage>
  /**
   * The box is fitted to a form field of the page ("Formularfelder"): the field's place and exact font size in
   * paper px. Its text is then plain text laid out like on screen (baseline on the rule, one character per box,
   * a tick), not Markdown in a padded box.
   */
  form?: FormBoxPx
}

/** What the ink board knows about a PDF note's marks, in paper px. */
export type PdfNoteMarksSnapshot = {
  paperWidth: number
  paperHeight: number
  strokes: readonly ExportInkStroke[]
  smoothing: number
  pages: readonly PdfNoteBox[]
  fields: readonly PdfNoteFieldMark[]
  /** Ruling of the side pages. */
  paperStyle?: PaperStyle
  squareMm?: number
}

/**
 * A picture on a page of the PDF note, as the note shows it (lib/pdfSheetImage.ts): x and width are fractions of the
 * page width, y is the top edge in page widths, aspect is height / width. The bytes are embedded as they are (a JPEG
 * stays the original JPEG).
 */
export type PdfNotePicture = {
  page: number
  side?: boolean
  x: number
  y: number
  width: number
  aspect: number
  bytes: Uint8Array
  mime: 'image/png' | 'image/jpeg'
}

/** One run of text as pdf.js reports it (`getTextContent` item). */
export type PdfTextItem = { str: string; transform: number[]; width: number; height: number }

export type PdfPageTextSource = (pageNumber: number) => Promise<PdfTextItem[]>

export type AnnotatedPdfInput = {
  original: Uint8Array
  snapshot: PdfNoteMarksSnapshot | null
  marks: readonly PdfTextMark[]
  pageText?: PdfPageTextSource
  /** Brightness of a page without its own /Rotate: highlights on dark paper are painted differently. */
  pageTones?: (pageNumber: number) => Promise<PdfPageTones | null>
  loadFont: FontFileLoader
  /** Draw the ruling on side pages. */
  paperBackground?: boolean
  /** Also add the side pages nothing is written on. */
  blankSidePages?: boolean
  title?: string
  /** Draws characters no bundled font has; the default uses the renderer's canvas (none outside a browser). */
  raster?: GlyphRaster | null
  /** The note's ink frame (pdfFrame.ts): 'legacy' places ink as if the page had no /Rotate of its own. Default 'page'. */
  frame?: 'legacy' | 'page'
  /** Pictures on the pages; drawn over the page and its text marks, under the ink and text boxes. */
  pictures?: readonly PdfNotePicture[]
}

const fmt3 = (value: number) => {
  const rounded = Math.round(value * 1000) / 1000
  return Object.is(rounded, -0) ? '0' : String(rounded)
}

type Affine = [number, number, number, number, number, number]

const affineOf = (map: (x: number, y: number) => [number, number]): Affine => {
  const [e, f] = map(0, 0)
  const [x1, y1] = map(1, 0)
  const [x2, y2] = map(0, 1)
  return [x1 - e, y1 - f, x2 - e, y2 - f, e, f]
}

const affineText = (matrix: Affine) => matrix.map(fmt3).join(' ')

const hasInk = (snapshot: PdfNoteMarksSnapshot | null) => Boolean(snapshot && (snapshot.strokes.length || snapshot.fields.length))

const MARK_LINE: [number, number, number] = [196 / 255, 138 / 255, 18 / 255]

export type AnnotatedPdfResult = {
  bytes: Uint8Array
  /** Output pages in order: the PDF page they come from, and whether it is a blank side page. */
  pages: Array<{ page: number; side: boolean }>
}

export const exportAnnotatedPdfNote = async (input: AnnotatedPdfInput): Promise<Uint8Array> => (await exportAnnotatedPdfNoteDetailed(input)).bytes

export const exportAnnotatedPdfNoteDetailed = async (input: AnnotatedPdfInput): Promise<AnnotatedPdfResult> => {
  const { snapshot, marks } = input
  const doc = await PDFDocument.load(input.original, { ignoreEncryption: true, updateMetadata: false })
  const pageCount = doc.getPageCount()
  const plain = () => Array.from({ length: pageCount }, (_unused, index) => ({ page: index + 1, side: false }))
  const addsBlankPages = Boolean(input.blankSidePages && snapshot?.pages.some((box) => box.side))
  const pictures = (input.pictures ?? []).filter((picture) => picture.page >= 1 && picture.page <= pageCount && picture.width > 0 && picture.aspect > 0)
  const nothingToAdd = !marks.length && !hasInk(snapshot) && !addsBlankPages && !pictures.length
  if (doc.isEncrypted) {
    // pdf-lib cannot decrypt: drawing into an encrypted file would write unreadable pages. Without marks the file
    // goes out as it is (re-saving it would not keep it readable either); with marks say so instead.
    if (nothingToAdd) return { bytes: input.original.slice(), pages: plain() }
    throw new Error(ENCRYPTED_PDF_EXPORT_MESSAGE)
  }
  if (nothingToAdd) return { bytes: await doc.save(), pages: plain() }

  const embedded = new Map<PdfNotePicture, PDFImage | null>()
  for (const picture of pictures) {
    try {
      embedded.set(picture, picture.mime === 'image/jpeg' ? await doc.embedJpg(picture.bytes) : await doc.embedPng(picture.bytes))
    } catch {
      // A picture that cannot be read is left out; the export still runs.
      embedded.set(picture, null)
    }
  }
  /** The pictures of one page (or its side page); `toPage` maps fractions of the page as shown (0-1) to page space. */
  const drawPictures = (surface: PageSurface, number: number, side: boolean, ratio: number, toPage: (u: number, v: number) => [number, number], clip: string) => {
    for (const picture of pictures) {
      const image = embedded.get(picture)
      if (!image || picture.page !== number || Boolean(picture.side) !== side) continue
      const top = picture.y / ratio
      const height = (picture.width * picture.aspect) / ratio
      // The image's unit square (y up) onto its box on the page.
      const matrix = affineOf((s, t) => toPage(picture.x + s * picture.width, top + (1 - t) * height))
      surface.push(`q ${clip} W n`, `${affineText(matrix)} cm`, `/${surface.image(image)} Do`, 'Q')
    }
  }

  const fonts = new PdfFontBook(doc, input.loadFont, input.raster === undefined ? canvasGlyphRaster() : input.raster)
  const fieldFaces = new Set<FontFace>()
  const fieldTexts = (snapshot?.fields ?? []).map((field) => field.text.replace(/[*_`~#>\\[\]()]/gu, ''))
  for (const field of snapshot?.fields ?? []) {
    // A fitted box is plain text: every character as typed.
    if (field.form) fieldTexts.push(field.text)
    // Math is drawn as Unicode ("α ≤ β", italic letters): its characters choose the fonts too.
    const drawn = drawnFieldText(field.text)
    fieldTexts.push(drawn.text)
    for (const face of drawn.faces) if (face !== 'regular') fieldFaces.add(face)
    if (field.bold || /\*\*|^\s{0,3}#/mu.test(field.text)) fieldFaces.add('bold')
    if (/(^|[^*_])[*_][^*_\s]/u.test(field.text)) fieldFaces.add('italic')
  }
  if (fieldTexts.length) await fonts.prepare(fieldTexts, 'sans', fieldFaces)
  // Inline code and code blocks need the monospace font, or their text is left out.
  const monoTexts = (snapshot?.fields ?? []).filter((field) => field.text.includes('`') || field.form?.kind === 'comb').map((field) => field.text)
  if (monoTexts.length) await fonts.prepare(monoTexts, 'mono', new Set<FontFace>(['regular', ...fieldFaces]))
  const measure = (text: string, face: FontFace, mono: boolean, size: number) => fonts.width(text, mono ? 'mono' : 'sans', face, size)
  // Characters no bundled font has (CJK, emoji) are drawn with the system fonts, per laid-out run as drawField uses them.
  await fonts.prepareRaster((snapshot?.fields ?? []).filter((field) => field.form && field.form.kind !== 'check').flatMap((field) => (
    // One character per box is drawn one by one.
    (field.form?.kind === 'comb' ? Array.from(field.text) : [field.text]).map((text) => (
      { text, family: field.form?.kind === 'comb' ? 'mono' as const : 'sans' as const, face: field.bold ? 'bold' as const : 'regular' as const, color: field.color ?? '#20222b' }
    ))
  )))
  await fonts.prepareRaster((snapshot?.fields ?? []).filter((field) => !field.form).flatMap((field) => layoutMarkdown(field.text, Math.max(8, field.width - (0.8 * field.fontSize + 2)), field.fontSize, measure, { bold: field.bold, pictures: field.pictures })
    .lines.flatMap((line) => line.runs.map((run) => ({ text: run.text, family: run.mono ? 'mono' as const : 'sans' as const, face: run.face, color: field.color ?? '#20222b' })))))

  // Pictures inside the boxes, embedded once each.
  const boxPictures = new Map<SheetImage, PDFImage>()
  for (const picture of (snapshot?.fields ?? []).flatMap((field) => [...(field.pictures?.values() ?? [])])) {
    try {
      boxPictures.set(picture, picture.mime === 'image/jpeg' ? await doc.embedJpg(picture.bytes) : await doc.embedPng(picture.bytes))
    } catch {
      // A picture pdf-lib cannot read is left out; the rest still exports.
    }
  }

  const boxes = new Map<number, PdfNoteBox>()
  const sideBoxes = new Map<number, PdfNoteBox>()
  for (const box of snapshot?.pages ?? []) (box.side ? sideBoxes : boxes).set(box.page, box)
  const strokeBoxes = (snapshot?.strokes ?? []).map((stroke) => (
    snapshot ? strokeBox(stroke, snapshot.paperWidth, snapshot.paperHeight) : null
  ))
  const pages = doc.getPages()

  /** Ink and text boxes onto a surface, through `matrix` (paper px -> page space). */
  const drawMarks = (surface: PageSurface, box: PdfNoteBox, matrix: Affine, clip: string, pageNumber: number) => {
    if (!snapshot) return
    const out: string[] = []
    let any = false
    const slack = 8
    snapshot.strokes.forEach((stroke, index) => {
      const bounds = strokeBoxes[index]
      if (!bounds || bounds.x1 < box.left - slack || bounds.x0 > box.left + box.width + slack || bounds.y1 < box.top - slack || bounds.y0 > box.top + box.height + slack) return
      if (!emitStroke(out, surface, stroke, snapshot.paperWidth, snapshot.paperHeight, snapshot.smoothing)) emitStamp(out, surface, stroke, snapshot.paperWidth, snapshot.paperHeight)
      any = true
    })
    if (any) surface.push(`q ${clip} W n`, `${affineText(matrix)} cm`, ...out, 'Q')
    for (const field of snapshot.fields) {
      if (field.page !== pageNumber || Boolean(field.side) !== box.side) continue
      drawField(surface, field, matrix)
    }
  }

  /** A box fitted to a form field: the same layout as on screen (lib/pdfForm/fit.ts), drawn with the export's fonts. */
  const drawFormField = (surface: PageSurface, field: PdfNoteFieldMark, form: FormBoxPx, matrix: Affine) => {
    const [a, b, c, d, e, f] = matrix
    const toPage = (x: number, y: number): [number, number] => [a * x + c * y + e, b * x + d * y + f]
    const hex = field.color ?? '#20222b'
    const color = rgbOperands(parseInkColor(hex))
    const scale = Math.hypot(a, b)
    const face: FontFace = field.bold ? 'bold' : 'regular'
    const ops: string[] = []
    if (form.kind === 'check') {
      if (!field.text.trim()) return
      // A tick as a path: no font has to carry the glyph.
      const side = Math.min(form.width, form.height)
      const left = form.left + (form.width - side) / 2
      const top = form.top + (form.height - side) / 2
      const points = ([[0.2, 0.54], [0.42, 0.76], [0.8, 0.24]] as const).map(([u, v]) => toPage(left + u * side, top + v * side))
      ops.push(`q ${color} RG ${fmt3(Math.max(0.5, side * 0.11) * scale)} w 1 J 1 j ${points.map(([x, y], index) => `${fmt3(x)} ${fmt3(y)} ${index ? 'l' : 'm'}`).join(' ')} S Q`)
      surface.push(...ops)
      return
    }
    const formMeasure: FormMeasure = (text, size, mono) => fonts.width(text, mono ? 'mono' : 'sans', face, size)
    const laid = layoutFormBox(form, field.text, formMeasure)
    const family = laid.mono ? 'mono' as const : 'sans' as const
    const drawText = (text: string, x: number, baseline: number) => {
      let cursor = x
      for (const piece of fonts.encode(text, family, face, hex)) {
        const w = fonts.width(piece.text, family, face, laid.size)
        if (piece.raster) {
          const h = (piece.raster.ascent + piece.raster.descent) * laid.size
          const [ox, oy] = toPage(cursor, baseline + piece.raster.descent * laid.size)
          ops.push(`q ${fmt3(a * w)} ${fmt3(b * w)} ${fmt3(-c * h)} ${fmt3(-d * h)} ${fmt3(ox)} ${fmt3(oy)} cm /${surface.image(piece.raster.image)} Do Q`)
        } else {
          const [px, py] = toPage(cursor, baseline)
          ops.push(`BT ${color} rg /${surface.font(piece.entry.font)} ${fmt3(laid.size)} Tf ${fmt3(a)} ${fmt3(b)} ${fmt3(-c)} ${fmt3(-d)} ${fmt3(px)} ${fmt3(py)} Tm ${piece.hex} Tj ET`)
        }
        cursor += w
      }
    }
    for (const line of laid.lines) {
      if (line.chars) for (const item of line.chars) { if (item.char.trim()) drawText(item.char, item.x, line.baseline) }
      else if (line.text) drawText(line.text, line.x, line.baseline)
    }
    surface.push(...ops)
  }

  const drawField = (surface: PageSurface, field: PdfNoteFieldMark, matrix: Affine) => {
    if (field.form) { drawFormField(surface, field, field.form, matrix); return }
    const padX = 0.4 * field.fontSize + 1
    const padY = 0.22 * field.fontSize + 1
    const laid = layoutMarkdown(field.text, Math.max(8, field.width - padX * 2), field.fontSize, measure, { bold: field.bold, pictures: field.pictures })
    const [a, b, c, d, e, f] = matrix
    const toPage = (x: number, y: number): [number, number] => [a * x + c * y + e, b * x + d * y + f]
    const color = rgbOperands(parseInkColor(field.color ?? '#20222b'))
    const scale = Math.hypot(a, b)
    const ops: string[] = []
    for (const line of laid.lines) {
      if (line.picture) {
        const image = boxPictures.get(field.pictures?.get(line.picture.source) as SheetImage)
        const { width: w, height: h } = line.picture
        const [ox, oy] = toPage(field.left + padX, field.top + padY + line.top + h)
        if (image) ops.push(`q ${fmt3(a * w)} ${fmt3(b * w)} ${fmt3(-c * h)} ${fmt3(-d * h)} ${fmt3(ox)} ${fmt3(oy)} cm /${surface.image(image)} Do Q`)
        continue
      }
      const baseline = field.top + padY + line.top + line.height * 0.5 + line.size * 0.32
      if (line.rule) {
        const y = field.top + padY + line.top + line.height / 2
        const [x0, y0] = toPage(field.left + padX, y)
        const [x1, y1] = toPage(field.left + field.width - padX, y)
        ops.push(`q 0.6 0.6 0.62 RG ${fmt3(0.6 * scale)} w ${fmt3(x0)} ${fmt3(y0)} m ${fmt3(x1)} ${fmt3(y1)} l S Q`)
        continue
      }
      for (const shape of line.shapes ?? []) ops.push(shapeOps(shape, (x, y) => toPage(field.left + padX + x, field.top + padY + y), scale))
      for (const run of line.runs) {
        if (!run.text) continue
        let cursor = field.left + padX + run.x
        const runBaseline = baseline - (run.rise ?? 0)
        // Highlight under the text; underline and strike-through over it (sheet px, turned with the page).
        const band = (from: number, to: number) => [toPage(cursor, from), toPage(cursor + run.width, from), toPage(cursor + run.width, to), toPage(cursor, to)]
        if (run.highlight) ops.push(`q /${surface.gs(1, 'Multiply')} gs ${rgbOperands(HIGHLIGHT_RGB)} rg ${band(baseline + line.size * 0.24, baseline - line.size * 0.88).map(([x, y], index) => `${fmt3(x)} ${fmt3(y)} ${index ? 'l' : 'm'}`).join(' ')} h f Q`)
        for (const [on, offset] of [[run.underline, -0.12], [run.strike, 0.3]] as const) {
          if (!on) continue
          const [[x0, y0], [x1, y1]] = band(runBaseline - run.size * offset, runBaseline - run.size * offset)
          ops.push(`q ${color} RG ${fmt3(Math.max(0.4, run.size * 0.06) * scale)} w ${fmt3(x0)} ${fmt3(y0)} m ${fmt3(x1)} ${fmt3(y1)} l S Q`)
        }
        for (const piece of fonts.encode(run.text, run.mono ? 'mono' : 'sans', run.face, field.color ?? '#20222b')) {
          if (piece.raster) {
            const w = fonts.width(piece.text, run.mono ? 'mono' : 'sans', run.face, run.size)
            const h = (piece.raster.ascent + piece.raster.descent) * run.size
            const [ox, oy] = toPage(cursor, runBaseline + piece.raster.descent * run.size)
            ops.push(`q ${fmt3(a * w)} ${fmt3(b * w)} ${fmt3(-c * h)} ${fmt3(-d * h)} ${fmt3(ox)} ${fmt3(oy)} cm /${surface.image(piece.raster.image)} Do Q`)
            cursor += w
            continue
          }
          const [px, py] = toPage(cursor, runBaseline)
          ops.push(`BT ${color} rg /${surface.font(piece.entry.font)} ${fmt3(run.size)} Tf ${fmt3(a)} ${fmt3(b)} ${fmt3(-c)} ${fmt3(-d)} ${fmt3(px)} ${fmt3(py)} Tm ${piece.hex} Tj ET`)
          cursor += fonts.width(piece.text, run.mono ? 'mono' : 'sans', run.face, run.size)
        }
      }
    }
    surface.push(...ops)
  }

  // Side pages go in after their PDF page, last first so indexes stay put.
  const sideOrder = [...sideBoxes.keys()].filter((number) => number >= 1 && number <= pageCount).sort((x, y) => y - x)

  for (let index = 0; index < pageCount; index += 1) {
    const number = index + 1
    const page = pages[index]
    const crop = page.getCropBox()
    const surface = new PageSurface(doc, page)
    const box = boxes.get(number)
    // The ink is placed in the frame the viewer shows: the page's own /Rotate plus the viewer's turn.
    const quarter = (((Math.round(((box?.rotation ?? 0) + ownRotation(page, input.frame)) / 90) % 4) + 4) % 4) * 90

    // Text marks first: they sit under the ink.
    const pageMarks = marks.filter((mark) => mark.page === number)
    if (pageMarks.length && input.pageText) {
      let items: PdfTextItem[] = []
      try {
        items = await input.pageText(number)
      } catch {
        items = []
      }
      let tones: PdfPageTones | null = null
      if (pageMarks.some((mark) => mark.kind !== 'underline')) {
        try {
          tones = await input.pageTones?.(number) ?? null
        } catch {
          tones = null
        }
      }
      for (const piece of pdfMarkPieces(items, pageMarks)) {
        const item = items[piece.item]
        if (!item?.str.trim()) continue
        const [ta, tb, tc, td, te, tf] = item.transform
        const xl = Math.hypot(ta, tb) || 1
        const yl = Math.hypot(tc, td) || 1
        const height = item.height > 0 ? item.height : yl
        const ux = [ta / xl, tb / xl]
        const uy = [tc / yl, td / yl]
        const point = (along: number, up: number): [number, number] => [te + ux[0] * along + uy[0] * up, tf + ux[1] * along + uy[1] * up]
        const corner = (along: number, up: number) => point(along, up).map(fmt3).join(' ')
        const left = item.width * piece.start
        const right = item.width * piece.end
        const tint = piece.color ? parseInkColor(piece.color) : null
        if (piece.kind === 'underline') {
          const line = tint ? tint.map((value) => value * 0.7) as [number, number, number] : MARK_LINE
          surface.push(`q ${rgbOperands(line)} RG ${fmt3(Math.max(0.6, height * 0.07))} w ${corner(left, -height * 0.14)} m ${corner(right, -height * 0.14)} l S Q`)
        } else {
          const look = pdfMarkLook(tones, [point(left, -height * 0.22), point(right, -height * 0.22), point(right, height * 0.95), point(left, height * 0.95)]
            .map(([x, y]) => [(x - crop.x) / crop.width, 1 - (y - crop.y) / crop.height] as const) as unknown as PdfMarkCorners)
          surface.push(`q /${surface.gs(look.alpha, look.blend === 'screen' ? 'Screen' : 'Multiply')} gs ${rgbOperands(tint ?? parseInkColor(PDF_MARK_DEFAULT_FILL))} rg ${corner(left, -height * 0.22)} m ${corner(right, -height * 0.22)} l ${corner(right, height * 0.95)} l ${corner(left, height * 0.95)} l h f Q`)
        }
      }
    }

    if (pictures.some((picture) => picture.page === number && !picture.side)) {
      const ratio = quarter % 180 === 90 ? crop.width / crop.height : crop.height / crop.width
      const toPage = (u: number, v: number): [number, number] => {
        const [u0, v0] = unrotatePagePoint(u, v, quarter)
        return [crop.x + u0 * crop.width, crop.y + crop.height - v0 * crop.height]
      }
      drawPictures(surface, number, false, ratio, toPage, `${fmt3(crop.x)} ${fmt3(crop.y)} ${fmt3(crop.width)} ${fmt3(crop.height)} re`)
    }

    if (box && snapshot) {
      const map = (x: number, y: number): [number, number] => {
        const [u0, v0] = unrotatePagePoint((x - box.left) / box.width, (y - box.top) / box.height, quarter)
        return [crop.x + u0 * crop.width, crop.y + crop.height - v0 * crop.height]
      }
      const clip = `${fmt3(crop.x)} ${fmt3(crop.y)} ${fmt3(crop.width)} ${fmt3(crop.height)} re`
      drawMarks(surface, box, affineOf(map), clip, number)
    }
    await surface.finish({ wrapExisting: true })
  }

  const added = new Set<number>()
  if (snapshot) {
    for (const number of sideOrder) {
      const box = sideBoxes.get(number)!
      const source = pages[number - 1]
      const crop = source.getCropBox()
      const quarter = (((Math.round(((boxes.get(number)?.rotation ?? box.rotation) + ownRotation(source, input.frame)) / 90) % 4) + 4) % 4)
      const width = quarter % 2 === 1 ? crop.height : crop.width
      const height = quarter % 2 === 1 ? crop.width : crop.height
      const hasMarks = snapshot.strokes.some((_stroke, index) => {
        const bounds = strokeBoxes[index]
        return bounds && bounds.x1 >= box.left && bounds.x0 <= box.left + box.width && bounds.y1 >= box.top && bounds.y0 <= box.top + box.height
      })
      const hasFields = snapshot.fields.some((field) => field.side && field.page === number)
      const hasPictures = pictures.some((picture) => picture.side && picture.page === number)
      if (!hasMarks && !hasFields && !hasPictures && !input.blankSidePages) continue
      added.add(number)
      const page = doc.insertPage(number, [width, height])
      const surface = new PageSurface(doc, page)
      const k = width / box.width
      const matrix: Affine = [k, 0, 0, -k, -box.left * k, height + box.top * k]
      if (input.paperBackground && snapshot.paperStyle) {
        surface.push('q', `${fmt3(k)} 0 0 ${fmt3(-k)} 0 ${fmt3(height)} cm`, ...paperOps(surface, snapshot.paperStyle, snapshot.squareMm ?? 0, box.width, 0, box.height), 'Q')
      }
      drawPictures(surface, number, true, height / width, (u, v) => [u * width, height - v * height], `0 0 ${fmt3(width)} ${fmt3(height)} re`)
      drawMarks(surface, box, matrix, `0 0 ${fmt3(width)} ${fmt3(height)} re`, number)
      await surface.finish()
    }
  }

  if (input.title && !doc.getTitle()) doc.setTitle(input.title)
  const order: AnnotatedPdfResult['pages'] = []
  for (let number = 1; number <= pageCount; number += 1) {
    order.push({ page: number, side: false })
    if (added.has(number)) order.push({ page: number, side: true })
  }
  return { bytes: await doc.save({ useObjectStreams: true }), pages: order }
}

export const ENCRYPTED_PDF_EXPORT_MESSAGE = 'Passwortgeschützte PDFs lassen sich nur ohne Anmerkungen exportieren.'

/** The page's own /Rotate in degrees (0, 90, 180 or 270). */
const ownRotation = (page: { getRotation: () => { angle: number } }, frame: 'legacy' | 'page' = 'page') => {
  if (frame === 'legacy') return 0
  const angle = page.getRotation().angle
  return Number.isFinite(angle) ? Math.round(angle / 90) * 90 : 0
}

const emitStamp = (out: string[], surface: PageSurface, stroke: ExportInkStroke, width: number, height: number) => {
  const paths = stroke.symbolPaths
  const first = stroke.points[0]
  if (!paths?.length || !first) return
  const opacity = stroke.purpose === 'art' ? Math.max(0.08, Math.min(1, stroke.opacity ?? 1)) : 1
  const factor = stroke.baseWidth / 24
  const angle = ((stroke.symbolRotation ?? 0) * Math.PI) / 180
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  out.push(
    `q ${opacity < 0.999 ? `/${surface.gs(opacity)} gs ` : ''}${rgbOperands(parseInkColor(stroke.color))} RG 1 J 1 j`,
    `1 0 0 1 ${fmt(first.x * width)} ${fmt(first.y * height)} cm`,
    `${fmt3(cos)} ${fmt3(sin)} ${fmt3(-sin)} ${fmt3(cos)} 0 0 cm`,
    `${fmt3(factor)} 0 0 ${fmt3(factor)} 0 0 cm`,
    '1 0 0 1 -12 -12 cm',
    `${fmt3(symbolStampLineWidth(stroke))} w`,
  )
  for (const path of paths) out.push(svgPathOperators(path), 'S')
  out.push('Q')
}
