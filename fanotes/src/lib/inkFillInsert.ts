/**
 * Fill tool glue that needs no canvas: where the barrier raster sits on the
 * sheet, how raster cells map back to sheet coordinates, and where a new fill
 * goes in the stroke list. `inkFill.ts` holds the flood and trace itself.
 */
import { findEnclosedFill, type FillPoint, type FillResult } from './inkFill'

/** A stroke is a fill when it carries the `fill` brush. */
export const isFillBrushStroke = (stroke: { brush?: string }) => stroke.brush === 'fill'

export type FillRect = { left: number; top: number; width: number; height: number }

/** The raster window: a part of the sheet in on-screen CSS px, cut into square cells. */
export type FillWindow = {
  /** Sheet-relative CSS px of the window's top-left corner. */
  originX: number
  originY: number
  /** CSS px per cell (1 unless the window is huge). */
  cell: number
  cols: number
  rows: number
}

export const FILL_MAX_CELLS = 1_600_000

/**
 * How the barrier raster is cut and read. Cells are at most half a sheet pixel (one screen pixel
 * from 200 % up), so the stored outline stays within a fraction of a pen width of the border at any
 * later zoom. Ink counts from 16 % coverage, which keeps thin and marker borders closed.
 */
export const FILL_RASTER_POLICY = {
  alphaThreshold: 40,
  /** Screen px per cell at this zoom, before the cell-count cap. */
  cellFor: (zoom: number, _widthPx?: number, _heightPx?: number) => Math.min(1, Math.max(0.125, 0.5 * zoom)),
  /** A gap of about three screen px closes, whatever the cell size. */
  gapFor: (cell: number) => Math.max(3, Math.min(12, 3 / cell)),
  tuckFor: (_cell: number) => 2,
}

/**
 * The visible part of the sheet as a raster window. `sheet` is the sheet's
 * on-screen box, `view` the box that clips it (the viewport). One cell is one
 * CSS px at the current zoom; the cell grows until the window fits `maxCells`.
 */
export const fillRasterWindow = (sheet: FillRect, view: FillRect, maxCells = FILL_MAX_CELLS, minCell = 1): FillWindow | null => {
  if (!(sheet.width > 0) || !(sheet.height > 0)) return null
  const left = Math.max(sheet.left, view.left)
  const top = Math.max(sheet.top, view.top)
  const right = Math.min(sheet.left + sheet.width, view.left + view.width)
  const bottom = Math.min(sheet.top + sheet.height, view.top + view.height)
  const width = right - left
  const height = bottom - top
  if (!(width > 0) || !(height > 0)) return null
  let cell = minCell
  if (width * height / (cell * cell) > maxCells) cell = Math.sqrt(width * height / maxCells)
  let cols = Math.max(1, Math.ceil(width / cell))
  let rows = Math.max(1, Math.ceil(height / cell))
  while (cols * rows > maxCells) {
    cell *= 1.02
    cols = Math.max(1, Math.ceil(width / cell))
    rows = Math.max(1, Math.ceil(height / cell))
  }
  return { originX: left - sheet.left, originY: top - sheet.top, cell, cols, rows }
}

/** Sheet position (0–1 of the sheet) to raster cell units. */
export const sheetToFillCell = (window: FillWindow, sheetWidthPx: number, sheetHeightPx: number, x: number, y: number): FillPoint => ({
  x: (x * sheetWidthPx - window.originX) / window.cell,
  y: (y * sheetHeightPx - window.originY) / window.cell,
})

/** Raster cell units back to sheet coordinates (0–1 of the sheet). */
export const fillCellsToSheet = (window: FillWindow, sheetWidthPx: number, sheetHeightPx: number, cells: readonly FillPoint[]): FillPoint[] =>
  cells.map((point) => ({
    x: (window.originX + point.x * window.cell) / sheetWidthPx,
    y: (window.originY + point.y * window.cell) / sheetHeightPx,
  }))

type Boxed = { brush?: string; points: ReadonlyArray<{ x: number; y: number }> }

const boxOf = (stroke: Boxed) => {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const point of stroke.points) {
    if (point.x < x0) x0 = point.x
    if (point.x > x1) x1 = point.x
    if (point.y < y0) y0 = point.y
    if (point.y > y1) y1 = point.y
  }
  return { x0, y0, x1, y1 }
}

