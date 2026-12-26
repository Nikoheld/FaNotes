import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { HAND_GESTURE_CLAIM, penContactHot } from '../../../src/lib/handGestures'
import { cancelTouchLongPress } from '../lib/touchInput'
import {
  MM_PER_INCH,
  angleToPoint,
  asCompassPose,
  attachSetSquareToRuler,
  clampCompassRadius,
  clampRulerLength,
  compassRadiiNorm,
  distanceToDrawingEdgeMm,
  draftingEdges,
  dragParallelPose,
  draftingChrome,
  draftingLocalToNorm,
  formatDegrees,
  formatLength,
  formatParallelOffset,
  magnetThresholdMm,
  normToLocalMm,
  normalizeAngle,
  normToMm,
  parallelEdgeLocalY,
  parallelOffsetMm,
  penEdgeZoneForWidth,
  snapBandMm,
  pxPerMmOnDisplay,
  radiusMmBetween,
  resizeRulerWidth,
  rulerLength,
  rulerWidth,
  scaleTicks,
  setSquareApexSign,
  setSquareSize,
  shortestAngleDelta,
  snapAngle,
  snapToDraftingTools,
  twoFingerTurn,
  visibleTickLevel,
  type CompassDrawEvent,
  type CompassPose,
  type DraftingKind,
  type DraftingPose,
  type DraftingSettings,
  type DraftingToolState,
  type DraftingUnit,
  type SheetPoint,
} from '../lib/draftingTools'
import { boxReach, dialTickPaths, edgeCrossingAngle, pickStartAngle, pickSweep, sweepLabel } from '../lib/compassDial'
import { DEFAULT_TURN_SNAP } from '../lib/inkTurnAngle'
import { detentRadiusMm, formatCompassRadius, parseRadiusInput, snapCompassPoint, type CompassSnap, type CompassSnapKind, type SnapStroke } from '../lib/compassSnap'

export type DraftingReadout = { text: string; x: number; y: number }

type DraftingGuidesProps = {
  sourceWidth: number
  sourceHeight: number
  ruler: DraftingPose | null
  setSquare: DraftingPose | null
  compass: CompassPose | null
  settings: DraftingSettings
  readout: DraftingReadout | null
  onMove: (kind: DraftingKind, pose: DraftingPose) => void
  onCompassDraw?: (event: CompassDrawEvent) => void
  /** Ink the compass needle and pencil snap to (read on every move, never stored). */
  snapInk?: () => ReadonlyArray<SnapStroke>
  /** Hidden construction strokes are not snap targets. */
  hideConstruction?: boolean
  /** Paper grid pitch in millimetres (Kariert, Häuschen), null without a grid. */
  gridMm?: number | null
  /** "Einrasten beim Drehen": the hold zone (degrees) of the compass sweep detents; 0 = none. */
  turnSnap?: number
  /** The user grabbed a tool: it becomes the keyboard target. */
  onActivate?: (kind: DraftingKind) => void
  /** Desktop only: parallel shift and "through two points" buttons on the tools. */
  parallelTools?: boolean
  /** The tool waiting for point A / point B, if any. */
  pickKind?: 'ruler' | 'setSquare' | null
  /** Points already picked for the pending "through two points". */
  pickPoints?: SheetPoint[]
  onToggleParallel?: (kind: 'ruler' | 'setSquare') => void
  onTogglePick?: (kind: 'ruler' | 'setSquare') => void
  onResetParallel?: (kind: 'ruler' | 'setSquare') => void
}

type DragMode = 'move' | 'rotate' | 'radius' | 'draw' | 'length' | 'width'

type DragState = {
  kind: DraftingKind
  mode: DragMode
  pointerId: number
  /** Held by a finger: a second finger may join it and turn the ruler. */
  touch: boolean
  /** Latest client position of the holding pointer. */
  client: ClientPoint
  startX: number
  startY: number
  origin: DraftingPose
  /** Pointer heading at grab time (rotate) or pencil angle at grab time (compass). */
  startAngle?: number
  /** Where the pen landed on the circle before the start snapped (compass draw). */
  rawStartAngle?: number
  /** Sweep detent caught on the last move, degrees (compass draw). */
  heldSweep?: number | null
  /** Raw pencil angle followed so far (compass draw). */
  lastRawAngle?: number
  rawSwept?: number
  /** Last angle handed to the ink (after snapping). */
  emittedAngle?: number
  /** Grabbed at the radius reading: a tap without travel opens the typed radius. */
  fromChip?: boolean
  /** Farthest the pointer got from where it went down, in client px. */
  travel?: number
  /** Where the pointer went down, in client px. */
  downClient?: ClientPoint
}

type ClientPoint = { x: number; y: number }

/** The ruler held by two fingers. */
type TurnState = {
  ids: [number, number]
  /** Latest client position of both fingers. */
  clients: [ClientPoint, ClientPoint]
  /** Sheet position of both fingers when they took hold of `origin`. */
  from: [ClientPoint, ClientPoint]
  origin: DraftingPose
  /** Last pose handed to the board. */
  pose: DraftingPose
}

/** A finger on one of these is operating the control, not turning the ruler. */
const TOUCH_CONTROLS = 'button, input, select, textarea, a[href], label, [role="button"], [role="menu"], [role="dialog"], [role="slider"], [role="toolbar"]'

const upsideDown = (rotation: number) => {
  const turn = normalizeAngle(rotation)
  return turn > Math.PI / 2 && turn < Math.PI * 1.5
}

const flipTransform = (x: number, y: number, flip: boolean) => (flip ? `rotate(180 ${x} ${y})` : undefined)

type BodyPointerHandler = (event: ReactPointerEvent<SVGElement>) => void

type RulerBodyProps = {
  lengthMm: number
  widthMm: number
  pxPerMm: number
  unit: DraftingUnit
  flipLabels: boolean
  onGrab: BodyPointerHandler
}

const tickClassFor = (level: number) => `lw-drafting-tick ${level === 2 ? 'is-major' : level === 1 ? 'is-mid' : ''}`

/** Scale numbers stay readable when zoomed out, but never wider than the gap between two of them. */
const scaleFontSize = (pxPerMm: number, unit: DraftingUnit, base: number) => {
  const labelGapPx = pxPerMm * (unit === 'in' ? MM_PER_INCH : 10)
  return Math.max(base * pxPerMm, Math.min(9, labelGapPx * 0.5))
}

/** Static print of the ruler: only re-rendered when its size, unit or reading direction changes. */
const RulerBody = memo(function RulerBody({ lengthMm, widthMm, pxPerMm, unit, flipLabels, onGrab }: RulerBodyProps) {
  const mm = (value: number) => value * pxPerMm
  const length = mm(lengthMm)
  const height = mm(widthMm)
  const left = -length / 2
  const top = -height / 2
  const bottom = height / 2
  const maxTick = Math.max(mm(1.2), height / 2 - mm(1))
  const tickLength = [mm(1.9), mm(3.1), mm(4.8)].map((value) => Math.min(value, maxTick))
  const fontSize = scaleFontSize(pxPerMm, unit, 3.1)
  const minLevel = visibleTickLevel(pxPerMm, unit)
  const ticks = scaleTicks(lengthMm, unit).filter((tick) => tick.level >= minLevel)
  const topLabelY = top + tickLength[2] + fontSize * 1.02
  const bottomLabelY = bottom - tickLength[2] - fontSize * 0.28
  const bothLabels = bottomLabelY - topLabelY >= fontSize
  const band = Math.min(mm(1.1), height / 6)
  // The first and last number sit inside the body instead of half across its rounded ends.
  const labelX = (x: number) => Math.min(left + length - fontSize * 0.45, Math.max(left + fontSize * 0.45, x))
  return (
    <g>
      <rect className="lw-drafting-body" x={left} y={top} width={length} height={height} rx={mm(1.2)} onPointerDown={onGrab} />
      {/* Tinted strips mark the two edges the pen follows. */}
      <rect className="lw-drafting-band" x={left} y={top} width={length} height={band} />
      <rect className="lw-drafting-band" x={left} y={bottom - band} width={length} height={band} />
      {ticks.map((tick) => {
        const x = left + mm(tick.mm)
        const tickClass = tickClassFor(tick.level)
        const lx = labelX(x)
        return (
          <g key={tick.mm}>
            <line className={tickClass} x1={x} y1={top} x2={x} y2={top + tickLength[tick.level]} />
            <line className={tickClass} x1={x} y1={bottom} x2={x} y2={bottom - tickLength[tick.level]} />
            {tick.label && (
              <>
                <text className={`lw-drafting-label ${tick.mm === 0 ? 'is-zero' : ''}`} x={lx} y={topLabelY} style={{ fontSize }} transform={flipTransform(lx, topLabelY, flipLabels)}>{tick.label}</text>
                {bothLabels && (
                  <text className={`lw-drafting-label ${tick.mm === 0 ? 'is-zero' : ''}`} x={lx} y={bottomLabelY} style={{ fontSize }} transform={flipTransform(lx, bottomLabelY, flipLabels)}>{tick.label}</text>
                )}
              </>
            )}
          </g>
        )
      })}
      <line className="lw-drafting-edge" x1={left + mm(0.6)} y1={top} x2={left + length - mm(0.6)} y2={top} />
      <line className="lw-drafting-edge" x1={left + mm(0.6)} y1={bottom} x2={left + length - mm(0.6)} y2={bottom} />
    </g>
  )
})

