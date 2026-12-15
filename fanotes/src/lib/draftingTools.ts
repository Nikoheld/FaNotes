import { DEFAULT_CONSTRUCTION_COLOR, normalizeConstructionColor } from './inkConstruction'
/**
 * Drafting tools (ruler, Geodreieck set square, compass) in real millimetres.
 *
 * Every pose lives in the sheet's normalised 0–1 space, so the tools follow the
 * ink when the page grows. Geometry is computed in "paper millimetres" where the
 * 900 source px paper column equals the 210 mm of an A4 sheet.
 */

/** A4 width in millimetres. The original paper column (900 source px) is 210 mm. */
export const A4_WIDTH_MM = 210
export const SOURCE_A4_PX = 900
export const MM_PER_INCH = 25.4
const MM_PER_SOURCE_PX = A4_WIDTH_MM / SOURCE_A4_PX

export const RULER_LENGTH_MM = 160
export const RULER_MIN_LENGTH_MM = 20
export const RULER_MAX_LENGTH_MM = 500
export const RULER_LENGTH_PRESETS_MM = [30, 50, 100, 150, 200, 300]
/** Default width of the ruler body, across the two drawing edges. */
export const RULER_WIDTH_MM = 26
export const RULER_MIN_WIDTH_MM = 10
export const RULER_MAX_WIDTH_MM = 80
export const RULER_WIDTH_PRESETS_MM = [18, 26, 40, 60]
/** Default body width. Geometry reads `rulerWidth(pose)`; this stays for callers that mean the default. */
export const RULER_HEIGHT_MM = RULER_WIDTH_MM

/** Geodreieck: the hypotenuse is the base with the centred scale and the protractor. */
export const SET_SQUARE_SIZE_MM = 160
export const SET_SQUARE_MIN_SIZE_MM = 80
export const SET_SQUARE_MAX_SIZE_MM = 400
export const SET_SQUARE_SIZE_PRESETS_MM = [160, 200, 250]
/** Leg of the default 45° set square (the base is the hypotenuse). */
export const SET_SQUARE_LEG_MM = SET_SQUARE_SIZE_MM / Math.SQRT2
/** Degree labels at the set-square protractor: a full 0–180° half circle around the base centre. */
export const SET_SQUARE_PROTRACTOR_DEGREES = Array.from({ length: 19 }, (_, index) => index * 10)

export const SNAP_MM = 3.2
/** A set square within this reach of a ruler edge lies down flush against it. */
export const ATTACH_DISTANCE_MM = 7
export const ATTACH_ANGLE_RAD = 10 * Math.PI / 180

export const COMPASS_MIN_RADIUS_MM = 1
export const COMPASS_MAX_RADIUS_MM = 200
export const COMPASS_DEFAULT_RADIUS_MM = 35
export const COMPASS_ARC_PRESETS_DEG = [30, 45, 60, 90, 180, 270]
export const COMPASS_CENTRE_MARK_MM = 1.6

export type DraftingKind = 'ruler' | 'setSquare' | 'compass'
export type DraftingUnit = 'cm' | 'in'
export type DraftingAngleStep = 0 | 1 | 5 | 15 | 45
export type DraftingMagnet = 'off' | 'soft' | 'normal' | 'strong'
export type ArcDirection = 'cw' | 'ccw'

export const DRAFTING_ANGLE_STEPS: DraftingAngleStep[] = [0, 1, 5, 15, 45]
export const DRAFTING_MAGNETS: DraftingMagnet[] = ['off', 'soft', 'normal', 'strong']

export type DraftingPose = {
  x: number
  y: number
  rotation: number
  /** Ruler: length of both drawing edges. */
  lengthMm?: number
  /** Ruler: distance between the two drawing edges. */
  widthMm?: number
  /** Set square: length of the base (hypotenuse). */
  sizeMm?: number
  /** Set square: apex on the other side of the base. */
  flipped?: boolean
  /** Compass radius. */
  radiusMm?: number
  /** Compass, older versions only: a radius lock. Never read any more; asCompassPose drops it. */
  locked?: boolean
  /** Dragging neither moves nor rotates the tool; drawing along it still works. */
  pinned?: boolean
  /** Parallel shift: the angle is locked and dragging only slides the tool across its edge. */
  parallel?: boolean
  /** Parallel shift: tool origin (sheet 0–1) when the reference line was set; none = the current pose. */
  parallelRef?: SheetPoint
  /** Parallel shift on the ruler: the edge (0 top, 1 bottom) the reference line is drawn for. */
  parallelEdge?: number
  /** "Through two points": the picked points, kept until the tool moves or ink is drawn. */
  throughA?: SheetPoint
  throughB?: SheetPoint
}

/** A point on the sheet in normalised 0–1 coordinates. */
export type SheetPoint = { x: number; y: number }

export type CompassPose = DraftingPose & {
  radiusMm: number
}

export type DraftingSettings = {
  unit: DraftingUnit
  /** Rotation handles and compass arcs snap to this step; 0 = free. */
  angleStep: DraftingAngleStep
  /** How far the pen may be from an edge and still land on it. */
  magnet: DraftingMagnet
  /** See-through tool bodies. */
  translucent: boolean
  rulerLengthMm: number
  /** Distance between the ruler's two drawing edges. */
  rulerWidthMm: number
  setSquareSizeMm: number
  /** Parallel lines inside the set square (for drawing parallels). */
  setSquareParallels: boolean
  /** Set square lies down flush against a nearby ruler edge and slides along it. */
  attachToRuler: boolean
  /** Circles and arcs also mark their centre with a small cross. */
  compassCentreMark: boolean
  /** Sweep direction of the preset arcs. */
  arcDirection: ArcDirection
  /** Options panel shown while a tool is out. */
  panelOpen: boolean
  /** Parallel shift: distance of one step button or arrow key press, in millimetres. */
  parallelStepMm: number
  /** Colour of construction strokes (Konstruktionsfarbe), `#rrggbb`. */
  constructionColor: string
  /** View only: false hides construction strokes in the note and in exports; nothing is deleted. */
  showConstruction: boolean
  /** Compass arcs and circles are drawn as construction strokes. */
  compassConstruction: boolean
  /** Konstruktionsmodus: every pen stroke is a construction stroke. Never stored: a new session starts with it off. */
  constructionMode: boolean
}

export const DEFAULT_DRAFTING_SETTINGS: DraftingSettings = {
  unit: 'cm',
  angleStep: 1,
  magnet: 'normal',
  translucent: true,
  rulerLengthMm: RULER_LENGTH_MM,
  rulerWidthMm: RULER_WIDTH_MM,
  setSquareSizeMm: SET_SQUARE_SIZE_MM,
  setSquareParallels: true,
  attachToRuler: true,
  compassCentreMark: false,
  arcDirection: 'cw',
  panelOpen: true,
  parallelStepMm: 5,
  constructionColor: DEFAULT_CONSTRUCTION_COLOR,
  showConstruction: true,
  compassConstruction: true,
  constructionMode: false,
}

export const PARALLEL_STEP_MIN_MM = 0.5
export const PARALLEL_STEP_MAX_MM = 200

export const DRAFTING_SETTINGS_STORAGE_KEY = 'fanotes.drafting.v1'

const clampNumber = (value: unknown, min: number, max: number, fallback: number) => {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

export const clampRulerLength = (mm: number) => clampNumber(mm, RULER_MIN_LENGTH_MM, RULER_MAX_LENGTH_MM, RULER_LENGTH_MM)

export const clampRulerWidth = (mm: number) => clampNumber(mm, RULER_MIN_WIDTH_MM, RULER_MAX_WIDTH_MM, RULER_WIDTH_MM)

export const clampSetSquareSize = (mm: number) => clampNumber(mm, SET_SQUARE_MIN_SIZE_MM, SET_SQUARE_MAX_SIZE_MM, SET_SQUARE_SIZE_MM)

export const normalizeDraftingSettings = (raw: unknown): DraftingSettings => {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const defaults = DEFAULT_DRAFTING_SETTINGS
  const angleStep = Number(source.angleStep)
  return {
    unit: source.unit === 'in' ? 'in' : 'cm',
    angleStep: (DRAFTING_ANGLE_STEPS as number[]).includes(angleStep) ? angleStep as DraftingAngleStep : defaults.angleStep,
    magnet: DRAFTING_MAGNETS.includes(source.magnet as DraftingMagnet) ? source.magnet as DraftingMagnet : defaults.magnet,
    translucent: typeof source.translucent === 'boolean' ? source.translucent : defaults.translucent,
    rulerLengthMm: clampRulerLength(Number(source.rulerLengthMm)),
    rulerWidthMm: clampRulerWidth(Number(source.rulerWidthMm)),
    setSquareSizeMm: clampSetSquareSize(Number(source.setSquareSizeMm)),
    setSquareParallels: typeof source.setSquareParallels === 'boolean' ? source.setSquareParallels : defaults.setSquareParallels,
    attachToRuler: typeof source.attachToRuler === 'boolean' ? source.attachToRuler : defaults.attachToRuler,
    compassCentreMark: typeof source.compassCentreMark === 'boolean' ? source.compassCentreMark : defaults.compassCentreMark,
    arcDirection: source.arcDirection === 'ccw' ? 'ccw' : 'cw',
    panelOpen: typeof source.panelOpen === 'boolean' ? source.panelOpen : defaults.panelOpen,
    parallelStepMm: clampNumber(source.parallelStepMm, PARALLEL_STEP_MIN_MM, PARALLEL_STEP_MAX_MM, defaults.parallelStepMm),
    constructionColor: normalizeConstructionColor(source.constructionColor),
    showConstruction: typeof source.showConstruction === 'boolean' ? source.showConstruction : defaults.showConstruction,
    compassConstruction: typeof source.compassConstruction === 'boolean' ? source.compassConstruction : defaults.compassConstruction,
    constructionMode: false,
  }
}

export const loadDraftingSettings = (): DraftingSettings => {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_DRAFTING_SETTINGS }
    const raw = localStorage.getItem(DRAFTING_SETTINGS_STORAGE_KEY)
    return normalizeDraftingSettings(raw ? JSON.parse(raw) : null)
  } catch {
    return { ...DEFAULT_DRAFTING_SETTINGS }
  }
}

