import { sameNoteText } from '../../electron/noteTextMark.mjs'
import { companionNotePath, headerLooksStored, inkHasMarks, parseFamd, stripFamdPayload, type FamdPayload } from './famd'

/** What a save of the text brings along by itself. Anything else in its payload is content. */
const WITH_EVERY_SAVE = new Set(['schema', 'updatedAt', 'worksheets', 'pageStats'])
const bringsContent = (payload: FamdPayload | null) => Boolean(payload) && Object.entries(payload!).some(([key, value]) => (
  key === 'ink' ? inkHasMarks(value) : !WITH_EVERY_SAVE.has(key)
))

/**
 * What a save of the text does with the record of a note in the browser vault: `nothing`, `into` (the text goes into what the
 * record holds, `famdWithText`) or `whole` (the record becomes the saved text).
 *
 * Looking at a note saves its page statistics. With the text unchanged nothing is written: not the statistics (they stay in
 * this browser, `noteStatsKey`), not a new date, no tidied line endings and no `.famd` for a PDF that has none. Otherwise a
 * note that was only looked at would be a changed one on every device.
 *
 * An older `.md` holds its handwriting inside. The app does not send it with the text, so it is taken over from the record
 * (as `composeMarkdownSave` in electron/markdown-save.cjs does).
 */
export const textSaveOf = (path: string, stored: string | undefined, content: string): 'nothing' | 'into' | 'whole' => {
  const companion = /\.famd$/iu.test(path)
  const kept = stored !== undefined && headerLooksStored(stored) ? parseFamd(stored).payload : null
  // What cannot be read is not judged here: `famdWithText` refuses to write over it.
  const damaged = companion && stored !== undefined && !kept && headerLooksStored(stored)
  if (!damaged && sameNoteText(stripFamdPayload(stored ?? ''), stripFamdPayload(content))
    && !bringsContent(headerLooksStored(content) ? parseFamd(content).payload : null)) return 'nothing'
  return companion || kept ? 'into' : 'whole'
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
