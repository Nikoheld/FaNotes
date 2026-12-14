// A lasso drag moves a cached bitmap of the selected strokes with a CSS transform and commits the real
// transform once on pointerup. Without it every pointermove rebuilt the point arrays and repainted the whole
// page, which stalled the drag on a page with hundreds of strokes (and worst after a duplicate, which doubles them).
import type { MarkerCoverage } from './inkStrokePaint'
import { resizeInkStamp, type StampLike } from './inkStamp'
import { withScaledPenWidth } from './inkPenScale'

type ProxyPoint = { x: number; y: number }
export type ProxyStroke = { points: readonly ProxyPoint[] }

/** Page-unit bounds of the selected points (x 0..1, y 0..8), or null without any point. */
export type ProxyBounds = { minX: number; minY: number; maxX: number; maxY: number }

export const proxyBoundsOf = (strokes: readonly ProxyStroke[], indexes: readonly number[]): ProxyBounds | null => {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const index of indexes) {
    for (const point of strokes[index]?.points ?? []) {
      if (point.x < minX) minX = point.x
      if (point.y < minY) minY = point.y
      if (point.x > maxX) maxX = point.x
      if (point.y > maxY) maxY = point.y
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null
}

/**
 * A rigid move keeps every point on the page: the shift stops where the first point would reach an edge
 * (the committed move clamps points one by one, which would squash ink the preview had not squashed).
 */
export const clampProxyShift = (bounds: ProxyBounds, dx: number, dy: number) => ({
  // Ink that already sticks out (an old note) may move back in, but never further out.
  dx: Math.max(Math.min(0, -bounds.minX), Math.min(Math.max(0, 1 - bounds.maxX), dx)),
  dy: Math.max(Math.min(0, -bounds.minY), Math.min(Math.max(0, 8 - bounds.maxY), dy)),
})

/** Largest bitmap the proxy may hold (device pixels). */
const MAX_PROXY_PIXELS = 16_000_000
/** Space around the ink (CSS px) so wide pens and soft edges are not cut off. */
const PROXY_MARGIN_PX = 28
/** Strokes painted per task: keeps every task short on a heavy selection. */
const PROXY_SLICE_MS = 8
/** The bitmap is painted again once the stretch would magnify it beyond this factor on an axis... */
export const PROXY_REFINE_ABOVE = 1.15
/** ...or shrink it below this one (a bitmap shown far smaller than it was painted wastes memory and aliases). */
export const PROXY_REFINE_BELOW = 0.6
/** Least time between two repaints of the bitmap while the pointer keeps stretching (ms). */
const PROXY_REFINE_GAP_MS = 120

/** The resize a bitmap was painted for: every point sits at `anchor + (point - anchor) * scale`. */
export type ProxyTransform = { anchorX: number; anchorY: number; scaleX: number; scaleY: number; even?: boolean }

const IDENTITY: ProxyTransform = { anchorX: 0, anchorY: 0, scaleX: 1, scaleY: 1 }

const clampRange = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

/** Same mapping (and page clamp) the committed resize applies, so the repainted bitmap matches the result. */
const mapStroke = (stroke: ProxyStroke, transform: ProxyTransform): ProxyStroke => {
  if (transform === IDENTITY) return stroke
  const { anchorX, anchorY, scaleX, scaleY, even } = transform
  // A stamp's size scales too, as in resizeInkSelection.
  return resizeInkStamp(withScaledPenWidth({
    ...stroke,
    points: stroke.points.map((point) => ({
      ...point,
      x: clampRange(anchorX + (point.x - anchorX) * scaleX, 0, 1),
      y: clampRange(anchorY + (point.y - anchorY) * scaleY, 0, 8),
    })),
  } as ProxyStroke & StampLike, even, scaleX, scaleY), scaleX, scaleY)
}

/**
 * True when a bitmap painted for `baked` would look soft or wasteful at `target`: the CSS stretch between them
 * (same anchor) magnifies it past PROXY_REFINE_ABOVE or shrinks it below PROXY_REFINE_BELOW on an axis.
 */
export const proxyNeedsRefine = (baked: ProxyTransform, target: ProxyTransform): boolean => {
  const ratios = [Math.abs(target.scaleX / (baked.scaleX || 1)), Math.abs(target.scaleY / (baked.scaleY || 1))]
  return ratios.some((ratio) => ratio > PROXY_REFINE_ABOVE || ratio < PROXY_REFINE_BELOW)
}

/** Once the pointer rests this long, the bitmap is painted once more for the exact target when it is off by more than SETTLED_OFF. */
const PROXY_SETTLE_MS = 140
const PROXY_SETTLED_OFF = 1.03

const proxyOff = (baked: ProxyTransform, target: ProxyTransform): number => {
  const ratios = [Math.abs(target.scaleX / (baked.scaleX || 1)), Math.abs(target.scaleY / (baked.scaleY || 1))]
  return Math.max(...ratios.map((ratio) => Math.max(ratio, 1 / Math.max(ratio, 1e-6))))
}

export type InkDragProxyOptions = {
  host: HTMLElement
  strokes: readonly ProxyStroke[]
  indexes: readonly number[]
  /** Device pixels per CSS px of the page (device ratio times view zoom). */
  scale: number
  /** Paints one stroke onto `context`, whose transform maps the page bitmap (`pageWidth` x `pageHeight` px). */
  draw: (context: CanvasRenderingContext2D, stroke: never, pageWidth: number, pageHeight: number, layoutWidth: number, coverage: MarkerCoverage | null) => void
  needsCoverage: (stroke: never) => boolean
  createCoverage: (width: number, height: number) => MarkerCoverage
  /** The drawn box of a stroke painted away from its points (a figure stamp), so the bitmap does not cut it off. */
  extentOf?: (stroke: never) => ProxyBounds | null
}

export type InkDragProxy = {
  bounds: ProxyBounds
  /** Paints the next slice of strokes; true once all are on the bitmap. */
  step: () => boolean
  isPainted: () => boolean
  /** Show the bitmap over the page (it must be painted first). */
  show: () => void
  translate: (dx: number, dy: number) => void
  /**
   * Stretches about the page point (anchorX, anchorY); a negative factor mirrors. The bitmap is scaled by CSS at
   * once; when the stretch has moved far from what it was painted for, a sharp copy is painted at the target
   * size in short slices (throttled) and swapped in, so the ink never stays a magnified bitmap.
   */
  scale: (anchorX: number, anchorY: number, scaleX: number, scaleY: number, even?: boolean) => void
  /**
   * Turns the bitmap by `degrees` (clockwise on screen) about the page point (centerX, centerY), then shifts it by
   * (dx, dy) page units. A turn never magnifies, so the painted bitmap is only moved by CSS.
   */
  rotate: (centerX: number, centerY: number, degrees: number, dx: number, dy: number) => void
  /** Stops repainting (the drag ended); the bitmap on screen stays. */
  freeze: () => void
  dispose: () => void
}

type Layer = {
  canvas: HTMLCanvasElement
  context: CanvasRenderingContext2D
  coverage: MarkerCoverage | null
  /** Page position of the bitmap's top left (page units) and its page size in device px. */
  left: number
  top: number
  pageWidth: number
  pageHeight: number
  baked: ProxyTransform
  next: number
}

export const createInkDragProxy = (options: InkDragProxyOptions): InkDragProxy | null => {
  const { host, strokes, indexes } = options
  const bounds = proxyBoundsOf(strokes, indexes)
  const cssWidth = host.clientWidth
  const cssHeight = host.clientHeight
  if (!bounds || !(cssWidth > 0) || !(cssHeight > 0)) return null
  const selected = indexes.flatMap((index) => (strokes[index] ? [strokes[index]] : []))
  const anyCoverage = selected.some((stroke) => options.needsCoverage(stroke as never))
  const stamps = options.extentOf ? selected.filter((stroke) => options.extentOf?.(stroke as never)) : []
  const padX = PROXY_MARGIN_PX / cssWidth
  const padY = PROXY_MARGIN_PX / cssHeight

  /** A hidden canvas holding the selection as it looks under `baked`; its strokes are painted by `paintLayer`. */
  const buildLayer = (baked: ProxyTransform): Layer | null => {
    const ax = baked.anchorX + (bounds.minX - baked.anchorX) * baked.scaleX
    const bx = baked.anchorX + (bounds.maxX - baked.anchorX) * baked.scaleX
    const ay = baked.anchorY + (bounds.minY - baked.anchorY) * baked.scaleY
    const by = baked.anchorY + (bounds.maxY - baked.anchorY) * baked.scaleY
    let minX = clampRange(Math.min(ax, bx), 0, 1)
    let maxX = clampRange(Math.max(ax, bx), 0, 1)
    let minY = clampRange(Math.min(ay, by), 0, 8)
    let maxY = clampRange(Math.max(ay, by), 0, 8)
    // A stamp is drawn around its point at its (scaled) size: the bitmap has to hold all of it.
    for (const stroke of stamps) {
      const extent = options.extentOf?.(mapStroke(stroke, baked) as never)
      if (!extent) continue
      minX = Math.min(minX, extent.minX)
      maxX = Math.max(maxX, extent.maxX)
      minY = Math.min(minY, extent.minY)
      maxY = Math.max(maxY, extent.maxY)
    }
    let scale = Math.max(0.25, options.scale)
    const rawWidth = (maxX - minX + padX * 2) * cssWidth
    const rawHeight = (maxY - minY + padY * 2) * cssHeight
    if (rawWidth * rawHeight * scale * scale > MAX_PROXY_PIXELS) scale = Math.sqrt(MAX_PROXY_PIXELS / (rawWidth * rawHeight))
    // The bitmap sits on whole device pixels and is shown at exactly its pixel size: a fractional offset or
    // size would make the browser resample it, which softens every edge.
    const leftPx = Math.floor((minX - padX) * cssWidth * scale) / scale
    const topPx = Math.floor((minY - padY) * cssHeight * scale) / scale
    const left = leftPx / cssWidth
    const top = topPx / cssHeight
    const canvas = host.ownerDocument.createElement('canvas')
    canvas.width = Math.max(1, Math.ceil((rawWidth + (minX - padX) * cssWidth - leftPx) * scale))
    canvas.height = Math.max(1, Math.ceil((rawHeight + (minY - padY) * cssHeight - topPx) * scale))
    const context = canvas.getContext('2d')
    if (!context) return null
    canvas.className = 'lw-drag-proxy'
    canvas.setAttribute('aria-hidden', 'true')
    Object.assign(canvas.style, {
      position: 'absolute',
      left: `${leftPx}px`,
      top: `${topPx}px`,
      width: `${canvas.width / scale}px`,
      height: `${canvas.height / scale}px`,
      pointerEvents: 'none',
      zIndex: '1',
      willChange: 'transform',
      visibility: 'hidden',
    })
    return {
      canvas,
      context,
      coverage: anyCoverage ? options.createCoverage(canvas.width, canvas.height) : null,
      left,
      top,
      pageWidth: cssWidth * scale,
      pageHeight: cssHeight * scale,
      baked,
      next: 0,
    }
  }

  /** Paints strokes into `layer` for about one slice; true once all are on it. */
  const paintLayer = (layer: Layer): boolean => {
    const started = performance.now()
    const { context } = layer
    context.save()
    context.setTransform(1, 0, 0, 1, -layer.left * layer.pageWidth, -layer.top * layer.pageHeight)
    try {
      while (layer.next < selected.length) {
        options.draw(context, mapStroke(selected[layer.next], layer.baked) as never, layer.pageWidth, layer.pageHeight, cssWidth, layer.coverage)
        layer.next += 1
        if (performance.now() - started >= PROXY_SLICE_MS) break
      }
    } finally {
      context.restore()
    }
    return layer.next >= selected.length
  }

  let current = buildLayer(IDENTITY)
  if (!current) return null
  host.insertBefore(current.canvas, host.firstChild)
  let visible = false
  let target: ProxyTransform = IDENTITY
  let pending: Layer | null = null
  let lastSwap = 0
  let frame = 0
  let frozen = false
  let changedAt = 0
  let shift = { dx: 0, dy: 0 }
  let turn: { centerX: number; centerY: number; degrees: number; dx: number; dy: number } | null = null

  const applyTransform = () => {
    const layer = current as Layer
    const { canvas } = layer
    if (turn) {
      canvas.style.transformOrigin = `${(turn.centerX - layer.left) * cssWidth}px ${(turn.centerY - layer.top) * cssHeight}px`
      canvas.style.transform = `translate(${turn.dx * cssWidth}px, ${turn.dy * cssHeight}px) rotate(${turn.degrees}deg)`
      return
    }
    if (target === IDENTITY && !shift.dx && !shift.dy) { canvas.style.transform = ''; return }
    if (target === IDENTITY) {
      canvas.style.transformOrigin = '0 0'
      canvas.style.transform = `translate(${shift.dx * cssWidth}px, ${shift.dy * cssHeight}px)`
      return
    }
    // The bitmap already shows `layer.baked`; what is left is the stretch from there to the target (same anchor).
    const rx = target.scaleX / (layer.baked.scaleX || 1)
    const ry = target.scaleY / (layer.baked.scaleY || 1)
    canvas.style.transformOrigin = `${(target.anchorX - layer.left) * cssWidth}px ${(target.anchorY - layer.top) * cssHeight}px`
    canvas.style.transform = `scale(${rx}, ${ry})`
  }

  const stopPump = () => { if (frame) { cancelAnimationFrame(frame); frame = 0 } }
  const pump = () => {
    frame = 0
    if (frozen) return
    if (pending) {
      if (!paintLayer(pending)) { frame = requestAnimationFrame(pump); return }
      // Painted: swap in one task, the stretch left over is the small difference to the newest target.
      const old = current as Layer
      pending.canvas.style.visibility = 'visible'
      current = pending
      pending = null
      old.canvas.remove()
      lastSwap = performance.now()
      applyTransform()
    }
    const layer = current as Layer
    if (target === IDENTITY) return
    const now = performance.now()
    const far = proxyNeedsRefine(layer.baked, target)
    const settledOff = now - changedAt >= PROXY_SETTLE_MS && proxyOff(layer.baked, target) > PROXY_SETTLED_OFF
    if (!far && !settledOff) {
      // Close enough while the pointer moves; keep watching until it rests.
      if (proxyOff(layer.baked, target) > PROXY_SETTLED_OFF) frame = requestAnimationFrame(pump)
      return
    }
    if (now - lastSwap < PROXY_REFINE_GAP_MS) { frame = requestAnimationFrame(pump); return }
    const next = buildLayer(target)
    if (!next) return
    host.insertBefore(next.canvas, layer.canvas)
    pending = next
    frame = requestAnimationFrame(pump)
  }

  return {
    bounds,
    step: () => paintLayer(current as Layer),
    isPainted: () => (current as Layer).next >= selected.length,
    show: () => { visible = true; (current as Layer).canvas.style.visibility = 'visible' },
    translate: (dx, dy) => {
      shift = { dx, dy }
      target = IDENTITY
      applyTransform()
    },
    scale: (anchorX, anchorY, scaleX, scaleY, even) => {
      target = { anchorX, anchorY, scaleX, scaleY, even }
      changedAt = performance.now()
      applyTransform()
      if (!visible || frozen) return
      if (!frame && (pending || proxyOff((current as Layer).baked, target) > PROXY_SETTLED_OFF)) frame = requestAnimationFrame(pump)
    },
    rotate: (centerX, centerY, degrees, dx, dy) => {
      turn = { centerX, centerY, degrees, dx, dy }
      applyTransform()
    },
    freeze: () => {
      frozen = true
      stopPump()
      pending?.canvas.remove()
      pending = null
    },
    dispose: () => {
      frozen = true
      stopPump()
      pending?.canvas.remove()
      ;(current as Layer).canvas.remove()
    },
  }
}
