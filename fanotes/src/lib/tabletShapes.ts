/**
 * Outlines and meshes of the tablet models. An outline is a closed line in the top view (x right, y down, millimetres);
 * the 3D scene raises it to a solid, the flat view draws it as it is and the check measures it, so all three agree.
 */
import type { Corner, TabletKey, TabletModel, TabletRing } from './tabletCatalog'
import type { Geometry } from './tabletGL'

export type OutlinePoint = { x: number; y: number; nx: number; ny: number }
/** The outline moved inwards by `inset`; always the same number of points, clockwise as seen from above. */
export type Outline = (inset: number) => OutlinePoint[]

const RIGHT = Math.PI / 2

export const rectOutline = (w: number, h: number, corner: Corner, segments = 6): Outline => {
  const limit = Math.min(w, h) / 2
  const [tl, tr, br, bl] = (typeof corner === 'number' ? [corner, corner, corner, corner] : corner).map((r) => Math.min(Math.max(r, 0), limit))
  // Clockwise from the bottom right corner.
  const corners = [[1, 1, br, 0], [-1, 1, bl, 1], [-1, -1, tl, 2], [1, -1, tr, 3]] as const
  return (inset) => corners.flatMap(([sx, sy, r, quarter]) => {
    const left = Math.max(0, r - inset)
    const back = Math.max(r, inset)
    const steps = r < 0.6 ? 1 : r < 3 ? Math.min(2, segments) : segments
    return Array.from({ length: steps + 1 }, (_, i) => {
      const angle = (quarter + i / steps) * RIGHT
      const nx = Math.cos(angle); const ny = Math.sin(angle)
      return { x: sx * (w / 2 - back) + nx * left, y: sy * (h / 2 - back) + ny * left, nx, ny }
    })
  })
}

const circleOutline = (radius: number, segments = 28): Outline => (inset) => Array.from({ length: segments }, (_, i) => {
  const angle = (i / segments) * Math.PI * 2
  const nx = Math.cos(angle); const ny = Math.sin(angle)
  return { x: nx * (radius - inset), y: ny * (radius - inset), nx, ny }
})

/** A piece of a ring around the origin; angles in degrees, clockwise from the right. */
const sectorOutline = (r0: number, r1: number, from: number, to: number): Outline => {
  const segments = Math.max(3, Math.ceil((to - from) / 9))
  return (inset) => {
    const side = (radius: number, sign: 1 | -1) => {
      const trim = (inset / Math.max(1, radius))
      const a = (from * Math.PI) / 180 + trim; const b = (to * Math.PI) / 180 - trim
      return Array.from({ length: segments + 1 }, (_, i) => {
        const angle = sign > 0 ? a + ((b - a) * i) / segments : b - ((b - a) * i) / segments
        return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, nx: Math.cos(angle) * sign, ny: Math.sin(angle) * sign }
      })
    }
    return [...side(r1 - inset, 1), ...side(r0 + inset, -1)]
  }
}

const moved = (outline: Outline, x: number, y: number): Outline => (inset) => outline(inset).map((p) => ({ ...p, x: p.x + x, y: p.y + y }))

/** Outline of a key around its own centre (`key.x`, `key.y`). `grow` widens it, for the gap around the key. */
export const keyOutline = (key: Pick<TabletKey, 'x' | 'y' | 'w' | 'h' | 'shape' | 'corner' | 'arc'>, grow = 0): Outline => {
  if (key.shape === 'arc' && key.arc) {
    const { x, y, r0, r1, from, to } = key.arc
    const turn = ((grow / ((r0 + r1) / 2)) * 180) / Math.PI
    return moved(sectorOutline(r0 - grow, r1 + grow, from - turn, to + turn), x - key.x, y - key.y)
  }
  if (key.shape === 'round') return circleOutline(key.w / 2 + grow)
  const corner = key.corner ?? 1.2
  const wider = (r: number) => r + grow
  return rectOutline(key.w + grow * 2, key.h + grow * 2, typeof corner === 'number' ? wider(corner) : [wider(corner[0]), wider(corner[1]), wider(corner[2]), wider(corner[3])], 4)
}

