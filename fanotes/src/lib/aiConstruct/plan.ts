/**
 * "Konstruieren": the construction plan DSL (version 1), its parser and validator, and the geometry engine.
 *
 * The model never sends coordinates of strokes. It sends a small JSON plan of named elements (points, segments,
 * circles, intersections, …) and this file computes every position deterministically, so a 5 cm side is exactly
 * 5 cm. Plan units: centimetres and degrees; y points up (school maths), angles count counter-clockwise.
 *
 * Everything here is pure (no DOM), so the checks can run it in node.
 */

export const PLAN_VERSION = 1
export const MAX_ELEMENTS = 120
export const MAX_PLAN_CHARS = 24_000
/** Largest length the plan may use (cm), and the largest the finished construction may span. */
export const MAX_LENGTH_CM = 60
const EPS = 1e-9

export type Role = 'construction' | 'result'
export type Pick = 'above' | 'below' | 'left' | 'right' | `near:${string}` | `far:${string}`

type Base = { id?: string; role?: Role; step?: string; label?: string | false }

export type PlanElement = Base & (
  | { type: 'point'; at?: [number, number]; from?: string; distance?: number | string; angle?: number; base?: string; mark?: boolean }
  | { type: 'segment'; from: string; to: string }
  | { type: 'ray'; from: string; through?: string; base?: string; angle?: number; length?: number }
  | { type: 'line'; through: [string, string] }
  | { type: 'circle'; center: string; radius?: number | string; through?: string }
  | { type: 'arc'; center: string; radius?: number | string; through?: string; around?: string; sweep?: number; start?: number; end?: number }
  | { type: 'intersect'; of: [string, string]; pick?: Pick; mark?: boolean }
  | { type: 'midpoint'; of: [string, string] | string; mark?: boolean }
  | { type: 'perpendicular'; through: string; to: string }
  | { type: 'parallel'; through: string; to: string }
  | { type: 'perpendicularBisector'; of: [string, string] | string }
  | { type: 'bisector'; vertex: string; arms: [string, string] }
  | { type: 'polygon'; points: string[] }
  | { type: 'label'; at: string; text: string }
  | { type: 'angleMark'; vertex: string; arms: [string, string]; text?: string }
)

export type ElementType = PlanElement['type']
export type Plan = { version: number; title: string; elements: PlanElement[] }

export type Vec = { x: number; y: number }
/** Evaluated objects (plan units, cm, y up). `t0`/`t1`: drawn part of a line along `d` from `p` (null = to the edge). */
export type GeoObject =
  | { kind: 'point'; p: Vec }
  | { kind: 'line'; p: Vec; d: Vec; t0: number | null; t1: number | null; shape: 'segment' | 'ray' | 'line' }
  | { kind: 'circle'; c: Vec; r: number; from?: number; to?: number }
  | { kind: 'polygon'; points: Vec[] }
  | { kind: 'mark' }

export type PlanErrorCode = 'json' | 'shape' | 'size' | 'version' | 'unknown-type' | 'missing' | 'duplicate-id' | 'bad-id' | 'unknown-ref' | 'wrong-ref'
  | 'cycle' | 'range' | 'degenerate' | 'no-intersection' | 'ambiguous-pick' | 'too-large' | 'empty'

export class PlanError extends Error {
  code: PlanErrorCode
  element?: string
  constructor(code: PlanErrorCode, message: string, element?: string) {
    super(element ? `${element}: ${message}` : message)
    this.code = code
    this.element = element
  }
}

