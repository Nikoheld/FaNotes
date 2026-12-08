/**
 * Pure stroke and rectangle helpers of the drawing board, kept apart from the
 * component so they can be tested. Stroke points are 0-1 sheet coordinates.
 */
import { strokePointBounds } from './strokeBounds'

type SheetPoint = { x: number; y: number }
type BoundedStroke = { points: SheetPoint[] }

export type SelectionRect = { x: number; y: number; width: number; height: number }

/** Bitmap-space box (paint coordinates, inclusive edges). */
export type LiveInkRect = { x0: number; y0: number; x1: number; y1: number }

/** Lowest ink edge in sheet pixels (0 for an empty page). */
export const bottomOfStrokes = (strokes: readonly BoundedStroke[], sourceHeight: number): number => strokes.reduce((bottom, stroke) => (
  Math.max(bottom, strokePointBounds(stroke.points).maxY * sourceHeight)
), 0)

/** Right and lowest ink edge in sheet pixels (per-stroke bounds are cached). */
export const inkAbsoluteBounds = (strokes: readonly BoundedStroke[], sourceWidth: number, sourceHeight: number) => {
  let maxX = 0
  let maxY = 0
  for (const stroke of strokes) {
    const bounds = strokePointBounds(stroke.points)
    maxX = Math.max(maxX, bounds.maxX * sourceWidth)
    maxY = Math.max(maxY, bounds.maxY * sourceHeight)
  }
  return { maxX, maxY }
}

/** Rectangle spanned by two corners, whichever way they were dragged. */
export const selectionBetween = (start: SheetPoint, end: SheetPoint): SelectionRect => ({
  x: Math.min(start.x, end.x),
  y: Math.min(start.y, end.y),
  width: Math.abs(end.x - start.x),
  height: Math.abs(end.y - start.y),
})

/** A stroke is hit when its padded bounds touch the rectangle (edges count). */
export const strokeIntersectsSelection = (
  stroke: BoundedStroke & { baseWidth: number },
  selection: SelectionRect,
  sourceWidth: number,
): boolean => {
  if (!stroke.points.length) return false
  const padding = Math.max(0.003, stroke.baseWidth / sourceWidth / 2)
  const extent = strokePointBounds(stroke.points)
  const left = extent.minX - padding
  const right = extent.maxX + padding
  const top = extent.minY - padding
  const bottom = extent.maxY + padding
  return right >= selection.x
    && left <= selection.x + selection.width
    && bottom >= selection.y
    && top <= selection.y + selection.height
}

/** Vertical middle of a stroke's bounds; 0 for a stroke without points. */
export const strokeCenterY = (stroke: BoundedStroke): number => {
  if (!stroke.points.length) return 0
  const bounds = strokePointBounds(stroke.points)
  return (bounds.minY + bounds.maxY) / 2
}

/** True for a dot-sized, quick stroke (at most 9 px square and 320 ms). */
export const isShortTapStroke = (
  stroke: { points: Array<SheetPoint & { t?: number }> },
  sourceWidth: number,
  sourceHeight: number,
): boolean => {
  if (!stroke.points.length) return false
  const extent = strokePointBounds(stroke.points)
  const width = (extent.maxX - extent.minX) * sourceWidth
  const height = (extent.maxY - extent.minY) * sourceHeight
  const duration = (stroke.points.at(-1)?.t ?? 0) - (stroke.points[0]?.t ?? 0)
  return width <= 9 && height <= 9 && duration <= 320
}

export const median = (values: readonly number[]): number => {
  if (!values.length) return 0
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

export const unionLiveInkRect = (a: LiveInkRect | null, b: LiveInkRect | null): LiveInkRect | null => {
  if (!a) return b
  if (!b) return a
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) }
}

export const liveInkRectsTouch = (a: LiveInkRect, b: LiveInkRect): boolean => (
  a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1
)

/**
 * Where segments `from`..`to` of a stroke (point indexes, clamped) can paint:
 * the points' box grown by the brush margin, snapped to whole bitmap px so a
 * clear and its repair meet on pixel edges. The curve stays inside the
 * neighbouring samples, so one point on each side is enough.
 */
export const liveInkSegmentBox = (
  points: ReadonlyArray<SheetPoint>,
  from: number,
  to: number,
  width: number,
  height: number,
  margin: number,
): LiveInkRect | null => {
  const last = points.length - 1
  const start = Math.max(0, Math.min(from, to) - 1)
  const end = Math.min(last, Math.max(from, to) + 1)
  if (start > end) return null
  let x0 = Number.POSITIVE_INFINITY
  let y0 = Number.POSITIVE_INFINITY
  let x1 = Number.NEGATIVE_INFINITY
  let y1 = Number.NEGATIVE_INFINITY
  for (let index = start; index <= end; index += 1) {
    const px = points[index].x * width
    const py = points[index].y * height
    if (px < x0) x0 = px
    if (py < y0) y0 = py
    if (px > x1) x1 = px
    if (py > y1) y1 = py
  }
  return {
    x0: Math.floor(x0 - margin),
    y0: Math.floor(y0 - margin),
    x1: Math.ceil(x1 + margin),
    y1: Math.ceil(y1 + margin),
  }
}

const TEXTURE_SEED_MODULUS = 2_147_483_647

/**
 * Seed for a stroke's texture noise (1..2^31-2): the clock in microseconds,
 * shifted by the pointer id so two strokes started in the same millisecond differ.
 */
export const strokeTextureSeed = (nowMs: number, pointerId = 0, salt = 0): number => (
  Math.max(1, Math.round((nowMs * 1_000 + pointerId * 7_919 + salt) % TEXTURE_SEED_MODULUS))
)

/** How a tap stamp (figure, function graph, pictogram) is inked: the pen or marker colour in effect when it is placed. */
export type StampInk<Effect extends string = string> = {
  /** Marker mode: the brush colour, effect and opacity apply; pen mode stamps solid and opaque. */
  drawing: boolean
  penColor: string
  brushColor: string
  effect: Effect
  opacity: number
}

/**
 * The stroke fields every tap stamp shares: one point, no pressure, an art stroke on the fineliner, ink as chosen.
 * The caller adds what makes it a figure, a graph or a pictogram. The key order is the order the page saved
 * before the three stamp placers were merged, so a saved page does not change shape.
 */
export const stampStrokeBase = <Effect extends string, Point extends { x: number; y: number }>(
  point: Point,
  baseWidth: number,
  ink: StampInk<Effect>,
  textureSeed: number,
) => ({
  points: [point],
  baseWidth,
  pressureEnabled: false as const,
  color: ink.drawing ? ink.brushColor : ink.penColor,
  purpose: 'art' as const,
  brush: 'fineliner' as const,
  colorEffect: ink.drawing ? ink.effect : ('solid' as const),
  opacity: ink.drawing ? ink.opacity : 1,
  textureSeed,
})
