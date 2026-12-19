/** Edits of a PDF note's text marks, each from the note's current text to its new text (null: nothing changed). */

import {
  addPdfMark, markColorsInRange, readPdfMarks, recolorPdfMark, removePdfMark, unmarkPdfRange, writePdfMarks,
  PDF_MARK_DEFAULT_COLOR, cleanMarkColor, pdfMarksHaveRoom, type PdfMarkInput, type PdfTextMark,
} from './pdfTextMarks'
import type { PageSelection } from './pdfSelectionMarks'

const store = (content: string, after: readonly PdfTextMark[]) => {
  const next = writePdfMarks(content, after)
  return next === content ? null : next
}

/** Marks `inputs` in `color`. A passage that is marked already takes the new colour. */
export const markPdfNote = (content: string, inputs: readonly PdfMarkInput[], color: string): string | null => {
  const before = readPdfMarks(content)
  // All or nothing: a selection is never marked in part because the note is full.
  if (!pdfMarksHaveRoom(before, inputs)) return null
  let marks: readonly PdfTextMark[] = before
  for (const input of inputs) marks = addPdfMark(marks, { ...input, color })
  return store(content, marks)
}

/**
 * True when everything the selection covers is marked in `color` already (then marking it again takes the mark off).
 * Without a colour: marked in any colour.
 */
export const selectionIsMarkedIn = (marks: readonly PdfTextMark[], pages: readonly PageSelection[], color?: string) => {
  if (!pages.length) return false
  const want = color === undefined ? null : cleanMarkColor(color) ?? PDF_MARK_DEFAULT_COLOR
  return pages.every((entry) => {
    const refs = marks.filter((mark) => mark.page === entry.page)
    const found = markColorsInRange(entry.spanTexts, refs, entry.from, entry.to)
    return found.length > 0 && found.every((value) => value !== null && (want === null || (value === undefined ? PDF_MARK_DEFAULT_COLOR : value) === want))
  })
}

/** Takes the highlight off exactly the characters the selection covers. */
export const unmarkPdfSelection = (content: string, pages: readonly PageSelection[]): string | null => {
  const before = readPdfMarks(content)
  let marks: readonly PdfTextMark[] = before
  for (const entry of pages) marks = unmarkPdfRange(marks, entry.page, entry.spanTexts, entry.from, entry.to)
  return store(content, marks)
}

export type PdfMarkChange = { color: string } | { remove: true }

/** One mark changed from its popover: new colour, or gone. */
export const changePdfNoteMark = (content: string, id: string, change: PdfMarkChange): string | null => {
  const before = readPdfMarks(content)
  if (!before.some((mark) => mark.id === id)) return null
  const after = 'remove' in change ? removePdfMark(before, id) : recolorPdfMark(before, id, change.color)
  return store(content, after)
}

/** What the PDF view asks the note to change. */
export type PdfNoteMarkEdit =
  | { kind: 'mark'; inputs: PdfMarkInput[]; color: string }
  | { kind: 'unmark'; pages: PageSelection[] }
  | { kind: 'change'; id: string; change: PdfMarkChange }

export const applyPdfMarkEdit = (content: string, edit: PdfNoteMarkEdit): string | null => {
  if (edit.kind === 'mark') return markPdfNote(content, edit.inputs, edit.color)
  if (edit.kind === 'unmark') return unmarkPdfSelection(content, edit.pages)
  return changePdfNoteMark(content, edit.id, edit.change)
}
