/**
 * Tablet and pen catalogue: button counts and layout data. The 3D configurator builds its model from this
 * data (no assets), and the 2D fallback draws the same layout. Dimensions are rounded, in millimetres, in
 * the top view (x right, y down, origin at the centre of the body). Layouts are close, not exact.
 */

export type TabletKind = 'pad' | 'display' | 'slate' | 'pen-only'

export type TabletKey = {
  /** `express-N`, `ring-button` or the like; also the key of the binding. */
  id: string
  label: string
  x: number
  y: number
  w: number
  h: number
  shape?: 'round' | 'rect'
}

export type TabletRing = {
  kind: 'ring' | 'dial' | 'wheel'
  x: number
  y: number
  r: number
  /** Control ids for the rotation, and the push-button in the middle when there is one. */
  up: string
  down: string
  button?: string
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
}

export type PenButton = { control: string; label: string; /** Position along the barrel, 0 = tip, 1 = tail. */ at: number }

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
}

const BARREL = { control: 'pen-barrel', label: 'Seitliche Taste unten' }
const UPPER = { control: 'pen-upper', label: 'Seitliche Taste oben' }

export const PEN_MODELS: readonly PenModel[] = [
  { id: 'wacom-pro-pen-2', brand: 'Wacom', name: 'Pro Pen 2', buttons: [{ ...BARREL, at: 0.34 }, { ...UPPER, at: 0.46 }], eraserEnd: true, length: 150, color: '#23262d', match: [/pro ?pen ?2/i] },
  { id: 'wacom-pro-pen-3', brand: 'Wacom', name: 'Pro Pen 3', buttons: [{ ...BARREL, at: 0.32 }, { ...UPPER, at: 0.43 }, { control: 'tablet-1', label: 'Dritte Taste (Button 3)', at: 0.54 }], eraserEnd: false, length: 150, color: '#23262d', match: [/pro ?pen ?3/i] },
  { id: 'wacom-pro-pen-slim', brand: 'Wacom', name: 'Pro Pen slim', buttons: [{ ...BARREL, at: 0.34 }, { ...UPPER, at: 0.46 }], eraserEnd: false, length: 150, color: '#2c3038', match: [/pro ?pen ?slim/i] },
  { id: 'wacom-pen', brand: 'Wacom', name: 'Wacom Pen (Intuos, One)', buttons: [{ ...BARREL, at: 0.36 }, { ...UPPER, at: 0.48 }], eraserEnd: false, length: 148, color: '#30343c', match: [/wacom.*\bpen\b/i] },
  { id: 'xp-pen-x3', brand: 'XP-Pen', name: 'X3 Smart-Chip Stift', buttons: [{ ...BARREL, at: 0.36 }, { ...UPPER, at: 0.48 }], eraserEnd: true, length: 152, color: '#1f2228', match: [/\bx3\b/i, /xp-?pen/i] },
  { id: 'huion-pw517', brand: 'Huion', name: 'PW517', buttons: [{ ...BARREL, at: 0.36 }, { ...UPPER, at: 0.48 }], eraserEnd: true, length: 150, color: '#272a30', match: [/pw ?5\d\d/i, /huion/i] },
  { id: 'gaomon-pen', brand: 'Gaomon', name: 'Gaomon-Stift (AP50 / PH50)', buttons: [{ ...BARREL, at: 0.36 }, { ...UPPER, at: 0.48 }], eraserEnd: false, length: 148, color: '#262a31', match: [/gaomon/i] },
  { id: 'surface-pen', brand: 'Microsoft', name: 'Surface Pen / Slim Pen', buttons: [{ control: 'pen-barrel', label: 'Seitliche Taste (Rechtsklick)', at: 0.4 }], eraserEnd: true, length: 140, color: '#c9ccd2', match: [/surface/i] },
  { id: 'lenovo-active-pen', brand: 'Lenovo', name: 'Active Pen / Precision Pen', buttons: [{ control: 'pen-barrel', label: 'Seitliche Taste', at: 0.4 }], eraserEnd: true, length: 138, color: '#34373d', match: [/lenovo|precision pen|active pen/i] },
  { id: 'dell-active-pen', brand: 'Dell', name: 'Premium Active Pen', buttons: [{ ...BARREL, at: 0.38 }, { ...UPPER, at: 0.5 }], eraserEnd: true, length: 142, color: '#2a2d33', match: [/dell/i] },
  { id: 's-pen', brand: 'Samsung', name: 'S Pen (Windows)', buttons: [{ control: 'pen-barrel', label: 'Seitliche Taste', at: 0.4 }], eraserEnd: false, length: 108, color: '#1e2024', match: [/s ?pen|samsung|galaxy/i] },
  { id: 'generic-stylus', brand: 'Allgemein', name: 'Stift ohne Tasten (Apple-Stil)', buttons: [], eraserEnd: false, length: 160, color: '#f1f2f4', match: [/apple|pencil|stylus/i] },
  { id: 'generic-pen', brand: 'Allgemein', name: 'Beliebiger Stift (2 Tasten + Radierer)', buttons: [{ ...BARREL, at: 0.36 }, { ...UPPER, at: 0.48 }], eraserEnd: true, length: 150, color: '#2b2e35', match: [] },
]

