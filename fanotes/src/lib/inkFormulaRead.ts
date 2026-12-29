/**
 * Reads a formula row by row (see inkFormulaLayout) and writes it as text: `12/(v+3)`, `√(p²-9)`, `x²`.
 *
 * The line model reads the ink of one row at a time. What it says is limited to the characters of formulas (`formulaBias`):
 * the model knows words better than formulas and otherwise reads `x` as `X`, `0` as `o` and brackets as `c`.
 */
import type { InkBox } from './inkLineRepair'
import { boxAround, type InkPath } from './inkPageLayout'
import { formulaParts, inkSigns, needsBrackets, partStrokes, raisedGroups, type FormulaPart, type InkSign } from './inkFormulaLayout'

export type PlacedChar = { char: string; confidence: number; alternatives: Array<{ char: string; confidence: number }>; box: InkBox | null; /** Part of a word, or known by its ink: not settled again. */ fixed?: boolean }
/** Something in a row known without reading it. A soft one does not keep its neighbours from being read together. */
type Piece = { at: number; chars: PlacedChar[]; soft?: boolean; sign?: InkSign }
/** Reads strokes standing in one row, from left to right. `raised`: a small group that can only be an exponent. */
export type RowReader = (members: number[], raised: boolean) => Promise<PlacedChar[]>

const centerX = (box: InkBox) => (box.left + box.right) / 2
const centerY = (box: InkBox) => (box.top + box.bottom) / 2
const height = (box: InkBox) => box.bottom - box.top
const width = (box: InkBox) => box.right - box.left
const median = (values: number[]) => (values.length ? [...values].sort((first, second) => first - second)[Math.floor(values.length / 2)] : 0)

/** Never in a formula: the row was a formula before it was read. */
const NO_FORMULA = -1e4
/** Rare in formulas and easily taken for another sign (in nats). */
const RARE: Record<string, number> = {
  l: -3, o: -3, i: -2, O: -6, I: -6, z: -2, s: -0.7, q: -3, g: -1.5, t: -1, Z: -4, b: -0.7, ',': -1, '.': -1, '/': -1, '<': -3, '>': -3, '*': -2, '%': -1, '÷': -1,
}
const FORMULA_SIGNS = ' .,:()<>-/%*+=|²³×÷'

/** What to add to the model output for each class (blank first) so that only characters of formulas come out. */
export const formulaBias = (alphabet: string, raised: boolean): Float32Array => Float32Array.from([0, ...Array.from(alphabet).map((char) => {
  if (raised) return /[2-9]/u.test(char) ? 0 : char === 'n' ? -2.5 : /[0-1x+-]/u.test(char) ? -2 : NO_FORMULA
  if (/\d/u.test(char)) return 0
  if (/[a-z]/u.test(char)) return RARE[char] ?? 0
  if (/[A-Z]/u.test(char)) return RARE[char] ?? -1.5
  return FORMULA_SIGNS.includes(char) ? RARE[char] ?? 0 : NO_FORMULA
})])

/** The model output with `bias`, and for every frame the share of the model's own belief that was left standing. */
export const biasedLogits = (logits: Float32Array, classes: number, bias: Float32Array) => {
  const out = new Float32Array(logits.length)
  const kept = new Float32Array(logits.length / classes)
  for (let frame = 0; frame * classes < logits.length; frame += 1) {
    const at = frame * classes
    let most = -Infinity
    for (let index = 0; index < classes; index += 1) most = Math.max(most, logits[at + index])
    let [all, left] = [0, 0]
    for (let index = 0; index < classes; index += 1) {
      const share = Math.exp(logits[at + index] - most)
      all += share
      if (bias[index] > -100) left += share
      out[at + index] = logits[at + index] + bias[index]
    }
    kept[frame] = left / all
  }
  return { logits: out, kept }
}

/** Letters that look the same large and small. */
const SAME_SHAPE = /[CKPSUVWXYZ]/u

