/**
 * Builds the 3D scene of a tablet and its pen from the catalogue's layout data (lib/tabletCatalog.ts).
 * World units are millimetres, y is up, the tablet's top view maps x to x and its y (down) to z.
 */
import type { Finish, PenModel, TabletKey, TabletModel, TabletPlate, TabletRing } from './tabletCatalog'
import { mat4Multiply, mat4RotateX, mat4RotateY, mat4RotateZ, mat4Scale, mat4Translate, type Mat4, type Material, type ScenePart, type Vec3 } from './tabletGL'
import { DIAL_BUTTON, extrude, flatRect, insideOutline, keyOutline, mergeAt, rectOutline, revolve, RING_BUTTON, RING_INNER, ringPieces, type Outline, type ProfileStep } from './tabletShapes'

export type TabletScene = {
  parts: ScenePart[]
  /** World position (top of the part) of each control, for the callouts. */
  anchors: Record<string, Vec3>
  /** Centre and size the camera frames. */
  center: Vec3
  radius: number
}

/** Prefix of part ids that stand for a control the user can bind. */
export const PART_PREFIX = 'ctl:'

export const hexToRgb = (hex: string): Vec3 => {
  const value = hex.replace('#', '')
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value.padEnd(6, '0').slice(0, 6)
  return [parseInt(full.slice(0, 2), 16) / 255, parseInt(full.slice(2, 4), 16) / 255, parseInt(full.slice(4, 6), 16) / 255]
}

const mix = (color: Vec3, other: number, amount: number): Vec3 => [
  color[0] + (other - color[0]) * amount, color[1] + (other - color[1]) * amount, color[2] + (other - color[2]) * amount,
]
const lighten = (color: Vec3, amount: number) => mix(color, 1, amount)
const darken = (color: Vec3, amount: number) => mix(color, 0, amount)
const isLight = (color: Vec3) => color[0] * 0.3 + color[1] * 0.6 + color[2] * 0.1 > 0.5

const chain = (...matrices: Mat4[]): Mat4 => matrices.reduce((all, matrix) => mat4Multiply(all, matrix))
const pointOf = (m: Mat4, x: number, y: number, z: number): Vec3 => [
  m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14],
]

const MATTE: Material = { shine: 14, spec: 0.045, grain: 0.5 }
const SATIN: Material = { shine: 34, spec: 0.2 }
const RUBBER: Material = { shine: 9, spec: 0.03, grain: 0.8 }
const METAL: Material = { shine: 40, spec: 0.35, metal: 0.75, grain: 0.15 }
const GLASS: Material = { shine: 260, spec: 0.5, gloss: 1 }
const MATERIALS: Record<Finish, Material> = { matte: MATTE, glass: GLASS, metal: METAL, groove: RUBBER }

/** A rounded edge between the side and the top face. */
const roundedTop = (height: number, edge: number, bottom = 0, steps = 5): ProfileStep[] => {
  const arc = Array.from({ length: steps + 1 }, (_, i): ProfileStep => {
    const angle = (i / steps) * (Math.PI / 2)
    return [edge * (1 - Math.cos(angle)), height - edge * (1 - Math.sin(angle))]
  })
  return bottom > 0 ? [[bottom, 0], [0, bottom], ...arc] : [[0, 0], ...arc]
}

/** A key: a small round edge, then the hollow, domed or flat face. */
const keyMesh = (outline: Outline, height: number, size: number, face: TabletKey['face'] = 'hollow') => (
  extrude(outline, roundedTop(height, Math.min(0.5, size * 0.12), 0, 2), { bowl: face === 'flat' ? 0 : face === 'domed' ? 0.45 : -0.32 })
)

const KEY_HEIGHT = 0.9
/** Heights above the body for things that only lie on it, far enough apart that the depth buffer keeps them in order. */
const LIFT = { plate: 0.25, area: 0.45, gap: 0.6, mark: 0.75 }
/** What each further plate adds, so that one lying on another stays clearly above it. */
const LAYER = 0.1

