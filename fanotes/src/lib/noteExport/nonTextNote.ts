/**
 * Entry points for the export dialog: handwriting notes and PDF notes as PDF or DOCX.
 * `board` is the open DrawingBoard handle of the note.
 */
import type { DrawingBoardHandle } from '../../components/DrawingBoard'
import { loadVaultPdfBytes } from '../pdfDocument'
import { readPdfMarks } from '../pdfTextMarks'
import { exportInkDocx } from './inkDocx'
import { exportAnnotatedPdfNoteDetailed, type PdfNoteMarksSnapshot, type PdfNotePicture } from './pdfNote'
import { openPdfTextSource, renderPdfPagesToPng } from './pdfRaster'
import { rendererFontLoader } from './rendererFonts'
import type { NoteExportOptions } from './types'
import type { WorksheetExportItem } from './worksheetExport'

export type NonTextNoteContext = {
  board: Pick<DrawingBoardHandle, 'exportInkDocument' | 'exportPdfNoteMarks'> | null
  /** Vault path of the PDF (PDF notes). */
  pdfPath?: string
  /** The note's markdown (carries the PDF text marks). */
  note: string
  title: string
  /** Handwriting notes: the note's pictures and PDF worksheets, drawn at their box on the sheet. */
  worksheets?: readonly WorksheetExportItem[]
  /** PDF notes: the pictures on the pages. */
  pdfPictures?: readonly PdfNotePicture[]
}

const copyBytes = (bytes: Uint8Array) => {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy
}

/** The ink frame of the note; without the desktop bridge (web) every note keeps the frame it always had. */
const noteInkFrame = async (pdfPath: string): Promise<'legacy' | 'page'> => {
  try {
    const resolve = window.fanotes?.resolvePdfFrame
    return resolve ? (await resolve(pdfPath)).frame : 'legacy'
  } catch {
    return 'legacy'
  }
}

export const exportPdfNoteBytes = async (
  format: 'pdf' | 'docx',
  options: NoteExportOptions,
  context: NonTextNoteContext,
): Promise<Uint8Array> => {
  if (!context.pdfPath) throw new Error('PDF-Export fehlgeschlagen.')
  const original = await loadVaultPdfBytes(context.pdfPath)
  if (options.annotations === false && format === 'pdf') return copyBytes(original)
  const annotate = options.annotations !== false
  const snapshot: PdfNoteMarksSnapshot | null = annotate ? await context.board?.exportPdfNoteMarks() ?? null : null
  const marks = annotate ? readPdfMarks(context.note) : []
  const text = annotate && marks.length ? await openPdfTextSource(original) : null
  let result
  try {
    result = await exportAnnotatedPdfNoteDetailed({
      original: copyBytes(original),
      snapshot,
      marks,
      pageText: text?.source,
      pageTones: text?.tones,
      loadFont: rendererFontLoader,
      paperBackground: options.paperBackground,
      blankSidePages: options.blankSidePages !== false,
      title: context.title,
      frame: await noteInkFrame(context.pdfPath),
      pictures: annotate ? context.pdfPictures : undefined,
    })
  } finally {
    await text?.close()
  }
  if (format === 'pdf') return result.bytes
  const rendered = await renderPdfPagesToPng(result.bytes, 200)
  return exportInkDocx(
    rendered.map((page, index) => {
      const source = result.pages[index]
      const fields = source && !source.side && snapshot ? snapshot.fields.filter((field) => field.page === source.page).map((field) => field.text) : []
      return { png: page.png, widthPt: page.widthPt, heightPt: page.heightPt, fields }
    }),
    options,
    context.title,
  )
}

/** Handwriting note or PDF note as PDF or DOCX bytes. */
export const exportNonTextNoteBytes = async (
  kind: 'ink' | 'pdf',
  format: 'pdf' | 'docx',
  options: NoteExportOptions,
  context: NonTextNoteContext,
): Promise<Uint8Array> => {
  if (kind === 'pdf') return exportPdfNoteBytes(format, options, context)
  const bytes = await context.board?.exportInkDocument(format, options, context.title, context.worksheets)
  if (!bytes) throw new Error(format === 'docx' ? 'DOCX-Export fehlgeschlagen.' : 'PDF-Export fehlgeschlagen.')
  return bytes
}