const TYPES: readonly ElementType[] = ['point', 'segment', 'ray', 'line', 'circle', 'arc', 'intersect', 'midpoint', 'perpendicular', 'parallel', 'perpendicularBisector', 'bisector', 'polygon', 'label', 'angleMark']
const DRAWN_LINE: ReadonlySet<ElementType> = new Set(['segment', 'ray', 'line', 'perpendicular', 'parallel', 'perpendicularBisector', 'bisector'])
const CURVE: ReadonlySet<ElementType> = new Set(['circle', 'arc'])
const POINTLIKE: ReadonlySet<ElementType> = new Set(['point', 'intersect', 'midpoint'])
const ID = /^[\p{L}][\p{L}\p{N}_']{0,11}$/u
const MAX_TEXT = 40
const MAX_STEP = 140

/** Default role per element type: helper lines are construction, the figure itself is the result. */
export const defaultRole = (type: ElementType): Role => (
  type === 'segment' || type === 'polygon' || type === 'label' || type === 'angleMark' || POINTLIKE.has(type) ? 'result' : 'construction'
)

// ---- reading ---------------------------------------------------------------------------------------------------

const stripFences = (raw: string): string => {
  const cleaned = raw
    .replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>\s*/giu, '')
    .replace(/<\/?result>/giu, '')
  const first = cleaned.indexOf('{')
  const last = cleaned.lastIndexOf('}')
  return first >= 0 && last > first ? cleaned.slice(first, last + 1) : cleaned.trim()
}

const isNum = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Reads the raw model answer (fences, <result> tags and reasoning are tolerated) and validates it. Throws PlanError. */
export const parsePlan = (raw: string): Plan => {
  if (raw.length > MAX_PLAN_CHARS * 2) throw new PlanError('size', `The plan is too long (at most ${MAX_PLAN_CHARS} characters).`)
  const body = stripFences(raw)
  if (!body) throw new PlanError('empty', 'The answer is empty.')
  if (body.length > MAX_PLAN_CHARS) throw new PlanError('size', `The plan is too long (at most ${MAX_PLAN_CHARS} characters).`)
  let data: unknown
  try { data = JSON.parse(body) } catch (error) { throw new PlanError('json', `The answer is not valid JSON (${error instanceof Error ? error.message.slice(0, 80) : 'parse error'}).`) }
  return validatePlan(data)
}

const refList = (element: PlanElement): string[] => {
  switch (element.type) {
    case 'point': return [element.from, element.base, typeof element.distance === 'string' ? element.distance : undefined].filter((value): value is string => typeof value === 'string')
    case 'segment': return [element.from, element.to]
    case 'ray': return [element.from, element.through, element.base].filter((value): value is string => typeof value === 'string')
    case 'line': return [...element.through]
    case 'circle': return [element.center, element.through, typeof element.radius === 'string' ? element.radius : undefined].filter((value): value is string => typeof value === 'string')
    case 'arc': return [element.center, element.through, element.around, typeof element.radius === 'string' ? element.radius : undefined].filter((value): value is string => typeof value === 'string')
    case 'intersect': {
      const pick = element.pick && /^(?:near|far):/u.test(element.pick) ? [element.pick.slice(element.pick.indexOf(':') + 1)] : []
      return [...element.of, ...pick]
    }
    case 'midpoint': return typeof element.of === 'string' ? [element.of] : [...element.of]
    case 'perpendicular': case 'parallel': return [element.through, element.to]
    case 'perpendicularBisector': return typeof element.of === 'string' ? [element.of] : [...element.of]
    case 'bisector': case 'angleMark': return [element.vertex, ...element.arms]
    case 'polygon': return [...element.points]
    case 'label': return [element.at]
  }
}

/** What each reference has to point at. */
const refKinds = (element: PlanElement): Array<{ ref: string; want: 'point' | 'linear' | 'curve' | 'object' | 'segment'; what: string }> => {
  const point = (ref: string | undefined, what: string) => (ref ? [{ ref, want: 'point' as const, what }] : [])
  switch (element.type) {
    case 'point': return [...point(element.from, 'from'), ...point(element.base, 'base'), ...(typeof element.distance === 'string' ? [{ ref: element.distance, want: 'segment' as const, what: 'distance' }] : [])]
    case 'segment': return [...point(element.from, 'from'), ...point(element.to, 'to')]
    case 'ray': return [...point(element.from, 'from'), ...point(element.through, 'through'), ...point(element.base, 'base')]
    case 'line': return element.through.flatMap((ref) => point(ref, 'through'))
    case 'circle': case 'arc': return [...point(element.center, 'center'), ...point(element.through, 'through'), ...(element.type === 'arc' ? point(element.around, 'around') : []), ...(typeof element.radius === 'string' ? [{ ref: element.radius, want: 'segment' as const, what: 'radius' }] : [])]
    case 'intersect': return [...element.of.map((ref) => ({ ref, want: 'object' as const, what: 'of' })), ...refList(element).slice(2).map((ref) => ({ ref, want: 'point' as const, what: 'pick' }))]
    case 'midpoint': case 'perpendicularBisector': return typeof element.of === 'string' ? [{ ref: element.of, want: 'segment', what: 'of' }] : element.of.flatMap((ref) => point(ref, 'of'))
    case 'perpendicular': case 'parallel': return [...point(element.through, 'through'), { ref: element.to, want: 'linear', what: 'to' }]
    case 'bisector': case 'angleMark': return [...point(element.vertex, 'vertex'), ...element.arms.flatMap((ref) => point(ref, 'arms'))]
    case 'polygon': return element.points.flatMap((ref) => point(ref, 'points'))
    case 'label': return [{ ref: element.at, want: 'object', what: 'at' }]
  }
}