export const saveDraftingSettings = (settings: DraftingSettings) => {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(DRAFTING_SETTINGS_STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // Private mode or full storage: the session keeps working without memory.
  }
}

export const magnetThresholdMm = (magnet: DraftingMagnet) => {
  if (magnet === 'off') return 0
  if (magnet === 'soft') return 1.6
  if (magnet === 'strong') return 6.5
  return SNAP_MM
}

export const angleStepRadians = (step: DraftingAngleStep) => step * Math.PI / 180

/** Rounds an angle to the configured step; 0 keeps it free. */
export const snapAngle = (radians: number, step: DraftingAngleStep) => {
  const stepRad = angleStepRadians(step)
  if (stepRad <= 0) return radians
  return Math.round(radians / stepRad) * stepRad
}

export const normalizeAngle = (radians: number) => {
  const turn = Math.PI * 2
  return ((radians % turn) + turn) % turn
}

export const degreesToRadians = (degrees: number) => degrees * Math.PI / 180

export const radiansToDegrees = (radians: number) => radians * 180 / Math.PI

export type DraftingEdge = {
  ax: number
  ay: number
  bx: number
  by: number
  /** Where the printed scale reads zero along the edge (0 = start, 0.5 = centre). */
  originT?: number
}

export type DraftingDisplay = {
  width: number
  height: number
}

export const mmToSourcePx = (mm: number) => mm * SOURCE_A4_PX / A4_WIDTH_MM

export const mmToNorm = (mm: number, sourceSize: number) => mmToSourcePx(mm) / Math.max(1, sourceSize)

/** Sheet millimetres per normalised unit, per axis. */
export const normToMm = (value: number, sourceSize: number) => value * Math.max(1, sourceSize) * MM_PER_SOURCE_PX

const displaySize = (
  sourceWidth: number,
  sourceHeight: number,
  display?: DraftingDisplay,
) => ({
  width: Math.max(1, display?.width ?? sourceWidth),
  height: Math.max(1, display?.height ?? sourceHeight),
})

/** Screen pixels per millimetre, using the sheet width as the 210 mm A4 column. */
export const pxPerMmOnDisplay = (
  sourceWidth: number,
  display?: DraftingDisplay,
) => displaySize(sourceWidth, sourceWidth, display).width / Math.max(1, sourceWidth) * SOURCE_A4_PX / A4_WIDTH_MM

export const rulerLength = (pose: DraftingPose) => clampRulerLength(pose.lengthMm ?? RULER_LENGTH_MM)

export const rulerWidth = (pose: DraftingPose) => clampRulerWidth(pose.widthMm ?? RULER_WIDTH_MM)

export const setSquareSize = (pose: DraftingPose) => clampSetSquareSize(pose.sizeMm ?? SET_SQUARE_SIZE_MM)

/** −1: apex above the base (local −y), +1: flipped, apex below. */
export const setSquareApexSign = (pose: DraftingPose) => (pose.flipped ? 1 : -1)

export const defaultRulerPose = (settings?: Partial<DraftingSettings>): DraftingPose => ({
  x: 0.5,
  y: 0.22,
  rotation: 0,
  lengthMm: clampRulerLength(settings?.rulerLengthMm ?? RULER_LENGTH_MM),
  widthMm: clampRulerWidth(settings?.rulerWidthMm ?? RULER_WIDTH_MM),
  pinned: false,
})

export const defaultSetSquarePose = (settings?: Partial<DraftingSettings>): DraftingPose => ({
  x: 0.5,
  y: 0.5,
  rotation: 0,
  sizeMm: clampSetSquareSize(settings?.setSquareSizeMm ?? SET_SQUARE_SIZE_MM),
  flipped: false,
  pinned: false,
})

export const defaultCompassPose = (): CompassPose => ({
  x: 0.44,
  y: 0.36,
  rotation: -Math.PI / 5,
  radiusMm: COMPASS_DEFAULT_RADIUS_MM,
  pinned: false,
})

export const defaultPoseFor = (kind: DraftingKind, settings?: Partial<DraftingSettings>): DraftingPose => {
  if (kind === 'ruler') return defaultRulerPose(settings)
  if (kind === 'setSquare') return defaultSetSquarePose(settings)
  return defaultCompassPose()
}

export const clampCompassRadius = (mm: number) => (
  Math.min(COMPASS_MAX_RADIUS_MM, Math.max(COMPASS_MIN_RADIUS_MM, Number.isFinite(mm) ? mm : COMPASS_DEFAULT_RADIUS_MM))
)

/** Normalised pose. The radius lock of older versions is gone: a pose that still carries `locked` is simply unlocked. */
export const asCompassPose = (pose: DraftingPose): CompassPose => {
  const { locked: _legacyLock, ...rest } = pose
  return { ...rest, radiusMm: clampCompassRadius(pose.radiusMm ?? COMPASS_DEFAULT_RADIUS_MM) }
}

export const compassRadiiNorm = (
  radiusMm: number,
  sourceWidth: number,
  sourceHeight: number,
  display?: DraftingDisplay,
) => {
  const rx = mmToNorm(radiusMm, sourceWidth)
  const { width, height } = displaySize(sourceWidth, sourceHeight, display)
  // Screen circle: rx * displayWidth === ry * displayHeight. Without this
  // correction a square millimetre becomes an ellipse as soon as the sheet
  // is wider or taller than the 900×1273 source page.
  return { rx, ry: rx * (width / height) }
}

export const radiusMmBetween = (
  ax: number,
  ay: number,
  bx: number,
  by: number,
  sourceWidth: number,
  sourceHeight: number,
  display?: DraftingDisplay,
) => {
  const { width, height } = displaySize(sourceWidth, sourceHeight, display)
  const pixels = Math.hypot((bx - ax) * width, (by - ay) * height)
  return pixels / Math.max(1e-6, pxPerMmOnDisplay(sourceWidth, { width, height }))
}

export const angleToPoint = (
  originX: number,
  originY: number,
  x: number,
  y: number,
  sourceWidth: number,
  sourceHeight: number,
  display?: DraftingDisplay,
) => {
  const { width, height } = displaySize(sourceWidth, sourceHeight, display)
  return Math.atan2((y - originY) * height, (x - originX) * width)
}

export const snapRadiusMm = (mm: number) => {
  const rounded = Math.round(mm)
  return Math.abs(mm - rounded) < 0.35 ? rounded : mm
}

export const shortestAngleDelta = (from: number, to: number) => {
  let delta = to - from
  // An infinite or huge delta never gets below π by subtracting turns one at a time: that loop did not end.
  if (!Number.isFinite(delta)) return 0
  if (Math.abs(delta) > Math.PI * 4) delta %= Math.PI * 2
  while (delta > Math.PI) delta -= Math.PI * 2
  while (delta < -Math.PI) delta += Math.PI * 2
  return delta
}

export type CompassSample = { x: number; y: number }

export const sampleCompassArc = (
  pose: CompassPose,
  fromAngle: number,
  toAngle: number,
  sourceWidth: number,
  sourceHeight: number,
  stepRad = 0.035,
  display?: DraftingDisplay,
): CompassSample[] => {
  const { rx, ry } = compassRadiiNorm(pose.radiusMm, sourceWidth, sourceHeight, display)
  const delta = toAngle - fromAngle
  if (Math.abs(delta) < 1e-8) {
    return [{
      x: pose.x + Math.cos(toAngle) * rx,
      y: pose.y + Math.sin(toAngle) * ry,
    }]
  }
  // A chord of the stored polyline leaves the true circle by at most 0.008 mm, so crossings read off it are exact to the millimetre.
  const step = Math.min(stepRad, Math.sqrt(8 * 0.008 / Math.max(1, pose.radiusMm)))
  const steps = Math.max(1, Math.ceil(Math.abs(delta) / step))
  const points: CompassSample[] = []
  for (let index = 1; index <= steps; index += 1) {
    const angle = fromAngle + delta * (index / steps)
    points.push({
      x: pose.x + Math.cos(angle) * rx,
      y: pose.y + Math.sin(angle) * ry,
    })
  }
  return points
}

