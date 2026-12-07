// Construction layers: a note can keep several groups of helper lines ("Konstruktion 1", "Hilfslinien", "Lösung"),
// each with a name, an optional colour, a visibility, a lock and an order.
//
// Format (docs/FANOTE_FORMAT.md, "Construction layers"):
//   - The drawing document holds `constructionLayers: [{ id, name, color?, visible, locked, order }]` and
//     `activeConstructionLayer: id`. Both are missing in a note that never used layers.
//   - A stroke on a layer is `{ construction: true, layerId }`. `construction: true` always stays, so an app or a
//     version that does not know layers still draws and keeps the stroke as an ordinary construction stroke.
//   - A construction stroke without `layerId` (everything drawn before layers) belongs to the default layer
//     `DEFAULT_CONSTRUCTION_LAYER_ID`.
//   - `visible` in the file is the default a viewer (the website viewer, another device that never toggled the layer)
//     starts with. What this device currently shows is a view state (see `readLayerView`): toggling it never
//     changes the note, never marks it modified and is not synced.

import { DEFAULT_CONSTRUCTION_LAYER_ID, normalizeConstructionColor } from './inkConstruction'

export { DEFAULT_CONSTRUCTION_LAYER_ID }
export const MAX_CONSTRUCTION_LAYERS = 32
const MAX_ID = 64
const MAX_NAME = 60

export type ConstructionLayer = {
  id: string
  name: string
  /** `#rrggbb`; missing means the construction colour of the drafting settings. */
  color?: string
  visible: boolean
  locked: boolean
  order: number
}

export const defaultConstructionLayer = (): ConstructionLayer => ({
  id: DEFAULT_CONSTRUCTION_LAYER_ID, name: '', visible: true, locked: false, order: 0,
})

const cleanName = (value: unknown) => (typeof value === 'string' ? value.replace(/[\r\n\t]+/gu, ' ').trim().slice(0, MAX_NAME) : '')

/** Layers out of a saved drawing, validated. Never empty; sorted by order; ids unique. */
export const readConstructionLayers = (value: unknown): ConstructionLayer[] => {
  const entries: Array<{ layer: ConstructionLayer; order: number; index: number }> = []
  const seen = new Set<string>()
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (!entry || typeof entry !== 'object' || entries.length >= MAX_CONSTRUCTION_LAYERS) continue
      const raw = entry as Record<string, unknown>
      const id = typeof raw.id === 'string' ? raw.id : ''
      if (!id || id.length > MAX_ID || seen.has(id)) continue
      seen.add(id)
      const color = typeof raw.color === 'string' && /^#[\da-f]{6}$/iu.test(raw.color) ? raw.color.toLowerCase() : undefined
      const order = Number(raw.order)
      entries.push({
        layer: { id, name: cleanName(raw.name), ...(color ? { color } : {}), visible: raw.visible !== false, locked: raw.locked === true, order: 0 },
        order: Number.isFinite(order) ? order : entries.length,
        index: entries.length,
      })
    }
  }
  // The stored order wins; equal or missing orders keep the file's list order.
  entries.sort((left, right) => left.order - right.order || left.index - right.index)
  const layers = entries.map((entry, index) => ({ ...entry.layer, order: index }))
  return layers.length ? layers : [defaultConstructionLayer()]
}

/**
 * The layers a page has: the saved list plus an implicit layer for every `layerId` a stroke uses that the list
 * lacks (an older app saved strokes without the list). The default layer exists whenever a construction stroke
 * has no layer id.
 */
export const reconcileConstructionLayers = (
  saved: readonly ConstructionLayer[],
  strokes: ReadonlyArray<{ construction?: boolean; layerId?: string }>,
): ConstructionLayer[] => {
  const layers = saved.map((layer) => ({ ...layer }))
  const known = new Set(layers.map((layer) => layer.id))
  let needsDefault = false
  for (const stroke of strokes) {
    if (stroke.construction !== true) continue
    if (!stroke.layerId) needsDefault = true
    else if (!known.has(stroke.layerId) && layers.length < MAX_CONSTRUCTION_LAYERS) {
      known.add(stroke.layerId)
      layers.push({ id: stroke.layerId, name: '', visible: true, locked: false, order: layers.length })
    }
  }
  if (needsDefault && !known.has(DEFAULT_CONSTRUCTION_LAYER_ID)) {
    layers.unshift({ ...defaultConstructionLayer(), order: 0 })
    layers.forEach((layer, index) => { layer.order = index })
  }
  return layers
}

/** The layer id a stroke belongs to; unknown or missing ids resolve to the default layer, then to the first one. */
export const layerIdOfStroke = (layers: readonly ConstructionLayer[], stroke: { layerId?: string }): string => {
  if (stroke.layerId && layers.some((layer) => layer.id === stroke.layerId)) return stroke.layerId
  if (layers.some((layer) => layer.id === DEFAULT_CONSTRUCTION_LAYER_ID)) return DEFAULT_CONSTRUCTION_LAYER_ID
  return layers[0]?.id ?? DEFAULT_CONSTRUCTION_LAYER_ID
}