const needString = (value: unknown, field: string, id: string): string => {
  if (typeof value !== 'string' || !value.trim()) throw new PlanError('missing', `"${field}" must be the id of an element.`, id)
  return value.trim()
}
const needPair = (value: unknown, field: string, id: string): [string, string] => {
  if (!Array.isArray(value) || value.length !== 2) throw new PlanError('missing', `"${field}" must be a list of two ids.`, id)
  return [needString(value[0], field, id), needString(value[1], field, id)]
}
const optNumber = (value: unknown, field: string, id: string, min: number, max: number): number | undefined => {
  if (value === undefined || value === null) return undefined
  if (!isNum(value)) throw new PlanError('range', `"${field}" must be a number.`, id)
  if (value < min || value > max) throw new PlanError('range', `"${field}" = ${value} is out of range (${min} to ${max}).`, id)
  return value
}
const lengthOrRef = (value: unknown, field: string, id: string): number | string | undefined => {
  if (typeof value === 'string') return needString(value, field, id)
  const number = optNumber(value, field, id, 0, MAX_LENGTH_CM)
  if (number !== undefined && number < 0.05) throw new PlanError('range', `"${field}" must be at least 0.05 cm.`, id)
  return number
}
const cleanText = (value: unknown, max = MAX_TEXT): string => (typeof value === 'string' ? value.replace(/[\r\n\t]+/gu, ' ').trim().slice(0, max) : '')

