import { clampProxyShift, proxyBoundsOf } from './inkDragProxy'
import { resizeInkStamp, type StampBox, type StampLike } from './inkStamp'
import { withScaledPenWidth } from './inkPenScale'
import {
  pixelsOf,
  planInkPieces,
  sliceStroke,
  type InkPiece,
  type InkPieceStroke,
} from './inkPieces'

type EditablePoint = { x: number; y: number }

type EditableStroke = { points: EditablePoint[] }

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

/**
 * The selection box around the strokes at `indexes`.
 * `extentOf` gives the drawn box of a stroke that is drawn away from its points (a stamp: a figure or symbol is
 * one point with a size, see lib/inkStamp); the box covers that drawing, not only the point.
 */
export const boundsOfInkIndexes = <T extends EditableStroke>(
  strokes: readonly T[],
  indexes: readonly number[],
  extentOf?: (stroke: T) => StampBox | null,
): InkSelectRect | null => {
  const tight = tightBoundsOfInkIndexes(strokes, indexes, extentOf)
  return tight && padInkRect(tight)
}

/** The room the selection box keeps around the ink (10 px of a 900 px wide page), the same on every side and at any size. */
export const INK_BOX_PAD_X = 10 / 900
export const INK_BOX_PAD_Y = 10 / 1273

/** The box a selection shows around ink that spans `tight`. */
export const padInkRect = (tight: InkSelectRect): InkSelectRect => ({
  x: tight.x - INK_BOX_PAD_X,
  y: tight.y - INK_BOX_PAD_Y,
  width: Math.max(0.012, tight.width + INK_BOX_PAD_X * 2),
  height: Math.max(0.012, tight.height + INK_BOX_PAD_Y * 2),
})

/** The ink itself: the bounds of its points (and drawn stamps) without the box padding. Resizing works on this box. */
export const tightBoundsOfInkIndexes = <T extends EditableStroke>(
  strokes: readonly T[],
  indexes: readonly number[],
  extentOf?: (stroke: T) => StampBox | null,
): InkSelectRect | null => {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const index of indexes) {
    const stroke = strokes[index]
    if (!stroke) continue
    const extent = extentOf?.(stroke)
    if (extent) {
      minX = Math.min(minX, extent.minX)
      minY = Math.min(minY, extent.minY)
      maxX = Math.max(maxX, extent.maxX)
      maxY = Math.max(maxY, extent.maxY)
    }
    for (const point of stroke.points) {
      minX = Math.min(minX, point.x)
      minY = Math.min(minY, point.y)
      maxX = Math.max(maxX, point.x)
      maxY = Math.max(maxY, point.y)
    }
  }
  if (!Number.isFinite(minX)) return null
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

const clampRange = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

const movedPoint = <T extends EditablePoint>(point: T, x: number, y: number): T => ({
  ...point,
  x: clampRange(x, 0, 1),
  y: clampRange(y, 0, 8),
})

/**
 * The shift the selection can really move by: the whole selection's bounds stay on the page (x 0..1, y 0..8),
 * so a stroke crossing an edge is never squashed onto it. Same rule as the drag proxy.
 */
export const clampInkSelectionShift = (
  strokes: readonly EditableStroke[],
  indexes: readonly number[],
  dx: number,
  dy: number,
): { dx: number; dy: number } => {
  const bounds = proxyBoundsOf(strokes, indexes)
  return bounds ? clampProxyShift(bounds, dx, dy) : { dx, dy }
}

