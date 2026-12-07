// Construction strokes ("Konstruktionsfarbe"): helper lines of a geometry drawing. They are
// ordinary strokes tagged `construction: true`. Their colour and visibility are a view setting
// of this app: the stored stroke is never changed or deleted by hiding or recolouring.
// Files keep the flag and a fallback `color` (the colour at drawing time), so Android and the
// web app still show the stroke; unknown fields pass through there unchanged.

/** Light grey that stays readable on white paper and on the dark and OLED themes. */
export const DEFAULT_CONSTRUCTION_COLOR = '#9aa3b0'

export type ConstructionView = { visible: boolean; color: string }

const HEX = /^#[\da-f]{6}$/iu

export const normalizeConstructionColor = (value: unknown): string => (
  typeof value === 'string' && HEX.test(value) ? value.toLowerCase() : DEFAULT_CONSTRUCTION_COLOR
)

let view: ConstructionView = { visible: true, color: DEFAULT_CONSTRUCTION_COLOR }
const listeners = new Set<() => void>()

export const getConstructionView = (): ConstructionView => view

export const setConstructionView = (next: Partial<ConstructionView>) => {
  const merged: ConstructionView = {
    visible: next.visible ?? view.visible,
    color: next.color === undefined ? view.color : normalizeConstructionColor(next.color),
  }
  if (merged.visible === view.visible && merged.color === view.color) return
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
export const resolveConstructionStroke = <T extends { construction?: boolean; color: string }>(stroke: T): T | null => {
  if (stroke.construction !== true) return stroke
  if (!view.visible) return null
  return stroke.color === view.color ? stroke : { ...stroke, color: view.color }
}
