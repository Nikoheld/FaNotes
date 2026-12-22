// The text on the conversion card after the user changed it, and a new reading of the same ink: both changes are kept.
// Only whole words move, line by line. Where it is not clear what belongs together, the typed text wins.

type Gap = { from: number; to: number; otherFrom: number; otherTo: number }
type Alignment = { pairs: number[]; gaps: Gap[] }

const wordsOf = (line: string): string[] => line.split(/\s+/u).filter(Boolean)
const sameWords = (a: string[], b: string[]) => a.length === b.length && a.every((word, index) => word === b[index])
const bare = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') || word

/**
 * The pairs (in order) with the highest score, and the gaps between them. Equal scores are decided for the first or the last
 * possible place: where both give another text, the place is unclear.
 */
const align = (length: number, otherLength: number, score: (a: number, b: number) => number, last: boolean): Alignment => {
  const a = (index: number) => (last ? length - 1 - index : index)
  const b = (index: number) => (last ? otherLength - 1 - index : index)
  const best = Array.from({ length: length + 1 }, () => new Array<number>(otherLength + 1).fill(0))
  const scores = Array.from({ length }, (_, i) => Array.from({ length: otherLength }, (__, j) => score(a(i), b(j))))
  for (let i = length - 1; i >= 0; i -= 1) {
    for (let j = otherLength - 1; j >= 0; j -= 1) {
      best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], scores[i][j] ? scores[i][j] + best[i + 1][j + 1] : 0)
    }
  }
  const pairs = new Array<number>(length).fill(-1)
  for (let i = 0, j = 0; i < length && j < otherLength;) {
    if (scores[i][j] && best[i][j] === scores[i][j] + best[i + 1][j + 1]) { pairs[a(i)] = b(j); i += 1; j += 1 }
    else if (best[i][j] === best[i][j + 1]) j += 1
    else i += 1
  }
  return { pairs, gaps: gapsOf(pairs, otherLength) }
}

const gapsOf = (pairs: number[], otherLength: number): Gap[] => {
  const gaps: Gap[] = []
  let [from, otherFrom] = [0, 0]
  for (let to = 0; to <= pairs.length; to += 1) {
    const otherTo = to < pairs.length ? pairs[to] : otherLength
    if (otherTo < 0) continue
    if (to > from || otherTo > otherFrom) gaps.push({ from, to, otherFrom, otherTo })
    ;[from, otherFrom] = [to + 1, otherTo + 1]
  }
  return gaps
}

const commonWords = (a: string[], b: string[]) => {
  const { pairs } = align(a.length, b.length, (i, j) => Number(a[i] === b[j]), false)
  return pairs.filter((index) => index >= 0).length
}
/** Half of the letters agree: a corrected line, not another one. */
const alikeInLetters = (a: string, b: string) => {
  const [first, second] = [[...a.toLowerCase()], [...b.toLowerCase()]]
  return commonWords(first, second) * 2 >= Math.max(first.length, second.length)
}

/** How many words two lines share in order, when that is at least half of the shorter one. Most lines share none. */
const lineScores = (lines: string[], others: string[]) => {
  const [a, b] = [lines.map(wordsOf), others.map(wordsOf)]
  const sets = b.map((words) => new Set(words))
  return a.map((first) => b.map((second, j) => {
    if (!first.length && !second.length) return 0.5
    const least = Math.max(1, Math.min(first.length, second.length) / 2)
    if (first.filter((word) => sets[j].has(word)).length < least) return 0
    const common = sameWords(first, second) ? first.length : commonWords(first, second)
    return common >= least ? common : 0
  }))
}

/** Which line became which. A single line between two sure ones may have no word in common ("3,50" and "4,50"). */
const alignLines = (lines: string[], others: string[], scores: number[][], last: boolean): Alignment => {
  const { pairs, gaps } = align(lines.length, others.length, (i, j) => scores[i][j], last)
  for (const gap of gaps) {
    if (gap.to - gap.from === 1 && gap.otherTo - gap.otherFrom === 1 && alikeInLetters(lines[gap.from], others[gap.otherFrom])) pairs[gap.from] = gap.otherFrom
  }
  return { pairs, gaps: gapsOf(pairs, others.length) }
}

/**
 * What the user did. `inPlace` takes every word (and every line) for the one that stood there: "13:45 12:30" corrected to
 * "12:30 12:45" looks like one word taken out and one added otherwise.
 */
