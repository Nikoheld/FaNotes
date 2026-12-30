/**
 * Tablet and pen catalogue: sizes, key layouts and looks. The 3D configurator builds its model from this data (no
 * assets), and the 2D fallback draws the same layout. Everything is in millimetres in the top view: x right, y down,
 * origin at the centre of the body. Sizes come from the makers' data sheets, key places are measured on their product
 * pictures; the sources and what is only estimated are in docs/TABLET_MODELS.md.
 *
 * Control ids are the keys of saved bindings: never renumber or drop one that a model has had. A model that gains keys
 * gets new numbers; a binding of a key a model no longer shows stays listed in the dialog and keeps working.
 */

export type TabletKind = 'pad' | 'display' | 'slate'

/** One radius, or top left, top right, bottom right, bottom left. */
export type Corner = number | readonly [number, number, number, number]

export type TabletKey = {
  /** `express-N`, `ring-button` or the like; also the key of the binding. */
  id: string
  label: string
  x: number
  y: number
  w: number
  h: number
  shape?: 'round' | 'rect' | 'arc'
  corner?: Corner
  /** Segment of a ring of keys: centre, radii and angles (degrees, 0 = right, 90 = down). */
  arc?: { x: number; y: number; r0: number; r1: number; from: number; to: number }
  /** The pressed face: hollow (the usual), domed or flat. */
  face?: 'hollow' | 'domed' | 'flat'
  /** The raised mark that lets a finger find the key. */
  mark?: 'dot' | 'bar'
  /** The key sits on the side edge of the body instead of its top. */
  edge?: boolean
  color?: string
}

export type TabletRing = {
  kind: 'ring' | 'dial' | 'wheel' | 'strip'
  x: number
  y: number
  /** Radius; for a strip or a wheel half of its narrow side. */
  r: number
  /** Long side of a strip (down) or a wheel (across). */
  len?: number
  /** Control ids for the rotation, and the push-button in the middle when there is one. */
  up: string
  down: string
  button?: string
  /** Colour of the rim around it and of the part that turns, when they differ from the body. */
  rim?: string
  color?: string
}

export type Finish = 'matte' | 'glass' | 'metal' | 'groove'

/** A surface set into or onto the top: the glass, a metal strip, the tray of a key block, a seam. */
export type TabletPlate = { x: number; y: number; w: number; h: number; r: Corner; color: string; finish?: Finish }

export type TabletLook = {
  /** Radius of the upper edge. */
  edge?: number
  /** Colour of the sides and the back, when it differs from the top. */
  back?: string
  plates?: TabletPlate[]
  marks?: 'corners' | 'dots' | 'points' | 'none'
  /** How the device stands when it is not flat: tilt in degrees and what holds it up. */
  stand?: { tilt: number; kind: 'legs' | 'bar' | 'kickstand' }
  /** A convertible folded to a tablet: the keyboard half lies under the screen. */
  folded?: boolean
  /** Fabric loop or clip for the pen: the side it is on, its place along that side and its length. */
  loop?: { side: 'top' | 'right'; at: number; size: number; out: number }
  lights?: Array<{ x: number; y: number; w: number; h: number; color: string }>
}

export type TabletModel = {
  id: string
  brand: string
  name: string
  kind: TabletKind
  body: { w: number; h: number; depth: number; radius: number }
  /** Active area; offsets are from the body centre. */
  area: { w: number; h: number; x: number; y: number }
  keys: TabletKey[]
  rings: TabletRing[]
  /** Pen model that ships with it. */
  pen: string
  /** Body colour (the dialog tints it with the theme). */
  color: string
  /** Names the system reports, most specific first. */
  match: RegExp[]
  look: TabletLook
  /** Entry this device was shown as before it got its own; the bindings saved there apply until this one has its own. */
  splitFrom?: string
}

export type PenButton = { control: string; label: string; /** Position along the barrel, 0 = tip, 1 = tail. */ at: number; /** Length in mm. */ size?: number }

export type PenLook = {
  /** Outline from the end of the nib to the tail: [mm from the tip, radius in mm]. */
  shape: ReadonlyArray<readonly [number, number]>
  /** End of the cone at the tip, and where the grip meets the upper barrel. */
  cone: number
  seam?: number
  /** Ring between cone and grip. */
  ring?: string
  tail?: string
  tailFinish?: Finish
  /** Frame around the side buttons. */
  slot?: { from: number; to: number; color: string }
  /** Clip or flat strip on the upper barrel. */
  clip?: { from: number; to: number; color: string }
  /** Height divided by width of the barrel; 1 is round. */
  flat?: number
  nib?: string
}

export type PenModel = {
  id: string
  brand: string
  name: string
  buttons: PenButton[]
  /** Eraser end: the pen's tail acts as an eraser (reports button 5). */
  eraserEnd: boolean
  length: number
  color: string
  match: RegExp[]
  look: PenLook
}

const BARREL = { control: 'pen-barrel', label: 'Seitliche Taste unten' }
const UPPER = { control: 'pen-upper', label: 'Seitliche Taste oben' }

/** The usual drawing pen: a cone, a swell where the fingers rest, a waist and a tapering barrel. */
const drawingPen = (length: number, swell: number, waist: number, tail: number, cone = 17): PenLook['shape'] => [
  [2.6, 1.1], [cone * 0.55, swell * 0.55], [cone, swell * 0.88], [cone + 5, swell], [cone + 11, swell * 0.97], [length * 0.3, waist * 1.04], [length * 0.42, waist], [length * 0.62, waist * 0.98], [length * 0.85, (waist + tail) / 2], [length, tail],
]

/** A plain stick with a pointed tip. */
const stickPen = (length: number, radius: number, cone = 14): PenLook['shape'] => [
  [2.4, 0.9], [cone * 0.6, radius * 0.66], [cone, radius * 0.94], [cone + 4, radius], [length * 0.5, radius], [length, radius],
]

