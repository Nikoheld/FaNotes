import { distanceToPath } from './inkPieces'
import { pointInFill } from './inkFill'

/** A tap with the lasso: which single stroke it means. Everything is measured in screen px, so it is the same at every zoom. */
export type TapStroke = { points: Array<{ x: number; y: number }>; baseWidth: number; brush?: string }
export type TapView = {
  /** Screen px of the whole page, across and down. */
  width: number
  height: number
  /** Screen px of one page px (the unit of a line width). */
  scale: number
}
type Box = { minX: number; minY: number; maxX: number; maxY: number }

/** How far the pointer may tremble, and how far beside the ink it may land. */
export const tapReach = (pointerType: string) => (pointerType === 'touch' ? { travel: 12, beside: 14 } : { travel: 5, beside: 8 })

/** Whether the pointer stayed where it came down. */
export const isTap = (path: ReadonlyArray<{ x: number; y: number }>, view: TapView, travel: number) => (
  path.length > 0 && path.every((point) => Math.hypot((point.x - path[0].x) * view.width, (point.y - path[0].y) * view.height) <= travel)
)

/**
 * The place of the stroke a tap at `at` (0-1 of the page) means, or null. The uppermost stroke that lies under the point
 * counts; when none does, the nearest within `beside`. A line on an area that was filled is easily missed by a hair: next to
 * it the line counts, not the area below. `boxOf`: the box a figure or symbol is drawn in, null for a line.
 */
export const strokeAtTap = <T extends TapStroke>(
  strokes: readonly T[],
  at: { x: number; y: number },
  view: TapView,
  beside: number,
  boxOf: (stroke: T) => Box | null,
  usable: (index: number) => boolean = () => true,
): number | null => {
  const tap = { x: at.x * view.width, y: at.y * view.height }
  let near: { index: number; gap: number } | null = null
  for (let index = strokes.length - 1; index >= 0; index -= 1) {
    const stroke = strokes[index]
    if (!stroke.points.length || !usable(index)) continue
    if (stroke.brush === 'fill') {
      if (pointInFill(stroke.points, at.x, at.y)) return near?.index ?? index
      continue
    }
    const box = boxOf(stroke)
    const gap = box
      ? Math.hypot(Math.max(box.minX * view.width - tap.x, 0, tap.x - box.maxX * view.width), Math.max(box.minY * view.height - tap.y, 0, tap.y - box.maxY * view.height))
      : distanceToPath(tap, stroke.points.map((point) => ({ x: point.x * view.width, y: point.y * view.height }))) - stroke.baseWidth / 2 * view.scale
    if (gap <= 0) return index
    if (gap <= beside && (!near || gap < near.gap)) near = { index, gap }
  }
  return near?.index ?? null
}