type SetSquareBodyProps = {
  sizeMm: number
  pxPerMm: number
  unit: DraftingUnit
  flipped: boolean
  parallels: boolean
  flipLabels: boolean
  onGrab: BodyPointerHandler
}

/**
 * Geodreieck print: base with a centred scale, protractor around the base centre
 * (outer scale 0° at the right, inner scale 0° at the left), centre line and
 * parallel lines. Local y grows towards the apex when `flipped`.
 */
const SetSquareBody = memo(function SetSquareBody({ sizeMm, pxPerMm, unit, flipped, parallels, flipLabels, onGrab }: SetSquareBodyProps) {
  const mm = (value: number) => value * pxPerMm
  const sign = flipped ? 1 : -1
  const halfMm = sizeMm / 2
  const half = mm(halfMm)
  const apexY = sign * half
  const fontSize = scaleFontSize(pxPerMm, unit, 2.9)
  const minLevel = visibleTickLevel(pxPerMm, unit)
  const baseTicks = scaleTicks(halfMm, unit).filter((tick) => tick.level >= minLevel)
  const tickLength = [mm(1.7), mm(2.9), mm(4.4)]
  const protractorOuterMm = sizeMm * 0.305
  const protractorInnerMm = sizeMm * 0.26
  const outer = mm(protractorOuterMm)
  const inner = mm(protractorInnerMm)
  const degreeFont = Math.max(mm(2.7), Math.min(8.5, outer * Math.PI / 18 * 0.42))
  const outerLabel = outer + Math.max(mm(3.2), degreeFont * 1.05)
  const innerLabel = inner - Math.max(mm(3.2), degreeFont * 1.05)
  const protractorPoint = (degrees: number, radius: number) => {
    const angle = degrees * Math.PI / 180
    return { x: Math.cos(angle) * radius, y: sign * Math.sin(angle) * radius }
  }
  const arcPath = (radius: number) => {
    const start = protractorPoint(0, radius)
    const end = protractorPoint(180, radius)
    return `M ${start.x} ${start.y} A ${radius} ${radius} 0 0 ${sign > 0 ? 1 : 0} ${end.x} ${end.y}`
  }
  const parallelRows: number[] = []
  if (parallels) {
    for (let h = 5; h < halfMm - 7; h += 5) parallelRows.push(h)
  }
  const pxPerDegree = outer * Math.PI / 180
  const degreeStep = pxPerDegree >= 2.2 ? 1 : pxPerDegree * 5 >= 2.2 ? 5 : 10
  const degreeTicks = Array.from({ length: Math.floor(180 / degreeStep) + 1 }, (_, index) => index * degreeStep)
  // Numbers near the corners would sit on the slanted edges.
  const baseLabelLimitMm = halfMm - Math.max(4.5, (fontSize / Math.max(pxPerMm, 1e-6)) * 1.4)
  const band = mm(1.1)
  const legBand = (side: number) => {
    // Strip along a leg, inside the body: from the base corner to the apex.
    const inset = band * Math.SQRT2
    return `M ${side * half} 0 L 0 ${apexY} L 0 ${apexY - sign * inset} L ${side * (half - inset)} 0 Z`
  }
  return (
    <g className="lw-drafting-print">
      <path className="lw-drafting-body" d={`M ${-half} 0 L ${half} 0 L 0 ${apexY} Z`} strokeLinejoin="round" onPointerDown={onGrab} />
      <rect className="lw-drafting-band" x={-half + band} y={sign > 0 ? 0 : -band} width={2 * half - 2 * band} height={band} />
      <path className="lw-drafting-band is-leg" d={legBand(1)} />
      <path className="lw-drafting-band is-leg" d={legBand(-1)} />
      {parallelRows.map((h) => {
        const halfWidth = mm(halfMm - h) - mm(1.5)
        const y = sign * mm(h)
        const labelled = h % 10 === 0
        return (
          <g key={`p${h}`}>
            <line className={`lw-drafting-parallel ${labelled ? 'is-major' : ''}`} x1={-halfWidth} y1={y} x2={halfWidth} y2={y} />
            {labelled && h >= 10 && (
              <text className="lw-drafting-label is-faint" x={mm(1.4)} y={y - sign * mm(0.7) + fontSize * 0.3} style={{ fontSize: fontSize * 0.82, textAnchor: 'start' }}>
                {h / 10}
              </text>
            )}
          </g>
        )
      })}
      <line className="lw-drafting-midline" x1="0" y1={sign * tickLength[2]} x2="0" y2={apexY} />
      <path className="lw-drafting-protractor" d={arcPath(outer)} />
      <path className="lw-drafting-protractor is-inner" d={arcPath(inner)} />
      {degreeTicks.map((degrees) => {
        const level = degrees % 10 === 0 ? 2 : degrees % 5 === 0 ? 1 : 0
        const from = protractorPoint(degrees, inner)
        const to = protractorPoint(degrees, level === 2 ? outer : level === 1 ? inner + (outer - inner) * 0.62 : inner + (outer - inner) * 0.38)
        return <line key={`d${degrees}`} className={`${tickClassFor(level)} ${degrees % 90 === 0 ? 'is-right' : ''}`} x1={from.x} y1={from.y} x2={to.x} y2={to.y} />
      })}
      {degreeTicks.filter((degrees) => degrees % 10 === 0).map((degrees) => {
        const outerPos = protractorPoint(degrees, outerLabel)
        const innerPos = protractorPoint(degrees, innerLabel)
        const tangent = -sign * (90 - degrees)
        const key = degrees % 90 === 0 ? 'is-key' : degrees % 30 === 0 ? 'is-third' : ''
        return (
          <g key={`l${degrees}`}>
            {/* 0 and 180 would hang across the base edge; the scale starts at the arc's end. */}
            {degrees > 0 && degrees < 180 && <text className={`lw-drafting-label is-degree ${key}`} x={outerPos.x} y={outerPos.y + degreeFont * 0.35} style={{ fontSize: degreeFont }} transform={`rotate(${tangent} ${outerPos.x} ${outerPos.y})`}>
              {degrees}
            </text>}
            {degrees > 0 && degrees < 180 && (
              <text className="lw-drafting-label is-inner" x={innerPos.x} y={innerPos.y + degreeFont * 0.3} style={{ fontSize: degreeFont * 0.8 }} transform={`rotate(${tangent} ${innerPos.x} ${innerPos.y})`}>
                {180 - degrees}
              </text>
            )}
          </g>
        )
      })}
      {baseTicks.map((tick) => {
        const tickClass = tickClassFor(tick.level)
        const x = mm(tick.mm)
        const labelY = sign * (tickLength[2] + fontSize * 1.02) + fontSize * 0.35
        const sides = tick.mm === 0 ? [1] : [1, -1]
        return sides.map((side) => (
          <g key={`b${side}${tick.mm}`}>
            {/* Near the corners the body is lower than a tick: keep the tick inside the 45° legs. */}
            <line className={`${tickClass} ${tick.mm === 0 ? 'is-zero' : ''}`} x1={side * x} y1="0" x2={side * x} y2={sign * Math.min(tick.mm === 0 ? tickLength[2] * 1.25 : tickLength[tick.level], Math.max(0, half - x - mm(0.6)))} />
            {tick.label && tick.mm <= baseLabelLimitMm && (
              <text className={`lw-drafting-label ${tick.mm === 0 ? 'is-zero' : ''}`} x={side * x} y={labelY} style={{ fontSize }} transform={flipTransform(side * x, labelY, flipLabels)}>
                {tick.label}
              </text>
            )}
          </g>
        ))
      })}
      <path className="lw-drafting-edge" d={`M ${-half} 0 L ${half} 0`} />
      <path className="lw-drafting-edge is-leg" d={`M ${-half} 0 L 0 ${apexY} L ${half} 0`} />
    </g>
  )
})

type CompassBodyProps = {
  radiusPx: number
  /** Layer px per screen px. */
  unit1: number
  onMove: BodyPointerHandler
  onDraw: BodyPointerHandler
}

const SNAP_LABELS: Record<CompassSnapKind, string> = {
  cross: 'Schnittpunkt',
  centre: 'Mittelpunkt',
  point: 'Punkt',
  grid: 'Raster',
}

/** How near (screen px) the needle or pencil is pulled onto an ink target. */
const COMPASS_SNAP_PX = 14
/** A press that moves less than this (client px) is a tap. */
const COMPASS_TAP_PX = 4
/** A finger may start an arc this close (screen px) to the pencil. */
const COMPASS_TOUCH_ARC_PX = 44

/** Smallest touch/pen target the compass hands out, in screen px (radius). */
const COMPASS_HIT_PX = 24
/** Width of the translucent band that shows the circle, in screen px. */
const COMPASS_BAND_PX = 22
/** Half-width of the band along the circle a finger may start an arc on, in screen px. */
const COMPASS_RING_HIT_PX = 14
/** Pen and mouse take the circle anywhere on the visible band (screen px from the circle); a finger the wider band above. */
const COMPASS_RING_PEN_PX = COMPASS_BAND_PX / 2
/** Degree ticks outside the band: gap to the band and lengths, in screen px. */
const COMPASS_TICK_GAP_PX = 2
const COMPASS_TICK_MINOR_PX = 5
const COMPASS_TICK_MAJOR_PX = 10