type Placed = { geometry: ReturnType<typeof extrude>; x: number; z: number; y?: number }

export const buildTabletScene = (model: TabletModel, pen: PenModel): TabletScene => {
  const parts: ScenePart[] = []
  const anchors: Record<string, Vec3> = {}
  const { look } = model
  const { w, h, depth, radius } = model.body
  const bodyColor = hexToRgb(model.color)
  const dark = isLight(bodyColor) ? hexToRgb('#9a9da2') : darken(bodyColor, 0.62)

  // A device on its stand turns about its front lower edge; everything on it turns along.
  const tilt = ((look.stand?.tilt ?? 0) * Math.PI) / 180
  const base = tilt ? chain(mat4Translate(0, 0, h / 2), mat4RotateX(tilt), mat4Translate(0, 0, -h / 2)) : mat4Translate(0, 0, 0)
  const onTop = (x: number, z: number, lift = 0) => mat4Multiply(base, mat4Translate(x, depth + lift, z))
  const add = (id: string, geometry: ScenePart['geometry'], transform: Mat4, color: Vec3, material: Material, more: Partial<ScenePart> = {}) => parts.push({ id, geometry, transform, color, material, ...more })

  // Small parts first and the body last: what lies under them is then skipped by the depth test.
  const gaps: Placed[] = []
  const marks: Placed[] = []
  const keyColor = lighten(bodyColor, isLight(bodyColor) ? 0.2 : 0.07)

  for (const key of model.keys) {
    const id = `${PART_PREFIX}${key.id}`
    const color = key.color ? hexToRgb(key.color) : keyColor
    if (key.edge) {
      // On the side of the device, a little towards its back.
      const side = Math.sign(key.x)
      const high = Math.min(6, depth * 0.3)
      const place = chain(base, mat4Translate(side * (w / 2 - 0.2), depth * 0.45, key.y), mat4RotateZ(-side * (Math.PI / 2)))
      add(id, keyMesh(rectOutline(high, key.h, high / 2), 1.5, high, 'domed'), place, lighten(color, 0.12), SATIN, { pick: { center: [0, 1, 0], half: [high / 2 + 1, 1.6, key.h / 2 + 1] } })
      anchors[key.id] = pointOf(place, 0, 1.5, 0)
      continue
    }
    const size = key.arc ? key.arc.r1 - key.arc.r0 : Math.min(key.w, key.h)
    const outline = keyOutline(key, -0.25)
    add(id, keyMesh(outline, KEY_HEIGHT, size, key.arc ? 'flat' : key.face), onTop(key.x, key.y), color, SATIN, {
      pick: { center: [0, KEY_HEIGHT / 2, 0], half: [key.w / 2, KEY_HEIGHT / 2 + 0.2, key.h / 2], ...(key.arc ? { inside: insideOutline(outline) } : {}) },
    })
    gaps.push({ geometry: extrude(keyOutline(key, 0.45), [[0, LIFT.gap]]), x: key.x, z: key.y })
    if (key.mark === 'dot') marks.push({ geometry: revolve([[0.9, 0], [0.65, 0.35], [0, 0.45]], 10), x: key.x, y: KEY_HEIGHT - 0.12, z: key.y })
    if (key.mark === 'bar') marks.push({ geometry: extrude(rectOutline(Math.min(6, key.w * 0.4), 1.1, 0.5, 2), [[0, 0], [0.2, 0.4]]), x: key.x, y: KEY_HEIGHT - 0.12, z: key.y })
    anchors[key.id] = pointOf(base, key.x, depth + KEY_HEIGHT, key.y)
  }

  for (const ring of model.rings) {
    const top = addRing(ring, { bodyColor, keyColor, dark, gaps, onTop, add })
    for (const piece of ringPieces(ring)) anchors[piece.id] = pointOf(base, ring.x + piece.anchor.x, depth + top, ring.y + piece.anchor.y)
  }

  if (marks.length) add('key-marks', mergeAt(marks), onTop(0, 0), lighten(keyColor, 0.3), SATIN)
  if (gaps.length) add('key-gaps', mergeAt(gaps), onTop(0, 0), dark, RUBBER)

  for (const light of look.lights ?? []) {
    const color = hexToRgb(light.color)
    add(`light-${light.x}-${light.y}`, extrude(rectOutline(light.w, light.h, Math.min(light.w, light.h) / 2, 3), [[0, 0], [0, LIFT.mark], [0.2, LIFT.mark + 0.1]]), onTop(light.x, light.y), color, SATIN, { emissive: darken(color, 0.55) })
  }

  if (model.area.w > 0) addArea(model, bodyColor, onTop, add)

  look.plates?.forEach((plate, i) => add(`plate-${i}`, plateGeometry(plate), onTop(plate.x, plate.y, i * LAYER), hexToRgb(plate.color), MATERIALS[plate.finish ?? 'matte']))

  if (look.loop) {
    const { side, at, size, out } = look.loop
    const [x, z, lw, lh] = side === 'right' ? [w / 2 + out / 2 - 2, at, out + 4, size] : [at, -h / 2 - out / 2 + 2, size, out + 4]
    add('pen-loop', extrude(rectOutline(lw, lh, 2.6), roundedTop(2.6, 1, 0.6), { floor: true }), chain(base, mat4Translate(x, depth * 0.35, z)), isLight(bodyColor) ? hexToRgb('#c9ccd0') : hexToRgb('#2b2c2f'), RUBBER)
  }

  const edge = Math.min(look.edge ?? 2, depth * 0.48, Math.max(radius, 1))
  const shell = rectOutline(w, h, radius, 8)
  const bodyMaterial = model.kind === 'slate' ? METAL : MATTE
  if (look.folded) {
    // A convertible turned to a tablet: the screen half on top, the keyboard half under it, the hinges at the far edge.
    const lower = depth * 0.52
    add('body', extrude(shell, [[0.5, lower + 0.5], [0, lower + 1], ...roundedTop(depth, edge).slice(1)], { floor: true }), base, bodyColor, bodyMaterial)
    add('lower-half', extrude(rectOutline(w - 1, h - 3, radius, 6), roundedTop(lower, 0.8, 2.4), { floor: true }), mat4Multiply(base, mat4Translate(0, 0, 1)), darken(bodyColor, 0.1), bodyMaterial)
    for (const side of [-1, 1]) {
      add(`hinge-${side}`, revolve([[0, 0], [depth * 0.36, 0], [depth * 0.36, 0], [depth * 0.36, 44], [depth * 0.36, 44], [0, 44]], 20), chain(base, mat4Translate(side * w * 0.3 + 22, depth / 2, -h / 2 + 1.5), mat4RotateZ(Math.PI / 2)), darken(bodyColor, 0.25), METAL)
    }
  } else if (look.back) {
    const lower = depth * 0.58
    add('body', extrude(shell, [[0, lower], ...roundedTop(depth, Math.min(edge, depth - lower)).slice(1)]), base, bodyColor, bodyMaterial)
    add('back', extrude(shell, [[Math.min(2, lower * 0.4), 0], [0, lower * 0.45], [0, lower]], { floor: true }), base, hexToRgb(look.back), SATIN)
  } else {
    // A thick device narrows towards its back.
    const under = depth > 18 ? depth * 0.4 : Math.min(1.6, depth * 0.2)
    add('body', extrude(shell, [[under, 0], [under * 0.3, under * 0.55], [0, under], ...roundedTop(depth, edge).slice(1)], { floor: true }), base, bodyColor, bodyMaterial)
  }

  if (look.stand) addStand(model, tilt, base, add)
  const foot = Math.cos(tilt) * h
  add('shadow', flatRect(w / 2 + 70, foot / 2 + 70), mat4Translate(4, 0.05, h / 2 - foot / 2 + 5), [0, 0, 0], MATTE, { shadow: { half: [w / 2 - 3, foot / 2 - 3], radius, blur: tilt ? 62 : 16 + depth }, opacity: tilt ? 0.3 : 0.5 })

  const { baseX, reach, length } = addPen(pen, w / 2 + (look.loop?.side === 'right' ? look.loop.out : 0), 0.7 + w / 700, anchors, add)
  const minX = -w / 2
  const maxX = baseX + reach
  return { parts, anchors, center: [(minX + maxX) / 2, Math.sin(tilt) * h * 0.4, 4], radius: Math.max((maxX - minX) / 2, h * 0.68, length * 0.62) }
}

