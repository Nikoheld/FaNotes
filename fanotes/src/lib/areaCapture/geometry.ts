import type { AreaWindow } from './sources'

/** Boxes in CSS px. "Client" is the window; "plane" is the sheet before it is turned, its top left corner at 0/0. */
export type Box = { left: number; top: number; width: number; height: number }
type Point = { x: number; y: number }

export const intersect = (a: Box, b: Box): Box | null => {
  const left = Math.max(a.left, b.left)
  const top = Math.max(a.top, b.top)
  const width = Math.min(a.left + a.width, b.left + b.width) - left
  const height = Math.min(a.top + a.height, b.top + b.height) - top
  return width > 0 && height > 0 ? { left, top, width, height } : null
}

/** The box of a drag from one corner to the other, kept inside `bounds`. */
export const dragBox = (from: Point, to: Point, bounds: Box): Box => {
  const clampX = (x: number) => Math.max(bounds.left, Math.min(bounds.left + bounds.width, x))
  const clampY = (y: number) => Math.max(bounds.top, Math.min(bounds.top + bounds.height, y))
  const [x0, x1] = [clampX(from.x), clampX(to.x)].sort((a, b) => a - b)
  const [y0, y1] = [clampY(from.y), clampY(to.y)].sort((a, b) => a - b)
  return { left: x0, top: y0, width: x1 - x0, height: y1 - y0 }
}

/** The window of `frame` that `area` covers, in fractions of the frame; null when they do not touch. */
export const windowOf = (frame: Box, area: Box): AreaWindow | null => {
  const hit = frame.width > 0 && frame.height > 0 ? intersect(frame, area) : null
  return hit && {
    left: (hit.left - frame.left) / frame.width,
    top: (hit.top - frame.top) / frame.height,
    width: hit.width / frame.width,
    height: hit.height / frame.height,
  }
}

export type PlaneMap = {
  /** Size of the unturned sheet in client px (its zoom included). */
  width: number
  height: number
  rotation: number
  centre: Point
  /** The box of a client-px rectangle around it in plane px. */
  boxToPlane: (box: Box) => Box
  /** The unturned box of something on the sheet, from its client bounding box and (for free angles) its own size. */
  elementBox: (bounds: Box, size?: { width: number; height: number } | null) => Box
}

/** A turned sheet turns around its centre, so the centre of every box stays the centre of its bounding box. */
export const planeMap = (bounds: Box, size: { width: number; height: number }, rotation: number): PlaneMap => {
  const turned = rotation % 360 !== 0
  const width = turned ? size.width : bounds.width
  const height = turned ? size.height : bounds.height
  const centre = { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
  const angle = -rotation * Math.PI / 180
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const toPlane = (point: Point): Point => {
    const dx = point.x - centre.x
    const dy = point.y - centre.y
    return { x: dx * cos - dy * sin + width / 2, y: dx * sin + dy * cos + height / 2 }
  }
  return {
    width,
    height,
    rotation,
    centre,
    boxToPlane: (box) => {
      const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => toPlane({ x: box.left + x * box.width, y: box.top + y * box.height }))
      const left = Math.min(...corners.map((point) => point.x))
      const top = Math.min(...corners.map((point) => point.y))
      return { left, top, width: Math.max(...corners.map((point) => point.x)) - left, height: Math.max(...corners.map((point) => point.y)) - top }
    },
    elementBox: (box, own) => {
      const middle = toPlane({ x: box.left + box.width / 2, y: box.top + box.height / 2 })
      const quarter = Math.abs(rotation % 180) === 90
      const w = !turned ? box.width : own?.width ?? (quarter ? box.height : box.width)
      const h = !turned ? box.height : own?.height ?? (quarter ? box.width : box.height)
      return { left: middle.x - w / 2, top: middle.y - h / 2, width: w, height: h }
    },
  }
}

const LONG_SIDE = 1600
const MAX_SCALE = 4
const MAX_LONG_SIDE = 2200

/** Picture pixels per screen px: small areas are painted larger than on screen, so fine handwriting stays readable. */
export const pictureScale = (width: number, height: number) => {
  const long = Math.max(1, width, height)
  return Math.min(MAX_LONG_SIDE / long, Math.max(1, Math.min(MAX_SCALE, LONG_SIDE / long)))
}