/** Centre grip: as big as COMPASS_HIT_PX, but never more than a third of the radius, so a small circle keeps its band. */
const compassGripPx = (radiusPx: number, unit1: number) => Math.max(12 * unit1, Math.min(COMPASS_HIT_PX * unit1, radiusPx * 0.36))

/**
 * The compass as a dial: no legs, the circle itself is the tool. A faint band shows the whole circle (pen down anywhere
 * on it starts an arc there, a tap draws the whole circle), degree ticks fixed to the page sit outside it, and a small
 * dot marks the centre (drag it to move the compass). Lives in a frame centred on the needle and is never turned, so
 * the ticks keep 0 degrees to the east; the parent only moves it. Sizes are screen px times `unit1`.
 */
const CompassBody = memo(function CompassBody({ radiusPx, unit1, onMove, onDraw }: CompassBodyProps) {
  const R = Math.max(radiusPx, 1)
  const band = COMPASS_BAND_PX * unit1
  const ticks = useMemo(
    () => dialTickPaths(R + band / 2 + COMPASS_TICK_GAP_PX * unit1, COMPASS_TICK_MINOR_PX * unit1, COMPASS_TICK_MAJOR_PX * unit1),
    [R, band, unit1],
  )
  return (
    <g className="lw-compass-body">
      <circle className="lw-compass-band" cx="0" cy="0" r={R} style={{ strokeWidth: band }} />
      <circle className="lw-compass-line" cx="0" cy="0" r={R} />
      <path className="lw-compass-tick" d={ticks.minor} />
      <path className="lw-compass-tick is-major" d={ticks.major} />
      {/* The circle itself: pen down anywhere on the band starts an arc there, a tap draws the whole circle. */}
      <circle className="lw-compass-ring-hit" cx="0" cy="0" r={R} style={{ strokeWidth: 2 * COMPASS_RING_HIT_PX * unit1 }} onPointerDown={onDraw}>
        <title>Kreis: ziehen für einen Bogen, antippen für den ganzen Kreis</title>
      </circle>
      {/* Centre: moves the compass. */}
      <g onPointerDown={onMove}>
        <circle className="lw-compass-centre" cx="0" cy="0" r={4.5 * unit1} />
        <circle className="lw-compass-hit" cx="0" cy="0" r={compassGripPx(R, unit1)}>
          <title>Nadel: Zirkel verschieben (rastet an Punkten, Schnittpunkten, Kreismitten, Lineal und Raster ein; Alt: frei)</title>
        </circle>
      </g>
      <title>Zirkel</title>
    </g>
  )
})

/** Round button on a tool: a toggle drawn with a small stroke icon. */
const ToolToggle = ({ x, y, scale, active, className, title, onPress, children }: {
  x: number
  y: number
  scale: number
  active: boolean
  className: string
  title: string
  onPress: (event: ReactPointerEvent<SVGElement>) => void
  children: ReactNode
}) => (
  <g
    className={`lw-drafting-action ${className} ${active ? 'is-on' : ''}`}
    transform={`translate(${x} ${y}) scale(${scale})`}
    role="button"
    aria-pressed={active}
    onPointerDown={onPress}
  >
    <circle className="lw-drafting-action-bg" r="9" />
    {children}
    <title>{title}</title>
  </g>
)

const ParallelIcon = () => <path className="lw-drafting-action-icon-stroke" d="M -5.2 1.6 L 1.6 -5.2 M -1.6 5.2 L 5.2 -1.6" />

const ThroughIcon = () => (
  <>
    <path className="lw-drafting-action-icon-stroke" d="M -4.4 4.4 L 4.4 -4.4" />
    <circle className="lw-drafting-action-dot" cx="-4.6" cy="4.6" r="2" />
    <circle className="lw-drafting-action-dot" cx="4.6" cy="-4.6" r="2" />
  </>
)

/** Lucide rotate-cw inside a round grip (r 9). */
const RotateGlyph = () => (
  <g className="lw-drafting-rotate-icon" transform="translate(-5.3 -5.3) scale(0.44)">
    <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
    <path d="M21 3v5h-5" />
  </g>
)

/** Neutral pill on a tool: its heading first and in bold, the size after it. */
const ToolChip = ({ x = 0, y, scale, flip, angle, detail }: { x?: number; y: number; scale: number; flip: boolean; angle: string; detail: string }) => {
  const width = angle.length * 7.4 + detail.length * 6.3 + 30
  return (
    <g className="lw-drafting-chip" transform={`translate(${x} ${y}) scale(${scale})${flip ? ' rotate(180)' : ''}`}>
      <rect className="lw-drafting-chip-bg" x={-width / 2} y="-11" width={width} height="22" rx="11" />
      <text className="lw-drafting-chip-text" x="0" y="4.2">
        <tspan className="is-angle">{angle}</tspan>
        <tspan className="is-detail" dx="7">{detail}</tspan>
      </text>
    </g>
  )
}

const PinGlyph = ({ x, y }: { x: number; y: number }) => (
  <g className="lw-drafting-pin" transform={`translate(${x} ${y})`}>
    <circle className="lw-drafting-pin-bg" r="8" />
    <path className="lw-drafting-pin-icon" d="M -2.6 0 v -2.6 a 2.6 2.6 0 0 1 5.2 0 v 2.6 h 2.2 v 5.6 h -9.6 v -5.6 z" />
    <title>Fixiert: in den Optionen lösen</title>
  </g>
)

