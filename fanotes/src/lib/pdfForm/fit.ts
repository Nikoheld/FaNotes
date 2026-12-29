/**
 * From a detected form field to a text box that sits in it exactly, and the layout of typed text inside such a
 * box. The screen (NoteTextFieldLayer), the hover ghost and the PDF export all use `layoutFormText`, so the text
 * is in the same place everywhere.
 *
 * Units: "stored px" are the unit of a text box's font size, px on a page 820 px wide
 * (NOTE_TEXT_FIELD_REFERENCE_PAGE_WIDTH). The layout works in stored px from the top left corner of the page.
 */
import {
  NOTE_TEXT_FIELD_FORM_SIZE_MAX,
  NOTE_TEXT_FIELD_FORM_SIZE_MIN,
  NOTE_TEXT_FIELD_REFERENCE_PAGE_WIDTH,
  newNoteTextFieldId,
  sanitizeNoteTextField,
  type NoteTextField,
  type NoteTextFieldForm,
} from '../noteTextField'
import type { PdfFormField } from './types'

const UNIT = NOTE_TEXT_FIELD_REFERENCE_PAGE_WIDTH
export const FORM_CHECK_MARK = '✓'
/** Where the baseline lies in a line box: half the line height plus this share of the font size (the export's convention). */
export const FORM_BASELINE_SHIFT = 0.32
const LINE_HEIGHT = 1.25

/** Size of the page as shown at the field's turn, in points. */
export type FormPageSize = { widthPt: number; heightPt: number }

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))

/** The layout mode of a detected field. */
const layoutKind = (field: PdfFormField): NoteTextFieldForm['kind'] => {
  if (field.kind === 'acro') return field.acro?.type === 'comb' ? 'comb' : field.acro?.type === 'checkbox' || field.acro?.type === 'radio' ? 'check' : 'box'
  if (field.kind === 'cell') return 'box'
  if (field.kind === 'checkbox') return 'check'
  return field.kind
}

/** The exact fit of a box to `field` on a page of this size. */
export const fitFormField = (field: PdfFormField, page: FormPageSize): NoteTextFieldForm => {
  const widthPt = Math.max(1, page.widthPt)
  const heightPt = Math.max(1, page.heightPt)
  const px = UNIT / widthPt
  const em = clamp(field.em ?? 11, 6, 24)
  const kind = layoutKind(field)
  const { x, y, w, h } = field.view
  const heightOf = h * heightPt
  const store = (sizePt: number) => Math.round(clamp(sizePt * px, NOTE_TEXT_FIELD_FORM_SIZE_MIN, NOTE_TEXT_FIELD_FORM_SIZE_MAX) * 100) / 100
  const name = field.acro?.name ? { name: field.acro.name } : {}
  const align = field.acro?.align === 'center' || field.acro?.align === 'right' ? { align: field.acro.align } : {}
  if (kind === 'line') {
    const rule = field.baseline ?? y + h
    // About 70 % of the free room above the rule, and not much larger than the page's print.
    const size = field.exerciseSize ?? clamp((field.room ?? h) * heightPt * 0.7, 7, Math.min(16, em * 1.25))
    const baseline = field.exerciseSize ? rule : rule - Math.max(1.2, size * 0.14) / heightPt
    const strip = (size * LINE_HEIGHT) / heightPt
    return { kind, x, y: Math.max(0, baseline - strip * 0.8), w, h: strip, size: store(size), baseline }
  }
  if (kind === 'lines') {
    const gap = field.lineGap ?? h / Math.max(1, field.lineCount ?? 1)
    const size = clamp(gap * heightPt * 0.62, 7, Math.min(16, em * 1.3))
    const baseline = (field.baseline ?? y + gap) - Math.max(1.2, size * 0.14) / heightPt
    return { kind, x, y, w, h, size: store(size), baseline, gap, count: Math.max(1, field.lineCount ?? 1) }
  }
  if (kind === 'comb') {
    const cells = Math.max(1, Math.min(60, field.cells ?? field.acro?.maxLen ?? 1))
    const cell = (w * widthPt) / cells
    return { kind, x, y, w, h, size: store(clamp(Math.min(heightOf * 0.7, cell * 1.15), 6, 18)), cells, ...name }
  }
  if (kind === 'check') {
    return { kind, x, y, w, h, size: store(Math.max(4, Math.min(w * widthPt, heightOf) * 0.8)), ...name }
  }
  // A box: one centred line when it is low, text from the top when it is tall.
  const single = clamp(heightOf * 0.55, 7, Math.min(14, em * 1.25))
  const given = field.acro?.fontSize ?? 0
  let size = heightOf < single * LINE_HEIGHT * 2.6 ? single : clamp(em, 9, 12)
  if (given >= 5 && given <= Math.min(heightOf * 0.8, 16)) size = given
  return { kind: 'box', x, y, w, h, size: store(size), ...align, ...name }
}