type Guess = 'first' | 'last' | 'inPlace'
const alignTyped = (was: string[], typed: string[], guess: Guess): Alignment => {
  if (guess !== 'inPlace' || was.length !== typed.length) return align(was.length, typed.length, (i, j) => Number(was[i] === typed[j]), guess === 'last')
  const pairs = was.map((word, index) => (word === typed[index] ? index : -1))
  return { pairs, gaps: pairs.flatMap((pair, index) => (pair >= 0 ? [] : [{ from: index, to: index + 1, otherFrom: index, otherTo: index + 1 }])) }
}

/** One line of the user with the words the new reading adds or takes away; null when both changed the same place. */
const mergeLine = (before: string, after: string, shown: string, readLast: boolean, guess: Guess): string | null => {
  const [was, now, typed] = [before, after, shown].map(wordsOf)
  if (sameWords(was, now) || sameWords(now, typed)) return shown
  const read = align(was.length, now.length, (i, j) => Number(was[i] === now[j]), readLast)
  const own = alignTyped(was, typed, guess)
  const ownWords = new Set(own.gaps.flatMap((gap) => typed.slice(gap.otherFrom, gap.otherTo)).map(bare))
  const edits: { at: number; remove: number; words: string[] }[] = []
  for (const gap of read.gaps) {
    const words = now.slice(gap.otherFrom, gap.otherTo)
    const same = own.gaps.find((mine) => mine.from === gap.from && mine.to === gap.to)
    if (same && sameWords(typed.slice(same.otherFrom, same.otherTo), words)) continue
    // The user typed this word already, perhaps beside a correction.
    if (words.some((word) => ownWords.has(bare(word)))) return null
    if (own.gaps.some((mine) => {
      if (gap.from === gap.to) return mine.from === mine.to ? mine.from === gap.from : mine.from < gap.from && gap.from < mine.to
      // Words added or taken out right beside a word that goes away: which one was it?
      if (mine.to - mine.from !== mine.otherTo - mine.otherFrom) return mine.from <= gap.to && gap.from <= mine.to
      return mine.from < gap.to && gap.from < mine.to
    })) return null
    const behind = own.pairs[gap.from] ?? -1
    const inFront = gap.from ? own.pairs[gap.from - 1] : -1
    const at = behind >= 0 ? behind : inFront >= 0 ? inFront + 1 : gap.from ? typed.length : 0
    edits.push({ at, remove: gap.to - gap.from, words })
  }
  // The typed line keeps its own spaces.
  const parts = shown.split(/(\s+)/u)
  const lead = parts[0] === '' && parts.length > 1 ? parts.splice(0, 2)[1] : ''
  const tail = parts.length > 1 && parts[parts.length - 1] === '' ? parts.splice(-2, 2)[0] : ''
  const tokens = typed.map((word, index) => ({ word, space: index ? parts[index * 2 - 1] : '' }))
  for (const { at, remove, words } of edits.sort((a, b) => b.at - a.at)) tokens.splice(at, remove, ...words.map((word) => ({ word, space: ' ' })))
  return lead + tokens.map(({ word, space }, index) => (index ? space || ' ' : '') + word).join('') + tail
}

/** The words of `list` that `other` does not have. */
const without = (list: string[], other: string[]) => {
  const rest = [...other]
  return list.filter((word) => {
    const at = rest.indexOf(word)
    if (at >= 0) rest.splice(at, 1)
    return at < 0
  })
}
const mostlyIn = (words: string[], other: string[]) => words.length > 0 && commonWords(words, other) * 2 >= words.length