export const PEN_MODELS: readonly PenModel[] = [
  { id: 'wacom-pro-pen-2', brand: 'Wacom', name: 'Pro Pen 2', buttons: [{ ...BARREL, at: 0.232, size: 9.5 }, { ...UPPER, at: 0.312, size: 15 }], eraserEnd: true, length: 157, color: '#23262d', match: [/pro ?pen ?2/i],
    look: { shape: drawingPen(157, 7.5, 6.1, 4.2), cone: 16.5, ring: '#c9ccd1', seam: 93, tail: '#2b2f37', slot: { from: 30, to: 68, color: '#aeb2b8' } } },
  { id: 'wacom-pro-pen-3', brand: 'Wacom', name: 'Pro Pen 3', buttons: [{ ...BARREL, at: 0.215, size: 9 }, { ...UPPER, at: 0.28, size: 9 }, { control: 'tablet-1', label: 'Dritte Taste (Button 3)', at: 0.345, size: 9 }], eraserEnd: false, length: 160, color: '#1f2126', match: [/pro ?pen ?3/i],
    look: { shape: [[2.4, 0.9], [9, 3.4], [15, 5.7], [21, 6.3], [40, 5.9], [80, 6], [84, 6], [84.5, 4.2], [160, 4.2]], cone: 13, seam: 84.5, tail: '#17181c', slot: { from: 28.5, to: 61, color: '#15161a' } } },
  { id: 'wacom-pro-pen-slim', brand: 'Wacom', name: 'Pro Pen slim', buttons: [{ ...BARREL, at: 0.25, size: 10 }, { ...UPPER, at: 0.33, size: 13 }], eraserEnd: false, length: 154, color: '#2c3038', match: [/pro ?pen ?slim/i],
    look: { shape: drawingPen(154, 5.3, 4.9, 4), cone: 15, ring: '#c9ccd1', seam: 92, tail: '#343842', slot: { from: 31, to: 64, color: '#aeb2b8' } } },
  { id: 'wacom-pen', brand: 'Wacom', name: 'Wacom Pen (Intuos, One)', buttons: [{ ...BARREL, at: 0.27, size: 14 }, { ...UPPER, at: 0.4, size: 23 }], eraserEnd: false, length: 148, color: '#2a2a2c', match: [/wacom.*\bpen\b/i],
    look: { shape: drawingPen(148, 6.3, 5.5, 5.4, 14), cone: 13, seam: 96, tail: '#38383b', slot: { from: 32, to: 72, color: '#1d1d1f' } } },
  { id: 'xp-pen-x3', brand: 'XP-Pen', name: 'X3 Smart-Chip Stift', buttons: [{ ...BARREL, at: 0.275, size: 12 }, { ...UPPER, at: 0.36, size: 12 }], eraserEnd: true, length: 162, color: '#1d1e21', match: [/\bx3\b/i, /xp-?pen/i],
    look: { shape: drawingPen(162, 7.3, 5.8, 5.4, 20), cone: 19, ring: '#7f858b', seam: 105, tail: '#474d53', tailFinish: 'metal', slot: { from: 37, to: 66, color: '#9aa0a5' }, clip: { from: 110, to: 150, color: '#8d9398' } } },
  { id: 'huion-pw517', brand: 'Huion', name: 'PW517', buttons: [{ ...BARREL, at: 0.27, size: 11 }, { ...UPPER, at: 0.36, size: 11 }], eraserEnd: false, length: 156, color: '#202226', match: [/pw ?5\d\d/i, /huion/i],
    look: { shape: drawingPen(156, 6.9, 5.8, 4.4, 18), cone: 17, seam: 88, tail: '#2a2c31', slot: { from: 35, to: 63, color: '#121316' } } },
  { id: 'gaomon-pen', brand: 'Gaomon', name: 'Gaomon-Stift (AP50 / PH50)', buttons: [{ ...BARREL, at: 0.3, size: 13 }, { ...UPPER, at: 0.4, size: 13 }], eraserEnd: false, length: 158, color: '#1c1d20', match: [/gaomon/i],
    look: { shape: drawingPen(158, 6.6, 6.1, 5), cone: 14, seam: 86, tail: '#4a4c51', slot: { from: 39, to: 71, color: '#111214' } } },
  { id: 'surface-pen', brand: 'Microsoft', name: 'Surface Pen / Slim Pen', buttons: [{ control: 'pen-barrel', label: 'Seitliche Taste (Rechtsklick)', at: 0.3, size: 13 }], eraserEnd: true, length: 136.8, color: '#25272b', match: [/surface/i],
    look: { shape: [[2, 0.9], [8, 3.2], [16, 5.2], [22, 5.65], [70, 5.65], [136.8, 5.65]], cone: 9, flat: 0.56 } },
  { id: 'lenovo-active-pen', brand: 'Lenovo', name: 'Active Pen / Precision Pen', buttons: [{ control: 'pen-barrel', label: 'Seitliche Taste', at: 0.27, size: 13 }], eraserEnd: true, length: 150, color: '#3a3c42', match: [/lenovo|precision pen|active pen/i],
    look: { shape: stickPen(150, 4.8), cone: 10, seam: 128, tail: '#2c2e33', nib: '#1a1b1e' } },
  { id: 'dell-active-pen', brand: 'Dell', name: 'Premium Active Pen', buttons: [{ ...BARREL, at: 0.25, size: 12 }, { ...UPPER, at: 0.34, size: 12 }], eraserEnd: true, length: 155, color: '#26282d', match: [/dell/i],
    look: { shape: stickPen(155, 4.9), cone: 11, seam: 140, tail: '#1c1d21', clip: { from: 112, to: 147, color: '#3a3d43' }, nib: '#1a1b1e' } },
  { id: 's-pen', brand: 'Samsung', name: 'S Pen (Windows)', buttons: [{ control: 'pen-barrel', label: 'Seitliche Taste', at: 0.33, size: 15 }], eraserEnd: false, length: 140, color: '#1e2024', match: [/s ?pen|samsung|galaxy/i],
    look: { shape: stickPen(140, 4.4, 17), cone: 9, flat: 0.86, nib: '#d8d9dc' } },
  { id: 'generic-stylus', brand: 'Allgemein', name: 'Stift ohne Tasten (Apple-Stil)', buttons: [], eraserEnd: false, length: 166, color: '#f1f2f4', match: [/apple|pencil|stylus/i],
    look: { shape: [[0.3, 0.5], [6, 1.7], [13, 3], [20, 4.1], [24, 4.45], [166, 4.45]], cone: 21, nib: '#f1f2f4' } },
  { id: 'generic-pen', brand: 'Allgemein', name: 'Beliebiger Stift (2 Tasten + Radierer)', buttons: [{ ...BARREL, at: 0.27, size: 11 }, { ...UPPER, at: 0.36, size: 11 }], eraserEnd: true, length: 154, color: '#2b2e35', match: [],
    look: { shape: drawingPen(154, 6.8, 5.8, 4.8), cone: 16.5, seam: 90, tail: '#363a42', slot: { from: 34, to: 62, color: '#17191d' } } },
]

