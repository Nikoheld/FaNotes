/**
 * One page in, form fields out. Pure and synchronous: the worker (pdfFormWorker.ts) and the node check
 * (scripts/check-pdf-form-fields.mjs) call the same two functions.
 *
 * Sources in order of trust, merged and deduplicated: AcroForm widgets, vector geometry with the text's
 * underscores and dot leaders, and for scans the bitmap.
 */
import { acroFormFields, type PdfFormAnnotation } from './acro'
import { exerciseFields } from './exercises'
import { detectFields } from './detect'
import { readRasterGeometry, type RasterInput } from './raster'
import { readVectorGeometry, type PdfFormGlyphWidths, type PdfFormOpCodes, type PdfFormOperatorList, type PdfFormTextItem } from './vector'
import { PDF_FORM_MAX_FIELDS_PER_PAGE, PDF_FORM_MIN_CONFIDENCE, type PdfFormField, type PdfFormRect, type RawFormField } from './types'

export type PdfFormPageInput = {
  page: number
  /** Turn (degrees clockwise) of the page the fields are read at: the page's own /Rotate plus the viewer's turn. */
  quarter: number
  /** Size of the page in points at that turn. */
  width: number
  height: number
  /** `viewport.transform` at scale 1 and that turn. */
  base: number[]
  operators: PdfFormOperatorList | null
  glyphWidths?: PdfFormGlyphWidths
  ops: PdfFormOpCodes
  text: PdfFormTextItem[]
  annotations: PdfFormAnnotation[]
}

export type PdfFormPageResult = {
  fields: PdfFormField[]
  /** The page is a scan and nothing was found in its vectors or text: its bitmap is worth reading. */
  wantsRaster: boolean
}

const quarterTurns = (quarter: number) => ((Math.round(quarter / 90) % 4) + 4) % 4

/** A point of the page shown at `quarter` in unrotated page space (same convention as pdfSidePages.unrotatePagePoint). */
const unrotate = (u: number, v: number, quarter: number): [number, number] => {
  switch (quarterTurns(quarter)) {
    case 1: return [v, 1 - u]
    case 2: return [1 - u, 1 - v]
    case 3: return [1 - v, u]
    default: return [u, v]
  }
}

const round = (value: number) => Math.round(value * 1e6) / 1e6
const clamp01 = (value: number) => Math.max(0, Math.min(1, value))

const finish = (raw: RawFormField, page: number, quarter: number, width: number, height: number, em: number): PdfFormField | null => {
  const x0 = clamp01(raw.x / width)
  const y0 = clamp01(raw.y / height)
  const x1 = clamp01((raw.x + raw.w) / width)
  const y1 = clamp01((raw.y + raw.h) / height)
  if (!(x1 - x0 > 0.004) || !(y1 - y0 > 0.002)) return null
  const view: PdfFormRect = { x: round(x0), y: round(y0), w: round(x1 - x0), h: round(y1 - y0) }
  const [ax, ay] = unrotate(x0, y0, quarter)
  const [bx, by] = unrotate(x1, y1, quarter)
  const rect: PdfFormRect = { x: round(Math.min(ax, bx)), y: round(Math.min(ay, by)), w: round(Math.abs(bx - ax)), h: round(Math.abs(by - ay)) }
  return {
    page,
    kind: raw.kind,
    rect,
    quarter: quarterTurns(quarter) * 90,
    view,
    ...(raw.baseline !== undefined ? { baseline: round(clamp01(raw.baseline / height)) } : {}),
    ...(raw.lineCount !== undefined ? { lineCount: raw.lineCount } : {}),
    ...(raw.lineGap !== undefined ? { lineGap: round(raw.lineGap / height) } : {}),
    ...(raw.cells !== undefined ? { cells: raw.cells } : {}),
    ...(raw.room !== undefined ? { room: round(raw.room / height) } : {}),
    ...(raw.exerciseSize ? { exerciseSize: raw.exerciseSize } : {}),
    em: Math.round(em * 10) / 10,
    source: raw.source,
    confidence: Math.round(raw.confidence * 100) / 100,
    ...(raw.acro ? { acro: raw.acro } : {}),
  }
}

const intersection = (a: RawFormField, b: RawFormField) => (
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
)

const isLine = (field: RawFormField) => field.kind === 'line' || field.kind === 'lines'

