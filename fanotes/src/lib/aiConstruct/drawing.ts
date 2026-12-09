/**
 * From an evaluated construction plan to polylines in paper millimetres (y down), each tagged with its role
 * and the plan element it belongs to. Lines are clipped to the construction's area plus a margin; circles and
 * arcs are sampled finely enough to look smooth at any zoom. Labels are ink too (labels.ts).
 */
import { type Evaluated, type GeoObject, type Plan, type PlanElement, type Role, type Vec, evaluatePlan, parsePlan } from './plan'
import { textInk } from './labels'

export type MmPoint = { x: number; y: number }
export type DrawItem = {
  role: Role
  /** Index of the plan element (the order in which "Schritt für Schritt" shows it). */
  element: number
  kind: 'line' | 'curve' | 'label' | 'mark'
  points: MmPoint[]
}
export type ConstructionStep = { text: string; element: number }
export type ConstructionDrawing = {
  title: string
  items: DrawItem[]
  steps: ConstructionStep[]
  /** Bounding box of every item, mm. */
  bounds: { minX: number; minY: number; maxX: number; maxY: number }
  width: number
  height: number
}

/** Extra room around the figure that infinite lines and rays reach into (cm). */
const LINE_MARGIN_CM = 1.5
const POINT_LABEL_EM = 5
const TEXT_LABEL_EM = 4.2
const ANGLE_MARK_MM = 7
const CROSS_MM = 1.4
const MAX_ITEMS = 2_000

const toMm = (v: Vec): MmPoint => ({ x: v.x * 10, y: -v.y * 10 })

/** Straight polyline with a point every ~2 mm: the ink renderer smooths and hit-tests sampled strokes best. */
const straight = (a: MmPoint, b: MmPoint): MmPoint[] => {
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2))
  return Array.from({ length: steps + 1 }, (_v, index) => ({ x: a.x + (b.x - a.x) * index / steps, y: a.y + (b.y - a.y) * index / steps }))
}

/** Circle or arc (plan units, degrees counter-clockwise) as mm polyline, about one point per millimetre. */
export const sampleArc = (c: Vec, r: number, from = 0, to = 360): MmPoint[] => {
  const sweep = Math.abs(to - from)
  const circumference = 2 * Math.PI * r * 10 * sweep / 360
  const steps = Math.min(720, Math.max(sweep >= 359.999 ? 72 : 12, Math.ceil(circumference / 1)))
  return Array.from({ length: steps + 1 }, (_v, index) => {
    const angle = (from + (to - from) * index / steps) * Math.PI / 180
    return toMm({ x: c.x + r * Math.cos(angle), y: c.y + r * Math.sin(angle) })
  })
}

type Box = { minX: number; minY: number; maxX: number; maxY: number }

/** Part of the line p + t·d inside the box (and inside its own t limits), or null. */
const clipLine = (line: Extract<GeoObject, { kind: 'line' }>, box: Box): [Vec, Vec] | null => {
  if (line.t0 !== null && line.t1 !== null) return [{ x: line.p.x + line.d.x * line.t0, y: line.p.y + line.d.y * line.t0 }, { x: line.p.x + line.d.x * line.t1, y: line.p.y + line.d.y * line.t1 }]
  let lo = line.t0 ?? -Infinity
  let hi = line.t1 ?? Infinity
  const axes: Array<[number, number, number, number]> = [[line.p.x, line.d.x, box.minX, box.maxX], [line.p.y, line.d.y, box.minY, box.maxY]]
  for (const [p, d, min, max] of axes) {
    if (Math.abs(d) < 1e-12) { if (p < min || p > max) return null; continue }
    const a = (min - p) / d; const b = (max - p) / d
    // Only the open ends reach the box; a bounded end (the start of a ray) stays.
    if (line.t0 === null) lo = Math.max(lo, Math.min(a, b))
    if (line.t1 === null) hi = Math.min(hi, Math.max(a, b))
  }
  if (!(hi > lo)) return null
  return [{ x: line.p.x + line.d.x * lo, y: line.p.y + line.d.y * lo }, { x: line.p.x + line.d.x * hi, y: line.p.y + line.d.y * hi }]
}

