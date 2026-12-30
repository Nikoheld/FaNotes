/**
 * What the ink of a formula row shows without reading it: how many signs stand there, and in which order those plain to see.
 * An answer of the formula model may change what a sign is, never how much is there. Whatever does not fit the ink is dropped.
 */
import type { InkBox } from './inkLineRepair'
import { boxAround, type InkPath } from './inkPageLayout'
import { formulaParts, inkSigns, partStrokes } from './inkFormulaLayout'
import type { FormulaChar } from './inkFormulaModel'

/** A sign of today's reading and where it stands. */
export type OwnSign = { char: string; box: InkBox | null }
/** `least`: how many signs stand there at least; `signs`: those told by their strokes, in reading order. */
export type InkEvidence = { least: number; signs: string[] }

const width = (box: InkBox) => box.right - box.left
/** Strokes closer than this (in digit heights) meet. */
const TOUCH = 0.06
/** Ink no wider than this (in digit heights) is one sign; wider, it may be several written in one go. */
const ONE_SIGN = 0.9
const centerX = (box: InkBox) => (box.left + box.right) / 2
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

export const inkEvidence = (paths: readonly InkPath[], boxes: readonly InkBox[], members: readonly number[], size: number, own: readonly OwnSign[] = []): InkEvidence => {
  let least = 0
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
      const parted = beside && groups.length > 0 && box.right - from < size * 1.25 && groups[groups.length - 1].some((other) => touch(paths[other], paths[index], size * TOUCH))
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
      // How many signs were written in one go only today's reading can tell.
      const read = width(box) <= size * ONE_SIGN ? 1 : own.filter((sign) => sign.box && !/[ ()^]/u.test(sign.char)
        && centerX(sign.box) > box.left && centerX(sign.box) < box.right && centerY(sign.box) > box.top && centerY(sign.box) < box.bottom).length
      least += Math.max(1, read)
    }
    const found = [
      ...plain.map((entry) => ({ at: centerX(entry.box), signs: [entry.char as string] })),
      ...parts.map((part) => ({ at: centerX(part.box), signs: part.kind === 'root' ? ['√', ...row(part.inside, depth + 1)] : [...row(part.over, depth + 1), '/', ...row(part.under, depth + 1)] })),
    ]
    return found.sort((first, second) => first.at - second.at).flatMap((entry) => entry.signs)
  }
  const signs = row(members, 0)
  return { least, signs }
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
  if (OPERATION.test(text[text.length - 1])) return 'unfinished'
  if (/[²³^]/u.test(text[0]) || (!behindBar && /[=·×/:)]/u.test(text[0]) && ink.signs[0] !== text[0])) return 'no start'
  if (!inOrder(ink.signs, text)) return 'sign lost'
  // Brackets do not count here: today's reading also writes some that are not on the page.
  const count = (chars: readonly string[]) => chars.filter((char) => !/[ ()^]/u.test(char)).length
  const [read, mine] = [count(text), count(own.map((entry) => entry.char))]
  if (text.length < ink.least) return 'fewer signs'
  if (read > Math.max(ink.least, mine) + 1) return 'more signs'
  return null
}
