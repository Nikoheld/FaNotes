import {
  pixelsOf,
  planInkPieces,
  sliceStroke,
  type InkPiece,
  type InkPieceStroke,
} from './inkPieces'

export type InkSelectRect = {
  x: number
  y: number
  width: number
  height: number
}

type PageRect = {
  left: number
  top: number
  right: number
  bottom: number
}

const pageRect = (rect: InkSelectRect, sourceWidth: number, sourceHeight: number): PageRect => ({
  left: rect.x * sourceWidth,
  top: rect.y * sourceHeight,
  right: (rect.x + rect.width) * sourceWidth,
  bottom: (rect.y + rect.height) * sourceHeight,
})

const pointInRect = (x: number, y: number, rect: PageRect, pad: number) => (
  x >= rect.left - pad
  && x <= rect.right + pad
  && y >= rect.top - pad
  && y <= rect.bottom + pad
)

const pieceSelected = <T extends InkPieceStroke>(
  piece: InkPiece<T>,
  sourceWidth: number,
  sourceHeight: number,
  rect: PageRect,
) => {
  const pixels = pixelsOf(piece.stroke.points, sourceWidth, sourceHeight)
  const pad = Math.max(0, piece.stroke.baseWidth / 2)
  let inside = 0
  const count = piece.end - piece.start + 1
  for (let index = piece.start; index <= piece.end; index += 1) {
    const pixel = pixels[index]
    if (pointInRect(pixel.x, pixel.y, rect, pad)) inside += 1
  }
  const ratio = inside / Math.max(1, count)
  const centerX = (piece.bounds.minX + piece.bounds.maxX) / 2
  const centerY = (piece.bounds.minY + piece.bounds.maxY) / 2
  return ratio >= 0.45 || (ratio >= 0.2 && pointInRect(centerX, centerY, rect, pad))
}

type Clip = { start: number; end: number; selected: boolean }

const clipsForLongPiece = <T extends InkPieceStroke>(
  piece: InkPiece<T>,
  sourceWidth: number,
  sourceHeight: number,
  rect: PageRect,
): Clip[] => {
  const pixels = pixelsOf(piece.stroke.points, sourceWidth, sourceHeight)
  const pad = Math.max(0, piece.stroke.baseWidth / 2)
  const count = piece.end - piece.start + 1
  const inside = Array.from({ length: count }, (_, offset) => {
    const pixel = pixels[piece.start + offset]
    return pointInRect(pixel.x, pixel.y, rect, pad)
  })
  const insideCount = inside.filter(Boolean).length
  if (!insideCount) return [{ start: piece.start, end: piece.end, selected: false }]
  if (insideCount / count >= 0.82) return [{ start: piece.start, end: piece.end, selected: true }]

  if (piece.bounds.height >= 14) {
    const letterWidth = Math.max(28, piece.bounds.height * 0.95)
    const runs: Array<[number, number]> = []
    let runStart = -1
    for (let index = 0; index < count; index += 1) {
      if (inside[index] && runStart < 0) runStart = index
      if ((!inside[index] || index === count - 1) && runStart >= 0) {
        const runEnd = inside[index] && index === count - 1 ? index : index - 1
        runs.push([runStart, runEnd])
        runStart = -1
      }
    }
    for (const [from, to] of runs) {
      let arc = 0
      for (let index = from + 1; index <= to; index += 1) {
        const previous = pixels[piece.start + index - 1]
        const current = pixels[piece.start + index]
        arc += Math.hypot(current.x - previous.x, current.y - previous.y)
      }
      if (arc < letterWidth * 0.22 && to - from < 2) {
        for (let index = from; index <= to; index += 1) inside[index] = false
        continue
      }
      let centerX = 0
      for (let index = from; index <= to; index += 1) centerX += pixels[piece.start + index].x
      centerX /= Math.max(1, to - from + 1)
      let walked = 0
      for (let index = from - 1; index >= 0; index -= 1) {
        const current = pixels[piece.start + index]
        const next = pixels[piece.start + index + 1]
        walked += Math.hypot(next.x - current.x, next.y - current.y)
        if (walked > letterWidth) break
        if (walked > letterWidth * 0.55 && Math.abs(current.x - centerX) > letterWidth * 0.55) break
        inside[index] = true
      }
      walked = 0
      for (let index = to + 1; index < count; index += 1) {
        const current = pixels[piece.start + index]
        const previous = pixels[piece.start + index - 1]
        walked += Math.hypot(current.x - previous.x, current.y - previous.y)
        if (walked > letterWidth) break
        if (walked > letterWidth * 0.55 && Math.abs(current.x - centerX) > letterWidth * 0.55) break
        inside[index] = true
      }
    }
  }

  if (!inside.some(Boolean)) return [{ start: piece.start, end: piece.end, selected: false }]
  const clips: Clip[] = []
  let start = 0
  let selected = inside[0]
  for (let index = 1; index < count; index += 1) {
    if (inside[index] === selected) continue
    const end = piece.start + index
    clips.push({ start: piece.start + start, end, selected })
    start = index
    selected = inside[index]
  }
  clips.push({ start: piece.start + start, end: piece.end, selected })
  return clips
}