/** Intersection over union of two stroke bounding boxes; 0 when they do not touch. */
export const strokeBoxIou = (a: Boxed, b: Boxed) => {
  const boxA = boxOf(a)
  const boxB = boxOf(b)
  const iw = Math.min(boxA.x1, boxB.x1) - Math.max(boxA.x0, boxB.x0)
  const ih = Math.min(boxA.y1, boxB.y1) - Math.max(boxA.y0, boxB.y0)
  if (!(iw > 0) || !(ih > 0)) return 0
  const inter = iw * ih
  const union = (boxA.x1 - boxA.x0) * (boxA.y1 - boxA.y0) + (boxB.x1 - boxB.x0) * (boxB.y1 - boxB.y0) - inter
  return union > 0 ? inter / union : 0
}

export const FILL_REPLACE_IOU = 0.85

/**
 * Puts a new fill into a stroke list. Earlier fills with nearly the same box
 * (IoU above 0.85) are dropped, so re-colouring an area replaces it. The fill
 * goes right after the leading run of fills: newer fills above older fills,
 * every fill below all ink. Returns a new list.
 */
export const insertFillStroke = <T extends Boxed>(strokes: readonly T[], fill: T): T[] => {
  const kept = strokes.filter((stroke) => !(isFillBrushStroke(stroke) && strokeBoxIou(stroke, fill) > FILL_REPLACE_IOU))
  let index = 0
  while (index < kept.length && isFillBrushStroke(kept[index])) index += 1
  return [...kept.slice(0, index), fill, ...kept.slice(index)]
}

/** Even-odd hit test of a point against a stored fill outline, in any consistent unit. */
export { pointInFill } from './inkFill'

/** Largest fine raster (cells) used for the refining pass. */
export const FILL_REFINE_CELLS = 300_000

/**
 * Two passes keep a page-sized fill quick. First a coarse raster of the whole window (one screen pixel
 * per cell, as before) finds the area. When the area is small enough, the same tap is run again on a
 * fine raster cut to that area (plus a margin), which is what reaches into sharp tips. A big area keeps
 * the coarse result: its border is far thicker than a cell, so nothing shows.
 * `buildBarrier` paints the ink of a window into a 0/1 cell mask.
 */
export const findFillTwoPass = (
  sheet: FillRect,
  view: FillRect,
  zoom: number,
  seed: { x: number; y: number },
  sheetWidthPx: number,
  sheetHeightPx: number,
  buildBarrier: (window: FillWindow) => Uint8Array,
): { window: FillWindow; result: FillResult } | null => {
  const run = (window: FillWindow) => {
    const at = sheetToFillCell(window, sheetWidthPx, sheetHeightPx, seed.x, seed.y)
    return findEnclosedFill(buildBarrier(window), window.cols, window.rows, at.x, at.y, {
      gapRadius: FILL_RASTER_POLICY.gapFor(window.cell),
      tuckRadius: FILL_RASTER_POLICY.tuckFor(window.cell),
      simplify: Math.max(0.6, 0.4 / window.cell),
    })
  }
  const fineCell = FILL_RASTER_POLICY.cellFor(zoom)
  const coarse = fillRasterWindow(sheet, view, undefined, Math.max(1, fineCell))
  if (!coarse) return null
  const first = run(coarse)
  if (first.kind !== 'filled' || fineCell >= coarse.cell) return { window: coarse, result: first }
  const pad = 16 * coarse.cell
  const area: FillRect = {
    left: sheet.left + coarse.originX + first.bounds.x0 * coarse.cell - pad,
    top: sheet.top + coarse.originY + first.bounds.y0 * coarse.cell - pad,
    width: (first.bounds.x1 - first.bounds.x0) * coarse.cell + 2 * pad,
    height: (first.bounds.y1 - first.bounds.y0) * coarse.cell + 2 * pad,
  }
  const fine = fillRasterWindow(sheet, area, FILL_REFINE_CELLS, fineCell)
  if (!fine || fine.cell > fineCell * 1.001) return { window: coarse, result: first }
  const second = run(fine)
  return second.kind === 'filled' ? { window: fine, result: second } : { window: coarse, result: first }
}
