import { annotationsHaveContent } from '../../electron/noteAnnotation.mjs'
import { inkHasMarks, parseFamd, serializeFamd, famdEncodingForSave, emptyFamdPayload, textFieldsHaveText } from './famd'

/**
 * Which frame a PDF note's ink lives in (`pdfFrame` in the .famd payload).
 * - 'legacy' (1): the page is shown without its own /Rotate. Every note written before the rotation fix is in this
 *   frame; keeping it is what leaves existing handwriting exactly where it was put.
 * - 'page' (2): the page is shown the way it prints, /Rotate included (view, raster and export agree).
 * Frames differ only for PDFs with a /Rotate page. A note without a marker is legacy when it already holds ink,
 * text boxes or annotations, and new-model otherwise.
 */
export type PdfFrame = 'legacy' | 'page'

export const noteHoldsPlacedContent = (content: string) => {
  const { payload } = parseFamd(content)
  return Boolean(payload && (inkHasMarks(payload.ink) || textFieldsHaveText(payload) || annotationsHaveContent(payload.annotations)))
}

export const pdfFrameMarker = (content: string): 1 | 2 | null => {
  const marker = parseFamd(content).payload?.pdfFrame
  return marker === 1 || marker === 2 ? marker : null
}

export const pdfNoteFrame = (content: string, extraLegacy = false): PdfFrame => {
  const marker = pdfFrameMarker(content)
  if (marker) return marker === 1 ? 'legacy' : 'page'
  return extraLegacy || noteHoldsPlacedContent(content) ? 'legacy' : 'page'
}

/** The note with its frame recorded; the note's own timestamp stays so the change is not seen as an edit elsewhere. */
export const writePdfFrameIntoNote = (content: string, frame: PdfFrame) => {
  const { markdown, payload } = parseFamd(typeof content === 'string' ? content : '')
  const next = { ...(payload ?? emptyFamdPayload()), pdfFrame: frame === 'legacy' ? 1 as const : 2 as const }
  return serializeFamd(markdown, next, famdEncodingForSave(content))
}