const sceneBox = (evaluated: Evaluated): Box => {
  const box: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  const grow = (v: Vec) => { box.minX = Math.min(box.minX, v.x); box.maxX = Math.max(box.maxX, v.x); box.minY = Math.min(box.minY, v.y); box.maxY = Math.max(box.maxY, v.y) }
  for (const object of evaluated.byIndex) {
    if (object.kind === 'point') grow(object.p)
    else if (object.kind === 'polygon') object.points.forEach(grow)
    else if (object.kind === 'line' && object.t0 !== null && object.t1 !== null) { grow({ x: object.p.x + object.d.x * object.t0, y: object.p.y + object.d.y * object.t0 }); grow({ x: object.p.x + object.d.x * object.t1, y: object.p.y + object.d.y * object.t1 }) }
    else if (object.kind === 'circle' && object.from === undefined) { grow({ x: object.c.x - object.r, y: object.c.y - object.r }); grow({ x: object.c.x + object.r, y: object.c.y + object.r }) }
  }
  if (!Number.isFinite(box.minX)) return { minX: -3, minY: -3, maxX: 3, maxY: 3 }
  return { minX: box.minX - LINE_MARGIN_CM, minY: box.minY - LINE_MARGIN_CM, maxX: box.maxX + LINE_MARGIN_CM, maxY: box.maxY + LINE_MARGIN_CM }
}

const centroidOf = (evaluated: Evaluated): Vec => {
  const points = evaluated.byIndex.filter((object): object is Extract<GeoObject, { kind: 'point' }> => object.kind === 'point').map((object) => object.p)
  if (!points.length) return { x: 0, y: 0 }
  return { x: points.reduce((sum, p) => sum + p.x, 0) / points.length, y: points.reduce((sum, p) => sum + p.y, 0) / points.length }
}

/** Where a label may go: its box is centred `offset` mm from `at` in direction `dir` (unit, mm space, y down). */
type LabelSpot = { at: MmPoint; dir: MmPoint; offset: number }
type LabelRequest = { index: number; role: Role; text: string; em: number; spots: LabelSpot[] }

const turn = (dir: MmPoint, degrees: number): MmPoint => {
  const r = degrees * Math.PI / 180
  return { x: dir.x * Math.cos(r) - dir.y * Math.sin(r), y: dir.x * Math.sin(r) + dir.y * Math.cos(r) }
}
/** The preferred direction first, then turned further and further away from it. */
const aroundSpots = (at: MmPoint, dir: MmPoint, offset: number): LabelSpot[] => (
  [0, 45, -45, 90, -90, 135, -135, 180].map((degrees) => ({ at, dir: turn(dir, degrees), offset }))
)

/** Box centre of a label at a spot: pushed out until its edge (not its centre) is `offset` away. */
const boxAt = (spot: LabelSpot, width: number, height: number) => {
  const reach = spot.offset + Math.abs(spot.dir.x) * width / 2 + Math.abs(spot.dir.y) * height / 2
  return { cx: spot.at.x + spot.dir.x * reach, cy: spot.at.y + spot.dir.y * reach }
}

/**
 * Puts every label at its least crowded spot: few line and circle samples and no point or earlier label under the
 * text, preferring the spots listed first.
 */
const placeLabels = (requests: readonly LabelRequest[], items: DrawItem[], points: readonly MmPoint[]) => {
  // Helper lines matter less than the figure: a label may cross a faint arc rather than a side of the triangle.
  const samples = items.flatMap((item) => item.points.map((p) => ({ ...p, weight: item.role === 'construction' ? 0.3 : 1 })))
  const taken: Array<{ x0: number; y0: number; x1: number; y1: number }> = []
  for (const request of requests) {
    const ink = textInk(request.text, request.em)
    if (!ink.strokes.length) continue
    let best: { cx: number; cy: number; score: number } | null = null
    request.spots.forEach((spot, rank) => {
      const { cx, cy } = boxAt(spot, ink.width, ink.height)
      const pad = 0.8
      const x0 = cx - ink.width / 2 - pad; const x1 = cx + ink.width / 2 + pad
      const y0 = cy - ink.height / 2 - pad; const y1 = cy + ink.height / 2 + pad
      const inside = (p: MmPoint) => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1
      let score = rank * 0.6
      for (const p of samples) if (inside(p)) score += p.weight
      for (const p of points) if (inside(p)) score += 25
      for (const box of taken) if (x0 < box.x1 && box.x0 < x1 && y0 < box.y1 && box.y0 < y1) score += 40
      if (!best || score < best.score) best = { cx, cy, score }
    })
    if (!best) continue
    const { cx, cy } = best as { cx: number; cy: number }
    taken.push({ x0: cx - ink.width / 2, y0: cy - ink.height / 2, x1: cx + ink.width / 2, y1: cy + ink.height / 2 })
    for (const stroke of ink.strokes) {
      const placed = stroke.map((p) => ({ x: cx - ink.width / 2 + p.x, y: cy - ink.height / 2 + p.y }))
      if (placed.length >= 2) items.push({ role: request.role, element: request.index, kind: 'label', points: placed })
    }
  }
}