type KeyBuild = { id?: string; x: number; y: number; w?: number; h?: number; shape?: 'round' | 'rect' }

const keysOf = (items: KeyBuild[], start = 1): TabletKey[] => items.map((item, index) => ({
  id: item.id ?? `express-${start + index}`,
  label: item.id ? item.id : `ExpressKey ${start + index}`,
  x: item.x,
  y: item.y,
  w: item.w ?? 11,
  h: item.h ?? 7,
  shape: item.shape ?? 'rect',
}))

/** A vertical column of keys, evenly spaced between two y positions. */
const column = (count: number, x: number, from: number, to: number, size: Pick<KeyBuild, 'w' | 'h' | 'shape'> = {}): KeyBuild[] => (
  Array.from({ length: count }, (_, i) => ({ x, y: count === 1 ? from : from + ((to - from) * i) / (count - 1), ...size }))
)

/** A horizontal row of keys. */
const row = (count: number, y: number, from: number, to: number, size: Pick<KeyBuild, 'w' | 'h' | 'shape'> = {}): KeyBuild[] => (
  Array.from({ length: count }, (_, i) => ({ x: count === 1 ? from : from + ((to - from) * i) / (count - 1), y, ...size }))
)

const body = (w: number, h: number, depth: number, radius = 8) => ({ w, h, depth, radius })

const ring = (x: number, y: number, r: number, kind: TabletRing['kind'] = 'ring', button = true): TabletRing => ({
  kind, x, y, r, up: 'ring-up', down: 'ring-down', ...(button ? { button: 'ring-button' } : {}),
})

const WACOM_BLACK = '#2b2e35'
const GREY = '#3a3d44'

/** The tablet used when nothing matches, and for any tablet whose keys a user wants to learn by hand. */
export const GENERIC_TABLET_ID = 'generic'

const pad = (
  id: string, brand: string, name: string, w: number, h: number, areaW: number, areaH: number, keys: TabletKey[],
  pen: string, match: RegExp[], options: { rings?: TabletRing[]; color?: string; depth?: number; areaX?: number; areaY?: number } = {},
): TabletModel => ({
  id, brand, name, kind: 'pad', body: body(w, h, options.depth ?? 8), area: { w: areaW, h: areaH, x: options.areaX ?? 0, y: options.areaY ?? 0 },
  keys, rings: options.rings ?? [], pen, match, color: options.color ?? WACOM_BLACK,
})

const display = (
  id: string, brand: string, name: string, w: number, h: number, areaW: number, areaH: number, keys: TabletKey[],
  pen: string, match: RegExp[], options: { rings?: TabletRing[]; color?: string } = {},
): TabletModel => ({
  id, brand, name, kind: 'display', body: body(w, h, 14, 7), area: { w: areaW, h: areaH, x: 0, y: 0 },
  keys, rings: options.rings ?? [], pen, match, color: options.color ?? GREY,
})

const slate = (id: string, brand: string, name: string, w: number, h: number, pen: string, match: RegExp[]): TabletModel => ({
  id, brand, name, kind: 'slate', body: body(w, h, 9, 10), area: { w: w - 16, h: h - 16, x: 0, y: 0 },
  keys: [], rings: [], pen, match, color: '#8d929c',
})

