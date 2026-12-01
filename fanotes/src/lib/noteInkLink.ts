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
import { parseFamd, serializeFamd, famdEncodingForSave } from './famd'

const NOTE_INK_MARKER = /<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->/u
const INK_ID = /^[a-zA-Z0-9_-]{1,96}$/u

export const noteInkMarkerId = (content: string) => NOTE_INK_MARKER.exec(content)?.[1] ?? null

/** The stored note text with the marker for `id` added; null when nothing is to be written (already linked, bad id). */
export const noteContentLinkedToInk = (stored: string, id: string): string | null => {
  if (!INK_ID.test(id)) return null
  const { markdown, payload } = parseFamd(stored)
  if (noteInkMarkerId(markdown)) return null
  const separator = markdown && !markdown.endsWith('\n') ? '\n' : ''
  const linked = `${markdown}${separator}<!-- fanotes-ink:${id} -->\n`
  return payload ? serializeFamd(linked, payload, famdEncodingForSave(stored)) : linked
}
