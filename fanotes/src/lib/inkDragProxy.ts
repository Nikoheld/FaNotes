// A lasso drag moves a cached bitmap of the selected strokes with a CSS transform and commits the real
// transform once on pointerup. Without it every pointermove rebuilt the point arrays and repainted the whole
// page, which stalled the drag on a page with hundreds of strokes (and worst after a duplicate, which doubles them).
import type { MarkerCoverage } from './inkStrokePaint'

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
  dx: Math.max(-bounds.minX, Math.min(1 - bounds.maxX, dx)),
  dy: Math.max(-bounds.minY, Math.min(8 - bounds.maxY, dy)),
})

/** Largest bitmap the proxy may hold (device pixels). */
const MAX_PROXY_PIXELS = 16_000_000
/** Space around the ink (CSS px) so wide pens and soft edges are not cut off. */
const PROXY_MARGIN_PX = 28
/** Strokes painted per task: keeps every task short on a heavy selection. */
const PROXY_SLICE_MS = 8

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
}

export type InkDragProxy = {
  bounds: ProxyBounds
  /** Paints the next slice of strokes; true once all are on the bitmap. */
  step: () => boolean
  isPainted: () => boolean
  /** Show the bitmap over the page (it must be painted first). */
  show: () => void
  translate: (dx: number, dy: number) => void
  /** Scales about the page point (anchorX, anchorY); a negative factor mirrors. */
  scale: (anchorX: number, anchorY: number, scaleX: number, scaleY: number) => void
  dispose: () => void
}

export const createInkDragProxy = (options: InkDragProxyOptions): InkDragProxy | null => {
  const { host, strokes, indexes } = options
  const bounds = proxyBoundsOf(strokes, indexes)
  const cssWidth = host.clientWidth
  const cssHeight = host.clientHeight
  if (!bounds || !(cssWidth > 0) || !(cssHeight > 0)) return null
  const padX = PROXY_MARGIN_PX / cssWidth
  const padY = PROXY_MARGIN_PX / cssHeight
  const left = bounds.minX - padX
  const top = bounds.minY - padY
  const boxWidth = (bounds.maxX - bounds.minX + padX * 2) * cssWidth
  const boxHeight = (bounds.maxY - bounds.minY + padY * 2) * cssHeight
  let scale = Math.max(0.25, options.scale)
  if (boxWidth * boxHeight * scale * scale > MAX_PROXY_PIXELS) scale = Math.sqrt(MAX_PROXY_PIXELS / (boxWidth * boxHeight))
  const canvas = host.ownerDocument.createElement('canvas')
  canvas.width = Math.max(1, Math.ceil(boxWidth * scale))
  canvas.height = Math.max(1, Math.ceil(boxHeight * scale))
  const context = canvas.getContext('2d')
  if (!context) return null
  canvas.className = 'lw-drag-proxy'
  canvas.setAttribute('aria-hidden', 'true')
  Object.assign(canvas.style, {
    position: 'absolute',
    left: `${left * 100}%`,
    top: `${top * 100}%`,
    width: `${boxWidth}px`,
    height: `${boxHeight}px`,
    pointerEvents: 'none',
    zIndex: '1',
    willChange: 'transform',
    visibility: 'hidden',
  })
  const originX = (anchorX: number) => (anchorX - left) * cssWidth
  const originY = (anchorY: number) => (anchorY - top) * cssHeight
  const selected = indexes.flatMap((index) => (strokes[index] ? [strokes[index]] : []))
  const coverage = selected.some((stroke) => options.needsCoverage(stroke as never)) ? options.createCoverage(canvas.width, canvas.height) : null
  const pageWidth = cssWidth * scale
  const pageHeight = cssHeight * scale
  let next = 0
  host.insertBefore(canvas, host.firstChild)
  return {
    bounds,
    step: () => {
      const started = performance.now()
      context.save()
      context.setTransform(1, 0, 0, 1, -left * pageWidth, -top * pageHeight)
      try {
        while (next < selected.length) {
          options.draw(context, selected[next] as never, pageWidth, pageHeight, cssWidth, coverage)
          next += 1
          if (performance.now() - started >= PROXY_SLICE_MS) break
        }
      } finally {
        context.restore()
      }
      return next >= selected.length
    },
    isPainted: () => next >= selected.length,
    show: () => { canvas.style.visibility = 'visible' },
    translate: (dx, dy) => {
      canvas.style.transformOrigin = '0 0'
      canvas.style.transform = dx || dy ? `translate(${dx * cssWidth}px, ${dy * cssHeight}px)` : ''
    },
    scale: (anchorX, anchorY, scaleX, scaleY) => {
      canvas.style.transformOrigin = `${originX(anchorX)}px ${originY(anchorY)}px`
      canvas.style.transform = `scale(${scaleX}, ${scaleY})`
    },
    dispose: () => { canvas.remove() },
  }
}
