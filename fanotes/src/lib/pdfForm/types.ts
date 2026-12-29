/**
 * "Formularfelder": places on a PDF page that are meant to be written in (answer lines, boxes, table cells,
 * comb boxes, check boxes, real AcroForm widgets), found without the user marking anything.
 *
 * Coordinates: `rect` is in fractions of the page in unrotated page space (the page as pdf.js shows it at
 * rotation 0, x to the right, y down). `quarter` is the turn (0, 90, 180, 270, clockwise) at which the field
 * was found, i.e. at which its text reads upright: the page's own /Rotate plus the viewer's turn. `baseline`
 * and `lineGap` are fractions of the page height at that turn.
 */
export type PdfFormKind = 'line' | 'lines' | 'box' | 'cell' | 'comb' | 'checkbox' | 'acro'
export type PdfFormSource = 'acro' | 'vector' | 'text' | 'raster'
export type PdfFormRect = { x: number; y: number; w: number; h: number }

/** What an AcroForm widget is; decides how its text is laid out. */
export type PdfFormAcroType = 'text' | 'multiline' | 'comb' | 'checkbox' | 'radio'

export type PdfFormField = {
  page: number
  kind: PdfFormKind
  rect: PdfFormRect
  /** Turn of the page (degrees, clockwise) at which this field reads upright. */
  quarter: number
  /** The field's box on the page as shown at `quarter` (fractions, y down). Typing is laid out in this box. */
  view: PdfFormRect
  /** First text baseline (line, lines): fraction of the page height at `quarter`. */
  baseline?: number
  lineCount?: number
  /** Distance between the printed lines, fraction of the page height at `quarter`. */
  lineGap?: number
  /** Comb: number of character boxes. */
  cells?: number
  /** Unruled answer, aligned to the printed item instead of raised above a rule. */
  exerciseSize?: number
  /** Room above a single line up to the next print. */
  room?: number
  /** Typical height of the print on this page in points; typed text is not made much larger than it. */
  em?: number
  source: PdfFormSource
  /** 0-1; fields under 0.5 are not offered. */
  confidence: number
  acro?: {
    type: PdfFormAcroType
    name?: string
    /** Font size of the widget's default appearance in points; 0 or absent means "auto". */
    fontSize?: number
    maxLen?: number
    align?: 'left' | 'center' | 'right'
  }
}

/** A field in view points (page shown at the detection turn, origin top left, y down) before it is normalised. */
export type RawFormField = {
  kind: PdfFormKind
  x: number
  y: number
  w: number
  h: number
  baseline?: number
  lineCount?: number
  lineGap?: number
  cells?: number
  /** Unruled answer, aligned to the printed item instead of raised above a rule. */
  exerciseSize?: number
  /** Room above a single line up to the next print. */
  room?: number
  source: PdfFormSource
  confidence: number
  acro?: PdfFormField['acro']
}

export const PDF_FORM_MIN_CONFIDENCE = 0.5
/** More fields than this on one page means a drawing or a spreadsheet, not a form: nothing is offered. */
export const PDF_FORM_MAX_FIELDS_PER_PAGE = 600