/** Largest gap, in pixels, between a guided pen stroke and the compass circle it runs along. */
export const COMPASS_FILL_SAGITTA_PX = 0.1
/** A sample this far off the circle is not on it (the pen came in from outside, or the page grew). */
const COMPASS_FILL_ON_CIRCLE_MM = 0.25

/**
 * Points between two pen samples that both lie on the compass circle, along the arc. A fast pen sends
 * samples far apart, and a straight segment between them is a chord that cuts inside the circle (the
 * renderer's smoothing pulls it further in). Steps are fine enough that every chord's sagitta stays under
 * COMPASS_FILL_SAGITTA_PX on the screen and on the source page. The shorter way round is taken, unless
 * the gap is wide and `heading` (the sign of the previous step) says the pen was going the other way.
 * Returns the points strictly between `from` and `to`, each with its share of the way for interpolating
 * pressure and time; nothing when either sample is off the circle.
 */
export const compassArcFill = (
  pose: CompassPose,
  from: CompassSample,
  to: CompassSample,
  sourceWidth: number,
  sourceHeight: number,
  display?: DraftingDisplay,
  heading = 0,
): Array<CompassSample & { share: number }> => {
  const { rx, ry } = compassRadiiNorm(pose.radiusMm, sourceWidth, sourceHeight, display)
  if (!(rx > 1e-9) || !(ry > 1e-9)) return []
  const offCircle = (point: CompassSample) => (
    Math.abs(radiusMmBetween(pose.x, pose.y, point.x, point.y, sourceWidth, sourceHeight, display) - pose.radiusMm) > COMPASS_FILL_ON_CIRCLE_MM
  )
  if (offCircle(from) || offCircle(to)) return []
  const fromAngle = compassHeadingOf(pose, from, rx, ry)
  let delta = shortestAngleDelta(fromAngle, compassHeadingOf(pose, to, rx, ry))
  if (heading !== 0 && Math.sign(delta) !== Math.sign(heading) && Math.abs(delta) > Math.PI * 2 / 3) {
    delta += Math.sign(heading) * Math.PI * 2
  }
  const { width } = displaySize(sourceWidth, sourceHeight, display)
  const radiusPx = rx * Math.max(sourceWidth, width)
  // Sagitta of a step θ is r·(1 − cos θ/2) ≈ r·θ²/8.
  const stepRad = Math.min(0.05, Math.max(0.002, Math.sqrt(8 * COMPASS_FILL_SAGITTA_PX / Math.max(1e-6, radiusPx))))
  const steps = Math.ceil(Math.abs(delta) / stepRad)
  if (steps < 2) return []
  const points: Array<CompassSample & { share: number }> = []
  for (let index = 1; index < steps; index += 1) {
    const share = index / steps
    const angle = fromAngle + delta * share
    points.push({ x: pose.x + Math.cos(angle) * rx, y: pose.y + Math.sin(angle) * ry, share })
  }
  return points
}

/** Angle of a sheet point around the compass needle, in the parametrisation of compassRadiiNorm. */
const compassHeadingOf = (pose: CompassPose, point: CompassSample, rx: number, ry: number) => (
  Math.atan2((point.y - pose.y) / ry, (point.x - pose.x) / rx)
)

/** Sign of the turn from `before` to `from` around the needle: the way the pen is going (0 when unknown). */
export const compassTurnSign = (
  pose: CompassPose,
  before: CompassSample | null | undefined,
  from: CompassSample,
  sourceWidth: number,
  sourceHeight: number,
  display?: DraftingDisplay,
) => {
  if (!before) return 0
  const { rx, ry } = compassRadiiNorm(pose.radiusMm, sourceWidth, sourceHeight, display)
  if (!(rx > 1e-9) || !(ry > 1e-9)) return 0
  return Math.sign(shortestAngleDelta(compassHeadingOf(pose, before, rx, ry), compassHeadingOf(pose, from, rx, ry)))
}

export const sampleCompassCircle = (
  pose: CompassPose,
  sourceWidth: number,
  sourceHeight: number,
  display?: DraftingDisplay,
): CompassSample[] => {
  const points = sampleCompassArc(
    pose,
    pose.rotation,
    pose.rotation + Math.PI * 2,
    sourceWidth,
    sourceHeight,
    0.028,
    display,
  )
  const first = points[0]
  if (first) points.push({ x: first.x, y: first.y })
  return points
}

/** Two short strokes crossing at the needle: the centre mark of a construction. */
export const compassCentreMarkSegments = (
  pose: DraftingPose,
  sourceWidth: number,
  sourceHeight: number,
  display?: DraftingDisplay,
): CompassSample[][] => {
  const { rx, ry } = compassRadiiNorm(COMPASS_CENTRE_MARK_MM, sourceWidth, sourceHeight, display)
  return [
    [{ x: pose.x - rx, y: pose.y }, { x: pose.x + rx, y: pose.y }],
    [{ x: pose.x, y: pose.y - ry }, { x: pose.x, y: pose.y + ry }],
  ]
}

/** Signed sweep of a preset arc in the configured direction (screen y points down, so cw is positive). */
export const presetArcSweep = (degrees: number, direction: ArcDirection) => (
  degreesToRadians(Math.abs(degrees)) * (direction === 'ccw' ? -1 : 1)
)

export type CompassDrawEvent =
  | { type: 'begin'; pose: CompassPose }
  | { type: 'append'; pose: CompassPose; fromAngle: number; toAngle: number }
  | { type: 'commit'; pose: CompassPose }
  | { type: 'cancel' }
  | { type: 'circle'; pose: CompassPose }
  | { type: 'arc'; pose: CompassPose; sweep: number }

const rotateAround = (x: number, y: number, cx: number, cy: number, rotation: number) => {
  const dx = x - cx
  const dy = y - cy
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos }
}

/**
 * Tool-local millimetres → sheet point. The turn happens in millimetres: the
 * normalised sheet is not square, so rotating there would shear the tool
 * against its own drawing on screen.
 */
export const draftingLocalToNorm = (
  localX: number,
  localY: number,
  pose: DraftingPose,
  sourceWidth: number,
  sourceHeight: number,
) => {
  const turned = rotateAround(localX, localY, 0, 0, pose.rotation)
  return {
    x: pose.x + mmToNorm(turned.x, sourceWidth),
    y: pose.y + mmToNorm(turned.y, sourceHeight),
  }
}

export type DraftingFingers = readonly [{ x: number; y: number }, { x: number; y: number }]

/**
 * Two fingers carry a tool: it turns by as much as the line between them turns
 * and stays under their midpoint. Spreading the fingers changes nothing, the
 * length and width have their own grips. `from` is where the fingers took hold
 * of `pose`, `to` where they are now (both in sheet coordinates).
 */
export const twoFingerTurn = (
  pose: DraftingPose,
  from: DraftingFingers,
  to: DraftingFingers,
  sourceWidth: number,
  sourceHeight: number,
  angleStep: DraftingAngleStep = 0,
): DraftingPose => {
  const heading = ([a, b]: DraftingFingers) => Math.atan2(normToMm(b.y - a.y, sourceHeight), normToMm(b.x - a.x, sourceWidth))
  const middle = ([a, b]: DraftingFingers) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
  const rotation = snapAngle(pose.rotation + shortestAngleDelta(heading(from), heading(to)), angleStep)
  const held = middle(from)
  const now = middle(to)
  // The centre swings around the midpoint by the turn the tool really made (after snapping).
  const centre = rotateAround(
    normToMm(pose.x - held.x, sourceWidth),
    normToMm(pose.y - held.y, sourceHeight),
    0,
    0,
    rotation - pose.rotation,
  )
  return {
    ...pose,
    x: now.x + mmToNorm(centre.x, sourceWidth),
    y: now.y + mmToNorm(centre.y, sourceHeight),
    rotation,
  }
}

/**
 * Pulls the ruler's bottom edge to `localYMm` in the pose's own millimetres.
 * The top edge stays put and the centre walks with the new width.
 * Whole millimetres by default; `precise` keeps half millimetres.
 */
export const resizeRulerWidth = (
  pose: DraftingPose,
  localYMm: number,
  sourceWidth: number,
  sourceHeight: number,
  precise = false,
): DraftingPose => {
  const current = rulerWidth(pose)
  const raw = clampRulerWidth(localYMm + current / 2)
  const stepped = precise ? Math.round(raw * 2) / 2 : Math.round(raw)
  const widthMm = clampRulerWidth(stepped)
  const centre = draftingLocalToNorm(0, -current / 2 + widthMm / 2, pose, sourceWidth, sourceHeight)
  return { ...pose, x: centre.x, y: centre.y, widthMm }
}

