/**
 * Screen-space laser pointer. Samples are CSS pixels (the size never follows the page zoom).
 * Nothing here is ink and nothing here touches the note.
 *
 * What is drawn in one go stays while the person keeps drawing and fades as one piece a moment
 * after the pen rests. A hovering or resting pointer is a plain dot. Nothing runs at rest: the
 * trail is repainted in an animation frame only when new points arrived, and the fade is a CSS
 * opacity transition on the whole layer.
 */

export type LaserPoint = { x: number; y: number }

/** Milliseconds the finished trail stays fully visible after the last movement. */
export const LASER_HOLD_MS = 1000
/** Milliseconds the whole trail takes to fade out. */
export const LASER_FADE_MS = 600
const LASER_MIN_STEP = 1.5
const LASER_MAX_POINTS = 1600

export type LaserColor = { id: string; label: string; hex: string }
export const LASER_COLORS: readonly LaserColor[] = [
  { id: 'red', label: 'Rot', hex: '#ff2d2d' },
  { id: 'green', label: 'Grün', hex: '#19d65c' },
  { id: 'blue', label: 'Blau', hex: '#2f84ff' },
  { id: 'yellow', label: 'Gelb', hex: '#ffd60a' },
]
const LASER_COLOR_KEY = 'fanotes.laserColor'

export const laserColorById = (id: string | null | undefined) => LASER_COLORS.find((color) => color.id === id) ?? LASER_COLORS[0]

export const loadLaserColorId = (): string => {
  try { return laserColorById(globalThis.localStorage?.getItem(LASER_COLOR_KEY)).id } catch { return LASER_COLORS[0].id }
}
export const saveLaserColorId = (id: string) => {
  try { globalThis.localStorage?.setItem(LASER_COLOR_KEY, id) } catch { /* the choice just is not kept */ }
}

const rgba = (hex: string, alpha: number) => {
  const value = Number.parseInt(hex.slice(1), 16)
  return `rgba(${(value >> 16) & 255},${(value >> 8) & 255},${value & 255},${alpha})`
}

/**
 * The strokes of one burst of drawing and when it was last touched. Pure: the caller passes `now`.
 * A press after the fade began starts a fresh trail; a press while the trail still holds adds to it.
 */
export class LaserTrail {
  strokes: LaserPoint[][] = []
  lastActivity = 0
  fading = false
  private count = 0

  get empty() { return this.count === 0 }

  clear() {
    this.strokes = []
    this.count = 0
    this.fading = false
  }

  /** A new stroke starts at (x, y). Returns true when an old, fading trail was dropped. */
  begin(x: number, y: number, now: number) {
    const dropped = this.fading
    if (dropped) this.clear()
    this.strokes.push([{ x, y }])
    this.count += 1
    this.lastActivity = now
    return dropped
  }

  /** Adds a point to the current stroke; skips jitter below the minimum step. True when a point was kept. */
  add(x: number, y: number, now: number) {
    const stroke = this.strokes[this.strokes.length - 1]
    if (!stroke || this.fading) return false
    const last = stroke[stroke.length - 1]
    if (Math.hypot(x - last.x, y - last.y) < LASER_MIN_STEP) return false
    stroke.push({ x, y })
    this.count += 1
    this.lastActivity = now
    if (this.count > LASER_MAX_POINTS) this.thin()
    return true
  }

  /** The pen rested for the hold time and the trail is not yet fading. */
  restDue(now: number) {
    return !this.empty && !this.fading && now - this.lastActivity >= LASER_HOLD_MS
  }

  /** Drops every second point of the oldest strokes; the shape stays, the memory shrinks. */
  private thin() {
    let removed = 0
    for (const stroke of this.strokes) {
      if (stroke.length < 6) continue
      const kept = stroke.filter((_, index) => index === 0 || index === stroke.length - 1 || index % 2 === 0)
      removed += stroke.length - kept.length
      stroke.length = 0
      stroke.push(...kept)
      if (this.count - removed <= LASER_MAX_POINTS * 0.7) break
    }
    this.count -= removed
  }
}