type KeyBuild = Partial<Omit<TabletKey, 'label'>> & { x: number; y: number; /** Number of the key when it is not the next one. */ n?: number }

const keysOf = (items: KeyBuild[], start = 1): TabletKey[] => items.map((item, index) => {
  const { n, id, ...rest } = item
  const number = n ?? start + index
  return { w: 11, h: 7, shape: 'rect', ...rest, id: id ?? `express-${number}`, label: id ?? `ExpressKey ${number}` }
})

type KeyStyle = Partial<Pick<TabletKey, 'shape' | 'corner' | 'face' | 'edge' | 'color'>>

/** Keys at the given y positions, one below the other. `marks` puts a raised dot (.) or bar (-) on some of them. */
const column = (x: number, ys: number[], w: number, h: number, style: KeyStyle = {}, marks = ''): KeyBuild[] => (
  ys.map((y, i) => ({ x, y, w, h, ...style, ...(marks[i] === '.' ? { mark: 'dot' as const } : marks[i] === '-' ? { mark: 'bar' as const } : {}) }))
)

/** A block of keys with only hairlines between them: the block is rounded, not each key. */
const block = (x: number, ys: number[], w: number, h: number, radius: number, marks = '', style: KeyStyle = {}): KeyBuild[] => (
  column(x, ys, w, h, style, marks).map((key, i) => ({ ...key, corner: [i === 0 ? radius : 0.4, i === 0 ? radius : 0.4, i === ys.length - 1 ? radius : 0.4, i === ys.length - 1 ? radius : 0.4] as const }))
)

const body = (w: number, h: number, depth: number, radius = 8) => ({ w, h, depth, radius })

type RingOptions = Partial<Pick<TabletRing, 'kind' | 'len' | 'rim' | 'color'>> & { button?: boolean; second?: boolean }

const ring = (x: number, y: number, r: number, { kind = 'ring', button = true, second = false, ...rest }: RingOptions = {}): TabletRing => {
  const id = second ? 'ring2' : 'ring'
  return { kind, x, y, r, up: `${id}-up`, down: `${id}-down`, ...(button ? { button: `${id}-button` } : {}), ...rest }
}

/** The four keys around a fifth one of the Intuos Pro (2025): top, left, right, bottom, middle. */
const padOfFive = (x: number, y: number): KeyBuild[] => [
  ...([270, 180, 0, 90] as const).map((angle): KeyBuild => {
    const [dx, dy] = [Math.round(Math.cos((angle * Math.PI) / 180)), Math.round(Math.sin((angle * Math.PI) / 180))]
    return { x: x + dx * 9.7, y: y + dy * 9.7, w: dx ? 6.6 : 18, h: dx ? 18 : 6.6, shape: 'arc', arc: { x, y, r0: 6.4, r1: 13, from: angle - 43, to: angle + 43 } }
  }),
  { x, y, w: 10.8, h: 10.8, shape: 'round' },
]

const remoteArc = (from: number, to: number): KeyBuild => {
  const [x, y, r0, r1] = [0, -38.9, 17.2, 24.6]
  const middle = (((from + to) / 2) * Math.PI) / 180
  return { x: x + Math.cos(middle) * ((r0 + r1) / 2), y: y + Math.sin(middle) * ((r0 + r1) / 2), w: 13, h: 13, shape: 'arc', arc: { x, y, r0, r1, from, to } }
}

const WACOM_BLACK = '#23252b'
const DISPLAY_BLACK = '#292a2e'
const GLASS = '#0d0e11'

/** The tablet used when nothing matches, and for any tablet whose keys a user wants to learn by hand. */
export const GENERIC_TABLET_ID = 'generic'

type Size = [w: number, h: number, depth: number, radius: number]
type Area = [w: number, h: number, x?: number, y?: number]
type Rest = { keys?: TabletKey[]; rings?: TabletRing[]; color?: string; look?: TabletLook; splitFrom?: string }

const model = (kind: TabletKind, defaults: { color: string; look: TabletLook }) => (
  id: string, brand: string, name: string, size: Size, [areaW, areaH, areaX = 0, areaY = 0]: Area, pen: string, match: RegExp[], rest: Rest = {},
): TabletModel => ({
  id, brand, name, kind, body: body(...size), area: { w: areaW, h: areaH, x: areaX, y: areaY }, keys: rest.keys ?? [], rings: rest.rings ?? [], pen, match,
  color: rest.color ?? defaults.color, look: { ...defaults.look, ...rest.look }, ...(rest.splitFrom ? { splitFrom: rest.splitFrom } : {}),
})

const pad = model('pad', { color: WACOM_BLACK, look: { marks: 'corners', edge: 2.4 } })
const display = model('display', { color: DISPLAY_BLACK, look: { edge: 2.2 } })
const slate = model('slate', { color: '#a9acb1', look: { edge: 1.4 } })

/** Glass over the whole front, with a thin rim of the body around it. */
const fullGlass = ([w, h, , radius]: Size, rim = 2.2): TabletPlate => ({ x: 0, y: 0, w: w - rim * 2, h: h - rim * 2, r: Math.max(1, radius - rim), color: GLASS, finish: 'glass' })

/** The two seams where the flat surface of an Intuos Pro or M10K bends down to the long edges. */
const seams = (w: number, y: number): TabletPlate[] => [-y, y].map((at) => ({ x: 0, y: at, w, h: 0.7, r: 0.3, color: '#0e0f12', finish: 'groove' as const }))

const INTUOS_KEYS = (ys: number[], width: number): KeyBuild[] => {
  // Four sections of the hollow pen tray at the top edge.
  const w = width / 4
  return ys.flatMap((y) => [-1.5, -0.5, 0.5, 1.5].map((i): KeyBuild => ({
    x: i * w, y, w: w - 0.6, h: 17.6, corner: i === -1.5 ? [8.8, 0.4, 0.4, 8.8] : i === 1.5 ? [0.4, 8.8, 8.8, 0.4] : 0.4,
  })))
}

/** Deco Pro: a silver strip with a black key block and a wheel around a touch pad. `k` scales the block. */
const DECO_PRO = (w: number, h: number, k: number): Rest => {
  const strip = 60 * k
  const x = -w / 2 + strip / 2
  const pair = (y: number, height: number) => [-9.6, 9.6].map((dx): KeyBuild => ({ x: x + dx * k, y: y * k, w: 17.8 * k, h: height * k, corner: 2.2, color: '#26272a' }))
  return {
    keys: keysOf([...pair(-58.2, 16), ...pair(-38.9, 19.6), ...pair(38.9, 19.6), ...pair(58.2, 16)]), rings: [ring(x, 0, 25 * k, { kind: 'dial', rim: '#dfe2e6', color: '#1d1f22' })], color: '#2a2b2e',
    look: { edge: 1.4, plates: [{ x: x + 0.7, y: 0, w: strip - 1.8, h: h - 3, r: [3, 0.4, 0.4, 3.6], color: '#a6aaaf', finish: 'metal' }, { x, y: 0, w: 52 * k, h: 147 * k, r: 6 * k, color: '#141517' }] },
  }
}

