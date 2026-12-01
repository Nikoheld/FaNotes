/**
 * Where the PDF pages sit on the ink board of a PDF note, and how ink follows them when that changes.
 *
 * The board stores ink in sheet pixels (0–1 of the sheet). The sheet is as wide as the editor area (at least the
 * saved `sourceWidth`), and the page column (min(900 px, content width)) is centred in it, 18 px below its top, the
 * pages 16 px apart, each with a 1 px border. So the pages move inside the sheet when the window gets wider (the
 * column re-centres) and grow or shrink with the content-width setting, while the ink would keep its sheet pixel.
 * This module describes the page layout as a {@link PdfSheetFrame} and maps sheet pixels from one frame to another
 * so every mark keeps its spot on its page.
 *
 * The board records the frame it saved with as `ink.pdfLayout` ({column, top, gap, border}; see pdfInkLayout.ts,
 * read the same way by Android and the web). A file without it gets the column guessed the way the other clients
 * guess it, from the sheet height. `left` is an extra, in-memory key: the side-page board (pdfSidePages.ts) hands
 * the board a document whose column is not centred in the sheet; files never carry it.
 */
import { DESKTOP_PDF_INK_LAYOUT_DEFAULTS, readPdfInkLayout, type PdfInkLayout } from './pdfInkLayout'

/** The page layout ink is placed against, in sheet layout px (camera zoom does not change it). */
export type PdfSheetFrame = {
  /** Left edge of the PDF page boxes (outer edge, border included). */
  left: number
  /** Width of a page box (border included): the page column. */
  column: number
  /** Top of the first page box. */
  top: number
  /** Gap between two page boxes. */
  gap: number
  /** Page border; the page itself is drawn inside it. */
  border: number
  /** Left edge of the blank side pages ("Leere Seiten daneben"), when they are shown. */
  sideLeft: number | null
}

/** `ink.pdfLayout` as this board writes it; `left` only while the column is not centred (side-page board). */
export type PdfSheetLayoutRecord = PdfInkLayout & { left?: number }

const DESKTOP_PDF_PAPER_BOTTOM = 36
const COLUMN_MIN = 560
const COLUMN_MAX = 900
const COLUMN_STEP = 20
const COLUMN_TOLERANCE = 1.5
/** Below this every part of two frames counts as the same (sub-pixel layout noise). */
const SAME_FRAME_PX = 0.25

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const round3 = (value: number) => Math.round(value * 1000) / 1000

/** The explicit column left of an in-memory side-board document (`pdfLayout.left`), else null. */
export const readPdfSheetLeft = (ink: unknown): number | null => {
  if (!ink || typeof ink !== 'object' || Array.isArray(ink)) return null
  const layout = (ink as Record<string, unknown>).pdfLayout
  if (!layout || typeof layout !== 'object' || Array.isArray(layout)) return null
  const left = (layout as Record<string, unknown>).left
  return finite(left) && left >= 0 && left <= 20_000 ? left : null
}

/**
 * The column a file without `pdfLayout` was written with. The sheet is exactly as tall as its pages when nothing was
 * written below them, so the height gives the column back when it lands on a width the content-width setting can
 * produce (the rule Android and the web use). Otherwise the column shown now: the board's old behaviour, which kept
 * the ink's scale.
 */
export const guessPdfSheetColumn = (sourceWidth: number, sourceHeight: number, ratios: readonly number[], fallback: number): number => {
  const sum = ratios.reduce((total, ratio) => total + Math.max(ratio, 0.1), 0)
  if (!(sum > 0) || !finite(sourceHeight) || !finite(sourceWidth)) return fallback
  const { top, gap } = DESKTOP_PDF_INK_LAYOUT_DEFAULTS
  const solved = (sourceHeight - top - DESKTOP_PDF_PAPER_BOTTOM - gap * (ratios.length - 1)) / sum
  const candidate = COLUMN_MIN + Math.floor((solved - COLUMN_MIN) / COLUMN_STEP + 0.5) * COLUMN_STEP
  const valid = candidate >= COLUMN_MIN && candidate <= COLUMN_MAX && candidate <= sourceWidth + 0.5
  return valid && Math.abs(solved - candidate) <= COLUMN_TOLERANCE ? candidate : fallback
}