const away = (from: Vec, centre: Vec): MmPoint => {
  const dx = from.x - centre.x; const dy = from.y - centre.y
  const l = Math.hypot(dx, dy)
  // y flips: plan y up, mm y down.
  return l < 1e-9 ? { x: Math.SQRT1_2, y: -Math.SQRT1_2 } : { x: dx / l, y: -dy / l }
}

const pointLabel = (element: PlanElement): string => {
  if (element.label === false) return ''
  if (typeof element.label === 'string') return element.label
  return element.role === 'result' && element.id ? element.id : ''
}

/** Polylines (mm) of every element. Pure. */
export const drawPlan = (evaluated: Evaluated): ConstructionDrawing => {
  const { plan, byIndex, objects } = evaluated
  const items: DrawItem[] = []
  const box = sceneBox(evaluated)
  const centre = centroidOf(evaluated)
  const push = (index: number, role: Role, kind: DrawItem['kind'], points: MmPoint[]) => { if (points.length >= 2) items.push({ role, element: index, kind, points }) }
  // Labels go last, once every line is known, so they can avoid them.
  const labels: LabelRequest[] = []
  const label = (index: number, role: Role, text: string, em: number, spots: LabelSpot[]) => { if (text.trim()) labels.push({ index, role, text, em, spots }) }
  const pointOf = (ref: string) => (objects.get(ref) as Extract<GeoObject, { kind: 'point' }>).p
  const anchorOf = (object: GeoObject | undefined): Vec | null => {
    if (!object) return null
    if (object.kind === 'point') return object.p
    if (object.kind === 'line') {
      const clipped = clipLine(object, box)
      return clipped ? { x: (clipped[0].x + clipped[1].x) / 2, y: (clipped[0].y + clipped[1].y) / 2 } : null
    }
    if (object.kind === 'circle') {
      const angle = (object.from !== undefined && object.to !== undefined ? (object.from + object.to) / 2 : 45) * Math.PI / 180
      return { x: object.c.x + object.r * Math.cos(angle), y: object.c.y + object.r * Math.sin(angle) }
    }
    if (object.kind === 'polygon') return { x: object.points.reduce((s, p) => s + p.x, 0) / object.points.length, y: object.points.reduce((s, p) => s + p.y, 0) / object.points.length }
    return null
  }

  plan.elements.forEach((element, index) => {
    const object = byIndex[index]
    const role = element.role ?? 'result'
    switch (element.type) {
      case 'point': case 'intersect': case 'midpoint': {
        if (object.kind !== 'point') break
        const p = toMm(object.p)
        const mark = 'mark' in element && typeof element.mark === 'boolean' ? element.mark : element.type !== 'point'
        if (mark) {
          const s = CROSS_MM
          push(index, role, 'mark', [{ x: p.x - s, y: p.y - s }, { x: p.x + s, y: p.y + s }])
          push(index, role, 'mark', [{ x: p.x - s, y: p.y + s }, { x: p.x + s, y: p.y - s }])
        }
        const text = pointLabel(element)
        if (text) label(index, role, text, POINT_LABEL_EM, aroundSpots(p, away(object.p, centre), 1.6))
        break
      }
      case 'segment': case 'ray': case 'line': case 'perpendicular': case 'parallel': case 'perpendicularBisector': case 'bisector': {
        if (object.kind !== 'line') break
        const clipped = clipLine(object, box)
        if (clipped) push(index, role, 'line', straight(toMm(clipped[0]), toMm(clipped[1])))
        if (typeof element.label === 'string' && clipped) {
          const middle = { x: (clipped[0].x + clipped[1].x) / 2, y: (clipped[0].y + clipped[1].y) / 2 }
          // Perpendicular to the line, on the side away from the figure's centre.
          let normal = { x: -object.d.y, y: object.d.x }
          const side = (middle.x - centre.x) * normal.x + (middle.y - centre.y) * normal.y
          // Away from the figure; a line through its middle (a base) gets the label below, as in school books.
          if (side < -1e-6 || (Math.abs(side) <= 1e-6 && normal.y > 0)) normal = { x: -normal.x, y: -normal.y }
          const along = (t: number) => toMm({ x: clipped[0].x + (clipped[1].x - clipped[0].x) * t, y: clipped[0].y + (clipped[1].y - clipped[0].y) * t })
          const facing: MmPoint = { x: normal.x, y: -normal.y }
          const opposite: MmPoint = { x: -facing.x, y: -facing.y }
          const spots: LabelSpot[] = [0.5, 0.35, 0.65, 0.22, 0.78].map((t) => ({ at: along(t), dir: facing, offset: 1.4 }))
          label(index, role, element.label, TEXT_LABEL_EM, [...spots, ...[0.5, 0.35, 0.65].map((t) => ({ at: along(t), dir: opposite, offset: 1.4 }))])
        }
        break
      }
      case 'circle': case 'arc': {
        if (object.kind !== 'circle') break
        push(index, role, 'curve', sampleArc(object.c, object.r, object.from ?? 0, object.to ?? 360))
        if (typeof element.label === 'string') {
          const start = object.from !== undefined && object.to !== undefined ? (object.from + object.to) / 2 : 45
          const angles = object.from !== undefined && object.to !== undefined ? [start, object.from, object.to] : [45, 135, -45, -135, 90, -90, 0, 180]
          label(index, role, element.label, TEXT_LABEL_EM, angles.map((degrees) => {
            const r = degrees * Math.PI / 180
            const on = { x: object.c.x + object.r * Math.cos(r), y: object.c.y + object.r * Math.sin(r) }
            return { at: toMm(on), dir: { x: Math.cos(r), y: -Math.sin(r) }, offset: 1.4 }
          }))
        }
        break
      }
      case 'polygon': {
        if (object.kind !== 'polygon') break
        const corners = object.points.map(toMm)
        corners.forEach((corner, k) => push(index, role, 'line', straight(corner, corners[(k + 1) % corners.length])))
        break
      }
      case 'angleMark': {
        const vertex = pointOf(element.vertex)
        const a = Math.atan2(pointOf(element.arms[0]).y - vertex.y, pointOf(element.arms[0]).x - vertex.x) * 180 / Math.PI
        const b = Math.atan2(pointOf(element.arms[1]).y - vertex.y, pointOf(element.arms[1]).x - vertex.x) * 180 / Math.PI
        // The interior (smaller) angle between the arms, counter-clockwise from one to the other.
        let from = a; let sweep = ((b - a) % 360 + 360) % 360
        if (sweep > 180) { from = b; sweep = 360 - sweep }
        const radius = ANGLE_MARK_MM / 10
        push(index, role, 'curve', sampleArc(vertex, radius, from, from + sweep))
        if (Math.abs(sweep - 90) < 1e-6) {
          // A right angle gets the usual dot inside the arc.
          const middle = (from + sweep / 2) * Math.PI / 180
          const dot = toMm({ x: vertex.x + radius * 0.5 * Math.cos(middle), y: vertex.y + radius * 0.5 * Math.sin(middle) })
          push(index, role, 'mark', sampleArc({ x: dot.x / 10, y: -dot.y / 10 }, 0.035))
        }
        const text = element.text ?? element.label
        if (typeof text === 'string' && text) {
          const middle = (from + sweep / 2) * Math.PI / 180
          const direction = { x: Math.cos(middle), y: -Math.sin(middle) }
          label(index, role, text, TEXT_LABEL_EM, [0, 2.5, 5, 8].map((extra) => ({ at: toMm(vertex), dir: direction, offset: ANGLE_MARK_MM + 1.2 + extra })))
        }
        break
      }
      case 'label': {
        const target = objects.get(element.at)
        const at = anchorOf(target)
        if (!at) break
        const direction = target?.kind === 'circle' ? away(at, target.c) : away(at, centre)
        label(index, role, element.text, TEXT_LABEL_EM, aroundSpots(toMm(at), direction, 2))
        break
      }
    }
  })
  const pointsMm = byIndex.flatMap((object) => (object.kind === 'point' ? [toMm(object.p)] : []))
  placeLabels(labels, items, pointsMm)
  if (items.length > MAX_ITEMS) items.length = MAX_ITEMS
  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const item of items) for (const p of item.points) {
    bounds.minX = Math.min(bounds.minX, p.x); bounds.maxX = Math.max(bounds.maxX, p.x)
    bounds.minY = Math.min(bounds.minY, p.y); bounds.maxY = Math.max(bounds.maxY, p.y)
  }
  if (!Number.isFinite(bounds.minX)) Object.assign(bounds, { minX: 0, minY: 0, maxX: 0, maxY: 0 })
  const steps: ConstructionStep[] = plan.elements.flatMap((element, index) => (element.step ? [{ text: element.step, element: index }] : []))
  return { title: plan.title, items, steps, bounds, width: bounds.maxX - bounds.minX, height: bounds.maxY - bounds.minY }
}

export type BuiltConstruction = { plan: Plan; evaluated: Evaluated; drawing: ConstructionDrawing }

/** Raw model answer → validated plan → geometry → drawing. Throws PlanError with a message for the model. */
export const buildConstruction = (raw: string): BuiltConstruction => {
  const plan = parsePlan(raw)
  const evaluated = evaluatePlan(plan)
  return { plan, evaluated, drawing: drawPlan(evaluated) }
}
