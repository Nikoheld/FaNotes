// A newer version of an open note that arrives while the user types in it (the sync merged another device's change into
// the file, another program wrote it): both edits are put together on top of the text the tab and the file had in common.
import { mergeTextStrict } from './sync/autoMerge'
import { managedKindOf, mergeManagedText } from './sync/managedMerge'
import { editorLineEndings, textChanges } from './outsideText'
import type { TextChange } from './aiActions/diff'
import { PDF_MARKS_START, readPdfMarks, writePdfMarks } from './pdfTextMarks'
import { mergeListById } from '../../electron/listMerge.mjs'

/**
 * Two insertions at the very same place. The same text on both sides counts once. A new paragraph (it starts with a blank
 * line) goes whole behind the other side's words (typed at the end of a line while the other device added a paragraph
 * below it). Anything else: null, the order would be a guess. Nothing is trimmed: a tail both happen to end with (a
 * full stop, "today.") is typed twice, so it stays twice (2026-12-15: trimming it dropped half a typed sentence).
 */
const paragraph = (text: string) => /^\n[^\S\n]*\n/u.test(text)

const insertBoth = (mine: string, theirs: string): string | null => {
  if (mine === theirs) return mine
  if (paragraph(theirs) && !paragraph(mine)) return mine + theirs
  if (paragraph(mine) && !paragraph(theirs)) return theirs + mine
  return null
}

/** Between two changes of different sides there is a word or a blank line that neither touched. */
const apart = (between: string) => /[\p{L}\p{N}]|\n[^\S\n]*\n/u.test(between)

/** Word by word, for edits in the same or in neighbouring lines. Null when both sides changed the same words. */
const mergeWords = (base: string, mine: string, theirs: string): string | null => {
  const left = textChanges(base, mine).map((change) => ({ ...change, mine: true }))
  const right = textChanges(base, theirs).map((change) => ({ ...change, mine: false }))
  const changes: Array<TextChange & { mine: boolean }> = []
  let [l, r] = [0, 0]
  while (l < left.length || r < right.length) {
    const [a, b] = [left[l], right[r]]
    if (a && b && a.from === b.from && a.to === b.to && a.from === a.to) {
      // Both inserted at the same place.
      const insert = insertBoth(a.insert, b.insert)
      if (insert === null) return null
      changes.push({ ...a, insert })
      l += 1
      r += 1
    } else if (a && (!b || a.from < b.from || (a.from === b.from && a.to < b.to))) { changes.push(a); l += 1 } else { changes.push(b); r += 1 }
  }
  for (let index = 1; index < changes.length; index += 1) {
    const [before, after] = [changes[index - 1], changes[index]]
    if (before.mine !== after.mine && (after.from < before.to || !apart(base.slice(before.to, after.from)))) return null
  }
  let text = ''
  let at = 0
  for (const change of changes) {
    text += base.slice(at, change.from) + change.insert
    at = change.to
  }
  return text + base.slice(at)
}

/** The marks of a PDF are one block in its text: mark by mark, and the rest as any text. Null for a block that cannot be read. */
const mergePdfMarks = (base: string, mine: string, theirs: string): string | null => {
  const marks = [base, mine, theirs].map((text) => readPdfMarks(text))
  const unreadable = [base, mine, theirs].some((text, index) => text.includes(PDF_MARKS_START) && !marks[index].length)
  if (unreadable || marks.some((list) => new Set(list.map(({ id }) => id)).size !== list.length)) return null
  const prose = mergeArrivedText(writePdfMarks(base, []), writePdfMarks(mine, []), writePdfMarks(theirs, []))
  return prose === null ? null : writePdfMarks(prose, mergeListById(marks[0], marks[1], marks[2]))
}

/**
 * The text with both edits: `mine` (what the editor holds) and `theirs` (what the file holds now), both made from
 * `base`. Null when they changed the same words: then only the user can decide. Blank lines at the end are the editor's
 * own (a file keeps none), so they stay as they are and never count as an edit.
 */
export const mergeArrivedText = (base: string, mine: string, theirs: string): string | null => {
  if ([base, mine, theirs].some((text) => text.includes(PDF_MARKS_START))) return mergePdfMarks(...([base, mine, theirs].map(editorLineEndings) as [string, string, string]))
  const own = editorLineEndings(mine)
  const typed = own.trimEnd()
  const [common, arrived] = [base, theirs].map((text) => editorLineEndings(text).trimEnd())
  // The task list or the calendar opened as a note: JSON, merged entry by entry or not at all.
  const managed = managedKindOf(typed, arrived)
  const merged = managed ? mergeManagedText(managed, common, typed, arrived) : mergeTextStrict(common, typed, arrived) ?? mergeWords(common, typed, arrived)
  return merged === null ? null : merged.trimEnd() + own.slice(typed.length)
}