/** Kamvas 13 and 16: round keys on a strip left of the glass, the two in the middle joined to one long pill. */
const KAMVAS = (w: number, h: number, x: number, ys: number[], first: number): Rest => ({
  keys: keysOf(ys.map((y, i): KeyBuild => (
    i === first ? { x, y, w: 15.4, h: ys[first + 1] - ys[first] - 0.2, corner: [7, 7, 0.4, 0.4], mark: 'dot' }
      : i === first + 1 ? { x, y, w: 15.4, h: ys[first + 1] - ys[first] - 0.2, corner: [0.4, 0.4, 7, 7], mark: 'dot' }
        : { x, y, w: 13, h: 13, shape: 'round', ...(i === 1 || i === ys.length - 2 ? { mark: 'dot' as const } : {}) }
  ))),
  color: '#232427',
  look: { edge: 2.6, plates: [{ x: 10, y: 0, w: w - 25.6, h: h - 5.4, r: [0.4, 8, 8, 0.4], color: GLASS, finish: 'glass' }], lights: [{ x, y: -h / 2 + 12, w: 13, h: 3, color: '#2f9e55' }] },
})

const CINTIQ_16: Size = [422, 285, 24.5, 14]
const CINTIQ_PRO_16: Size = [410, 266, 22, 5]
const CINTIQ_PRO_24: Size = [677, 394, 47, 6]
const CINTIQ_PRO_27: Size = [638, 379, 31, 7]
const MOVINK: Size = [319.5, 205.2, 5.5, 5]
const SURFACE: Size = [287, 209, 9.3, 8]
const YOGA: Size = [314, 223, 15.5, 9]
const XPS: Size = [292.5, 201.2, 7.4, 8]
const GALAXY: Size = [302, 202, 13, 9]
const SLATE: Size = [248.6, 179.5, 7, 17]

