/**
 * The two-dimensional parts of a written formula: fractions, square roots and raised digits, found by where the ink stands.
 *
 * The line model reads one row of characters. `1` over `x` gives it one unreadable sign, a raised 2 an apostrophe. So a formula
 * is taken apart here, each row is read on its own, and the reading is put together as text: `12/(v+3)`, `√(p²-9)`, `x²`.
 */
import type { InkBox } from './inkLineRepair'
import { boxAround, type InkPath } from './inkPageLayout'

const height = (box: InkBox) => box.bottom - box.top
const width = (box: InkBox) => box.right - box.left
const centerX = (box: InkBox) => (box.left + box.right) / 2
const centerY = (box: InkBox) => (box.top + box.bottom) / 2
const quantile = (values: number[], part: number) => (values.length ? [...values].sort((first, second) => first - second)[Math.min(values.length - 1, Math.floor(values.length * part))] : 0)

export type Fraction = { kind: 'fraction'; bar: number; over: number[]; under: number[]; box: InkBox }
export type Root = { kind: 'root'; sign: number[]; inside: number[]; box: InkBox }
export type FormulaPart = Fraction | Root

const isFlat = (box: InkBox) => height(box) <= width(box) * 0.22

/**
 * The ink that stands on (`side` -1) or hangs under (`side` 1) the bar, or null when it is no part of a fraction: too far
 * away, reaching past the ends of the bar, or going on beside it, as the words above and below a drawn line do.
 */
const besideBar = (boxes: readonly InkBox[], members: readonly number[], bar: number, side: -1 | 1, size: number): number[] | null => {
  const line = boxes[bar]
  const level = centerY(line)
  const slack = Math.max(size * 0.35, width(line) * 0.06)
  const distance = (box: InkBox) => (side < 0 ? level - box.bottom : box.top - level)
  const at = members.filter((index) => index !== bar && Math.min(boxes[index].right, line.right) - Math.max(boxes[index].left, line.left) > Math.min(width(boxes[index]) * 0.5, width(line) * 0.5) - 0.01
    && (side < 0 ? centerY(boxes[index]) < level : centerY(boxes[index]) > level))
  const nearest = at.filter((index) => distance(boxes[index]) <= size * 1.3 && height(boxes[index]) >= size * 0.35)
  if (!nearest.length) return null
  if (Math.min(...nearest.map((index) => distance(boxes[index]))) > size * 1.1) return null
  let block = boxAround(nearest.map((index) => boxes[index]))
  if (height(block) > size * 4.5) return null
  const found = new Set(nearest)
  // Raised digits, dots and signs of the same row; then a second row only when it hangs on a bar or a root of its own.
  for (let grown = true; grown;) {
    grown = false
    for (const index of at) {
      if (found.has(index)) continue
      const box = boxes[index]
      const reach = isFlat(box) && width(box) > size * 0.9 ? size * 0.7 : size * 0.12
      if (box.bottom < block.top - reach || box.top > block.bottom + reach) continue
      if (centerY(box) < block.top - reach || centerY(box) > block.bottom + reach) continue
      found.add(index)
      block = boxAround([block, box])
      grown = true
    }
  }
  if (block.left < line.left - slack || block.right > line.right + slack || height(block) > size * 4.5) return null
  const goesOn = members.some((index) => {
    if (index === bar || found.has(index)) return false
    const box = boxes[index]
    if (height(box) < size * 0.4 || centerY(box) < block.top || centerY(box) > block.bottom) return false
    // Beside the bar itself: the rest of the formula, not of this row.
    if (box.top < level - size * 0.2 && box.bottom > level + size * 0.2) return false
    return box.left > block.right - 1 ? box.left - block.right < size * 0.5 : block.left - box.right < size * 0.5 && box.right < block.left + 1
  })
  return goesOn ? null : [...found]
}