/** Signs the model has no name for, or mixes up, told by the size and the place of their ink. */
export const settleSigns = (chars: PlacedChar[], size: number): PlacedChar[] => {
  const digits = chars.filter((entry) => entry.box && !entry.fixed && /[\dbdfhk]/u.test(entry.char)).map((entry) => entry.box as InkBox)
  const tall = digits.length ? median(digits.map(height)) : size * 1.2
  const foot = digits.length ? median(digits.map((box) => box.bottom)) : null
  return chars.map((entry, at) => {
    const { box, char } = entry
    if (!box || entry.fixed) return entry
    const as = (next: string) => ({ ...entry, char: next })
    if (/[cC<[{]/u.test(char) && height(box) > tall * 1.2 && width(box) < height(box) * 0.55) return as('(')
    if (/[>\]}]/u.test(char) && height(box) > tall * 1.1) return as(')')
    if (/[1/]/u.test(char) && height(box) > tall * 1.45 && width(box) < height(box) * 0.14) return as('|')
    if (char === '.' && foot !== null && foot - centerY(box) > tall * 0.28 && foot - centerY(box) < tall * 0.8) return as('·')
    const small = height(box) < tall * 0.82
    // The strokes of a real plus are known (see inkSigns): what is left is a crossed 7 or an open 4.
    if (char === '+' && height(box) > tall * 0.7) return as(entry.alternatives.find((other) => /[47t]/u.test(other.char))?.char ?? '7')
    const [before, next] = [chars[at - 1], chars[at + 1]]
    // `2x` and `2(`: a number stands before a letter, a variable z hardly ever does.
    if (/[zZ]/u.test(char) && (!small || (/[a-y(]/u.test(next?.char ?? '') && !/[\p{L}\d)]/u.test(before?.char ?? '')))) return as('2')
    // A one with a long upstroke is as tall as the digits; the letter n is not.
    if (char === 'n' && height(box) > tall * 0.92 && width(box) < height(box) * 0.8) return as('1')
    // An open four right before a digit of its size.
    if (char === 't' && !small && next?.box && /\d/u.test(next.char) && height(next.box) > height(box) * 0.7) return as('4')
    if (char === 's' && height(box) > tall * 0.9) return as('5')
    // Letters with a stem below the line, standing on it: digits.
    if (/[yu]/u.test(char) && !small && foot !== null && box.bottom < foot + tall * 0.12) return as('4')
    if (/[gq]/u.test(char) && !small && foot !== null && box.bottom < foot + tall * 0.12) return as('9')
    if (char === 'v' && foot !== null && box.bottom > foot + tall * 0.25) return as('y')
    if (/[oO]/u.test(char) && [chars[at - 1], chars[at + 1]].some((other) => /\d/u.test(other?.char ?? ''))) return as('0')
    if (SAME_SHAPE.test(char) && height(box) < tall * 0.82) return as(char.toLowerCase())
    return entry
  })
}

/** Among squares of letters, a `5` with a square is the letter s; `3² + 4² = 5²` stays. */
const squaredLetters = (chars: PlacedChar[]): PlacedChar[] => {
  const bases = chars.flatMap((entry, at) => (chars[at + 1]?.char === '²' ? [entry.char] : []))
  if (!bases.some((char) => /[a-z]/u.test(char)) || bases.some((char) => /[0-46-9]/u.test(char))) return chars
  return chars.map((entry, at) => (entry.char === '5' && chars[at + 1]?.char === '²' && !/[\d.,]/u.test(chars[at - 1]?.char ?? '') ? { ...entry, char: 's', confidence: Math.min(entry.confidence, 0.6) } : entry))
}

const SUPERSCRIPT: Record<string, string> = { 2: '²', 3: '³' }
const sign = (char: string, box: InkBox): PlacedChar => ({ char, confidence: 0.95, alternatives: [], box, fixed: true })
const textOf = (chars: readonly PlacedChar[]) => chars.map((entry) => entry.char).join('')

