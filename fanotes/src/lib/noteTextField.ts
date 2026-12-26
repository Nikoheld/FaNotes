import { keepMarkOnPage } from './noteCanvas'
import { sameNoteTextFieldContent } from '../../electron/noteTextFieldMerge.mjs'
import type { NoteLinkRecord } from './noteLink'

/** A keyboard text box placed on a markdown note or a PDF note. */
export type NoteTextField = {
  id: string
  page: number
  x: number
  y: number
  width: number
  text: string
  fontSize: number
  /** Optional #rrggbb ink colour. Absent means the default dark ink. */
  color?: string
  /** Optional bold weight. Absent means regular. */
  bold?: boolean
  /**
   * Epoch milliseconds of the last edit of this box. Lets two windows, devices
   * or share editors decide which edit of one box is newer. Files from older
   * builds have none, and older builds drop it again when they save.
   */
  updatedAt?: number
  /**
   * Height/width of the sheet that `y` is a fraction of (the sheet's height
   * follows the typed text, so the same fraction means different places on
   * different days). A box with a basis sits `y * aspect` sheet widths from
   * the top, whatever the sheet's height is now. Additive: older builds drop
   * it and read `y` against the current sheet, as they always did. Boxes on a
   * PDF page have none.
   */
  aspect?: number
  /**
   * PDF notes: the box sits on the blank side page of `page` ("Leere Seiten
   * daneben"); x/y/width are fractions of that side page, which has the PDF
   * page's size. Additive: a build that does not know it shows the box at the
   * same spot of the PDF page.
   */
  side?: boolean
  /**
   * PDF notes: the box is fitted to a form field of the page ("Formularfelder"): exact font size, baseline, line
   * distance or character boxes. Additive: x, y, width and fontSize still hold a valid box at about the same
   * place, so a build that does not know `form` (older desktop and Android builds) shows the text there and keeps
   * it; such a build drops the key when it saves, and the box is then an ordinary text box.
   */
  form?: NoteTextFieldForm
}

/**
 * How a box sits in a form field. All positions are fractions of the page as it was shown when the box was
 * placed (the same space as x, y and width).
 */
export type NoteTextFieldForm = {
  /** line: on one printed rule. lines: on a stack of rules. box: inside a rectangle. comb: one character per box. check: a tick. */
  kind: 'line' | 'lines' | 'box' | 'comb' | 'check'
  x: number
  y: number
  w: number
  h: number
  /** Font size in the unit of `fontSize` (px on a page 820 px wide), not limited to whole numbers or to the size ladder. */
  size: number
  /** First text baseline, fraction of the page height (line, lines). */
  baseline?: number
  /** Distance between the printed rules, fraction of the page height (lines). */
  gap?: number
  /** Number of printed rules (lines). */
  count?: number
  /** Number of character boxes (comb). */
  cells?: number
  /** Where the text stands in the field; left when absent. */
  align?: 'center' | 'right'
  /** Name of the AcroForm field the box fills, when the field is a real one. */
  name?: string
}

export const NOTE_TEXT_FIELD_FORM_KINDS = ['line', 'lines', 'box', 'comb', 'check'] as const
/** Smallest and largest exact font size of a fitted box (stored px). */
export const NOTE_TEXT_FIELD_FORM_SIZE_MIN = 4
export const NOTE_TEXT_FIELD_FORM_SIZE_MAX = 96

/** A deleted box. Kept in the payload next to `textFields`, never inside it. */
export type NoteTextFieldTombstone = { id: string; deletedAt: number }

export const NOTE_TEXT_FIELD_FONT_SIZES = [10, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48] as const
export const NOTE_TEXT_FIELD_COLORS = [
  { value: undefined, label: 'Schwarz', css: '#20222b' },
  { value: '#c62f4a', label: 'Rot', css: '#c62f4a' },
  { value: '#c8741a', label: 'Orange', css: '#c8741a' },
  { value: '#1f8a5b', label: 'Grün', css: '#1f8a5b' },
  { value: '#2563c9', label: 'Blau', css: '#2563c9' },
  { value: '#7a4bc4', label: 'Violett', css: '#7a4bc4' },
] as const
/** Page width (layout px) at which a stored font size is shown 1:1 on a PDF. */
export const NOTE_TEXT_FIELD_REFERENCE_PAGE_WIDTH = 820

