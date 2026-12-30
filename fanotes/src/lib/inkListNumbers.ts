/**
 * Numbers of a list in brackets, `(1)`, `(2)`, ... at the start of lines. A single small digit between two brackets is hard to
 * read: the 1 looks like an n, the 4 like an A, the 3 is dropped. The other numbers of the list tell which one it is.
 */
import type { InkCharacter } from './inkRecognition'

type ListLine = { text: string; characters: InkCharacter[] }

/** What a digit is taken for. An empty reading fits every digit. */
const LOOKS_LIKE: Record<string, RegExp> = {
  1: /^[nIlirA7"'’.]?$/u, 2: /^[zZ?7]?$/u, 3: /^[sSzB?8]?$/u, 4: /^[AtuyHhq9]?$/u, 5: /^[sSJ]?$/u, 6: /^[bGC]?$/u, 7: /^[?1TF]?$/u, 8: /^[BgS&]?$/u, 9: /^[gqy]?$/u,
}
const LABEL = /^\((.?)\)/u

/** Sets the numbers that follow from a neighbour in the list; unsure, so that they are shown to be checked. Changes the lines, not their characters. */
export const settleListNumbers = (lines: ListLine[]) => {
  const labels = lines.flatMap((line) => {
    const match = LABEL.exec(line.text)
    return match && line.characters.map((entry) => entry.char).join('') === line.text ? [{ line, read: match[1] }] : []
  })
  const numbers = labels.map(({ read }) => (/[1-9]/u.test(read) ? Number(read) : null))
  if (labels.length < 3) return
  const fits = (at: number, value: number) => value >= 1 && value <= 9 && numbers[at] === null && LOOKS_LIKE[value].test(labels[at].read)
  for (let at = 1; at < labels.length; at += 1) {
    const before = numbers[at - 1]
    if (before === null || !fits(at, before + 1)) continue
    // Nothing read, and a smaller number further down: a second list may start here. Then its own numbers tell this one.
    const later = numbers.findIndex((value, index) => index > at && value !== null)
    const confirmed = Boolean(labels[at + 1]?.read) && fits(at + 1, before + 2)
    if (labels[at].read || later < 0 || confirmed || (numbers[later] as number) > before + 1) numbers[at] = before + 1
  }
  for (let at = labels.length - 2; at >= 0; at -= 1) {
    const after = numbers[at + 1]
    if (after !== null && fits(at, after - 1)) numbers[at] = after - 1
  }
  labels.forEach(({ line, read }, at) => {
    const value = numbers[at]
    if (value === null || read === String(value)) return
    const [open, close] = [line.characters[0], line.characters[read ? 2 : 1]]
    const own = read ? line.characters[1] : null
    const digit: InkCharacter = {
      char: String(value),
      confidence: 40,
      start: own?.start ?? open.end,
      end: own?.end ?? close.start,
      bbox: own?.bbox ?? null,
      alternatives: own ? [{ char: own.char, confidence: own.confidence }] : [],
    }
    // A new list: the old one may belong to the reading kept for this ink.
    line.characters = [open, digit, ...line.characters.slice(own ? 2 : 1)]
    line.text = `(${value})${line.text.slice(read.length + 2)}`
  })
}