type LaserContext = {
  clearRect: (x: number, y: number, width: number, height: number) => void
  beginPath: () => void
  moveTo: (x: number, y: number) => void
  lineTo: (x: number, y: number) => void
  quadraticCurveTo: (cx: number, cy: number, x: number, y: number) => void
  stroke: () => void
  save?: () => void
  restore?: () => void
  setTransform?: (a: number, b: number, c: number, d: number, e: number, f: number) => void
  strokeStyle?: string | CanvasGradient | CanvasPattern
  lineWidth?: number
  lineCap?: CanvasLineCap
  lineJoin?: CanvasLineJoin
}

export type LaserCanvas = {
  width: number
  height: number
  getContext: (kind: '2d') => LaserContext | null
}

/** One smooth path through the points: quadratic curves between midpoints, so no corners at fast pen speed. */
export const traceLaserPath = (context: Pick<LaserContext, 'beginPath' | 'moveTo' | 'lineTo' | 'quadraticCurveTo'>, points: readonly LaserPoint[]) => {
  context.beginPath()
  if (points.length === 1) {
    // A tap: a zero-length segment with round caps is a dot.
    context.moveTo(points[0].x, points[0].y)
    context.lineTo(points[0].x + 0.01, points[0].y)
    return
  }
  context.moveTo(points[0].x, points[0].y)
  if (points.length === 2) {
    context.lineTo(points[1].x, points[1].y)
    return
  }
  for (let index = 1; index < points.length - 1; index += 1) {
    const point = points[index]
    const next = points[index + 1]
    context.quadraticCurveTo(point.x, point.y, (point.x + next.x) / 2, (point.y + next.y) / 2)
  }
  const last = points[points.length - 1]
  context.lineTo(last.x, last.y)
}

/** Passes from the wide soft glow to the bright core; each is one path, so nothing builds up at joints. */
const trailPasses = (hex: string) => [
  { width: 17, style: rgba(hex, 0.16) },
  { width: 10, style: rgba(hex, 0.26) },
  { width: 6.4, style: 'rgba(18,18,28,0.34)' },
  { width: 4.2, style: rgba(hex, 0.98) },
  { width: 1.5, style: 'rgba(255,255,255,0.8)' },
]

/** Repaints the whole trail. The canvas transform is device pixels; the clear runs in identity space. */
export const paintLaserTrail = (canvas: LaserCanvas, strokes: readonly (readonly LaserPoint[])[], hex: string) => {
  const context = canvas.getContext('2d')
  if (!context) return
  context.save?.()
  context.setTransform?.(1, 0, 0, 1, 0, 0)
  context.clearRect(0, 0, canvas.width, canvas.height)
  context.restore?.()
  if (!strokes.length) return
  context.lineCap = 'round'
  context.lineJoin = 'round'
  for (const pass of trailPasses(hex)) {
    context.strokeStyle = pass.style
    context.lineWidth = pass.width
    for (const points of strokes) {
      if (!points.length) continue
      traceLaserPath(context, points)
      context.stroke()
    }
  }
}

export type LaserPointerOptions = {
  getColor: () => string
  /** Optional frame cost report for the performance check. */
  onPaint?: (milliseconds: number, points: number) => void
}

/**
 * The two layers (a trail canvas and a dot) and the timers. `aim` follows the pointer, `press` starts a
 * stroke, `release` ends it, `hide` removes the dot. Everything is driven by events, nothing polls.
 */