const COLOR_PATTERN = /^#[0-9a-f]{6}$/iu

const TEXT_FIELD_ID = /^[a-zA-Z0-9._-]{1,96}$/u
export const NOTE_TEXT_FIELD_LIMIT = 200
/** Longest text one box stores; the textarea stops at it, so a paste never snaps back and loses the caret. */
export const NOTE_TEXT_FIELD_MAX_CHARS = 8000
/** Largest epoch millisecond a JS Date can hold; a stamp beyond it is junk. */
const TEXT_FIELD_STAMP_MAX = 8.64e15
const DEFAULT_WIDTH = 0.32
/** Width of a box placed by a click, as a fraction of the page. */
export const NOTE_TEXT_FIELD_DEFAULT_WIDTH = DEFAULT_WIDTH
const DEFAULT_FONT_SIZE = 16

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const clampUnit = (value: unknown, fallback: number) => {
  const number = typeof value === 'number' ? value : Number(value)
  if (!isFiniteNumber(number)) return fallback
  if (number < 0) return 0
  if (number > 1) return 1
  return number
}

const clampWidth = (value: unknown) => {
  const number = typeof value === 'number' ? value : Number(value)
  if (!isFiniteNumber(number)) return DEFAULT_WIDTH
  if (number < 0.12) return 0.12
  if (number > 0.92) return 0.92
  return number
}

/** Sheet height/width a box's `y` was written against; anything implausible is "unknown". */
export const clampAspect = (value: unknown): number | undefined => {
  const number = typeof value === 'number' ? value : Number(value)
  return isFiniteNumber(number) && number >= 0.05 && number <= 200 ? Math.round(number * 1e6) / 1e6 : undefined
}

const clampPage = (value: unknown) => {
  const page = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(page) || page < 1 || page > 10_000) return 1
  return page
}

const clampFontSize = (value: unknown) => {
  const size = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(size) || size < 10 || size > 48) return DEFAULT_FONT_SIZE
  return size
}

/** Epoch milliseconds of an edit or delete. Anything that is not a positive finite number is "unknown". */
const sanitizeStamp = (value: unknown): number | null => (
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= TEXT_FIELD_STAMP_MAX
    ? Math.floor(value)
    : null
)

const roundTo = (value: number, digits: number) => { const factor = 10 ** digits; return Math.round(value * factor) / factor }

/**
 * The fit of a box to a form field, or undefined when it is missing or not usable (the box is then an ordinary
 * text box at x, y, width). Mirrors `sanitizeNoteTextFieldForm` in `electron/famd.cjs`.
 */
export const sanitizeNoteTextFieldForm = (value: unknown): NoteTextFieldForm | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const kind = NOTE_TEXT_FIELD_FORM_KINDS.find((entry) => entry === raw.kind)
  const numbers = [raw.x, raw.y, raw.w, raw.h, raw.size]
  if (!kind || !numbers.every(isFiniteNumber)) return undefined
  const [x, y, w, h, size] = numbers as number[]
  if (x < 0 || x > 1 || y < 0 || y > 1 || !(w > 0) || w > 1 || !(h > 0) || h > 1) return undefined
  if (size < NOTE_TEXT_FIELD_FORM_SIZE_MIN || size > NOTE_TEXT_FIELD_FORM_SIZE_MAX) return undefined
  const baseline = isFiniteNumber(raw.baseline) && raw.baseline >= 0 && raw.baseline <= 1 ? roundTo(raw.baseline, 6) : undefined
  const gap = isFiniteNumber(raw.gap) && raw.gap >= 0.002 && raw.gap <= 0.5 ? roundTo(raw.gap, 6) : undefined
  const count = Number.isSafeInteger(raw.count) && (raw.count as number) >= 1 && (raw.count as number) <= 200 ? raw.count as number : undefined
  const cells = Number.isSafeInteger(raw.cells) && (raw.cells as number) >= 1 && (raw.cells as number) <= 60 ? raw.cells as number : undefined
  if (kind === 'comb' && cells === undefined) return undefined
  if (kind === 'lines' && (gap === undefined || baseline === undefined)) return undefined
  if (kind === 'line' && baseline === undefined) return undefined
  const align = raw.align === 'center' || raw.align === 'right' ? raw.align : undefined
  // eslint-disable-next-line no-control-regex
  const name = typeof raw.name === 'string' && raw.name ? raw.name.replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 200) : ''
  return {
    kind,
    x: roundTo(x, 6),
    y: roundTo(y, 6),
    w: roundTo(w, 6),
    h: roundTo(h, 6),
    size: roundTo(size, 2),
    ...(baseline !== undefined ? { baseline } : {}),
    ...(gap !== undefined ? { gap } : {}),
    ...(count !== undefined ? { count } : {}),
    ...(cells !== undefined ? { cells } : {}),
    ...(align ? { align } : {}),
    ...(name ? { name } : {}),
  }
}