const trimmed = (chars: PlacedChar[]) => {
  let [from, to] = [0, chars.length]
  while (from < to && chars[from].char === ' ') from += 1
  while (to > from && chars[to - 1].char === ' ') to -= 1
  return chars.slice(from, to)
}
const bracketed = (chars: PlacedChar[], box: InkBox) => (needsBrackets(textOf(chars)) ? [sign('(', box), ...chars, sign(')', box)] : chars)

/** One space around `=`, none doubled, none inside brackets. */
const spaced = (chars: PlacedChar[]): PlacedChar[] => {
  const out: PlacedChar[] = []
  const space = (box: InkBox | null): PlacedChar => ({ char: ' ', confidence: 1, alternatives: [], box })
  for (const entry of chars) {
    const last = out.at(-1)?.char
    if (entry.char === ' ' && (!out.length || last === ' ' || last === '(')) continue
    if (entry.char === ')' && last === ' ') out.pop()
    if (/[=|±+]/u.test(entry.char) && last && last !== ' ' && last !== '(' && last !== '|') out.push(space(entry.box))
    else if (last && /[=|±+]/u.test(last) && entry.char !== ' ' && !(entry.char === '=' && last === '=')) out.push(space(entry.box))
    out.push(entry)
  }
  return trimmed(out)
}

/** A closing bracket has an opening one: the tall thin sign before it that was read as a letter. */
const balanced = (chars: PlacedChar[], size: number): PlacedChar[] => {
  const count = (char: string) => chars.filter((entry) => entry.char === char).length
  if (count(')') <= count('(')) return chars
  const close = chars.findIndex((entry) => entry.char === ')')
  let at = -1
  chars.slice(0, close).forEach((entry, index) => { if (entry.box && /[rcCltf1/|]/u.test(entry.char) && height(entry.box) > size * 1.15 && width(entry.box) < height(entry.box) * 0.45) at = index })
  return at < 0 ? chars : chars.map((entry, index) => (index === at ? { ...entry, char: '(' } : entry))
}

/**
 * The reading of `members` as a formula, or null when nothing could be read. `size` is the height of a digit. A fraction whose
 * row above or below the bar gives no sign at all is not taken for one: null, and the caller reads the line as before.
 */
