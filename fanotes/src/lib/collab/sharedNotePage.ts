// The handwriting page and text boxes of a note shared live through a link share, read and written without the
// editor (desktop IPC): publicShareLive.ts merges them with the live document while the note is not open, so the
// owner's .famd holds every stroke the others drew. A PDF note with blank side pages is left to its board (its
// page is split into the PDF's ink and the side pages' on save, which needs the view).
import { inkJsonForRewrite } from '../packedInk'
import { isPdfNotePath } from '../famd'
import { parseNoteTextFields, type NoteTextField } from '../noteTextField'
import { parsePdfSidePages } from '../pdfSidePages'
import type { PublicSharePage } from './publicShareLive'

export const readSharedNotePage = async (path: string): Promise<PublicSharePage | null> => {
  const api = window.fanotes
  if (!api?.readFamdInk || !api.saveDrawing || !api.readNoteCompanion || !api.writeNoteTextFields) return null
  if (isPdfNotePath(path)) {
    if (!api.readPdfSidePages) return null
    let side: string | null
    try { side = await api.readPdfSidePages(path) } catch { return null }
    if (side !== null && (parsePdfSidePages(side)?.ink.length ?? 0) > 0) return null
  }
  let document: Awaited<ReturnType<typeof api.readFamdInk>>
  try { document = await api.readFamdInk(path) } catch { return null }
  let drawing: Record<string, unknown> | null = null
  if (document) {
    const parsed = JSON.parse(inkJsonForRewrite(document)) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    drawing = parsed as Record<string, unknown>
  }
  let companion: Awaited<ReturnType<NonNullable<typeof api.readNoteCompanion>>>
  try { companion = await api.readNoteCompanion(path) } catch { return null }
  return { drawing, fields: parseNoteTextFields(companion?.textFields ?? []) }
}

export const writeSharedNotePage = async (path: string, page: { drawing?: Record<string, unknown>; fields?: PublicSharePage['fields'] }) => {
  const api = window.fanotes
  if (page.drawing && api?.saveDrawing) {
    const current = await api.readFamdInk?.(path).catch(() => null)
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