/** Sheet point → tool-local millimetres (x along the tool, y across it). */
export const normToLocalMm = (
  x: number,
  y: number,
  pose: DraftingPose,
  sourceWidth: number,
  sourceHeight: number,
) => rotateAround(
  normToMm(x - pose.x, sourceWidth),
  normToMm(y - pose.y, sourceHeight),
  0,
  0,
  -pose.rotation,
)

/** Axis-aligned extent of a tool around its pose origin, in sheet millimetres, rotation applied. */
export const toolExtentMm = (kind: DraftingKind, pose: DraftingPose) => {
  let corners: Array<{ x: number; y: number }>
  if (kind === 'compass') {
    const radius = clampCompassRadius(pose.radiusMm ?? COMPASS_DEFAULT_RADIUS_MM)
    return { minX: -radius, maxX: radius, minY: -radius, maxY: radius }
  }
  if (kind === 'ruler') {
    const half = rulerLength(pose) / 2
    const across = rulerWidth(pose) / 2
    corners = [{ x: -half, y: -across }, { x: half, y: -across }, { x: half, y: across }, { x: -half, y: across }]
  } else {
    const half = setSquareSize(pose) / 2
    corners = [{ x: -half, y: 0 }, { x: half, y: 0 }, { x: 0, y: setSquareApexSign(pose) * half }]
  }
  const turned = corners.map((corner) => rotateAround(corner.x, corner.y, 0, 0, pose.rotation))
  return {
    minX: Math.min(...turned.map((corner) => corner.x)),
    maxX: Math.max(...turned.map((corner) => corner.x)),
    minY: Math.min(...turned.map((corner) => corner.y)),
    maxY: Math.max(...turned.map((corner) => corner.y)),
  }
}

/**
 * Moves a pose so the whole tool lies on the sheet where it fits. A tool larger
 * than the sheet keeps its origin (ruler centre, set-square base centre, compass
 * needle) on the sheet instead, so its drawing edge stays reachable.
 */
export const keepPoseOnSheet = <T extends DraftingPose>(
  kind: DraftingKind,
  pose: T,
  sourceWidth: number,
  sourceHeight: number,
  marginMm = 2,
): T => {
  const extent = toolExtentMm(kind, pose)
  const fit = (centre: number, min: number, max: number, size: number) => {
    const low = marginMm - min
    const high = size - marginMm - max
    if (low <= high) return Math.min(high, Math.max(low, centre))
    return Math.min(size - marginMm, Math.max(marginMm, centre))
  }
  const x = fit(normToMm(pose.x, sourceWidth), extent.minX, extent.maxX, normToMm(1, sourceWidth))
  const y = fit(normToMm(pose.y, sourceHeight), extent.minY, extent.maxY, normToMm(1, sourceHeight))
  return { ...pose, x: mmToNorm(x, sourceWidth), y: mmToNorm(y, sourceHeight) }
}

/** Moves a pose by sheet millimetres along the screen axes. */
export const nudgePose = <T extends DraftingPose>(
  pose: T,
  dxMm: number,
  dyMm: number,
  sourceWidth: number,
  sourceHeight: number,
): T => ({
  ...pose,
  x: pose.x + mmToNorm(dxMm, sourceWidth),
  y: pose.y + mmToNorm(dyMm, sourceHeight),
})

const pointInsideRuler = (
  x: number,
  y: number,
  pose: DraftingPose,
  sourceWidth: number,
  sourceHeight: number,
) => {
  const local = normToLocalMm(x, y, pose, sourceWidth, sourceHeight)
  const half = rulerLength(pose) / 2
  const across = rulerWidth(pose) / 2
  return local.x >= -half && local.x <= half && local.y >= -across - 0.6 && local.y <= across + 0.6
}

const pointInsideSetSquare = (
  x: number,
  y: number,
  pose: DraftingPose,
  sourceWidth: number,
  sourceHeight: number,
) => {
  const local = normToLocalMm(x, y, pose, sourceWidth, sourceHeight)
  const half = setSquareSize(pose) / 2
  const pad = 0.8
  const towardApex = local.y * setSquareApexSign(pose)
  return towardApex >= -pad && Math.abs(local.x) + Math.abs(local.y) <= half + pad
}

export const millimetresAlongEdge = (
  edge: DraftingEdge,
  t: number,
  sourceWidth: number,
  sourceHeight: number,
) => {
  const dxPx = (edge.bx - edge.ax) * sourceWidth
  const dyPx = (edge.by - edge.ay) * sourceHeight
  return (t - (edge.originT ?? 0)) * Math.hypot(dxPx, dyPx) * MM_PER_SOURCE_PX
}

/** Direction of an edge in sheet millimetres (isotropic), radians. */
export const edgeAngle = (edge: DraftingEdge, sourceWidth: number, sourceHeight: number) => (
  Math.atan2((edge.by - edge.ay) * sourceHeight, (edge.bx - edge.ax) * sourceWidth)
)

type LocalLine = {
  ax: number
  ay: number
  bx: number
  by: number
  originT: number
  /** Unit normal pointing away from the tool body; `null` for lines inside the body. */
  outward: { x: number; y: number } | null
}

const rulerLocalLines = (pose: DraftingPose): LocalLine[] => {
  const half = rulerLength(pose) / 2
  const across = rulerWidth(pose) / 2
  const top = -across
  const bottom = across
  return [
    { ax: -half, ay: top, bx: half, by: top, originT: 0, outward: { x: 0, y: -1 } },
    { ax: -half, ay: bottom, bx: half, by: bottom, originT: 0, outward: { x: 0, y: 1 } },
  ]
}

/**
 * Geodreieck in local millimetres: base from −S/2 to +S/2 on the x axis with the
 * scale zero at the centre, apex at (0, sign·S/2). Legs run from the base
 * corners to the apex so their scales start at the corner.
 */
const setSquareLocalLines = (pose: DraftingPose): LocalLine[] => {
  const half = setSquareSize(pose) / 2
  const sign = setSquareApexSign(pose)
  const diagonal = 1 / Math.SQRT2
  return [
    { ax: -half, ay: 0, bx: half, by: 0, originT: 0.5, outward: { x: 0, y: -sign } },
    { ax: -half, ay: 0, bx: 0, by: sign * half, originT: 0, outward: { x: -diagonal, y: sign * diagonal } },
    { ax: half, ay: 0, bx: 0, by: sign * half, originT: 0, outward: { x: diagonal, y: sign * diagonal } },
  ]
}

/** Centre line of the set square (base centre → apex): an alignment guide, not a drawing edge. */
const setSquareMidline = (pose: DraftingPose): LocalLine => {
  const half = setSquareSize(pose) / 2
  return { ax: 0, ay: 0, bx: 0, by: setSquareApexSign(pose) * half, originT: 0, outward: null }
}

const localLineToEdge = (line: LocalLine, pose: DraftingPose, sourceWidth: number, sourceHeight: number): DraftingEdge => {
  const a = draftingLocalToNorm(line.ax, line.ay, pose, sourceWidth, sourceHeight)
  const b = draftingLocalToNorm(line.bx, line.by, pose, sourceWidth, sourceHeight)
  return { ax: a.x, ay: a.y, bx: b.x, by: b.y, originT: line.originT }
}

const pointToLocalLineMm = (x: number, y: number, line: LocalLine) => {
  const vx = line.bx - line.ax
  const vy = line.by - line.ay
  const length2 = vx * vx + vy * vy
  const t = length2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((x - line.ax) * vx + (y - line.ay) * vy) / length2))
  return Math.hypot(x - (line.ax + t * vx), y - (line.ay + t * vy))
}

/** Distance from a sheet point to the nearest drawing edge of a ruler or set square, in millimetres. */
export const distanceToDrawingEdgeMm = (
  kind: DraftingKind,
  pose: DraftingPose,
  x: number,
  y: number,
  sourceWidth: number,
  sourceHeight: number,
) => {
  if (kind === 'compass') return Number.POSITIVE_INFINITY
  const local = normToLocalMm(x, y, pose, sourceWidth, sourceHeight)
  const lines = kind === 'ruler' ? rulerLocalLines(pose) : setSquareLocalLines(pose)
  return Math.min(...lines.map((line) => pointToLocalLineMm(local.x, local.y, line)))
}

/** Ink within this distance of a ruler or set square edge counts as drawn along it. */
export const ALONG_EDGE_MM = 3

/**
 * True when most of a stroke runs along a ruler or set square edge. Such a line is already exact and is the user's construction:
 * shape recognition must leave it alone, also with the magnet switched off.
 */
export const strokeRunsAlongDraftingTool = (
  points: ReadonlyArray<{ x: number; y: number }>,
  tools: ReadonlyArray<DraftingToolState>,
  sourceWidth: number,
  sourceHeight: number,
  toleranceMm = ALONG_EDGE_MM,
  share = 0.5,
) => {
  const guides = tools.filter((tool) => tool.kind !== 'compass')
  if (!guides.length || !points.length) return false
  let near = 0
  for (const point of points) {
    if (guides.some((tool) => distanceToDrawingEdgeMm(tool.kind, tool.pose, point.x, point.y, sourceWidth, sourceHeight) <= toleranceMm)) {
      near += 1
    }
  }
  return near / points.length >= share
}

