// Ink of a note page for the website viewer: reads the saved drawing the way the app does (readSavedInkStrokes,
// sections, symbol and figure paths) and paints it with the app's own pen code (drawInkStroke, drawPaperBackground).
import { readConstructionLayers } from '../lib/constructionLayers'
import { getConstructionView, setConstructionView } from '../lib/inkConstruction'
import { readSavedInkStrokes } from '../lib/inkDocument'
import { noteTextFieldsAfterSectionMoves, noteTextFieldTopPx, type NoteTextField } from '../lib/noteTextField'
import { deserializeSections, expandSection, sectionPoint, strokeTop, type InkSection } from '../lib/inkSections'
import { createMarkerCoverage, drawInkStroke, inkStrokeNeedsMarkerCoverage, FILL_BRUSH, type InkPaintStroke } from '../lib/inkStrokePaint'
import { isMathFigureId, mathFigurePaths } from '../lib/mathFigures'
import { drawPaperBackground, isPaperStyle } from '../lib/paperStyles'
import type { PaperStyle } from '../types'
import type { StrokePoint } from '../../../src/types'
import { ART_SYMBOL_PATHS } from './symbols'

export const INK_SMOOTHING = 0.68
const BRUSH_IDS = new Set<string>(['fineliner', 'pencil', 'marker', 'paintbrush', 'calligraphy', 'highlighter', 'watercolor', 'spray', FILL_BRUSH])
const EFFECT_IDS = new Set<string>(['solid', 'rainbow', 'aurora', 'sunset', 'ocean', 'gold', 'silver', 'neon'])
const SYMBOL_IDS = new Set<string>(Object.keys(ART_SYMBOL_PATHS))
const MAX_STROKES = 400_000
const MAX_POINTS = 6_000_000
const MAX_CANVAS_PIXELS = 36_000_000
const MAX_CANVAS_EDGE = 16_000

export type ViewStroke = Omit<InkPaintStroke, 'points'> & {
  points: StrokePoint[]
  symbolId?: string
  figureId?: string
  figureParams?: Record<string, number>
  graphPaths?: readonly string[]
}

export type ViewSectionBand = { top: number; bodyTop: number; left: number; width: number; title: string; depth: number }

/** The ink of one sheet in the sheet's own pixels: strokes are 0-1 of `width` x `height`. */
export type ViewInk = {
  width: number
  height: number
  strokes: ViewStroke[]
  /** Collapsed sections are shown open; their bands are drawn as thin headers. */
  sections: ViewSectionBand[]
  paperStyle: PaperStyle | null
  pointCount: number
  /** Where each placed picture sits on the open sheet (top edge in page widths): moved with the ink, folded ones restored. */
  pictureTops: Record<string, number>
  /** The note's text boxes after the sections opened: each moved with the ink, one folded away at its stored place. */
  textFields: readonly NoteTextField[]
}

/** A placed picture of the note: `top` and `bottom` edges in page widths, like a worksheet placement. */
export type ViewPictureSpan = { id: string; top: number; bottom: number }

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const finite = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)

const parseStrokes = (value: unknown): ViewStroke[] => readSavedInkStrokes(value, '#20222b', { clampToSheet: false }, {
  symbolIds: SYMBOL_IDS,
  brushIds: BRUSH_IDS,
  effectIds: EFFECT_IDS,
}) as unknown as ViewStroke[]

/** The SVG paths of a stamp (symbol, math figure, function graph), or undefined for a pen stroke. */
export const stampPaths = (stroke: ViewStroke): readonly string[] | undefined => {
  const graph = (stroke as { graphPaths?: readonly string[] }).graphPaths
  if (graph?.length) return graph
  if (isMathFigureId(stroke.figureId)) {
    const paths = mathFigurePaths(stroke.figureId, stroke.figureParams)
    if (paths.length) return paths
  }
  return stroke.symbolId ? ART_SYMBOL_PATHS[stroke.symbolId] : undefined
}

const scaleEdges = (sections: InkSection<ViewStroke>[], factor: number) => {
  for (const section of sections) {
    section.top.y *= factor
    section.bodyTop.y *= factor
  }
}

/**
 * Opens every collapsed section (the page shows everything it holds); returns the live strokes and the grown height.
 * Placed pictures ride along like the board's unfold does it (DrawingBoard pictureStandIn): each is a two-point stroke
 * for the length of the expand, and one folded away in a section (`hidden.pictures`) comes back at its stored place.
 */