/**
 * Selects the handwriting inside a rectangle.
 * A boxed letter moves as a whole, including its dot or crossbar.
 * A letter the rectangle only grazes stays put. Drawing strokes stay put.
 */
export const takeInkSelection = <T extends InkPieceStroke>(
  strokes: readonly T[],
  rect: InkSelectRect,
  sourceWidth: number,
  sourceHeight: number,
): { strokes: T[]; indexes: number[] } => {
  if (!strokes.length || rect.width <= 0 || rect.height <= 0 || sourceWidth < 1 || sourceHeight < 1) {
    return { strokes: strokes as T[], indexes: [] }
  }
  const bounds = pageRect(rect, sourceWidth, sourceHeight)
  const handwriting = strokes.filter((stroke) => stroke.purpose !== 'art' && stroke.points.length)
  const planned = planInkPieces(handwriting, sourceWidth, sourceHeight)
  const selectedGroups = new Set<number>()
  for (const piece of planned) {
    if (piece.kind === 'long') continue
    if (pieceSelected(piece, sourceWidth, sourceHeight, bounds)) selectedGroups.add(piece.group)
  }

  const byStroke = new Map<T, Array<InkPiece<T>>>()
  for (const piece of planned) {
    const list = byStroke.get(piece.stroke)
    if (list) list.push(piece)
    else byStroke.set(piece.stroke, [piece])
  }

  let changed = false
  const next: T[] = []
  const indexes: number[] = []
  for (const stroke of strokes) {
    if (stroke.purpose === 'art' || !stroke.points.length) {
      next.push(stroke)
      continue
    }
    const mine = byStroke.get(stroke)
    if (!mine) {
      next.push(stroke)
      continue
    }
    const chunks: Array<{ stroke: T; selected: boolean }> = []
    for (const piece of mine) {
      if (piece.kind === 'long') {
        const clips = clipsForLongPiece(piece, sourceWidth, sourceHeight, bounds)
        if (clips.length > 1) changed = true
        for (const clip of clips) {
          chunks.push({
            stroke: sliceStroke(stroke, clip.start, clip.end),
            selected: clip.selected,
          })
        }
        continue
      }
      const selected = selectedGroups.has(piece.group)
      const sliced = sliceStroke(stroke, piece.start, piece.end)
      if (sliced !== stroke) changed = true
      chunks.push({ stroke: sliced, selected })
    }
    if (chunks.every((chunk) => !chunk.selected)) {
      next.push(stroke)
      continue
    }
    if (chunks.length === 1 && chunks[0].stroke === stroke) {
      indexes.push(next.length)
      next.push(stroke)
      continue
    }
    changed = true
    for (const chunk of chunks) {
      if (chunk.selected) indexes.push(next.length)
      next.push(chunk.stroke)
    }
  }

  if (!indexes.length) return { strokes: strokes as T[], indexes: [] }
  if (!changed && next.length === strokes.length && next.every((stroke, index) => stroke === strokes[index])) {
    return { strokes: strokes as T[], indexes }
  }
  return { strokes: next, indexes }
}

export const boundsOfInkIndexes = <T extends InkPieceStroke>(
  strokes: readonly T[],
  indexes: readonly number[],
): InkSelectRect | null => {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const index of indexes) {
    const stroke = strokes[index]
    if (!stroke) continue
    for (const point of stroke.points) {
      minX = Math.min(minX, point.x)
      minY = Math.min(minY, point.y)
      maxX = Math.max(maxX, point.x)
      maxY = Math.max(maxY, point.y)
    }
  }
  if (!Number.isFinite(minX)) return null
  const padX = 10 / 900
  const padY = 10 / 1273
  return {
    x: minX - padX,
    y: minY - padY,
    width: Math.max(0.012, maxX - minX + padX * 2),
    height: Math.max(0.012, maxY - minY + padY * 2),
  }
}

type EditablePoint = { x: number; y: number }

type EditableStroke = { points: EditablePoint[] }

const clampRange = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

const movedPoint = <T extends EditablePoint>(point: T, x: number, y: number): T => ({
  ...point,
  x: clampRange(x, 0, 1),
  y: clampRange(y, 0, 8),
})

