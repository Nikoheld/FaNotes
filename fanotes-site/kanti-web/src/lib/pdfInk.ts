// Where the FaNotes desktop showed each PDF page when its ink was drawn. A straight port of
// android/core/src/main/kotlin/ch/fasrv/fanotes/ink/PdfInkLayout.kt (desktop part): keep both in step.

/** One PDF page in the ink document's coordinate space (sheet px): `left`/`top` and size are ink units. */
export interface PdfInkPage { index: number; left: number; top: number; width: number; height: number }

/** The desktop PDF sheet (`.unified-paper.is-pdf-note`): padding above and below the page column. */
export const DESKTOP_PDF_PAPER_TOP = 18
export const DESKTOP_PDF_PAPER_BOTTOM = 36
/** Gap between two pages. */
export const PDF_PAGE_GAP = 16
/** Each `.pdf-note-page` has a 1 px border inside its box; the page itself is drawn inside it. */
export const DESKTOP_PDF_PAGE_BORDER = 1
/** The desktop column is `min(900px, contentWidth)`; contentWidth is 560-1200 in steps of 20 and 820 by default. */
export const DESKTOP_PDF_COLUMN_DEFAULT = 820
const COLUMN_MAX = 900
const COLUMN_MIN = 560
const COLUMN_STEP = 20
const COLUMN_TOLERANCE = 1.5

const finitePositive = (value: number) => Number.isFinite(value) && value > 0
// Kotlin's roundToInt rounds half up; Math.round does the same for the positive and negative halves we care about.
const roundHalfUp = (value: number) => Math.floor(value + 0.5)

/**
 * The width of the desktop's page column when the ink was saved. The sheet is exactly as tall as its pages when no
 * write room was added below them, so the height gives the column back; it counts only when it lands on a width the
 * desktop setting can produce. Otherwise the default column, never wider than the sheet.
 */
export const desktopPdfColumnWidth = (sourceWidth: number, sourceHeight: number, heightOverWidth: number[]): number => {
  const paper = finitePositive(sourceWidth) ? sourceWidth : DESKTOP_PDF_COLUMN_DEFAULT
  const fallback = Math.min(DESKTOP_PDF_COLUMN_DEFAULT, paper)
  const ratios = heightOverWidth.reduce((sum, ratio) => sum + Math.max(ratio, 0.1), 0)
  if (!(ratios > 0) || !Number.isFinite(sourceHeight)) return fallback
  const solved = (sourceHeight - DESKTOP_PDF_PAPER_TOP - DESKTOP_PDF_PAPER_BOTTOM - PDF_PAGE_GAP * (heightOverWidth.length - 1)) / ratios
  const step = roundHalfUp((solved - COLUMN_MIN) / COLUMN_STEP)
  const candidate = COLUMN_MIN + step * COLUMN_STEP
  const valid = candidate >= COLUMN_MIN && candidate <= COLUMN_MAX && candidate <= paper + 0.5
  return valid && Math.abs(solved - candidate) <= COLUMN_TOLERANCE ? candidate : fallback
}

/**
 * `ink.pdfLayout` (additive): the column, top padding, gap and page border a writer laid the pages out with, the
 * column centred in `sourceWidth`. The desktop writes it on every PDF-note save (fanotes/src/lib/pdfInkSheet.ts).
 * Readers prefer it to guessing the column from the sheet height.
 */
export interface PdfInkLayoutPin { column: number; top: number; gap: number; border: number }

export const readPdfInkLayoutPin = (value: unknown): PdfInkLayoutPin | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const column = record.column
  if (typeof column !== 'number' || !Number.isFinite(column) || column < 100 || column > 4000) return null
  const part = (key: string, fallback: number): number | null => {
    if (!(key in record)) return fallback
    const raw = record[key]
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 400 ? raw : null
  }
  const top = part('top', DESKTOP_PDF_PAPER_TOP)
  const gap = part('gap', PDF_PAGE_GAP)
  const border = part('border', DESKTOP_PDF_PAGE_BORDER)
  if (top === null || gap === null || border === null || border * 2 >= column) return null
  return { column, top, gap, border }
}

/**
 * Desktop ink is stored in sheet pixels: `sourceWidth` and `sourceHeight` are the sheet's size, the page column is
 * centred in it, starts DESKTOP_PDF_PAPER_TOP below its top edge, and the pages follow each other PDF_PAGE_GAP apart.
 * An explicit layout (`pin`) wins over the column guessed from the sheet height.
 */