const mergeAligned = (before: string[], after: string[], shown: string[], read: Alignment, own: Alignment, readLast: boolean, guess: Guess): string | null => {
  /** What became of a line: its place in the typed text, deleted, or not clear (rewritten, joined, split). */
  const fate: (number | 'deleted' | 'unclear')[] = own.pairs.map((index) => (index < 0 ? 'deleted' : index))
  for (const gap of own.gaps) {
    if (gap.to > gap.from && gap.otherTo > gap.otherFrom) fate.fill('unclear', gap.from, gap.to)
    for (const line of [gap.from - 1, gap.to]) {
      if (line < 0 || line >= before.length || own.pairs[line] < 0) continue
      const [was, typed] = [wordsOf(before[line]), wordsOf(shown[own.pairs[line]])]
      const [added, missing] = [without(typed, was), without(was, typed)]
      // Joined: the words of a line that is gone stand in the line beside it now.
      for (let gone = gap.from; gone < gap.to; gone += 1) if (mostlyIn(wordsOf(before[gone]), added)) fate[gone] = fate[line] = 'unclear'
      // Split: a new line beside it holds words that are gone from it.
      if (shown.slice(gap.otherFrom, gap.otherTo).some((extra) => mostlyIn(wordsOf(extra), missing))) fate[line] = 'unclear'
    }
  }
  const lines = shown.map((line): string[] => [line])
  const inserted = new Map<number, string[]>()
  for (let line = 0; line < before.length; line += 1) {
    const target = read.pairs[line]
    if (target < 0 || sameWords(wordsOf(before[line]), wordsOf(after[target]))) continue
    const place = fate[line]
    if (place === 'deleted') continue
    if (place === 'unclear') return null
    const merged = mergeLine(before[line], after[target], shown[place], readLast, guess)
    if (merged === null) return null
    lines[place] = [merged]
  }
  for (const gap of read.gaps) {
    for (let line = gap.from; line < gap.to; line += 1) {
      const place = fate[line]
      if (place === 'deleted' && gap.otherFrom === gap.otherTo) continue
      if (typeof place !== 'number' || !sameWords(wordsOf(shown[place]), wordsOf(before[line]))) return null
      lines[place] = []
    }
    if (gap.otherFrom === gap.otherTo) continue
    const added = after.slice(gap.otherFrom, gap.otherTo)
    const [previous, next] = [gap.from ? fate[gap.from - 1] : 'edge', gap.to < before.length ? fate[gap.to] : 'edge']
    if (previous === 'unclear' || next === 'unclear') return null
    // The user took out the lines around it.
    if (gap.from === gap.to && typeof previous !== 'number' && typeof next !== 'number') continue
    let [start, end] = [gap.from - 1, gap.to]
    while (start >= 0 && typeof fate[start] !== 'number') start -= 1
    while (end < before.length && typeof fate[end] !== 'number') end += 1
    const [first, behind] = [start < 0 ? 0 : fate[start] as number + 1, end < before.length ? fate[end] as number : shown.length]
    const between = shown.slice(first, behind)
    const removed = gap.to - gap.from
    if (between.length !== removed) {
      if (!removed && between.length === added.length && between.every((line, index) => sameWords(wordsOf(line), wordsOf(added[index])))) continue
      return null
    }
    inserted.set(first, [...inserted.get(first) ?? [], ...added])
  }
  const result: string[] = []
  for (let index = 0; index <= lines.length; index += 1) result.push(...inserted.get(index) ?? [], ...lines[index] ?? [])
  return result.join('\n')
}

/** Lines, and words in one line: every one is compared with every other, so a huge text would block the window. */
const MOST = 400

/**
 * `shown` with the changes that turn `before` (the reading it came from) into `after` (the new reading). Every word of the
 * result stands exactly so in `shown` or in `after`. A line the user deleted takes nothing new. Null when both changed the
 * same place, when more than one place fits, or when the text is huge: then the user's text stays.
 */
export const mergeReading = (before: string, after: string, shown: string): string | null => {
  if (shown === before) return after
  if (after === before || shown === after) return shown
  if (!shown.trim()) return null
  const [was, now, typed] = [before, after, shown].map((text) => text.split('\n'))
  if ([was, now, typed].some((lines) => lines.length > MOST || lines.some((line) => wordsOf(line).length > MOST))) return null
  const [readScores, ownScores] = [lineScores(was, now), lineScores(was, typed)]
  const guesses = (['first', 'last', 'inPlace'] as const).map((guess) => ({
    guess,
    own: guess === 'inPlace' && was.length === typed.length
      ? { pairs: was.map((_, index) => index), gaps: [] }
      : alignLines(was, typed, ownScores, guess === 'last'),
  }))
  let result: string | null = null
  for (const readLast of [false, true]) {
    const read = alignLines(was, now, readScores, readLast)
    for (const { guess, own } of guesses) {
      const merged = mergeAligned(was, now, typed, read, own, readLast, guess)
      if (merged === null || (result !== null && merged !== result)) return null
      result = merged
    }
  }
  return result
}
