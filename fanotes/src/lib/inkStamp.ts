// A stamp (a figure from the figure library, an art symbol or a function graph) is ONE sample point with a size:
// its SVG paths (a 24x24 icon box) are drawn centred on that point, `baseWidth` source px wide, turned by
// `symbolRotation` degrees, with a line of `figureLineWidth` page units (or the icon's fixed 1.75 in icon space).
// Moving or scaling its point alone does not change how big it is drawn; these helpers give its real extent and
// scale its size fields, so the lasso box fits the drawing and a resize grip really resizes it.
import { clampFigureLineWidth } from './mathFigures'

type StampPoint = { x: number; y: number }

/** The stamp fields read here; all optional so any stroke type can be passed. */
export type StampLike = {
  points: readonly StampPoint[]
  baseWidth?: number
  symbolId?: string
  symbolRotation?: number
  figureId?: string
  figureLineWidth?: number
  figurePaths?: readonly string[]
  graphPaths?: readonly string[]
  graphExpression?: string
  symbolPaths?: readonly string[]
}

/** Page-unit box (x in page widths, y in page heights). */
export type StampBox = { minX: number; minY: number; maxX: number; maxY: number }

/** Source page size in px (A4 is 900 x 1273). */
export type StampPage = { width: number; height: number }

const ICON = 24
const ICON_STROKE = 1.75
/** Same bounds the note loader (lib/inkDocument) keeps a stamp size in. */
const MIN_STAMP_SIZE = 4
const MAX_FIGURE_SIZE = 320
const MAX_SYMBOL_SIZE = 180

export const isStampStroke = (stroke: StampLike) => Boolean(
  stroke.points.length && (
    stroke.symbolId
    || stroke.figureId
    || stroke.graphPaths?.length
    || stroke.figurePaths?.length
    || stroke.symbolPaths?.length
  ),
)

const isGraphStamp = (stroke: StampLike) => Boolean(stroke.graphPaths?.length || stroke.graphExpression)

/** The icon-space line width, as inkStrokePaint's symbolStampLineWidth. */
const iconLineWidth = (stroke: StampLike) => {
  const page = stroke.figureLineWidth
  const size = stroke.baseWidth ?? 0
  if (page == null || !(page > 0) || !(size > 0)) return ICON_STROKE
  return page * ICON / size
}

// --- SVG path sampling ---------------------------------------------------------------------------------------

const pathCache = new Map<string, Float64Array>()
const PATH_CACHE_LIMIT = 400
const CURVE_STEPS = 12