/** A new box for `field`, empty and ready for typing (a check box holds its tick). */
export const formFieldTextBox = (field: PdfFormField, page: FormPageSize, id: string = newNoteTextFieldId(), now: number = Date.now()): NoteTextField | null => {
  const form = fitFormField(field, page)
  const aspect = Math.max(0.05, page.heightPt / Math.max(1, page.widthPt))
  const text = form.kind === 'check' ? FORM_CHECK_MARK : ''
  const laid = layoutFormText(form, text || 'x', aspect, approximateMeasure)
  // What a build without `form` shows: a whole-number size, the box's own padding and border, the first
  // baseline where the fitted text has it (1px border, 0.22 em padding, half of the 1.35 em line, 0.32 em).
  const fontSize = clamp(Math.round(form.size), 10, 48)
  const pad = (0.4 * fontSize + 1) / UNIT
  const width = clamp(form.w + pad * 2, 0.12, 0.92)
  return sanitizeNoteTextField({
    id,
    page: field.page,
    x: clamp(form.x - pad, 0, 1 - width),
    y: clamp((laid.firstBaseline - (1.215 * fontSize + 1)) / (UNIT * aspect), 0, 0.97),
    width,
    fontSize,
    text,
    updatedAt: now,
    form,
  })
}

/** True when two fits are the same field: same kind, same place. */
export const sameFormFit = (left: NoteTextFieldForm, right: NoteTextFieldForm): boolean => (
  left.kind === right.kind
  && Math.abs(left.x - right.x) < 0.006
  && Math.abs(left.w - right.w) < 0.012
  && Math.abs((left.baseline ?? left.y + left.h) - (right.baseline ?? right.y + right.h)) < 0.006
)

/**
 * How well a stored fit lies on a field's current fit: 0 when it does not, else a share (0..1) of the overlap.
 * A box typed before the detector changed (open tables, dotted grids, snapping up to 4.5 pt) keeps its old
 * geometry, so the field may sit a few points off; same kind of field (tick or text), most of the width shared,
 * the first line within a few points of the field's own.
 */
export const formFitOverlap = (stored: NoteTextFieldForm, fit: NoteTextFieldForm, page: FormPageSize): number => {
  if ((stored.kind === 'check') !== (fit.kind === 'check')) return 0
  const span = (low: number, size: number, other: number, otherSize: number) => Math.max(0, Math.min(low + size, other + otherSize) - Math.max(low, other))
  const across = span(stored.x, stored.w, fit.x, fit.w) / Math.max(1e-6, Math.min(stored.w, fit.w))
  const down = span(stored.y, stored.h, fit.y, fit.h) / Math.max(1e-6, Math.min(stored.h, fit.h))
  if (across < 0.6 || down < 0.5) return 0
  const first = (form: NoteTextFieldForm) => form.baseline ?? form.y + form.h
  if (Math.abs(first(stored) - first(fit)) * Math.max(1, page.heightPt) > 6) return 0
  return Math.min(1, across) * Math.min(1, down)
}

/** The field fit that best matches a stored box fit: the exact one when there is one, else the best overlap. */
export const bestFormFitIndex = (fits: readonly NoteTextFieldForm[], stored: NoteTextFieldForm, page: FormPageSize): number => {
  const exact = fits.findIndex((fit) => sameFormFit(stored, fit))
  if (exact >= 0) return exact
  let best = -1
  let bestScore = 0
  fits.forEach((fit, index) => {
    const score = formFitOverlap(stored, fit, page)
    if (score > bestScore) { best = index; bestScore = score }
  })
  return best
}

/** The field's box as the page shows it at another turn (degrees, clockwise): `rect` is in unrotated page space. */
const viewAtTurn = (field: PdfFormField, turn: number): { x: number; y: number; w: number; h: number } => {
  const { x, y, w, h } = field.rect
  switch ((((Math.round(turn / 90) % 4) + 4) % 4)) {
    case 1: return { x: 1 - (y + h), y: x, w: h, h: w }
    case 2: return { x: 1 - (x + w), y: 1 - (y + h), w, h }
    case 3: return { x: y, y: 1 - (x + w), w: h, h: w }
    default: return { x, y, w, h }
  }
}

/**
 * A box fitted at another turn of the viewer. A box keeps the fractions of the page it was placed on and does
 * not turn with the view (like every text box of a PDF note), and it does not record the turn it was placed
 * at. So a field also counts as filled when a box of the same kind sits where the field lies at one of the
 * other three turns: same left edge and width, and the box's middle inside the field's height.
 */
