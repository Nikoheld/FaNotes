/**
 * The form fields found in the PDF notes that are open, per note path. The PDF view writes each page as the
 * detector finishes it; the app reads them when a text box is placed (the text tool snaps to a field) and when
 * Tab steps from one field to the next. Memory only.
 */
import type { NoteTextField, NoteTextFieldForm } from '../noteTextField'
import { fitFormField, bestFormFitIndex, type FormPageSize } from './fit'
import type { PdfFormField } from './types'

export type PdfFormSessionPage = { fields: readonly PdfFormField[]; widthPt: number; heightPt: number; quarter: number }
export type PdfFormHit = { field: PdfFormField; page: FormPageSize }

const sessions = new Map<string, Map<number, PdfFormSessionPage>>()

export const setPdfFormSessionPage = (path: string, page: number, entry: PdfFormSessionPage): void => {
  let pages = sessions.get(path)
  if (!pages) sessions.set(path, (pages = new Map()))
  pages.set(page, entry)
}

export const clearPdfFormSession = (path: string): void => { sessions.delete(path) }

export const pdfFormSessionPage = (path: string, page: number): PdfFormSessionPage | undefined => sessions.get(path)?.get(page)

/**
 * The field at a point of the page (fractions of the page as shown), or -1. A few points of slack around the
 * field; of several fields the smallest wins (a check box inside a table cell).
 */
export const hitFormField = (entry: PdfFormSessionPage, x: number, y: number, slackPt = 2): number => {
  const sx = slackPt / Math.max(1, entry.widthPt)
  const sy = slackPt / Math.max(1, entry.heightPt)
  let best = -1
  let bestArea = Infinity
  entry.fields.forEach((field, index) => {
    const view = field.view
    if (x < view.x - sx || x > view.x + view.w + sx || y < view.y - sy || y > view.y + view.h + sy) return
    const area = view.w * view.h
    if (area < bestArea) { best = index; bestArea = area }
  })
  return best
}

export const pdfFormFieldAt = (path: string, page: number, x: number, y: number): PdfFormHit | null => {
  const entry = pdfFormSessionPage(path, page)
  if (!entry) return null
  const index = hitFormField(entry, x, y)
  return index < 0 ? null : { field: entry.fields[index], page: { widthPt: entry.widthPt, heightPt: entry.heightPt } }
}

/** The detected field a fitted box sits in, if the page has been read. */
export const pdfFormFieldOfBox = (path: string, box: Pick<NoteTextField, 'page' | 'form'>): PdfFormHit | null => {
  const entry = pdfFormSessionPage(path, box.page)
  if (!entry || !box.form) return null
  const page = { widthPt: entry.widthPt, heightPt: entry.heightPt }
  const at = bestFormFitIndex(entry.fields.map((item) => fitFormField(item, page)), box.form as NoteTextFieldForm, page)
  return at >= 0 ? { field: entry.fields[at], page } : null
}

/**
 * The next (1) or previous (-1) field in reading order after the one `box` sits in: along the page, then on to
 * the following pages that have been read. Check boxes are skipped (they are ticked with a click).
 * Null at the end of the document, or when the next page has not been read yet.
 */
export const pdfFormStep = (path: string, box: Pick<NoteTextField, 'page' | 'form'>, direction: 1 | -1): PdfFormHit | null => {
  const pages = sessions.get(path)
  const entry = pages?.get(box.page)
  if (!pages || !entry || !box.form) return null
  const typed = (field: PdfFormField) => field.kind !== 'checkbox' && !(field.kind === 'acro' && (field.acro?.type === 'checkbox' || field.acro?.type === 'radio'))
  const size = { widthPt: entry.widthPt, heightPt: entry.heightPt }
  const at = bestFormFitIndex(entry.fields.map((item) => fitFormField(item, size)), box.form as NoteTextFieldForm, size)
  if (at < 0) return null
  for (let index = at + direction; index >= 0 && index < entry.fields.length; index += direction) {
    if (typed(entry.fields[index])) return { field: entry.fields[index], page: size }
  }
  const last = Math.max(...pages.keys())
  for (let number = box.page + direction; number >= 1 && number <= last; number += direction) {
    const next = pages.get(number)
    if (!next) return null
    const fields = next.fields.filter(typed)
    if (fields.length) return { field: direction === 1 ? fields[0] : fields[fields.length - 1], page: { widthPt: next.widthPt, heightPt: next.heightPt } }
  }
  return null
}