/**
 * A pen landing on the tool body this close to a drawing edge is meant to draw
 * along it, not to move the tool; further inside, the body is a handle.
 */
export const PEN_EDGE_ZONE_MM = 6

/**
 * Pen zone on a ruler edge. A narrow ruler keeps a strip in the middle for
 * grabbing: the zone shrinks instead of eating the whole body.
 */
export const penEdgeZoneForWidth = (widthMm: number) => {
  const half = Math.max(0, widthMm) / 2
  return Math.min(PEN_EDGE_ZONE_MM, Math.max(0, half - 1.5))
}

/** Page scale at which grips are the size they were designed at (9 px handles). */
const CHROME_REFERENCE_PX_PER_MM = 3.8

export type DraftingChrome = {
  /** 1 is a normal tool on a normal page. Smaller tools and pages scale down together. */
  scale: number
  handle: number
  arm: number
  tick: number
  fontFloor: number
}

/**
 * Screen chrome for a drafting tool.
 * `spanPx` is the tool's short side (ruler: the smaller of length and width;
 * compass: the radius). Past a point a fixed grip is bigger than the tool and
 * the shape reads as a squashed block, so the grip follows the span.
 */
export const draftingChrome = (pxPerMm: number, spanPx: number): DraftingChrome => {
  const px = Number.isFinite(pxPerMm) && pxPerMm > 0 ? pxPerMm : CHROME_REFERENCE_PX_PER_MM
  const span = Number.isFinite(spanPx) && spanPx > 0 ? spanPx : 160
  const page = Math.min(1.2, Math.max(0.34, px / CHROME_REFERENCE_PX_PER_MM))
  const fit = Math.min(1, Math.max(0.22, span / 78))
  const scale = Math.min(page, fit)
  return {
    scale,
    handle: 9 * scale,
    arm: Math.min(10 * scale, Math.max(2 * scale, span * 0.14)),
    tick: 8 * scale,
    fontFloor: 7 * scale,
  }
}

/** Finest tick level that still has a gap on screen. 0 = every minor tick. */
export const visibleTickLevel = (pxPerMm: number, unit: DraftingUnit): 0 | 1 | 2 => {
  const px = Math.max(0, pxPerMm)
  const minorMm = unit === 'in' ? MM_PER_INCH / 16 : 1
  const midMm = unit === 'in' ? MM_PER_INCH / 4 : 5
  if (px * minorMm >= 3.1) return 0
  if (px * midMm >= 3.1) return 1
  return 2
}

export const rulerDrawingEdges = (pose: DraftingPose, sourceWidth: number, sourceHeight: number): DraftingEdge[] => (
  rulerLocalLines(pose).map((line) => localLineToEdge(line, pose, sourceWidth, sourceHeight))
)

export const setSquareDrawingEdges = (pose: DraftingPose, sourceWidth: number, sourceHeight: number): DraftingEdge[] => (
  setSquareLocalLines(pose).map((line) => localLineToEdge(line, pose, sourceWidth, sourceHeight))
)

export const draftingEdges = (
  kind: DraftingKind,
  pose: DraftingPose,
  sourceWidth: number,
  sourceHeight: number,
) => {
  if (kind === 'compass') return []
  return (kind === 'ruler' ? rulerDrawingEdges : setSquareDrawingEdges)(pose, sourceWidth, sourceHeight)
}

export type SnapResult = {
  x: number
  y: number
  kind: DraftingKind
  edgeIndex: number
  /** Reading on the printed scale; negative left of a centred zero. */
  millimetres: number
  /** Direction of the edge (or of the compass pencil) in sheet millimetres, radians. */
  angle: number
}

const projectOnCompass = (
  x: number,
  y: number,
  pose: CompassPose,
  sourceWidth: number,
  sourceHeight: number,
  thresholdMm: number,
  display?: DraftingDisplay,
): SnapResult | null => {
  const { rx, ry } = compassRadiiNorm(pose.radiusMm, sourceWidth, sourceHeight, display)
  if (rx < 1e-6 || ry < 1e-6) return null
  const distMm = radiusMmBetween(pose.x, pose.y, x, y, sourceWidth, sourceHeight, display)
  if (Number.isFinite(thresholdMm) && Math.abs(distMm - pose.radiusMm) > thresholdMm) return null
  const angle = angleToPoint(pose.x, pose.y, x, y, sourceWidth, sourceHeight, display)
  return {
    x: pose.x + Math.cos(angle) * rx,
    y: pose.y + Math.sin(angle) * ry,
    kind: 'compass',
    edgeIndex: 0,
    millimetres: pose.radiusMm,
    angle,
  }
}

const projectOnEdge = (x: number, y: number, edge: DraftingEdge) => {
  const vx = edge.bx - edge.ax
  const vy = edge.by - edge.ay
  const length2 = vx * vx + vy * vy
  if (length2 < 1e-12) return { x: edge.ax, y: edge.ay, t: 0, distance: Math.hypot(x - edge.ax, y - edge.ay) }
  const t = Math.max(0, Math.min(1, ((x - edge.ax) * vx + (y - edge.ay) * vy) / length2))
  const px = edge.ax + t * vx
  const py = edge.ay + t * vy
  return { x: px, y: py, t, distance: Math.hypot(x - px, y - py) }
}

/** Distance between two sheet points in millimetres. */
const distanceMm = (ax: number, ay: number, bx: number, by: number, sourceWidth: number, sourceHeight: number) => (
  Math.hypot(normToMm(bx - ax, sourceWidth), normToMm(by - ay, sourceHeight))
)

const edgeSnap = (
  x: number,
  y: number,
  kind: DraftingKind,
  edge: DraftingEdge,
  edgeIndex: number,
  sourceWidth: number,
  sourceHeight: number,
): SnapResult & { distanceMm: number } => {
  const projected = projectOnEdge(x, y, edge)
  return {
    x: projected.x,
    y: projected.y,
    kind,
    edgeIndex,
    millimetres: millimetresAlongEdge(edge, projected.t, sourceWidth, sourceHeight),
    angle: edgeAngle(edge, sourceWidth, sourceHeight),
    distanceMm: distanceMm(x, y, projected.x, projected.y, sourceWidth, sourceHeight),
  }
}

const nearestOnEdges = (
  x: number,
  y: number,
  kind: DraftingKind,
  edges: DraftingEdge[],
  sourceWidth: number,
  sourceHeight: number,
  thresholdMm: number,
): (SnapResult & { distanceMm: number }) | null => {
  let best: (SnapResult & { distanceMm: number }) | null = null
  edges.forEach((edge, edgeIndex) => {
    const candidate = edgeSnap(x, y, kind, edge, edgeIndex, sourceWidth, sourceHeight)
    if (candidate.distanceMm > thresholdMm) return
    if (!best || candidate.distanceMm < best.distanceMm) best = candidate
  })
  return best
}

const pointInsideBody = (tool: DraftingToolState, x: number, y: number, sourceWidth: number, sourceHeight: number) => (
  tool.kind === 'ruler'
    ? pointInsideRuler(x, y, tool.pose, sourceWidth, sourceHeight)
    : pointInsideSetSquare(x, y, tool.pose, sourceWidth, sourceHeight)
)

/** Screen floors of the snap band, so it stays catchable on a zoomed-out page. */
const SNAP_MIN_OUTSIDE_PX = 10
const SNAP_MIN_INSIDE_PX = 4
/** The inside band is this share of the outside one, and never wider than the cap. */
const SNAP_INSIDE_SHARE = 0.4
export const SNAP_INSIDE_MAX_MM = 1.5

/**
 * Capture band of the edge magnet in sheet millimetres: mostly outside the
 * body, a sliver inside. Millimetres scale with the page zoom by themselves; a
 * pixel floor keeps the band usable when the page is zoomed far out.
 */
export const snapBandMm = (thresholdMm: number, sourceWidth: number, display?: DraftingDisplay) => {
  if (thresholdMm <= 0) return { outsideMm: 0, insideMm: 0 }
  const pxPerMm = Math.max(1e-6, pxPerMmOnDisplay(sourceWidth, display))
  const outsideMm = Math.min(thresholdMm * 2.5, Math.max(thresholdMm, SNAP_MIN_OUTSIDE_PX / pxPerMm))
  const insideMm = Math.min(
    SNAP_INSIDE_MAX_MM,
    Math.max(thresholdMm * SNAP_INSIDE_SHARE, Math.min(SNAP_MIN_INSIDE_PX / pxPerMm, SNAP_INSIDE_MAX_MM)),
  )
  return { outsideMm, insideMm: Math.min(insideMm, outsideMm) }
}

export type DraftingToolState = { kind: DraftingKind; pose: DraftingPose }

