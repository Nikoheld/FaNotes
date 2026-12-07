// Construction strokes ("Konstruktionsfarbe"): helper lines of a geometry drawing. They are
// ordinary strokes tagged `construction: true`. Their colour and visibility are a view setting
// of this app: the stored stroke is never changed or deleted by hiding or recolouring.
// Files keep the flag and a fallback `color` (the colour at drawing time), so Android and the
// web app still show the stroke; unknown fields pass through there unchanged.

/** Light grey that stays readable on white paper and on the dark and OLED themes. */
export const DEFAULT_CONSTRUCTION_COLOR = '#9aa3b0'

/** Id of the layer a construction stroke without `layerId` belongs to (lib/constructionLayers.ts). */
export const DEFAULT_CONSTRUCTION_LAYER_ID = 'construction'

/** What painting and exports need of a layer. */
export type ConstructionLayerView = { id: string; visible: boolean; color?: string }

export type ConstructionView = { visible: boolean; color: string; layers: readonly ConstructionLayerView[] }

const HEX = /^#[\da-f]{6}$/iu

export const normalizeConstructionColor = (value: unknown): string => (
  typeof value === 'string' && HEX.test(value) ? value.toLowerCase() : DEFAULT_CONSTRUCTION_COLOR
)

let view: ConstructionView = { visible: true, color: DEFAULT_CONSTRUCTION_COLOR, layers: [] }
const listeners = new Set<() => void>()

const sameLayers = (left: readonly ConstructionLayerView[], right: readonly ConstructionLayerView[]) => (
  left === right || (left.length === right.length && left.every((layer, index) => (
    layer.id === right[index].id && layer.visible === right[index].visible && layer.color === right[index].color
  )))
)

/** The layer of a construction stroke: its own, else the default layer, else the first. Null without layers. */
export const constructionLayerOf = (layerId: string | undefined, layers: readonly ConstructionLayerView[] = view.layers): ConstructionLayerView | null => (
  layers.find((layer) => layer.id === layerId)
  ?? layers.find((layer) => layer.id === DEFAULT_CONSTRUCTION_LAYER_ID)
  ?? layers[0]
  ?? null
)

export const getConstructionView = (): ConstructionView => view

export const setConstructionView = (next: Partial<ConstructionView>) => {
  const merged: ConstructionView = {
    visible: next.visible ?? view.visible,
    color: next.color === undefined ? view.color : normalizeConstructionColor(next.color),
    layers: next.layers ?? view.layers,
  }
  if (merged.visible === view.visible && merged.color === view.color && sameLayers(merged.layers, view.layers)) return
  view = merged
  listeners.forEach((listener) => listener())
}

export const subscribeConstructionView = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * What to paint for a stroke: `null` when it is a hidden construction stroke,
 * otherwise the stroke with the current construction colour (the same object
 * for every other stroke).
 */
export const resolveConstructionStroke = <T extends { construction?: boolean; color: string; layerId?: string }>(stroke: T): T | null => {
  if (stroke.construction !== true) return stroke
  if (!view.visible) return null
  const layer = view.layers.length ? constructionLayerOf(stroke.layerId) : null
  if (layer && !layer.visible) return null
  const color = layer?.color ?? view.color
  return stroke.color === color ? stroke : { ...stroke, color }
}