export const readFormula = async (paths: readonly InkPath[], boxes: readonly InkBox[], members: readonly number[], size: number, read: RowReader): Promise<PlacedChar[] | null> => {
  const row = async (ink: readonly number[], depth: number): Promise<PlacedChar[] | null> => {
    const parts = depth < 4 ? formulaParts(paths, boxes, ink, size) : []
    const inPart = new Set(parts.flatMap(partStrokes))
    let rest = ink.filter((index) => !inPart.has(index))
    const signs = inkSigns(paths, boxes, rest, size, true)
    const inSign = new Set(signs.flatMap((entry) => entry.strokes))
    rest = rest.filter((index) => !inSign.has(index))
    // What a raised digit stands behind may be a bracket of the row, never the inside of a root or a fraction.
    const raised = raisedGroups(boxes, rest, size)
    const lifted = new Set(raised.flat())
    // The row is cut at everything that is known by its place or shape, and only what is left between is read: so each
    // reading belongs to its place, and a letter beside a sign is not read together with it.
    const pieces: Piece[] = signs.map((entry) => ({ at: centerX(entry.box), chars: [sign(entry.char, entry.box)], soft: /[-+()]/u.test(entry.char), sign: entry }))
    for (const group of raised) {
      const box = boxAround(group.map((index) => boxes[index]))
      const digits = trimmed(await read(group, true))
      if (!digits.length) continue
      const power = textOf(digits)
      pieces.push({ soft: true, at: box.left + width(box) * 0.25, chars: SUPERSCRIPT[power] ? [{ ...digits[0], char: SUPERSCRIPT[power], fixed: true }] : [sign('^', box), ...bracketed(digits.map((entry) => ({ ...entry, fixed: true })), box)] })
    }
    for (const part of parts) {
      const inside = await partChars(part, depth)
      if (!inside) return null
      pieces.push({ at: centerX(part.box), chars: inside })
    }
    pieces.sort((first, second) => first.at - second.at)
    const onLine = rest.filter((index) => !lifted.has(index))
    const chars: PlacedChar[] = []
    for (let at = 0; at <= pieces.length; at += 1) {
      // Up to the next cut that is no small sign and no raised digit: letters are read better with their neighbours.
      let end = at
      while (end < pieces.length && pieces[end].soft) end += 1
      const [from, to] = [pieces[at - 1]?.at ?? -Infinity, pieces[end]?.at ?? Infinity]
      const inside = (index: number, left: number, right: number) => centerX(boxes[index]) >= left && centerX(boxes[index]) < right
      const together = end > at ? await readTogether(onLine.filter((index) => inside(index, from, to)), pieces.slice(at, end)) : null
      if (together) {
        chars.push(...together)
        at = end
      } else {
        const between = onLine.filter((index) => inside(index, from, pieces[at]?.at ?? Infinity))
        if (between.length) chars.push(...await read(between, false))
      }
      if (pieces[at]) chars.push(...pieces[at].chars)
    }
    return spaced(balanced(squaredLetters(settleSigns(chars, size)), size))
  }
  /**
   * The reading of `ink` with the signs of `cuts` in one go, or null when it does not fall into the same places: every
   * sign must have one character of its own, and every stretch between two cuts with ink in it some reading.
   */
  const readTogether = async (ink: number[], cuts: Piece[]): Promise<PlacedChar[] | null> => {
    if (!ink.length) return null
    const signs = cuts.flatMap((cut) => (cut.sign ? [cut.sign] : []))
    const found = (await read([...ink, ...signs.flatMap((entry) => entry.strokes)].sort((first, second) => first - second), false)).filter((entry) => entry.char !== ' ')
    if (found.some((entry) => !entry.box || entry.fixed)) return null
    const places = [-Infinity, ...cuts.map((cut) => cut.at), Infinity]
    const out: PlacedChar[] = []
    const rest = [...found]
    for (const { box } of signs) {
      const at = rest.findIndex((entry) => centerX(entry.box as InkBox) > box.left && centerX(entry.box as InkBox) < box.right)
      if (at < 0) return null
      rest.splice(at, 1)
      if (rest.some((entry) => centerX(entry.box as InkBox) > box.left && centerX(entry.box as InkBox) < box.right)) return null
    }
    for (let at = 0; at < places.length - 1; at += 1) {
      const own = rest.filter((entry) => centerX(entry.box as InkBox) >= places[at] && centerX(entry.box as InkBox) < places[at + 1])
      if (!own.length && ink.some((index) => centerX(boxes[index]) >= places[at] && centerX(boxes[index]) < places[at + 1])) return null
      out.push(...own)
      if (cuts[at]) out.push(...cuts[at].chars)
    }
    return out
  }
  const partChars = async (part: FormulaPart, depth: number): Promise<PlacedChar[] | null> => {
    if (part.kind === 'root') {
      const inside = await row(part.inside, depth + 1)
      if (!inside?.length) return null
      const box = boxAround(part.sign.map((index) => boxes[index]))
      return [sign('√', box), ...bracketed(inside, part.box)]
    }
    const [over, under] = [await row(part.over, depth + 1), await row(part.under, depth + 1)]
    if (!over?.length || !under?.length) return null
    return [...bracketed(over, part.box), sign('/', boxes[part.bar]), ...bracketed(under, part.box)]
  }
  const result = await row(members, 0)
  return result?.length ? result : null
}

/** `(1)`, `a)` at the start of a line: how many of `chars` belong to it. */
const labelLength = (chars: readonly PlacedChar[]) => {
  const text = textOf(chars.slice(0, 6))
  const match = /^[(cC<]? ?(?:\d{1,2}|[a-z]) ?[)>]/u.exec(text)
  return match ? Array.from(match[0]).length : 0
}
/** A number between two brackets: `(z)` in a list is `(2)`. */
const LIST_NUMBER: Record<string, string> = { z: '2', u: '4', s: '5', l: '1', q: '9', g: '9' }