/**
 * The frame ink was saved in: the recorded `pdfLayout` (or the guessed column with the desktop's padding) with the
 * column centred in the saved sheet width. `current` is the frame shown now and `ratios` the page heights over the
 * column width shown now (the same PDF, so the same ratios).
 */
export const savedPdfSheetFrame = (input: {
  sourceWidth: number
  sourceHeight: number
  ink: unknown
  current: PdfSheetFrame
  ratios: readonly number[]
}): PdfSheetFrame => {
  const { current } = input
  const pin = readPdfInkLayout(input.ink)
  const width = finite(input.sourceWidth) && input.sourceWidth > 0 ? input.sourceWidth : current.left * 2 + current.column
  const column = pin ? pin.column : guessPdfSheetColumn(width, input.sourceHeight, input.ratios, current.column)
  const left = readPdfSheetLeft(input.ink) ?? Math.max(0, (width - column) / 2)
  const gap = pin ? pin.gap : DESKTOP_PDF_INK_LAYOUT_DEFAULTS.gap
  return {
    left,
    column,
    top: pin ? pin.top : DESKTOP_PDF_INK_LAYOUT_DEFAULTS.top,
    gap,
    border: pin ? pin.border : DESKTOP_PDF_INK_LAYOUT_DEFAULTS.border,
    sideLeft: current.sideLeft === null ? null : left + column + (current.sideLeft - current.left - current.column),
  }
}

export const samePdfSheetFrame = (a: PdfSheetFrame, b: PdfSheetFrame) => (
  Math.abs(a.left - b.left) < SAME_FRAME_PX
  && Math.abs(a.column - b.column) < SAME_FRAME_PX
  && Math.abs(a.top - b.top) < SAME_FRAME_PX
  && Math.abs(a.gap - b.gap) < SAME_FRAME_PX
  && Math.abs(a.border - b.border) < SAME_FRAME_PX
  && (a.sideLeft === null) === (b.sideLeft === null)
  && (a.sideLeft === null || b.sideLeft === null || Math.abs(a.sideLeft - b.sideLeft) < SAME_FRAME_PX)
)

/** How much a page (inside its border) grows from one frame to the other; stroke widths follow it. */
export const pdfSheetScale = (from: PdfSheetFrame, to: PdfSheetFrame) => (
  Math.max(1, to.column - 2 * to.border) / Math.max(1, from.column - 2 * from.border)
)

/** Page tops of a frame; both frames of a mapping use the same ratios, so pages shown with a stand-in ratio cancel out. */
const pageTops = (frame: PdfSheetFrame, ratios: readonly number[]) => {
  const tops: number[] = []
  let top = frame.top
  for (const ratio of ratios) {
    tops.push(top)
    top += frame.column * Math.max(ratio, 0.1) + frame.gap
  }
  return tops
}

export type PdfSheetMap = (x: number, y: number) => [number, number]

/**
 * Sheet px in `from` to sheet px in `to`. A point belongs to the page row it lies in (a gap splits in the middle;
 * above the first page counts to the first, below the last to the last) and to the PDF or the side column (split in
 * the middle of the gap between them); it keeps its place as a fraction of that page inside its border (the 0–1
 * page spot Android and the web read). With the same column this is a plain shift.
 */
export const pdfSheetMap = (from: PdfSheetFrame, to: PdfSheetFrame, ratios: readonly number[]): PdfSheetMap => {
  const scale = pdfSheetScale(from, to)
  const rows = ratios.length ? ratios : [1]
  const fromTops = pageTops(from, rows)
  const toTops = pageTops(to, rows)
  const fromBottoms = fromTops.map((top, index) => top + from.column * Math.max(rows[index], 0.1))
  // Inside its border a page keeps its fractions: the height of a page scales a hair apart from its width.
  const rowScales = rows.map((ratio) => (
    Math.max(1, to.column * Math.max(ratio, 0.1) - 2 * to.border) / Math.max(1, from.column * Math.max(ratio, 0.1) - 2 * from.border)
  ))
  const sideFrom = from.sideLeft !== null && to.sideLeft !== null ? (from.left + from.column + from.sideLeft) / 2 : Infinity
  return (x, y) => {
    let row = 0
    for (let index = 1; index < fromTops.length; index += 1) {
      if (y >= (fromBottoms[index - 1] + fromTops[index]) / 2) row = index
      else break
    }
    const onSide = x >= sideFrom
    const fromLeft = onSide ? from.sideLeft! : from.left
    const toLeft = onSide ? to.sideLeft! : to.left
    return [
      toLeft + to.border + (x - fromLeft - from.border) * scale,
      toTops[row] + to.border + (y - fromTops[row] - from.border) * rowScales[row],
    ]
  }
}