/** Fractions among `members`, the widest first; a fraction inside another one is part of it. `size` is the height of a digit. */
const fractionsIn = (paths: readonly InkPath[], boxes: readonly InkBox[], members: readonly number[], size: number): Fraction[] => {
  // A long root with its roof is flat as well.
  const bars = members.filter((index) => isFlat(boxes[index]) && width(boxes[index]) >= size * 0.85 && rootHook(paths[index], boxes[index], size) === null)
    .sort((first, second) => width(boxes[second]) - width(boxes[first]))
  const found: Fraction[] = []
  const used = new Set<number>()
  // Only an accepted fraction changes the available strokes. Most flat strokes are rejected.
  let free = members
  let upright = free.filter((index) => !isFlat(boxes[index]))
  for (const bar of bars) {
    if (used.has(bar)) continue
    const line = boxes[bar]
    const crossed = upright.some((index) => centerX(boxes[index]) > line.left && centerX(boxes[index]) < line.right
      && centerY(line) - boxes[index].top > size * 0.35 && boxes[index].bottom - centerY(line) > size * 0.35)
    if (crossed) continue
    // Letters right at both ends: the bar of a t or an f in a word.
    const level = centerY(line)
    const beside = (gap: (box: InkBox) => number) => upright.some((index) => height(boxes[index]) >= size * 0.5
      && boxes[index].top < level + size * 0.1 && boxes[index].bottom > level - size * 0.1 && gap(boxes[index]) > -size * 0.3 && gap(boxes[index]) < size * 0.2)
    if (beside((box) => line.left - box.right) || beside((box) => box.left - line.right)) continue
    const over = besideBar(boxes, free, bar, -1, size)
    const under = over && besideBar(boxes, free, bar, 1, size)
    if (!over || !under || over.some((index) => under.includes(index))) continue
    // The bar of a fraction is about as wide as the wider of its parts. A line under a heading or between two rows is not.
    const widest = Math.max(...[over, under].map((part) => width(boxAround(part.map((index) => boxes[index])))))
    if (width(line) > widest + size * 3.2) continue
    if ([over, under].some((part) => Math.max(...part.map((index) => height(boxes[index]))) < size * 0.5)) continue
    const strokes = [bar, ...over, ...under]
    strokes.forEach((index) => used.add(index))
    free = free.filter((index) => !used.has(index))
    upright = upright.filter((index) => !used.has(index))
    found.push({ kind: 'fraction', bar, over, under, box: boxAround(strokes.map((index) => boxes[index])) })
  }
  return found
}

/** Where the hook of a root ends and its roof begins, or null when the path is no root. The roof lies over the ink of the root. */
const rootHook = (path: InkPath, box: InkBox, size: number): number | null => {
  if (width(box) < size * 1.1 || height(box) < size * 0.8 || path.length < 4) return null
  const forward = path[0].x <= path[path.length - 1].x ? path : [...path].reverse()
  let low = 0
  forward.forEach((point, at) => { if (point.y > forward[low].y) low = at })
  const foot = forward[low]
  if (foot.x > box.left + Math.min(width(box) * 0.45, size * 1.2) || low === forward.length - 1) return null
  // The hook starts low, not at the height of the roof as a letter does.
  if (forward[0].y < box.top + height(box) * 0.2) return null
  const after = forward.slice(low + 1)
  const roof = after.findIndex((point) => point.y <= box.top + height(box) * 0.3)
  if (roof < 0) return null
  const start = after[roof].x
  if (start - foot.x > size * 1.3 || box.right - start < Math.max(size * 0.8, width(box) * 0.45)) return null
  // The roof is one straight line; two letters joined at their tops are not.
  const levels = after.slice(roof).filter((point) => point.x >= start + (box.right - start) * 0.15).map((point) => point.y)
  if (!levels.length) return null
  return Math.max(...levels) - Math.min(...levels) <= Math.max(size * 0.3, (box.right - start) * 0.12) ? foot.x : null
}

const rootsIn = (paths: readonly InkPath[], boxes: readonly InkBox[], members: readonly number[], size: number): Root[] => {
  const found: Root[] = []
  const used = new Set<number>()
  const candidates = [...members].sort((first, second) => width(boxes[second]) - width(boxes[first]))
  for (const sign of candidates) {
    if (used.has(sign)) continue
    let strokes = [sign]
    let box = boxes[sign]
    let foot = rootHook(paths[sign], box, size)
    if (foot === null && height(box) >= size * 0.8 && width(box) <= size * 1.6) {
      // The roof drawn as a stroke of its own, from the tip of the hook.
      const path = paths[sign]
      const tip = path.reduce((best, point) => (point.x - point.y > best.x - best.y ? point : best), path[0])
      const roof = members.find((index) => index !== sign && !used.has(index) && isFlat(boxes[index]) && width(boxes[index]) >= size * 0.6
        && Math.abs(boxes[index].left - tip.x) < size * 0.3 && Math.abs(paths[index][0].x < paths[index][paths[index].length - 1].x ? paths[index][0].y - tip.y : paths[index][paths[index].length - 1].y - tip.y) < size * 0.3)
      if (roof !== undefined) {
        const [along, roofPath] = [path[0].x <= path[path.length - 1].x ? path : [...path].reverse(), paths[roof]]
        const joined = [...along, ...(roofPath[0].x <= roofPath[roofPath.length - 1].x ? roofPath : [...roofPath].reverse())]
        strokes = [sign, roof]
        box = boxAround([box, boxes[roof]])
        // The tip of the hook is as high as its roof; the arch of a `g` before a plus stands above the bar.
        foot = boxes[roof].top - box.top <= size * 0.15 ? rootHook(joined, box, size) : null
      }
    }
    if (foot === null) continue
    const from = foot
    const roof = box
    const inside = members.filter((index) => !strokes.includes(index) && !used.has(index)
      && centerX(boxes[index]) > from && centerX(boxes[index]) < roof.right + size * 0.15
      && centerY(boxes[index]) > roof.top - size * 0.05 && centerY(boxes[index]) < roof.bottom + size * 0.35)
    if (!inside.some((index) => height(boxes[index]) >= size * 0.4)) continue
    // Nothing under a root runs through its roof, as the stem of a t does.
    if (members.some((index) => !strokes.includes(index) && !isFlat(boxes[index]) && centerX(boxes[index]) > from + size * 0.4 && centerX(boxes[index]) < roof.right
      && boxes[index].top < roof.top - size * 0.12 && boxes[index].bottom > roof.top + size * 0.4)) continue
    ;[...strokes, ...inside].forEach((index) => used.add(index))
    found.push({ kind: 'root', sign: strokes, inside, box: boxAround([...strokes, ...inside].map((index) => boxes[index])) })
  }
  return found
}

