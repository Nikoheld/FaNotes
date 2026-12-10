import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { A4_WIDTH_MM, SOURCE_A4_PX } from '../lib/draftingTools'
import type { ConstructionDrawing } from '../lib/aiConstruct/drawing'
import { uiText } from '../i18n'

type Point = { x: number; y: number }

/** A touch that moves this far (screen px) is a scroll, not a tap. */
const TAP_SLOP_PX = 12
/** A touch held longer than this is not a tap. */
const TAP_MAX_MS = 500

/**
 * The placement ghost of an AI construction: the whole figure follows the pointer at true size for the current zoom
 * (it is drawn inside the zoomed board, like the drafting tools). A pen or mouse press places it, a finger only
 * places on a tap (a one-finger scroll moves the page instead). Esc cancels.
 *
 * Positions are measured against `sheet`, the element the ink's 0–1 coordinates refer to (the note paper inline),
 * which can be smaller than the board layer the ghost is drawn in.
 */
export const AiConstructionGhost = memo(function AiConstructionGhost({ drawing, scale, sourceWidth, sheet, onPlace, onCancel }: {
  drawing: ConstructionDrawing
  scale: number
  sourceWidth: number
  sheet: () => HTMLElement | null
  /** Centre of the figure as a normalised sheet point. */
  onPlace: (center: Point) => void
  onCancel: () => void
}) {
  const svgRef = useRef<SVGSVGElement>(null)
  const groupRef = useRef<SVGGElement>(null)
  const [viewport, setViewport] = useState({ width: 1, height: 1 })
  const pointerRef = useRef<Point | null>(null)
  const latest = useRef({ onPlace, onCancel, sheet }); latest.current = { onPlace, onCancel, sheet }

  useLayoutEffect(() => {
    const node = svgRef.current
    if (!node) return undefined
    const measure = () => setViewport((current) => {
      const width = Math.max(1, node.clientWidth); const height = Math.max(1, node.clientHeight)
      return Math.abs(current.width - width) < 0.5 && Math.abs(current.height - height) < 0.5 ? current : { width, height }
    })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const cx = (drawing.bounds.minX + drawing.bounds.maxX) / 2
  const cy = (drawing.bounds.minY + drawing.bounds.maxY) / 2
  /** SVG transform that puts the figure's centre under a screen point, at true size on the sheet. */
  const transformAt = (client: Point): string => {
    const svg = svgRef.current?.getBoundingClientRect()
    const page = (latest.current.sheet() ?? svgRef.current)?.getBoundingClientRect()
    if (!svg || !page) return ''
    const screenPerUnit = svg.width / Math.max(1, viewport.width)
    const screenPerMm = page.width / Math.max(1, sourceWidth) * SOURCE_A4_PX / A4_WIDTH_MM
    const unitsPerMm = screenPerMm / Math.max(1e-6, screenPerUnit) * scale
    return `translate(${(client.x - svg.left) / screenPerUnit} ${(client.y - svg.top) / screenPerUnit}) scale(${unitsPerMm}) translate(${-cx} ${-cy})`
  }
  const transformRef = useRef(transformAt)
  transformRef.current = transformAt

  // Window listeners in the capture phase: the ink layer may lie under the text editor (keyboard mode), so the ghost
  // takes the pointer before anything on the page sees it. Scrolling and zooming stay as they are.
  useEffect(() => {
    const onSheet = (event: MouseEvent): Point | null => {
      const rect = (latest.current.sheet() ?? svgRef.current)?.getBoundingClientRect()
      if (!rect || event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) return null
      const target = event.target instanceof Element ? event.target : null
      // Menus, toasts and dialogs above the page keep their clicks.
      if (target?.closest('.ai-actions-card, .ai-actions-menu, .toast, [role="dialog"], [role="menu"]')) return null
      return { x: (event.clientX - rect.left) / Math.max(1, rect.width), y: (event.clientY - rect.top) / Math.max(1, rect.height) }
    }
    const swallow = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation() }
    let swallowClick = false
    // A finger may be about to scroll or pinch the page: its events go on to the board (which pans) and only a tap
    // (a short press that stays put) places. Pen and mouse place on press.
    let tap: { id: number; x: number; y: number; at: number } | null = null
    const onMove = (event: PointerEvent) => {
      if (tap && event.pointerId === tap.id && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) >= TAP_SLOP_PX) tap = null
      if (!onSheet(event)) return
      pointerRef.current = { x: event.clientX, y: event.clientY }
      groupRef.current?.setAttribute('transform', transformRef.current(pointerRef.current))
    }
    const onDown = (event: PointerEvent) => {
      if (event.pointerType === 'touch') {
        // A second finger makes it a pinch, never a tap.
        tap = event.isPrimary && onSheet(event) ? { id: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp } : null
        return
      }
      if (event.button > 0) return
      const point = onSheet(event)
      if (!point) return
      swallow(event)
      swallowClick = true
      latest.current.onPlace(point)
    }
    const onUp = (event: PointerEvent) => {
      if (!tap || event.pointerId !== tap.id) return
      const start = tap
      tap = null
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) >= TAP_SLOP_PX || event.timeStamp - start.at > TAP_MAX_MS) return
      const point = onSheet(event)
      if (!point) return
      swallow(event)
      // The compatibility mouse events of the tap must not reach the page either.
      swallowClick = true
      pointerRef.current = { x: event.clientX, y: event.clientY }
      latest.current.onPlace(point)
    }
    const onCancelPointer = (event: PointerEvent) => { if (tap && event.pointerId === tap.id) tap = null }
    const onMouse = (event: MouseEvent) => {
      if (!swallowClick) return
      swallow(event)
      if (event.type === 'click') swallowClick = false
    }
    const onMenu = (event: MouseEvent) => { if (onSheet(event)) { swallow(event); latest.current.onCancel() } }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault(); event.stopPropagation()
      latest.current.onCancel()
    }
    const listeners: Array<[string, (event: never) => void]> = [['pointermove', onMove], ['pointerdown', onDown], ['pointerup', onUp], ['pointercancel', onCancelPointer], ['mousedown', onMouse], ['mouseup', onMouse], ['click', onMouse], ['contextmenu', onMenu], ['keydown', onKey]]
    for (const [type, listener] of listeners) window.addEventListener(type, listener as EventListener, true)
    document.body.classList.add('is-placing-ai-construction')
    return () => {
      for (const [type, listener] of listeners) window.removeEventListener(type, listener as EventListener, true)
      document.body.classList.remove('is-placing-ai-construction')
    }
  }, [])

  // Until the pointer moves over the page the ghost waits in the middle of the visible part of the sheet.
  useLayoutEffect(() => {
    let at = pointerRef.current
    if (!at) {
      const rect = (sheet() ?? svgRef.current)?.getBoundingClientRect()
      if (!rect) return
      at = { x: (Math.max(rect.left, 0) + Math.min(rect.right, window.innerWidth)) / 2, y: (Math.max(rect.top, 0) + Math.min(rect.bottom, window.innerHeight)) / 2 }
    }
    groupRef.current?.setAttribute('transform', transformAt(at))
  })

  const paths = useMemo(() => drawing.items.map((item, index) => (
    <polyline
      key={index}
      points={item.points.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}
      fill="none"
      stroke={item.role === 'construction' ? 'var(--text-muted, #8a93a3)' : 'var(--accent, #2a6f97)'}
      strokeWidth={item.role === 'construction' ? 1 : 1.8}
      strokeDasharray={item.role === 'construction' ? '4 3' : undefined}
      strokeLinecap="round"
      strokeLinejoin="round"
      vectorEffect="non-scaling-stroke"
    />
  )), [drawing])

  return (
    <svg
      ref={svgRef}
      className="lw-ai-construction-ghost"
      data-ai-construction-ghost=""
      role="img"
      aria-label={uiText('Konstruktion platzieren: klicken zum Einfügen, Esc bricht ab', 'Place the construction: click to insert, Esc cancels')}
      width="100%"
      height="100%"
      viewBox={`0 0 ${viewport.width} ${viewport.height}`}
      preserveAspectRatio="none"
      style={{ position: 'absolute', inset: 0, zIndex: 7, overflow: 'visible', pointerEvents: 'none' }}
    >
      <g ref={groupRef} opacity={0.75}>{paths}</g>
    </svg>
  )
})
