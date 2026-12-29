// The handwriting page and text boxes of a note shared live through a link share, read and written without the
// editor (desktop IPC): publicShareLive.ts merges them with the live document while the note is not open, so the
// owner's .famd holds every stroke the others drew. A PDF note with blank side pages is left to its board (its
// page is split into the PDF's ink and the side pages' on save, which needs the view).
import { inkJsonForRewrite } from '../packedInk'
import { companionNotePath, isPdfNotePath } from '../famd'
import { parseNoteTextFields, type NoteTextField } from '../noteTextField'
import { parsePdfSidePages } from '../pdfSidePages'
import { readWholeCompanion } from '../sync/share'
import { readOwnInk } from '../sync/shareOwner'
import type { PublicSharePage } from './publicShareLive'

/** Null: this page is not for here. Rejects when the handwriting is there (or named by the text) but cannot be read. */
export const readSharedNotePage = (path: string): Promise<PublicSharePage | null> => readOwnInk(path, async (foreign) => {
  const api = window.fanotes
  if (!api?.readFamdInk || !api.saveDrawing || !api.readNoteCompanion || !api.writeNoteTextFields) return null
  // Neither shown to the others nor written over with what they drew.
  if (foreign) return null
  if (isPdfNotePath(path)) {
    if (!api.readPdfSidePages) return null
    let side: string | null
    try { side = await api.readPdfSidePages(path) } catch { return null }
    if (side !== null && (parsePdfSidePages(side)?.ink.length ?? 0) > 0) return null
  }
  const document = await api.readFamdInk(path)
  let drawing: Record<string, unknown> | null = null
  if (document) {
    const parsed = JSON.parse(inkJsonForRewrite(document)) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The handwriting of the note is damaged.')
    drawing = parsed as Record<string, unknown>
  }
  const companion = await readWholeCompanion(path, await api.readFile(isPdfNotePath(path) ? companionNotePath(path, '.famd') : path))
  if (!drawing && companion?.ink) drawing = JSON.parse(inkJsonForRewrite(companion.ink)) as Record<string, unknown>
  return { drawing, fields: parseNoteTextFields(companion?.textFields ?? []) }
})

export const writeSharedNotePage = async (path: string, page: { drawing?: Record<string, unknown>; fields?: PublicSharePage['fields'] }) => {
  const api = window.fanotes
  if (page.drawing && api?.saveDrawing) {
    // Rejects when the note has handwriting that cannot be read: nothing is written over it.
    const current = await api.readFamdInk?.(path)
    const title = typeof page.drawing.title === 'string' && page.drawing.title.trim() ? page.drawing.title : 'Handschrift'
    await api.saveDrawing({
      ...(current?.id ? { id: current.id } : {}),
      title,
      drawingJson: JSON.stringify({ ...page.drawing, title }),
      noteRelativePath: path,
    })
  }
  if (page.fields && api?.writeNoteTextFields) await api.writeNoteTextFields(path, parseNoteTextFields(page.fields as unknown as NoteTextField[]))
}
