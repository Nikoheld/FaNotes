/**
 * Who can paint a part of the note afresh.
 *
 * The canvases on screen hold a bitmap made for the current zoom. A picture of a selected area should be sharp at any
 * zoom, so the parts that own a canvas (the PDF page painter, the ink board, the handwriting of the second pane) offer
 * to paint any window of it again from their own data. A canvas nobody registered is copied the way it is shown.
 */

/** A window of the frame, in fractions (0-1) of the frame's box. */
export type AreaWindow = { left: number; top: number; width: number; height: number }

export type AreaSource = {
  /** The element the window's fractions refer to. */
  frame: () => Element | null
  /** The canvas stands for the whole frame, also where its own bitmap is only a part of it (a PDF page). */
  whole?: boolean
  /** Paints the window into a new canvas of this pixel size; null when there is nothing to paint from yet. */
  paint: (window: AreaWindow, width: number, height: number) => Promise<HTMLCanvasElement | null>
  /** Recognised text of the window, when there is some and it belongs to this window alone. */
  text?: (window: AreaWindow) => string
}

/** A canvas whose picture another registered canvas already contains. */
export const AREA_SKIP = 'skip' as const

const sources = new WeakMap<Element, AreaSource | typeof AREA_SKIP>()

/** Registers a canvas; the returned function takes it back. */
export const registerAreaSource = (element: Element, source: AreaSource | typeof AREA_SKIP): (() => void) => {
  sources.set(element, source)
  return () => { if (sources.get(element) === source) sources.delete(element) }
}

export const areaSourceOf = (element: Element): AreaSource | typeof AREA_SKIP | undefined => sources.get(element)
