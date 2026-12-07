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

/** The eight grips of a selection box: four corners and the middle of each side. */
export type InkSelectHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

export const INK_SELECT_HANDLES: readonly InkSelectHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

export const isInkSelectHandle = (value: unknown): value is InkSelectHandle => (
  typeof value === 'string' && (INK_SELECT_HANDLES as readonly string[]).includes(value)
)

/**
 * One resize of the selection box. `anchorX`/`anchorY` stay put (the opposite side or corner);
 * every selected point moves to `anchor + (point - anchor) * scale`. A negative scale is a mirror on that axis.
 */
export type InkSelectResize = {
  /** The box as it is drawn: always a positive width and height. */
  rect: InkSelectRect
  anchorX: number
  anchorY: number
  scaleX: number
  scaleY: number
}

/** A side never shrinks below this (page units): the box passes through zero instead of collapsing onto a line. */
const MIN_RESIZE_SIDE = 0.004

/** Page height in page-width units of an A4 sheet (900 x 1273 source px); weighs the diagonal of a proportional drag. */
const DEFAULT_PAGE_ASPECT = 1273 / 900

/** The largest factor along one axis before the box leaves the page (`low`..`high`) in that direction. */
const axisLimit = (anchor: number, size: number, sign: number, low: number, high: number, sameSide: boolean) => {
  const room = sign >= 0 ? high - anchor : anchor - low
  const limit = Math.max(MIN_RESIZE_SIDE, room) / size
  // The padded box may already reach past the edge: keeping its size is always allowed.
  return sameSide ? Math.max(1, limit) : limit
}

/** Both factors this close together count as a drag along the diagonal and keep the proportions. */
const PROPORTION_SNAP = 0.06

const signOf = (value: number) => (value < 0 ? -1 : 1)

/**
 * The box after `handle` was dragged by (dx, dy), Word style.
 * Corner grips change both sides, side grips one. Dragging a grip past the opposite side mirrors
 * the selection on that axis and it grows again from there (a negative scale).
 * A corner drag close to the diagonal snaps to the original proportions; `keepProportions` (Shift)
 * always keeps them, and then the box mirrors on both axes once the pointer passes the anchor.
 * The box stays on the page (x 0..1, y 0..8).
 */
export const resizeInkRect = (
  origin: InkSelectRect,
  handle: InkSelectHandle,
  dx: number,
  dy: number,
  options: { keepProportions?: boolean; pageAspect?: number } = {},
): InkSelectResize => {
  const width = Math.max(origin.width, MIN_RESIZE_SIDE)
  const height = Math.max(origin.height, MIN_RESIZE_SIDE)
  const west = handle === 'nw' || handle === 'w' || handle === 'sw'
  const east = handle === 'ne' || handle === 'e' || handle === 'se'
  const north = handle === 'nw' || handle === 'n' || handle === 'ne'
  const south = handle === 'sw' || handle === 's' || handle === 'se'
  const anchorX = west ? origin.x + width : origin.x
  const anchorY = north ? origin.y + height : origin.y
  const rawX = west ? (width - dx) / width : east ? (width + dx) / width : 1
  const rawY = north ? (height - dy) / height : south ? (height + dy) / height : 1
  // How far the moving side may go before it leaves the page, for a factor with this sign.
  const limitX = (sign: number) => axisLimit(anchorX, width, (west ? -1 : 1) * sign, 0, 1, sign > 0)
  const limitY = (sign: number) => axisLimit(anchorY, height, (north ? -1 : 1) * sign, 0, 8, sign > 0)
  const minX = MIN_RESIZE_SIDE / width
  const minY = MIN_RESIZE_SIDE / height
  let scaleX = 1
  let scaleY = 1
  const corner = (west || east) && (north || south)
  if (corner && options.keepProportions) {
    // The pointer projected onto the box diagonal (in page pixels): one signed factor for both axes.
    const aspect = options.pageAspect ?? DEFAULT_PAGE_ASPECT
    const wx = width * width
    const wy = height * height * aspect * aspect
    const shared = (rawX * wx + rawY * wy) / (wx + wy)
    const sign = signOf(shared)
    const size = Math.max(minX, minY, Math.min(Math.abs(shared), limitX(sign), limitY(sign)))
    scaleX = sign * size
    scaleY = sign * size
  } else {
    if (west || east) scaleX = signOf(rawX) * Math.max(minX, Math.min(Math.abs(rawX), limitX(signOf(rawX))))
    if (north || south) scaleY = signOf(rawY) * Math.max(minY, Math.min(Math.abs(rawY), limitY(signOf(rawY))))
    if (corner && Math.abs(Math.abs(scaleX) - Math.abs(scaleY)) <= PROPORTION_SNAP * Math.max(Math.abs(scaleX), Math.abs(scaleY))) {
      const size = Math.max(minX, minY, Math.min(
        (Math.abs(scaleX) + Math.abs(scaleY)) / 2,
        limitX(signOf(scaleX)),
        limitY(signOf(scaleY)),
      ))
      scaleX = signOf(scaleX) * size
      scaleY = signOf(scaleY) * size
    }
  }
  const farX = anchorX + (west ? -width : width) * scaleX
  const farY = anchorY + (north ? -height : height) * scaleY
  return {
    rect: {
      x: west || east ? Math.min(anchorX, farX) : origin.x,
      y: north || south ? Math.min(anchorY, farY) : origin.y,
      width: west || east ? Math.abs(farX - anchorX) : origin.width,
      height: north || south ? Math.abs(farY - anchorY) : origin.height,
    },
    anchorX,
    anchorY,
    scaleX,
    scaleY,
  }
}

/** The resize cursor of a grip, swapped while the box is mirrored on exactly one axis. */
export const inkSelectHandleCursor = (handle: InkSelectHandle, scaleX = 1, scaleY = 1) => {
  if (handle === 'n' || handle === 's') return 'ns-resize'
  if (handle === 'e' || handle === 'w') return 'ew-resize'
  const falling = handle === 'nw' || handle === 'se'
  return falling === ((scaleX < 0) === (scaleY < 0)) ? 'nwse-resize' : 'nesw-resize'
}

/**
 * Applies a resize to the selected strokes of `base` (the ink as the drag found it).
 * Starting from `base` every time means dragging back restores the ink exactly.
 * Only point positions change: pen width, pressure, timing and colour stay as they were.
 * Width under a one-axis stretch: the pen width stays a fixed size on the page (it is not stretched with the ink),
 * so a stretched word is neither fatter nor thinner and a 2.5x stretch keeps the same line weight.
 * The points are mapped at full precision; nothing is resampled, simplified or rounded.
 * Unselected strokes stay the same objects.
 */
export const resizeInkSelection = <T extends EditableStroke>(
  strokes: readonly T[],
  base: readonly T[],
  indexes: readonly number[],
  resize: Pick<InkSelectResize, 'anchorX' | 'anchorY' | 'scaleX' | 'scaleY'>,
): T[] => {
  const selected = new Set(indexes)
  const { anchorX, anchorY, scaleX, scaleY } = resize
  return strokes.map((stroke, index) => {
    const source = base[index]
    if (!selected.has(index) || !source) return stroke
    return {
      ...source,
      points: source.points.map((point) => movedPoint(
        point,
        anchorX + (point.x - anchorX) * scaleX,
        anchorY + (point.y - anchorY) * scaleY,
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
