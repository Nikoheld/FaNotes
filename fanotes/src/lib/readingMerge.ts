// The text on the conversion card after the user changed it, and a new reading of the same ink: both changes are kept.
import { textChanges } from './outsideText'

type Change = { from: number; to: number; insert: string; own: boolean }

const wordsOf = (text: string): string[] => text.match(/[\p{L}\p{N}]+/gu) ?? []
/** The words a change takes out or changes, whole ones even when it starts inside a word ("war war" shares its letters). */
const wordsAt = (text: string, { from, to }: Change) => (
  from === to ? [] : wordsOf(/\S*$/u.exec(text.slice(0, from))![0] + text.slice(from, to) + /^\S*/u.exec(text.slice(to))![0])
)
const contains = (list: string[], part: string[]) => list.some((_, at) => part.every((word, index) => list[at + index] === word))
/** Typed right onto the word in front of `at` (an exclamation mark, an ending), or right in front of the word behind it. */
const onWordBefore = (text: string, change: Change) => /\S$/u.test(text.slice(0, change.from)) && /^\S/u.test(change.insert)
const onWordBehind = (text: string, change: Change) => /^\S/u.test(text.slice(change.to)) && /\S$/u.test(change.insert)

/**
 * Where a word stands twice it cannot always be known which of the two changed. The merged text has no word more often than
 * the user's text and the new reading give it. And when both took the same word out of one line, the user's text still has
 * it as often as before.
 */
const plausible = (before: string, after: string, shown: string, merged: string, own: Change[], read: Change[]) => {
  const [was, now, typed, got] = [before, after, shown, merged].map((text) => {
    const counts = new Map<string, number>()
    for (const word of wordsOf(text)) counts.set(word, (counts.get(word) ?? 0) + 1)
    return (word: string) => counts.get(word) ?? 0
  })
  const takenOut = new Set<string>()
  for (const mine of own) {
    const words = wordsAt(before, mine)
    if (!words.length) continue
    for (const theirs of read) {
      if (before.slice(Math.min(mine.to, theirs.to), Math.max(mine.from, theirs.from)).includes('\n')) continue
      for (const word of wordsAt(before, theirs)) if (words.includes(word)) takenOut.add(word)
    }
  }
  return [...new Set(wordsOf(`${before} ${after} ${shown} ${merged}`))].every((word) => {
    const change = now(word) - was(word)
    return got(word) <= typed(word) + Math.max(0, change)
      && (!takenOut.has(word) || got(word) >= Math.min(typed(word), Math.max(now(word), typed(word) + change)))
  })
}

/**
 * `shown` with the changes that turn `before` (the reading it came from) into `after` (the new reading). Changes side by
 * side are fine: a crossed-out word often stands right beside the word the user corrected. Null when both changed the
 * same place: then the user's text stays.
 */
export const mergeReading = (before: string, after: string, shown: string): string | null => {
  if (shown === before) return after
  const own = textChanges(before, shown).map((change): Change => ({ ...change, own: true }))
  const read = textChanges(before, after).map((change): Change => ({ ...change, own: false })).filter((change) => {
    // The user typed the word that is read now: it is in the text already.
    const words = change.from === change.to ? wordsOf(change.insert) : []
    return !words.length || !own.some((typed) => (
      !before.slice(Math.min(change.from, typed.to), Math.max(change.from, typed.from)).trim()
      && contains(wordsOf(typed.insert), words)
    ))
  })
  const changes = [...read, ...own].sort((a, b) => {
    if (a.from !== b.from) return a.from - b.from
    if (a.to !== b.to) return a.to - b.to
    const [typed, other] = a.own ? [a, -1] : [b, 1]
    return a.own === b.own ? 0 : onWordBefore(before, typed) ? other : -other
  })
  let text = ''
  let at = 0
  let last: Change | null = null
  for (const change of changes) {
    if (last && change.from === last.from && change.to === last.to && change.insert === last.insert) continue
    if (change.from < at) return null
    if (last && last.own !== change.own && last.to === change.from) {
      // Letters typed onto a word that the new reading takes away.
      const [typed, other] = last.own ? [last, change] : [change, last]
      if (typed.from === typed.to && other.to > other.from && (last.own ? onWordBehind(before, typed) : onWordBefore(before, typed))) return null
    }
    text += before.slice(at, change.from) + change.insert
    at = change.to
    last = change
  }
  const merged = text + before.slice(at)
  return plausible(before, after, shown, merged, own, read) ? merged : null
}