/** Inner edge of a touch ring and size of the button in its middle, as shares of the outer radius. */
export const RING_INNER = 0.55
export const RING_BUTTON = 0.49
export const DIAL_BUTTON = 0.42

export type RingPiece = { id: string; outline: Outline; /** Where the callout points, from the centre of the ring. */ anchor: { x: number; y: number }; button?: boolean }

/** Half of a strip or wheel: where it meets the other half its edge stays in place, so both read as one piece. */
const halfOutline = (w: number, h: number, corner: Corner, side: { x: number; y: number }): Outline => {
  const half = moved(rectOutline(w, h, corner), (side.x * w) / 2, (side.y * h) / 2)
  return (inset) => half(inset).map((p) => ({
    ...p,
    x: side.x && Math.abs(p.x) < w / 2 ? p.x - side.x * inset : p.x,
    y: side.y && Math.abs(p.y) < h / 2 ? p.y - side.y * inset : p.y,
  }))
}

/** The parts of a ring, dial, wheel or strip that stand for a control, around the centre of the ring. */
export const ringPieces = (ring: TabletRing): RingPiece[] => {
  const pieces: RingPiece[] = []
  const { kind, r } = ring
  if (kind === 'strip') {
    const half = (ring.len ?? r * 8) / 2
    pieces.push({ id: ring.up, outline: halfOutline(r * 2, half, [r, r, 0, 0], { x: 0, y: -1 }), anchor: { x: 0, y: -half * 0.6 } })
    pieces.push({ id: ring.down, outline: halfOutline(r * 2, half, [0, 0, r, r], { x: 0, y: 1 }), anchor: { x: 0, y: half * 0.6 } })
  } else if (kind === 'wheel') {
    const half = (ring.len ?? r * 4) / 2
    pieces.push({ id: ring.up, outline: halfOutline(half, r * 2, [0, 1.6, 1.6, 0], { x: 1, y: 0 }), anchor: { x: half * 0.55, y: 0 } })
    pieces.push({ id: ring.down, outline: halfOutline(half, r * 2, [1.6, 0, 0, 1.6], { x: -1, y: 0 }), anchor: { x: -half * 0.55, y: 0 } })
  } else if (kind === 'ring') {
    // A touch ring: the upper half turns up, the lower one down.
    pieces.push({ id: ring.up, outline: sectorOutline(r * RING_INNER, r, 180, 360), anchor: { x: 0, y: -r * 0.78 } })
    pieces.push({ id: ring.down, outline: sectorOutline(r * RING_INNER, r, 0, 180), anchor: { x: 0, y: r * 0.78 } })
  } else {
    // A dial: the right half turns clockwise, the left half back.
    const inner = ring.button ? r * (DIAL_BUTTON + 0.05) : 0.01
    pieces.push({ id: ring.up, outline: sectorOutline(inner, r, -90, 90), anchor: { x: r * 0.7, y: 0 } })
    pieces.push({ id: ring.down, outline: sectorOutline(inner, r, 90, 270), anchor: { x: -r * 0.7, y: 0 } })
  }
  if (ring.button) pieces.push({ id: ring.button, outline: circleOutline(r * (kind === 'dial' ? DIAL_BUTTON : RING_BUTTON)), anchor: { x: 0, y: 0 }, button: true })
  return pieces
}

export type ControlShape = { id: string; x: number; y: number; outline: Outline; anchor: { x: number; y: number }; part: 'key' | 'ring' | 'button'; edge?: boolean }

/** Every control of a tablet as it lies in the top view. */
export const controlShapes = (model: TabletModel): ControlShape[] => [
  ...model.keys.map((key): ControlShape => ({ id: key.id, x: key.x, y: key.y, outline: keyOutline(key), anchor: { x: key.x, y: key.y }, part: 'key', ...(key.edge ? { edge: true } : {}) })),
  ...model.rings.flatMap((ring) => ringPieces(ring).map((piece): ControlShape => ({
    id: piece.id, x: ring.x, y: ring.y, outline: piece.outline, anchor: { x: ring.x + piece.anchor.x, y: ring.y + piece.anchor.y }, part: piece.button ? 'button' : 'ring',
  }))),
]