/** Samples one SVG path (all commands, curves and arcs walked) into x,y pairs in icon space. */
export const svgPathSamples = (d: string): Float64Array => {
  const cached = pathCache.get(d)
  if (cached) return cached
  const out: number[] = []
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []
  let index = 0
  let command = ''
  let x = 0
  let y = 0
  let startX = 0
  let startY = 0
  let lastControlX = 0
  let lastControlY = 0
  let lastCurve = ''
  const isCommand = (token: string | undefined) => token !== undefined && /^[A-Za-z]$/.test(token)
  const number = () => Number(tokens[index++])
  const add = (px: number, py: number) => { if (Number.isFinite(px) && Number.isFinite(py)) out.push(px, py) }
  const cubic = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => {
    for (let step = 1; step <= CURVE_STEPS; step += 1) {
      const t = step / CURVE_STEPS
      const u = 1 - t
      add(
        u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
        u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
      )
    }
  }
  const quad = (x1: number, y1: number, x2: number, y2: number) => {
    for (let step = 1; step <= CURVE_STEPS; step += 1) {
      const t = step / CURVE_STEPS
      const u = 1 - t
      add(u * u * x + 2 * u * t * x1 + t * t * x2, u * u * y + 2 * u * t * y1 + t * t * y2)
    }
  }
  // SVG 1.1 F.6.5: endpoint to centre parameterisation, then walk the arc.
  const arc = (rxIn: number, ryIn: number, angle: number, large: boolean, sweep: boolean, x2: number, y2: number) => {
    let rx = Math.abs(rxIn)
    let ry = Math.abs(ryIn)
    if (!rx || !ry || (x === x2 && y === y2)) { add(x2, y2); return }
    const phi = angle * Math.PI / 180
    const cos = Math.cos(phi)
    const sin = Math.sin(phi)
    const dx = (x - x2) / 2
    const dy = (y - y2) / 2
    const x1p = cos * dx + sin * dy
    const y1p = -sin * dx + cos * dy
    const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
    if (lambda > 1) { rx *= Math.sqrt(lambda); ry *= Math.sqrt(lambda) }
    const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p
    const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p
    const factor = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den))
    const cxp = factor * rx * y1p / ry
    const cyp = -factor * ry * x1p / rx
    const cx = cos * cxp - sin * cyp + (x + x2) / 2
    const cy = sin * cxp + cos * cyp + (y + y2) / 2
    const angleOf = (ux: number, uy: number) => Math.atan2(uy, ux)
    const theta = angleOf((x1p - cxp) / rx, (y1p - cyp) / ry)
    let delta = angleOf((-x1p - cxp) / rx, (-y1p - cyp) / ry) - theta
    if (!sweep && delta > 0) delta -= Math.PI * 2
    if (sweep && delta < 0) delta += Math.PI * 2
    const steps = Math.max(4, Math.ceil(Math.abs(delta) / (Math.PI / 16)))
    for (let step = 1; step <= steps; step += 1) {
      const t = theta + delta * step / steps
      add(cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin, cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos)
    }
  }
  while (index < tokens.length) {
    if (isCommand(tokens[index])) command = tokens[index++]
    else if (!command) { index += 1; continue }
    const relative = command === command.toLowerCase()
    const ox = relative ? x : 0
    const oy = relative ? y : 0
    const before = index
    switch (command.toUpperCase()) {
      case 'M': {
        x = ox + number(); y = oy + number()
        startX = x; startY = y
        add(x, y)
        // Further pairs after a moveto are linetos.
        command = relative ? 'l' : 'L'
        break
      }
      case 'L': x = ox + number(); y = oy + number(); add(x, y); break
      case 'H': x = ox + number(); add(x, y); break
      case 'V': y = oy + number(); add(x, y); break
      case 'C': {
        const x1 = ox + number(); const y1 = oy + number()
        const x2 = ox + number(); const y2 = oy + number()
        const x3 = ox + number(); const y3 = oy + number()
        cubic(x1, y1, x2, y2, x3, y3)
        lastControlX = x2; lastControlY = y2
        x = x3; y = y3
        break
      }
      case 'S': {
        const x1 = lastCurve === 'C' ? 2 * x - lastControlX : x
        const y1 = lastCurve === 'C' ? 2 * y - lastControlY : y
        const x2 = ox + number(); const y2 = oy + number()
        const x3 = ox + number(); const y3 = oy + number()
        cubic(x1, y1, x2, y2, x3, y3)
        lastControlX = x2; lastControlY = y2
        x = x3; y = y3
        break
      }
      case 'Q': {
        const x1 = ox + number(); const y1 = oy + number()
        const x2 = ox + number(); const y2 = oy + number()
        quad(x1, y1, x2, y2)
        lastControlX = x1; lastControlY = y1
        x = x2; y = y2
        break
      }
      case 'T': {
        const x1 = lastCurve === 'Q' ? 2 * x - lastControlX : x
        const y1 = lastCurve === 'Q' ? 2 * y - lastControlY : y
        const x2 = ox + number(); const y2 = oy + number()
        quad(x1, y1, x2, y2)
        lastControlX = x1; lastControlY = y1
        x = x2; y = y2
        break
      }
      case 'A': {
        const rx = number(); const ry = number(); const angle = number()
        const large = number() !== 0; const sweep = number() !== 0
        const x2 = ox + number(); const y2 = oy + number()
        arc(rx, ry, angle, large, sweep, x2, y2)
        x = x2; y = y2
        break
      }
      case 'Z': x = startX; y = startY; break
      default: index += 1
    }
    const upper = command.toUpperCase()
    lastCurve = upper === 'C' || upper === 'S' ? 'C' : upper === 'Q' || upper === 'T' ? 'Q' : ''
    // A Z takes no numbers; a malformed path must not loop forever.
    if (upper === 'Z' && !isCommand(tokens[index])) command = ''
    if (index === before && upper !== 'Z') index += 1
  }
  const samples = Float64Array.from(out)
  if (pathCache.size >= PATH_CACHE_LIMIT) pathCache.clear()
  pathCache.set(d, samples)
  return samples
}

/** The paths a stamp carries itself (a symbol stamp only has its id: pass the catalogue paths instead). */
const ownPaths = (stroke: StampLike) => (
  stroke.symbolPaths?.length ? stroke.symbolPaths
    : stroke.graphPaths?.length ? stroke.graphPaths
      : stroke.figurePaths?.length ? stroke.figurePaths
        : undefined
)

/**
 * The page box a stamp is drawn in: every path sample turned by its rotation, scaled to its size and centred on
 * its point, plus half its line width. Null for a stroke that is not a stamp.
 * Without paths (an unknown symbol) the whole 24x24 icon box counts.
 */