/** Shallow copy of the stroke list, the snapshot the edit gesture pushes before it changes ink. */
export const inkEditUndoSnapshot = <T>(strokes: readonly T[]): T[] => strokes.slice()

export const moveInkSelection = <T extends EditableStroke>(
  strokes: readonly T[],
  indexes: readonly number[],
  dx: number,
  dy: number,
): T[] => {
  const selected = new Set(indexes)
  return strokes.map((stroke, index) => (
    selected.has(index)
      ? { ...stroke, points: stroke.points.map((point) => movedPoint(point, point.x + dx, point.y + dy)) }
      : stroke
  ))
}

export type InkSelectCorner = 'nw' | 'ne' | 'sw' | 'se'

export const INK_SELECT_CORNERS: readonly InkSelectCorner[] = ['nw', 'ne', 'sw', 'se']

/** A side is never dragged below this length (page units), so the box cannot collapse or flip. */
const MIN_STRETCH_SIDE = 0.012

/** Both factors this close together count as a drag along the diagonal and keep the proportions. */
const PROPORTION_SNAP = 0.06

/**
 * The box after `corner` was dragged by (dx, dy). The opposite corner stays put.
 * Width and height follow the pointer on their own, unless `keepProportions` is set
 * or both grow almost equally. A side only grows up to the page edge.
 */
export const stretchInkRect = (
  origin: InkSelectRect,
  corner: InkSelectCorner,
  dx: number,
  dy: number,
  keepProportions = false,
): InkSelectRect => {
  if (origin.width <= 0 || origin.height <= 0) return origin
  const west = corner === 'nw' || corner === 'sw'
  const north = corner === 'nw' || corner === 'ne'
  const anchorX = west ? origin.x + origin.width : origin.x
  const anchorY = north ? origin.y + origin.height : origin.y
  const minX = Math.min(1, MIN_STRETCH_SIDE / origin.width)
  const minY = Math.min(1, MIN_STRETCH_SIDE / origin.height)
  // The padded box may already reach past the edge: keeping its size is always allowed.
  const maxX = Math.max(1, (west ? anchorX : 1 - anchorX) / origin.width)
  const maxY = Math.max(1, (north ? anchorY : 8 - anchorY) / origin.height)
  let scaleX = clampRange((origin.width + (west ? -dx : dx)) / origin.width, minX, maxX)
  let scaleY = clampRange((origin.height + (north ? -dy : dy)) / origin.height, minY, maxY)
  if (keepProportions || Math.abs(scaleX - scaleY) <= PROPORTION_SNAP * Math.max(scaleX, scaleY)) {
    const scale = clampRange((scaleX + scaleY) / 2, Math.max(minX, minY), Math.min(maxX, maxY))
    scaleX = scale
    scaleY = scale
  }
  const width = origin.width * scaleX
  const height = origin.height * scaleY
  return {
    x: west ? anchorX - width : anchorX,
    y: north ? anchorY - height : anchorY,
    width,
    height,
  }
}

/**
 * Maps the selected strokes of `base` (the ink as the drag found it) from one box onto another.
 * Starting from `base` every time means dragging back restores the ink exactly.
 * Unselected strokes stay the same objects.
 */
export const stretchInkSelection = <T extends EditableStroke>(
  strokes: readonly T[],
  base: readonly T[],
  indexes: readonly number[],
  from: InkSelectRect,
  to: InkSelectRect,
): T[] => {
  const selected = new Set(indexes)
  const scaleX = from.width > 0 ? to.width / from.width : 1
  const scaleY = from.height > 0 ? to.height / from.height : 1
  return strokes.map((stroke, index) => {
    const source = base[index]
    if (!selected.has(index) || !source) return stroke
    return {
      ...source,
      points: source.points.map((point) => movedPoint(
        point,
        to.x + (point.x - from.x) * scaleX,
        to.y + (point.y - from.y) * scaleY,
      )),
    }
  })
}

/**
 * Appends one duplicate per selected stroke. The originals stay in place.
 * The returned indexes are the copies.
 */
export const copyInkSelection = <T extends EditableStroke>(
  strokes: readonly T[],
  indexes: readonly number[],
  dx = 0.03,
  dy = 0.03,
): { strokes: T[]; indexes: number[] } => {
  const copies: T[] = []
  for (const index of indexes) {
    const stroke = strokes[index]
    if (!stroke) continue
    copies.push({
      ...stroke,
      points: stroke.points.map((point) => movedPoint(point, point.x + dx, point.y + dy)),
    })
  }
  const start = strokes.length
  return {
    strokes: [...strokes, ...copies],
    indexes: copies.map((_, offset) => start + offset),
  }
}
