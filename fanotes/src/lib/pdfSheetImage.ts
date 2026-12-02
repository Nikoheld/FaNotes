import type { WorksheetPlacement } from '../types'
import { clampSheetAspect, SHEET_IMAGE_MIN_WIDTH, type PaperFrame } from './sheetImage'

/**
 * Pictures on PDF notes. A picture there belongs to a PDF page (or to the blank side page beside it), like a text
 * box: its placement carries `page` (and `side`), and its numbers count in that page's width:
 *   x, width: left edge and width as a fraction of the page width
 *   y:        top edge in page widths from the page's top
 * so it stays on its spot of the page at any zoom, window size, scale factor, with or without side pages.
 *
 * Builds before this stored a picture pasted into a PDF note like one on a text sheet (paper widths from the top of
 * the whole sheet, no page). Such a placement is read where it points on the sheet now (`legacyPlacementBox`) and
 * moved onto the page found there; nothing is written until the picture is moved.
 */

export type PdfPageRect = { page: number; side: boolean; left: number; top: number; width: number; height: number }

/** Widest a picture pasted into a PDF page starts, so the page stays readable around it. */
export const PDF_IMAGE_START_WIDTH = 0.6
/** Highest a pasted picture starts, as a share of the page height. */
const PDF_IMAGE_START_HEIGHT = 0.8

const finite = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)

/** Page placements carry their page; a placement without one is a sheet placement (or a legacy one on a PDF note). */
export const isPagePlacement = (placement: WorksheetPlacement | null | undefined): placement is WorksheetPlacement & { page: number } => (
  Boolean(placement && typeof placement.page === 'number' && Number.isSafeInteger(placement.page) && placement.page >= 1)
)

/** The PDF pages and blank side pages of a sheet, in screen px. */
export const pdfPageRects = (paper: ParentNode): PdfPageRect[] => {
  const rects: PdfPageRect[] = []
  paper.querySelectorAll<HTMLElement>('[data-pdf-page], [data-pdf-side-page]').forEach((node) => {
    const side = node.dataset.pdfSidePage !== undefined
    const page = Number(side ? node.dataset.pdfSidePage : node.dataset.pdfPage)
    if (!Number.isSafeInteger(page) || page < 1) return
    const rect = node.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return
    rects.push({ page, side, left: rect.left, top: rect.top, width: rect.width, height: rect.height })
  })
  return rects
}

/** The box of a page; a side page that is not shown has none (its pictures hide, like the ink on it). */
export const pageRectFor = (rects: readonly PdfPageRect[], page: number, side = false): PdfPageRect | null => {
  const exact = rects.find((rect) => rect.page === page && rect.side === side)
  if (exact || side) return exact ?? null
  // A page past the end (the PDF was swapped for a shorter one): the last page, so the picture stays reachable.
  const pages = rects.filter((rect) => !rect.side)
  return pages.length && page > Math.max(...pages.map((rect) => rect.page)) ? pages.reduce((last, rect) => (rect.page > last.page ? rect : last)) : null
}

/** Where a page placement sits, in the space of `rect`. */
export const pagePlacementBox = (placement: WorksheetPlacement, aspect: number, rect: Pick<PdfPageRect, 'left' | 'top' | 'width'>) => ({
  left: rect.left + placement.x * rect.width,
  top: rect.top + placement.y * rect.width,
  width: placement.width * rect.width,
  height: placement.width * clampSheetAspect(aspect) * rect.width,
})

/** Keeps a picture on its page: never wider or taller than the page, never past an edge. `ratio` is height / width. */
export const clampPagePlacement = (placement: WorksheetPlacement, aspect: number, ratio: number): WorksheetPlacement => {
  const shape = clampSheetAspect(aspect)
  const pageRatio = Math.max(0.05, finite(ratio, Math.SQRT2))
  const widest = Math.min(1, pageRatio / shape)
  const width = Math.min(widest, Math.max(Math.min(SHEET_IMAGE_MIN_WIDTH, widest), finite(placement.width, 0.5)))
  const height = width * shape
  return {
    page: Math.max(1, Math.round(finite(placement.page, 1))),
    ...(placement.side ? { side: true } : {}),
    width,
    x: Math.min(1 - width, Math.max(0, finite(placement.x, 0))),
    y: Math.min(Math.max(0, pageRatio - height), Math.max(0, finite(placement.y, 0))),
  }
}