export const TABLET_MODELS: readonly TabletModel[] = [
  // Wacom
  pad('wacom-intuos-s', 'Wacom', 'Intuos S', [200, 160, 8.8, 8], [152, 95, 0, 18.4], 'wacom-pen', [/intuos(?! ?pro)(?: ?bt)? ?s\b/i, /ctl-?4100/i, /ctl-?6100/i], {
    keys: keysOf(INTUOS_KEYS([-56.7], 167)), color: '#2a2827', look: { marks: 'dots', loop: { side: 'top', at: 0, size: 33, out: 14 } },
  }),
  pad('wacom-intuos-m', 'Wacom', 'Intuos M', [264, 200, 8.8, 8], [216, 135, 0, 21], 'wacom-pen', [/intuos(?! ?pro)(?: ?bt)? ?m\b/i, /ctl-?6100/i], {
    keys: keysOf(INTUOS_KEYS([-75], 219)), color: '#2a2827', look: { marks: 'dots', loop: { side: 'top', at: 0, size: 33, out: 14 } },
  }),
  pad('wacom-intuos-pro-s', 'Wacom', 'Intuos Pro S', [269, 170, 8.45, 9], [160, 100, -4, 0], 'wacom-pro-pen-2', [/intuos ?pro.*\bs\b/i, /pth-?460/i], {
    keys: keysOf([...block(-111, [-59.4, -46.4, -33.4], 18, 12.8, 3, ' - '), ...block(-111, [33.4, 46.4, 59.4], 18, 12.8, 3, ' - ')]), rings: [ring(-111, 0, 19)], look: { edge: 3.6, plates: seams(261, 72.5) },
  }),
  pad('wacom-intuos-pro-m', 'Wacom', 'Intuos Pro M', [338, 219, 8, 10], [224, 148, -4, 0], 'wacom-pro-pen-2', [/intuos ?pro.*\bm\b/i, /pth-?660/i], {
    keys: keysOf([...block(-142.8, [-75.3, -61.9, -48.4, -34.9], 18, 13.2, 3, ' -. '), ...block(-142.8, [34.9, 48.4, 61.9, 75.3], 18, 13.2, 3, ' .- ')]), rings: [ring(-142.8, 0, 19.2)], look: { edge: 3.6, plates: seams(330, 97) },
  }),
  pad('wacom-intuos-pro-l', 'Wacom', 'Intuos Pro L', [430, 287, 8, 10], [311, 216, -4, 0], 'wacom-pro-pen-2', [/intuos ?pro.*\bl\b/i, /pth-?860/i], {
    keys: keysOf([...block(-189, [-76.4, -62.7, -49, -35.3], 18, 13.4, 3, ' -. '), ...block(-189, [35.3, 49, 62.7, 76.4], 18, 13.4, 3, ' .- ')]), rings: [ring(-189, 0, 19.5)], look: { edge: 3.6, plates: seams(422, 130) },
  }),
  pad('wacom-intuos-pro-3-m', 'Wacom', 'Intuos Pro M (2025)', [291, 206, 6, 5], [263, 148, 0, 18], 'wacom-pro-pen-3', [/pt[hk]-?670/i], {
    splitFrom: GENERIC_TABLET_ID,
    keys: keysOf([...padOfFive(-73.5, -85), ...padOfFive(73.5, -85)]), rings: [ring(-42, -85, 13, { kind: 'dial', button: false }), ring(42, -85, 13, { kind: 'dial', button: false, second: true })],
    color: '#36363a', look: { marks: 'points', edge: 1.6, plates: [{ x: 0, y: -66.5, w: 287, h: 0.8, r: 0.3, color: '#17181a', finish: 'groove' }] },
  }),
  pad('one-by-wacom-s', 'Wacom', 'One by Wacom S', [210, 146, 8.7, 6], [152, 95, 0, 6], 'wacom-pen', [/one by wacom.*\bs\b/i, /ctl-?472/i, /ctl-?471/i], { color: '#1f2023', look: { back: '#b3202e' } }),
  pad('one-by-wacom-m', 'Wacom', 'One by Wacom M', [277, 189, 8.7, 6], [216, 135, 0, 8], 'wacom-pen', [/one by wacom.*\bm\b/i, /ctl-?672/i, /ctl-?671/i], { color: '#1f2023', look: { back: '#b3202e' } }),
  pad('wacom-express-remote', 'Wacom', 'ExpressKey Remote', [52, 135, 10, 14], [0, 0], 'wacom-pro-pen-2', [/express ?key ?remote/i, /\bacK-?411/i], {
    // Left side 1 to 6, right side 7 to 12, the middle 13 to 17, each from the top.
    keys: keysOf([
      remoteArc(228, 269), remoteArc(138, 226), { x: -16.4, y: -7, w: 12, h: 16, corner: 1.4, mark: 'dot' }, { x: -16.4, y: 10.7, w: 12, h: 17, corner: 1.4 }, { x: -16.4, y: 30.5, w: 12, h: 20, corner: 1.4, mark: 'bar' }, { x: -11.4, y: 53.6, w: 22, h: 22, corner: [2, 2, 2, 12] },
      remoteArc(271, 312), remoteArc(314, 402), { x: 16.4, y: -7, w: 12, h: 16, corner: 1.4, mark: 'dot' }, { x: 16.4, y: 10.7, w: 12, h: 17, corner: 1.4 }, { x: 16.4, y: 30.5, w: 12, h: 20, corner: 1.4, mark: 'bar' }, { x: 11.4, y: 53.6, w: 22, h: 22, corner: [2, 2, 12, 2] },
      remoteArc(44, 136), { x: 0, y: -2.6, w: 16, h: 14, corner: [8, 8, 1, 1], mark: 'dot' }, { x: 0, y: 11.2, w: 16, h: 11, corner: 1 }, { x: 0, y: 23.4, w: 16, h: 11.4, corner: 1, mark: 'dot' }, { x: 0, y: 35.8, w: 16, h: 11.4, corner: [1, 1, 5, 5] },
    ]),
    rings: [ring(0, -38.9, 15.8)], color: '#26282c', look: { marks: 'none', edge: 3 },
  }),
  display('wacom-cintiq-16', 'Wacom', 'Cintiq 16', CINTIQ_16, [344, 194, 0, -7.5], 'wacom-pro-pen-2', [/cintiq ?16(?! ?pro)/i, /dtk-?1660/i], {
    look: { plates: [{ x: 0, y: -7, w: 398, h: 241, r: 4, color: GLASS, finish: 'glass' }], stand: { tilt: 19, kind: 'legs' }, loop: { side: 'right', at: -10, size: 39, out: 17 }, lights: [{ x: 168, y: -133.5, w: 16, h: 1.6, color: '#c8cbbd' }] },
  }),
  display('wacom-cintiq-22', 'Wacom', 'Cintiq 22', [570, 359, 40, 17], [476, 268, 0, -4], 'wacom-pro-pen-2', [/cintiq ?22/i, /dtk-?2260/i], {
    look: { plates: [{ x: 0, y: -4, w: 534, h: 322, r: 5, color: GLASS, finish: 'glass' }], stand: { tilt: 22, kind: 'bar' }, loop: { side: 'right', at: -60, size: 42, out: 12 } },
  }),
  display('wacom-cintiq-pro-16', 'Wacom', 'Cintiq Pro 16', CINTIQ_PRO_16, [344, 194, 0, -6], 'wacom-pro-pen-2', [/cintiq ?pro ?16/i, /dth-?167/i], {
    keys: keysOf([...column(-202, [-60, -42, -24, -6], 5, 13, { edge: true }), ...column(202, [-60, -42, -24, -6], 5, 13, { edge: true })]), color: '#1f2023', look: { plates: [fullGlass(CINTIQ_PRO_16)], stand: { tilt: 20, kind: 'legs' } },
  }),
  display('wacom-cintiq-pro-24', 'Wacom', 'Cintiq Pro 24', CINTIQ_PRO_24, [522, 294, 0, -8], 'wacom-pro-pen-2', [/cintiq ?pro ?2[47]/i, /dth-?2[46]/i], { color: '#1f2023', look: { plates: [fullGlass(CINTIQ_PRO_24)], stand: { tilt: 20, kind: 'legs' } } }),
  display('wacom-cintiq-pro-27', 'Wacom', 'Cintiq Pro 27', CINTIQ_PRO_27, [596, 335, 0, 0], 'wacom-pro-pen-3', [/cintiq ?pro ?(?:17|22|27)/i, /dth-?(?:172|227|271)/i], {
    keys: keysOf([...column(-316, [-80, -60, -40, -20], 5, 15, { edge: true }), ...column(316, [-80, -60, -40, -20], 5, 15, { edge: true })]), color: '#1f2023', splitFrom: 'wacom-cintiq-pro-24', look: { plates: [fullGlass(CINTIQ_PRO_27)], stand: { tilt: 20, kind: 'bar' } },
  }),
  display('wacom-mobilestudio-13', 'Wacom', 'MobileStudio Pro 13', [367, 229, 16, 9], [294, 165, 17, 0], 'wacom-pro-pen-2', [/mobile ?studio ?pro ?13/i, /dth-?w13/i], {
    keys: keysOf([...block(-157, [-58.5, -45.9, -33.3], 15, 12.2, 3, ' . '), ...block(-157, [33.3, 45.9, 58.5], 15, 12.2, 3, ' . ')]), rings: [ring(-157, 0, 17.5, { rim: '#b9bcc2' })], color: '#1e1f22',
    look: { plates: [fullGlass([367, 229, 16, 9], 2.4), { x: -157, y: -45.9, w: 17.6, h: 40, r: 4.2, color: '#a4a8ae', finish: 'metal' }, { x: -157, y: 45.9, w: 17.6, h: 40, r: 4.2, color: '#a4a8ae', finish: 'metal' }] },
  }),
  display('wacom-mobilestudio-16', 'Wacom', 'MobileStudio Pro 16', [418, 262, 21, 9], [346, 194, 16, 0], 'wacom-pro-pen-2', [/mobile ?studio ?pro ?16/i, /dth-?w16/i], {
    keys: keysOf([...block(-183, [-71.1, -58.5, -45.9, -33.3], 15, 12.2, 3, '. . '), ...block(-183, [33.3, 45.9, 58.5, 71.1], 15, 12.2, 3, ' . .')]), rings: [ring(-183, 0, 17.5, { rim: '#b9bcc2' })], color: '#1e1f22',
    look: { plates: [fullGlass([418, 262, 21, 9], 2.4), { x: -183, y: -52.2, w: 17.6, h: 52.6, r: 4.2, color: '#a4a8ae', finish: 'metal' }, { x: -183, y: 52.2, w: 17.6, h: 52.6, r: 4.2, color: '#a4a8ae', finish: 'metal' }] },
  }),
  display('wacom-one-13', 'Wacom', 'One 13 (Display)', [357, 225, 14.6, 14], [294, 166, 0, -6], 'wacom-pen', [/wacom one ?1[23]/i, /dtc-?133/i], {
    color: '#e6e7e8', look: { edge: 3, plates: [{ x: 0, y: 0, w: 350, h: 218, r: 11, color: GLASS, finish: 'glass' }], stand: { tilt: 19, kind: 'legs' }, loop: { side: 'top', at: 0, size: 46, out: 6 } },
  }),
  display('wacom-movink-13', 'Wacom', 'Movink 13', MOVINK, [294, 165, 0, -5], 'wacom-pro-pen-3', [/movink/i, /dth-?135/i], {
    splitFrom: GENERIC_TABLET_ID,
    keys: keysOf([{ x: -153.4, y: -64, w: 7, h: 9, corner: 2, face: 'flat', mark: 'dot' }, { x: 153.4, y: -64, w: 7, h: 9, corner: 2, face: 'flat', mark: 'dot' }]), color: '#1b1c1f', look: { edge: 1.2, plates: [fullGlass(MOVINK, 1.2)] },
  }),
  // XP-Pen
  pad('xppen-deco-01-v2', 'XP-Pen', 'Deco 01 V2', [351, 217, 8, 9], [254, 158.8, 24, 0], 'xp-pen-x3', [/deco ?01/i, /deco ?l\b/i, /deco ?m\b/i], { keys: keysOf(block(-148, [-68.3, -48.8, -29.3, -9.8, 9.8, 29.3, 48.8, 68.3], 18, 19.2, 5)), color: '#1f2023' }),
  pad('xppen-deco-pro-m', 'XP-Pen', 'Deco Pro M', [399.7, 227, 9, 4], [279.4, 157.2, 30.5, 0], 'xp-pen-x3', [/deco ?pro ?(?:m|medium)/i, /deco ?pro\b(?! ?s)/i], DECO_PRO(399.7, 227, 1)),
  pad('xppen-deco-pro-s', 'XP-Pen', 'Deco Pro S', [350.8, 199.5, 9, 4], [230.9, 129.9, 27, 0], 'xp-pen-x3', [/deco ?pro ?(?:s|small)/i], DECO_PRO(350.8, 199.5, 0.9)),
  pad('xppen-deco-mini7', 'XP-Pen', 'Deco mini7', [260.2, 162.2, 9.3, 14], [177.8, 111.1, 19.8, 0], 'xp-pen-x3', [/deco ?mini ?7/i], {
    splitFrom: GENERIC_TABLET_ID,
    keys: keysOf(column(-98, [-62.9, -46.8, -30.7, -14.7, 15.4, 31.5, 47.6, 63.6], 13.2, 13.2, { shape: 'round' }, ' .    . ')), color: '#1f2023', look: { lights: [{ x: -99, y: 0.5, w: 2.2, h: 1, color: '#8d9299' }, { x: -106.5, y: 0.5, w: 1, h: 1, color: '#8d9299' }] },
  }),
  display('xppen-artist-12', 'XP-Pen', 'Artist 12 (2. Gen)', [346.2, 209, 12, 11], [263.2, 148.1, 11, 0], 'xp-pen-x3', [/artist ?(?:12|13)/i], {
    keys: keysOf(block(-149, [-58.8, -42, -25.2, -8.4, 8.4, 25.2, 42, 58.8], 14.4, 16.5, 7, ' .    . ', { face: 'domed', color: '#5c5f65' })), color: '#1d1e21', look: { plates: [fullGlass([346.2, 209, 12, 11], 2.4)] },
  }),
  display('xppen-artist-16-pro', 'XP-Pen', 'Artist Pro 16', [443.3, 256.5, 9, 2.5], [344, 194, 18, 0], 'xp-pen-x3', [/artist ?(?:pro ?)?16/i], {
    keys: keysOf([...block(-202, [-86, -69.6, -53.1, -36.7], 20, 16.2, 3, ' .  '), ...block(-202, [36.7, 53.1, 69.6, 86], 20, 16.2, 3, '  . ')].map((key) => ({ ...key, color: '#1b1c1f' }))), rings: [ring(-202, 0, 17.5, { kind: 'dial', button: false, rim: '#a3a7ac', color: '#2a2c30' })], color: '#6d7175',
    look: { edge: 1, plates: [{ x: -200.6, y: 0, w: 39.6, h: 253, r: [2, 0.4, 0.4, 2], color: '#74787d', finish: 'metal' }, { x: 19.6, y: 0, w: 400, h: 253, r: [0.4, 2, 2, 0.4], color: GLASS, finish: 'glass' }] },
  }),
  display('xppen-artist-22', 'XP-Pen', 'Artist 22R Pro', [570, 334.8, 24, 7], [476.1, 267.8, 0, -4], 'xp-pen-x3', [/artist ?22/i], {
    keys: keysOf([
      ...[-1, 1].flatMap((side) => column(side * 269.5, [-97.3, -81.4, -65.4, -49.6, -33.6, 23.3, 39.3, 55.3], 17, 13.6, { corner: 1.8 })),
      ...column(-269.5, [71.3, 87.2], 17, 13.6, { corner: 1.8 }), ...column(269.5, [71.3, 87.2], 17, 13.6, { corner: 1.8 }),
    ]),
    rings: [ring(-269.5, -5.3, 13.2, { kind: 'dial', button: false, rim: '#a0202c' }), ring(269.5, -5.3, 13.2, { kind: 'dial', button: false, second: true, rim: '#a0202c' })], color: '#242528',
    look: { plates: [{ x: 0, y: -4, w: 512, h: 314, r: 5, color: GLASS, finish: 'glass' }], stand: { tilt: 20, kind: 'bar' } },
  }),
  // Huion
  pad('huion-inspiroy-h640p', 'Huion', 'Inspiroy H640P', [260, 147.7, 8, 12], [160, 100, 20, 0], 'huion-pw517', [/h640p?/i, /inspiroy.*q11k|inspiroy.*h?64/i], { keys: keysOf(column(-105, [-42, -26, -10, 10, 26, 42], 18, 11.6, { corner: 3 }, ' .  . ')), color: '#222326', look: { marks: 'points', edge: 3 } }),
  pad('huion-inspiroy-h950p', 'Huion', 'Inspiroy H950P', [320.8, 188.8, 8, 13], [221, 138, 21, -1], 'huion-pw517', [/h950p?/i, /h1060p/i], { keys: keysOf(column(-131.6, [-62.5, -46.6, -30.6, -14.5, 10.8, 26.8, 42.7, 58.7], 19.6, 12, { corner: 3 }, ' .    . ')), color: '#222326', look: { marks: 'points', edge: 3 } }),
  pad('huion-inspiroy-2-m', 'Huion', 'Inspiroy 2 M (H951P)', [306, 180, 9, 6], [221, 138, 22, 0], 'huion-pw517', [/h951p/i, /inspiroy ?2 ?m\b/i], {
    splitFrom: GENERIC_TABLET_ID,
    keys: keysOf([...column(-128, [-73.3, -56, -38.7, -21.3, 22, 39.3, 56.7, 74], 17, 10.8, { corner: 3 }, ' -    - '), ...column(-146, [-73.3, -56, -38.7], 7.4, 7.4, { shape: 'round', color: '#24252a' })]), rings: [ring(-128, 0.4, 4.4, { kind: 'wheel', button: false, len: 21 })], color: '#3c3e45',
    look: { edge: 1.8, plates: [{ x: 19, y: 0, w: 264, h: 176, r: 3.2, color: '#44464d' }, { x: -113.4, y: 0, w: 0.9, h: 176, r: 0.3, color: '#1d1e22', finish: 'groove' }] },
  }),
  pad('huion-inspiroy-dial', 'Huion', 'Inspiroy Dial (Q620M)', [375.5, 220.4, 8, 10], [266.7, 166.7, 25.3, 0], 'huion-pw517', [/q620m/i, /inspiroy ?dial/i, /\bq11k/i], {
    keys: keysOf(block(-168.5, [-55.3, -34.7, -14.1, 6.5, 27.1, 47.7, 68.3, 88.9], 21.5, 20.2, 3)), rings: [ring(-168.5, -86, 17, { kind: 'dial' })], color: '#222326',
  }),
  display('huion-kamvas-13', 'Huion', 'Kamvas 13', [366.5, 217.4, 11.8, 11], [293.8, 165.2, 9, -1.5], 'huion-pw517', [/kamvas ?13/i, /gt-?133/i], KAMVAS(366.5, 217.4, -172.3, [-59.5, -43.2, -26.8, -7.6, 7.6, 26.8, 43.2, 59.5], 3)),
  display('huion-kamvas-16', 'Huion', 'Kamvas 16 (2021)', [423.5, 253, 12, 11], [344.2, 193.6, 9.8, -1.5], 'huion-pw517', [/kamvas ?16(?! ?pro)|gs-?156\d/i], { ...KAMVAS(423.5, 253, -200.3, [-76.7, -60, -43.4, -27.4, -7.9, 9.3, 29.6, 45.7, 62.2, 78.8], 4), splitFrom: 'huion-kamvas-16-pro' }),
  display('huion-kamvas-16-pro', 'Huion', 'Kamvas Pro 16', [437.8, 251.2, 11.5, 7], [344.2, 193.6, 11, 0], 'huion-pw517', [/kamvas ?(?:pro ?)?16/i, /gt-?156/i], {
    keys: keysOf([...column(-199.4, [-69, -55.4, -41.8], 11, 11, { shape: 'round' }, ' . '), ...column(-199.4, [41.8, 55.4, 69], 11, 11, { shape: 'round' }, ' . ')]), rings: [ring(-199.4, 0, 4.6, { kind: 'strip', button: false, len: 62 })], color: '#27282b',
    look: { edge: 1.2, back: '#9a9ea4', plates: [fullGlass([437.8, 251.2, 11.5, 7], 1.8), { x: -201.6, y: 0, w: 31, h: 247.6, r: [5.2, 0.4, 0.4, 5.2], color: '#2c2d31' }, { x: -199.4, y: -87, w: 13, h: 13, r: 6.5, color: '#1a1b1d' }, { x: -199.4, y: 87, w: 13, h: 13, r: 6.5, color: '#1a1b1d' }] },
  }),
  display('huion-kamvas-22', 'Huion', 'Kamvas Pro 22 (GT-221)', [589, 344, 21, 9], [476.6, 268.1, 0, 0], 'huion-pw517', [/kamvas ?22/i, /gt-?221/i], {
    keys: keysOf([-1, 1].flatMap((side) => column(side * 273, [-100.3, -86, -71.7, -57.4, -43.1, 43.1, 57.4, 71.7, 86, 100.3], 19, 11.4, { corner: 1.6 }))),
    rings: [ring(-273, 0, 7.5, { kind: 'strip', button: false, len: 60 }), ring(273, 0, 7.5, { kind: 'strip', button: false, len: 60, second: true })], color: '#27282b', look: { plates: [{ x: 0, y: 0, w: 514, h: 306, r: 4, color: GLASS, finish: 'glass' }], stand: { tilt: 20, kind: 'bar' } },
  }),
  // Others
  pad('gaomon-s620', 'Gaomon', 'S620', [211, 174, 8, 8], [165.1, 101.6, 0, 16], 'gaomon-pen', [/s620/i, /gaomon.*s?6/i], {
    keys: keysOf([-76.3, -54.4, -32.5, -10.4].map((x) => ({ x, y: -68.8, w: 20.4, h: 15.4, corner: 2 }))), color: '#2f3033',
    look: { marks: 'dots', plates: [{ x: 0, y: 12, w: 197, h: 136, r: 4, color: '#232427' }, { x: 60, y: -64.5, w: 77, h: 39, r: [8, 4, 0.4, 0.4], color: '#232427' }] },
  }),
  pad('gaomon-m10k-pro', 'Gaomon', 'M10K Pro', [360, 240, 10.5, 6], [255, 159.8, 18, 0], 'gaomon-pen', [/m10k/i, /gaomon/i], {
    keys: keysOf([...block(-147.6, [-83.9, -71.2, -58.5, -45.8, -33.1], 27, 12.5, 0.8), ...block(-147.6, [33.1, 45.8, 58.5, 71.2, 83.9], 27, 12.5, 0.8)]), rings: [ring(-147.6, 0, 20.8)], color: '#26272a', look: { edge: 4.6, plates: seams(350, 98.5), loop: { side: 'right', at: 0, size: 30, out: 16 } },
  }),
  display('gaomon-pd1161', 'Gaomon', 'PD1161 (Display)', [361.6, 200, 13, 13], [256.3, 144.2, 15.4, 2], 'gaomon-pen', [/pd ?1161|pd ?1560/i], {
    keys: keysOf([...block(-151.4, [-64.7, -48.8, -32.9, -17], 25, 15.6, 5), ...block(-151.4, [17, 32.9, 48.8, 64.7], 25, 15.6, 5)]), color: '#36383c', look: { plates: [{ x: 24.8, y: 0, w: 307, h: 195, r: [0.4, 10.6, 10.6, 0.4], color: GLASS, finish: 'glass' }] },
  }),
  slate('surface-pro', 'Microsoft', 'Surface Pro / Laptop Studio', SURFACE, [274, 183], 'surface-pen', [/surface/i], { color: '#b4b7bb', look: { plates: [fullGlass(SURFACE, 1.4)], stand: { tilt: 18, kind: 'kickstand' } } }),
  slate('lenovo-yoga', 'Lenovo', 'Yoga / ThinkPad X1 (Active Pen)', YOGA, [301.6, 188.5, 0, -6], 'lenovo-active-pen', [/lenovo|yoga|thinkpad|elan/i], { color: '#56595f', look: { plates: [fullGlass(YOGA, 1.6)], folded: true } }),
  slate('dell-xps-2in1', 'Dell', 'XPS 2-in-1 / Latitude (Active Pen)', XPS, [274, 183], 'dell-active-pen', [/dell|latitude|xps/i], { color: '#6b7076', look: { edge: 1, plates: [fullGlass(XPS, 1)] } }),
  slate('samsung-galaxy-book', 'Samsung', 'Galaxy Book (S Pen)', GALAXY, [294, 165.6, 0, -8], 's-pen', [/galaxy ?book|samsung|s ?pen/i], { color: '#3b404c', look: { plates: [fullGlass(GALAXY, 1.6)], folded: true } }),
  slate('generic-slate', 'Allgemein', 'Touch-Display mit Stift (Apple-Stil)', SLATE, [227, 157.8], 'generic-stylus', [/apple|pencil/i], { color: '#c3c6cb', look: { edge: 1.2, plates: [fullGlass(SLATE, 1.2)] } }),
  pad(GENERIC_TABLET_ID, 'Allgemein', 'Beliebiges Tablett (8 Tasten, Ring)', [330, 210, 8, 9], [240, 150, 14, 0], 'generic-pen', [], {
    keys: keysOf([...block(-145, [-72, -59, -46, -33], 17, 12.6, 3), ...block(-145, [33, 46, 59, 72], 17, 12.6, 3)]), rings: [ring(-145, 0, 18)], color: WACOM_BLACK,
  }),
]