export type SnapOptions = {
  /** Reach of the magnet in millimetres; 0 disables snapping entirely. */
  thresholdMm?: number
  /** Skip these tools (e.g. the compass while its own needle is being placed). */
  exclude?: DraftingKind[]
}

/**
 * Pulls a pen sample onto the nearest drawing edge (or compass circle). A pen
 * inside a ruler or set-square body always lands on that body's nearest edge —
 * on paper you cannot draw underneath the instrument either.
 */
export const snapToDraftingTools = (
  x: number,
  y: number,
  tools: DraftingToolState[],
  sourceWidth: number,
  sourceHeight: number,
  locked?: { kind: DraftingKind; edgeIndex: number } | null,
  display?: DraftingDisplay,
  options?: SnapOptions,
): SnapResult | null => {
  const thresholdMm = options?.thresholdMm ?? SNAP_MM
  const excluded = options?.exclude ?? []
  if (locked) {
    const tool = tools.find((item) => item.kind === locked.kind)
    if (tool && !excluded.includes(tool.kind)) {
      if (tool.kind === 'compass') {
        return projectOnCompass(x, y, asCompassPose(tool.pose), sourceWidth, sourceHeight, Number.POSITIVE_INFINITY, display)
      }
      const edges = draftingEdges(tool.kind, tool.pose, sourceWidth, sourceHeight)
      const edge = edges[locked.edgeIndex]
      if (edge) return edgeSnap(x, y, tool.kind, edge, locked.edgeIndex, sourceWidth, sourceHeight)
    }
  }
  if (thresholdMm <= 0) return null
  const band = snapBandMm(thresholdMm, sourceWidth, display)
  let best: SnapResult | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (const tool of tools) {
    if (excluded.includes(tool.kind)) continue
    if (tool.kind === 'compass') {
      const candidate = projectOnCompass(x, y, asCompassPose(tool.pose), sourceWidth, sourceHeight, band.outsideMm, display)
      if (!candidate) continue
      const distance = distanceMm(x, y, candidate.x, candidate.y, sourceWidth, sourceHeight)
      if (distance < bestDistance) {
        best = candidate
        bestDistance = distance
      }
      continue
    }
    const edges = draftingEdges(tool.kind, tool.pose, sourceWidth, sourceHeight)
    const inside = pointInsideBody(tool, x, y, sourceWidth, sourceHeight)
    // Outside the body the magnet reaches the full band; inside only a sliver
    // at the rim. Deeper in, the body is a handle and nothing snaps.
    const candidate = nearestOnEdges(x, y, tool.kind, edges, sourceWidth, sourceHeight, inside ? band.insideMm : band.outsideMm)
    if (!candidate) continue
    if (candidate.distanceMm < bestDistance) {
      best = {
        x: candidate.x,
        y: candidate.y,
        kind: candidate.kind,
        edgeIndex: candidate.edgeIndex,
        millimetres: candidate.millimetres,
        angle: candidate.angle,
      }
      bestDistance = candidate.distanceMm
    }
  }
  return best
}

/**
 * True when a pen landing at this sheet point is on the body of a ruler or set
 * square, deeper than the inside snap band. Such a pen-down grabs the tool and
 * never inks.
 */
export const penDownOnToolBody = (
  x: number,
  y: number,
  tools: DraftingToolState[],
  sourceWidth: number,
  sourceHeight: number,
  display?: DraftingDisplay,
  options?: SnapOptions,
) => {
  const thresholdMm = options?.thresholdMm ?? SNAP_MM
  const excluded = options?.exclude ?? []
  const band = snapBandMm(thresholdMm, sourceWidth, display)
  return tools.some((tool) => {
    if (tool.kind === 'compass' || excluded.includes(tool.kind)) return false
    if (!pointInsideBody(tool, x, y, sourceWidth, sourceHeight)) return false
    return distanceToDrawingEdgeMm(tool.kind, tool.pose, x, y, sourceWidth, sourceHeight) > (thresholdMm <= 0 ? 0 : band.insideMm)
  })
}

/**
 * Lays the set square flush against the nearest ruler edge: base or a leg (for
 * parallels and perpendiculars sliding along the ruler) or the centre line (for
 * a perpendicular through a point on the ruler). `null` when nothing is in reach.
 */
export const attachSetSquareToRuler = (
  square: DraftingPose,
  ruler: DraftingPose,
  sourceWidth: number,
  sourceHeight: number,
  reach: { distanceMm?: number; angleRad?: number } = {},
): DraftingPose | null => {
  const maxDistance = reach.distanceMm ?? ATTACH_DISTANCE_MM
  const maxAngle = reach.angleRad ?? ATTACH_ANGLE_RAD
  const toMm = (x: number, y: number) => ({ x: normToMm(x, sourceWidth), y: normToMm(y, sourceHeight) })
  const origin = toMm(square.x, square.y)
  const rulerLines = rulerLocalLines(ruler)
  const candidates = [...setSquareLocalLines(square), setSquareMidline(square)]
  let best: { rotation: number; shiftX: number; shiftY: number; score: number } | null = null
  for (const rulerLine of rulerLines) {
    if (!rulerLine.outward) continue
    const edge = localLineToEdge(rulerLine, ruler, sourceWidth, sourceHeight)
    const a = toMm(edge.ax, edge.ay)
    const b = toMm(edge.bx, edge.by)
    const edgeLength = Math.hypot(b.x - a.x, b.y - a.y)
    if (edgeLength < 1e-6) continue
    const edgeDirection = Math.atan2(b.y - a.y, b.x - a.x)
    const outward = rotateAround(rulerLine.outward.x, rulerLine.outward.y, 0, 0, ruler.rotation)
    for (const line of candidates) {
      const localDirection = Math.atan2(line.by - line.ay, line.bx - line.ax)
      const worldDirection = square.rotation + localDirection
      // Lines have no head: the smallest turn that makes them parallel, in (−90°, 90°].
      let delta = edgeDirection - worldDirection
      delta = ((delta + Math.PI / 2) % Math.PI + Math.PI) % Math.PI - Math.PI / 2
      if (Math.abs(delta) > maxAngle) continue
      const rotation = square.rotation + delta
      const midLocal = { x: (line.ax + line.bx) / 2, y: (line.ay + line.by) / 2 }
      const midRotated = rotateAround(midLocal.x, midLocal.y, 0, 0, rotation)
      const mid = { x: origin.x + midRotated.x, y: origin.y + midRotated.y }
      const signedDistance = (mid.x - a.x) * outward.x + (mid.y - a.y) * outward.y
      if (Math.abs(signedDistance) > maxDistance) continue
      const along = ((mid.x - a.x) * (b.x - a.x) + (mid.y - a.y) * (b.y - a.y)) / (edgeLength * edgeLength)
      if (along < -0.15 || along > 1.15) continue
      if (line.outward) {
        const squareOutward = rotateAround(line.outward.x, line.outward.y, 0, 0, rotation)
        // Flush means the square's outside faces the ruler body, never overlaps it.
        if (squareOutward.x * outward.x + squareOutward.y * outward.y > -0.5) continue
      }
      const score = Math.abs(signedDistance) + Math.abs(delta) * 25
      if (!best || score < best.score) {
        best = {
          rotation,
          shiftX: -signedDistance * outward.x,
          shiftY: -signedDistance * outward.y,
          score,
        }
      }
    }
  }
  if (!best) return null
  return {
    ...square,
    rotation: best.rotation,
    x: square.x + mmToNorm(best.shiftX, sourceWidth),
    y: square.y + mmToNorm(best.shiftY, sourceHeight),
  }
}

export const formatMillimetres = (mm: number) => {
  if (Math.abs(mm) >= 10) {
    const cm = Math.round(mm) / 10
    return `${(Number.isInteger(cm) ? cm.toFixed(0) : cm.toFixed(1)).replace('.', ',')} cm`
  }
  return `${Math.round(mm)} mm`
}

export const formatInches = (mm: number) => `${(mm / MM_PER_INCH).toFixed(2).replace('.', ',')}″`

/** Length in the configured unit; `signed` prints a centred scale reading with its sign. */
export const formatLength = (mm: number, unit: DraftingUnit = 'cm', signed = false) => {
  const magnitude = unit === 'in' ? formatInches(Math.abs(mm)) : formatMillimetres(Math.abs(mm))
  if (!signed || Math.abs(mm) < 0.05) return magnitude
  return `${mm < 0 ? '−' : '+'}${magnitude}`
}

/** Angle of a line, folded to 0–180°: a ruler turned by 190° draws the same line as one at 10°. */
export const formatDegrees = (radians: number) => {
  const degrees = ((radians * 180 / Math.PI) % 360 + 360) % 360
  const folded = degrees > 180 ? 360 - degrees : degrees
  return `${folded.toFixed(0)}°`
}

/** Heading of a tool, 0–359° (as typed into the options panel). */
export const formatHeading = (radians: number) => {
  const degrees = Math.round(radiansToDegrees(normalizeAngle(radians)) * 10) / 10
  return `${(degrees >= 360 ? 0 : degrees).toFixed(degrees % 1 ? 1 : 0)}°`
}