const sitsInFieldAtOtherTurn = (form: NoteTextFieldForm, field: PdfFormField): boolean => {
  if (form.kind !== layoutKind(field)) return false
  for (const turn of [0, 90, 180, 270]) {
    if (turn === field.quarter) continue
    const view = viewAtTurn(field, turn)
    const middle = form.y + form.h / 2
    if (Math.abs(form.x - view.x) < 0.012 && Math.abs(form.w - view.w) < 0.02 && middle >= view.y - 0.006 && middle <= view.y + view.h + 0.006) return true
  }
  return false
}

/** The box that already sits in `field`, if any: at the field's current turn exactly, else at another turn (see above). */
export const textBoxOfFormField = (boxes: readonly NoteTextField[], field: PdfFormField, page: FormPageSize): NoteTextField | null => {
  const fit = fitFormField(field, page)
  const candidates = boxes.filter((box) => Boolean(box.form) && !box.side && box.page === field.page)
  return candidates.find((box) => sameFormFit(box.form as NoteTextFieldForm, fit))
    ?? candidates.reduce<{ box: NoteTextField | null; score: number }>((best, box) => {
      const score = formFitOverlap(box.form as NoteTextFieldForm, fit, page)
      return score > best.score ? { box, score } : best
    }, { box: null, score: 0 }).box
    ?? candidates.find((box) => sitsInFieldAtOtherTurn(box.form as NoteTextFieldForm, field))
    ?? null
}

/** True when typing stays on one line and Enter may mean "next field". */
export const formIsSingleLine = (form: NoteTextFieldForm, aspect: number): boolean => {
  if (form.kind === 'line' || form.kind === 'comb' || form.kind === 'check') return true
  if (form.kind === 'lines') return (form.count ?? 1) <= 1
  return form.h * UNIT * aspect < form.size * LINE_HEIGHT * 2.6
}

export type FormMeasure = (text: string, size: number, mono: boolean) => number

/** Width of text when no font is at hand (placing a box, node checks): average advances of a sans face. */
export const approximateMeasure: FormMeasure = (text, size, mono) => {
  if (mono) return Array.from(text).length * size * 0.6
  let width = 0
  for (const char of text) width += (char === ' ' || 'ijl.,:;!|\''.includes(char) ? 0.28 : 'mwMW'.includes(char) ? 0.85 : char >= 'A' && char <= 'Z' ? 0.67 : 0.54) * size
  return width
}

export type FormTextLine = {
  text: string
  /** Left edge of the text in stored px from the page's left edge. */
  x: number
  /** Baseline in stored px from the page's top edge. */
  baseline: number
  /** Comb: one entry per character, each centred in its box. */
  chars?: Array<{ char: string; x: number }>
}

export type FormTextLayout = {
  /** Font size actually used (the fitted size, or smaller when the text is longer than the field). */
  size: number
  lineHeight: number
  lines: FormTextLine[]
  /** Box the text block occupies, stored px from the page's top left corner. */
  left: number
  top: number
  width: number
  height: number
  /** Padding between `left` and the text. */
  padX: number
  firstBaseline: number
  mono: boolean
  align: 'left' | 'center' | 'right'
  /** Comb: width of one character box. */
  cell?: number
}

/** Greedy word wrap; a word wider than the line breaks anywhere (like `overflow-wrap: anywhere`). */
const wrapText = (text: string, width: number, size: number, measure: FormMeasure): string[] => {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    if (!paragraph) { lines.push(''); continue }
    let line = ''
    const push = () => { lines.push(line); line = '' }
    for (const word of paragraph.split(/(?<= )/u)) {
      if (measure((line + word).trimEnd(), size, false) <= width) { line += word; continue }
      if (line) push()
      if (measure(word.trimEnd(), size, false) <= width) { line = word; continue }
      for (const char of word) {
        if (line && measure(line + char, size, false) > width) push()
        line += char
      }
    }
    push()
  }
  return lines.map((line) => line.trimEnd())
}

/** A fitted box in absolute px of any space (stored px of a page, or sheet px for the export). */
export type FormBoxPx = {
  kind: NoteTextFieldForm['kind']
  left: number
  top: number
  width: number
  height: number
  size: number
  baseline?: number
  gap?: number
  cells?: number
  align?: 'center' | 'right'
}

/** The fit of a box in px of a page shown `pageWidth` wide and `pageHeight` high, its top left corner at `left`, `top`. */
export const formBoxPx = (form: NoteTextFieldForm, pageWidth: number, pageHeight: number, left = 0, top = 0): FormBoxPx => ({
  kind: form.kind,
  left: left + form.x * pageWidth,
  top: top + form.y * pageHeight,
  width: Math.max(1, form.w * pageWidth),
  height: Math.max(1, form.h * pageHeight),
  size: form.size * pageWidth / UNIT,
  ...(form.baseline !== undefined ? { baseline: top + form.baseline * pageHeight } : {}),
  ...(form.gap !== undefined ? { gap: form.gap * pageHeight } : {}),
  ...(form.cells !== undefined ? { cells: form.cells } : {}),
  ...(form.align ? { align: form.align } : {}),
})