export function DraftingGuides({
  sourceWidth,
  sourceHeight,
  ruler,
  setSquare,
  compass,
  settings,
  readout,
  onMove,
  onCompassDraw,
  snapInk,
  hideConstruction = false,
  gridMm = null,
  turnSnap = DEFAULT_TURN_SNAP,
  onActivate,
  parallelTools = false,
  pickKind = null,
  pickPoints,
  onToggleParallel,
  onTogglePick,
  onResetParallel,
}: DraftingGuidesProps) {
  const clipId = useId()
  const svgRef = useRef<SVGSVGElement | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const turnRef = useRef<TurnState | null>(null)
  /** Extra fingers taken for the ruler: the page and the ink never see them. */
  const ownedTouchesRef = useRef(new Set<number>())
  const [drawPreview, setDrawPreview] = useState<{ from: number; to: number } | null>(null)
  /** What the needle or pencil is snapped to while it is dragged. */
  const [hint, setHint] = useState<CompassSnap | null>(null)
  const [typing, setTyping] = useState(false)
  const typingCancelledRef = useRef(false)
  const [viewport, setViewport] = useState({ width: sourceWidth, height: sourceHeight })
  // Screen px per layer px (the sheet is zoomed by a CSS transform): keeps grips >= 44 px on screen.
  const [screenScale, setScreenScale] = useState(1)
  useLayoutEffect(() => {
    if (!compass || dragRef.current) return
    const matrix = svgRef.current?.getScreenCTM()
    const next = matrix ? Math.hypot(matrix.a, matrix.b) : 1
    if (Number.isFinite(next) && next > 0.05) setScreenScale((current) => (Math.abs(current - next) / current < 0.01 ? current : next))
  })
  // Unclamped up to the deepest page zoom (800 %), so the dial stays the same size on screen at every zoom.
  const unit1 = 1 / Math.min(10, Math.max(0.1, screenScale))
  const latestRef = useRef({ sourceWidth, sourceHeight, viewport, ruler, setSquare, compass, settings, onMove, onCompassDraw, onActivate, snapInk, hideConstruction, gridMm, turnSnap, unit1 })
  latestRef.current = { sourceWidth, sourceHeight, viewport, ruler, setSquare, compass, settings, onMove, onCompassDraw, onActivate, snapInk, hideConstruction, gridMm, turnSnap, unit1 }

  useLayoutEffect(() => {
    const node = svgRef.current
    if (!node) return
    const measure = () => {
      const width = Math.max(1, node.clientWidth)
      const height = Math.max(1, node.clientHeight)
      setViewport((current) => (
        Math.abs(current.width - width) < 0.5 && Math.abs(current.height - height) < 0.5
          ? current
          : { width, height }
      ))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [sourceWidth, sourceHeight])

  const toNormFromClient = (clientX: number, clientY: number) => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0 }
    return {
      x: (clientX - rect.left) / Math.max(1, rect.width),
      y: (clientY - rect.top) / Math.max(1, rect.height),
    }
  }

  const poseFor = (kind: DraftingKind): DraftingPose | null => {
    const { ruler: rulerPose, setSquare: squarePose, compass: compassPose } = latestRef.current
    return kind === 'ruler' ? rulerPose : kind === 'setSquare' ? squarePose : compassPose
  }

  /** Ruler and set square as magnet targets for the compass needle and pencil. */
  const straightTools = (): DraftingToolState[] => {
    const { ruler: rulerPose, setSquare: squarePose } = latestRef.current
    const tools: DraftingToolState[] = []
    if (rulerPose) tools.push({ kind: 'ruler', pose: rulerPose })
    if (squarePose) tools.push({ kind: 'setSquare', pose: squarePose })
    return tools
  }

  const magnetPoint = (x: number, y: number) => {
    const { sourceWidth: width, sourceHeight: height, viewport: box, settings: options } = latestRef.current
    const thresholdMm = magnetThresholdMm(options.magnet)
    if (thresholdMm <= 0) return { x, y }
    const snapped = snapToDraftingTools(x, y, straightTools(), width, height, null, box, { thresholdMm })
    return snapped ? { x: snapped.x, y: snapped.y } : { x, y }
  }

  /** The ink target nearest a point (needle or pencil), unless Alt asks for a free hand. */
  const inkSnap = (x: number, y: number, free: boolean): CompassSnap | null => {
    if (free) return null
    const { sourceWidth: width, viewport: box, snapInk: read, hideConstruction: hidden, gridMm: grid, unit1: layerPerScreen } = latestRef.current
    const pxPerMm = pxPerMmOnDisplay(width, box)
    return snapCompassPoint(x, y, read?.() ?? [], box, {
      reachPx: COMPASS_SNAP_PX * layerPerScreen,
      gridPx: grid ? grid * pxPerMm : null,
      hideConstruction: hidden,
    })
  }
  const showHint = (snap: CompassSnap | null) => {
    setHint((current) => (current === snap || (current && snap && current.x === snap.x && current.y === snap.y && current.kind === snap.kind) ? current : snap))
  }

  const applyDrag = (clientX: number, clientY: number, altKey: boolean) => {
    const drag = dragRef.current
    if (!drag) return
    const { sourceWidth: width, sourceHeight: height, viewport: box, settings: options, onMove: move, onCompassDraw: draw } = latestRef.current
    const point = toNormFromClient(clientX, clientY)
    if (drag.mode === 'move' && drag.kind !== 'compass' && drag.origin.parallel) {
      // Parallel shift: only the part of the movement across the edge counts.
      move(drag.kind, dragParallelPose(
        drag.origin,
        { x: normToMm(point.x - drag.startX, width), y: normToMm(point.y - drag.startY, height) },
        { unit: options.unit, magnet: options.magnet, free: altKey },
        width,
        height,
      ))
      return
    }
    if (drag.mode === 'move') {
      let next: DraftingPose = {
        ...drag.origin,
        x: drag.origin.x + (point.x - drag.startX),
        y: drag.origin.y + (point.y - drag.startY),
      }
      if (drag.kind === 'compass') {
        const ink = inkSnap(next.x, next.y, altKey)
        showHint(ink)
        next = { ...next, ...(ink ?? (altKey ? next : magnetPoint(next.x, next.y))) }
      } else if (drag.kind === 'setSquare' && options.attachToRuler && latestRef.current.ruler && !altKey) {
        next = attachSetSquareToRuler(next, latestRef.current.ruler, width, height) ?? next
      }
      move(drag.kind, next)
      return
    }
    if (drag.mode === 'length' && drag.kind === 'ruler') {
      const current = rulerLength(drag.origin)
      const local = normToLocalMm(point.x, point.y, drag.origin, width, height)
      const raw = clampRulerLength(current / 2 - local.x)
      const lengthMm = altKey ? Math.round(raw) : Math.round(raw / 5) * 5
      // The right end stays where it is; the centre walks with the new length.
      const centre = draftingLocalToNorm(current / 2 - lengthMm / 2, 0, drag.origin, width, height)
      move('ruler', { ...drag.origin, x: centre.x, y: centre.y, lengthMm: clampRulerLength(lengthMm) })
      return
    }
    if (drag.mode === 'width' && drag.kind === 'ruler') {
      const local = normToLocalMm(point.x, point.y, drag.origin, width, height)
      move('ruler', resizeRulerWidth(drag.origin, local.y, width, height, altKey))
      return
    }
    if (drag.kind === 'compass' && (drag.mode === 'radius' || drag.mode === 'draw')) {
      // The needle stays where the board says it is: a page that grew for the
      // arc remaps every pose, and the grab-time copy would put it back.
      const live = poseFor('compass') ?? drag.origin
      const origin = asCompassPose({ ...drag.origin, x: live.x, y: live.y })
      if (drag.mode === 'radius') {
        // The pencil goes where the pen is: onto an ink target when one is in reach (the radius is then the exact
        // distance from the needle to it), else onto a whole step of the radius (Alt: free).
        const ink = inkSnap(point.x, point.y, altKey)
        showHint(ink)
        const target = ink ?? (altKey ? point : magnetPoint(point.x, point.y))
        const heading = angleToPoint(origin.x, origin.y, target.x, target.y, width, height, box)
        const measured = radiusMmBetween(origin.x, origin.y, target.x, target.y, width, height, box)
        const radiusMm = clampCompassRadius(ink ? measured : detentRadiusMm(measured, options.unit, altKey, pxPerMmOnDisplay(width, box) / latestRef.current.unit1))
        const rotation = ink || altKey ? heading : snapAngle(heading, options.angleStep)
        move('compass', { ...origin, rotation, radiusMm })
        return
      }
      const rawAngle = angleToPoint(origin.x, origin.y, point.x, point.y, width, height, box)
      const lastRaw = drag.lastRawAngle ?? origin.rotation
      const delta = shortestAngleDelta(lastRaw, rawAngle)
      const rawSwept = (drag.rawSwept ?? 0) + delta
      drag.lastRawAngle = lastRaw + delta
      drag.rawSwept = rawSwept
      const start = drag.startAngle ?? origin.rotation
      // The sweep from the (snapped) start to the pen, caught by the 15 degree detents within the "Einrasten beim Drehen" zone (Alt: free).
      const rawSweepDeg = ((drag.rawStartAngle ?? start) + rawSwept - start) * 180 / Math.PI
      const pick = pickSweep(rawSweepDeg, drag.heldSweep ?? null, altKey, latestRef.current.turnSnap)
      drag.heldSweep = pick.held
      const emittedFrom = drag.emittedAngle ?? start
      const emittedTo = start + pick.sweep * Math.PI / 180
      if (Math.abs(emittedTo - start) > 0.02) showHint(null)
      if (Math.abs(emittedTo - emittedFrom) > 1e-9) {
        const next = { ...origin, rotation: emittedTo }
        drag.emittedAngle = emittedTo
        move('compass', next)
        draw?.({ type: 'append', pose: next, fromAngle: emittedFrom, toAngle: emittedTo })
      }
      setDrawPreview({ from: start, to: emittedTo })
      if (Math.abs(rawSwept) >= Math.PI * 2 * 0.94) {
        draw?.({ type: 'cancel' })
        draw?.({ type: 'circle', pose: { ...origin, rotation: start } })
        dragRef.current = null
        setDrawPreview(null)
      }
      return
    }
    if (drag.mode === 'rotate') {
      const live = poseFor(drag.kind) ?? drag.origin
      const heading = angleToPoint(live.x, live.y, point.x, point.y, width, height, box)
      const start = drag.startAngle ?? heading
      const raw = drag.origin.rotation + (heading - start)
      const rotation = altKey ? raw : snapAngle(raw, options.angleStep)
      move(drag.kind, { ...drag.origin, x: live.x, y: live.y, rotation })
    }
  }

  /** A second finger may land anywhere on this sheet: the ruler is too narrow to ask for more. */
  const joinsRuler = (event: PointerEvent) => {
    const svg = svgRef.current
    const target = event.target
    // The whole note sheet (text and PDF layers too), or the board on its own.
    const root = svg?.closest<HTMLElement>('[data-hand-gesture-root]') ?? svg?.closest<HTMLElement>('.lw-drawing-board')
    if (!svg || !root || !(target instanceof Element) || !root.contains(target)) return false
    const control = target.closest(TOUCH_CONTROLS)
    // A touch beside a writing pen is the palm.
    if ((control && control !== root && root.contains(control)) || penContactHot(root)) return false
    const rect = svg.getBoundingClientRect()
    return event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom
  }

  /** Takes a touch for the ruler when one finger already holds it. */
  const claimTouch = (event: PointerEvent) => {
    if (event.pointerType !== 'touch') return
    const drag = dragRef.current
    // A first finger of a new touch means an earlier lift was never delivered.
    if (event.isPrimary) {
      turnRef.current = null
      ownedTouchesRef.current.clear()
      if (drag?.touch && drag.pointerId !== event.pointerId) finishDrag()
      return
    }
    const turning = Boolean(turnRef.current)
    if (!turning && !(drag?.touch && drag.kind === 'ruler' && drag.pointerId !== event.pointerId)) return
    if (!joinsRuler(event)) return
    event.preventDefault()
    event.stopPropagation()
    ownedTouchesRef.current.add(event.pointerId)
    // The touch layer does not see this finger: without it the first one would count as a long press in the middle of the turn.
    cancelTouchLongPress()
    const pose = latestRef.current.ruler
    // A third finger is only kept away from the page.
    if (turning || !drag || !pose || pose.parallel) return
    const second = { x: event.clientX, y: event.clientY }
    dragRef.current = null
    turnRef.current = {
      ids: [drag.pointerId, event.pointerId],
      clients: [drag.client, second],
      from: [toNormFromClient(drag.client.x, drag.client.y), toNormFromClient(second.x, second.y)],
      origin: pose,
      pose,
    }
  }

  const movePointer = (event: PointerEvent) => {
    const client = { x: event.clientX, y: event.clientY }
    const turn = turnRef.current
    if (turn) {
      const index = turn.ids.indexOf(event.pointerId)
      if (index < 0) return
      event.preventDefault()
      turn.clients[index] = client
      const { sourceWidth: width, sourceHeight: height, settings: options, onMove: move } = latestRef.current
      const to: TurnState['from'] = [
        toNormFromClient(turn.clients[0].x, turn.clients[0].y),
        toNormFromClient(turn.clients[1].x, turn.clients[1].y),
      ]
      turn.pose = twoFingerTurn(turn.origin, turn.from, to, width, height, options.angleStep)
      move('ruler', turn.pose)
      return
    }
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    event.preventDefault()
    drag.client = client
    if (drag.downClient) drag.travel = Math.max(drag.travel ?? 0, Math.hypot(client.x - drag.downClient.x, client.y - drag.downClient.y))
    applyDrag(event.clientX, event.clientY, event.altKey)
  }

  const liftPointer = (event: PointerEvent) => {
    const turn = turnRef.current
    if (turn) {
      const index = turn.ids.indexOf(event.pointerId)
      if (index < 0) return
      // The finger that stays carries on moving the ruler from where it is now.
      const other = index === 0 ? 1 : 0
      const client = turn.clients[other]
      const start = toNormFromClient(client.x, client.y)
      turnRef.current = null
      dragRef.current = {
        kind: 'ruler',
        mode: 'move',
        pointerId: turn.ids[other],
        touch: true,
        client,
        startX: start.x,
        startY: start.y,
        origin: turn.pose,
      }
      return
    }
    if (dragRef.current?.pointerId === event.pointerId) finishDrag()
  }

  const finishDrag = () => {
    turnRef.current = null
    const drag = dragRef.current
    if (!drag) return
    if (drag.kind === 'compass' && drag.mode === 'draw') {
      const pose = asCompassPose({ ...drag.origin, rotation: drag.emittedAngle ?? drag.startAngle ?? drag.origin.rotation })
      if (Math.abs(drag.rawSwept ?? 0) < 0.045 || drag.emittedAngle === undefined) {
        latestRef.current.onCompassDraw?.({ type: 'cancel' })
        // A tap on the circle (no travel) draws the whole circle from the tapped point.
        if ((drag.travel ?? 0) < COMPASS_TAP_PX) {
          latestRef.current.onCompassDraw?.({ type: 'circle', pose: { ...pose, rotation: drag.startAngle ?? pose.rotation } })
        }
      } else latestRef.current.onCompassDraw?.({ type: 'commit', pose })
      setDrawPreview(null)
    }
    if (drag.kind === 'compass' && drag.fromChip && (drag.travel ?? 0) < COMPASS_TAP_PX) setTyping(true)
    setHint(null)
    dragRef.current = null
  }

  useEffect(() => {
    // Extra fingers are handled in the capture phase and stop there, so they
    // neither pinch the page nor draw. Everything else keeps bubbling.
    const owned = ownedTouchesRef.current
    const onOwnedMove = (event: PointerEvent) => {
      if (!owned.has(event.pointerId)) return
      event.preventDefault()
      event.stopPropagation()
      movePointer(event)
    }
    const onUp = (event: PointerEvent) => {
      if (owned.delete(event.pointerId)) event.stopPropagation()
      liftPointer(event)
    }
    const onClaim = (event: Event) => {
      const root = (event as CustomEvent<{ root?: Node }>).detail?.root
      const svg = svgRef.current
      if (!svg || !(root instanceof Node) || !root.contains(svg)) return
      finishDrag()
    }
    window.addEventListener('pointerdown', claimTouch, true)
    window.addEventListener('pointermove', onOwnedMove, true)
    window.addEventListener('pointermove', movePointer)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
    window.addEventListener(HAND_GESTURE_CLAIM, onClaim)
    return () => {
      window.removeEventListener('pointerdown', claimTouch, true)
      window.removeEventListener('pointermove', onOwnedMove, true)
      window.removeEventListener('pointermove', movePointer)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
      window.removeEventListener(HAND_GESTURE_CLAIM, onClaim)
    }
  }, [])

  /** Pen on the body but close to a drawing edge: let the ink layer have it, it snaps onto that edge. */
  const penWantsEdge = (kind: DraftingKind, pose: DraftingPose, event: ReactPointerEvent<SVGElement>) => {
    if (event.pointerType !== 'pen' || kind === 'compass') return false
    const { sourceWidth: width, sourceHeight: height, viewport: box } = latestRef.current
    const point = toNormFromClient(event.clientX, event.clientY)
    // The same sliver inside the rim the magnet reaches; any deeper the body is a handle.
    const zone = snapBandMm(magnetThresholdMm(latestRef.current.settings.magnet), width, box).insideMm
    return distanceToDrawingEdgeMm(kind, pose, point.x, point.y, width, height) <= zone
  }

  /**
   * A pen or mouse only takes the circle when it lands on the visible band (COMPASS_RING_PEN_PX; a finger gets the wider
   * band): a label, a tick or a dot written next to it stays ordinary ink. Measured on the screen from centre and handle.
   */
  const compassRingHit = (event: ReactPointerEvent<SVGElement>) => {
    const root = event.currentTarget.ownerSVGElement
    const needle = root?.querySelector('.lw-compass-centre')?.getBoundingClientRect()
    const lead = root?.querySelector('.lw-compass-handle-ring')?.getBoundingClientRect()
    if (!needle || !lead) return true
    const cx = needle.left + needle.width / 2
    const cy = needle.top + needle.height / 2
    const radius = Math.hypot(lead.left + lead.width / 2 - cx, lead.top + lead.height / 2 - cy)
    return Math.abs(Math.hypot(event.clientX - cx, event.clientY - cy) - radius) <= COMPASS_RING_PEN_PX
  }

  /**
   * Where an arc starts when the pen lands on the band at `raw`: on an ink target in reach (its angle), else where a
   * ruler or set square edge crosses the circle, else on 0/90/180/270 degrees within 3 (Alt: exactly where the pen is).
   */
  const compassStartAngle = (pose: CompassPose, raw: number, free: boolean) => {
    if (free) return raw
    const { sourceWidth: width, sourceHeight: height, viewport: box, settings: options, unit1: layerPerScreen } = latestRef.current
    const { rx, ry } = compassRadiiNorm(pose.radiusMm, width, height, box)
    const ink = inkSnap(pose.x + Math.cos(raw) * rx, pose.y + Math.sin(raw) * ry, false)
    if (ink) {
      showHint(ink)
      return pickStartAngle(raw, false, angleToPoint(pose.x, pose.y, ink.x, ink.y, width, height, box))
    }
    if (magnetThresholdMm(options.magnet) > 0) {
      const centre = { x: pose.x * box.width, y: pose.y * box.height }
      const radius = rx * box.width
      let best: number | null = null
      for (const tool of straightTools()) {
        for (const edge of draftingEdges(tool.kind, tool.pose, width, height)) {
          const hit = edgeCrossingAngle(centre, radius, { x: edge.ax * box.width, y: edge.ay * box.height }, { x: edge.bx * box.width, y: edge.by * box.height }, raw, COMPASS_SNAP_PX * layerPerScreen)
          if (hit !== null && (best === null || Math.abs(shortestAngleDelta(raw, hit)) < Math.abs(shortestAngleDelta(raw, best)))) best = hit
        }
      }
      if (best !== null) return pickStartAngle(raw, false, best)
    }
    return pickStartAngle(raw, false)
  }

  const beginDrag = (kind: DraftingKind, mode: DragMode, event: ReactPointerEvent<SVGElement>, fromChip = false) => {
    const pose = poseFor(kind)
    if (mode === 'move' && pose && penWantsEdge(kind, pose, event)) return
    if (kind === 'compass' && mode === 'draw' && event.pointerType === 'touch' && pose) {
      // A finger crossing the circle is panning the page: only a touch close to the pencil starts an arc.
      const { sourceWidth: width, sourceHeight: height, viewport: box, unit1: layerPerScreen } = latestRef.current
      const at = toNormFromClient(event.clientX, event.clientY)
      const gap = Math.abs(shortestAngleDelta(angleToPoint(pose.x, pose.y, at.x, at.y, width, height, box), pose.rotation))
      if (gap * pxPerMmOnDisplay(width, box) * (pose.radiusMm ?? 0) > COMPASS_TOUCH_ARC_PX * layerPerScreen) return
    }
    if (kind === 'compass' && mode === 'draw' && event.pointerType !== 'touch' && !compassRingHit(event)) return
    event.stopPropagation()
    event.preventDefault()
    if (!pose) return
    latestRef.current.onActivate?.(kind)
    if (pose.pinned && mode !== 'draw' && mode !== 'radius') return
    // A parallel shift keeps its angle.
    if (pose.parallel && mode === 'rotate' && kind !== 'compass') return
    if (event.pointerType === 'mouse') {
      try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* ignore */ }
    }
    const { sourceWidth: width, sourceHeight: height, viewport: box } = latestRef.current
    const point = toNormFromClient(event.clientX, event.clientY)
    const rawAngle = angleToPoint(pose.x, pose.y, point.x, point.y, width, height, box)
    const angle = kind === 'compass' && mode === 'draw' ? compassStartAngle(asCompassPose(pose), rawAngle, event.altKey) : rawAngle
    dragRef.current = {
      kind,
      mode,
      pointerId: event.pointerId,
      touch: event.pointerType === 'touch',
      client: { x: event.clientX, y: event.clientY },
      startX: point.x,
      startY: point.y,
      origin: pose,
      startAngle: angle,
      rawStartAngle: rawAngle,
      heldSweep: null,
      lastRawAngle: rawAngle,
      rawSwept: 0,
      fromChip,
      travel: 0,
      downClient: { x: event.clientX, y: event.clientY },
    }
    if (kind === 'compass' && mode === 'draw') {
      const next = { ...asCompassPose(pose), rotation: angle }
      latestRef.current.onMove('compass', next)
      latestRef.current.onCompassDraw?.({ type: 'begin', pose: next })
      setDrawPreview({ from: angle, to: angle })
    }
  }

  const grabRuler = useCallback((event: ReactPointerEvent<SVGElement>) => beginDrag('ruler', 'move', event), [])
  const grabCompass = useCallback((event: ReactPointerEvent<SVGElement>) => beginDrag('compass', 'move', event), [])
  const drawCompass = useCallback((event: ReactPointerEvent<SVGElement>) => beginDrag('compass', 'draw', event), [])
  const radiusCompass = useCallback((event: ReactPointerEvent<SVGElement>) => beginDrag('compass', 'radius', event), [])
  const chipCompass = useCallback((event: ReactPointerEvent<SVGElement>) => {
    // A pinned compass cannot be moved, but its radius can still be typed.
    if (poseFor('compass')?.pinned) {
      event.stopPropagation()
      event.preventDefault()
      setTyping(true)
      return
    }
    beginDrag('compass', 'move', event, true)
  }, [])
  const grabSetSquare = useCallback((event: ReactPointerEvent<SVGElement>) => beginDrag('setSquare', 'move', event), [])

  const tapAction = (event: ReactPointerEvent<SVGElement>, action: () => void) => {
    event.stopPropagation()
    event.preventDefault()
    action()
  }

  const pxPerMm = pxPerMmOnDisplay(sourceWidth, viewport)
  const mm = (value: number) => value * pxPerMm
  const nx = (value: number) => value * viewport.width
  const ny = (value: number) => value * viewport.height
  const degrees = (radians: number) => radians * 180 / Math.PI
  const compassGeometry = compass ? { radiusPx: mm(compass.radiusMm) } : null
  const rulerLengthMm = ruler ? rulerLength(ruler) : 0
  const rulerWidthMm = ruler ? rulerWidth(ruler) : 0
  const rulerLengthPx = mm(rulerLengthMm)
  const rulerWidthPx = mm(rulerWidthMm)
  const rulerChrome = draftingChrome(pxPerMm, Math.min(rulerLengthPx, rulerWidthPx) || 1)
  const squareSizeMm = setSquare ? setSquareSize(setSquare) : 0
  const squarePx = mm(squareSizeMm)
  const squareChrome = draftingChrome(pxPerMm, squarePx * 0.5 || 1)
  const chipText = compass ? `r ${formatCompassRadius(compass.radiusMm, settings.unit)}` : ''
  // Fixed-width pill (monospaced digits): no layout jump while the reading changes.
  const chipWidth = Math.max(60, chipText.length * 7 + 22)
  const dial = compass && compassGeometry ? compassDialLayout(compassGeometry.radiusPx, unit1, compass.rotation, chipWidth, drawPreview) : null
  // Keep the width grip inside the body, clear of the pen's edge zone, so a
  // stroke along the drawing edge still reaches the ink layer.
  const rulerWidthClearanceMm = penEdgeZoneForWidth(rulerWidthMm) + rulerChrome.handle / Math.max(pxPerMm, 1e-6) + 0.4
  const rulerWidthHandleY = mm(Math.max(0, rulerWidthMm / 2 - rulerWidthClearanceMm))
  const rulerHalfPx = rulerLengthPx / 2
  const rulerEndInset = Math.min(rulerChrome.handle + 3, Math.max(rulerChrome.handle, rulerHalfPx * 0.35))
  const squareSign = setSquare ? setSquareApexSign(setSquare) : -1
  const rulerChipX = Math.min(rulerHalfPx * 0.42, Math.max(0, rulerHalfPx - rulerEndInset - 110 * rulerChrome.scale))
  // Chip between the protractor numbers and the rotate grip at the apex, on the centre line.
  const squareChipY = squareSign * Math.max(
    squarePx * 0.305 + mm(4) + 13 * squareChrome.scale,
    Math.min(squarePx * 0.4, squarePx / 2 - squareChrome.handle * 2 - 20 * squareChrome.scale),
  )
  const chromeVars = (scale: number): CSSProperties => ({ '--lw-draft-chrome': String(scale) } as CSSProperties)
  const markChrome = draftingChrome(pxPerMm, 200)
  const pickKindActive = pickKind
  // Room for the two round buttons beside the ruler's handles; small rulers leave them to the options panel.
  const rulerButtonsFit = rulerLengthPx > 2 * rulerEndInset + 3 * 24 * rulerChrome.scale + 40
  const squareButtonsFit = squareSizeMm >= 110
  const offsetText = (kind: 'ruler' | 'setSquare', pose: DraftingPose) => `∥ ${formatParallelOffset(parallelOffsetMm(pose, sourceWidth, sourceHeight), settings.unit)}`
  /** Dashed line where the shift started: the reference the readout measures from. */
  const referenceLine = (kind: 'ruler' | 'setSquare', pose: DraftingPose) => {
    if (!pose.parallel || !pose.parallelRef) return null
    if (Math.abs(parallelOffsetMm(pose, sourceWidth, sourceHeight)) < 0.05) return null
    const reach = Math.hypot(viewport.width, viewport.height) * 1.5
    const localY = mm(parallelEdgeLocalY(kind, pose))
    const cos = Math.cos(pose.rotation)
    const sin = Math.sin(pose.rotation)
    const ox = nx(pose.parallelRef.x) - sin * localY
    const oy = ny(pose.parallelRef.y) + cos * localY
    return (
      <line
        className="lw-drafting-refline"
        x1={ox - cos * reach}
        y1={oy - sin * reach}
        x2={ox + cos * reach}
        y2={oy + sin * reach}
      />
    )
  }
  const offsetChip = (kind: 'ruler' | 'setSquare', pose: DraftingPose, y: number, scale: number) => {
    const text = offsetText(kind, pose)
    const width = (text.length * 7.4 + 20) * scale
    const flip = upsideDown(pose.rotation)
    return (
      <g
        className="lw-drafting-offset"
        transform={`translate(0 ${y}) scale(${scale})${flip ? ' rotate(180)' : ''}`}
        onPointerDown={(event) => tapAction(event, () => onResetParallel?.(kind))}
      >
        <rect className="lw-drafting-offset-bg" x={-width / scale / 2} y="-11" width={width / scale} height="22" rx="11" />
        <text className="lw-drafting-offset-text" x="0" y="4.2">{text}</text>
        <title>Abstand zur Bezugslinie · tippen setzt die Kante als neuen Nullpunkt</title>
      </g>
    )
  }
  const marker = (point: SheetPoint, label: string, key: string) => (
    <g key={key} className="lw-drafting-mark" transform={`translate(${nx(point.x)} ${ny(point.y)}) scale(${markChrome.scale})`}>
      <circle className="lw-drafting-mark-ring" r="6" />
      <path className="lw-drafting-mark-cross" d="M -9 0 H 9 M 0 -9 V 9" />
      <text className="lw-drafting-mark-label" x="9" y="-7">{label}</text>
    </g>
  )
  const placedPoints = [ruler, setSquare].flatMap((pose, index) => (
    pose?.throughA && pose.throughB ? [{ key: `t${index}a`, point: pose.throughA, label: 'A' }, { key: `t${index}b`, point: pose.throughB, label: 'B' }] : []
  ))

  return (
    <svg
      ref={svgRef}
      className={`lw-drafting-layer ${settings.translucent ? 'is-translucent' : ''} ${pickKindActive ? 'is-picking' : ''}`}
      width="100%"
      height="100%"
      viewBox={`0 0 ${viewport.width} ${viewport.height}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      <defs>
        <clipPath id={clipId}><rect x="0" y="0" width={viewport.width} height={viewport.height} /></clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        {ruler && referenceLine('ruler', ruler)}
        {setSquare && referenceLine('setSquare', setSquare)}
      </g>
      {ruler && (
        <g
          className={`lw-drafting-tool is-ruler ${ruler.pinned ? 'is-pinned' : ''}`}
          transform={`translate(${nx(ruler.x)} ${ny(ruler.y)}) rotate(${degrees(ruler.rotation)})`}
        >
          <g style={chromeVars(rulerChrome.scale)}>
            <RulerBody lengthMm={rulerLengthMm} widthMm={rulerWidthMm} pxPerMm={pxPerMm} unit={settings.unit} flipLabels={upsideDown(ruler.rotation)} onGrab={grabRuler} />
          </g>
          {!ruler.pinned && (
            <>
              {!ruler.parallel && (
                <g
                  transform={`translate(${rulerHalfPx - rulerEndInset} 0) scale(${rulerChrome.scale})`}
                  onPointerDown={(event) => beginDrag('ruler', 'rotate', event)}
                >
                  <circle className="lw-drafting-rotate" r="9">
                    <title>Drehen (Alt: ohne Winkelraster)</title>
                  </circle>
                  <RotateGlyph />
                </g>
              )}
              {parallelTools && rulerButtonsFit && (
                <>
                  <ToolToggle
                    x={-rulerHalfPx + rulerEndInset + 26 * rulerChrome.scale}
                    y={0}
                    scale={rulerChrome.scale}
                    active={Boolean(ruler.parallel)}
                    className="is-parallel"
                    title={ruler.parallel ? 'Parallel verschieben beenden (G)' : 'Parallel verschieben: Winkel gesperrt, das Lineal gleitet nur quer zur Kante (G)'}
                    onPress={(event) => tapAction(event, () => onToggleParallel?.('ruler'))}
                  >
                    <ParallelIcon />
                  </ToolToggle>
                  <ToolToggle
                    x={-rulerHalfPx + rulerEndInset + 52 * rulerChrome.scale}
                    y={0}
                    scale={rulerChrome.scale}
                    active={pickKindActive === 'ruler'}
                    className="is-through"
                    title={pickKindActive === 'ruler' ? 'Abbrechen (Esc)' : 'Kante durch zwei Punkte legen: nacheinander zwei Punkte auf dem Blatt antippen (Z)'}
                    onPress={(event) => tapAction(event, () => onTogglePick?.('ruler'))}
                  >
                    <ThroughIcon />
                  </ToolToggle>
                </>
              )}
              <g
                className="lw-drafting-length"
                transform={`translate(${-rulerHalfPx + rulerEndInset} 0) scale(${rulerChrome.scale})`}
                onPointerDown={(event) => beginDrag('ruler', 'length', event)}
              >
                <circle className="lw-drafting-length-bg" r="9" />
                <path className="lw-drafting-length-icon" d="M -5 0 h 10 M -5 0 l 2.4 -2.4 M -5 0 l 2.4 2.4 M 5 0 l -2.4 -2.4 M 5 0 l -2.4 2.4" />
                <title>Länge ändern (Alt: millimetergenau)</title>
              </g>
              <g
                className="lw-drafting-width"
                transform={`translate(0 ${rulerWidthHandleY}) scale(${rulerChrome.scale})`}
                onPointerDown={(event) => beginDrag('ruler', 'width', event)}
              >
                <circle className="lw-drafting-length-bg" r="9" />
                <path className="lw-drafting-length-icon" d="M 0 -5 v 10 M 0 -5 l -2.4 2.4 M 0 -5 l 2.4 2.4 M 0 5 l -2.4 -2.4 M 0 5 l 2.4 -2.4" />
                <title>Breite ändern (Alt: halbe Millimeter)</title>
              </g>
            </>
          )}
          {ruler.pinned && (
            <g transform={`translate(${rulerHalfPx - rulerEndInset} 0) scale(${rulerChrome.scale})`}>
              <PinGlyph x={0} y={0} />
            </g>
          )}
          {parallelTools && ruler.parallel ? offsetChip('ruler', ruler, 0, rulerChrome.scale) : (
            <ToolChip
              // Beside the width grip, which sits on the centre line.
              x={rulerChipX}
              y={0}
              scale={rulerChrome.scale}
              flip={upsideDown(ruler.rotation)}
              angle={formatDegrees(ruler.rotation)}
              detail={`${formatLength(rulerLengthMm, settings.unit)} × ${formatLength(rulerWidthMm, settings.unit)}`}
            />
          )}
        </g>
      )}
      {setSquare && (
        <g
          className={`lw-drafting-tool is-setsquare ${setSquare.pinned ? 'is-pinned' : ''}`}
          transform={`translate(${nx(setSquare.x)} ${ny(setSquare.y)}) rotate(${degrees(setSquare.rotation)})`}
        >
          <g style={chromeVars(squareChrome.scale)}>
            <SetSquareBody
              sizeMm={squareSizeMm}
              pxPerMm={pxPerMm}
              unit={settings.unit}
              flipped={Boolean(setSquare.flipped)}
              parallels={settings.setSquareParallels}
              flipLabels={upsideDown(setSquare.rotation)}
              onGrab={grabSetSquare}
            />
          </g>
          {!setSquare.pinned && (
            <>
              {!setSquare.parallel && (
                <g
                  transform={`translate(0 ${squareSign * (squarePx / 2 - squareChrome.handle - 3)}) scale(${squareChrome.scale})`}
                  onPointerDown={(event) => beginDrag('setSquare', 'rotate', event)}
                >
                  <circle className="lw-drafting-rotate" r="9">
                    <title>Drehen (Alt: ohne Winkelraster)</title>
                  </circle>
                  <RotateGlyph />
                </g>
              )}
              {parallelTools && squareButtonsFit && (
                <>
                  <ToolToggle
                    x={mm(16)}
                    y={squareSign * mm(22)}
                    scale={squareChrome.scale}
                    active={Boolean(setSquare.parallel)}
                    className="is-parallel"
                    title={setSquare.parallel ? 'Parallel verschieben beenden (G)' : 'Parallel verschieben: Winkel gesperrt, das Geodreieck gleitet nur quer zur langen Kante (G)'}
                    onPress={(event) => tapAction(event, () => onToggleParallel?.('setSquare'))}
                  >
                    <ParallelIcon />
                  </ToolToggle>
                  <ToolToggle
                    x={0}
                    y={squareSign * mm(38)}
                    scale={squareChrome.scale}
                    active={pickKindActive === 'setSquare'}
                    className="is-through"
                    title={pickKindActive === 'setSquare' ? 'Abbrechen (Esc)' : 'Lange Kante durch zwei Punkte legen: nacheinander zwei Punkte auf dem Blatt antippen (Z)'}
                    onPress={(event) => tapAction(event, () => onTogglePick?.('setSquare'))}
                  >
                    <ThroughIcon />
                  </ToolToggle>
                </>
              )}
              <g
                className="lw-drafting-action is-flip"
                transform={`translate(${-mm(16)} ${squareSign * mm(22)}) scale(${squareChrome.scale})`}
                onPointerDown={(event) => tapAction(event, () => {
                  onActivate?.('setSquare')
                  onMove('setSquare', { ...setSquare, flipped: !setSquare.flipped })
                })}
              >
                <circle className="lw-drafting-action-bg" r="9" />
                <path className="lw-drafting-action-icon-stroke" d="M 0 -5 v 10 M -2 -3.5 l -4 3.5 l 4 3.5 z M 2 -3.5 l 4 3.5 l -4 3.5 z" />
                <title>Spiegeln: Spitze auf die andere Seite</title>
              </g>
            </>
          )}
          {setSquare.pinned && (
            <g transform={`translate(${mm(16)} ${squareSign * mm(22)}) scale(${squareChrome.scale})`}>
              <PinGlyph x={0} y={0} />
            </g>
          )}
          {parallelTools && setSquare.parallel ? offsetChip('setSquare', setSquare, squareChipY, squareChrome.scale) : (
            <ToolChip
              y={squareChipY}
              scale={squareChrome.scale}
              flip={upsideDown(setSquare.rotation)}
              angle={formatDegrees(setSquare.rotation)}
              detail={formatLength(squareSizeMm, settings.unit)}
            />
          )}
        </g>
      )}
      {compass && compassGeometry && dial && (
        <>
          {settings.compassCentreMark && (
            <g style={chromeVars(unit1)}>
              <path
                className="lw-drafting-centre-mark"
                d={`M ${nx(compass.x) - mm(1.6)} ${ny(compass.y)} h ${mm(3.2)} M ${nx(compass.x)} ${ny(compass.y) - mm(1.6)} v ${mm(3.2)}`}
              />
            </g>
          )}
          <g
            className={`lw-drafting-tool is-compass ${compass.pinned ? 'is-pinned' : ''}`}
            transform={`translate(${nx(compass.x)} ${ny(compass.y)})`}
            style={{ '--lw-u': String(unit1) } as CSSProperties}
          >
            <CompassBody radiusPx={compassGeometry.radiusPx} unit1={unit1} onMove={grabCompass} onDraw={drawCompass} />
            {drawPreview && dial.sweep && (
              <g className="lw-compass-sweep">
                <line className="lw-drafting-compass-ray" x1="0" y1="0" x2={Math.cos(drawPreview.from) * compassGeometry.radiusPx} y2={Math.sin(drawPreview.from) * compassGeometry.radiusPx} />
                <line className="lw-drafting-compass-ray" x1="0" y1="0" x2={Math.cos(drawPreview.to) * compassGeometry.radiusPx} y2={Math.sin(drawPreview.to) * compassGeometry.radiusPx} />
                <path className="lw-compass-angle" d={describePaperArc(0, 0, dial.sweep.arcRadius, drawPreview.from, drawPreview.to)} />
                <path className="lw-drafting-compass-arc is-halo" d={describePaperArc(0, 0, compassGeometry.radiusPx, drawPreview.from, drawPreview.to)} />
                <path className="lw-drafting-compass-arc" d={describePaperArc(0, 0, compassGeometry.radiusPx, drawPreview.from, drawPreview.to)} />
                <circle className="lw-drafting-compass-start" cx={Math.cos(drawPreview.from) * compassGeometry.radiusPx} cy={Math.sin(drawPreview.from) * compassGeometry.radiusPx} r={3.2 * unit1} />
                <g className="lw-compass-sweep-pill" transform={`translate(${dial.sweep.x} ${dial.sweep.y}) scale(${unit1})`}>
                  <rect x={-dial.sweep.width / 2} y="-12" width={dial.sweep.width} height="24" rx="12" />
                  <text x="0" y="4.2">{dial.sweep.text}</text>
                </g>
              </g>
            )}
            {/* Pencil end: sets the radius (and the direction the next circle starts from). */}
            <g className="lw-compass-handle" transform={`rotate(${degrees(compass.rotation)})`} onPointerDown={radiusCompass}>
              <circle className="lw-compass-handle-ring" cx={compassGeometry.radiusPx} cy="0" r={8 * unit1} />
              <circle className="lw-compass-handle-dot" cx={compassGeometry.radiusPx} cy="0" r={2.8 * unit1} />
              <circle className="lw-compass-hit" cx={compassGeometry.radiusPx} cy="0" r={compassGripPx(compassGeometry.radiusPx, unit1)}>
                <title>Radius einstellen: ziehen, rastet an Punkten ein und misst deren Abstand (Alt: frei)</title>
              </circle>
            </g>
            <g
              className="lw-compass-readout"
              transform={`translate(${dial.chip.x} ${dial.chip.y}) scale(${unit1})`}
              onPointerDown={chipCompass}
            >
              <rect
                className="lw-compass-chip"
                x={-chipWidth / 2}
                y="-12"
                width={chipWidth}
                height="24"
                rx="12"
              />
              <text className="lw-compass-chip-text" x="0" y="4.2">{chipText}</text>
              <rect
                className="lw-compass-hit"
                x={-chipWidth / 2 - COMPASS_CHIP_PAD_PX}
                y={-12 - COMPASS_CHIP_PAD_PX}
                width={chipWidth + 2 * COMPASS_CHIP_PAD_PX}
                height={24 + 2 * COMPASS_CHIP_PAD_PX}
                rx="16"
              >
                <title>Radius: antippen zum Eintippen, ziehen verschiebt den Zirkel</title>
              </rect>
              {typing && (
                <foreignObject x={-chipWidth / 2 - 8} y="-17" width={chipWidth + 16} height="34">
                  <input
                    className="lw-compass-input"
                    aria-label="Radius des Zirkels"
                    inputMode="decimal"
                    defaultValue={formatCompassRadius(compass.radiusMm, settings.unit).replace(/[^0-9,.]+/gu, '').replace(',', '.')}
                    ref={(node) => { if (node && document.activeElement !== node) { node.focus(); node.select() } }}
                    onPointerDown={(event) => event.stopPropagation()}
                    onKeyDown={(event) => {
                      event.stopPropagation()
                      if (event.key === 'Escape') { event.preventDefault(); typingCancelledRef.current = true; setTyping(false) }
                      if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
                    }}
                    onBlur={(event) => {
                      const mm = parseRadiusInput(event.currentTarget.value, settings.unit)
                      const cancelled = typingCancelledRef.current
                      typingCancelledRef.current = false
                      setTyping(false)
                      if (mm !== null && !cancelled) onMove('compass', asCompassPose({ ...compass, radiusMm: clampCompassRadius(mm) }))
                    }}
                  />
                </foreignObject>
              )}
            </g>
            {compass.pinned && (
              <g transform={`translate(0 ${40 * unit1}) scale(${unit1})`}>
                <PinGlyph x={0} y={0} />
              </g>
            )}
          </g>
          {hint && (
            <g className="lw-compass-hint" transform={`translate(${nx(hint.x)} ${ny(hint.y)}) scale(${unit1})`}>
              <circle className="lw-compass-hint-ring" r="12" />
              <circle className="lw-compass-hint-dot" r="2.4" />
              <text className="lw-compass-hint-text" x="16" y="-14">{SNAP_LABELS[hint.kind]}</text>
            </g>
          )}
        </>
      )}
      {placedPoints.map((entry) => marker(entry.point, entry.label, entry.key))}
      {(pickPoints ?? []).map((point, index) => marker(point, index === 0 ? 'A' : 'B', `p${index}`))}
      {readout && (
        <g className="lw-drafting-readout" transform={`translate(${nx(readout.x)} ${ny(readout.y) - 24})`}>
          <rect className="lw-drafting-readout-bg" x={-(readout.text.length * 7.1 + 18) / 2} y="-13" width={readout.text.length * 7.1 + 18} height="22" rx="7" />
          <text className="lw-drafting-readout-text" x="0" y="3">{readout.text}</text>
        </g>
      )}
    </svg>
  )
}

/** Extra touch room around the radius pill, screen px. */
const COMPASS_CHIP_PAD_PX = 5

/**
 * Where the dial's pills go, in layer px around the centre. The radius pill sits next to the handle: inside the circle
 * when there is room between the band and the centre grip, else beyond the ticks. The sweep pill sits on the bisector of
 * the arc, just outside the small angle arc at the centre, or beyond the ticks when the circle is too small for it.
 */
const compassDialLayout = (radiusPx: number, unit1: number, rotation: number, chipWidth: number, preview: { from: number; to: number } | null) => {
  const R = Math.max(radiusPx, 1)
  const bandHalf = COMPASS_BAND_PX / 2 * unit1
  const outside = R + bandHalf + (COMPASS_TICK_GAP_PX + COMPASS_TICK_MAJOR_PX + 6) * unit1
  const grip = compassGripPx(R, unit1)
  /**
   * A w×h pill along `angle`, shifted to one side of that radius (`side` ±1, 0 = on it) so the dashed lines stay visible: as far
   * out as it fits inside the band, unless it would then reach the centre grip; then beyond the ticks.
   */
  const place = (angle: number, width: number, height: number, side: number, insideFrom: number) => {
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const shift = side * (boxReach(angle + Math.PI / 2, width, height) + 3 * unit1)
    const at = (d: number) => ({ x: cos * d - sin * shift, y: sin * d + cos * shift })
    const farthest = (c: { x: number; y: number }) => Math.hypot(Math.abs(c.x) + width / 2, Math.abs(c.y) + height / 2)
    const limit = R - bandHalf - 6 * unit1
    let lo = 0
    let hi = R
    for (let k = 0; k < 14; k += 1) {
      const mid = (lo + hi) / 2
      if (farthest(at(mid)) <= limit) lo = mid
      else hi = mid
    }
    const inside = at(lo)
    const nearX = Math.max(Math.abs(inside.x) - width / 2, 0)
    const nearY = Math.max(Math.abs(inside.y) - height / 2, 0)
    if (farthest(inside) <= limit && Math.hypot(nearX, nearY) >= insideFrom) return inside
    const distance = outside + boxReach(angle, width, height)
    return { x: cos * distance, y: sin * distance }
  }
  const chipW = (chipWidth + 2 * COMPASS_CHIP_PAD_PX) * unit1
  const chipH = (24 + 2 * COMPASS_CHIP_PAD_PX) * unit1
  // On the radius to the handle; while an arc is drawn beside it, on the side the arc is not on (ahead of the pencil).
  const side = !preview ? 0 : preview.to < preview.from ? -1 : 1
  const chip = place(rotation, chipW, chipH, side, grip + 6 * unit1)
  let sweep: { x: number; y: number; width: number; text: string; arcRadius: number } | null = null
  if (preview && Math.abs(preview.to - preview.from) > 0.02) {
    const text = sweepLabel((preview.to - preview.from) * 180 / Math.PI)
    const width = Math.max(40, text.length * 7.5 + 18)
    const arcRadius = Math.max(8 * unit1, Math.min(30 * unit1, R * 0.4))
    const mid = (preview.from + preview.to) / 2
    const reach = boxReach(mid, width * unit1, 24 * unit1)
    const near = arcRadius + 6 * unit1 + reach
    const distance = near + reach <= R - bandHalf - 4 * unit1 ? near : outside + reach
    sweep = { x: Math.cos(mid) * distance, y: Math.sin(mid) * distance, width, text, arcRadius }
  }
  return { chip, sweep }
}

const describePaperArc = (cx: number, cy: number, radius: number, from: number, to: number) => {
  const delta = to - from
  const sweep = delta >= 0 ? 1 : 0
  const large = Math.abs(delta) > Math.PI ? 1 : 0
  const x1 = cx + Math.cos(from) * radius
  const y1 = cy + Math.sin(from) * radius
  const x2 = cx + Math.cos(to) * radius
  const y2 = cy + Math.sin(to) * radius
  return `M ${x1} ${y1} A ${radius} ${radius} 0 ${large} ${sweep} ${x2} ${y2}`
}