/** SVG path of an outline placed at a point. */
export const outlinePath = (outline: Outline, x = 0, y = 0): string => `M${outline(0).map((p) => `${(p.x + x).toFixed(2)},${(p.y + y).toFixed(2)}`).join('L')}Z`

export const insideOutline = (outline: Outline) => {
  const points = outline(0)
  return (x: number, y: number): boolean => {
    let inside = false
    for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
      const a = points[i]; const b = points[j]
      if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside
    }
    return inside
  }
}

// ---- Meshes ---------------------------------------------------------------------------------------------------

/**
 * One step of a side profile: how far inside the outline, how high, and the height used for shading when it differs. A
 * shallow hollow of a tenth of a millimetre would not show at this size, so its slope is shaded steeper than it is.
 */
export type ProfileStep = readonly [inset: number, y: number, shadedY?: number]

/** Outward and upward part of the normal at every step of a profile; a repeated step keeps an edge sharp. */
const profileNormals = (profile: readonly ProfileStep[]) => {
  const slope = (i: number): [number, number] | null => {
    if (i < 0 || i >= profile.length - 1) return null
    const inwards = profile[i + 1][0] - profile[i][0]
    const up = (profile[i + 1][2] ?? profile[i + 1][1]) - (profile[i][2] ?? profile[i][1])
    const length = Math.hypot(inwards, up)
    return length < 1e-6 ? null : [up / length, inwards / length]
  }
  return profile.map((_, i): [number, number] => {
    const a = slope(i - 1); const b = slope(i)
    const out = (a?.[0] ?? 0) + (b?.[0] ?? 0); const up = (a?.[1] ?? 0) + (b?.[1] ?? 0)
    const length = Math.hypot(out, up) || 1
    return [out / length, up / length]
  })
}

const emptyGeometry = (): Geometry => ({ positions: [], normals: [], indices: [] })

/**
 * Raises an outline to a solid. The profile runs from the bottom edge to the top face, which is closed; `floor` closes
 * the underside too. `bowl` curves the top face around its middle: hollow below zero, domed above.
 */
export const extrude = (outline: Outline, profile: readonly ProfileStep[], { floor = false, bowl = 0 }: { floor?: boolean; bowl?: number } = {}): Geometry => {
  const geometry = emptyGeometry()
  const normals = profileNormals(profile)
  let count = 0
  profile.forEach(([inset, y], step) => {
    const points = outline(inset)
    count = points.length
    const [out, up] = normals[step]
    for (const p of points) {
      geometry.positions.push(p.x, y, p.y)
      geometry.normals.push(p.nx * out, up, p.ny * out)
    }
  })
  for (let step = 0; step < profile.length - 1; step += 1) {
    for (let i = 0; i < count; i += 1) {
      const next = (i + 1) % count
      const a = step * count + i; const b = step * count + next; const c = a + count; const d = b + count
      geometry.indices.push(a, c, b, b, c, d)
    }
  }
  const cap = ([inset, y]: ProfileStep, up: 1 | -1) => {
    const base = geometry.positions.length / 3
    for (const p of outline(inset)) { geometry.positions.push(p.x, y, p.y); geometry.normals.push(0, up, 0) }
    // Rungs of a ladder between the two sides: fits a rectangle, a circle and a piece of a ring alike.
    for (let i = 0; i < Math.floor(count / 2) - 1 + (count % 2); i += 1) {
      const a = base + i; const b = a + 1; const c = base + count - 1 - i; const d = c - 1
      if (up > 0) geometry.indices.push(a, c, b, b, c, d)
      else geometry.indices.push(a, b, c, b, d, c)
    }
  }
  if (bowl) {
    const [inset, y] = profile[profile.length - 1]
    const edge = outline(inset)
    const wide = Math.max(...edge.map((p) => Math.abs(p.x))); const high = Math.max(...edge.map((p) => Math.abs(p.y)))
    const base = geometry.positions.length / 3
    const shares = [1, 0.55, 0]
    for (const share of shares) {
      for (const p of edge) {
        const lean = [(p.x / wide) * share * bowl, (p.y / high) * share * bowl]
        const length = Math.hypot(lean[0], 1, lean[1])
        geometry.positions.push(p.x * share, y + (1 - share * share) * 0.2 * Math.sign(bowl), p.y * share)
        geometry.normals.push(lean[0] / length, 1 / length, lean[1] / length)
      }
    }
    for (let step = 0; step < shares.length - 1; step += 1) {
      for (let i = 0; i < count; i += 1) {
        const a = base + step * count + i; const b = base + step * count + ((i + 1) % count); const c = a + count; const d = b + count
        geometry.indices.push(a, c, b)
        if (step < shares.length - 2) geometry.indices.push(b, c, d)
      }
    }
  } else cap(profile[profile.length - 1], 1)
  if (floor) cap(profile[0], -1)
  return geometry
}