/**
 * Typed text laid out in a fitted box. A text longer than the field first gets a smaller font (down to a sane
 * minimum), then wraps and grows downward; nothing is ever cut off.
 * `shift` is where the font's baseline lies in a line box: half the line height plus this share of the size.
 */
export const layoutFormBox = (box: FormBoxPx, text: string, measure: FormMeasure, shift: number = FORM_BASELINE_SHIFT): FormTextLayout => {
  const X = box.left
  const Y = box.top
  const W = Math.max(1, box.width)
  const H = Math.max(1, box.height)
  const align = box.align ?? 'left'
  const full = box.size
  const least = Math.max(Math.min(full, 7), full * 0.62)
  const place = (line: string, size: number, left: number, room: number) => (
    align === 'left' ? left : align === 'center' ? left + (room - measure(line, size, false)) / 2 : left + room - measure(line, size, false)
  )

  if (box.kind === 'comb') {
    const cells = Math.max(1, box.cells ?? 1)
    const cell = W / cells
    const chars = Array.from(text.replace(/\s+/gu, ' ')).slice(0, cells)
    const baseline = Y + H / 2 + full * shift
    return {
      size: full, lineHeight: H, left: X, top: Y, width: W, height: H, padX: 0, firstBaseline: baseline, mono: true, align: 'left', cell,
      lines: [{ text: chars.join(''), x: X, baseline, chars: chars.map((char, index) => ({ char, x: X + (index + 0.5) * cell - measure(char, full, true) / 2 })) }],
    }
  }

  if (box.kind === 'check') {
    const baseline = Y + H / 2 + full * shift
    return { size: full, lineHeight: H, left: X, top: Y, width: W, height: H, padX: 0, firstBaseline: baseline, mono: false, align: 'center', lines: [{ text, x: X + (W - measure(text, full, false)) / 2, baseline }] }
  }

  if (box.kind === 'lines') {
    const lineHeight = box.gap ?? H
    const padX = full * 0.15
    const lines = wrapText(text, W - padX * 2, full, measure)
    const first = box.baseline ?? Y + lineHeight
    const top = first - lineHeight / 2 - full * shift
    return {
      size: full, lineHeight, left: X, top, width: W, height: Math.max(1, lines.length) * lineHeight, padX, firstBaseline: first, mono: false, align,
      lines: lines.map((line, index) => ({ text: line, x: place(line, full, X + padX, W - padX * 2), baseline: first + index * lineHeight })),
    }
  }

  const single = box.kind === 'line' || H < full * LINE_HEIGHT * 2.6
  const padX = Math.min(box.kind === 'line' ? full * 0.2 : full * 0.35, W * 0.12)
  const room = Math.max(1, W - padX * 2)
  let size = full
  let lines = wrapText(text, room, size, measure)
  if (single && lines.length > 1 && !text.includes('\n')) {
    // One line that does not fit: smaller first, wrap only at the minimum.
    const natural = measure(text, size, false)
    size = Math.max(least, Math.floor((size * room / Math.max(1, natural)) * 50) / 50)
    lines = wrapText(text, room, size, measure)
  } else if (!single) {
    const inner = H - full * 0.5
    for (let step = 0; step < 12 && lines.length * size * LINE_HEIGHT > inner && size > least; step += 1) {
      size = Math.max(least, size * 0.93)
      lines = wrapText(text, room, size, measure)
    }
  }
  const lineHeight = size * LINE_HEIGHT
  const block = Math.max(1, lines.length) * lineHeight
  let top: number
  if (box.kind === 'line') {
    top = (box.baseline ?? Y + H) - lineHeight / 2 - size * shift
  } else if (single) {
    // Centred while it fits; a taller block starts at the top edge and grows downward.
    top = block <= H ? Y + (H - block) / 2 : Y + Math.min(1, H * 0.05)
  } else {
    top = Y + full * 0.25
  }
  const firstBaseline = top + lineHeight / 2 + size * shift
  return {
    size, lineHeight, left: X, top, width: W, height: block, padX, firstBaseline, mono: false, align,
    lines: lines.map((line, index) => ({ text: line, x: place(line, size, X + padX, room), baseline: firstBaseline + index * lineHeight })),
  }
}

/** `layoutFormBox` in stored px of the page the box is on; `aspect` is the page's height / width. */
export const layoutFormText = (form: NoteTextFieldForm, text: string, aspect: number, measure: FormMeasure, shift: number = FORM_BASELINE_SHIFT): FormTextLayout => (
  layoutFormBox(formBoxPx(form, UNIT, UNIT * aspect), text, measure, shift)
)