/** Checks the shape of every element, ids, references and ranges. Returns a clean plan. Throws PlanError. */
export const validatePlan = (data: unknown): Plan => {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new PlanError('shape', 'The answer must be one JSON object with an "elements" list.')
  const record = data as Record<string, unknown>
  if (record.version !== undefined && record.version !== PLAN_VERSION) throw new PlanError('version', `Unsupported plan version ${String(record.version)}; use "version": ${PLAN_VERSION}.`)
  if (!Array.isArray(record.elements)) throw new PlanError('shape', 'The answer must have an "elements" list.')
  if (!record.elements.length) throw new PlanError('empty', 'The "elements" list is empty.')
  if (record.elements.length > MAX_ELEMENTS) throw new PlanError('size', `Too many elements (${record.elements.length}); at most ${MAX_ELEMENTS}.`)
  const ids = new Map<string, ElementType>()
  const elements: PlanElement[] = []
  record.elements.forEach((value, index) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PlanError('shape', `Element ${index + 1} is not an object.`)
    const raw = value as Record<string, unknown>
    const type = raw.type as ElementType
    const name = typeof raw.id === 'string' ? raw.id.trim() : ''
    const where = name || `#${index + 1} (${String(raw.type)})`
    if (!TYPES.includes(type)) throw new PlanError('unknown-type', `Unknown type "${String(raw.type)}". Allowed: ${TYPES.join(', ')}.`, where)
    if (raw.id !== undefined) {
      if (!ID.test(name)) throw new PlanError('bad-id', 'An id is 1 to 12 letters, digits, _ or \' and starts with a letter.', where)
      if (ids.has(name)) throw new PlanError('duplicate-id', 'This id is used twice.', where)
    }
    if (raw.role !== undefined && raw.role !== 'construction' && raw.role !== 'result') throw new PlanError('shape', '"role" is "construction" or "result".', where)
    const base: Base = {
      ...(name ? { id: name } : {}),
      role: (raw.role as Role | undefined) ?? defaultRole(type),
      ...(cleanText(raw.step, MAX_STEP) ? { step: cleanText(raw.step, MAX_STEP) } : {}),
      ...(raw.label === false ? { label: false as const } : cleanText(raw.label) ? { label: cleanText(raw.label) } : {}),
    }
    let element: PlanElement
    switch (type) {
      case 'point': {
        const at = raw.at
        if (at !== undefined && !(Array.isArray(at) && at.length === 2 && at.every(isNum) && at.every((n) => Math.abs(n as number) <= MAX_LENGTH_CM))) throw new PlanError('range', '"at" is [x, y] in cm, each within ±60.', where)
        const from = raw.from === undefined ? undefined : needString(raw.from, 'from', where)
        const distance = lengthOrRef(raw.distance, 'distance', where)
        if (from && distance === undefined) throw new PlanError('missing', 'A point "from" another point needs "distance" (cm).', where)
        if (!from && (distance !== undefined || raw.angle !== undefined || raw.base !== undefined)) throw new PlanError('missing', '"distance", "angle" and "base" need "from".', where)
        element = { ...base, type, ...(at ? { at: [at[0] as number, at[1] as number] as [number, number] } : {}), ...(from ? { from, distance } : {}),
          ...(raw.angle !== undefined ? { angle: optNumber(raw.angle, 'angle', where, -360, 360) } : {}),
          ...(raw.base !== undefined ? { base: needString(raw.base, 'base', where) } : {}), ...(typeof raw.mark === 'boolean' ? { mark: raw.mark } : {}) }
        break
      }
      case 'segment': element = { ...base, type, from: needString(raw.from, 'from', where), to: needString(raw.to, 'to', where) }; break
      case 'ray': {
        const through = raw.through === undefined ? undefined : needString(raw.through, 'through', where)
        const angleBase = raw.base === undefined ? undefined : needString(raw.base, 'base', where)
        if (!through && !(angleBase && raw.angle !== undefined)) throw new PlanError('missing', 'A ray needs "through", or "base" and "angle".', where)
        element = { ...base, type, from: needString(raw.from, 'from', where), ...(through ? { through } : {}), ...(angleBase ? { base: angleBase } : {}),
          ...(raw.angle !== undefined ? { angle: optNumber(raw.angle, 'angle', where, -360, 360) } : {}),
          ...(raw.length !== undefined ? { length: optNumber(raw.length, 'length', where, 0.1, MAX_LENGTH_CM) } : {}) }
        break
      }
      case 'line': element = { ...base, type, through: needPair(raw.through, 'through', where) }; break
      case 'circle': case 'arc': {
        const radius = lengthOrRef(raw.radius, 'radius', where)
        const through = raw.through === undefined ? undefined : needString(raw.through, 'through', where)
        if ((radius === undefined) === (through === undefined)) throw new PlanError('missing', `A ${type} needs either "radius" (cm or a segment id) or "through" (a point).`, where)
        const center = needString(raw.center, 'center', where)
        if (type === 'circle') { element = { ...base, type, center, ...(radius !== undefined ? { radius } : {}), ...(through ? { through } : {}) }; break }
        const around = raw.around === undefined ? undefined : needString(raw.around, 'around', where)
        const start = optNumber(raw.start, 'start', where, -360, 360)
        const end = optNumber(raw.end, 'end', where, -360, 360)
        if (!around && (start === undefined || end === undefined)) throw new PlanError('missing', 'An arc needs "around" (a point it crosses near) or "start" and "end" angles.', where)
        element = { ...base, type, center, ...(radius !== undefined ? { radius } : {}), ...(through ? { through } : {}), ...(around ? { around } : {}),
          ...(raw.sweep !== undefined ? { sweep: optNumber(raw.sweep, 'sweep', where, 1, 360) } : {}), ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}) }
        break
      }
      case 'intersect': {
        const pick = raw.pick
        if (pick !== undefined && !(typeof pick === 'string' && /^(?:above|below|left|right|(?:near|far):[\p{L}][\p{L}\p{N}_']{0,11})$/u.test(pick))) throw new PlanError('shape', '"pick" is above, below, left, right, near:<point id> or far:<point id>.', where)
        element = { ...base, type, of: needPair(raw.of, 'of', where), ...(pick ? { pick: pick as Pick } : {}), ...(typeof raw.mark === 'boolean' ? { mark: raw.mark } : {}) }
        break
      }
      case 'midpoint': element = { ...base, type, of: typeof raw.of === 'string' ? needString(raw.of, 'of', where) : needPair(raw.of, 'of', where), ...(typeof raw.mark === 'boolean' ? { mark: raw.mark } : {}) }; break
      case 'perpendicularBisector': element = { ...base, type, of: typeof raw.of === 'string' ? needString(raw.of, 'of', where) : needPair(raw.of, 'of', where) }; break
      case 'perpendicular': case 'parallel': element = { ...base, type, through: needString(raw.through, 'through', where), to: needString(raw.to, 'to', where) }; break
      case 'bisector': element = { ...base, type, vertex: needString(raw.vertex, 'vertex', where), arms: needPair(raw.arms, 'arms', where) }; break
      case 'angleMark': element = { ...base, type, vertex: needString(raw.vertex, 'vertex', where), arms: needPair(raw.arms, 'arms', where), ...(cleanText(raw.text) ? { text: cleanText(raw.text) } : {}) }; break
      case 'polygon': {
        if (!Array.isArray(raw.points) || raw.points.length < 3 || raw.points.length > 24) throw new PlanError('missing', '"points" is a list of 3 to 24 point ids.', where)
        element = { ...base, type, points: raw.points.map((ref) => needString(ref, 'points', where)) }
        break
      }
      case 'label': {
        const text = cleanText(raw.text)
        if (!text) throw new PlanError('missing', 'A label needs "text".', where)
        element = { ...base, type, at: needString(raw.at, 'at', where), text }
        break
      }
    }
    if (name) ids.set(name, type)
    elements.push(element)
  })

  // References: known ids of the right kind.
  for (const element of elements) {
    const where = element.id ?? element.type
    for (const { ref, want, what } of refKinds(element)) {
      const kind = ids.get(ref)
      if (!kind) throw new PlanError('unknown-ref', `"${what}" refers to "${ref}", which is not defined.`, where)
      const ok = want === 'point' ? POINTLIKE.has(kind)
        : want === 'segment' ? kind === 'segment'
          : want === 'linear' ? DRAWN_LINE.has(kind)
            : want === 'curve' ? CURVE.has(kind)
              : element.type === 'intersect' ? DRAWN_LINE.has(kind) || CURVE.has(kind)
                : true
      if (!ok) throw new PlanError('wrong-ref', `"${what}" must be ${want === 'point' ? 'a point' : want === 'segment' ? 'a segment' : want === 'linear' ? 'a line, ray or segment' : 'a line or circle'}, but "${ref}" is a ${kind}.`, where)
    }
  }
  orderOf(elements)
  const title = cleanText(record.title, MAX_STEP)
  return { version: PLAN_VERSION, title, elements }
}

/** Evaluation order (dependencies first). Throws on a cycle. */
const orderOf = (elements: readonly PlanElement[]): number[] => {
  const byId = new Map<string, number>()
  elements.forEach((element, index) => { if (element.id) byId.set(element.id, index) })
  const state = new Array<0 | 1 | 2>(elements.length).fill(0)
  const order: number[] = []
  const visit = (index: number, path: string[]) => {
    if (state[index] === 2) return
    const name = elements[index].id ?? `#${index + 1}`
    if (state[index] === 1) throw new PlanError('cycle', `Circular reference: ${[...path, name].join(' → ')}.`, name)
    state[index] = 1
    for (const ref of refList(elements[index])) {
      const target = byId.get(ref)
      if (target !== undefined) visit(target, [...path, name])
    }
    state[index] = 2
    order.push(index)
  }
  elements.forEach((_element, index) => visit(index, []))
  return order
}

// ---- geometry --------------------------------------------------------------------------------------------------

const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y })
const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y })
const mul = (a: Vec, k: number): Vec => ({ x: a.x * k, y: a.y * k })
const dot = (a: Vec, b: Vec) => a.x * b.x + a.y * b.y
const cross = (a: Vec, b: Vec) => a.x * b.y - a.y * b.x
const len = (a: Vec) => Math.hypot(a.x, a.y)
const unit = (a: Vec): Vec => { const l = len(a); return { x: a.x / l, y: a.y / l } }
const rotate = (a: Vec, degrees: number): Vec => {
  const r = degrees * Math.PI / 180
  return { x: a.x * Math.cos(r) - a.y * Math.sin(r), y: a.x * Math.sin(r) + a.y * Math.cos(r) }
}
export const distance = (a: Vec, b: Vec) => len(sub(a, b))