/**
 * A line of words with the signs its ink shows and the word model talked away: those of `signs`, and the number
 * of a list at its start. `plain` is the same line read with the characters of formulas. Null when nothing changes.
 */
export const withInkSigns = (read: readonly PlacedChar[], plain: readonly PlacedChar[], signs: readonly InkSign[], known: (word: string) => boolean): PlacedChar[] | null => {
  let chars = [...read]
  let changed = false
  const space = (box: InkBox | null): PlacedChar => ({ char: ' ', confidence: 1, alternatives: [], box })
  const label = labelLength(plain)
  if (label) {
    const own = plain.slice(0, label).filter((entry) => entry.char !== ' ').map((entry, at, all) => {
      if (at === all.length - 1) return { ...entry, char: ')' }
      if (all.length < 3) return entry
      return { ...entry, char: at === 0 ? '(' : LIST_NUMBER[entry.char] ?? entry.char }
    })
    const end = own[own.length - 1].box
    if (end) {
      const rest = chars.findIndex((entry) => entry.box && entry.char !== ' ' && centerX(entry.box) > end.right)
      const before = textOf(chars.slice(0, rest < 0 ? chars.length : rest)).trim()
      if (before !== textOf(own)) {
        chars = [...own, ...(rest < 0 ? [] : [space(end), ...chars.slice(rest)])]
        changed = true
      }
    }
  }
  for (const { char, box } of signs) {
    const reach = width(box) * 0.15
    const on = chars.map((entry, at) => ({ entry, at })).filter(({ entry }) => entry.box && entry.char !== ' ' && centerX(entry.box) > box.left - reach && centerX(entry.box) < box.right + reach)
    if (on.some(({ entry }) => entry.char === char)) continue
    if (char === '(' || char === ')') {
      // Only a sign that looks like a bracket gives way to one; nothing read there: the bracket was dropped.
      if (on.length > 1 || (on.length && !/[cClt1I<>{}[\]jJ|]/u.test(on[0].entry.char))) continue
      let at = on[0]?.at ?? chars.findIndex((entry) => entry.box && entry.char !== ' ' && centerX(entry.box) > centerX(box))
      if (at < 0) at = chars.length
      while (!on.length && char === ')' && at > 0 && chars[at - 1].char === ' ') at -= 1
      chars = [...chars.slice(0, at), sign(char, box), ...chars.slice(at + on.length)]
      changed = true
      continue
    }
    // Part of a word that is one: two bars of a letter, no sign.
    if (on.length) {
      let [first, last] = [on[0].at, on[on.length - 1].at + 1]
      while (first > 0 && /\p{L}/u.test(chars[first - 1].char)) first -= 1
      while (last < chars.length && /\p{L}/u.test(chars[last].char)) last += 1
      const word = textOf(chars.slice(first, last))
      if (/^\p{L}{4,}$/u.test(word) && known(word)) continue
    }
    let from = on[0]?.at ?? chars.findIndex((entry) => entry.box && centerX(entry.box) > box.right)
    if (from < 0) from = chars.length
    let to = on.length ? on[on.length - 1].at + 1 : from
    // The rest of a "word" the sign was read into: one or two characters, read again without the word model.
    let tail: PlacedChar[] = []
    let end = to
    while (end < chars.length && chars[end].char !== ' ') end += 1
    if (on.length && end - to >= 1 && end - to <= 2) {
      const [left, right] = [chars[to].box?.left, chars[end - 1].box?.right]
      if (left !== undefined && right !== undefined) {
        tail = plain.filter((entry) => entry.box && entry.char !== ' ' && entry.char !== char && centerX(entry.box) > Math.max(box.right, left - 1) && centerX(entry.box) < right + 1)
        if (tail.length) to = end
      }
    }
    chars = [...chars.slice(0, from), space(box), sign(char, box), space(box), ...tail, ...chars.slice(to)]
    changed = true
  }
  if (!changed) return null
  return trimmed(chars.filter((entry, at) => entry.char !== ' ' || chars[at - 1]?.char !== ' '))
}
