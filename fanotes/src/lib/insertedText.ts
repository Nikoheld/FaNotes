/**
 * Text that a handwriting conversion put into a note, and how it is taken out again. The pen layer's undo removes exactly
 * that text: what was typed since stays, and an inserted text that was edited since is not touched at all.
 */
export type InsertedText = {
  /** The note right after the insertion. */
  content: string
  /** The inserted lines, without the line breaks around them. */
  value: string
  /** What separates them from the text before. */
  separator: string
  /** How many places before it held the same lines already: those are the user's own. */
  earlier: number
}

/** The text the user sees: the first ink save puts a hidden anchor into the note, and a save drops empty lines at the end. */
const visible = (content: string) => content.replace(/<!--\s*fanotes-ink:[a-zA-Z0-9_-]{1,96}\s*-->\n?/gu, '').trimEnd()

/** The places where `value` stands on lines of its own. */
const placesOf = (content: string, value: string): number[] => {
  const places: number[] = []
  if (!value) return places
  for (let at = content.indexOf(value); at >= 0; at = content.indexOf(value, at + 1)) {
    const end = at + value.length
    if ((at === 0 || content[at - 1] === '\n') && (end === content.length || content[end] === '\n')) places.push(at)
  }
  return places
}

/** Puts `value` at the end of the note, on lines of its own. */
export const insertAtEnd = (content: string, value: string): InsertedText => {
  const separator = content && !content.endsWith('\n') ? '\n\n' : ''
  return { content: `${content}${separator}${value}\n`, value, separator, earlier: placesOf(content, value).length }
}

/** The note without the inserted text, or null when that text is no longer there as it was inserted. */
export const withoutInsertedText = (content: string, inserted: InsertedText): string | null => {
  const at = placesOf(content, inserted.value)[inserted.earlier]
  if (at === undefined) return null
  const end = at + inserted.value.length
  const after = content.slice(content[end] === '\n' ? end + 1 : end)
  const before = content.slice(0, at)
  // Text below it stays on lines of its own; otherwise the line breaks that came with the insertion go too.
  if (after.trim() || !inserted.separator || !before.endsWith(inserted.separator)) return before + after
  return before.slice(0, -inserted.separator.length) + after
}

/** What the pen layer holds of a text it put into the note: one step of its undo history. */
export type InsertedNoteText = {
  /** Writes the note now; true once the text is in the file. */
  save: () => Promise<boolean>
  /** Takes the text out. False: it was changed since and stays. */
  undo: () => boolean
  /** Puts back what `undo` took out. */
  redo: () => void
  /** The note says exactly what it said after the insertion (`undo`) or after it was taken back (`redo`): nothing was typed since. */
  isNext: (direction: 'undo' | 'redo') => boolean
}

export type NoteTextHost = { read: () => string; write: (content: string) => void; save: () => Promise<boolean> }

/** Inserts `value` at the end of the note `host` reads and writes. */
export const insertNoteText = (host: NoteTextHost, value: string): InsertedNoteText => {
  let inserted = insertAtEnd(host.read(), value)
  /** The note before and after the last `undo`, while the text is out. */
  let out: { from: string; to: string } | null = null
  host.write(inserted.content)
  return {
    save: host.save,
    undo: () => {
      if (out) return false
      const from = host.read()
      const to = withoutInsertedText(from, inserted)
      if (to === null) return false
      out = { from, to }
      host.write(to)
      return true
    },
    redo: () => {
      if (!out) return
      const now = host.read()
      // Nothing changed meanwhile: exactly as it was. Otherwise at the end, like the first time.
      if (now === out.to) inserted = { ...inserted, content: out.from }
      else inserted = insertAtEnd(now, value)
      host.write(inserted.content)
      out = null
    },
    isNext: (direction) => (direction === 'undo'
      ? !out && visible(host.read()) === visible(inserted.content)
      : out !== null && visible(host.read()) === visible(out.to)),
  }
}