type Add = (id: string, geometry: ScenePart['geometry'], transform: Mat4, color: Vec3, material: Material, more?: Partial<ScenePart>) => void
type OnTop = (x: number, z: number, lift?: number) => Mat4

/** A set-in surface: its edge is shaded as a step down, except for metal, which lies on top. */
const plateGeometry = (plate: TabletPlate) => {
  const outline = rectOutline(plate.w, plate.h, plate.r, 6)
  if (plate.finish === 'groove') return extrude(outline, [[0, 0], [0, LIFT.plate], [0, LIFT.plate], [Math.min(plate.w, plate.h) * 0.5, LIFT.plate, LIFT.plate - 0.5]])
  const step = plate.finish === 'metal' ? 0.4 : -0.35
  return extrude(outline, [[0, 0], [0, LIFT.plate], [0, LIFT.plate], [0.7, LIFT.plate + 0.02, LIFT.plate + step]])
}

/** The active area: the lit picture of a display, or the writing surface of a pad with its printed marks. */
const addArea = (model: TabletModel, bodyColor: Vec3, onTop: OnTop, add: Add) => {
  const { area, look } = model
  const plates = (look.plates?.length ?? 0) * LAYER
  if (model.kind !== 'pad') {
    add('area', extrude(rectOutline(area.w, area.h, 0.6, 1), [[0, 0], [0, LIFT.area + plates]]), onTop(area.x, area.y), [0.03, 0.035, 0.05], GLASS, { emissive: [0.075, 0.105, 0.165], screen: [area.w / 2, area.h / 2] })
    return
  }
  const items: Placed[] = []
  const place = (x: number, z: number, halfW: number, halfH: number) => items.push({ geometry: flatRect(halfW, halfH), x: area.x + x, z: area.y + z })
  const [ex, ey] = [area.w / 2, area.h / 2]
  if (look.marks === 'dots') {
    // The printed dot grid of the Intuos and the S620.
    const pitch = 9.5
    const [nx, ny] = [Math.floor(area.w / pitch / 2), Math.floor(area.h / pitch / 2)]
    for (let i = -nx; i <= nx; i += 1) for (let j = -ny; j <= ny; j += 1) place(i * (ex / nx), j * (ey / ny), 0.42, 0.42)
  } else if (look.marks === 'points') {
    for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) if (i || j) { place(i * ex, j * ey, 2.2, 0.35); place(i * ex, j * ey, 0.35, 2.2) }
  } else if (look.marks === 'corners') {
    for (const i of [-1, 1]) for (const j of [-1, 1]) { place(i * (ex - 4.5), j * ey, 4.9, 0.4); place(i * ex, j * (ey - 4.5), 0.4, 4.9) }
  }
  if (items.length) add('area-marks', mergeAt(items), onTop(0, 0, LIFT.mark + plates), lighten(bodyColor, 0.55), MATTE)
  add('area', extrude(rectOutline(area.w + 3, area.h + 3, 2.5, 4), [[0, 0], [0, LIFT.area + plates], [0, LIFT.area + plates], [0.8, LIFT.area + plates + 0.02, LIFT.area + plates - 0.3]]), onTop(area.x, area.y), darken(bodyColor, 0.13), { ...RUBBER, grain: 1 })
}