export const inkStampExtent = (
  stroke: StampLike,
  page: StampPage,
  paths: readonly string[] | undefined = ownPaths(stroke),
): StampBox | null => {
  if (!isStampStroke(stroke)) return null
  const center = stroke.points[0]
  const size = stroke.baseWidth ?? 0
  if (!center || !(size > 0) || !(page.width > 0) || !(page.height > 0)) return null
  const unit = size / ICON
  const turn = (stroke.symbolRotation ?? 0) * Math.PI / 180
  const cos = Math.cos(turn)
  const sin = Math.sin(turn)
  let minU = Infinity
  let minV = Infinity
  let maxU = -Infinity
  let maxV = -Infinity
  const take = (px: number, py: number) => {
    const u = px - ICON / 2
    const v = py - ICON / 2
    const ru = u * cos - v * sin
    const rv = u * sin + v * cos
    if (ru < minU) minU = ru
    if (ru > maxU) maxU = ru
    if (rv < minV) minV = rv
    if (rv > maxV) maxV = rv
  }
  for (const path of paths ?? []) {
    const samples = svgPathSamples(path)
    for (let at = 0; at + 1 < samples.length; at += 2) take(samples[at], samples[at + 1])
  }
  if (!Number.isFinite(minU)) {
    take(0, 0); take(ICON, 0); take(0, ICON); take(ICON, ICON)
  }
  const pad = iconLineWidth(stroke) / 2
  const sx = unit / page.width
  const sy = unit / page.height
  return {
    minX: center.x + (minU - pad) * sx,
    maxX: center.x + (maxU + pad) * sx,
    minY: center.y + (minV - pad) * sy,
    maxY: center.y + (maxV + pad) * sy,
  }
}

const normalizeDegrees = (value: number) => {
  let turned = ((value + 180) % 360 + 360) % 360 - 180
  if (Object.is(turned, -0)) turned = 0
  // -180 and 180 are the same turn; the loader clamps to -180..180, both are fine.
  return turned
}

/**
 * The size fields of a stamp after a resize by (scaleX, scaleY), its point mapped separately.
 * - The size (`baseWidth`) follows the factor; the line (`figureLineWidth`) grows with it, so the figure keeps
 *   its look, only bigger or smaller (both stay inside the loader's bounds).
 * - A stamp is drawn into a square: it cannot be stretched on one axis. A free stretch scales it evenly by the
 *   mean of both factors.
 * - Mirroring: a stamp has no mirror field (an older app would draw it unmirrored), so a mirror is written as the
 *   turn that matches it for a symmetric figure: both axes is a half turn, a flip across the vertical axis negates
 *   the angle, across the horizontal axis gives 180 minus the angle. A graph stamp keeps its fixed 0.
 * Returns the stroke itself when nothing changes.
 */
export const resizeInkStamp = <T extends StampLike>(stroke: T, scaleX: number, scaleY: number): T => {
  if (!isStampStroke(stroke)) return stroke
  const size = stroke.baseWidth
  if (typeof size !== 'number' || !(size > 0)) return stroke
  const ax = Math.abs(scaleX)
  const ay = Math.abs(scaleY)
  const factor = Math.abs(ax - ay) <= 1e-9 * Math.max(ax, ay) ? ax : (ax + ay) / 2
  if (!Number.isFinite(factor) || !(factor > 0)) return stroke
  const graph = isGraphStamp(stroke)
  const max = stroke.figureId || graph ? MAX_FIGURE_SIZE : MAX_SYMBOL_SIZE
  const nextSize = Math.min(max, Math.max(Math.min(MIN_STAMP_SIZE, size), size * factor))
  const next: T = { ...stroke, baseWidth: nextSize }
  if (typeof stroke.figureLineWidth === 'number' && stroke.figureLineWidth > 0) {
    next.figureLineWidth = clampFigureLineWidth(stroke.figureLineWidth * nextSize / size, stroke.figureLineWidth)
  }
  const flipX = scaleX < 0
  const flipY = scaleY < 0
  if ((flipX || flipY) && !graph) {
    const angle = stroke.symbolRotation ?? 0
    const turned = flipX && flipY ? angle + 180 : flipX ? -angle : 180 - angle
    next.symbolRotation = normalizeDegrees(turned)
  }
  return next
}

/**
 * The factors a resize of these strokes may use so that no stamp hits its own size limit: the box then shows exactly
 * what the figures do (a stamp that stops growing while the box grows would snap back on release). Plain ink has no limit.
 */
export const stampFactorRange = (strokes: readonly StampLike[], indexes: readonly number[]): { min: number; max: number } => {
  let min = 0
  let max = Number.POSITIVE_INFINITY
  for (const index of indexes) {
    const stroke = strokes[index]
    if (!stroke || !isStampStroke(stroke)) continue
    const size = stroke.baseWidth
    if (typeof size !== 'number' || !(size > 0)) continue
    const limit = stroke.figureId || isGraphStamp(stroke) ? MAX_FIGURE_SIZE : MAX_SYMBOL_SIZE
    max = Math.min(max, Math.max(1, limit / size))
    min = Math.max(min, Math.min(1, Math.min(MIN_STAMP_SIZE, size) / size))
  }
  return { min, max }
}