export const formatArcDegrees = (radians: number) => {
  const degrees = Math.abs(radians) * 180 / Math.PI
  if (degrees >= 359.2) return '360°'
  return `${degrees.toFixed(0)}°`
}

export const draftingToolLabel = (kind: DraftingKind) => {
  if (kind === 'ruler') return 'Lineal'
  if (kind === 'setSquare') return 'Geodreieck'
  return 'Zirkel'
}

/** Tick marks along a scale of `lengthMm`, in millimetres from the zero mark. */
export type ScaleTick = { mm: number; level: 0 | 1 | 2; label: string | null }

export const scaleTicks = (lengthMm: number, unit: DraftingUnit, startMm = 0): ScaleTick[] => {
  const ticks: ScaleTick[] = []
  if (unit === 'in') {
    const sixteenth = MM_PER_INCH / 16
    const count = Math.floor((lengthMm - startMm) / sixteenth + 1e-6)
    for (let index = 0; index <= count; index += 1) {
      const mm = startMm + index * sixteenth
      const level = index % 16 === 0 ? 2 : index % 4 === 0 ? 1 : 0
      ticks.push({ mm, level, label: level === 2 ? String(index / 16) : null })
    }
    return ticks
  }
  const count = Math.floor(lengthMm - startMm + 1e-6)
  for (let index = 0; index <= count; index += 1) {
    const mm = startMm + index
    const level = mm % 10 === 0 ? 2 : mm % 5 === 0 ? 1 : 0
    ticks.push({ mm, level, label: level === 2 ? String(Math.round(mm / 10)) : null })
  }
  return ticks
}

/* ------------------------------------------------------------------ */
/* Parallel shift and "edge through two points"                        */
/* ------------------------------------------------------------------ */

type StraightKind = 'ruler' | 'setSquare'

/** Points closer than this are one point, not a line (millimetres). */
export const THROUGH_POINTS_MIN_MM = 1
/** The ruler or set square reaches this far past both picked points. */
export const THROUGH_POINTS_MARGIN_MM = 6
/** Inches snap to sixteenths, like the printed scale. */
export const PARALLEL_INCH_SNAP_MM = MM_PER_INCH / 16

const toSheetMm = (point: SheetPoint, sourceWidth: number, sourceHeight: number) => ({
  x: normToMm(point.x, sourceWidth),
  y: normToMm(point.y, sourceHeight),
})

/**
 * Unit normal of a tool's drawing edge, oriented to point down (or right for a
 * vertical edge): "+" in every parallel-shift readout and step means that way.
 */
export const parallelNormal = (rotation: number) => {
  let x = -Math.sin(rotation)
  let y = Math.cos(rotation)
  if (y < -1e-9 || (Math.abs(y) <= 1e-9 && x < 0)) {
    x = -x
    y = -y
  }
  return { x, y }
}

/** Where the reference line was set: the stored origin, or the tool itself while none was stored. */
export const parallelReference = (pose: DraftingPose): SheetPoint => pose.parallelRef ?? { x: pose.x, y: pose.y }

/** Signed distance of the tool's edge from the reference line, millimetres, along `parallelNormal`. */
export const parallelOffsetMm = (pose: DraftingPose, sourceWidth: number, sourceHeight: number) => {
  const ref = parallelReference(pose)
  const normal = parallelNormal(pose.rotation)
  return normToMm(pose.x - ref.x, sourceWidth) * normal.x + normToMm(pose.y - ref.y, sourceHeight) * normal.y
}

/** Slides a pose across its edge by `distanceMm` (positive = along `parallelNormal`). */
export const shiftPoseAcross = <T extends DraftingPose>(
  pose: T,
  distanceMm: number,
  sourceWidth: number,
  sourceHeight: number,
): T => {
  const normal = parallelNormal(pose.rotation)
  return {
    ...pose,
    x: pose.x + mmToNorm(distanceMm * normal.x, sourceWidth),
    y: pose.y + mmToNorm(distanceMm * normal.y, sourceHeight),
  }
}

/** Offset snapped to whole millimetres (sixteenth inches); the magnet "off" leaves it free. */
export const snapParallelOffsetMm = (mm: number, unit: DraftingUnit, magnet: DraftingMagnet) => {
  if (magnet === 'off') return mm
  const grid = unit === 'in' ? PARALLEL_INCH_SNAP_MM : 1
  const snapped = Math.round(mm / grid) * grid
  return Math.abs(snapped) < 1e-9 ? 0 : snapped
}

export type ParallelDragOptions = { unit: DraftingUnit; magnet: DraftingMagnet; free?: boolean }

/**
 * A drag of the tool body in a parallel shift: only the part of the pointer's
 * movement across the edge counts, and the resulting distance from the
 * reference line snaps. The angle and the position along the edge stay put.
 */
export const dragParallelPose = <T extends DraftingPose>(
  origin: T,
  dragMm: { x: number; y: number },
  options: ParallelDragOptions,
  sourceWidth: number,
  sourceHeight: number,
): T => {
  const normal = parallelNormal(origin.rotation)
  const start = parallelOffsetMm(origin, sourceWidth, sourceHeight)
  const raw = start + dragMm.x * normal.x + dragMm.y * normal.y
  const target = options.free ? raw : snapParallelOffsetMm(raw, options.unit, options.magnet)
  return shiftPoseAcross(origin, target - start, sourceWidth, sourceHeight)
}

/** One step button or arrow key: slides by exactly `stepMm`, `direction` +1 / -1 along `parallelNormal`. */
export const stepParallelPose = <T extends DraftingPose>(
  pose: T,
  stepMm: number,
  direction: 1 | -1,
  sourceWidth: number,
  sourceHeight: number,
): T => shiftPoseAcross(pose, stepMm * direction, sourceWidth, sourceHeight)

/**
 * Direction (+1 / -1 along `parallelNormal`) an arrow key slides the tool, or 0
 * when the arrow runs along the edge and would not move a parallel shift.
 */
export const parallelArrowDirection = (rotation: number, arrow: { x: number; y: number }): 1 | -1 | 0 => {
  const normal = parallelNormal(rotation)
  const along = arrow.x * normal.x + arrow.y * normal.y
  if (Math.abs(along) < 0.3) return 0
  return along > 0 ? 1 : -1
}

/** Switches parallel shift on (the current edge becomes the reference line) or off. */
export const setParallelMode = <T extends DraftingPose>(pose: T, on: boolean): T => {
  if (!on) {
    const { parallel: _parallel, parallelRef: _parallelRef, parallelEdge: _parallelEdge, ...rest } = pose
    void _parallel
    void _parallelRef
    void _parallelEdge
    return rest as T
  }
  return { ...pose, parallel: true, parallelRef: { x: pose.x, y: pose.y }, parallelEdge: pose.parallelEdge ?? 0 }
}

/** The current edge becomes the new zero of the readout. */
export const resetParallelReference = <T extends DraftingPose>(pose: T): T => (
  pose.parallel ? { ...pose, parallelRef: { x: pose.x, y: pose.y } } : pose
)

/** Local y of the edge the parallel readout follows: the ruler's top or bottom edge, the Geodreieck's base. */
export const parallelEdgeLocalY = (kind: DraftingKind, pose: DraftingPose) => {
  if (kind !== 'ruler') return 0
  return (pose.parallelEdge === 1 ? 1 : -1) * rulerWidth(pose) / 2
}

/** Readout text of a parallel shift distance: mm below 1 cm, cm above, inches as sixteenths. */
export const formatParallelOffset = (mm: number, unit: DraftingUnit) => {
  const magnitude = Math.abs(mm)
  if (unit === 'in') {
    const sixteenths = magnitude / PARALLEL_INCH_SNAP_MM
    const rounded = Math.round(sixteenths)
    if (Math.abs(sixteenths - rounded) < 0.02) {
      if (rounded === 0) return '0″'
      const whole = Math.floor(rounded / 16)
      let numerator = rounded % 16
      let denominator = 16
      while (numerator > 0 && numerator % 2 === 0) {
        numerator /= 2
        denominator /= 2
      }
      const fraction = numerator ? `${numerator}/${denominator}` : ''
      return `${[whole ? String(whole) : '', fraction].filter(Boolean).join(' ')}″`
    }
    return `${(magnitude / MM_PER_INCH).toFixed(3).replace('.', ',')}″`
  }
  const text = (value: number, digits: number) => value.toFixed(digits).replace(/\.0+$/u, '').replace(/(\.\d*[1-9])0+$/u, '$1').replace('.', ',')
  if (magnitude < 10) return `${text(magnitude, 1)} mm`
  return `${text(magnitude / 10, 2)} cm`
}