export const openSections = (
  strokes: ViewStroke[],
  sections: InkSection<ViewStroke>[],
  width: number,
  height: number,
  pictures: readonly ViewPictureSpan[] = [],
  fields: readonly NoteTextField[] = [],
) => {
  const standIn = (id: string, top: number, bottom: number) => ({
    sheetPictureId: id,
    points: [sectionPoint(0.5, top), sectionPoint(0.5, Math.max(top, bottom))],
  }) as unknown as ViewStroke
  const fieldStandIn = (id: string, top: number) => ({
    sheetTextFieldId: id,
    points: [sectionPoint(0.5, top), sectionPoint(0.5, top)],
  }) as unknown as ViewStroke
  const idOf = (stroke: ViewStroke) => (stroke as { sheetPictureId?: string }).sheetPictureId
  const fieldIdOf = (stroke: ViewStroke) => (stroke as { sheetTextFieldId?: string }).sheetTextFieldId
  const known = new Set(pictures.map((picture) => picture.id))
  // Text boxes on the handwriting sheet stand in by their top edge, the desktop's rule (noteTextFieldTopPx); a box on a PDF page (side, form) never moves.
  const onSheet = fields.filter((field) => !field.side && !field.form)
  const knownFields = new Set(onSheet.map((field) => field.id))
  let live = [
    ...strokes,
    ...pictures.map((picture) => standIn(picture.id, picture.top * width / height, picture.bottom * width / height)),
    ...onSheet.map((field) => fieldStandIn(field.id, noteTextFieldTopPx(field, { width, height }) / height)),
  ]
  let sheetHeight = height
  for (let guard = 0; guard < 400; guard += 1) {
    const next = sections.find((section) => section.collapsed && section.hidden)
    if (!next) break
    const grow = next.hidden!.heightPx
    const grown = sheetHeight + grow
    // The caller of expandSection grows the sheet first: every live point keeps its pixel, so its fraction shrinks.
    const factor = sheetHeight / grown
    for (const stroke of live) for (const point of stroke.points) point.y *= factor
    scaleEdges(sections, factor)
    sheetHeight = grown
    const hidden = next.hidden!
    if (hidden.pictures?.length) {
      hidden.strokes = [...hidden.strokes, ...hidden.pictures.filter((picture) => known.has(picture.id)).map((picture) => standIn(picture.id, picture.y, picture.y))]
      delete hidden.pictures
    }
    if (hidden.textFields?.length) {
      hidden.strokes = [...hidden.strokes, ...hidden.textFields.filter((field) => knownFields.has(field.id)).map((field) => fieldStandIn(field.id, field.y))]
      delete hidden.textFields
    }
    live = expandSection(live, sections, next, { width, height: sheetHeight }, (visit) => live.forEach(visit), (stroke, points) => ({ ...stroke, points }))
  }
  const pictureTops: Record<string, number> = {}
  const fieldTops: Record<string, number> = {}
  for (const stroke of live) {
    const id = idOf(stroke)
    if (id) pictureTops[id] = strokeTop(stroke) * sheetHeight / width
    const fieldId = fieldIdOf(stroke)
    if (fieldId) fieldTops[fieldId] = strokeTop(stroke) * sheetHeight
  }
  // Tops are sheet px (the rule's 0.5 px tolerance needs real px, unlike the picture tops in page widths).
  const textFields = noteTextFieldsAfterSectionMoves(fields, fieldTops, { width, height: sheetHeight })
  return { strokes: live.filter((stroke) => !idOf(stroke) && !fieldIdOf(stroke)), height: sheetHeight, pictureTops, textFields }
}

/**
 * The layers of a drawing document, as the note's author left them: a hidden layer stays hidden and a layer keeps its
 * colour. The viewer has no layer panel, so the saved visibility is what a reader sees. Layers of several documents
 * (the page and its side pages) are merged by id, the first one wins.
 */
export const adoptConstructionLayers = (raw: unknown) => {
  const saved = raw && typeof raw === 'object' ? (raw as { constructionLayers?: unknown }).constructionLayers : undefined
  if (!Array.isArray(saved) || !saved.length) return
  const known = getConstructionView().layers
  const fresh = readConstructionLayers(saved)
    .filter((layer) => !known.some((have) => have.id === layer.id))
    .map((layer) => ({ id: layer.id, visible: layer.visible, color: layer.color }))
  if (fresh.length) setConstructionView({ layers: [...known, ...fresh] })
}