export const newLayerId = (layers: readonly ConstructionLayer[]): string => {
  const used = new Set(layers.map((layer) => layer.id))
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const id = `l${Math.random().toString(36).slice(2, 8)}`
    if (!used.has(id)) return id
  }
  return `l${Date.now().toString(36)}`
}

/** True when the page needs no layer fields: the implicit default layer, untouched, and no stroke on another layer. */
export const isPlainLayerSet = (
  layers: readonly ConstructionLayer[],
  activeId: string,
  strokes: ReadonlyArray<{ layerId?: string }>,
): boolean => {
  if (strokes.some((stroke) => stroke.layerId && stroke.layerId !== DEFAULT_CONSTRUCTION_LAYER_ID)) return false
  if (layers.length !== 1) return false
  const [layer] = layers
  return layer.id === DEFAULT_CONSTRUCTION_LAYER_ID && layer.name === '' && !layer.color && layer.visible && !layer.locked
    && (activeId === DEFAULT_CONSTRUCTION_LAYER_ID || activeId === '')
}

/** The document fields to save; `{}` for a note that never used layers, so such a note's file does not change. */
export const constructionLayerFields = (
  layers: readonly ConstructionLayer[],
  activeId: string,
  strokes: ReadonlyArray<{ layerId?: string }>,
): { constructionLayers?: ConstructionLayer[]; activeConstructionLayer?: string } => {
  if (isPlainLayerSet(layers, activeId, strokes)) return {}
  return {
    constructionLayers: layers.map((layer, index) => ({
      id: layer.id,
      name: layer.name,
      ...(layer.color ? { color: layer.color } : {}),
      visible: layer.visible,
      locked: layer.locked,
      order: index,
    })),
    activeConstructionLayer: layers.some((layer) => layer.id === activeId) ? activeId : layers[0]?.id,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Per-device view state: which layers this device shows. Stored in localStorage by note key, never in the note.

const VIEW_KEY = 'fanotes.constructionLayerView.v1'
const MAX_VIEW_NOTES = 300
type ViewMap = Record<string, Record<string, boolean>>

const storage = (): Storage | null => {
  try { return globalThis.localStorage ?? null } catch { return null }
}

const readViewMap = (): ViewMap => {
  try {
    const parsed: unknown = JSON.parse(storage()?.getItem(VIEW_KEY) ?? '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as ViewMap : {}
  } catch { return {} }
}

/** Visibility this device chose for the layers of a note; empty when it never toggled one. */
export const readLayerView = (noteKey: string): Record<string, boolean> => {
  const entry = readViewMap()[noteKey]
  if (!entry || typeof entry !== 'object') return {}
  const out: Record<string, boolean> = {}
  for (const [id, visible] of Object.entries(entry)) if (typeof visible === 'boolean' && id !== '__proto__') out[id] = visible
  return out
}

export const writeLayerView = (noteKey: string, visibility: Readonly<Record<string, boolean>>) => {
  const store = storage()
  if (!store || !noteKey) return
  try {
    const map = readViewMap()
    delete map[noteKey]
    map[noteKey] = { ...visibility }
    const keys = Object.keys(map)
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_VIEW_NOTES))) delete map[key]
    store.setItem(VIEW_KEY, JSON.stringify(map))
  } catch { /* a full or blocked storage only loses the view state */ }
}

/** The layers with this device's view state applied. */
export const applyLayerView = (layers: readonly ConstructionLayer[], view: Readonly<Record<string, boolean>>): ConstructionLayer[] => (
  layers.map((layer) => (typeof view[layer.id] === 'boolean' ? { ...layer, visible: view[layer.id] } : layer))
)

export const layerVisibility = (layers: readonly ConstructionLayer[]): Record<string, boolean> => (
  Object.fromEntries(layers.map((layer) => [layer.id, layer.visible]))
)

// ---------------------------------------------------------------------------------------------------------------
// Pure edits. Each returns a new list.

export const addLayer = (layers: readonly ConstructionLayer[], name: string): { layers: ConstructionLayer[]; id: string } | null => {
  if (layers.length >= MAX_CONSTRUCTION_LAYERS) return null
  const id = newLayerId(layers)
  return { id, layers: [...layers, { id, name: cleanName(name), visible: true, locked: false, order: layers.length }] }
}

export const patchLayer = (layers: readonly ConstructionLayer[], id: string, patch: Partial<Omit<ConstructionLayer, 'id' | 'order'>>): ConstructionLayer[] => (
  layers.map((layer) => {
    if (layer.id !== id) return layer
    const next = { ...layer, ...patch }
    if ('name' in patch) next.name = cleanName(patch.name)
    if ('color' in patch) {
      if (patch.color) next.color = normalizeConstructionColor(patch.color)
      else delete next.color
    }
    return next
  })
)

export const moveLayer = (layers: readonly ConstructionLayer[], id: string, toIndex: number): ConstructionLayer[] => {
  const from = layers.findIndex((layer) => layer.id === id)
  if (from < 0) return layers.slice()
  const list = layers.slice()
  const [item] = list.splice(from, 1)
  list.splice(Math.max(0, Math.min(list.length, toIndex)), 0, item)
  return list.map((layer, index) => ({ ...layer, order: index }))
}

