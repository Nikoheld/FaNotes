/**
 * Builds the 3D scene of a tablet and its pen from the catalogue's layout data (lib/tabletCatalog.ts).
 * World units are millimetres, y is up, the tablet's top view maps x to x and its y (down) to z.
 */
import type { PenModel, TabletModel } from './tabletCatalog'
import {
  lathe, mat4Identity, mat4Multiply, mat4RotateX, mat4RotateY, mat4Scale, mat4Translate, ringBand, roundKey, roundedBox, unitPlane,
  type Mat4, type ScenePart, type Vec3,
} from './tabletGL'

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

const lighten = (color: Vec3, amount: number): Vec3 => [
  Math.min(1, color[0] + (1 - color[0]) * amount), Math.min(1, color[1] + (1 - color[1]) * amount), Math.min(1, color[2] + (1 - color[2]) * amount),
]

const darken = (color: Vec3, amount: number): Vec3 => [color[0] * (1 - amount), color[1] * (1 - amount), color[2] * (1 - amount)]

const at = (x: number, y: number, z: number, ...more: Mat4[]): Mat4 => more.reduce((acc, m) => mat4Multiply(acc, m), mat4Translate(x, y, z))

export const buildTabletScene = (model: TabletModel, pen: PenModel): TabletScene => {
  const parts: ScenePart[] = []
  const anchors: Record<string, Vec3> = {}
  const bodyColor = hexToRgb(model.color)
  const { w, h, depth, radius: cornerRadius } = model.body
  const r = Math.max(1, Math.min(cornerRadius, depth / 2 - 0.2))
  const hasBody = model.kind !== 'pen-only'

  if (hasBody) {
    parts.push({ id: 'shadow', geometry: unitPlane(), transform: at(0, 0.05, 6, mat4Scale(w * 0.62, 1, h * 0.62)), color: [0, 0, 0], shadow: true, opacity: 0.38 })
    parts.push({ id: 'body', geometry: roundedBox(w, depth, h, r, 4), transform: mat4Translate(0, depth / 2, 0), color: bodyColor, shine: 60, spec: 0.35 })
  }

  // Active area: a matte pad surface, or the glossy glass of a display.
  if (hasBody && model.area.w > 0) {
    const glass = model.kind === 'display' || model.kind === 'slate'
    const area: Vec3 = glass ? [0.045, 0.06, 0.1] : darken(bodyColor, 0.28)
    parts.push({
      id: 'area', geometry: roundedBox(model.area.w, 0.7, model.area.h, 0.3, 1),
      transform: mat4Translate(model.area.x, depth + (glass ? 0.2 : 0.05), model.area.y),
      color: area, shine: glass ? 180 : 12, spec: glass ? 0.9 : 0.06,
      emissive: glass ? [0.01, 0.025, 0.05] : undefined,
    })
    // Corner marks of the active area on pads, so the size reads at a glance.
    if (!glass) {
      const marks: Array<[number, number]> = [[-1, -1], [1, -1], [1, 1], [-1, 1]]
      for (const [mx, mz] of marks) {
        parts.push({
          id: `mark-${mx}-${mz}`, geometry: roundedBox(6, 0.3, 1.2, 0.2, 1),
          transform: mat4Translate(model.area.x + mx * (model.area.w / 2 - 4), depth + 0.55, model.area.y + mz * (model.area.h / 2 - 1.5)),
          color: lighten(bodyColor, 0.5), shine: 8, spec: 0.05,
        })
      }
    }
  }

  const keyColor = lighten(bodyColor, 0.55)
  for (const key of model.keys) {
    const id = `${PART_PREFIX}${key.id}`
    const top = depth + 1.6
    const place = mat4Translate(key.x, depth, key.y)
    if (key.shape === 'round') {
      parts.push({ id, geometry: roundKey(key.w / 2, 1.8), transform: place, color: keyColor, shine: 50, spec: 0.5, pick: { center: [0, 0.9, 0], half: [key.w / 2, 1, key.w / 2] } })
    } else {
      parts.push({ id, geometry: roundedBox(key.w, 1.8, key.h, 0.8, 2), transform: mat4Translate(key.x, depth + 0.9, key.y), color: keyColor, shine: 50, spec: 0.5, pick: { half: [key.w / 2, 0.9, key.h / 2] } })
    }
    anchors[key.id] = [key.x, top, key.y]
  }

  for (const ring of model.rings) {
    const accent = lighten(bodyColor, 0.4)
    const gap = 0.045
    if (ring.kind === 'ring') {
      // A touch ring: two halves, the upper one turns up, the lower one down.
      const upId = `${PART_PREFIX}${ring.up}`
      const downId = `${PART_PREFIX}${ring.down}`
      const place = mat4Translate(ring.x, depth, ring.y)
      parts.push({ id: upId, geometry: ringBand(ring.r, ring.r * 0.56, 1.6, Math.PI + gap, Math.PI * 2 - gap), transform: place, color: accent, shine: 40, spec: 0.4, pick: { center: [0, 0.8, -ring.r / 2], half: [ring.r, 1, ring.r / 2] } })
      parts.push({ id: downId, geometry: ringBand(ring.r, ring.r * 0.56, 1.6, gap, Math.PI - gap), transform: place, color: accent, shine: 40, spec: 0.4, pick: { center: [0, 0.8, ring.r / 2], half: [ring.r, 1, ring.r / 2] } })
      anchors[ring.up] = [ring.x, depth + 1.6, ring.y - ring.r * 0.78]
      anchors[ring.down] = [ring.x, depth + 1.6, ring.y + ring.r * 0.78]
      if (ring.button) {
        parts.push({ id: `${PART_PREFIX}${ring.button}`, geometry: roundKey(ring.r * 0.4, 1.8), transform: place, color: lighten(bodyColor, 0.65), shine: 50, spec: 0.5, pick: { center: [0, 0.9, 0], half: [ring.r * 0.4, 1, ring.r * 0.4] } })
        anchors[ring.button] = [ring.x, depth + 1.8, ring.y]
      }
    } else {
      // A dial or wheel: a knurled knob; the right half turns clockwise, the left half counter-clockwise.
      const place = mat4Translate(ring.x, depth, ring.y)
      const height = ring.kind === 'dial' ? 4.5 : 3
      const profile: Array<[number, number]> = [[ring.r, 0], [ring.r, height - 0.8], [ring.r - 0.8, height], [0, height]]
      parts.push({ id: `${PART_PREFIX}${ring.up}`, geometry: lathe(profile, 28, -Math.PI / 2 + gap, Math.PI / 2 - gap), transform: place, color: accent, shine: 70, spec: 0.55, pick: { center: [ring.r / 2, height / 2, 0], half: [ring.r / 2, height / 2 + 0.2, ring.r] } })
      parts.push({ id: `${PART_PREFIX}${ring.down}`, geometry: lathe(profile, 28, Math.PI / 2 + gap, (Math.PI * 3) / 2 - gap), transform: place, color: darken(accent, 0.1), shine: 70, spec: 0.55, pick: { center: [-ring.r / 2, height / 2, 0], half: [ring.r / 2, height / 2 + 0.2, ring.r] } })
      anchors[ring.up] = [ring.x + ring.r * 0.55, depth + height, ring.y]
      anchors[ring.down] = [ring.x - ring.r * 0.55, depth + height, ring.y]
      if (ring.button) {
        parts.push({ id: `${PART_PREFIX}${ring.button}`, geometry: roundKey(ring.r * 0.36, 1.2), transform: mat4Translate(ring.x, depth + height, ring.y), color: lighten(bodyColor, 0.7), shine: 50, spec: 0.5, pick: { center: [0, 0.6, 0], half: [ring.r * 0.36, 0.8, ring.r * 0.36] } })
        anchors[ring.button] = [ring.x, depth + height + 1.2, ring.y]
      }
    }
  }

  // The pen lies on the desk to the right of the tablet, tip towards the viewer, its buttons facing up.
  const penRadius = 4.6
  const length = pen.length
  const penColor = hexToRgb(pen.color)
  const light = pen.color.toLowerCase() === '#f1f2f4' || pen.color.toLowerCase() === '#c9ccd2'
  const tailLength = pen.eraserEnd ? 14 : 4
  const profile: Array<[number, number]> = [
    [0.15, 0], [0.7, 1.2], [1.6, 7], [2.8, 12], [penRadius * 0.94, 20], [penRadius, 28],
    [penRadius, length - tailLength], [penRadius * 0.97, length - tailLength], [penRadius * 0.9, length - 0.8], [0, length],
  ]
  const S = 1.55 // the pen is drawn larger than life so its buttons can be hit
  const baseX = hasBody ? w / 2 + 30 + penRadius * S * 2.5 : 0
  const yaw = -0.32
  const penTransform = at(baseX, penRadius * S, 6, mat4RotateY(yaw), mat4Scale(S, S, S), mat4RotateX(-Math.PI / 2), mat4Translate(0, -length / 2, 0))
  const penBody = lathe(profile, 28)
  parts.push({ id: 'pen-shadow', geometry: unitPlane(), transform: at(baseX, 0.05, 8, mat4RotateY(yaw), mat4Scale(penRadius * S * 3.2, 1, length * S * 0.62)), color: [0, 0, 0], shadow: true, opacity: 0.4 })
  parts.push({ id: 'pen-body', geometry: penBody, transform: penTransform, color: penColor, shine: 90, spec: 0.7 })
  // Nib: a pale cone at the tip.
  parts.push({ id: 'pen-nib', geometry: lathe([[0, 0], [0.15, 0], [0.7, 1.2], [1.1, 3.2], [0, 3.2]], 16), transform: penTransform, color: [0.82, 0.84, 0.88], shine: 60, spec: 0.4, emissive: [0.03, 0.03, 0.03] })
  // Grip ring, a quiet detail.
  parts.push({ id: 'pen-grip', geometry: lathe([[penRadius * 0.98, 24], [penRadius * 1.04, 24], [penRadius * 1.04, 44], [penRadius * 0.98, 44]], 28), transform: penTransform, color: darken(penColor, 0.25).map((c) => c + 0.05) as Vec3, shine: 20, spec: 0.15 })
  const penWorld = (along: number, lift = (penRadius + 1.4) * S): Vec3 => {
    // Position of a point along the pen's axis (0 = tip), lifted above the barrel, in world space.
    const local = mat4Multiply(penTransform, mat4Translate(0, along, 0))
    const y = lift
    const origin: Vec3 = [local[12], y, local[14]]
    return origin
  }
  const buttonFrame = (along: number, extra: Mat4 = mat4Identity()) => mat4Multiply(penTransform, mat4Multiply(mat4Translate(0, along, penRadius + 0.2), extra))
  for (const button of pen.buttons) {
    const alongPen = button.at * length
    parts.push({
      id: `${PART_PREFIX}${button.control}`, geometry: roundedBox(2.6, 10, 1.8, 0.8, 2), transform: buttonFrame(alongPen),
      color: light ? [0.35, 0.37, 0.42] : lighten(penColor, 0.62), shine: 60, spec: 0.6, pick: { half: [2.4, 6.5, 2.2] },
    })
    anchors[button.control] = penWorld(alongPen)
  }
  if (pen.eraserEnd) {
    parts.push({
      id: `${PART_PREFIX}pen-eraser`, geometry: lathe([[penRadius * 0.9, 0], [penRadius * 0.92, 12], [penRadius * 0.84, 13.2], [0, 13.2]], 24),
      transform: mat4Multiply(penTransform, mat4Translate(0, length - 13.2, 0)), color: light ? [0.3, 0.32, 0.36] : lighten(penColor, 0.5), shine: 40, spec: 0.4,
      pick: { center: [0, 6.6, 0], half: [penRadius, 7, penRadius] },
    })
    anchors['pen-eraser'] = penWorld(length - 5, (penRadius + 0.5) * S)
  }

  const minX = hasBody ? -w / 2 : -penRadius
  const maxX = baseX + 60
  const center: Vec3 = [(minX + maxX) / 2, 0, 6]
  const radius = Math.max((maxX - minX) / 2, (hasBody ? h / 2 : 0), (length * S) / 2 * 0.9)
  return { parts, anchors, center, radius }
}