/** The page's drawing document -> strokes ready to paint. Never throws: a bad document gives null. */
export const buildViewInk = (
  raw: unknown,
  paperStyle?: unknown,
  pictures: readonly ViewPictureSpan[] = [],
  fields: readonly NoteTextField[] = [],
): ViewInk | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const doc = raw as Record<string, unknown>
  if (!Array.isArray(doc.strokes)) return null
  adoptConstructionLayers(doc)
  if (doc.strokes.length > MAX_STROKES) throw new Error('Zu viele Striche')
  let width = clamp(finite(doc.sourceWidth, 900), 100, 8000)
  let height = clamp(finite(doc.sourceHeight, 1273), 100, 40_000)
  let strokes = parseStrokes(doc.strokes)
  let sections: InkSection<ViewStroke>[] = []
  try {
    sections = deserializeSections<ViewStroke>(doc.sections, parseStrokes)
  } catch {
    sections = []
  }
  let pictureTops: Record<string, number> = {}
  let textFields = fields
  if (sections.length) {
    const opened = openSections(strokes, sections, width, height, pictures, fields)
    strokes = opened.strokes
    height = opened.height
    pictureTops = opened.pictureTops
    textFields = opened.textFields
  }
  let pointCount = 0
  for (const stroke of strokes) pointCount += stroke.points.length
  if (pointCount > MAX_POINTS) throw new Error('Zu viele Punkte')
  const style = isPaperStyle(paperStyle) ? paperStyle : isPaperStyle(doc.paperStyle) ? doc.paperStyle : null
  const bands = sections.map((section): ViewSectionBand => ({
    top: section.top.y,
    bodyTop: section.bodyTop.y,
    left: section.left,
    width: section.width,
    title: section.title,
    depth: section.parentId ? 1 : 0,
  }))
  width = Math.max(1, width)
  return { width, height, strokes, sections: bands, paperStyle: style, pointCount, pictureTops, textFields }
}

/** Bitmap size for a canvas shown at `cssWidth` x `cssHeight`, kept inside what browsers can allocate. */
export const bitmapSize = (cssWidth: number, cssHeight: number, dpr: number) => {
  let wb = Math.max(1, Math.round(cssWidth * dpr))
  let hb = Math.max(1, Math.round(cssHeight * dpr))
  const shrink = Math.min(1, MAX_CANVAS_EDGE / Math.max(wb, hb), Math.sqrt(MAX_CANVAS_PIXELS / (wb * hb)))
  if (shrink < 1) {
    wb = Math.max(1, Math.floor(wb * shrink))
    hb = Math.max(1, Math.floor(hb * shrink))
  }
  return { width: wb, height: hb }
}

export const sizeCanvas = (canvas: HTMLCanvasElement, cssWidth: number, cssHeight: number, dpr: number) => {
  const size = bitmapSize(cssWidth, cssHeight, dpr)
  if (canvas.width !== size.width) canvas.width = size.width
  if (canvas.height !== size.height) canvas.height = size.height
  canvas.style.width = `${cssWidth}px`
  canvas.style.height = `${cssHeight}px`
  return size
}

export const paintPaper = (canvas: HTMLCanvasElement, style: PaperStyle, cssWidth: number, cssHeight: number, dpr: number) => {
  const size = sizeCanvas(canvas, cssWidth, cssHeight, dpr)
  const context = canvas.getContext('2d')
  if (!context) return
  context.clearRect(0, 0, size.width, size.height)
  drawPaperBackground(context, size.width, size.height, style, 0)
}

/** Strokes in sheet fractions onto a canvas covering `fractionHeight` of the sheet height from the top (default all). */
export const paintStrokes = (
  canvas: HTMLCanvasElement,
  strokes: readonly ViewStroke[],
  cssWidth: number,
  cssHeight: number,
  dpr: number,
  sourceWidth: number,
  smoothing = INK_SMOOTHING,
) => {
  const size = sizeCanvas(canvas, cssWidth, cssHeight, dpr)
  const context = canvas.getContext('2d')
  if (!context) return 0
  context.clearRect(0, 0, size.width, size.height)
  const coverage = strokes.some((stroke) => inkStrokeNeedsMarkerCoverage({ ...stroke, symbolPaths: stampPaths(stroke) })) ? createMarkerCoverage(size.width, size.height) : null
  const options = coverage ? { coverage, stamp: true } : undefined
  let painted = 0
  for (const stroke of strokes) {
    try {
      drawInkStroke(context, { ...stroke, symbolPaths: stampPaths(stroke) }, size.width, size.height, smoothing, 1, sourceWidth, 0, stroke.points.length, options)
      painted += 1
    } catch {
      // One bad stroke never stops the page.
    }
  }
  return painted
}

export const paintInk = (canvas: HTMLCanvasElement, ink: ViewInk, cssWidth: number, dpr: number) => (
  paintStrokes(canvas, ink.strokes, cssWidth, cssWidth * ink.height / ink.width, dpr, ink.width)
)