/** The page whose box holds the point; else the nearest one. */
export const pageRectAt = (rects: readonly PdfPageRect[], x: number, y: number): PdfPageRect | null => {
  let best: PdfPageRect | null = null
  let bestDistance = Infinity
  for (const rect of rects) {
    const dx = Math.max(rect.left - x, 0, x - (rect.left + rect.width))
    const dy = Math.max(rect.top - y, 0, y - (rect.top + rect.height))
    const distance = Math.hypot(dx, dy)
    if (distance < bestDistance) {
      best = rect
      bestDistance = distance
    }
  }
  return best
}

/** A box on screen (or any space the rects share) as a placement on the page under its centre. */
export const placementOnPages = (
  rects: readonly PdfPageRect[],
  box: { left: number; top: number; width: number },
  aspect: number,
): WorksheetPlacement | null => {
  const height = box.width * clampSheetAspect(aspect)
  const rect = pageRectAt(rects, box.left + box.width / 2, box.top + height / 2)
  if (!rect) return null
  return clampPagePlacement({
    page: rect.page,
    side: rect.side,
    x: (box.left - rect.left) / rect.width,
    y: (box.top - rect.top) / rect.width,
    width: box.width / rect.width,
  }, aspect, rect.height / rect.width)
}

/** Where an older build's placement (paper widths from the sheet's top-left) points on screen now. */
export const legacyPlacementBox = (placement: WorksheetPlacement, frame: PaperFrame) => ({
  left: frame.left + finite(placement.x, 0) * frame.unit,
  top: frame.top + finite(placement.y, 0) * frame.unit,
  width: finite(placement.width, 0.5) * frame.unit,
})

/**
 * The page a new picture goes on and its placement. With a point (a drop, a click before the paste) the picture is
 * centred on it; else on the middle of the visible part of the page that fills most of the view. It starts at its
 * natural size in layout px (`zoom` = screen px per layout px), never wider than PDF_IMAGE_START_WIDTH of the page nor
 * taller than most of it.
 */
export const newPdfImagePlacement = (
  rects: readonly PdfPageRect[],
  view: { left: number; top: number; right: number; bottom: number },
  natural: { width: number; height: number },
  zoom: number,
  point?: { x: number; y: number } | null,
): { placement: WorksheetPlacement; aspect: number } | null => {
  const aspect = clampSheetAspect(natural.height / Math.max(1, natural.width))
  let rect: PdfPageRect | null = null
  let centre = point ?? null
  if (point) rect = pageRectAt(rects, point.x, point.y)
  if (!rect) {
    let bestArea = 0
    for (const candidate of rects) {
      const width = Math.min(candidate.left + candidate.width, view.right) - Math.max(candidate.left, view.left)
      const height = Math.min(candidate.top + candidate.height, view.bottom) - Math.max(candidate.top, view.top)
      const area = Math.max(0, width) * Math.max(0, height) * (candidate.side ? 0.5 : 1)
      if (area > bestArea) {
        bestArea = area
        rect = candidate
      }
    }
    if (!rect) rect = rects.find((candidate) => !candidate.side) ?? null
    if (!rect) return null
    const left = Math.max(rect.left, view.left)
    const right = Math.min(rect.left + rect.width, view.right)
    const top = Math.max(rect.top, view.top)
    const bottom = Math.min(rect.top + rect.height, view.bottom)
    centre = right > left && bottom > top
      ? { x: (left + right) / 2, y: (top + bottom) / 2 }
      : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }
  if (!rect || !centre) return null
  const ratio = rect.height / rect.width
  const layoutWidth = Math.max(1, rect.width / Math.max(0.01, zoom))
  const width = Math.min(PDF_IMAGE_START_WIDTH, (ratio * PDF_IMAGE_START_HEIGHT) / aspect, Math.max(SHEET_IMAGE_MIN_WIDTH, natural.width / layoutWidth))
  const u = (centre.x - rect.left) / rect.width
  const v = (centre.y - rect.top) / rect.width
  const placement = clampPagePlacement({ page: rect.page, side: rect.side, width, x: u - width / 2, y: v - (width * aspect) / 2 }, aspect, ratio)
  return { placement, aspect }
}
