import { sameNoteText } from '../../electron/noteTextMark.mjs'
import { blockOf } from '../../electron/famdBlock.mjs'
import { companionNotePath, headerLooksStored, inkHasMarks, parseFamd, stripFamdPayload, type FamdPayload } from './famd'

/** What a save of the text brings along by itself. Anything else in its payload is content. */
const WITH_EVERY_SAVE = new Set(['schema', 'updatedAt', 'worksheets', 'pageStats'])
const bringsContent = (payload: FamdPayload | null) => Boolean(payload) && Object.entries(payload!).some(([key, value]) => (
  key === 'ink' ? inkHasMarks(value) : !WITH_EVERY_SAVE.has(key)
))

const payloadOf = (source: string | undefined) => {
  if (source === undefined || !headerLooksStored(source)) return null
  try { return parseFamd(source).payload } catch { return null }
}

/**
 * What a save of the text does with the record of a note in the browser vault: `nothing`, `into` (the text goes into what the
 * record holds, `famdWithText`), `beside` (the handwriting inside an older `.md` stays byte for byte behind the new text,
 * `textBesideBlock`) or `whole` (the record becomes the saved text).
 *
 * Looking at a note saves its page statistics. With the text unchanged nothing is written: not the statistics (they stay in
 * this browser, `noteStatsKey`), not a new date, no tidied line endings and no `.famd` for a PDF that has none. Otherwise a
 * note that was only looked at would be a changed one on every device.
 *
 * An older `.md` holds its handwriting inside. The app does not send it with the text, so it is taken over from the record
 * (as `composeMarkdownSave` in electron/markdown-save.cjs does). Only a version from the history brings a page of its own; that
 * goes `into` the record, which refuses it over a page nobody can read.
 */
export const textSaveOf = (path: string, stored: string | undefined, content: string): 'nothing' | 'into' | 'beside' | 'whole' => {
  const companion = /\.famd$/iu.test(path)
  const brings = bringsContent(headerLooksStored(content) ? parseFamd(content).payload : null)
  // What cannot be read is not judged here: `famdWithText` refuses to write over it.
  const kept = companion && stored !== undefined && headerLooksStored(stored) ? parseFamd(stored).payload : payloadOf(stored)
  const damaged = companion && stored !== undefined && !kept && headerLooksStored(stored)
  if (!damaged && !brings && sameNoteText(stripFamdPayload(stored ?? ''), stripFamdPayload(content))) return 'nothing'
  if (companion) return 'into'
  if (!blockOf(stored, { parseFamd, stripFamdPayload })) return kept ? 'into' : 'whole'
  return brings ? 'into' : 'beside'
}

/** The `meta` keys of the statistics kept in this browser only. By the name of the `.famd`, which a note and its PDF share. */
export const NOTE_STATS_PREFIX = 'page-stats:'
export const noteStatsKey = (notePath: string) => `${NOTE_STATS_PREFIX}${companionNotePath(notePath, '.famd')}`

/** Where the statistics under `key` go when `from` (a note or a folder) becomes `to`; null when they are of another note. */
export const movedNoteStatsKey = (key: string, from: string, to: string): string | null => {
  if (key.startsWith(`${NOTE_STATS_PREFIX}${from}/`)) return `${NOTE_STATS_PREFIX}${to}${key.slice(NOTE_STATS_PREFIX.length + from.length)}`
  return /\.(?:md|markdown|famd|pdf)$/iu.test(from) && key === noteStatsKey(from) ? noteStatsKey(to) : null
}

/** The statistics that went on further: those in the note (perhaps from another device) or those of this browser. */
export const laterStats = <T,>(inNote: T | null | undefined, here: unknown): T | null => {
  const time = (stats: unknown) => Number((stats as { dwellMs?: unknown } | null | undefined)?.dwellMs) || 0
  return (here && typeof here === 'object' && time(here) > time(inNote) ? here as T : inNote) ?? null
}