/** Surface of revolution around the y axis; the profile gives [radius, y, shaded y] from the outside at the bottom inwards. `knurl` cuts that many notches into the rim. */
export const revolve = (profile: readonly ProfileStep[], segments = 40, from = 0, to = Math.PI * 2, knurl = 0): Geometry => {
  const geometry = emptyGeometry()
  const normals = profileNormals(profile.map(([radius, y, shaded]) => [-radius, y, shaded] as const))
  const count = profile.length
  const rim = Math.max(...profile.map(([radius]) => radius))
  for (let s = 0; s <= segments; s += 1) {
    const angle = from + ((to - from) * s) / segments
    const cos = Math.cos(angle); const sin = Math.sin(angle)
    // Two steps a notch, both on its flanks, are enough to catch the light.
    const notch = knurl ? Math.cos(angle * knurl + Math.PI / 4) * 1.4 : 0
    const lean = knurl ? Math.sin(angle * knurl + Math.PI / 4) : 0
    profile.forEach(([radius, y], i) => {
      const cut = radius > rim * 0.93 ? 1 : 0
      const r = radius * (1 - 0.016 * cut * (1 - notch))
      const [out, up] = normals[i]
      const nx = (cos - sin * lean * cut) * out; const nz = (sin + cos * lean * cut) * out
      const length = Math.hypot(nx, up, nz) || 1
      geometry.positions.push(r * cos, y, r * sin)
      geometry.normals.push(nx / length, up / length, nz / length)
    })
  }
  for (let s = 0; s < segments; s += 1) {
    for (let i = 0; i < count - 1; i += 1) {
      const a = s * count + i; const b = a + count; const c = a + 1; const d = b + 1
      geometry.indices.push(a, c, b, b, c, d)
    }
  }
  return geometry
}

/** Several meshes in one, each moved to its place: one draw call for all the small parts of the same colour. */
export const mergeAt = (items: ReadonlyArray<{ geometry: Geometry; x: number; y?: number; z: number }>): Geometry => {
  const merged = emptyGeometry()
  for (const { geometry, x, y = 0, z } of items) {
    const base = merged.positions.length / 3
    for (let i = 0; i < geometry.positions.length; i += 3) merged.positions.push(geometry.positions[i] + x, geometry.positions[i + 1] + y, geometry.positions[i + 2] + z)
    for (const value of geometry.normals) merged.normals.push(value)
    for (const index of geometry.indices) merged.indices.push(base + index)
  }
  return merged
}

/** A flat rectangle that faces up. */
export const flatRect = (halfW: number, halfH: number): Geometry => ({
  positions: [-halfW, 0, -halfH, halfW, 0, -halfH, halfW, 0, halfH, -halfW, 0, halfH],
  normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
  indices: [0, 2, 1, 0, 3, 2],
})
