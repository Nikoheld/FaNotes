import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Maximize2 } from 'lucide-react'
import { TabletRenderer, warmGpu, type Vec3 } from '../lib/tabletGL'
import { buildTabletScene, hexToRgb, PART_PREFIX } from '../lib/tabletScene'
import type { PenModel, TabletModel } from '../lib/tabletCatalog'

export type StageLabel = {
  control: string
  /** Name of the key, ring or button. */
  title: string
  /** What it does now; empty when nothing is bound. */
  action: string
}

type Props = {
  model: TabletModel
  pen: PenModel
  labels: StageLabel[]
  selected: string | null
  hovered: string | null
  onSelect: (control: string) => void
  onHover: (control: string | null) => void
  /** Forces the flat view (used by checks and when WebGL is missing). */
  forceFlat?: boolean
  onRendererState?: (state: '3d' | '2d') => void
}

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

const cssColor = (name: string, fallback: Vec3): Vec3 => {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  if (/^#[\da-f]{3}([\da-f]{3})?$/i.test(value)) return hexToRgb(value)
  const match = /rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(value)
  return match ? [Number(match[1]) / 255, Number(match[2]) / 255, Number(match[3]) / 255] : fallback
}

const luminance = (color: Vec3) => 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2]

const stagePalette = () => {
  const panel = cssColor('--panel', [0.12, 0.13, 0.16])
  const accent = cssColor('--accent', [0.16, 0.44, 0.59])
  const dark = luminance(panel) < 0.5
  return dark
    ? { sky: [0.62, 0.68, 0.8] as Vec3, ground: [0.16, 0.17, 0.2] as Vec3, keyColor: [1, 0.96, 0.9] as Vec3, accent }
    : { sky: [0.85, 0.89, 0.96] as Vec3, ground: [0.42, 0.44, 0.48] as Vec3, keyColor: [1, 0.98, 0.94] as Vec3, accent }
}

type Placed = { control: string; x: number; y: number }

/** Spreads callout chips into two columns beside the model so they never overlap. */
const placeChips = (anchors: Placed[], width: number, height: number) => {
  const centre = width / 2
  const left = anchors.filter((a) => a.x < centre).sort((a, b) => a.y - b.y)
  const right = anchors.filter((a) => a.x >= centre).sort((a, b) => a.y - b.y)
  const spread = (items: Placed[]) => {
    const gap = Math.max(22, Math.min(32, (height - 24) / Math.max(1, items.length)))
    const ys: number[] = []
    items.forEach((item, i) => {
      const wanted = item.y
      ys.push(i === 0 ? Math.max(14, wanted) : Math.max(wanted, ys[i - 1] + gap))
    })
    // Pull the stack back up when it ran past the bottom edge.
    for (let i = ys.length - 1; i >= 0; i -= 1) {
      const limit = i === ys.length - 1 ? height - 14 : ys[i + 1] - gap
      ys[i] = Math.min(ys[i], limit)
    }
    return items.map((item, i) => ({ control: item.control, ax: item.x, ay: item.y, cy: ys[i] }))
  }
  return { left: spread(left), right: spread(right) }
}