const shiftedStrokes = <T extends EditableStroke>(stroke: T, dx: number, dy: number): T => ({
  ...stroke,
  points: stroke.points.map((point) => ({ ...point, x: point.x + dx, y: point.y + dy })),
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
  const shift = clampInkSelectionShift(strokes, indexes, dx, dy)
  return strokes.map((stroke, index) => (
    selected.has(index) ? shiftedStrokes(stroke, shift.dx, shift.dy) : stroke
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
  /** An even scale (no Shift): the pen width follows the factor. A free stretch keeps it. */
  even: boolean
}

/** One resize drag grows the ink at most this many times (the page edge ends it sooner for most selections). */
export const MAX_RESIZE_FACTOR = 16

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
 * The box after `handle` was dragged by (dx, dy).
 * By default every grip scales evenly (the proportions are kept), like a picture with a locked aspect ratio:
 * - a corner follows the pointer projected onto the box diagonal; the opposite corner stays put;
 * - a side grip applies one factor to both axes: the opposite side stays put and the box stays centred on the
 *   other axis. The factor's sensitivity comes from the LONGER side of the box (in page pixels), so on the long
 *   axis the edge follows the pointer and on the short axis of a thin selection (one line of handwriting) the edge
 *   moves less than the pointer instead of a few pixels making the line much longer.
 * Dragging a corner past the opposite corner mirrors both axes (one negative factor); dragging a side past the
 * opposite side mirrors only the dragged axis (a flip), the size stays even on both. The box grows again from there.
 * `freeStretch` (Shift) gives the free resize: a side grip stretches its own axis only, a corner follows the
 * pointer on both axes (snapping to the proportions near the diagonal) and mirrors only the axis it crossed.
 * The box stays on the page (x 0..1, y 0..8) on both axes and never shrinks below MIN_RESIZE_SIDE.
 */
export const resizeInkRect = (
  origin: InkSelectRect,
  handle: InkSelectHandle,
  dx: number,
  dy: number,
  options: { freeStretch?: boolean; pageAspect?: number; minFactor?: number; maxFactor?: number } = {},
): InkSelectResize => {
  const width = Math.max(origin.width, MIN_RESIZE_SIDE)
  const height = Math.max(origin.height, MIN_RESIZE_SIDE)
  const west = handle === 'nw' || handle === 'w' || handle === 'sw'
  const east = handle === 'ne' || handle === 'e' || handle === 'se'
  const north = handle === 'nw' || handle === 'n' || handle === 'ne'
  const south = handle === 'sw' || handle === 's' || handle === 'se'
  const horizontal = west || east
  const vertical = north || south
  const corner = horizontal && vertical
  const even = !options.freeStretch
  // An even side drag scales the cross axis around the box centre.
  const centredX = even && !horizontal
  const centredY = even && !vertical
  const anchorX = centredX ? origin.x + origin.width / 2 : west ? origin.x + width : origin.x
  const anchorY = centredY ? origin.y + origin.height / 2 : north ? origin.y + height : origin.y
  const rawX = west ? (width - dx) / width : east ? (width + dx) / width : 1
  const rawY = north ? (height - dy) / height : south ? (height + dy) / height : 1
  // How far the moving side may go before it leaves the page, for a factor with this sign.
  // A centred axis grows both ways, so the nearer page edge limits it, whatever the sign.
  const centredLimit = (anchor: number, size: number, low: number, high: number) => (
    Math.max(1, Math.max(MIN_RESIZE_SIDE, 2 * Math.min(anchor - low, high - anchor)) / size)
  )
  const limitX = (sign: number) => centredX
    ? centredLimit(anchorX, width, 0, 1)
    : axisLimit(anchorX, width, (west ? -1 : 1) * sign, 0, 1, sign > 0)
  const limitY = (sign: number) => centredY
    ? centredLimit(anchorY, height, 0, 8)
    : axisLimit(anchorY, height, (north ? -1 : 1) * sign, 0, 8, sign > 0)
  const minX = MIN_RESIZE_SIDE / width
  const minY = MIN_RESIZE_SIDE / height
  // A drag never grows the ink past MAX_RESIZE_FACTOR times its size at the start (a speck does not fill the page),
  // and the caller can narrow both ends (a figure stamp has its own size limits; the box must show what the ink does).
  const ceilFactor = Math.min(options.maxFactor ?? MAX_RESIZE_FACTOR, MAX_RESIZE_FACTOR)
  const floorFactor = Math.min(options.minFactor ?? 0, ceilFactor)
  let scaleX = 1
  let scaleY = 1
  if (even) {
    // One signed factor for both axes: a corner projects the pointer onto the box diagonal (in page pixels),
    // a side grip moves its edge by the pointer delta measured against the longer side of the box.
    // y is in page heights, x in page widths: `aspect` converts y to page-width units.
    const aspect = options.pageAspect ?? DEFAULT_PAGE_ASPECT
    let shared: number
    if (corner) {
      const wx = width * width
      const wy = height * height * aspect * aspect
      shared = (rawX * wx + rawY * wy) / (wx + wy)
    } else {
      const delta = horizontal ? (west ? -dx : dx) : (north ? -dy : dy) * aspect
      shared = 1 + delta / Math.max(width, height * aspect)
    }
    const sign = signOf(shared)
    // The cross axis of a side grip is centred: its limit does not depend on the sign.
    const size = Math.max(minX, minY, floorFactor, Math.min(Math.abs(shared), limitX(sign), limitY(sign), ceilFactor))
    // A corner mirrors both axes; a side mirrors only the axis it drags (no 180 degree turn).
    scaleX = (horizontal ? sign : 1) * size
    scaleY = (vertical ? sign : 1) * size
  } else {
    if (horizontal) scaleX = signOf(rawX) * Math.max(minX, floorFactor, Math.min(Math.abs(rawX), limitX(signOf(rawX)), ceilFactor))
    if (vertical) scaleY = signOf(rawY) * Math.max(minY, floorFactor, Math.min(Math.abs(rawY), limitY(signOf(rawY)), ceilFactor))
    if (corner && Math.abs(Math.abs(scaleX) - Math.abs(scaleY)) <= PROPORTION_SNAP * Math.max(Math.abs(scaleX), Math.abs(scaleY))) {
      const size = Math.max(minX, minY, floorFactor, Math.min(
        (Math.abs(scaleX) + Math.abs(scaleY)) / 2,
        limitX(signOf(scaleX)),
        limitY(signOf(scaleY)),
        ceilFactor,
      ))
      scaleX = signOf(scaleX) * size
      scaleY = signOf(scaleY) * size
    }
  }
  const spanX = (centredX ? origin.width : width) * Math.abs(scaleX)
  const spanY = (centredY ? origin.height : height) * Math.abs(scaleY)
  const farX = anchorX + (west ? -width : width) * scaleX
  const farY = anchorY + (north ? -height : height) * scaleY
  return {
    rect: {
      x: horizontal ? Math.min(anchorX, farX) : centredX ? anchorX - spanX / 2 : origin.x,
      y: vertical ? Math.min(anchorY, farY) : centredY ? anchorY - spanY / 2 : origin.y,
      width: horizontal ? Math.abs(farX - anchorX) : centredX ? spanX : origin.width,
      height: vertical ? Math.abs(farY - anchorY) : centredY ? spanY : origin.height,
    },
    anchorX,
    anchorY,
    scaleX,
    scaleY,
    even,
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
 * Points move; pressure, timing and colour stay as they were. The pen width follows an even scale (inkPenScale).
 * Width under a one-axis stretch: the pen width stays a fixed size on the page (it is not stretched with the ink),
 * so a stretched word is neither fatter nor thinner and a 2.5x stretch keeps the same line weight.
 * A stamp (figure, symbol, graph: one point drawn at a size) is the exception: its point moves like any other and
 * its size and line scale with the factor (lib/inkStamp resizeInkStamp), so the figure grows with the box.
 * The points are mapped at full precision; nothing is resampled, simplified or rounded.
 * Unselected strokes stay the same objects.
 */
export const resizeInkSelection = <T extends EditableStroke>(
  strokes: readonly T[],
  base: readonly T[],
  indexes: readonly number[],
  resize: Pick<InkSelectResize, 'anchorX' | 'anchorY' | 'scaleX' | 'scaleY'> & { even?: boolean },
): T[] => {
  const selected = new Set(indexes)
  const { anchorX, anchorY, scaleX, scaleY, even } = resize
  return strokes.map((stroke, index) => {
    const source = base[index]
    if (!selected.has(index) || !source) return stroke
    const moved: T = {
      ...source,
      points: source.points.map((point) => movedPoint(
        point,
        anchorX + (point.x - anchorX) * scaleX,
        anchorY + (point.y - anchorY) * scaleY,
      )),
    }
    return resizeInkStamp(withScaledPenWidth(moved as T & StampLike, even, scaleX, scaleY), scaleX, scaleY)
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
  const shift = clampInkSelectionShift(strokes, indexes, dx, dy)
  for (const index of indexes) {
    const stroke = strokes[index]
    if (!stroke) continue
    copies.push(shiftedStrokes(stroke, shift.dx, shift.dy))
  }
  const start = strokes.length
  return {
    strokes: [...strokes, ...copies],
    indexes: copies.map((_, offset) => start + offset),
  }
}

/** A turn of the selection: `degrees` clockwise on screen about (centerX, centerY), then the whole selection shifted by (dx, dy). */
export type InkSelectRotation = {
  centerX: number
  centerY: number
  degrees: number
  dx: number
  dy: number
}

/** Stamps drawn around their first point (symbols, math figures) carry their own turn in `symbolRotation`. */
type RotatableStroke = EditableStroke & {
  symbolId?: unknown
  figureId?: unknown
  symbolRotation?: number
}

/** Exact sine and cosine for quarter turns, so four 90 degree turns give back the very same points. */
const turnOf = (degrees: number) => {
  const quarter = degrees / 90
  if (Number.isInteger(quarter)) {
    const step = ((quarter % 4) + 4) % 4
    return { cos: [1, 0, -1, 0][step], sin: [0, 1, 0, -1][step] }
  }
  const radians = degrees * Math.PI / 180
  return { cos: Math.cos(radians), sin: Math.sin(radians) }
}

/** An angle in -180..180 (the range a .famd/.fanote stamp rotation is read in). */
export const normalizeInkAngle = (degrees: number) => {
  let angle = degrees % 360
  if (angle > 180) angle -= 360
  if (angle <= -180) angle += 360
  return Object.is(angle, -0) ? 0 : angle
}

/** Snaps an angle to the nearest multiple of `step` degrees (Shift while turning). */
export const snapInkAngle = (degrees: number, step = 15) => normalizeInkAngle(Math.round(degrees / step) * step)

/**
 * Turns a page point about (centerX, centerY). x counts page widths and y page heights, so y is first converted to
 * page-width units (`pageAspect` = page height / page width): the ink turns as it looks on paper, not squashed.
 */
const turnPoint = (x: number, y: number, centerX: number, centerY: number, turn: { cos: number; sin: number }, aspect: number) => {
  const px = x - centerX
  const py = (y - centerY) * aspect
  return {
    x: centerX + px * turn.cos - py * turn.sin,
    y: centerY + (px * turn.sin + py * turn.cos) / aspect,
  }
}

/**
 * The turn of the selected strokes of `base` by `degrees` (clockwise on screen) about (centerX, centerY), with the
 * shift that keeps the turned selection on the page (x 0..1, y 0..8): the whole selection moves, nothing is squashed.
 * Null when the turned selection is wider or taller than the page and cannot fit at all.
 */
export const planInkRotation = (
  base: readonly EditableStroke[],
  indexes: readonly number[],
  centerX: number,
  centerY: number,
  degrees: number,
  pageAspect = DEFAULT_PAGE_ASPECT,
): InkSelectRotation | null => {
  const aspect = pageAspect > 0 && Number.isFinite(pageAspect) ? pageAspect : DEFAULT_PAGE_ASPECT
  const turn = turnOf(degrees)
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const index of indexes) {
    const stroke = base[index]
    if (!stroke) continue
    for (const point of stroke.points) {
      const turned = turnPoint(point.x, point.y, centerX, centerY, turn, aspect)
      minX = Math.min(minX, turned.x)
      minY = Math.min(minY, turned.y)
      maxX = Math.max(maxX, turned.x)
      maxY = Math.max(maxY, turned.y)
    }
  }
  if (!Number.isFinite(minX)) return null
  if (maxX - minX > 1 || maxY - minY > 8) return null
  const dx = minX < 0 ? -minX : maxX > 1 ? 1 - maxX : 0
  const dy = minY < 0 ? -minY : maxY > 8 ? 8 - maxY : 0
  return { centerX, centerY, degrees, dx, dy }
}

/**
 * Applies a turn to the selected strokes of `base` (the ink as the gesture found it), so turning back restores it.
 * The points turn; pen width, pressure, timing and colour stay. A symbol or figure stamp (drawn around its first
 * point) also adds the angle to its own `symbolRotation`, so it turns with the ink; a function graph keeps its
 * axes upright (the format reads no turn for it), only its place turns. Unselected strokes stay the same objects.
 */
export const rotateInkSelection = <T extends RotatableStroke>(
  strokes: readonly T[],
  base: readonly T[],
  indexes: readonly number[],
  rotation: InkSelectRotation,
  pageAspect = DEFAULT_PAGE_ASPECT,
): T[] => {
  const aspect = pageAspect > 0 && Number.isFinite(pageAspect) ? pageAspect : DEFAULT_PAGE_ASPECT
  const selected = new Set(indexes)
  const turn = turnOf(rotation.degrees)
  const { centerX, centerY, dx, dy } = rotation
  return strokes.map((stroke, index) => {
    const source = base[index]
    if (!selected.has(index) || !source) return stroke
    // A full turn (0, 360, ...) without a shift gives the very same points back, not ones a rounding step away.
    const points = rotation.degrees % 360 === 0 && dx === 0 && dy === 0
      ? source.points
      : source.points.map((point) => {
        const turned = turnPoint(point.x, point.y, centerX, centerY, turn, aspect)
        return movedPoint(point, turned.x + dx, turned.y + dy)
      })
    const stamp = Boolean(source.symbolId || source.figureId)
    return stamp
      ? { ...source, points, symbolRotation: normalizeInkAngle((source.symbolRotation ?? 0) + rotation.degrees) }
      : { ...source, points }
  })
}

/** The angle (degrees, clockwise on screen) of a page point seen from (centerX, centerY), with y in page heights. */
export const inkAngleAt = (x: number, y: number, centerX: number, centerY: number, pageAspect = DEFAULT_PAGE_ASPECT) => (
  Math.atan2((y - centerY) * pageAspect, x - centerX) * 180 / Math.PI
)