export const newNoteTextFieldId = () => (
  `tf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
)

export const sanitizeNoteTextField = (value: unknown): NoteTextField | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const id = typeof raw.id === 'string' && TEXT_FIELD_ID.test(raw.id) ? raw.id : newNoteTextFieldId()
  const text = typeof raw.text === 'string' ? raw.text.slice(0, NOTE_TEXT_FIELD_MAX_CHARS) : ''
  const color = typeof raw.color === 'string' && COLOR_PATTERN.test(raw.color) ? raw.color.toLowerCase() : undefined
  const updatedAt = sanitizeStamp(raw.updatedAt)
  const aspect = clampAspect(raw.aspect)
  const form = sanitizeNoteTextFieldForm(raw.form)
  return {
    id,
    page: clampPage(raw.page),
    x: clampUnit(raw.x, 0.5),
    y: clampUnit(raw.y, 0.5),
    width: clampWidth(raw.width),
    fontSize: clampFontSize(raw.fontSize),
    text,
    ...(color ? { color } : {}),
    ...(raw.bold === true ? { bold: true } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(aspect !== undefined ? { aspect } : {}),
    ...(raw.side === true ? { side: true } : {}),
    ...(form ? { form } : {}),
  }
}

export const parseNoteTextFields = (value: unknown): NoteTextField[] => {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const fields: NoteTextField[] = []
  for (const entry of value) {
    const field = sanitizeNoteTextField(entry)
    if (!field || seen.has(field.id)) continue
    seen.add(field.id)
    fields.push(field)
    if (fields.length >= NOTE_TEXT_FIELD_LIMIT) break
  }
  return fields
}

/** Deleted boxes from a payload, newest first, one per id. Mirrors `parseNoteTextFieldTombstones` in `electron/famd.cjs`. */
export const parseNoteTextFieldTombstones = (value: unknown): NoteTextFieldTombstone[] => {
  if (!Array.isArray(value)) return []
  const latest = new Map<string, number>()
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const raw = entry as Record<string, unknown>
    if (typeof raw.id !== 'string' || !TEXT_FIELD_ID.test(raw.id)) continue
    const deletedAt = sanitizeStamp(raw.deletedAt)
    if (!deletedAt) continue
    latest.set(raw.id, Math.max(latest.get(raw.id) ?? 0, deletedAt))
  }
  return [...latest]
    .sort((left, right) => right[1] - left[1])
    .slice(0, NOTE_TEXT_FIELD_LIMIT)
    .map(([id, deletedAt]) => ({ id, deletedAt }))
}

const LAST_FONT_SIZE_KEY = 'fanotes-note-text-field-font-size'

const fontSizeStorage = (): Storage | null => {
  try { return globalThis.localStorage ?? null } catch { return null }
}

/** Font size the owner last chose for a text field; new fields start with it. */
export const readLastNoteTextFieldFontSize = (): number => {
  try {
    const raw = fontSizeStorage()?.getItem(LAST_FONT_SIZE_KEY)
    return raw === null || raw === undefined ? DEFAULT_FONT_SIZE : clampFontSize(Number(raw))
  } catch { return DEFAULT_FONT_SIZE }
}

export const rememberNoteTextFieldFontSize = (size: number): void => {
  if (clampFontSize(size) !== size) return
  try { fontSizeStorage()?.setItem(LAST_FONT_SIZE_KEY, String(size)) } catch { /* storage unavailable */ }
}

/** Click point (or the start of a drag) becomes the top-left of a new empty field, kept on the page. */
export const placeNoteTextField = (point: { page: number; x: number; y: number; aspect?: number; side?: boolean; width?: number }): NoteTextField => {
  // A box dragged out on the page gets the width of the drag; a click gets the usual one.
  const width = point.width === undefined ? DEFAULT_WIDTH : clampWidth(point.width)
  const field = sanitizeNoteTextField({
    id: newNoteTextFieldId(),
    page: point.page,
    x: Math.min(clampUnit(point.x, 0.5), 1 - width),
    y: Math.min(clampUnit(point.y, 0.5), 0.92),
    width,
    fontSize: readLastNoteTextFieldFontSize(),
    text: '',
    updatedAt: Date.now(),
    aspect: point.aspect,
    side: point.side,
  })
  if (!field) throw new Error('Das Textfeld konnte nicht gesetzt werden.')
  return field
}

/** A real change of one box stamps it; a patch that changes nothing keeps the box (and its stamp) as it was. */
export const patchNoteTextField = (
  fields: readonly NoteTextField[],
  id: string,
  patch: Partial<Pick<NoteTextField, 'page' | 'x' | 'y' | 'width' | 'text' | 'fontSize' | 'aspect' | 'side'>> & { color?: string | undefined; bold?: boolean | undefined; form?: NoteTextFieldForm | undefined },
  now: number = Date.now(),
): NoteTextField[] => {
  if (patch.fontSize !== undefined) rememberNoteTextFieldFontSize(patch.fontSize)
  // The list is cleaned once; only the patched box is cleaned again. This runs on every keystroke.
  return parseNoteTextFields(fields).map((field) => {
    if (field.id !== id) return field
    const next = sanitizeNoteTextField({ ...field, ...patch, ...(field.form ? { form: movedNoteTextFieldForm(field, patch) } : {}) })
    if (!next || sameNoteTextFieldContent(field, next)) return field
    return { ...next, updatedAt: Math.max(now, (field.updatedAt ?? 0) + 1) }
  })
}

/**
 * The fit of a box after a patch of the box: it moves with the box (same offset), takes a font size chosen in the
 * toolbar as its exact size, and is given up when the box is resized by hand (the width is then the user's).
 */
const movedNoteTextFieldForm = (
  field: NoteTextField,
  patch: { x?: number; y?: number; width?: number; fontSize?: number; side?: boolean; form?: NoteTextFieldForm },
): NoteTextFieldForm | undefined => {
  if ('form' in patch) return patch.form
  const form = field.form
  if (!form) return undefined
  if (patch.width !== undefined && Math.abs(patch.width - field.width) > 1e-6) return undefined
  // Moved onto a blank side page: there is no field there to fit.
  if (patch.side === true) return undefined
  const dx = patch.x !== undefined ? patch.x - field.x : 0
  const dy = patch.y !== undefined ? patch.y - field.y : 0
  const size = patch.fontSize !== undefined && patch.fontSize !== field.fontSize ? patch.fontSize : form.size
  if (!dx && !dy && size === form.size) return form
  const x = Math.max(0, Math.min(1 - form.w, form.x + dx))
  const y = Math.max(0, Math.min(1 - form.h, form.y + dy))
  return {
    ...form,
    x,
    y,
    size,
    ...(form.baseline !== undefined ? { baseline: Math.max(0, Math.min(1, form.baseline + (y - form.y))) } : {}),
  }
}

/**
 * Stored x/y/width are fractions of the painted sheet, the same space as ink.
 * A page grow keeps the box on the same paper instead of stretching it.
 */
export const noteTextFieldsAfterOriginGrow = (
  fields: readonly NoteTextField[],
  prev: { width: number; height: number },
  next: { width: number; height: number; padX?: number; padY?: number },
): readonly NoteTextField[] => {
  const padX = Math.max(0, Number.isFinite(next.padX) ? Number(next.padX) : 0)
  const padY = Math.max(0, Number.isFinite(next.padY) ? Number(next.padY) : 0)
  const prevW = prev.width > 0 ? prev.width : 1
  const nextW = next.width > 0 ? next.width : prevW
  const widthScale = prevW / nextW
  const prevAspect = prev.width > 0 && prev.height > 0 ? prev.height / prev.width : 0
  const nextAspect = clampAspect(next.width > 0 && next.height > 0 ? next.height / next.width : 0)
  let changed = false
  const remapped = fields.map((field) => {
    // y against the sheet as it was laid out before the grow, then against the new one.
    const baseY = noteTextFieldYOnSheet(field, prevAspect)
    const x = keepMarkOnPage(field.x, prev.width, next.width, padX)
    const y = keepMarkOnPage(baseY, prev.height, next.height, padY)
    const width = clampWidth(field.width * widthScale)
    const aspect = nextAspect !== undefined && (field.aspect !== undefined || y !== field.y) ? nextAspect : field.aspect
    if (x === field.x && y === field.y && width === field.width && aspect === field.aspect) return field
    changed = true
    return { ...field, x, y, width, ...(aspect !== undefined ? { aspect } : {}) }
  })
  return changed ? remapped : fields
}

/** The y a box has against a sheet of this height/width ratio: its place on the page does not depend on that ratio. */
export const noteTextFieldYOnSheet = (field: Pick<NoteTextField, 'y' | 'aspect'>, sheetAspect: number): number => {
  if (field.aspect === undefined || !(sheetAspect > 0)) return field.y
  return Math.max(0, Math.min(1, field.y * field.aspect / sheetAspect))
}

/** Layout px from the sheet's top to a box's top edge, on a sheet `width` × `height` layout px: where the layer shows it. */
export const noteTextFieldTopPx = (field: Pick<NoteTextField, 'y' | 'aspect'>, sheet: { width: number; height: number }): number => {
  if (!(sheet.width > 0) || !(sheet.height > 0)) return 0
  return noteTextFieldYOnSheet(field, sheet.height / sheet.width) * sheet.height
}

/**
 * Boxes after a handwriting section edit (insert, height change, move, fold, unfold) moved them with the ink:
 * `tops` holds the new top edge of each moved box, layout px from the top of a sheet `sheet.width` px wide and
 * `sheet.height` px tall. Only `y` changes, measured against the box's basis (`aspect`; a box without one gets the
 * sheet's). A box that now sits lower than its basis reaches gets a taller basis, so `y` stays 0–1 and the box
 * keeps its place. The text and every other field stay as they are. Returns `fields` itself when nothing moved.
 */
export const noteTextFieldsAfterSectionMoves = (
  fields: readonly NoteTextField[],
  tops: Readonly<Record<string, number>>,
  sheet: { width: number; height: number },
): readonly NoteTextField[] => {
  if (!(sheet.width > 0) || !(sheet.height > 0)) return fields
  let changed = false
  const next = fields.map((field) => {
    const top = Object.prototype.hasOwnProperty.call(tops, field.id) ? tops[field.id] : undefined
    // A box on a PDF page (side page, form fit) is never on a handwriting sheet.
    if (top === undefined || !Number.isFinite(top) || field.side || field.form) return field
    const px = Math.max(0, top)
    // Where it is shown now: a box the edit did not move keeps its stored y (and its missing basis) untouched.
    if (Math.abs(px - noteTextFieldTopPx(field, sheet)) < 0.5) return field
    let aspect = field.aspect ?? clampAspect(sheet.height / sheet.width)
    let y: number
    if (aspect === undefined) {
      y = Math.min(1, px / sheet.height)
    } else {
      y = px / (aspect * sheet.width)
      if (y > 1) {
        aspect = clampAspect(Math.ceil((px / sheet.width) * 1e6) / 1e6) ?? aspect
        y = Math.min(1, px / (aspect * sheet.width))
      }
    }
    if (Math.abs(y - field.y) < 1e-9 && aspect === field.aspect) return field
    changed = true
    return { ...field, y, ...(aspect !== undefined ? { aspect } : {}) }
  })
  return changed ? next : fields
}

/**
 * The places of `placed` (a copy of the boxes a layout moved: page grow, section edit, basis stamp) taken onto
 * `current`, the newest boxes, by id. Only x, y, width and the basis of y (`aspect`) come over, y and its basis always
 * together; the text, style and stamp of `current` stay, so a copy one keystroke older never takes back typed text.
 * A box only `current` has (added meanwhile) stays as it is; a box only `placed` has (deleted meanwhile) stays gone.
 * Returns `current` itself when nothing changes.
 */
export const takeNoteTextFieldPlaces = (
  current: readonly NoteTextField[],
  placed: readonly NoteTextField[],
): readonly NoteTextField[] => {
  const byId = new Map(placed.map((field) => [field.id, field]))
  let changed = false
  const next = current.map((field) => {
    const moved = byId.get(field.id)
    if (!moved || (moved.x === field.x && moved.y === field.y && moved.width === field.width && moved.aspect === field.aspect)) return field
    changed = true
    const { aspect: _stale, ...rest } = field
    return { ...rest, x: moved.x, y: moved.y, width: moved.width, ...(moved.aspect !== undefined ? { aspect: moved.aspect } : {}) }
  })
  return changed ? next : current
}

type MarkPlace = { x: number; y: number; width?: number; aspect?: number }
/**
 * Where the links and boxes stood before the ink board grew the page (`from`), and where they stand on it (`to`). Goes with the
 * save of that page: a version of another device with the page as it was can have replaced the file meanwhile.
 */
export type GrownMarks = Record<'links' | 'fields', { id: string; from: { x: number; y: number }[]; to: MarkPlace }[]>

/** The marks and their places before one more grow, added to the ones already known (id -> places). */
export const rememberGrownPlaces = (known: Map<string, { x: number; y: number }[]>, before: readonly (MarkPlace & { id: string })[], after: readonly (MarkPlace & { id: string })[]) => {
  for (const mark of before) {
    const now = after.find((candidate) => candidate.id === mark.id)
    if (now && !samePlace(mark, now)) known.set(mark.id, [...(known.get(mark.id) ?? []).filter((place) => !samePlace(place, now)), { x: mark.x, y: mark.y }])
  }
}
export const samePlace = (left: { x: number; y: number }, right: { x: number; y: number }) => Math.abs(left.x - right.x) < 1e-6 && Math.abs(left.y - right.y) < 1e-6
export const grownPlaces = (known: Map<string, { x: number; y: number }[]>, marks: readonly (MarkPlace & { id: string })[]): GrownMarks['links'] => (
  marks.flatMap((mark) => {
    const from = known.get(mark.id)
    return from ? [{ id: mark.id, from, to: { x: mark.x, y: mark.y, ...(mark.width !== undefined ? { width: mark.width } : {}), ...(mark.aspect !== undefined ? { aspect: mark.aspect } : {}) } }] : []
  })
)

/**
 * Comes with new places of boxes or links that must not be written yet, because the opened page grew on screen only.
 * `savePage` saves the grown page; called with the first write of the boxes or links.
 */
export type HeldPlaces = {
  savePage: () => void
  /** Boxes and links as the file has them, moved to where the grown page shows them. */
  placeFields: (fields: readonly NoteTextField[]) => readonly NoteTextField[]
  placeLinks: (links: readonly NoteLinkRecord[]) => readonly NoteLinkRecord[]
}

/**
 * Give boxes without a basis the one of the sheet they are on now (y is a
 * fraction of it). Called before the sheet can change, so old files get
 * their basis as soon as the owner starts to edit.
 */
export const noteTextFieldsWithBasis = (fields: readonly NoteTextField[], sheetAspect: number): readonly NoteTextField[] => {
  const aspect = clampAspect(sheetAspect)
  if (aspect === undefined || fields.every((field) => field.aspect !== undefined)) return fields
  return fields.map((field) => (field.aspect === undefined ? { ...field, aspect } : field))
}

/** Next/previous step of the font-size ladder; unknown sizes snap to the nearest rung first. */
export const stepNoteTextFieldFontSize = (size: number, direction: 1 | -1): number => {
  const sizes = NOTE_TEXT_FIELD_FONT_SIZES
  let nearest = 0
  for (let index = 1; index < sizes.length; index += 1) {
    if (Math.abs(sizes[index] - size) < Math.abs(sizes[nearest] - size)) nearest = index
  }
  const exact = sizes[nearest] === size
  const target = exact ? nearest + direction : (direction > 0 ? (sizes[nearest] > size ? nearest : nearest + 1) : (sizes[nearest] < size ? nearest : nearest - 1))
  return sizes[Math.max(0, Math.min(sizes.length - 1, target))]
}

/** A PDF page (or, with `side`, the blank side page beside it) on screen. */
export type NoteTextFieldPageRect = { page: number; side?: boolean; left: number; top: number; width: number; height: number }

/**
 * Map a client point to a page fraction. A point outside every page (gutter,
 * margin, drag past the edge) snaps to the nearest page instead of page 1.
 */
export const noteTextFieldPointFromRects = (
  rects: readonly NoteTextFieldPageRect[],
  clientX: number,
  clientY: number,
): { page: number; side?: boolean; x: number; y: number } | null => {
  let best: NoteTextFieldPageRect | null = null
  let bestDistance = Infinity
  for (const rect of rects) {
    if (!(rect.width > 0) || !(rect.height > 0)) continue
    const dx = Math.max(rect.left - clientX, 0, clientX - (rect.left + rect.width))
    const dy = Math.max(rect.top - clientY, 0, clientY - (rect.top + rect.height))
    const distance = dy * 4 + dx
    if (distance < bestDistance) {
      best = rect
      bestDistance = distance
    }
  }
  if (!best) return null
  return {
    page: best.page,
    ...(best.side ? { side: true } : {}),
    x: clampUnit((clientX - best.left) / best.width, 0),
    y: clampUnit((clientY - best.top) / best.height, 0),
  }
}

/** Where inside a box the pointer took hold of it: pointer minus box origin, as fractions of the box's page. */
export type NoteTextFieldGrab = { dx: number; dy: number; width: number }

export const noteTextFieldGrab = (
  rects: readonly NoteTextFieldPageRect[],
  field: Pick<NoteTextField, 'page' | 'x' | 'y' | 'width' | 'side'>,
  clientX: number,
  clientY: number,
): NoteTextFieldGrab | null => {
  const own = rects.find((rect) => rect.page === field.page && Boolean(rect.side) === Boolean(field.side) && rect.width > 0 && rect.height > 0)
  if (own) {
    return { dx: (clientX - own.left) / own.width - field.x, dy: (clientY - own.top) / own.height - field.y, width: field.width }
  }
  const point = noteTextFieldPointFromRects(rects, clientX, clientY)
  return point ? { dx: point.x - field.x, dy: point.y - field.y, width: field.width } : null
}

/**
 * Where a dragged box goes. The page is the one under the box's top middle, not
 * under the pointer: between a PDF page and its side page the box changes sides
 * when most of it is over the other one, and the handle above a box at a page's
 * top edge never pulls it to the page before. It always lands inside the width.
 */
export const noteTextFieldMoveTarget = (
  rects: readonly NoteTextFieldPageRect[],
  grab: NoteTextFieldGrab,
  clientX: number,
  clientY: number,
): { page: number; side: boolean; x: number; y: number } | null => {
  const under = noteTextFieldPointFromRects(rects, clientX, clientY)
  if (!under) return null
  const rectOf = (point: { page: number; side?: boolean }) => (
    rects.find((rect) => rect.page === point.page && Boolean(rect.side) === Boolean(point.side) && rect.width > 0)!
  )
  const held = rectOf(under)
  const middle = clientX + (grab.width / 2 - grab.dx) * held.width
  const top = clientY - grab.dy * held.height
  const target = noteTextFieldPointFromRects(rects, middle, top)!
  const rect = rectOf(target)
  return {
    page: target.page,
    side: Boolean(target.side),
    x: Math.max(0, Math.min(1 - grab.width, (clientX - rect.left) / rect.width - grab.dx)),
    y: Math.max(0, Math.min(0.97, target.y)),
  }
}

/**
 * Runs text box jobs (writes and re-reads) one after the other. A job starts
 * only when every earlier job has finished, and `run` resolves with that job's
 * result, so a caller that awaits it knows nothing is still in flight before it.
 */
export type SerialJobQueue = {
  /** `write` jobs count as unsaved work while they are queued or running. */
  run: (job: () => Promise<boolean>, write?: boolean) => Promise<boolean>
  /** Queued or running write jobs. */
  writes: () => number
  /** Resolves after everything queued so far (false when the last job failed). Never rejects. */
  drained: () => Promise<boolean>
}

export const createSerialJobQueue = (): SerialJobQueue => {
  let tail: Promise<boolean> = Promise.resolve(true)
  let writes = 0
  return {
    run: (job, write = true) => {
      if (write) writes += 1
      const result = tail.then(job)
      tail = result.catch(() => false)
      return result.finally(() => { if (write) writes -= 1 })
    },
    writes: () => writes,
    drained: () => tail,
  }
}

/**
 * The box Tab / Shift+Tab moves to from `id`: boxes in reading order (page, then
 * top to bottom, then left to right), no wrap-around. Null at either end, so the
 * key keeps its normal meaning there.
 */
export const adjacentNoteTextField = (fields: readonly NoteTextField[], id: string, direction: 1 | -1): NoteTextField | null => {
  const ordered = [...fields].sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : 1))
  const index = ordered.findIndex((field) => field.id === id)
  if (index < 0) return null
  return ordered[index + direction] ?? null
}
