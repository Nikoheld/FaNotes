// What a stroke is when two versions of a note are compared (docs/INK_MERGE.md, "When two strokes are the same"). The
// desktop fills in defaults and limits when it reads a page (readSavedInkStrokes in inkDocument.ts) and writes them with
// the next save; the tablet leaves out what it does not set. Compared as they are written, every stroke of a tablet page
// that was saved once on the desktop would be a new one. The tablet uses the same list.

type Json = Record<string, unknown>

/** A number other than 0, else the default. */
const numberOr = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) && value !== 0 ? value : fallback)
const limit = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const filledText = (value: unknown) => typeof value === 'string' && value.length > 0

/** Derived from the other fields at every load (paths of a figure or a graph), or without a meaning in a file. */
const DROPPED = new Set(['liveSheet', 'symbolPaths'])
const PLAIN_FIELDS = new Set(['points', 'baseWidth', 'pressureEnabled', 'purpose', 'colorEffect', 'opacity', 'textureSeed', 'keepColor', 'construction', 'layerId', 'synthesis', 'symbolRotation', 'figurePaths', 'graphPaths'])

/** One point without its place. Fields a point has beside these are not kept by the desktop and do not count. */
const pointForm = (point: Json) => [
  typeof point.t === 'number' && Number.isFinite(point.t) ? point.t : 0,
  limit(numberOr(point.pressure, 0.5), 0, 1),
  limit(numberOr(point.tiltX, 0), -90, 90),
  limit(numberOr(point.tiltY, 0), -90, 90),
  typeof point.pointerType === 'string' ? point.pointerType : 'pen',
]

/** The stroke's fields with the defaults filled in, without its points; null when it is no stroke this version reads. */
export const strokeFields = (stroke: unknown): Json | null => {
  if (!isRecord(stroke) || !Array.isArray(stroke.points) || !stroke.points.length || !stroke.points.every((point) => isRecord(point) && typeof point.x === 'number' && typeof point.y === 'number')) return null
  const [symbol, figure, graph] = [filledText(stroke.symbolId), filledText(stroke.figureId), filledText(stroke.graphExpression) || Array.isArray(stroke.graphPaths)]
  const layer = filledText(stroke.layerId) && (stroke.layerId as string).length <= 64 ? stroke.layerId : undefined
  const form: Json = {}
  for (const [key, value] of Object.entries(stroke)) if (value !== null && value !== undefined && !PLAIN_FIELDS.has(key) && !DROPPED.has(key)) form[key] = value
  form.baseWidth = limit(numberOr(stroke.baseWidth, 4), 0.1, figure || graph ? 320 : symbol ? 180 : 48)
  form.pressureEnabled = stroke.pressureEnabled !== false
  form.purpose = stroke.purpose === 'art' ? 'art' : 'handwriting'
  form.colorEffect = typeof stroke.colorEffect === 'string' ? stroke.colorEffect : 'solid'
  form.opacity = limit(numberOr(stroke.opacity, 1), 0.08, 1)
  form.textureSeed = seedOf(stroke)
  if (stroke.keepColor === true) form.keepColor = true
  if (stroke.construction === true || layer !== undefined) form.construction = true
  if (layer !== undefined) form.layerId = layer
  if (isRecord(stroke.synthesis)) form.synthesis = true
  if (symbol || figure) form.symbolRotation = limit(numberOr(stroke.symbolRotation, 0), -180, 180)
  if (!figure && Array.isArray(stroke.figurePaths) && stroke.figurePaths.length) form.figurePaths = stroke.figurePaths
  if (!filledText(stroke.graphExpression) && Array.isArray(stroke.graphPaths) && stroke.graphPaths.length) form.graphPaths = stroke.graphPaths
  return form
}

/** A missing seed and seed 1 are the same. */
export const seedOf = (stroke: Json) => Math.round(limit(Math.abs(numberOr(stroke.textureSeed, 1)), 1, 2_147_483_647))
export const pointForms = (stroke: Json) => (stroke.points as Json[]).map(pointForm)

/** A coordinate as a file keeps it: within the page, in steps of 1/65535. */
const inPage = (value: unknown) => Math.round(limit(value as number, 0, 1) * 65_535)

/** The whole stroke as one text: equal texts are the same stroke at the same place of the same page. `stable`: JSON with sorted keys. */
export const strokeForm = (stroke: unknown, stable: (value: unknown) => string): string => {
  const fields = strokeFields(stroke)
  if (!fields) return `raw ${stable(stroke)}`
  const record = stroke as Json
  return `${stable(fields)} ${JSON.stringify((record.points as Json[]).map((point) => [inPage(point.x), inPage(point.y), ...pointForm(point)]))}`
}
