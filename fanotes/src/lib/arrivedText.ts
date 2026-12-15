// A newer version of an open note that arrives while the user types in it (the sync merged another device's change into
// the file, another program wrote it): both edits are put together on top of the text the tab and the file had in common.
import { mergeTextStrict } from './sync/autoMerge'
import { editorLineEndings, textChanges } from './outsideText'
import type { TextChange } from './aiActions/diff'

/**
 * Two insertions at the very same place: what both begin and end with counts once. What is left may only be one side's,
 * or a new paragraph (it starts with a blank line) that goes behind the other side's words (typed at the end of a line
 * while the other device added a paragraph below it). Two different words or lines at one place: null, that order would
 * be a guess.
 */
const paragraph = (text: string) => /^\n[^\S\n]*\n/u.test(text)

const insertBoth = (mine: string, theirs: string): string | null => {
  const most = Math.min(mine.length, theirs.length)
  let head = 0
  while (head < most && mine[head] === theirs[head]) head += 1
  let tail = 0
  while (tail < most - head && mine[mine.length - 1 - tail] === theirs[theirs.length - 1 - tail]) tail += 1
  const [left, right] = [mine, theirs].map((text) => text.slice(head, text.length - tail))
  let middle: string
  if (!left || !right) middle = left + right
  else if (paragraph(right) && !paragraph(left)) middle = left + right
  else if (paragraph(left) && !paragraph(right)) middle = right + left
  else return null
  return mine.slice(0, head) + middle + mine.slice(mine.length - tail)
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

/**
 * The text with both edits: `mine` (what the editor holds) and `theirs` (what the file holds now), both made from
 * `base`. Null when they changed the same words: then only the user can decide. Blank lines at the end are the editor's
 * own (a file keeps none), so they stay as they are and never count as an edit.
 */
export const mergeArrivedText = (base: string, mine: string, theirs: string): string | null => {
  const own = editorLineEndings(mine)
  const typed = own.trimEnd()
  const [common, arrived] = [base, theirs].map((text) => editorLineEndings(text).trimEnd())
  const merged = mergeTextStrict(common, typed, arrived) ?? mergeWords(common, typed, arrived)
  return merged === null ? null : merged.trimEnd() + own.slice(typed.length)
}