type RingContext = { bodyColor: Vec3; keyColor: Vec3; dark: Vec3; gaps: Placed[]; onTop: OnTop; add: Add }

/** Adds a ring, dial, wheel or strip and returns the height of its top above the body. */
const addRing = (ring: TabletRing, { bodyColor, keyColor, dark, gaps, onTop, add }: RingContext): number => {
  const { r, kind } = ring
  const place = onTop(ring.x, ring.y)
  const rim = ring.rim ? hexToRgb(ring.rim) : null
  const pick = (id: string, height: number) => {
    const piece = ringPieces(ring).find((entry) => entry.id === id)!
    const points = piece.outline(0)
    const [x0, x1] = [Math.min(...points.map((p) => p.x)), Math.max(...points.map((p) => p.x))]
    const [z0, z1] = [Math.min(...points.map((p) => p.y)), Math.max(...points.map((p) => p.y))]
    return { pick: { center: [(x0 + x1) / 2, height / 2, (z0 + z1) / 2] as Vec3, half: [(x1 - x0) / 2, height / 2 + 0.2, (z1 - z0) / 2] as Vec3, inside: insideOutline(piece.outline) } }
  }
  const halves = [[ring.up, 0], [ring.down, 1]] as const
  if (kind === 'strip' || kind === 'wheel') {
    const height = kind === 'strip' ? KEY_HEIGHT * 0.8 : 2.2
    for (const [id] of halves) {
      const { outline } = ringPieces(ring).find((entry) => entry.id === id)!
      add(`${PART_PREFIX}${id}`, extrude(outline, kind === 'strip' ? [[0, 0], [0, height], [0, height], [r * 0.45, height - 0.1, height - 1.2], [r * 0.8, height - 0.15, height - 1.5]] : [[0, 0], [0.4, height * 0.6], [r * 0.45, height]]), place, kind === 'strip' ? darken(keyColor, 0.35) : lighten(keyColor, 0.1), SATIN, pick(id, height))
    }
    const [long, wide] = [ring.len ?? r * 6, r * 2]
    gaps.push({ geometry: extrude(kind === 'strip' ? rectOutline(wide + 1.6, long + 1.6, r + 0.8) : rectOutline(long + 1.6, wide + 1.6, 2.2), [[0, 0], [0, LIFT.gap]]), x: ring.x, z: ring.y })
    if (kind === 'wheel') {
      const ribs = [-0.36, -0.24, -0.12, 0, 0.12, 0.24, 0.36].map((share): Placed => ({ geometry: extrude(rectOutline(0.7, wide * 0.62, 0.3, 2), [[0, 0], [0.1, 0.35]]), x: share * long, z: 0 }))
      add(`ribs-${ring.up}`, mergeAt(ribs), onTop(ring.x, ring.y, height - 0.05), dark, RUBBER)
    }
    return height
  }
  gaps.push({ geometry: revolve([[r + 0.9, 0], [r + 0.9, LIFT.gap], [r + 0.9, LIFT.gap], [0, LIFT.gap]], 40), x: ring.x, z: ring.y })
  if (rim) add(`rim-${ring.up}`, revolve([[r + 1.7, 0], [r + 1.7, 0.8], [r + 1.2, 1.1], [r + 0.2, 1]], 40), place, rim, METAL)
  if (kind === 'ring') {
    const inner = r * RING_INNER
    const middle = (r + inner) / 2
    const profile: ProfileStep[] = [[r - 0.1, 0], [r - 0.1, 0.75], [r - 0.5, 1.05], [r - 1.1, 1], [(r + middle) / 2, 0.8, -0.1], [middle, 0.72, -0.5], [(inner + middle) / 2, 0.8, -0.1], [inner + 0.9, 1, 1], [inner + 0.4, 1.05], [inner + 0.1, 0.8], [inner + 0.1, 0]]
    for (const [id, half] of halves) add(`${PART_PREFIX}${id}`, revolve(profile, 24, half ? 0 : Math.PI, half ? Math.PI : Math.PI * 2), place, lighten(keyColor, 0.05), SATIN, pick(id, 1.05))
    if (ring.button) add(`${PART_PREFIX}${ring.button}`, keyMesh(keyOutline({ x: 0, y: 0, w: r * RING_BUTTON * 2, h: r * RING_BUTTON * 2, shape: 'round' }), 1, r * RING_BUTTON * 1.7), place, keyColor, SATIN, pick(ring.button, 1.1))
    return 1.05
  }
  const height = 3.4
  const inner = ring.button ? r * (DIAL_BUTTON + 0.05) : 0
  const face: ProfileStep[] = ring.button
    ? [[inner + 0.6, height - 0.15], [inner, height - 0.5], [inner, 0]]
    : [[r * 0.72, height - 0.12], [r * 0.72, height - 0.12], [r * 0.69, height - 0.4], [r * 0.69, height - 0.4], [0, height - 0.4, height - 0.9]]
  const profile: ProfileStep[] = [[r, 0], [r, height - 0.7], [r, height - 0.7], [r - 0.7, height], [r - 1.4, height], ...face]
  const teeth = Math.round(r * 1.2) * 2
  const turning = ring.color ? hexToRgb(ring.color) : lighten(bodyColor, 0.12)
  for (const [id, half] of halves) {
    const from = half ? Math.PI / 2 : -Math.PI / 2
    add(`${PART_PREFIX}${id}`, revolve(profile, teeth, from, from + Math.PI, teeth), place, turning, SATIN, pick(id, height))
  }
  if (ring.button) add(`${PART_PREFIX}${ring.button}`, keyMesh(keyOutline({ x: 0, y: 0, w: r * DIAL_BUTTON * 2, h: r * DIAL_BUTTON * 2, shape: 'round' }), height - 0.3, r * DIAL_BUTTON * 1.7), place, lighten(turning, 0.05), SATIN, pick(ring.button, height))
  return height
}