export type Evaluated = { plan: Plan; objects: Map<string, GeoObject>; byIndex: GeoObject[] }

/** Computes every element. Throws PlanError for impossible constructions (no intersection, zero-length lines, …). */
export const evaluatePlan = (plan: Plan): Evaluated => {
  const objects = new Map<string, GeoObject>()
  const byIndex: GeoObject[] = new Array(plan.elements.length)
  const get = (ref: string) => objects.get(ref)!
  const pointOf = (ref: string): Vec => (get(ref) as { kind: 'point'; p: Vec }).p
  const segmentLength = (ref: string): number => {
    const line = get(ref) as Extract<GeoObject, { kind: 'line' }>
    return Math.abs((line.t1 ?? 0) - (line.t0 ?? 0))
  }
  let freeCount = 0
  const FREE_SPOTS: Vec[] = [{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 3, y: 4 }, { x: 0, y: 4 }, { x: 6, y: 4 }]
  const lineThrough = (a: Vec, b: Vec, shape: 'segment' | 'ray' | 'line', where: string): GeoObject => {
    const span = distance(a, b)
    if (span < 1e-6) throw new PlanError('degenerate', 'The two points are the same, so there is no line.', where)
    return { kind: 'line', p: a, d: unit(sub(b, a)), t0: shape === 'line' ? null : 0, t1: shape === 'segment' ? span : null, shape }
  }
  const twoPoints = (of: [string, string] | string): [Vec, Vec] => {
    if (typeof of !== 'string') return [pointOf(of[0]), pointOf(of[1])]
    const line = get(of) as Extract<GeoObject, { kind: 'line' }>
    return [add(line.p, mul(line.d, line.t0 ?? 0)), add(line.p, mul(line.d, line.t1 ?? 0))]
  }
  const radiusOf = (element: { radius?: number | string; through?: string }, center: Vec, where: string): number => {
    const r = element.through ? distance(center, pointOf(element.through)) : typeof element.radius === 'string' ? segmentLength(element.radius) : element.radius ?? 0
    if (r < 0.05) throw new PlanError('degenerate', 'The radius is (almost) zero.', where)
    if (r > MAX_LENGTH_CM) throw new PlanError('range', `The radius ${r.toFixed(1)} cm is too large.`, where)
    return r
  }
  for (const index of orderOf(plan.elements)) {
    const element = plan.elements[index]
    const where = element.id ?? `${element.type} #${index + 1}`
    let object: GeoObject
    switch (element.type) {
      case 'point': {
        if (element.from) {
          const origin = pointOf(element.from)
          const d = typeof element.distance === 'string' ? segmentLength(element.distance) : element.distance ?? 0
          let direction: Vec = { x: 1, y: 0 }
          if (element.base) {
            const towards = sub(pointOf(element.base), origin)
            if (len(towards) < 1e-6) throw new PlanError('degenerate', '"base" is the same point as "from".', where)
            direction = unit(towards)
          }
          object = { kind: 'point', p: add(origin, mul(rotate(direction, element.angle ?? 0), d)) }
        } else {
          const at = element.at ? { x: element.at[0], y: element.at[1] } : FREE_SPOTS[freeCount % FREE_SPOTS.length]
          freeCount += 1
          object = { kind: 'point', p: at }
        }
        break
      }
      case 'segment': object = lineThrough(pointOf(element.from), pointOf(element.to), 'segment', where); break
      case 'line': object = lineThrough(pointOf(element.through[0]), pointOf(element.through[1]), 'line', where); break
      case 'ray': {
        const from = pointOf(element.from)
        let direction: Vec
        if (element.through) {
          const towards = sub(pointOf(element.through), from)
          if (len(towards) < 1e-6) throw new PlanError('degenerate', '"through" is the same point as "from".', where)
          direction = unit(towards)
          if (element.angle !== undefined) direction = rotate(direction, element.angle)
        } else {
          const towards = sub(pointOf(element.base!), from)
          if (len(towards) < 1e-6) throw new PlanError('degenerate', '"base" is the same point as "from".', where)
          direction = rotate(unit(towards), element.angle ?? 0)
        }
        object = { kind: 'line', p: from, d: direction, t0: 0, t1: element.length ?? null, shape: 'ray' }
        break
      }
      case 'circle': {
        const c = pointOf(element.center)
        object = { kind: 'circle', c, r: radiusOf(element, c, where) }
        break
      }
      case 'arc': {
        const c = pointOf(element.center)
        const r = radiusOf(element, c, where)
        let from: number; let to: number
        if (element.around) {
          const towards = sub(pointOf(element.around), c)
          const middle = len(towards) < 1e-9 ? 0 : Math.atan2(towards.y, towards.x) * 180 / Math.PI
          const sweep = element.sweep ?? 40
          from = middle - sweep / 2; to = middle + sweep / 2
        } else {
          from = element.start!; to = element.end!
          if (to <= from) to += 360
        }
        object = { kind: 'circle', c, r, from, to }
        break
      }
      case 'intersect': {
        const [a, b] = element.of.map(get) as [GeoObject, GeoObject]
        const hits = intersections(a, b)
        if (hits === 'same') throw new PlanError('no-intersection', `"${element.of[0]}" and "${element.of[1]}" are the same line or circle.`, where)
        if (!hits.length) throw new PlanError('no-intersection', `"${element.of[0]}" and "${element.of[1]}" do not intersect. Check the lengths (triangle inequality) and angles.`, where)
        object = { kind: 'point', p: pickPoint(hits, element.pick, (ref) => objects.get(ref), where) }
        break
      }
      case 'midpoint': {
        const [a, b] = twoPoints(element.of)
        object = { kind: 'point', p: mul(add(a, b), 0.5) }
        break
      }
      case 'perpendicularBisector': {
        const [a, b] = twoPoints(element.of)
        if (distance(a, b) < 1e-6) throw new PlanError('degenerate', 'The two points are the same.', where)
        const middle = mul(add(a, b), 0.5)
        object = { kind: 'line', p: middle, d: rotate(unit(sub(b, a)), 90), t0: null, t1: null, shape: 'line' }
        break
      }
      case 'perpendicular': case 'parallel': {
        const to = get(element.to) as Extract<GeoObject, { kind: 'line' }>
        object = { kind: 'line', p: pointOf(element.through), d: element.type === 'parallel' ? to.d : rotate(to.d, 90), t0: null, t1: null, shape: 'line' }
        break
      }
      case 'bisector': {
        const vertex = pointOf(element.vertex)
        const u = sub(pointOf(element.arms[0]), vertex)
        const v = sub(pointOf(element.arms[1]), vertex)
        if (len(u) < 1e-6 || len(v) < 1e-6) throw new PlanError('degenerate', 'An arm point is the vertex itself.', where)
        let d = add(unit(u), unit(v))
        if (len(d) < 1e-9) d = rotate(unit(u), 90)
        object = { kind: 'line', p: vertex, d: unit(d), t0: 0, t1: null, shape: 'ray' }
        break
      }
      case 'angleMark': {
        const vertex = pointOf(element.vertex)
        if (distance(pointOf(element.arms[0]), vertex) < 1e-6 || distance(pointOf(element.arms[1]), vertex) < 1e-6) throw new PlanError('degenerate', 'An arm point is the vertex itself.', where)
        object = { kind: 'mark' }
        break
      }
      case 'polygon': object = { kind: 'polygon', points: element.points.map(pointOf) }; break
      case 'label': object = { kind: 'mark' }; break
    }
    byIndex[index] = object
    if (element.id) objects.set(element.id, object)
  }
  for (const object of byIndex) {
    const far = object.kind === 'point' ? len(object.p) : object.kind === 'circle' ? len(object.c) + object.r : 0
    if (far > MAX_LENGTH_CM * 1.5) throw new PlanError('too-large', `The construction reaches ${far.toFixed(0)} cm from the first point; keep it within ${MAX_LENGTH_CM} cm.`)
  }
  return { plan, objects, byIndex }
}