export function TabletStage({ model, pen, labels, selected, hovered, onSelect, onHover, forceFlat, onRendererState }: Props) {
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const linesRef = useRef<SVGSVGElement>(null)
  const chipRefs = useRef(new Map<string, HTMLElement>())
  const rendererRef = useRef<TabletRenderer | null>(null)
  const sceneRef = useRef<ReturnType<typeof buildTabletScene> | null>(null)
  const goalRef = useRef({ yaw: -0.5, pitch: 0.62, distance: 600 })
  const frameRef = useRef(0)
  const sizeRef = useRef({ w: 1, h: 1 })
  const labelsRef = useRef(labels)
  labelsRef.current = labels
  const [flat, setFlat] = useState(Boolean(forceFlat))
  const [sceneTick, setSceneTick] = useState(0)
  const flatAnchorsRef = useRef<Record<string, { x: number; y: number }>>({})

  const scene = useMemo(() => buildTabletScene(model, pen), [model, pen])
  sceneRef.current = scene

  const layoutChips = useCallback(() => {
    const renderer = rendererRef.current
    const current = sceneRef.current
    const lines = linesRef.current
    const { w, h } = sizeRef.current
    if (!current || !lines) return
    const placed: Placed[] = []
    for (const label of labelsRef.current) {
      let point: { x: number; y: number } | undefined
      if (renderer && !flat) {
        const anchor = current.anchors[label.control]
        if (anchor) point = renderer.project(anchor)
      } else {
        point = flatAnchorsRef.current[label.control]
      }
      if (point) placed.push({ control: label.control, x: point.x, y: point.y })
    }
    const { left, right } = placeChips(placed, w, h)
    let paths = ''
    const apply = (items: typeof left, side: 'left' | 'right') => {
      for (const item of items) {
        const chip = chipRefs.current.get(item.control)
        if (!chip) continue
        chip.style.top = `${item.cy - 12}px`
        chip.dataset.side = side
        if (side === 'left') { chip.style.left = '10px'; chip.style.right = 'auto' } else { chip.style.right = '10px'; chip.style.left = 'auto' }
        chip.style.visibility = 'visible'
        const edge = side === 'left' ? 10 + chip.offsetWidth : w - 10 - chip.offsetWidth
        paths += `M${edge},${item.cy} L${item.ax},${item.ay} `
      }
    }
    apply(left, 'left')
    apply(right, 'right')
    lines.querySelector('path')?.setAttribute('d', paths)
    lines.querySelector('[data-anchors]')?.replaceChildren(...placed.map((p) => {
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
      dot.setAttribute('cx', String(p.x)); dot.setAttribute('cy', String(p.y)); dot.setAttribute('r', '3.2')
      dot.setAttribute('class', 'pen-anchor-dot')
      return dot
    }))
  }, [flat])

  const draw = useCallback(() => {
    frameRef.current = 0
    const renderer = rendererRef.current
    if (!renderer) return
    const camera = renderer.camera
    const goal = goalRef.current
    const ease = reducedMotion() ? 1 : 0.2
    const dYaw = goal.yaw - camera.yaw
    const dPitch = goal.pitch - camera.pitch
    const dDist = goal.distance - camera.distance
    camera.yaw += dYaw * ease
    camera.pitch += dPitch * ease
    camera.distance += dDist * ease
    renderer.render()
    layoutChips()
    if (Math.abs(dYaw) > 0.0008 || Math.abs(dPitch) > 0.0008 || Math.abs(dDist) > 0.05) frameRef.current = requestAnimationFrame(draw)
  }, [layoutChips])

  const invalidate = useCallback(() => {
    if (!frameRef.current) frameRef.current = requestAnimationFrame(draw)
  }, [draw])

  // Renderer lifetime: created once WebGL works, otherwise the flat view takes over.
  useEffect(() => {
    if (forceFlat) { setFlat(true); onRendererState?.('2d'); return undefined }
    const canvas = canvasRef.current
    if (!canvas) return undefined
    let renderer: TabletRenderer | null = null
    let disposed = false
    let ready = false
    let timer = 0
    const stage = stageRef.current
    const resize = () => {
      if (!stage || !ready || !renderer) return
      const rect = stage.getBoundingClientRect()
      sizeRef.current = { w: rect.width, h: rect.height }
      renderer.resize(rect.width, rect.height, window.devicePixelRatio || 1)
      invalidate()
    }
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null
    if (stage) observer?.observe(stage)
    const fallBack = () => { setFlat(true); onRendererState?.('2d') }
    // The context and the shader compile are each a heavy step: warm the GPU in a worker first, then create the
    // context and compile in separate tasks, so the dialog never freezes while it opens.
    void warmGpu().then(() => {
      if (disposed) return
      try {
        renderer = new TabletRenderer(canvas)
      } catch {
        fallBack()
        return
      }
      renderer.palette = stagePalette()
      timer = window.setTimeout(() => {
        if (disposed || !renderer) return
        try {
          renderer.init()
        } catch {
          fallBack()
          return
        }
        ready = true
        rendererRef.current = renderer
        onRendererState?.('3d')
        setSceneTick((tick) => tick + 1)
        resize()
      }, 0)
    })
    const lost = () => fallBack()
    canvas.addEventListener('webglcontextlost', lost)
    return () => {
      disposed = true
      window.clearTimeout(timer)
      canvas.removeEventListener('webglcontextlost', lost)
      observer?.disconnect()
      if (frameRef.current) cancelAnimationFrame(frameRef.current)
      frameRef.current = 0
      renderer?.dispose()
      rendererRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forceFlat])

  // A new tablet or pen: upload its meshes and fly the camera to a good first view.
  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer) return
    renderer.setScene(scene.parts)
    renderer.camera.target = scene.center
    const distance = scene.radius * 4.2
    const goal = { yaw: -0.3, pitch: 0.78, distance }
    goalRef.current = goal
    if (reducedMotion()) Object.assign(renderer.camera, goal)
    else Object.assign(renderer.camera, { yaw: -1.0, pitch: 0.95, distance: distance * 1.18 })
    invalidate()
  }, [scene, invalidate, flat, sceneTick])

  useEffect(() => {
    const renderer = rendererRef.current
    if (!renderer) return
    renderer.selected = selected ? `${PART_PREFIX}${selected}` : null
    renderer.hover = hovered ? `${PART_PREFIX}${hovered}` : null
    invalidate()
  }, [selected, hovered, invalidate])

  useEffect(() => { invalidate() }, [labels, invalidate, flat])

  // Pointer: drag to rotate, wheel or pinch to zoom, hover to highlight, click to choose.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || flat) return undefined
    const pointers = new Map<number, { x: number; y: number }>()
    let moved = 0
    let downAt = 0
    let pinch = 0
    const local = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top }
    }
    const controlAt = (event: PointerEvent) => {
      const point = local(event)
      const id = rendererRef.current?.pick(point.x, point.y) ?? null
      return id && id.startsWith(PART_PREFIX) ? id.slice(PART_PREFIX.length) : null
    }
    const clampGoal = () => {
      const goal = goalRef.current
      goal.pitch = Math.max(0.08, Math.min(1.45, goal.pitch))
      const radius = sceneRef.current?.radius ?? 200
      goal.distance = Math.max(radius * 1.2, Math.min(radius * 9, goal.distance))
    }
    const onDown = (event: PointerEvent) => {
      canvas.setPointerCapture(event.pointerId)
      pointers.set(event.pointerId, local(event))
      moved = 0
      downAt = performance.now()
      if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y) }
    }
    const onMove = (event: PointerEvent) => {
      const previous = pointers.get(event.pointerId)
      const point = local(event)
      if (!previous) {
        const control = controlAt(event)
        canvas.style.cursor = control ? 'pointer' : 'grab'
        onHover(control)
        return
      }
      pointers.set(event.pointerId, point)
      const goal = goalRef.current
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()]
        const span = Math.hypot(a.x - b.x, a.y - b.y)
        if (pinch > 0 && span > 0) goal.distance *= pinch / span
        pinch = span
        moved += 10
      } else {
        const dx = point.x - previous.x
        const dy = point.y - previous.y
        moved += Math.abs(dx) + Math.abs(dy)
        goal.yaw -= dx * 0.008
        goal.pitch += dy * 0.006
        canvas.style.cursor = 'grabbing'
      }
      clampGoal()
      const renderer = rendererRef.current
      if (renderer && reducedMotion()) Object.assign(renderer.camera, goal)
      invalidate()
    }
    const onUp = (event: PointerEvent) => {
      const wasOnly = pointers.size === 1
      pointers.delete(event.pointerId)
      pinch = 0
      canvas.style.cursor = 'grab'
      if (wasOnly && moved < 6 && performance.now() - downAt < 600) {
        const control = controlAt(event)
        if (control) onSelect(control)
      }
    }
    const onLeave = () => { if (!pointers.size) onHover(null) }
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      goalRef.current.distance *= Math.exp(event.deltaY * 0.0012)
      clampGoal()
      invalidate()
    }
    const onKey = (event: KeyboardEvent) => {
      const goal = goalRef.current
      if (event.key === 'ArrowLeft') goal.yaw += 0.12
      else if (event.key === 'ArrowRight') goal.yaw -= 0.12
      else if (event.key === 'ArrowUp') goal.pitch += 0.08
      else if (event.key === 'ArrowDown') goal.pitch -= 0.08
      else if (event.key === '+' || event.key === '=') goal.distance *= 0.88
      else if (event.key === '-') goal.distance /= 0.88
      else return
      event.preventDefault()
      clampGoal()
      invalidate()
    }
    canvas.addEventListener('pointerdown', onDown)
    canvas.addEventListener('pointermove', onMove)
    canvas.addEventListener('pointerup', onUp)
    canvas.addEventListener('pointercancel', onUp)
    canvas.addEventListener('pointerleave', onLeave)
    canvas.addEventListener('wheel', onWheel, { passive: false })
    canvas.addEventListener('keydown', onKey)
    return () => {
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('pointercancel', onUp)
      canvas.removeEventListener('pointerleave', onLeave)
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('keydown', onKey)
    }
  }, [flat, invalidate, onHover, onSelect])

  const resetView = () => {
    const goal = goalRef.current
    goal.yaw = -0.3
    goal.pitch = 0.78
    goal.distance = (sceneRef.current?.radius ?? 200) * 4.2
    const renderer = rendererRef.current
    if (renderer && reducedMotion()) Object.assign(renderer.camera, goal)
    invalidate()
  }

  // Flat view: the same layout from above; also measures its own anchors for the callouts.
  const flatView = useMemo(() => {
    if (!flat) return null
    const { w, h } = model.body
    // The pen lies under the tablet, so the callout columns on both sides never cover it.
    const penLen = pen.length * 1.1
    const penY = h / 2 + 34
    const contentW = Math.max(w, penLen)
    const extra = contentW * 0.5
    return { box: { x: -contentW / 2 - extra, y: -h / 2 - 20, w: contentW + extra * 2, h: h + 90 }, penY, penLen }
  }, [flat, model, pen])

  useEffect(() => {
    if (!flat || !flatView || !stageRef.current) return undefined
    const stage = stageRef.current
    const measure = () => {
      const rect = stage.getBoundingClientRect()
      sizeRef.current = { w: rect.width, h: rect.height }
      const scale = Math.min(rect.width / flatView.box.w, rect.height / flatView.box.h)
      const ox = rect.width / 2 - (flatView.box.x + flatView.box.w / 2) * scale
      const oy = rect.height / 2 - (flatView.box.y + flatView.box.h / 2) * scale
      const anchors: Record<string, { x: number; y: number }> = {}
      for (const key of model.keys) anchors[key.id] = { x: ox + key.x * scale, y: oy + key.y * scale }
      for (const ring of model.rings) {
        anchors[ring.up] = { x: ox + (ring.x + (ring.kind === 'ring' ? 0 : ring.r * 0.55)) * scale, y: oy + (ring.y + (ring.kind === 'ring' ? -ring.r * 0.78 : 0)) * scale }
        anchors[ring.down] = { x: ox + (ring.x - (ring.kind === 'ring' ? 0 : ring.r * 0.55)) * scale, y: oy + (ring.y + (ring.kind === 'ring' ? ring.r * 0.78 : 0)) * scale }
        if (ring.button) anchors[ring.button] = { x: ox + ring.x * scale, y: oy + ring.y * scale }
      }
      const penLeft = -flatView.penLen / 2
      pen.buttons.forEach((button) => { anchors[button.control] = { x: ox + (penLeft + button.at * flatView.penLen) * scale, y: oy + flatView.penY * scale } })
      if (pen.eraserEnd) anchors['pen-eraser'] = { x: ox + (penLeft + flatView.penLen - 7) * scale, y: oy + flatView.penY * scale }
      flatAnchorsRef.current = anchors
      layoutChips()
    }
    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    observer?.observe(stage)
    return () => observer?.disconnect()
  }, [flat, flatView, model, pen, labels, layoutChips])

  const flatParts = flatView && (() => {
    const { w, h } = model.body
    const penLen = flatView.penLen
    return (
      <svg className="pen-flat" viewBox={`${flatView.box.x} ${flatView.box.y} ${flatView.box.w} ${flatView.box.h}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={`${model.brand} ${model.name}`}>
        <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={model.body.radius + 4} className="pen-flat-body" style={{ fill: model.color }} />
        {model.area.w > 0 && <rect x={model.area.x - model.area.w / 2} y={model.area.y - model.area.h / 2} width={model.area.w} height={model.area.h} rx={3} className={`pen-flat-area ${model.kind}`} />}
        {model.keys.map((key) => (
          <g key={key.id} className={`pen-flat-key ${selected === key.id ? 'is-selected' : ''} ${hovered === key.id ? 'is-hover' : ''}`} data-control={key.id} onClick={() => onSelect(key.id)} onPointerEnter={() => onHover(key.id)} onPointerLeave={() => onHover(null)}>
            {key.shape === 'round' ? <circle cx={key.x} cy={key.y} r={key.w / 2} /> : <rect x={key.x - key.w / 2} y={key.y - key.h / 2} width={key.w} height={key.h} rx={2} />}
          </g>
        ))}
        {model.rings.map((ring) => (
          <g key={`${ring.up}${ring.down}`}>
            {([[ring.up, true], [ring.down, false]] as const).map(([id, upper]) => (
              <path
                key={id}
                className={`pen-flat-ring ${selected === id ? 'is-selected' : ''} ${hovered === id ? 'is-hover' : ''}`}
                data-control={id}
                d={ring.kind === 'ring'
                  ? `M${ring.x - ring.r},${ring.y} A${ring.r},${ring.r} 0 0 ${upper ? 1 : 0} ${ring.x + ring.r},${ring.y} L${ring.x + ring.r * 0.56},${ring.y} A${ring.r * 0.56},${ring.r * 0.56} 0 0 ${upper ? 0 : 1} ${ring.x - ring.r * 0.56},${ring.y} Z`
                  : `M${ring.x},${ring.y - ring.r} A${ring.r},${ring.r} 0 0 ${upper ? 1 : 0} ${ring.x},${ring.y + ring.r} Z`}
                onClick={() => onSelect(id)}
                onPointerEnter={() => onHover(id)}
                onPointerLeave={() => onHover(null)}
              />
            ))}
            {ring.button && <circle className={`pen-flat-key ${selected === ring.button ? 'is-selected' : ''}`} data-control={ring.button} cx={ring.x} cy={ring.y} r={ring.r * 0.38} onClick={() => onSelect(ring.button!)} />}
          </g>
        ))}
        <g transform={`translate(${-penLen / 2} ${flatView.penY})`}>
          <rect x={0} y={-6.5} width={penLen} height={13} rx={6.5} className="pen-flat-pen" style={{ fill: pen.color }} />
          {pen.buttons.map((button) => (
            <rect key={button.control} data-control={button.control} className={`pen-flat-key ${selected === button.control ? 'is-selected' : ''} ${hovered === button.control ? 'is-hover' : ''}`} x={button.at * penLen - 7} y={-3.2} width={14} height={6.4} rx={3} onClick={() => onSelect(button.control)} onPointerEnter={() => onHover(button.control)} onPointerLeave={() => onHover(null)} />
          ))}
          {pen.eraserEnd && <rect data-control="pen-eraser" className={`pen-flat-key ${selected === 'pen-eraser' ? 'is-selected' : ''} ${hovered === 'pen-eraser' ? 'is-hover' : ''}`} x={penLen - 16} y={-6.5} width={16} height={13} rx={5} onClick={() => onSelect('pen-eraser')} onPointerEnter={() => onHover('pen-eraser')} onPointerLeave={() => onHover(null)} />}
        </g>
      </svg>
    )
  })()

  return (
    <div className="pen-stage" ref={stageRef} data-renderer={flat ? '2d' : '3d'}>
      {!flat && (
        <canvas
          ref={canvasRef}
          className="pen-stage-canvas"
          tabIndex={0}
          aria-label="3D-Ansicht des Tabletts und des Stifts. Pfeiltasten drehen, Plus und Minus zoomen."
          data-testid="pen-stage-canvas"
        />
      )}
      {flat && flatParts}
      <svg className="pen-stage-lines" ref={linesRef} aria-hidden="true">
        <path className="pen-stage-line" />
        <g data-anchors="" />
      </svg>
      {labels.map((label) => (
        <button
          key={label.control}
          type="button"
          ref={(node) => { if (node) chipRefs.current.set(label.control, node); else chipRefs.current.delete(label.control) }}
          className={`pen-chip ${selected === label.control ? 'is-selected' : ''} ${hovered === label.control ? 'is-hover' : ''} ${label.action ? '' : 'is-empty'}`}
          data-control={label.control}
          style={{ visibility: 'hidden' }}
          onClick={() => onSelect(label.control)}
          onPointerEnter={() => onHover(label.control)}
          onPointerLeave={() => onHover(null)}
        >
          <span className="pen-chip-title">{label.title}</span>
          {label.action && <span className="pen-chip-action">{label.action}</span>}
        </button>
      ))}
      {!flat && <button type="button" className="pen-stage-reset" onClick={resetView} title="Ansicht zurücksetzen" aria-label="Ansicht zurücksetzen"><Maximize2 size={15} aria-hidden="true" /></button>}
    </div>
  )
}