/** The strokes of a part. */
export const partStrokes = (part: FormulaPart) => (part.kind === 'root' ? [...part.sign, ...part.inside] : [part.bar, ...part.over, ...part.under])

/**
 * True for ink that was traced from a scan: most strokes are short pieces that start exactly where others end. A pen does not
 * do that. Their sizes and places say nothing about signs, so such ink has no formula parts here and is read as before.
 */
export const isPieced = (paths: readonly InkPath[], members: readonly number[]) => {
  const ends = new Map<string, number>()
  const keys = members.map((index) => [paths[index][0], paths[index][paths[index].length - 1]].map((point) => `${Math.round(point.x * 4)},${Math.round(point.y * 4)}`))
  for (const pair of keys) for (const key of new Set(pair)) ends.set(key, (ends.get(key) ?? 0) + 1)
  return keys.filter((pair) => pair.some((key) => (ends.get(key) ?? 0) > 1)).length * 2 > members.length
}

/** Typical height of a digit or a letter without its stem among `members`. */
export const digitHeight = (boxes: readonly InkBox[], members: readonly number[]) => {
  const heights = members.map((index) => boxes[index]).filter((box) => !isFlat(box)).map(height)
  const tall = quantile(heights, 0.8)
  return Math.max(2, quantile(heights.filter((value) => value >= tall * 0.35), 0.5))
}

/** The outermost fractions and roots of a row or a page, from left to right. What is inside one of them is found when it is read. */
export const formulaParts = (paths: readonly InkPath[], boxes: readonly InkBox[], members: readonly number[], size: number): FormulaPart[] => {
  const fractions = fractionsIn(paths, boxes, members, size)
  const inFraction = new Set(fractions.flatMap(partStrokes))
  const roots = rootsIn(paths, boxes, members.filter((index) => !inFraction.has(index)), size)
  // A root over a whole fraction holds it: look again with the fraction as part of the root.
  const wide = rootsIn(paths, boxes, members, size).filter((root) => fractions.some((fraction) => partStrokes(fraction).every((index) => root.inside.includes(index))))
  const covered = new Set(wide.flatMap(partStrokes))
  return [
    ...wide,
    ...fractions.filter((part) => !partStrokes(part).some((index) => covered.has(index))),
    ...roots.filter((part) => !partStrokes(part).some((index) => covered.has(index))),
  ].sort((first, second) => first.box.left - second.box.left)
}

/** The bar of a `5` drawn as a stroke of its own: at the top of the body, going on to its right. */
export const topOfFive = (body: InkBox, bar: InkBox, size: number) => height(bar) < size * 0.6 && width(bar) > height(bar) * 1.3 && width(bar) > size * 0.3
  && height(body) > size * 0.7 && width(body) < size * 1.2 && !isFlat(body)
  && Math.abs(centerY(bar) - body.top) < size * 0.35 && bar.left > body.left - size * 0.1 && bar.left < body.left + width(body) * 0.6 && bar.right > body.right