/** Intersection points of two lines/circles (lines as infinite carriers, arcs as full circles). */
export const intersections = (a: GeoObject, b: GeoObject): Vec[] | 'same' => {
  if (a.kind === 'line' && b.kind === 'line') {
    const denominator = cross(a.d, b.d)
    if (Math.abs(denominator) < 1e-12) return Math.abs(cross(sub(b.p, a.p), a.d)) < 1e-9 ? 'same' : []
    const t = cross(sub(b.p, a.p), b.d) / denominator
    return [add(a.p, mul(a.d, t))]
  }
  if (a.kind === 'circle' && b.kind === 'line') return intersections(b, a)
  if (a.kind === 'line' && b.kind === 'circle') {
    const f = sub(a.p, b.c)
    const B = dot(f, a.d)
    const C = dot(f, f) - b.r * b.r
    const disc = B * B - C
    if (disc < -1e-9) return []
    if (Math.abs(disc) <= 1e-9) return [add(a.p, mul(a.d, -B))]
    const root = Math.sqrt(disc)
    return [add(a.p, mul(a.d, -B - root)), add(a.p, mul(a.d, -B + root))]
  }
  if (a.kind === 'circle' && b.kind === 'circle') {
    const d = distance(a.c, b.c)
    if (d < 1e-9) return Math.abs(a.r - b.r) < 1e-9 ? 'same' : []
    if (d > a.r + b.r + 1e-9 || d < Math.abs(a.r - b.r) - 1e-9) return []
    const along = (a.r * a.r - b.r * b.r + d * d) / (2 * d)
    const h2 = a.r * a.r - along * along
    const u = unit(sub(b.c, a.c))
    const foot = add(a.c, mul(u, along))
    if (h2 <= 1e-12) return [foot]
    const h = Math.sqrt(h2)
    const n = rotate(u, 90)
    return [add(foot, mul(n, h)), add(foot, mul(n, -h))]
  }
  return []
}

