// Small text rules of the live notes that the file sync needs too (without Yjs, which is only loaded with a shared note).
import { SAME_EDIT_MIN_CHARS, sameEditAt, wordBoundary } from '../sameEdit'
import { minimalReplacement } from '../textReplacement'
import { mergeShareText, mergeShareTextWithoutBase, textEdits, type ShareTextEdit } from './shareMerge.mjs'

export const plainLines = (text: string) => text.replace(/\r\n?/gu, '\n')

/** A note is shown without the line break at its end and saved with one: texts that differ in nothing else are the same text. */
export const withoutEnd = (text: string) => plainLines(text).trimEnd()

/** The empty lines a text ends with. */
const endOf = (text: string) => /(?:\n[^\S\n]*)*$/u.exec(text)?.[0] ?? ''

/** `text`, ending as `like` ends. */
export const endedLike = (text: string, like: string) => (like.trim() ? text.slice(0, text.length - endOf(text).length) + endOf(like) : text)

/** True when what `other` adds to `base` is in `text` already, by another way (long matches only, see sameEdit.ts). */
export const hasEdit = (base: string, text: string, other: string) => {
  if (sameEditAt(minimalReplacement(base, text).insert, minimalReplacement(base, other).insert) !== null) return true
  const before = new Set(base.split('\n'))
  const now = new Set(text.split('\n'))
  const added = other.split('\n').filter((line) => !before.has(line))
  return added.length > 0 && added.every((line) => line.length >= SAME_EDIT_MIN_CHARS && now.has(line))
}

/** 53 bits of a string (cyrb53): enough to tell the few merges of one note apart. */
export const shortHash = (value: string) => {
  let [a, b] = [0xdeadbeef, 0x41c6ce57]
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    a = Math.imul(a ^ code, 2654435761)
    b = Math.imul(b ^ code, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return 4294967296 * (2097151 & b) + (a >>> 0)
}

/**
 * A line of the file that the live text only went on with ("eins" there, "eins zwei" here, after the same line) is not a line
 * of its own: every character of it is in the longer one.
 */
const withLongerLines = (base: string | null, shared: string, file: string) => {
  const known = new Set(base?.split('\n') ?? [])
  const own = file.split('\n')
  const theirs = shared.split('\n')
  const [inFile, inShared] = [new Set(own), new Set(theirs)]
  const after = new Map<string, string>()
  let before = ''
  for (const line of theirs) {
    if (!line.trim()) continue
    if (!inFile.has(line) && !known.has(line)) after.set(before, line)
    before = line
  }
  before = ''
  return own.map((line) => {
    if (!line.trim()) return line
    const longer = inShared.has(line) || known.has(line) ? undefined : after.get(before)
    const taken = longer?.startsWith(line) && wordBoundary(longer, line.length) ? longer : line
    before = taken
    return taken
  }).join('\n')
}

const countLines = (text: string) => {
  const counts = new Map<string, number>()
  for (const line of text.split('\n')) if (line.trim()) counts.set(line, (counts.get(line) ?? 0) + 1)
  return counts
}

/** Every line the file adds to `base` was added in the live text too: it was taken in before (and the app ended before that was remembered). */
const holdsAdded = (base: string, shared: string, file: string) => {
  const [before, now] = [countLines(base), countLines(shared)]
  const added = [...countLines(file)].map(([line, count]) => [line, count - (before.get(line) ?? 0)] as const).filter(([, count]) => count > 0)
  return added.length > 0 && added.every(([line, count]) => (now.get(line) ?? 0) - (before.get(line) ?? 0) >= count)
}

/** Every line `own` added to or took out of `base` was added or taken out in `shared` too, by another way. */
export const holdsChanges = (base: string, shared: string, own: string) => {
  const [before, there, here] = [countLines(base), countLines(shared), countLines(own)]
  let added = false
  for (const line of new Set([...before.keys(), ...here.keys()])) {
    const was = before.get(line) ?? 0
    const mine = (here.get(line) ?? 0) - was
    const theirs = (there.get(line) ?? 0) - was
    if (mine > 0) added = true
    if (mine > 0 ? theirs < mine : mine < 0 && theirs > mine) return false
  }
  return added
}

/** The live text with the file's text in it; it ends as the live text does. `before`: the text both had last, null when that is not known (then lines of both stay). */
export const mergeFileText = (before: string | null, shared: string, incoming: string) => {
  const file = endedLike(plainLines(incoming), shared)
  const base = before === null ? null : endedLike(before, shared)
  if (withoutEnd(file) === withoutEnd(shared) || (base !== null && withoutEnd(file) === withoutEnd(base)) || (base !== null && (hasEdit(base, shared, file) || holdsAdded(base, shared, file)))) return shared
  const own = withLongerLines(base, shared, file)
  return base === null ? mergeShareTextWithoutBase(shared, own) : mergeShareText(base, shared, own)
}

/** The edits from one text to the other, never inside a line: a changed line is replaced as a whole. */
export const lineEdits = (before: string, after: string): ShareTextEdit[] => {
  const out: ShareTextEdit[] = []
  for (const edit of textEdits(before, after)) {
    let { from, to, insert } = edit
    const starts = from === 0 || before[from - 1] === '\n'
    const ends = to === before.length || before[to] === '\n'
    // Only new lines, put between two others: nothing that is there is touched.
    if (!(from === to && ((starts && (insert.endsWith('\n') || ends)) || (ends && insert.startsWith('\n'))))) {
      const lineStart = before.lastIndexOf('\n', from - 1) + 1
      const next = before.indexOf('\n', to)
      const lineEnd = next < 0 ? before.length : next
      insert = before.slice(from === 0 ? 0 : lineStart, from) + insert + before.slice(to, lineEnd)
      from = from === 0 ? 0 : lineStart
      to = lineEnd
    }
    const last = out[out.length - 1]
    // Two edits of one line: one replacement, without the part both brought along.
    if (last && last.to > from) {
      const rest = textEdits(before, after)
      const [start, end] = [rest[0].from, rest[rest.length - 1].to]
      const first = start === 0 ? 0 : before.lastIndexOf('\n', start - 1) + 1
      const stop = before.indexOf('\n', end) < 0 ? before.length : before.indexOf('\n', end)
      return [{ from: first, to: stop, insert: after.slice(first, after.length - (before.length - stop)) }]
    }
    out.push({ from, to, insert })
  }
  return out
}
