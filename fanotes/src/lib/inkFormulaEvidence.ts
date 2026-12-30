/**
 * What the ink of a formula row shows without reading it: how many signs stand there, and in which order those plain to see.
 * An answer of the formula model may change what a sign is, never how much is there. Whatever does not fit the ink is dropped.
 */
import type { InkBox } from './inkLineRepair'
import { boxAround, type InkPath } from './inkPageLayout'
import { formulaParts, inkSigns, partStrokes, topOfFive } from './inkFormulaLayout'
import type { FormulaChar } from './inkFormulaModel'

/** A sign of today's reading and where it stands. */
export type OwnSign = { char: string; box: InkBox | null }
/** `letters`: strokes today's reading takes for two or more signs but that may be one wide letter, with how many too many. `least`: how many signs stand there at least; `signs`: those told by their strokes, in reading order. */
export type InkEvidence = { least: number; letters: number[]; signs: string[] }

const width = (box: InkBox) => box.right - box.left
/** Strokes closer than this (in digit heights) meet. */
const TOUCH = 0.06
/** Ink no wider than this (in digit heights) is one sign; wider, it may be several written in one go. */
const ONE_SIGN = 0.9
/** A letter of several arches is no wider than this; two letters written in one go are. */
const WIDE_LETTER = 1.7
const TWO_LETTERS = 2
const centerX = (box: InkBox) => (box.left + box.right) / 2
const height = (box: InkBox) => box.bottom - box.top
const centerY = (box: InkBox) => (box.top + box.bottom) / 2

/** The two strokes meet: a letter drawn in two parts, such as `x`, `A` or `4`. */
const touch = (first: InkPath, second: InkPath, room: number) => {
  const near = (path: InkPath, point: { x: number; y: number }) => path.some((from, at) => {
    const to = path[at + 1] ?? from
    const [dx, dy] = [to.x - from.x, to.y - from.y]
    const length = dx * dx + dy * dy
    const along = length ? Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / length)) : 0
    return Math.hypot(point.x - from.x - along * dx, point.y - from.y - along * dy) <= room
  })
  return first.some((point) => near(second, point)) || second.some((point) => near(first, point))
}

/** A `4` that is open at the top: its stem stands close behind the hook, starts lower and ends lower. */
const openFour = (hook: InkBox, stem: InkBox, size: number) => width(stem) < size * 0.3 && height(stem) > size * 0.5 && height(hook) > size * 0.5
  && stem.left - hook.right < size * 0.3 && stem.top - hook.top > size * 0.25 && stem.bottom - hook.bottom > size * 0.25

/** How often the pen goes down by a good part of the height: once in `1`, twice in `n`, three times in `m`, one more with a run-up. */
const downStrokes = (path: InkPath, box: InkBox) => {
  const step = height(box) * 0.35
  let [count, down, turn] = [0, false, path[0].y]
  for (const { y } of path) {
    if (down ? y > turn : y < turn) turn = y
    else if (Math.abs(y - turn) > step) {
      down = !down
      turn = y
      if (down) count += 1
    }
  }
  return count
}

export const inkEvidence = (paths: readonly InkPath[], boxes: readonly InkBox[], members: readonly number[], size: number, own: readonly OwnSign[] = []): InkEvidence => {
  let least = 0
  const letters: number[] = []
  const row = (ink: readonly number[], depth: number): string[] => {
    const parts = depth < 4 ? formulaParts(paths, boxes, ink, size) : []
    const inPart = new Set(parts.flatMap(partStrokes))
    let rest = ink.filter((index) => !inPart.has(index))
    const plain = inkSigns(paths, boxes, rest, size, true)
    const inSign = new Set(plain.flatMap((entry) => entry.strokes))
    rest = rest.filter((index) => !inSign.has(index)).sort((first, second) => boxes[first].left - boxes[second].left)
    least += parts.length + plain.length
    // Strokes over each other are one sign.
    const groups: number[][] = []
    let [from, right] = [0, -Infinity]
    for (const index of rest) {
      const box = boxes[index]
      const over = right - box.left
      const beside = over < Math.min(width(box), right - from) * 0.35 || over < size * 0.04
      // Two parts of one sign meet and are together no wider than a letter.
      const parted = beside && groups.length > 0 && box.right - from < size * 1.25 && groups[groups.length - 1].some((other) => topOfFive(boxes[other], box, size) || openFour(boxes[other], box, size) || touch(paths[other], paths[index], size * TOUCH))
      if (beside && !parted) {
        groups.push([index])
        ;[from, right] = [box.left, box.right]
      } else {
        groups[groups.length - 1].push(index)
        right = Math.max(right, box.right)
      }
    }
    for (const group of groups) {
      const box = boxAround(group.map((index) => boxes[index]))
      const five = group.length === 2 && group.some((bar) => group.some((body) => body !== bar && topOfFive(boxes[body], boxes[bar], size)))
      // How many signs were written in one go only today's reading can tell.
      const read = five || width(box) <= size * ONE_SIGN ? 1 : own.filter((sign) => sign.box && !/[ ()^]/u.test(sign.char)
        && centerX(sign.box) > box.left && centerX(sign.box) < box.right && centerY(sign.box) > box.top && centerY(sign.box) < box.bottom).length
      least += Math.max(group.length === 1 && (width(box) > size * TWO_LETTERS || downStrokes(paths[group[0]], box) > 4) ? 2 : 1, read)
      if (read > 1 && group.length === 1 && width(box) <= size * WIDE_LETTER) letters.push(read - 1)
    }
    const found = [
      ...plain.map((entry) => ({ at: centerX(entry.box), signs: [entry.char as string] })),
      ...parts.map((part) => ({ at: centerX(part.box), signs: part.kind === 'root' ? ['√', ...row(part.inside, depth + 1)] : [...row(part.over, depth + 1), '/', ...row(part.under, depth + 1)] })),
    ]
    return found.sort((first, second) => first.at - second.at).flatMap((entry) => entry.signs)
  }
  const signs = row(members, 0)
  return { least, letters, signs }
}