export const desktopPdfInkPages = (sourceWidth: number, sourceHeight: number, heightOverWidth: number[], pin: PdfInkLayoutPin | null = null): PdfInkPage[] => {
  if (!heightOverWidth.length) return []
  const column = pin ? pin.column : desktopPdfColumnWidth(sourceWidth, sourceHeight, heightOverWidth)
  const border = pin ? pin.border : DESKTOP_PDF_PAGE_BORDER
  const gap = pin ? pin.gap : PDF_PAGE_GAP
  const paper = finitePositive(sourceWidth) ? sourceWidth : column
  const left = Math.max((paper - column) / 2, 0)
  const inner = Math.max(column - 2 * border, 1)
  let top = pin ? pin.top : DESKTOP_PDF_PAPER_TOP
  return heightOverWidth.map((ratio, index) => {
    const height = column * Math.max(ratio, 0.1)
    const page: PdfInkPage = { index, left: left + border, top: top + border, width: inner, height: Math.max(height - 2 * border, 1) }
    top += height + gap
    return page
  })
}

// ---- the note's frame (desktop fanotes/src/lib/pdfFrame.ts; Kotlin ink/PdfInkFrame.kt) ---------------------------

/**
 * 'legacy': the page is drawn without its own /Rotate (marker 1, or no marker on a note that already holds ink, text
 * boxes or annotations); 'page': drawn with it (marker 2, or a blank note). They differ only for turned pages.
 */
export type PdfInkFrame = 'legacy' | 'page'

type Json = Record<string, unknown>
const isRecord = (value: unknown): value is Json => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** Desktop `inkHasMarks`: packed or loose points, figures, or marks in sections. */
export const inkHasMarks = (value: unknown, depth = 0): boolean => {
  if (!value || depth > 24) return false
  if (Array.isArray(value)) return value.some((item) => inkHasMarks(item, depth + 1))
  if (!isRecord(value)) return false
  if (typeof value.famdPts === 'string' && value.famdPts.length > 0) return true
  if (Array.isArray(value.points) && value.points.length > 0) return true
  if (Array.isArray(value.figurePaths) && value.figurePaths.length > 0) return true
  if (Array.isArray(value.strokes) && value.strokes.some((stroke) => inkHasMarks(stroke, depth + 1))) return true
  return inkHasMarks(value.ink, depth + 1) || inkHasMarks(value.hidden, depth + 1) || inkHasMarks(value.sections, depth + 1)
}

/** Desktop `noteHoldsPlacedContent`: ink marks, a text box with text, or an annotation with content. */
export const payloadHoldsPlacedContent = (payload: Json | null | undefined): boolean => {
  if (!payload) return false
  if (inkHasMarks(payload.ink)) return true
  const fields = Array.isArray(payload.textFields) ? payload.textFields : []
  if (fields.some((field) => isRecord(field) && typeof field.text === 'string' && field.text.trim().length > 0)) return true
  const annotations = Array.isArray(payload.annotations) ? payload.annotations : []
  return annotations.some((item) => isRecord(item) && (item.kind !== 'terms' || (Array.isArray(item.list) && item.list.length > 0)))
}

export const pdfFrameMarker = (payload: Json | null | undefined): 1 | 2 | null => (payload?.pdfFrame === 1 || payload?.pdfFrame === 2 ? payload.pdfFrame : null)

export const resolvePdfInkFrame = (payload: Json | null | undefined): PdfInkFrame => {
  const marker = pdfFrameMarker(payload)
  if (marker) return marker === 1 ? 'legacy' : 'page'
  return payloadHoldsPlacedContent(payload) ? 'legacy' : 'page'
}

/** A PDF page as pdf.js reports it: its unrotated size in points and its own /Rotate. */
export interface PdfPageGeometry { width: number; height: number; rotate: number }

const quarterTurn = (degrees: number) => ((Math.round((Number.isFinite(degrees) ? degrees : 0) / 90) % 4) + 4) % 4 * 90
const ratioOf = (width: number, height: number) => (finitePositive(width) && finitePositive(height) ? height / width : 1.414)
const turnedQuarter = (page: PdfPageGeometry) => quarterTurn(page.rotate) % 180 !== 0

/** Height over width of the page as it prints (its /Rotate applied), the size Android's PdfRenderer reports. */
export const renderedAspect = (page: PdfPageGeometry) => (turnedQuarter(page) ? ratioOf(page.height, page.width) : ratioOf(page.width, page.height))