const pickPoint = (hits: Vec[], pick: Pick | undefined, lookup: (ref: string) => GeoObject | undefined, where: string): Vec => {
  if (hits.length === 1) return hits[0]
  const [p, q] = hits
  const choose = (score: (v: Vec) => number, wanted: string) => {
    const a = score(p); const b = score(q)
    if (Math.abs(a - b) < 1e-6) throw new PlanError('ambiguous-pick', `"pick": "${wanted}" cannot tell the two intersection points apart; use another pick.`, where)
    return a > b ? p : q
  }
  if (!pick) throw new PlanError('ambiguous-pick', 'There are two intersection points: add "pick" (above, below, left, right, near:<id>, far:<id>).', where)
  if (pick === 'above') return choose((v) => v.y, pick)
  if (pick === 'below') return choose((v) => -v.y, pick)
  if (pick === 'right') return choose((v) => v.x, pick)
  if (pick === 'left') return choose((v) => -v.x, pick)
  const [mode, ref] = [pick.slice(0, pick.indexOf(':')), pick.slice(pick.indexOf(':') + 1)]
  const target = lookup(ref)
  if (!target || target.kind !== 'point') throw new PlanError('wrong-ref', `"pick" needs a point, "${ref}" is not one.`, where)
  return choose((v) => (mode === 'near' ? -1 : 1) * distance(v, target.p), pick)
}