/** Stronger sources first; a weaker field that lies on a kept one is dropped. */
export const mergeFormFields = (lists: readonly RawFormField[][]): RawFormField[] => {
  const rank = (field: RawFormField) => (field.source === 'acro' ? 3 : field.source === 'raster' ? 1 : 2)
  const all = lists.flat().filter((field) => field.confidence >= PDF_FORM_MIN_CONFIDENCE && field.w > 0 && field.h > 0)
  all.sort((a, b) => rank(b) - rank(a) || b.confidence - a.confidence)
  const kept: RawFormField[] = []
  for (const field of all) {
    const clash = kept.some((other) => {
      if (isLine(field) && isLine(other) && field.baseline !== undefined && other.baseline !== undefined && field.kind === 'line' && other.kind === 'line') {
        // The same rule found twice (underscores over a drawn line).
        const shared = Math.min(field.x + field.w, other.x + other.w) - Math.max(field.x, other.x)
        return Math.abs(field.baseline - other.baseline) < 3.5 && shared > Math.min(field.w, other.w) * 0.6
      }
      const shared = intersection(field, other)
      return shared > 0 && shared >= Math.min(field.w * field.h, other.w * other.h) * 0.3
    })
    if (!clash) kept.push(field)
  }
  return kept
}

/** Reading order: top to bottom in rows, left to right inside a row. */
const readingOrder = (fields: PdfFormField[]): PdfFormField[] => (
  [...fields].sort((a, b) => {
    const ay = a.view.y + a.view.h
    const by = b.view.y + b.view.h
    // Two fields share a row when their lower edges are closer than half the lower of the two.
    if (Math.abs(ay - by) > Math.min(a.view.h, b.view.h, 0.03) * 0.5) return ay - by
    return a.view.x - b.view.x
  })
)

const finishAll = (raws: RawFormField[], input: { page: number; quarter: number; width: number; height: number; em: number }): PdfFormField[] => {
  if (raws.length > PDF_FORM_MAX_FIELDS_PER_PAGE) return []
  const fields: PdfFormField[] = []
  for (const raw of raws) {
    const field = finish(raw, input.page, input.quarter, input.width, input.height, input.em)
    if (field) fields.push(field)
  }
  // Preserve list order down each column. Other fields keep their usual row order.
  const exercises = fields.filter((field) => field.exerciseSize)
  const ordered = readingOrder(fields)
  let index = 0
  return ordered.map((field) => field.exerciseSize ? exercises[index++] : field)
}

export const analyzePdfFormPage = (input: PdfFormPageInput): PdfFormPageResult => {
  const width = Math.max(1, input.width)
  const height = Math.max(1, input.height)
  const acro = acroFormFields(input.annotations, input.base, width, height)
  const geometry = readVectorGeometry({ operators: input.operators, glyphWidths: input.glyphWidths, ops: input.ops, text: input.text, base: input.base, width, height })
  const guessed = detectFields(geometry, 'vector')
  const exercises = geometry.overflow ? [] : exerciseFields(geometry, geometry.spans)
  const merged = mergeFormFields([acro, guessed, exercises])
  return {
    fields: finishAll(merged, { page: input.page, quarter: input.quarter, width, height, em: geometry.textHeight }),
    wantsRaster: geometry.scanLike && guessed.length === 0,
  }
}

export type PdfFormRasterInput = { page: number; quarter: number; bitmap: RasterInput; /** Fields already known (AcroForm widgets). */ known?: PdfFormField[] }

export const analyzePdfFormRaster = (input: PdfFormRasterInput): PdfFormField[] => {
  const { pageWidth: width, pageHeight: height } = input.bitmap
  const geometry = readRasterGeometry(input.bitmap)
  const found = detectFields(geometry, 'raster')
  const known: RawFormField[] = (input.known ?? []).map((field) => ({
    kind: field.kind, x: field.view.x * width, y: field.view.y * height, w: field.view.w * width, h: field.view.h * height,
    ...(field.baseline !== undefined ? { baseline: field.baseline * height } : {}),
    ...(field.lineCount !== undefined ? { lineCount: field.lineCount } : {}),
    ...(field.lineGap !== undefined ? { lineGap: field.lineGap * height } : {}),
    ...(field.cells !== undefined ? { cells: field.cells } : {}),
    ...(field.room !== undefined ? { room: field.room * height } : {}),
    source: field.source, confidence: field.confidence, ...(field.acro ? { acro: field.acro } : {}),
  }))
  return finishAll(mergeFormFields([known, found]), { page: input.page, quarter: input.quarter, width, height, em: geometry.textHeight })
}