/** Id of the profile that holds a binding every tablet falls back to. */
export const ANY_PROFILE_ID = 'any'

const MODEL_BY_ID = new Map(TABLET_MODELS.map((model) => [model.id, model]))
const PEN_BY_ID = new Map(PEN_MODELS.map((model) => [model.id, model]))

export const tabletModelById = (id: string | undefined | null): TabletModel | undefined => (id ? MODEL_BY_ID.get(id) : undefined)
export const penModelById = (id: string | undefined | null): PenModel | undefined => (id ? PEN_BY_ID.get(id) : undefined)
export const isTabletModelId = (value: unknown): value is string => typeof value === 'string' && MODEL_BY_ID.has(value)
export const isPenModelId = (value: unknown): value is string => typeof value === 'string' && PEN_BY_ID.has(value)

const matchScore = (patterns: readonly RegExp[], name: string): number => {
  let best = 0
  for (const pattern of patterns) if (pattern.test(name)) best = Math.max(best, pattern.source.length)
  return best
}

/**
 * Best catalogue tablet for the device names the system reports (Linux input names, Windows PnP names).
 * The most specific pattern wins; null when nothing in the catalogue looks like any of the names.
 */
export const matchTabletNames = (names: readonly string[]): TabletModel | null => {
  let best: TabletModel | null = null
  let bestScore = 0
  for (const name of names) {
    for (const model of TABLET_MODELS) {
      const score = matchScore(model.match, name)
      if (score > bestScore) { best = model; bestScore = score }
    }
  }
  return best
}