/** A short flat stroke is a dot or a minus: still one sign in the same place. */
const SAME: Record<string, RegExp> = { '·': /[-·.×]/u }
const inOrder = (signs: readonly string[], text: readonly string[]) => {
  let at = 0
  return signs.every((sign) => {
    while (at < text.length && !(SAME[sign]?.test(text[at]) ?? text[at] === sign)) at += 1
    at += 1
    return at <= text.length
  })
}

const OPERATION = /[-+±=≤≥≠≈·×/√^:|(]/u

/** Today's reading knows no Greek: such a letter has to be clear. */
const GREEK = /[α-ωΑ-Ω]/u
const SURE_GREEK = 0.9
/** Below these the model is guessing: its least sure sign, and all of them on average. */
const SURE_SIGN = 0.25
const SURE_ANSWER = 0.8

/** Why an answer is not taken, or null when it fits. `own` is today's reading of the same ink, `behindBar` the part after `|`. */
export const answerFault = (answer: readonly FormulaChar[], own: ReadonlyArray<{ char: string }>, ink: InkEvidence, behindBar: boolean): string | null => {
  const there = answer.filter((entry) => entry.char !== ' ' && !entry.made)
  const text = there.map((entry) => entry.char)
  if (!text.length) return 'empty'
  const sure = there.map((entry) => entry.confidence)
  if (Math.min(...sure) < SURE_SIGN || sure.reduce((sum, value) => sum + value, 0) / sure.length < SURE_ANSWER) return 'unsure'
  if (there.some((entry) => GREEK.test(entry.char) && entry.confidence < SURE_GREEK)) return 'unsure'
  if (OPERATION.test(text[text.length - 1])) return 'unfinished'
  if (/[²³^]/u.test(text[0]) || (!behindBar && /[=·×/:)]/u.test(text[0]) && ink.signs[0] !== text[0])) return 'no start'
  if (!inOrder(ink.signs, text)) return 'sign lost'
  // Brackets do not count here: today's reading also writes some that are not on the page.
  const count = (chars: readonly string[]) => chars.filter((char) => !/[ ()^]/u.test(char)).length
  const [read, mine] = [count(text), count(own.map((entry) => entry.char))]
  // An `m` read as `rn`: a wide letter of the answer explains one wide stroke.
  const wide = text.filter((char) => /[mnpuwMNW]/u.test(char)).length
  const explained = [...ink.letters].sort((first, second) => second - first).slice(0, wide).reduce((sum, value) => sum + value, 0)
  if (text.length < ink.least - explained) return 'fewer signs'
  if (read > Math.max(ink.least, mine)) return 'more signs'
  // Nor may it have a root, a bracket or an equals sign that neither the ink nor today's reading has.
  const times = (list: readonly string[], sign: string) => list.filter((char) => char === sign).length
  const today = own.map((entry) => entry.char)
  if (['√', '=', '±'].some((sign) => times(text, sign) > Math.max(times(ink.signs, sign), times(today, sign)))) return 'sign added'
  // One bracket read is a pair: its partner was taken for a letter.
  const pairs = Math.max(...['(', ')'].map((sign) => times(today, sign)), times(ink.signs, '('))
  if (times(text, '(') > pairs) return 'sign added'
  return null
}