export const createLaserPointer = (host: HTMLElement, options: LaserPointerOptions) => {
  const canvas = document.createElement('canvas')
  canvas.className = 'lw-laser-layer'
  canvas.setAttribute('aria-hidden', 'true')
  const dot = document.createElement('div')
  dot.className = 'lw-laser-dot'
  dot.setAttribute('aria-hidden', 'true')
  Object.assign(dot.style, {
    position: 'fixed', left: '0', top: '0', width: '14px', height: '14px', margin: '-7px 0 0 -7px', borderRadius: '50%',
    pointerEvents: 'none', zIndex: '71', opacity: '0', willChange: 'transform',
  })
  host.append(canvas, dot)
  const trail = new LaserTrail()
  let frame = 0
  let restTimer = 0
  let clearTimer = 0
  let pressed = false
  let shownColor = ''

  const colorize = () => {
    const hex = options.getColor()
    if (hex === shownColor) return hex
    shownColor = hex
    dot.style.background = `radial-gradient(circle, #fff 0 26%, ${hex} 30% 100%)`
    dot.style.border = '2px solid rgba(255,255,255,0.95)'
    dot.style.boxShadow = `0 0 0 1px rgba(20,20,30,0.45), 0 0 9px 3px ${rgba(hex, 0.75)}, 0 0 22px 8px ${rgba(hex, 0.35)}`
    return hex
  }
  colorize()

  const resize = () => {
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    const width = Math.max(1, window.innerWidth)
    const height = Math.max(1, window.innerHeight)
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`
    canvas.getContext('2d')?.setTransform(ratio, 0, 0, ratio, 0, 0)
    if (!trail.empty) paint()
  }

  const paint = () => {
    frame = 0
    const started = options.onPaint ? performance.now() : 0
    paintLaserTrail(canvas as LaserCanvas, trail.strokes, colorize())
    if (options.onPaint) options.onPaint(performance.now() - started, trail.strokes.reduce((sum, stroke) => sum + stroke.length, 0))
  }
  const kick = () => { if (!frame) frame = window.requestAnimationFrame(paint) }

  const resetLayer = () => {
    window.clearTimeout(restTimer)
    window.clearTimeout(clearTimer)
    restTimer = 0
    clearTimer = 0
    canvas.style.transition = 'none'
    canvas.style.opacity = '1'
    trail.clear()
    if (frame) { window.cancelAnimationFrame(frame); frame = 0 }
    paintLaserTrail(canvas as LaserCanvas, [], '#000')
  }

  const arm = (ms: number) => {
    if (restTimer) return
    restTimer = window.setTimeout(() => {
      restTimer = 0
      // While the pen is down the trail holds, however long it stands still; the release re-arms.
      if (pressed) return
      const now = performance.now()
      if (trail.restDue(now)) {
        trail.fading = true
        canvas.style.transition = `opacity ${LASER_FADE_MS}ms ease-out`
        canvas.style.opacity = '0'
        clearTimer = window.setTimeout(() => { clearTimer = 0; resetLayer() }, LASER_FADE_MS + 60)
      } else if (!trail.empty && !trail.fading) arm(LASER_HOLD_MS - (now - trail.lastActivity))
    }, Math.max(16, ms))
  }
  const armRest = () => arm(LASER_HOLD_MS)

  const place = (x: number, y: number) => {
    dot.style.transform = `translate3d(${x}px,${y}px,0)`
    dot.style.opacity = '1'
  }

  return {
    resize,
    /** The pointer is at (x, y); `points` are the coalesced samples since the last event (may be empty). */
    aim(x: number, y: number, points?: readonly LaserPoint[]) {
      colorize()
      place(x, y)
      if (!pressed) return
      const now = performance.now()
      // Safety net: a held pen always draws; if the trail is gone or fading, a fresh stroke starts here.
      if (trail.fading || !trail.strokes.length) {
        resetLayer()
        trail.begin(x, y, now)
      }
      let added = false
      if (points?.length) for (const point of points) added = trail.add(point.x, point.y, now) || added
      else added = trail.add(x, y, now)
      if (trail.strokes.length && trail.strokes[trail.strokes.length - 1].length && added) {
        // The head always reaches the dot, so the trail never lags behind it.
        kick()
        armRest()
      }
    },
    press(x: number, y: number) {
      place(x, y)
      pressed = true
      const now = performance.now()
      if (trail.fading) resetLayer()
      trail.begin(x, y, now)
      kick()
      armRest()
    },
    release() {
      pressed = false
      trail.lastActivity = performance.now()
      armRest()
    },
    hide() {
      pressed = false
      dot.style.opacity = '0'
    },
    /** Pointer lost (window blur, left the sheet): the dot goes, the trail still fades on its own. */
    get pressed() { return pressed },
    destroy() {
      if (frame) window.cancelAnimationFrame(frame)
      window.clearTimeout(restTimer)
      window.clearTimeout(clearTimer)
      canvas.remove()
      dot.remove()
    },
  }
}