/** What holds a tilted device up: two fold-out legs, one wide bar, or a kickstand from the middle of its back. */
const addStand = (model: TabletModel, tilt: number, base: Mat4, add: Add) => {
  const { w, h } = model.body
  const kind = model.look.stand!.kind
  const color = kind === 'kickstand' ? hexToRgb(model.color) : darken(hexToRgb(model.look.back ?? model.color), 0.2)
  const strut = (id: string, x: number, along: number, width: number, thick: number, lean: number) => {
    const [, topY, topZ] = pointOf(base, x, 1, along)
    const length = topY / Math.cos(lean)
    add(id, extrude(rectOutline(width, thick, thick * 0.45, 3), [[0, 0], [0, length]], { floor: true }), chain(mat4Translate(x, 0, topZ - Math.sin(lean) * length), mat4RotateX(lean)), color, kind === 'kickstand' ? METAL : MATTE)
  }
  if (kind === 'legs') for (const side of [-1, 1]) strut(`leg-${side}`, side * (w / 2 - 52), -h / 2 + 26, 46, 7, tilt * 0.6)
  else if (kind === 'bar') strut('bar', 0, -h / 2 + h * 0.2, w * 0.46, 9, tilt)
  else strut('kickstand', 0, -h * 0.06, w * 0.94, 2.2, 0.62)
}

