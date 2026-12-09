/**
 * A construction drawing (mm) as ink strokes on a sheet (normalised 0–1 points), at true size.
 *
 * Scale: the drafting tools' paper (lib/draftingTools.ts: the 900 source px column is 210 mm). x is normalised by the
 * sheet width; y uses the same screen millimetre, so a circle stays round on a sheet that is not 900 × 1273
 * (the compass does the same, see compassRadiiNorm).
 *
 * The strokes use only fields every app already knows: result strokes are plain ink, construction strokes carry
 * `construction: true` and `layerId` like the compass's helper lines.
 */
import type { StrokePoint } from '../../../../src/types'
import { type DraftingDisplay, pxPerMmOnDisplay } from '../draftingTools'
import type { ConstructionDrawing, DrawItem, MmPoint } from './drawing'

export const AI_CONSTRUCTION_LAYER_NAME = 'KI-Konstruktion'

export type ConstructionInkStroke = {
  points: StrokePoint[]
  baseWidth: number
  pressureEnabled: false
  color: string
  purpose: 'art'
  brush: 'fineliner'
  colorEffect: 'solid'
  opacity: 1
  construction?: true
  layerId?: string
}

export type ConstructionInkOptions = {
  /** Where the centre of the drawing goes (normalised sheet point). */
  center: { x: number; y: number }
  sourceWidth: number
  sourceHeight: number
  /** On-screen size of the sheet; the same aspect as the source when left out. */
  display?: DraftingDisplay
  /** 1 = true size. Smaller only when the user chose to shrink a construction that does not fit. */
  scale?: number
  pen: { color: string; width: number }
  construction: { layerId: string; color: string }
  /** Time stamp of the first point (ms). */
  time?: number
}

/** Normalised units per paper millimetre, per axis. */
export const normPerMm = (sourceWidth: number, sourceHeight: number, display?: DraftingDisplay) => {
  const box = { width: Math.max(1, display?.width ?? sourceWidth), height: Math.max(1, display?.height ?? sourceHeight) }
  const screenPxPerMm = pxPerMmOnDisplay(sourceWidth, box)
  return { x: screenPxPerMm / box.width, y: screenPxPerMm / box.height }
}

/** Maps drawing millimetres to sheet coordinates around `center`. */
export const drawingMapper = (drawing: ConstructionDrawing, options: Pick<ConstructionInkOptions, 'center' | 'sourceWidth' | 'sourceHeight' | 'display' | 'scale'>) => {
  const per = normPerMm(options.sourceWidth, options.sourceHeight, options.display)
  const scale = options.scale ?? 1
  const cx = (drawing.bounds.minX + drawing.bounds.maxX) / 2
  const cy = (drawing.bounds.minY + drawing.bounds.maxY) / 2
  return (p: MmPoint) => ({ x: options.center.x + (p.x - cx) * scale * per.x, y: options.center.y + (p.y - cy) * scale * per.y })
}

/** Sheet-normalised size of the whole drawing. */
export const drawingExtent = (drawing: ConstructionDrawing, options: Pick<ConstructionInkOptions, 'sourceWidth' | 'sourceHeight' | 'display' | 'scale'>) => {
  const per = normPerMm(options.sourceWidth, options.sourceHeight, options.display)
  const scale = options.scale ?? 1
  return { width: drawing.width * scale * per.x, height: drawing.height * scale * per.y }
}

const strokeWidth = (item: DrawItem, pen: number) => (
  item.kind === 'label' ? Math.max(1, pen * 0.85) : item.role === 'construction' ? Math.max(1, pen * 0.7) : pen
)

/** The strokes in drawing order, with the element index of each (for step-by-step reveal). */
export const constructionInk = (drawing: ConstructionDrawing, options: ConstructionInkOptions): Array<{ stroke: ConstructionInkStroke; element: number }> => {
  const map = drawingMapper(drawing, options)
  const start = options.time ?? 0
  let clock = start
  return drawing.items.map((item) => {
    const points: StrokePoint[] = item.points.map((p) => {
      const at = map(p)
      clock += 4
      return { x: at.x, y: at.y, t: clock, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' }
    })
    const construction = item.role === 'construction'
    const stroke: ConstructionInkStroke = {
      points,
      baseWidth: strokeWidth(item, options.pen.width),
      pressureEnabled: false,
      color: construction ? options.construction.color : options.pen.color,
      purpose: 'art',
      brush: 'fineliner',
      colorEffect: 'solid',
      opacity: 1,
      ...(construction ? { construction: true as const, layerId: options.construction.layerId } : {}),
    }
    clock += 40
    return { stroke, element: item.element }
  })
}

/** Largest scale (≤ 1, in 5 % steps) at which the drawing fits into `room` (mm); 1 when it fits already. */
export const fitScale = (drawing: ConstructionDrawing, room: { width: number; height: number }): number => {
  if (drawing.width <= room.width && drawing.height <= room.height) return 1
  const exact = Math.min(room.width / Math.max(drawing.width, 1e-6), room.height / Math.max(drawing.height, 1e-6))
  return Math.max(0.05, Math.floor(exact * 20) / 20)
}
