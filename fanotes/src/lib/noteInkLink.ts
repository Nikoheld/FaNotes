/**
 * The link from a note to its handwriting record in the browser vault (`<!-- fanotes-ink:<id> -->`).
 *
 * The desktop embeds a note's ink in its `.famd` companion in the same write that saves the record, so the note
 * opens its ink without the marker. The browser vault keeps the ink only in its drawing store, and the marker is the
 * one link to it. The app adds the marker to the note text, but with the note's own autosave (a debounce, then a
 * separate write): a reload or a closed tab in between (the browser's "leave the page?" answered with leave) left a
 * saved record that no note named. The note then opened without its ink, the next stroke started a new record, and
 * every stroke before it was gone for good. The browser vault therefore writes the marker together with the record.
 *
 * The marker is placed exactly like the app's `attachNoteInk` (App.tsx), so the app's later text save writes the
 * same bytes. A note that already names a record is left alone.
 */
import { blockOf, textBesideBlock } from '../../electron/famdBlock.mjs'
import { inkHasMarks, parseFamd, serializeFamd, famdEncodingForSave, stripFamdPayload } from './famd'

const NOTE_INK_MARKER = /<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->/u
const INK_ID = /^[a-zA-Z0-9_-]{1,96}$/u

export const noteInkMarkerId = (content: string) => NOTE_INK_MARKER.exec(content)?.[1] ?? null

/** The stored note text with the marker for `id` added; null when nothing is to be written (already linked, bad id). */
export const noteContentLinkedToInk = (stored: string, id: string): string | null => {
  if (!INK_ID.test(id)) return null
  const { markdown, payload } = parseFamd(stored)
  if (noteInkMarkerId(markdown)) return null
  const withLink = (text: string) => `${text}${text && !text.endsWith('\n') ? '\n' : ''}<!-- fanotes-ink:${id} -->\n`
  if (payload) return serializeFamd(withLink(markdown), payload, famdEncodingForSave(stored))
  // Handwriting in the file that nobody can read stays behind the link, byte for byte.
  const parser = { parseFamd, stripFamdPayload }
  const block = blockOf(stored, parser)
  return (block && textBesideBlock(stored, withLink(block.text), parser)) ?? withLink(markdown)
}

/** The parts of a drawing record that decide which of two versions of a page is shown. */
type InkRecord = { id: string; title: string; updatedAt: string; imageRelativePath: string; dataRelativePath: string; drawingJson: string }

/**
 * The page of a `.fanote` note: the handwriting in its own note.famd, as the desktop and the tablet open it, or the note's
 * record when that is newer (it comes on its own through sync, and an archive is packed a moment after it) or the note.famd
 * has none. The record is a second copy of the page; a note must open without it.
 */
export const archivedNoteInk = (famd: string | null, record: InkRecord | null, markerId: string | null, title: string): InkRecord | null => {
  const ink = famd ? parseFamd(famd).payload?.ink ?? null : null
  if (!ink || !inkHasMarks(ink)) return record
  const own = Date.parse(String(ink.updatedAt ?? '')) || 0
  if (record && (Date.parse(record.updatedAt) || 0) > own) return record
  const id = markerId ?? record?.id ?? (typeof ink.id === 'string' && INK_ID.test(ink.id) ? ink.id : 'famd-ink')
  return {
    id,
    title: typeof ink.title === 'string' && ink.title.trim() ? ink.title.trim().slice(0, 120) : title,
    updatedAt: new Date(own).toISOString(),
    imageRelativePath: `.fanotes/assets/${id}.png`,
    dataRelativePath: `.fanotes/assets/${id}.json`,
    drawingJson: JSON.stringify(ink),
  }
}