/** Groups of small strokes standing raised right behind a character: exponents. Each from left to right. */
export const raisedGroups = (boxes: readonly InkBox[], members: readonly number[], size: number): number[][] => {
  const order = [...members].sort((first, second) => boxes[first].left - boxes[second].left)
  const raised = new Set<number>()
  for (const index of order) {
    const box = boxes[index]
    if (isFlat(box) || height(box) < size * 0.28 || height(box) > size * 1.5 || order.some((other) => other !== index && topOfFive(boxes[other], box, size))) continue
    // The character it belongs to: the nearest one at its left that stands on the line.
    const before = order.filter((other) => other !== index && !raised.has(other) && !isFlat(boxes[other]) && height(boxes[other]) >= size * 0.4
      && centerX(boxes[other]) < centerX(box) && boxes[other].right < box.left + width(box) * 0.6 + size * 0.1)
    if (!before.length) continue
    const right = Math.max(...before.map((other) => boxes[other].right))
    if (box.left - right > size * 1.1) continue
    const base = boxAround(before.filter((other) => boxes[other].right > right - size * 0.5).map((other) => boxes[other]))
    if (height(base) > size * 3.5) continue
    // Only the lower part of a tall bracket or letter counts as the line.
    const reach = Math.min(height(base), size * 1.4)
    if (box.bottom > base.bottom - reach * 0.42 || box.top > base.top + height(base) * 0.3) continue
    // A large one only when it stands almost whole above the character.
    if (height(box) > Math.max(size * 1.05, height(base) * 0.75) && box.bottom > base.top + height(base) * 0.3) continue
    raised.add(index)
  }
  const groups: number[][] = []
  let right = -Infinity
  for (const index of order.filter((entry) => raised.has(entry))) {
    if (boxes[index].left <= right + size * 0.15) groups.at(-1)!.push(index)
    else groups.push([index])
    right = Math.max(right, boxes[index].right)
  }
  return groups
}

/** Drawn as one line, not as a flat `v`. */
const isStraight = (path: InkPath, box: InkBox) => {
  const [first, last] = [path[0], path[path.length - 1]]
  const length = Math.hypot(last.x - first.x, last.y - first.y)
  if (height(box) <= width(box) * 0.35) return true
  if (length < width(box) * 0.7) return false
  return path.every((point) => Math.abs((last.x - first.x) * (first.y - point.y) - (first.x - point.x) * (last.y - first.y)) / length <= length * 0.22)
}

export type InkSign = { char: '=' | '+' | '±' | '-' | '·' | '|' | '(' | ')'; strokes: number[]; box: InkBox }

/** A tall thin stroke that bends to one side all the way is a bracket. -1: it opens, 1: it closes, 0: neither. */
const bracketSide = (path: InkPath, box: InkBox, size: number): -1 | 0 | 1 => {
  if (height(box) < size * 1.2 || height(box) > size * 5 || width(box) > height(box) * 0.42 || width(box) < height(box) * 0.05 || path.length < 3) return 0
  const [first, last] = [path[0], path[path.length - 1]]
  // Its ends are its top and its bottom, about under each other.
  if (Math.abs(first.y - last.y) < height(box) * 0.88 || Math.abs(first.x - last.x) > height(box) * 0.28) return 0
  const bends = path.map((point) => point.x - (first.x + ((last.x - first.x) * (point.y - first.y)) / (last.y - first.y)))
  const [left, right] = [-Math.min(...bends), Math.max(...bends)]
  if (Math.max(left, right) < height(box) * 0.07 || Math.min(left, right) > Math.max(left, right) * 0.3) return 0
  return left > right ? -1 : 1
}

/**
 * The signs of a row that their strokes tell without any reading: `=`, `+` and `±`, and brackets when each has its partner.
 * In a `formula` also the minus, the dot between factors, and the bar before the next step.
 */