export const matchPenNames = (names: readonly string[]): PenModel | null => {
  let best: PenModel | null = null
  let bestScore = 0
  for (const name of names) {
    for (const model of PEN_MODELS) {
      const score = matchScore(model.match, name)
      if (score > bestScore) { best = model; bestScore = score }
    }
  }
  return best
}

const RING_LABELS: Record<TabletRing['kind'], readonly [up: string, down: string]> = {
  ring: ['Touch-Ring hoch', 'Touch-Ring runter'],
  dial: ['Drehrad rechts', 'Drehrad links'],
  wheel: ['Rad hoch', 'Rad runter'],
  strip: ['Touch-Leiste hoch', 'Touch-Leiste runter'],
}
const SECOND_RING_LABELS: Partial<typeof RING_LABELS> = {
  dial: ['Zweites Drehrad rechts', 'Zweites Drehrad links'],
  strip: ['Zweite Touch-Leiste hoch', 'Zweite Touch-Leiste runter'],
}

/** Every control a tablet model has, in the order the dialog lists them. */
export const tabletModelControls = (model: TabletModel): Array<{ id: string; label: string }> => {
  const controls: Array<{ id: string; label: string }> = model.keys.map((key) => ({ id: key.id, label: key.label }))
  model.rings.forEach((ring, index) => {
    const [up, down] = (index ? SECOND_RING_LABELS[ring.kind] : undefined) ?? RING_LABELS[ring.kind]
    controls.push({ id: ring.up, label: up }, { id: ring.down, label: down })
    if (ring.button) controls.push({ id: ring.button, label: 'Taste in der Mitte' })
  })
  return controls
}

/** Name of a control the shown model does not have, for a binding saved when it did. */
export const strayControlLabel = (id: string): string | null => {
  const key = /^express-(\d{1,2})$/.exec(id)
  if (key) return `ExpressKey ${key[1]}`
  if (id === 'pen-eraser') return 'Radierer-Ende des Stifts'
  const button = PEN_MODELS.flatMap((pen) => pen.buttons).find((entry) => entry.control === id)
  if (button) return button.label
  const ring = /^ring(2?)-(up|down|button)$/.exec(id)
  if (!ring) return null
  return ring[2] === 'button' ? 'Taste in der Mitte' : (ring[1] ? SECOND_RING_LABELS.dial! : RING_LABELS.ring)[ring[2] === 'up' ? 0 : 1]
}