export const TABLET_MODELS: readonly TabletModel[] = [
  // Wacom
  pad('wacom-intuos-s', 'Wacom', 'Intuos S', 200, 160, 152, 95, keysOf(column(4, -86, -40, 26, { w: 8, h: 8, shape: 'round' })), 'wacom-pen', [/intuos(?! ?pro)(?: ?bt)? ?s\b/i, /ctl-?4100/i, /ctl-?6100/i], { areaX: 12, areaY: -4 }),
  pad('wacom-intuos-m', 'Wacom', 'Intuos M', 267, 170, 216, 135, keysOf(column(4, -123, -40, 28, { w: 8, h: 8, shape: 'round' })), 'wacom-pen', [/intuos(?! ?pro)(?: ?bt)? ?m\b/i, /ctl-?6100/i], { areaX: 10, areaY: -4 }),
  pad('wacom-intuos-pro-s', 'Wacom', 'Intuos Pro S', 277, 183, 157, 98, keysOf([...column(3, -118, -64, -36, { w: 10, h: 7 }), ...column(3, -118, 36, 64, { w: 10, h: 7 })]), 'wacom-pro-pen-2', [/intuos ?pro.*\bs\b/i, /pth-?460/i], { rings: [ring(-118, 0, 15)], areaX: 15 }),
  pad('wacom-intuos-pro-m', 'Wacom', 'Intuos Pro M', 338, 219, 224, 148, keysOf([...column(4, -150, -84, -42, { w: 10, h: 7 }), ...column(4, -150, 42, 84, { w: 10, h: 7 })]), 'wacom-pro-pen-2', [/intuos ?pro.*\bm\b/i, /pth-?660/i], { rings: [ring(-150, 0, 17)], areaX: 14 }),
  pad('wacom-intuos-pro-l', 'Wacom', 'Intuos Pro L', 430, 287, 311, 216, keysOf([...column(4, -192, -110, -60, { w: 10, h: 7 }), ...column(4, -192, 60, 110, { w: 10, h: 7 })]), 'wacom-pro-pen-2', [/intuos ?pro.*\bl\b/i, /pth-?860/i], { rings: [ring(-192, 0, 19)], areaX: 14 }),
  pad('one-by-wacom-s', 'Wacom', 'One by Wacom S', 200, 160, 152, 95, [], 'wacom-pen', [/one by wacom.*\bs\b/i, /ctl-?472/i, /ctl-?471/i]),
  pad('one-by-wacom-m', 'Wacom', 'One by Wacom M', 264, 200, 216, 135, [], 'wacom-pen', [/one by wacom.*\bm\b/i, /ctl-?672/i, /ctl-?671/i]),
  pad('wacom-express-remote', 'Wacom', 'ExpressKey Remote', 100, 140, 0, 0, keysOf([...column(6, -27, -56, 20, { w: 12, h: 8 }), ...column(6, 27, -56, 20, { w: 12, h: 8 }), ...row(5, 50, -34, 34, { w: 12, h: 8 })]), 'wacom-pro-pen-2', [/express ?key ?remote/i, /\bacK-?411/i], { rings: [ring(0, -26, 20)], depth: 14 }),
  display('wacom-cintiq-16', 'Wacom', 'Cintiq 16', 422, 285, 344, 194, [], 'wacom-pro-pen-2', [/cintiq ?16(?! ?pro)/i, /dtk-?1660/i]),
  display('wacom-cintiq-22', 'Wacom', 'Cintiq 22', 563, 346, 477, 268, [], 'wacom-pro-pen-2', [/cintiq ?22/i, /dtk-?2260/i]),
  display('wacom-cintiq-pro-16', 'Wacom', 'Cintiq Pro 16', 430, 290, 345, 194, keysOf([...column(4, -203, -70, -22, { w: 8, h: 6 }), ...column(4, -203, 22, 70, { w: 8, h: 6 })]), 'wacom-pro-pen-3', [/cintiq ?pro ?16/i, /dth-?167/i], { rings: [ring(-203, 0, 12, 'ring', false)] }),
  display('wacom-cintiq-pro-24', 'Wacom', 'Cintiq Pro 24', 660, 390, 522, 294, keysOf([...column(4, -310, -110, -44, { w: 9, h: 6 }), ...column(4, -310, 44, 110, { w: 9, h: 6 })]), 'wacom-pro-pen-3', [/cintiq ?pro ?2[47]/i, /dth-?2[46]/i], { rings: [ring(-310, 0, 14, 'ring', true)] }),
  display('wacom-mobilestudio-13', 'Wacom', 'MobileStudio Pro 13', 340, 227, 293, 165, keysOf([...column(3, -158, -40, -4, { w: 8, h: 6 }), ...column(3, -158, 24, 60, { w: 8, h: 6 })]), 'wacom-pro-pen-2', [/mobile ?studio ?pro ?13/i, /dth-?w13/i], { rings: [ring(-158, -72, 11, 'wheel', false)] }),
  display('wacom-mobilestudio-16', 'Wacom', 'MobileStudio Pro 16', 430, 290, 345, 194, keysOf([...column(4, -203, -70, -22, { w: 8, h: 6 }), ...column(4, -203, 22, 70, { w: 8, h: 6 })]), 'wacom-pro-pen-2', [/mobile ?studio ?pro ?16/i, /dth-?w16/i], { rings: [ring(-203, 0, 12, 'wheel', false)] }),
  display('wacom-one-13', 'Wacom', 'One 13 (Display)', 357, 225, 293, 165, [], 'wacom-pen', [/wacom one ?1[23]/i, /dtc-?133/i], { color: '#3a3f48' }),
  // XP-Pen
  pad('xppen-deco-01-v2', 'XP-Pen', 'Deco 01 V2', 340, 215, 254, 159, keysOf(column(8, -150, -84, 84, { w: 9, h: 8 })), 'xp-pen-x3', [/deco ?01/i, /deco ?l\b/i, /deco ?m\b/i], { color: '#26282e' }),
  pad('xppen-deco-pro-m', 'XP-Pen', 'Deco Pro M', 360, 224, 254, 143, keysOf([...column(4, -160, -84, -40, { w: 9, h: 8 }), ...column(4, -160, 40, 84, { w: 9, h: 8 })]), 'xp-pen-x3', [/deco ?pro ?(?:m|medium)/i, /deco ?pro\b(?! ?s)/i], { rings: [ring(-160, 0, 15, 'dial')], color: '#26282e' }),
  pad('xppen-deco-pro-s', 'XP-Pen', 'Deco Pro S', 310, 190, 203, 114, keysOf([...column(3, -140, -64, -34, { w: 9, h: 8 }), ...column(3, -140, 34, 64, { w: 9, h: 8 })]), 'xp-pen-x3', [/deco ?pro ?(?:s|small)/i], { rings: [ring(-140, 0, 14, 'dial')], color: '#26282e' }),
  display('xppen-artist-12', 'XP-Pen', 'Artist 12 (2. Gen)', 330, 210, 262, 148, keysOf(column(6, -156, -60, 60, { w: 8, h: 6 })), 'xp-pen-x3', [/artist ?(?:12|13)/i], { color: '#2c2f36' }),
  display('xppen-artist-16-pro', 'XP-Pen', 'Artist Pro 16', 430, 270, 344, 194, keysOf(column(8, -205, -80, 80, { w: 8, h: 6 })), 'xp-pen-x3', [/artist ?(?:pro ?)?16/i], { rings: [ring(-205, -104, 10, 'dial', false)], color: '#2c2f36' }),
  display('xppen-artist-22', 'XP-Pen', 'Artist 22', 545, 336, 477, 268, keysOf([...column(8, -258, -118, -26, { w: 8, h: 6 }), ...column(8, -258, 26, 118, { w: 8, h: 6 })]), 'xp-pen-x3', [/artist ?22/i], { rings: [ring(-258, 0, 12, 'dial', false)], color: '#2c2f36' }),
  // Huion
  pad('huion-inspiroy-h640p', 'Huion', 'Inspiroy H640P', 262, 168, 160, 100, keysOf(column(6, -116, -50, 50, { w: 8, h: 8 })), 'huion-pw517', [/h640p?/i, /inspiroy.*q11k|inspiroy.*h?64/i], { color: '#2a2c32', areaX: 14 }),
  pad('huion-inspiroy-h950p', 'Huion', 'Inspiroy H950P', 333, 199, 220, 137, keysOf(column(8, -150, -74, 74, { w: 9, h: 8 })), 'huion-pw517', [/h950p?/i, /h1060p/i], { color: '#2a2c32', areaX: 14 }),
  pad('huion-inspiroy-dial', 'Huion', 'Inspiroy Dial (Q620M)', 330, 210, 254, 159, keysOf([...column(4, -150, -80, -34, { w: 9, h: 8 }), ...column(4, -150, 34, 80, { w: 9, h: 8 })]), 'huion-pw517', [/q620m/i, /inspiroy ?dial/i, /\bq11k/i], { rings: [ring(-150, 0, 14, 'dial')], color: '#2a2c32', areaX: 14 }),
  display('huion-kamvas-13', 'Huion', 'Kamvas 13', 360, 218, 294, 165, keysOf(column(6, -168, -56, 56, { w: 8, h: 6 })), 'huion-pw517', [/kamvas ?13/i, /gt-?133/i], { color: '#2d3037' }),
  display('huion-kamvas-16-pro', 'Huion', 'Kamvas Pro 16', 420, 258, 344, 194, keysOf(column(8, -197, -80, 80, { w: 8, h: 6 })), 'huion-pw517', [/kamvas ?(?:pro ?)?16/i, /gt-?156/i], { color: '#2d3037' }),
  display('huion-kamvas-22', 'Huion', 'Kamvas 22', 548, 340, 477, 268, keysOf(column(10, -262, -120, 120, { w: 8, h: 6 })), 'huion-pw517', [/kamvas ?22/i, /gt-?221/i], { color: '#2d3037' }),
  // Others
  pad('gaomon-s620', 'Gaomon', 'S620', 262, 180, 165, 103, keysOf(column(4, -112, -44, 44, { w: 8, h: 8 })), 'gaomon-pen', [/s620/i, /gaomon.*s?6/i], { color: '#25272d', areaX: 14 }),
  pad('gaomon-m10k-pro', 'Gaomon', 'M10K Pro', 340, 220, 254, 159, keysOf(column(10, -150, -84, 84, { w: 8, h: 7 })), 'gaomon-pen', [/m10k/i, /gaomon/i], { color: '#25272d' }),
  display('gaomon-pd1161', 'Gaomon', 'PD1161 (Display)', 350, 215, 256, 144, keysOf(column(8, -163, -64, 64, { w: 7, h: 6 })), 'gaomon-pen', [/pd ?1161|pd ?1560/i], { color: '#2d3037' }),
  slate('surface-pro', 'Microsoft', 'Surface Pro / Laptop Studio', 292, 201, 'surface-pen', [/surface/i]),
  slate('lenovo-yoga', 'Lenovo', 'Yoga / ThinkPad X1 (Active Pen)', 305, 215, 'lenovo-active-pen', [/lenovo|yoga|thinkpad|elan/i]),
  slate('dell-xps-2in1', 'Dell', 'XPS 2-in-1 / Latitude (Active Pen)', 300, 207, 'dell-active-pen', [/dell|latitude|xps/i]),
  slate('samsung-galaxy-book', 'Samsung', 'Galaxy Book (S Pen)', 305, 205, 's-pen', [/galaxy ?book|samsung|s ?pen/i]),
  slate('generic-slate', 'Allgemein', 'Touch-Display mit Stift (Apple-Stil)', 260, 190, 'generic-stylus', [/apple|pencil/i]),
  {
    id: GENERIC_TABLET_ID, brand: 'Allgemein', name: 'Beliebiges Tablett (8 Tasten, Ring)', kind: 'pad',
    body: body(330, 210, 8), area: { w: 240, h: 150, x: 14, y: 0 },
    keys: keysOf([...column(4, -150, -80, -34, { w: 9, h: 8 }), ...column(4, -150, 34, 80, { w: 9, h: 8 })]),
    rings: [ring(-150, 0, 15)], pen: 'generic-pen', color: WACOM_BLACK, match: [],
  },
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

/** Every control a tablet model has, in the order the dialog lists them. */
export const tabletModelControls = (model: TabletModel): Array<{ id: string; label: string }> => {
  const controls: Array<{ id: string; label: string }> = model.keys.map((key) => ({ id: key.id, label: key.label }))
  for (const ring of model.rings) {
    controls.push({ id: ring.up, label: ring.kind === 'ring' ? 'Touch-Ring hoch' : ring.kind === 'dial' ? 'Drehrad rechts' : 'Rad hoch' })
    controls.push({ id: ring.down, label: ring.kind === 'ring' ? 'Touch-Ring runter' : ring.kind === 'dial' ? 'Drehrad links' : 'Rad runter' })
    if (ring.button) controls.push({ id: ring.button, label: 'Taste in der Mitte' })
  }
  return controls
}