/** `ink.pdfLayout` for ink placed in `frame` on a sheet `sheetWidth` px wide. */
export const pdfSheetLayoutRecord = (frame: PdfSheetFrame, sheetWidth: number): PdfSheetLayoutRecord => {
  const record: PdfSheetLayoutRecord = {
    column: round3(frame.column),
    top: round3(frame.top),
    gap: round3(frame.gap),
    border: round3(frame.border),
  }
  // Whole-pixel sheet sizes put a centred column up to half a pixel off centre; that is still centred.
  if (Math.abs(frame.left - (sheetWidth - frame.column) / 2) > 1) record.left = round3(frame.left)
  return record
}

/** The `pdfLayout` a loaded page carries, cleaned (null when it has none or it is out of range). */
export const pdfSheetLayoutOf = (ink: unknown): PdfSheetLayoutRecord | null => {
  const pin = readPdfInkLayout(ink)
  if (!pin) return null
  const left = readPdfSheetLeft(ink)
  return left === null ? { ...pin } : { ...pin, left }
}

/** Undoes the rounding noise of dividing client px by the camera zoom (819.985 for an 820 px column). */
const snap = (value: number) => (Math.abs(value - Math.round(value)) < 0.05 ? Math.round(value) : value)

/** Sheet layout px of an element's box inside `paper` (`zoom`: client px per layout px). */
const boxIn = (node: Element, paperRect: DOMRect, zoom: number) => {
  const rect = node.getBoundingClientRect()
  return {
    left: snap((rect.left - paperRect.left) / zoom),
    top: snap((rect.top - paperRect.top) / zoom),
    width: snap(rect.width / zoom),
    height: snap(rect.height / zoom),
  }
}

export type MeasuredPdfSheet = {
  frame: PdfSheetFrame
  /** Height over column width of every page as laid out now; read on demand (one box per page). */
  ratios: () => number[]
}

/**
 * The frame the sheet shows now, read from its first `[data-pdf-page]` boxes (cheap enough for every paint). Null
 * while the pages are not laid out (no page yet, a zero-size box, a sheet not in the document).
 */
export const measurePdfSheetFrame = (paper: HTMLElement): MeasuredPdfSheet | null => {
  const firstPage = paper.querySelector<HTMLElement>('[data-pdf-page]')
  if (!firstPage || !(paper.offsetWidth > 0)) return null
  const paperRect = paper.getBoundingClientRect()
  if (!(paperRect.width > 0)) return null
  const zoom = paperRect.width / paper.offsetWidth
  const first = boxIn(firstPage, paperRect, zoom)
  if (!(first.width > 1) || !(first.height > 0)) return null
  const secondPage = paper.querySelector<HTMLElement>('[data-pdf-page="2"]')
  const second = secondPage ? boxIn(secondPage, paperRect, zoom) : null
  const gap = second ? snap(Math.max(0, second.top - (first.top + first.height))) : DESKTOP_PDF_INK_LAYOUT_DEFAULTS.gap
  const side = paper.querySelector<HTMLElement>('[data-pdf-side-page]')
  const sideBox = side ? boxIn(side, paperRect, zoom) : null
  let ratios: number[] | null = null
  return {
    frame: {
      left: first.left,
      column: first.width,
      top: first.top,
      gap,
      border: firstPage.clientLeft || 0,
      sideLeft: sideBox && sideBox.width > 1 ? sideBox.left : null,
    },
    ratios: () => {
      // offsetHeight is layout px already (the camera zoom does not change it).
      ratios ??= [...paper.querySelectorAll<HTMLElement>('[data-pdf-page]')].map((page) => Math.max(1, page.offsetHeight) / Math.max(1, page.offsetWidth))
      return ratios
    },
  }
}