export const removeLayer = (layers: readonly ConstructionLayer[], id: string): ConstructionLayer[] => (
  layers.filter((layer) => layer.id !== id).map((layer, index) => ({ ...layer, order: index }))
)

export const setAllVisible = (layers: readonly ConstructionLayer[], visible: boolean): ConstructionLayer[] => (
  layers.map((layer) => (layer.visible === visible ? layer : { ...layer, visible }))
)

/** The layer after or before `id` in the list, wrapping around. */
export const neighbourLayerId = (layers: readonly ConstructionLayer[], id: string, step: 1 | -1): string => {
  if (!layers.length) return id
  const index = layers.findIndex((layer) => layer.id === id)
  return layers[(Math.max(0, index) + step + layers.length) % layers.length].id
}

// ---------------------------------------------------------------------------------------------------------------
// Hit tests: hidden and locked layers can be neither erased nor selected.

type LayerStroke = { construction?: boolean; layerId?: string }

/** Whether eraser and lasso must leave a stroke alone: a construction stroke on a hidden or locked layer, or while all construction is hidden. */
export const strokeIsProtected = (
  stroke: LayerStroke,
  layers: readonly ConstructionLayer[],
  allVisible = true,
): boolean => {
  if (stroke.construction !== true) return false
  if (!allVisible) return true
  const id = layerIdOfStroke(layers, stroke)
  const layer = layers.find((candidate) => candidate.id === id)
  return Boolean(layer && (layer.locked || !layer.visible))
}

/** True when any layer would protect a stroke, so the hit tests can skip all the work otherwise. */
export const layersProtectAnything = (layers: readonly ConstructionLayer[], allVisible = true): boolean => (
  !allVisible || layers.some((layer) => layer.locked || !layer.visible)
)

/**
 * Runs an eraser over the strokes it may touch and keeps protected strokes exactly as they are.
 * `erase` gets the unprotected strokes and returns them (the same array when nothing changed) with erased strokes
 * removed or replaced by pieces. Pieces take their place before the next surviving stroke.
 */
export const eraseSkippingProtected = <T extends object>(
  strokes: readonly T[],
  isProtected: (stroke: T) => boolean,
  erase: (open: T[]) => T[],
): T[] => {
  if (!strokes.some(isProtected)) return erase(strokes as T[])
  const open = strokes.filter((stroke) => !isProtected(stroke))
  const result = erase(open)
  if (result === open) return strokes as T[]
  const original = new Set<T>(open)
  const survivors = new Set<T>(result.filter((stroke) => original.has(stroke)))
  const out: T[] = []
  let at = 0
  for (const stroke of strokes) {
    if (isProtected(stroke)) { out.push(stroke); continue }
    if (!survivors.has(stroke)) {
      // An erased stroke: the pieces that took its place come here.
      while (at < result.length && !original.has(result[at])) out.push(result[at++])
      continue
    }
    while (at < result.length && result[at] !== stroke) out.push(result[at++])
    out.push(stroke)
    at += 1
  }
  while (at < result.length) out.push(result[at++])
  return out
}

/** Indexes without the strokes the lasso must not select. */
export const selectableIndexes = <T extends LayerStroke>(
  strokes: readonly T[],
  indexes: readonly number[],
  layers: readonly ConstructionLayer[],
  allVisible = true,
): number[] => (layersProtectAnything(layers, allVisible)
  ? indexes.filter((index) => !strokeIsProtected(strokes[index] ?? {}, layers, allVisible))
  : indexes.slice())

/** Moves strokes onto a layer (`construction` and `layerId` together) and colours them with it. */
export const assignStrokesToLayer = <T extends LayerStroke & { color: string }>(
  strokes: readonly T[],
  indexes: ReadonlySet<number> | readonly number[],
  layerId: string,
  color: string,
): T[] => {
  const picked = indexes instanceof Set ? indexes : new Set(indexes as readonly number[])
  return strokes.map((stroke, index) => (picked.has(index) ? { ...stroke, construction: true, layerId, color } : stroke))
}

export const countStrokesPerLayer = (strokes: readonly LayerStroke[], layers: readonly ConstructionLayer[]): Record<string, number> => {
  const counts: Record<string, number> = {}
  for (const stroke of strokes) {
    if (stroke.construction !== true) continue
    const id = layerIdOfStroke(layers, stroke)
    counts[id] = (counts[id] ?? 0) + 1
  }
  return counts
}

/** Deletes a layer's strokes (no `moveTo`) or moves them to another layer. */
export const dropLayerStrokes = <T extends LayerStroke & { color: string }>(
  strokes: readonly T[],
  layers: readonly ConstructionLayer[],
  id: string,
  moveTo: { id: string; color: string } | null,
): T[] => strokes.flatMap((stroke) => {
  if (stroke.construction !== true || layerIdOfStroke(layers, stroke) !== id) return [stroke]
  return moveTo ? [{ ...stroke, layerId: moveTo.id, color: moveTo.color }] : []
})