/** Radius of the pen at a distance from the tip, on a soft line through the measured points. */
const barrelRadius = (shape: PenModel['look']['shape'], along: number): number => {
  const next = shape.findIndex(([at]) => at >= along)
  if (next <= 0) return shape[next === 0 ? 0 : shape.length - 1][1]
  const [p0, p1, p2, p3] = [shape[Math.max(0, next - 2)], shape[next - 1], shape[next], shape[Math.min(shape.length - 1, next + 1)]]
  const span = p2[0] - p1[0] || 1
  const t = (along - p1[0]) / span
  const slope = (a: readonly [number, number], b: readonly [number, number]) => ((b[1] - a[1]) / (b[0] - a[0] || 1)) * span
  const [m1, m2] = [slope(p0, p2), slope(p1, p3)]
  const value = (2 * t ** 3 - 3 * t ** 2 + 1) * p1[1] + (t ** 3 - 2 * t ** 2 + t) * m1 + (3 * t ** 2 - 2 * t ** 3) * p2[1] + (t ** 3 - t ** 2) * m2
  return Math.max(Math.min(p1[1], p2[1]), Math.min(Math.max(p1[1], p2[1]), value))
}

/** The pen lies on the desk to the right of the tablet, tip towards the viewer, its buttons facing up. */
const addPen = (pen: PenModel, edgeX: number, scale: number, anchors: Record<string, Vec3>, add: Add) => {
  const { look, length } = pen
  const { shape } = look
  const flat = look.flat ?? 1
  const thickest = Math.max(...shape.map(([, r]) => r))
  const yaw = -0.3
  const reach = Math.sin(-yaw) * (length / 2) * scale + thickest * scale
  const baseX = edgeX + 20 + reach
  const color = hexToRgb(pen.color)
  const pale = isLight(color)
  // Local axes of the pen: y runs from the tip to the tail, z points up from the desk.
  const lying = chain(mat4Translate(baseX, thickest * flat * scale, 4), mat4RotateY(yaw), mat4Scale(scale, scale, scale), mat4RotateX(-Math.PI / 2), mat4Translate(0, -length / 2, 0))
  const barrel = chain(lying, mat4Scale(1, 1, flat))
  const radiusAt = (along: number) => barrelRadius(shape, along)
  const piece = (from: number, to: number, every = 6): ProfileStep[] => {
    const steps = Math.max(1, Math.ceil((to - from) / every))
    return Array.from({ length: steps + 1 }, (_, i): ProfileStep => { const y = from + ((to - from) * i) / steps; return [radiusAt(y), y] })
  }
  /** Transform of a flat part on the upper side of the barrel: its long side along the pen, following the taper. */
  const onBarrel = (along: number, lift = 0) => {
    const slope = Math.atan((radiusAt(along + 3) - radiusAt(along - 3)) / 6)
    return chain(lying, mat4Translate(0, along, radiusAt(along) * flat + lift), mat4RotateX(Math.PI / 2 + slope))
  }

  const seam = look.seam ?? length
  const eraser = pen.eraserEnd ? 8 : 0
  const end = length - eraser
  const start = shape[0][0]

  for (const button of pen.buttons) {
    const along = button.at * length
    const long = button.size ?? 11
    const above = pen.buttons.some((other) => other.at < button.at && button.at - other.at < 0.12)
    const below = pen.buttons.some((other) => other.at > button.at && other.at - button.at < 0.12)
    const wide = Math.min(4.6, thickest * 0.78)
    const round = wide * 0.46
    // The two halves of a rocker meet in a straight line; the outer ends are round. Up on the button is towards the tail.
    const corner = [below ? 0.6 : round, below ? 0.6 : round, above ? 0.6 : round, above ? 0.6 : round] as const
    const place = onBarrel(along, look.slot ? 0.35 : -0.15)
    add(`${PART_PREFIX}${button.control}`, extrude(rectOutline(wide, long - 0.7, corner, 4), [[0, -1.4], [0, 0.35], [0.45, 0.85], [wide * 0.3, 1.05, 1.15]]), place, pale ? hexToRgb('#8b9098') : lighten(color, 0.13), SATIN, { pick: { center: [0, 0.4, 0], half: [wide / 2 + 0.8, 1.6, long / 2] } })
    anchors[button.control] = pointOf(place, 0, 1.1, 0)
  }
  if (look.slot) {
    const { from, to } = look.slot
    const middle = (from + to) / 2
    const wide = Math.min(6.4, thickest * 1.02)
    // Follows the barrel in short pieces, so it neither floats nor sinks where the barrel narrows.
    add('pen-slot', extrude(rectOutline(wide, to - from, wide / 2, 5), [[0, -2.2], [0, -0.1], [0.5, 0.2]]), chain(lying, mat4Translate(0, middle, ((radiusAt(from + 3) + radiusAt(to - 3)) / 2) * flat), mat4RotateX(Math.PI / 2 + Math.atan((radiusAt(to - 3) - radiusAt(from + 3)) / (to - from - 6)))), hexToRgb(look.slot.color), isLight(hexToRgb(look.slot.color)) ? METAL : SATIN)
  }
  if (look.clip) {
    const { from, to } = look.clip
    add('pen-clip', extrude(rectOutline(3.6, to - from, 1.6, 4), [[0, -1.6], [0, 0.4], [0.4, 0.8]]), onBarrel((from + to) / 2, 0.35), hexToRgb(look.clip.color), METAL)
  }
  if (eraser) {
    const r = radiusAt(end)
    const own = look.tailFinish === 'metal' ? 0.66 : look.seam ? 0.8 : 0.94
    add(`${PART_PREFIX}pen-eraser`, revolve([[r * own, -1], [r * own, eraser - 2.6], [r * own * 0.86, eraser - 1], [r * own * 0.5, eraser - 0.2], [0, eraser]], 24), chain(barrel, mat4Translate(0, end, 0)), pale ? hexToRgb('#8b9098') : lighten(color, 0.24), SATIN, { pick: { center: [0, eraser / 2, 0], half: [r, eraser / 2 + 0.5, r] } })
    anchors['pen-eraser'] = pointOf(barrel, 0, length - eraser * 0.4, r * own)
  }
  const nibColor = look.nib ? hexToRgb(look.nib) : hexToRgb('#c9ccd2')
  add('pen-nib', revolve([[0.01, 0], [0.4, 0.12], [0.66, 0.6], [0.85, 1.6], [shape[0][1] * 0.86, start + 0.4], [shape[0][1] * 0.86, start + 1.2]], 14), barrel, nibColor, SATIN)
  // The cone, a ring in some pens, then the soft grip up to the seam and the harder barrel behind it.
  const cone = piece(start, look.cone, 2)
  add('pen-cone', revolve([[shape[0][1] * 0.7, start], ...cone], 24), barrel, pale ? color : lighten(color, 0.03), SATIN)
  if (look.ring) add('pen-ring', revolve([[radiusAt(look.cone - 0.8) + 0.12, look.cone - 0.8], [radiusAt(look.cone) + 0.18, look.cone], [radiusAt(look.cone + 0.8) + 0.12, look.cone + 0.8]], 24), barrel, hexToRgb(look.ring), METAL)
  const front = piece(look.cone, Math.min(seam, end))
  add('pen-body', revolve(seam < end ? [...front, [radiusAt(seam), seam], [radiusAt(seam) - 0.8, seam]] : [...front, ...tailEnd(radiusAt(end), end, eraser > 0)], 24), barrel, color, pale ? SATIN : RUBBER)
  if (seam < end) add('pen-tail', revolve([[radiusAt(seam) - 0.5, seam], [radiusAt(seam) - 0.5, seam + 0.5], [radiusAt(seam + 0.6), seam + 0.6], ...piece(seam + 0.6, end - 0.8).slice(1), ...tailEnd(radiusAt(end), end, eraser > 0)], 24), barrel, hexToRgb(look.tail ?? pen.color), look.tailFinish ? MATERIALS[look.tailFinish] : SATIN)

  const half = (length / 2) * scale
  add('pen-shadow', flatRect(thickest * scale + 26, half + 26), chain(mat4Translate(baseX + 1.5, 0.06, 6), mat4RotateY(yaw)), [0, 0, 0], MATTE, { shadow: { half: [thickest * scale * 0.75, half - 3], radius: 4, blur: 13 }, opacity: 0.55 })
  return { baseX, reach: reach + 8, length: length * scale }
}

/** The rounded end of the barrel, or the flat rim an eraser comes out of. */
const tailEnd = (radius: number, end: number, open: boolean): ProfileStep[] => (open
  ? [[radius - 0.3, end], [radius - 0.3, end], [0, end]]
  : [[radius * 0.93, end + 0.5], [radius * 0.74, end + 1.3], [radius * 0.4, end + 1.9], [0, end + 2.1]])