/** Applies a point mapping (page growth, scaling) to a pose origin and to every sheet point stored on it. */
export const mapDraftingPoints = <T extends DraftingPose>(
  pose: T,
  map: (x: number, y: number) => SheetPoint,
): T => {
  const next: T = { ...pose, ...map(pose.x, pose.y) }
  if (pose.parallelRef) next.parallelRef = map(pose.parallelRef.x, pose.parallelRef.y)
  if (pose.throughA) next.throughA = map(pose.throughA.x, pose.throughA.y)
  if (pose.throughB) next.throughB = map(pose.throughB.x, pose.throughB.y)
  return next
}

/** Drops the picked A/B points. */
export const clearThroughPoints = <T extends DraftingPose>(pose: T): T => {
  if (!pose.throughA && !pose.throughB) return pose
  const { throughA: _a, throughB: _b, ...rest } = pose
  void _a
  void _b
  return rest as T
}

/** True when `next` puts the tool somewhere else or in another shape than `previous` (flags and pins do not count). */
export const draftingGeometryChanged = (previous: DraftingPose, next: DraftingPose) => (
  previous.x !== next.x
  || previous.y !== next.y
  || previous.rotation !== next.rotation
  || previous.lengthMm !== next.lengthMm
  || previous.widthMm !== next.widthMm
  || previous.sizeMm !== next.sizeMm
  || previous.flipped !== next.flipped
)

export type ThroughPlacement = { pose: DraftingPose; edgeIndex: number }

/**
 * Lays the drawing edge of a ruler (top or bottom edge) or of a Geodreieck (its
 * long base edge) exactly through two sheet points. The angle is not rounded.
 * The body keeps the side of the line it was on (below / right when it was
 * ambiguous). A ruler is lengthened to reach both points plus a margin, with
 * the zero mark before A; one that is long enough only moves. When even the
 * longest size falls short, the tool is centred on the two points. `null` when
 * the points are closer than THROUGH_POINTS_MIN_MM.
 */
export const placeEdgeThroughPoints = (
  kind: StraightKind,
  pose: DraftingPose,
  a: SheetPoint,
  b: SheetPoint,
  sourceWidth: number,
  sourceHeight: number,
  marginMm = THROUGH_POINTS_MARGIN_MM,
): ThroughPlacement | null => {
  const am = toSheetMm(a, sourceWidth, sourceHeight)
  const bm = toSheetMm(b, sourceWidth, sourceHeight)
  const dx = bm.x - am.x
  const dy = bm.y - am.y
  const length = Math.hypot(dx, dy)
  if (!(length >= THROUGH_POINTS_MIN_MM)) return null
  const rotation = Math.atan2(dy, dx)
  const along = { x: dx / length, y: dy / length }
  const normal = { x: -along.y, y: along.x }
  // Which side of the new line the body is on now.
  const bodyLocalY = kind === 'ruler' ? 0 : setSquareApexSign(pose) * setSquareSize(pose) / 6
  const origin = toSheetMm(pose, sourceWidth, sourceHeight)
  const body = rotateAround(0, bodyLocalY, 0, 0, pose.rotation)
  const distance = (origin.x + body.x - am.x) * normal.x + (origin.y + body.y - am.y) * normal.y
  const defaultSide = normal.y > 1e-3 || (Math.abs(normal.y) <= 1e-3 && normal.x > 0) ? 1 : -1
  const side = distance > 0.5 ? 1 : distance < -0.5 ? -1 : defaultSide
  const needed = length + 2 * marginMm
  let toolLength: number
  let centreOnLine: { x: number; y: number }
  let across = 0
  if (kind === 'ruler') {
    const current = rulerLength(pose)
    toolLength = clampRulerLength(Math.max(current, needed))
    across = rulerWidth(pose) / 2
    const reach = current >= needed ? toolLength / 2 - marginMm : null
    centreOnLine = reach === null
      ? { x: (am.x + bm.x) / 2, y: (am.y + bm.y) / 2 }
      : { x: am.x + along.x * reach, y: am.y + along.y * reach }
  } else {
    toolLength = clampSetSquareSize(Math.max(setSquareSize(pose), needed))
    centreOnLine = { x: (am.x + bm.x) / 2, y: (am.y + bm.y) / 2 }
  }
  const centre = { x: centreOnLine.x + normal.x * side * across, y: centreOnLine.y + normal.y * side * across }
  const placed: DraftingPose = {
    ...pose,
    x: mmToNorm(centre.x, sourceWidth),
    y: mmToNorm(centre.y, sourceHeight),
    rotation,
    throughA: { x: a.x, y: a.y },
    throughB: { x: b.x, y: b.y },
  }
  let edgeIndex = 0
  if (kind === 'ruler') {
    placed.lengthMm = toolLength
    edgeIndex = side > 0 ? 0 : 1
    placed.parallelEdge = edgeIndex
  } else {
    placed.sizeMm = toolLength
    placed.flipped = side > 0
  }
  if (pose.parallel) placed.parallelRef = { x: placed.x, y: placed.y }
  return { pose: placed, edgeIndex }
}

/** The picked point within reach of a sheet point (A or B, the closer one), or `null`. */
export const snapToThroughPoints = (
  x: number,
  y: number,
  pose: DraftingPose,
  sourceWidth: number,
  sourceHeight: number,
  thresholdMm: number,
): SheetPoint | null => {
  if (thresholdMm <= 0) return null
  let best: SheetPoint | null = null
  let bestDistance = thresholdMm
  for (const point of [pose.throughA, pose.throughB]) {
    if (!point) continue
    const distance = distanceMm(x, y, point.x, point.y, sourceWidth, sourceHeight)
    if (distance <= bestDistance) {
      best = { x: point.x, y: point.y }
      bestDistance = distance
    }
  }
  return best
}

type InkLike = { points: ReadonlyArray<{ x: number; y: number }> }

/** Ink turns by more than this at a corner. */
const INK_CORNER_RAD = 40 * Math.PI / 180
/** Neighbours this far away (millimetres) decide whether a point is a corner, so jitter is not one. */
const INK_CORNER_ARM_MM = 1.5

/**
 * The stroke endpoint or corner closest to a sheet point within `radiusMm`;
 * when none is in reach, the closest plain stroke point. `null` for radius 0.
 */
export const nearestInkPoint = (
  x: number,
  y: number,
  strokes: ReadonlyArray<InkLike>,
  sourceWidth: number,
  sourceHeight: number,
  radiusMm: number,
): SheetPoint | null => {
  if (!(radiusMm > 0)) return null
  const px = x * sourceWidth * MM_PER_SOURCE_PX
  const py = y * sourceHeight * MM_PER_SOURCE_PX
  const mmX = (value: number) => value * sourceWidth * MM_PER_SOURCE_PX
  const mmY = (value: number) => value * sourceHeight * MM_PER_SOURCE_PX
  let key: SheetPoint | null = null
  let keyDistance = Number.POSITIVE_INFINITY
  let plain: SheetPoint | null = null
  let plainDistance = Number.POSITIVE_INFINITY
  const radius2 = radiusMm * radiusMm
  for (const stroke of strokes) {
    const points = stroke.points
    const count = points?.length ?? 0
    for (let index = 0; index < count; index += 1) {
      const point = points[index]
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue
      const dx = mmX(point.x) - px
      const dy = mmY(point.y) - py
      const d2 = dx * dx + dy * dy
      if (d2 > radius2) continue
      const distance = Math.sqrt(d2)
      let isKey = index === 0 || index === count - 1
      if (!isKey) {
        let before = index - 1
        while (before > 0 && Math.hypot(mmX(points[before].x - point.x), mmY(points[before].y - point.y)) < INK_CORNER_ARM_MM) before -= 1
        let after = index + 1
        while (after < count - 1 && Math.hypot(mmX(points[after].x - point.x), mmY(points[after].y - point.y)) < INK_CORNER_ARM_MM) after += 1
        const inX = mmX(point.x - points[before].x)
        const inY = mmY(point.y - points[before].y)
        const outX = mmX(points[after].x - point.x)
        const outY = mmY(points[after].y - point.y)
        if (Math.hypot(inX, inY) >= INK_CORNER_ARM_MM * 0.5 && Math.hypot(outX, outY) >= INK_CORNER_ARM_MM * 0.5) {
          const turn = Math.abs(Math.atan2(inX * outY - inY * outX, inX * outX + inY * outY))
          isKey = turn > INK_CORNER_RAD
        }
      }
      if (isKey) {
        // Endpoints win over a corner that is only slightly closer.
        const score = index === 0 || index === count - 1 ? distance * 0.8 : distance
        if (score < keyDistance) {
          keyDistance = score
          key = { x: point.x, y: point.y }
        }
      } else if (distance < plainDistance) {
        plainDistance = distance
        plain = { x: point.x, y: point.y }
      }
    }
  }
  return key ?? plain
}

/**
 * Parses a size field. A blank field is "no value" (null): Number('') is 0, which a blur would clamp to the minimum and
 * save over the user's previous size.
 */
export function parseDraftNumber(raw: string | number): number | null {
  const text = String(raw).trim()
  if (text === '') return null
  const parsed = Number(text.replace(',', '.'))
  return Number.isFinite(parsed) ? parsed : null
}