export const inkSigns = (paths: readonly InkPath[], boxes: readonly InkBox[], members: readonly number[], size: number, formula: boolean): InkSign[] => {
  const flat = members.filter((index) => height(boxes[index]) < width(boxes[index]) * 0.6 && width(boxes[index]) > size * 0.2 && width(boxes[index]) < size * 1.6)
  /** Nothing else stands above, between or under the strokes, as it does with the bars of a `z` or an `F`. */
  const alone = (strokes: number[], box: InkBox, room: number) => members.every((index) => strokes.includes(index)
    || boxes[index].left > box.right - size * 0.1 || boxes[index].right < box.left - room)
  const found: InkSign[] = []
  const add = (char: InkSign['char'], strokes: number[]) => {
    const box = boxAround(strokes.map((index) => boxes[index]))
    // A stem right at the start makes two bars an F.
    if (!alone(strokes, box, char === '=' ? size * 0.05 : -size * 0.08) || found.some((sign) => sign.strokes.some((index) => strokes.includes(index)))) return
    found.push({ char, strokes, box })
  }
  for (const upright of members) {
    const stem = boxes[upright]
    if (width(stem) > height(stem) * 0.45 || height(stem) < size * 0.25 || height(stem) > size * (formula ? 1.7 : 1.15)) continue
    // The bar of a plus crosses the middle of its stem and is about as long; that of a t is higher up or shorter.
    const across = flat.filter((index) => index !== upright && centerX(stem) > boxes[index].left + width(boxes[index]) * 0.2 && centerX(stem) < boxes[index].right - width(boxes[index]) * 0.2
      && Math.abs(centerY(boxes[index]) - centerY(stem)) < height(stem) * (width(boxes[index]) >= height(stem) * 0.6 ? 0.25 : 0.12) && width(boxes[index]) >= height(stem) * (formula ? 0.4 : 0.6))
    if (across.length !== 1) continue
    const below = flat.filter((index) => index !== across[0] && index !== upright && centerX(stem) > boxes[index].left && centerX(stem) < boxes[index].right
      && centerY(boxes[index]) >= stem.bottom - height(stem) * 0.15 && centerY(boxes[index]) < stem.bottom + size * 0.5)
    if (below.length === 1) add('±', [upright, across[0], below[0]])
    else add('+', [upright, across[0]])
  }
  for (const first of flat) {
    for (const second of flat) {
      const [upper, lower] = [boxes[first], boxes[second]]
      // The two dots of a colon are too short.
      if (Math.min(width(upper), width(lower)) < size * 0.35) continue
      const apart = centerY(lower) - centerY(upper)
      if (apart < size * 0.08 || apart > size * 0.65) continue
      if (Math.min(upper.right, lower.right) - Math.max(upper.left, lower.left) < Math.max(width(upper), width(lower)) * 0.45) continue
      // Among words, bent bars count only with room at both sides.
      const bent = !formula && [upper, lower].some((box) => height(box) >= width(box) * 0.45)
      const pair = boxAround([upper, lower])
      if (bent && members.some((index) => index !== first && index !== second && boxes[index].left < pair.right + size * 0.3 && boxes[index].right > pair.left - size * 0.3)) continue
      add('=', [first, second])
    }
  }
  const taken = new Set(found.flatMap((entry) => entry.strokes))
  const rest = members.filter((index) => !taken.has(index))
  const place = (char: InkSign['char'], index: number) => { taken.add(index); found.push({ char, strokes: [index], box: boxes[index] }) }
  const others = (index: number) => members.filter((other) => other !== index)
  if (formula) {
    for (const index of rest) {
      const box = boxes[index]
      if (height(box) > size * 1.5 && width(box) < height(box) * 0.12 && found.some((entry) => entry.char === '=' && entry.box.right < box.left)
        && others(index).every((other) => boxes[other].left > box.right + size * 0.25 || boxes[other].right < box.left - size * 0.4)) place('|', index)
    }
  }
  const open: number[] = []
  for (const index of [...rest].sort((first, second) => boxes[first].left - boxes[second].left)) {
    if (taken.has(index)) continue
    const side = bracketSide(paths[index], boxes[index], size)
    if (side < 0) open.push(index)
    else if (side > 0 && open.length) {
      place('(', open.pop() as number)
      place(')', index)
    }
  }
  if (!formula) return found
  const over = (index: number, room: number) => others(index).some((other) => boxes[other].left < boxes[index].right - room && boxes[other].right > boxes[index].left + room)
  for (const index of rest) {
    if (taken.has(index) || others(index).some((other) => topOfFive(boxes[other], boxes[index], size))) continue
    const box = boxes[index]
    // The nearest strokes at both sides tell where the line of writing is.
    const near = others(index).filter((other) => height(boxes[other]) >= size * 0.5 && Math.max(boxes[other].left - box.right, box.left - boxes[other].right) < size * 2.5)
    if (!near.length) continue
    const foot = quantile(near.map((other) => boxes[other].bottom), 0.5)
    const above = foot - centerY(box)
    if (flat.includes(index) && isStraight(paths[index], box) && width(box) >= size * 0.25 && above > size * 0.15 && above < size * 0.95 && !over(index, width(box) * 0.25)) place('-', index)
    else if (width(box) < size * 0.25 && height(box) < size * 0.25 && above > size * 0.28 && above < size * 0.8 && !over(index, -size * 0.12)) place('·', index)
  }
  return found
}

/** What joins two operands: such a part of a fraction or a root needs brackets when it is written in one row. */
export const needsBrackets = (text: string) => !/^[\p{L}\p{Nd}²³.,]+$/u.test(text.trim())