/** Height over width of every page as the note's frame shows it. */
export const pdfFrameAspects = (pages: PdfPageGeometry[], frame: PdfInkFrame): number[] => pages.map((page) => (
  frame === 'legacy' ? ratioOf(page.width, page.height) : renderedAspect(page)
))

/** Rotation to hand to pdf.js `getViewport` so the page shows as the frame does (no viewer turn on the web). */
export const pdfFrameViewRotation = (page: { rotate?: number }, frame: PdfInkFrame) => (frame === 'legacy' ? 0 : quarterTurn(page.rotate ?? 0))

// ---- the old tablet frame ------------------------------------------------------------------------------------------

const TABLET_WIDTH = 900
const TABLET_PAGE_CAP = 40
const TABLET_GROW_STEP = 144
const TABLET_MOVE_KEY = 'androidPdfFrameMove'

const tabletStack = (aspects: number[]) => {
  const ratios = aspects.slice(0, TABLET_PAGE_CAP)
  let top = 0
  const boxes = ratios.map((ratio, index) => {
    const height = TABLET_WIDTH * Math.max(ratio, 0.1)
    const box = { index, top, height }
    top += height + (index === ratios.length - 1 ? 0 : PDF_PAGE_GAP)
    return box
  })
  return { boxes, stack: boxes.length ? boxes[boxes.length - 1].top + boxes[boxes.length - 1].height : 0 }
}

const hasStrokes = (ink: Json) => Array.isArray(ink.strokes) && ink.strokes.length > 0

/**
 * Ink an older FaNotes tablet build wrote in its own frame: exactly 900 wide and as tall as the 900-wide stack of the
 * first 40 pages (as PdfRenderer measured them, /Rotate applied), plus whole 144 px steps a write near the top added.
 * The desktop's sheet carries 54 px of padding and whole pixels, so it never matches. Notes the tablet has since moved
 * carry `androidPdfFrameMove`. Kotlin: `isLegacyTabletPdfInk`.
 */
export const isLegacyTabletPdfInk = (ink: Json, renderedAspects: number[]): boolean => {
  if (!hasStrokes(ink) || !renderedAspects.length) return false
  if (TABLET_MOVE_KEY in ink || readPdfInkLayoutPin(ink.pdfLayout)) return false
  if (Math.abs(Number(ink.sourceWidth) - TABLET_WIDTH) > 0.01) return false
  const { stack } = tabletStack(renderedAspects)
  if (!(stack > 0)) return false
  const steps = (Number(ink.sourceHeight) - stack) / TABLET_GROW_STEP
  const whole = Math.round(steps)
  return whole >= 0 && Math.abs(steps - whole) * TABLET_GROW_STEP <= 0.05
}

/** The old tablet layout: pages 900 wide from the top-left corner, the sheet height stretched over the stack. */
export const legacyTabletPdfInkPages = (sourceHeight: number, renderedAspects: number[], strokes = true): PdfInkPage[] => {
  const { boxes, stack } = tabletStack(renderedAspects)
  const scale = strokes && stack > 0 ? sourceHeight / stack : 1
  return boxes.map((box) => ({ index: box.index, left: 0, top: box.top * scale, width: TABLET_WIDTH, height: box.height * scale }))
}

export interface PdfNoteInkLayout { frame: PdfInkFrame; layout: 'desktop' | 'legacy-tablet'; column: number; boxes: PdfInkPage[] }

/** Where every page of a PDF note sits in its ink's sheet, and how the pages must be drawn. */
export const pdfNoteInkLayout = (payload: Json | null | undefined, pages: PdfPageGeometry[]): PdfNoteInkLayout => {
  const frame = resolvePdfInkFrame(payload)
  const ink = isRecord(payload?.ink) ? payload.ink : {}
  const sourceWidth = Number(ink.sourceWidth)
  const sourceHeight = Number(ink.sourceHeight)
  const rendered = pages.map(renderedAspect)
  if (isLegacyTabletPdfInk(ink, rendered)) {
    return { frame, layout: 'legacy-tablet', column: TABLET_WIDTH, boxes: legacyTabletPdfInkPages(sourceHeight, rendered) }
  }
  const aspects = pdfFrameAspects(pages, frame)
  const pin = readPdfInkLayoutPin(ink.pdfLayout)
  const column = pin ? pin.column : desktopPdfColumnWidth(sourceWidth, sourceHeight, aspects)
  return { frame, layout: 'desktop', column, boxes: desktopPdfInkPages(sourceWidth, sourceHeight, aspects, pin) }
}
