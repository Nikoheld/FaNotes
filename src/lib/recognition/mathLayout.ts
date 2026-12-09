import type { MathLayoutAssignment, MathLayoutExample, MathRelationRole, RecognitionToken } from '../recognition'
import { SOURCE_HEIGHT, SOURCE_WIDTH, clamp, median } from './shared'

export const relationVector = (
  anchor: [number, number, number, number],
  child: [number, number, number, number],
) => {
  const [anchorX, anchorY, anchorWidth, anchorHeight] = anchor
  const [childX, childY, childWidth, childHeight] = child
  return {
    relativeCenterX: (childX + childWidth / 2 - (anchorX + anchorWidth / 2)) / Math.max(0.01, anchorWidth),
    relativeCenterY: (childY + childHeight / 2 - (anchorY + anchorHeight / 2)) / Math.max(0.01, anchorHeight),
    relativeWidth: childWidth / Math.max(0.01, anchorWidth),
    relativeHeight: childHeight / Math.max(0.01, anchorHeight),
  }
}

export const learnedRelationDistance = (
  anchorLabelId: string | undefined,
  childLabelId: string | undefined,
  anchor: [number, number, number, number],
  child: [number, number, number, number],
  role: MathRelationRole,
  examples: MathLayoutExample[],
) => {
  if (!anchorLabelId) return Number.POSITIVE_INFINITY
  const vector = relationVector(anchor, child)
  const matches = examples.filter((example) => (
    example.anchorLabelId === anchorLabelId &&
    example.role === role &&
    (!childLabelId || example.childLabelId === childLabelId || example.childLabelId === '*')
  ))
  const fallback = matches.length ? matches : examples.filter((example) => (
    example.anchorLabelId === anchorLabelId && example.role === role
  ))
  return fallback.reduce((best, example) => {
    const distance = Math.hypot(
      (vector.relativeCenterX - example.relativeCenterX) * 0.55,
      (vector.relativeCenterY - example.relativeCenterY) * 1.25,
      (vector.relativeWidth - example.relativeWidth) * 0.18,
      (vector.relativeHeight - example.relativeHeight) * 0.35,
    )
    return Math.min(best, distance)
  }, Number.POSITIVE_INFINITY)
}

export const LARGE_OPERATOR_IDS = new Set([
  'operator_sum',
  'operator_product',
  'operator_integral',
  'operator_double_integral',
  'operator_triple_integral',
  'operator_contour_integral',
  'operator_big_union',
  'operator_big_intersection',
])

type FormattedAtom = {
  value: string
  bbox: [number, number, number, number]
  sourceId?: string
  labelId?: string
  char?: string
  spaceBefore?: boolean
  lineBreakBefore?: boolean
}

type MathLayoutItem = {
  key: string
  bbox: [number, number, number, number]
  token?: RecognitionToken
  value?: string
  isCompound?: boolean
  labelId?: string
}

const scriptRole = (
  base: FormattedAtom,
  candidate: FormattedAtom,
  layoutExamples: MathLayoutExample[] = [],
) => {
  const [baseX, baseY, baseWidth, baseHeight] = base.bbox
  const [candidateX, candidateY, candidateWidth, candidateHeight] = candidate.bbox
  if (candidateHeight > baseHeight * 0.76) return null

  const candidateCenterX = candidateX + candidateWidth / 2
  const candidateCenterY = candidateY + candidateHeight / 2
  const candidateBottom = candidateY + candidateHeight
  const baseBottom = baseY + baseHeight
  const nearBase = (
    candidateCenterX >= baseX + baseWidth * 0.34 &&
    candidateX <= baseX + baseWidth + Math.max(0.12, baseWidth * 1.4)
  )
  if (!nearBase) return null

  // A smaller following letter is not a subscript merely because a tall
  // capital/ascender gives it a lower centre. Real handwriting has noticeably
  // more baseline jitter than rendered type: six percent of the base height
  // was small enough to turn an ordinary `Ha` into `H_{a}`. Require a clear
  // displacement relative to both glyphs. Eleven percent still classified
  // roughly one in six realistic height/jitter combinations as a script in a
  // systematic baseline sweep. Sixteen percent covers ordinary pen drift but
  // remains far below the displacement of genuine indices and limits.
  // Learned layout examples may refine
  // a genuinely displaced candidate below, but never relax this hard gate.
  const verticalProtrusion = Math.max(
    0.005,
    baseHeight * 0.16,
    candidateHeight * 0.2,
  )
  const supportsSuperscript = (
    candidateY <= baseY - verticalProtrusion &&
    candidateBottom <= baseY + baseHeight * 0.58
  )
  const supportsSubscript = (
    candidateBottom >= baseBottom + verticalProtrusion &&
    candidateY >= baseY + baseHeight * 0.42
  )
  if (!supportsSuperscript && !supportsSubscript) return null

  const learnedSuperscript = learnedRelationDistance(
    base.labelId,
    candidate.labelId,
    base.bbox,
    candidate.bbox,
    'superscript',
    layoutExamples,
  )
  const learnedSubscript = learnedRelationDistance(
    base.labelId,
    candidate.labelId,
    base.bbox,
    candidate.bbox,
    'subscript',
    layoutExamples,
  )
  const learnedBest = Math.min(learnedSuperscript, learnedSubscript)
  if (learnedBest < 0.68) {
    if (learnedSuperscript <= learnedSubscript && supportsSuperscript) return 'superscript' as const
    if (learnedSubscript < learnedSuperscript && supportsSubscript) return 'subscript' as const
    // A previously learned relation may rank the wrong side after a noisy
    // sample. Geometry remains the hard safety boundary; training can refine
    // a valid script position but can no longer turn baseline text into one.
    if (supportsSuperscript && learnedSuperscript < 0.68) return 'superscript' as const
    if (supportsSubscript && learnedSubscript < 0.68) return 'subscript' as const
  }
  if (supportsSuperscript && candidateCenterY <= baseY + baseHeight * 0.31) return 'superscript' as const
  if (supportsSubscript && candidateCenterY >= baseY + baseHeight * 0.69) return 'subscript' as const
  return null
}

const isLatinWordAtom = (atom: FormattedAtom) => Boolean(
  atom.char && /^\p{L}$/u.test(atom.char) && (
    atom.labelId?.startsWith('latin_') || atom.labelId?.startsWith('german_')
  ),
)

const wordAtomNeighbour = (first: FormattedAtom, second: FormattedAtom) => {
  if (!isLatinWordAtom(first) || !isLatinWordAtom(second)) return false
  const gap = second.bbox[0] - (first.bbox[0] + first.bbox[2])
  if (second.spaceBefore || second.lineBreakBefore) return false
  const physicalXHeight = Math.min(first.bbox[3], second.bbox[3]) * SOURCE_HEIGHT / SOURCE_WIDTH
  return gap <= clamp(physicalXHeight * 0.46, 0.018, 0.05)
}

/**
 * A tall capital or ascender and the x-height body of the next letter can
 * satisfy a pairwise subscript test even though both belong to one ordinary
 * word.  Verify such a relation against the complete local letter run: a
 * dictionary-backed/title-cased run whose candidate and base still share the
 * run's baseline is prose, not a script.  A real `x_{max}` keeps its separate
 * lower baseline and its substantially smaller glyphs, so it is not blocked.
 */
const ordinaryWordScriptConflict = (
  atoms: FormattedAtom[],
  baseIndex: number,
  candidateIndex: number,
) => {
  const base = atoms[baseIndex]
  const candidate = atoms[candidateIndex]
  if (!base || !candidate || !isLatinWordAtom(base) || !isLatinWordAtom(candidate)) return false

  let start = baseIndex
  while (start > 0 && wordAtomNeighbour(atoms[start - 1], atoms[start])) start -= 1
  let end = candidateIndex
  while (end + 1 < atoms.length && wordAtomNeighbour(atoms[end], atoms[end + 1])) end += 1
  const run = atoms.slice(start, end + 1)
  if (run.length < 2 || !run.every(isLatinWordAtom)) return false
  if (run.length === 2) {
    // A following letter that still has a normal body size shares the word
    // baseline. A genuinely smaller index stays below this ratio.
    if (candidate.bbox[3] < base.bbox[3] * 0.58) return false
    const pairBottoms = run.map((atom) => atom.bbox[1] + atom.bbox[3])
    const pairBaseline = median(pairBottoms)
    const pairTolerance = Math.max(0.012, median(run.map((atom) => atom.bbox[3])) * 0.45)
    return pairBottoms.every((bottom) => Math.abs(bottom - pairBaseline) <= pairTolerance)
  }

  const bottoms = run.map((atom) => atom.bbox[1] + atom.bbox[3])
  const heights = run.map((atom) => atom.bbox[3])
  const baseline = median(bottoms)
  const referenceHeight = median(heights)
  const tolerance = Math.max(0.012, referenceHeight * 0.45)
  const baseBottom = base.bbox[1] + base.bbox[3]
  const candidateBottom = candidate.bbox[1] + candidate.bbox[3]
  if (
    Math.abs(baseBottom - baseline) > tolerance ||
    Math.abs(candidateBottom - baseline) > tolerance
  ) return false

  return run.some((atom, index) => {
    const absoluteIndex = start + index
    return absoluteIndex !== baseIndex && absoluteIndex !== candidateIndex &&
      Math.abs(atom.bbox[1] + atom.bbox[3] - candidateBottom) <= tolerance
  })
}

const combinedItemBounds = (
  items: MathLayoutItem[],
  fallback: [number, number, number, number],
) => items.reduce<[number, number, number, number]>((bounds, item) => {
  const [x, y, width, height] = item.bbox
  const minX = Math.min(bounds[0], x)
  const minY = Math.min(bounds[1], y)
  const maxX = Math.max(bounds[0] + bounds[2], x + width)
  const maxY = Math.max(bounds[1] + bounds[3], y + height)
  return [minX, minY, maxX - minX, maxY - minY]
}, [...fallback])

const itemValue = (item: MathLayoutItem, mode: 'text' | 'latex') => {
  if (item.value !== undefined) return item.value
  if (!item.token) return ''
  return mode === 'latex' ? item.token.latex : item.token.char
}

type LimitRole = 'upper' | 'lower'

const collectLimitItems = (
  anchor: MathLayoutItem,
  items: MathLayoutItem[],
  role: LimitRole,
  layoutExamples: MathLayoutExample[],
) => {
  const [anchorX, anchorY, anchorWidth, anchorHeight] = anchor.bbox
  const anchorRight = anchorX + anchorWidth
  const candidates = items.filter((item) => {
    if (item === anchor || item.token?.isLayout || (item.token && LARGE_OPERATOR_IDS.has(item.token.labelId))) {
      return false
    }
    const [x, y, width, height] = item.bbox
    if (height > anchorHeight * 0.8 && !item.isCompound) return false
    const centerX = x + width / 2
    const centerY = y + height / 2
    const learnedUpper = learnedRelationDistance(
      anchor.token?.labelId ?? anchor.labelId,
      item.token?.labelId ?? item.labelId,
      anchor.bbox,
      item.bbox,
      'upper_limit',
      layoutExamples,
    )
    const learnedLower = learnedRelationDistance(
      anchor.token?.labelId ?? anchor.labelId,
      item.token?.labelId ?? item.labelId,
      anchor.bbox,
      item.bbox,
      'lower_limit',
      layoutExamples,
    )
    const learnedBest = Math.min(learnedUpper, learnedLower)
    if (learnedBest < 0.72) {
      return role === 'upper' ? learnedUpper <= learnedLower : learnedLower < learnedUpper
    }
    if (centerX < anchorX - anchorWidth * 0.55) return false
    if (centerX > anchorRight + Math.max(0.18, anchorWidth * 2.8)) return false
    return role === 'upper'
      ? centerY <= anchorY + anchorHeight * 0.33
      : centerY >= anchorY + anchorHeight * 0.67
  })
  const selected = candidates.filter((item) => {
    const learnedDistance = learnedRelationDistance(
      anchor.token?.labelId ?? anchor.labelId,
      item.token?.labelId ?? item.labelId,
      anchor.bbox,
      item.bbox,
      role === 'upper' ? 'upper_limit' : 'lower_limit',
      layoutExamples,
    )
    if (learnedDistance < 0.72) return true
    const centerX = item.bbox[0] + item.bbox[2] / 2
    return centerX <= anchorRight + anchorWidth * 0.72 + 0.008
  })
  if (selected.length === 0) return []

  const selectedKeys = new Set(selected.map((item) => item.key))
  const maximumGap = Math.max(0.018, anchorWidth * 0.34)
  let changed = true
  while (changed) {
    changed = false
    candidates.forEach((candidate) => {
      if (selectedKeys.has(candidate.key)) return
      const [candidateX, candidateY, candidateWidth, candidateHeight] = candidate.bbox
      const candidateCenterY = candidateY + candidateHeight / 2
      const connected = selected.some((item) => {
        const [x, y, width, height] = item.bbox
        const gap = Math.max(candidateX - (x + width), x - (candidateX + candidateWidth), 0)
        const verticallyAligned = Math.abs(candidateCenterY - (y + height / 2)) <= anchorHeight * 0.28
        return gap <= maximumGap && verticallyAligned
      })
      if (connected) {
        selected.push(candidate)
        selectedKeys.add(candidate.key)
        changed = true
      }
    })
  }
  return selected.sort((first, second) => first.bbox[0] - second.bbox[0])
}

const groupLargeOperatorLimits = (
  items: MathLayoutItem[],
  mode: 'text' | 'latex',
  depth: number,
  layoutExamples: MathLayoutExample[],
) => {
  const working = [...items]
  const anchors = items
    .filter((item) => item.token && LARGE_OPERATOR_IDS.has(item.token.labelId))
    .sort((first, second) => first.bbox[0] - second.bbox[0])

  anchors.forEach((anchor) => {
    if (!working.some((item) => item.key === anchor.key)) return
    const upper = collectLimitItems(anchor, working, 'upper', layoutExamples)
    const upperKeys = new Set(upper.map((item) => item.key))
    const lower = collectLimitItems(
      anchor,
      working.filter((item) => !upperKeys.has(item.key)),
      'lower',
      layoutExamples,
    )
    if (upper.length === 0 && lower.length === 0) return

    const upperValue = formatMathItems(upper, mode, depth + 1, layoutExamples)
    const lowerValue = formatMathItems(lower, mode, depth + 1, layoutExamples)
    const baseValue = itemValue(anchor, mode)
    const value = mode === 'latex'
      ? `${baseValue}${lowerValue ? `_{${lowerValue}}` : ''}${upperValue ? `^{${upperValue}}` : ''}`
      : `${baseValue}${lowerValue ? `_${lower.length > 1 || lower.some((item) => item.isCompound) ? `(${lowerValue})` : lowerValue}` : ''}${upperValue ? `^${upper.length > 1 || upper.some((item) => item.isCompound) ? `(${upperValue})` : upperValue}` : ''}`
    const members = [anchor, ...upper, ...lower]
    const memberKeys = new Set(members.map((item) => item.key))
    for (let index = working.length - 1; index >= 0; index -= 1) {
      if (memberKeys.has(working[index].key)) working.splice(index, 1)
    }
    working.push({
      key: `limits-${anchor.key}`,
      bbox: combinedItemBounds(members, anchor.bbox),
      value,
      isCompound: true,
      labelId: anchor.token?.labelId ?? anchor.labelId,
    })
  })
  return working
}

function formatLinearItems(
  items: MathLayoutItem[],
  mode: 'text' | 'latex',
  depth: number,
  layoutExamples: MathLayoutExample[],
) {
  const sorted = groupLargeOperatorLimits(items, mode, depth, layoutExamples)
    .filter((item) => !item.token?.isLayout)
    .sort((a, b) => a.bbox[0] - b.bbox[0])
  const consumed = new Set<number>()
  const atoms: FormattedAtom[] = []
  let absoluteBarIndex = 0

  sorted.forEach((item, index) => {
    if (consumed.has(index)) return
    if (item.token?.labelId !== 'operator_sqrt') {
      const value = mode === 'latex' && item.token?.labelId === 'absolute_bar'
        ? absoluteBarIndex++ % 2 === 0 ? '\\lvert' : '\\rvert'
        : itemValue(item, mode)
      atoms.push({
        value,
        bbox: item.bbox,
        sourceId: item.token?.id ?? item.key,
        labelId: item.token?.labelId ?? item.labelId,
        char: item.token?.char,
        spaceBefore: item.token?.spaceBefore,
        lineBreakBefore: item.token?.lineBreakBefore,
      })
      return
    }

    const [rootX, rootY, rootWidth, rootHeight] = item.bbox
    const innerItems: MathLayoutItem[] = []
    for (let childIndex = index + 1; childIndex < sorted.length; childIndex += 1) {
      const child = sorted[childIndex]
      const [childX, childY, childWidth, childHeight] = child.bbox
      const centerX = childX + childWidth / 2
      const centerY = childY + childHeight / 2
      const isInside = (
        centerX > rootX + rootWidth * 0.22 &&
        centerX < rootX + rootWidth * 0.98 &&
        centerY > rootY + rootHeight * 0.08 &&
        centerY < rootY + rootHeight * 1.05
      )
      if (isInside) {
        innerItems.push(child)
        consumed.add(childIndex)
      }
    }
    const inner = formatMathItems(innerItems, mode, depth + 1, layoutExamples)
    const value = mode === 'latex'
      ? inner ? `\\sqrt{${inner}}` : '\\sqrt{}'
      : `√${innerItems.length > 1 || innerItems.some((child) => child.isCompound) ? `(${inner})` : inner}`
    atoms.push({ value, bbox: combinedItemBounds(innerItems, item.bbox), labelId: item.token.labelId })
  })

  const groups: { base: FormattedAtom; superscript: FormattedAtom[]; subscript: FormattedAtom[] }[] = []
  atoms.forEach((atom, atomIndex) => {
    const previous = groups.at(-1)
    if (previous) {
      const role = scriptRole(previous.base, atom, layoutExamples)
      const baseIndex = atoms.indexOf(previous.base)
      if (role && !ordinaryWordScriptConflict(atoms, baseIndex, atomIndex)) {
        previous[role].push(atom)
        return
      }
    }
    groups.push({ base: atom, superscript: [], subscript: [] })
  })

  return groups.map((group) => {
    const superscript = group.superscript.map((atom) => atom.value).join(mode === 'latex' ? ' ' : '')
    const subscript = group.subscript.map((atom) => atom.value).join(mode === 'latex' ? ' ' : '')
    if (mode === 'latex') {
      return `${group.base.value}${subscript ? `_{${subscript}}` : ''}${superscript ? `^{${superscript}}` : ''}`
    }
    const textSubscript = subscript ? `_${group.subscript.length > 1 ? `(${subscript})` : subscript}` : ''
    const textSuperscript = superscript ? `^${group.superscript.length > 1 ? `(${superscript})` : superscript}` : ''
    return `${group.base.value}${textSubscript}${textSuperscript}`
  }).join(mode === 'latex' ? ' ' : '')
}

const fractionParts = (bar: MathLayoutItem, items: MathLayoutItem[]) => {
  const [barX, barY, barWidth, barHeight] = bar.bbox
  const barCenterY = barY + barHeight / 2
  const marginX = Math.max(0.006, barWidth * 0.045)
  const toleranceY = Math.max(0.006, barHeight * 0.8)
  const candidates = items.filter((item) => {
    if (item === bar) return false
    const [x, , width] = item.bbox
    const centerX = x + width / 2
    return centerX >= barX - marginX && centerX <= barX + barWidth + marginX
  })
  const numerator = candidates.filter((item) => {
    const [, y, , height] = item.bbox
    return y + height <= barCenterY + toleranceY && y + height / 2 < barCenterY
  })
  const denominator = candidates.filter((item) => {
    const [, y, , height] = item.bbox
    return y >= barCenterY - toleranceY && y + height / 2 > barCenterY
  })
  return { numerator, denominator }
}

function formatMathItems(
  items: MathLayoutItem[],
  mode: 'text' | 'latex',
  depth = 0,
  layoutExamples: MathLayoutExample[] = [],
): string {
  if (items.length === 0) return ''
  if (depth > 8) return formatLinearItems(items, mode, depth, layoutExamples)
  const working = [...items]

  while (true) {
    const match = working
      .filter((item) => item.token?.isLayout && item.token.layout?.role === 'bar')
      .map((bar) => ({ bar, ...fractionParts(bar, working) }))
      .filter((entry) => entry.numerator.length > 0 && entry.denominator.length > 0)
      .sort((first, second) => second.bar.bbox[2] - first.bar.bbox[2])[0]
    if (!match) break

    const numeratorValue = formatMathItems(match.numerator, mode, depth + 1, layoutExamples)
    const denominatorValue = formatMathItems(match.denominator, mode, depth + 1, layoutExamples)
    const value = mode === 'latex'
      ? `\\frac{${numeratorValue}}{${denominatorValue}}`
      : `${match.numerator.length > 1 ? `(${numeratorValue})` : numeratorValue}/${match.denominator.length > 1 ? `(${denominatorValue})` : denominatorValue}`
    const members = [match.bar, ...match.numerator, ...match.denominator]
    const memberKeys = new Set(members.map((item) => item.key))
    const fractionBounds = combinedItemBounds(members, match.bar.bbox)
    for (let index = working.length - 1; index >= 0; index -= 1) {
      if (memberKeys.has(working[index].key)) working.splice(index, 1)
    }
    working.push({
      key: `formatted-${match.bar.key}`,
      bbox: fractionBounds,
      value,
      isCompound: true,
    })
  }

  return formatLinearItems(working, mode, depth, layoutExamples)
}

const formatExpression = (
  tokens: RecognitionToken[],
  mode: 'text' | 'latex',
  layoutExamples: MathLayoutExample[] = [],
) => {
  const lines: RecognitionToken[][] = [[]]
  tokens.forEach((token) => {
    if (token.lineBreakBefore && lines.at(-1)?.length) lines.push([])
    lines.at(-1)!.push(token)
  })
  const values = lines
    .filter((line) => line.length)
    .map((line) => {
      const items = line.map<MathLayoutItem>((token) => ({
        key: token.id,
        bbox: token.bbox,
        token,
      }))
      return formatMathItems(items, mode, 0, layoutExamples)
    })
  if (values.length <= 1) return values[0] ?? ''
  return mode === 'latex'
    ? `\\begin{aligned}${values.join('\\\\')}\\end{aligned}`
    : values.join('\n')
}

export const recognizedText = (
  tokens: RecognitionToken[],
  layoutExamples: MathLayoutExample[] = [],
) => formatExpression(tokens, 'text', layoutExamples)

export const recognizedLatex = (
  tokens: RecognitionToken[],
  layoutExamples: MathLayoutExample[] = [],
) => formatExpression(tokens, 'latex', layoutExamples)

export const isLargeMathOperator = (labelId: string) => LARGE_OPERATOR_IDS.has(labelId)

export const suggestMathLayoutAssignments = (
  tokens: RecognitionToken[],
  layoutExamples: MathLayoutExample[] = [],
): MathLayoutAssignment[] => {
  const usable = tokens.filter((token) => !token.isLayout && token.labelId)
  const items = usable.map<MathLayoutItem>((token) => ({ key: token.id, bbox: token.bbox, token }))
  const wordAtoms = [...usable]
    .sort((first, second) => first.bbox[0] - second.bbox[0])
    .map<FormattedAtom>((token) => ({
      value: token.char,
      char: token.char,
      bbox: token.bbox,
      sourceId: token.id,
      labelId: token.labelId,
      spaceBefore: token.spaceBefore,
      lineBreakBefore: token.lineBreakBefore,
    }))
  const assignments: MathLayoutAssignment[] = []
  const assignedTokens = new Set<string>()

  items
    .filter((item) => item.token && LARGE_OPERATOR_IDS.has(item.token.labelId))
    .sort((first, second) => first.bbox[0] - second.bbox[0])
    .forEach((anchor) => {
      const available = items.filter((item) => !assignedTokens.has(item.key))
      const upper = collectLimitItems(anchor, available, 'upper', layoutExamples)
      upper.forEach((item) => {
        assignments.push({ tokenId: item.key, anchorId: anchor.key, role: 'upper_limit' })
        assignedTokens.add(item.key)
      })
      const lower = collectLimitItems(
        anchor,
        available.filter((item) => !assignedTokens.has(item.key)),
        'lower',
        layoutExamples,
      )
      lower.forEach((item) => {
        assignments.push({ tokenId: item.key, anchorId: anchor.key, role: 'lower_limit' })
        assignedTokens.add(item.key)
      })
    })

  const sorted = usable.sort((first, second) => first.bbox[0] - second.bbox[0])
  sorted.forEach((candidate, candidateIndex) => {
    if (assignedTokens.has(candidate.id) || LARGE_OPERATOR_IDS.has(candidate.labelId)) return
    const bases = sorted
      .slice(0, candidateIndex)
      .filter((base) => !assignedTokens.has(base.id) && base.bbox[3] > candidate.bbox[3] * 1.28)
      .sort((first, second) => (
        Math.abs(candidate.bbox[0] - (first.bbox[0] + first.bbox[2])) -
        Math.abs(candidate.bbox[0] - (second.bbox[0] + second.bbox[2]))
      ))
    const base = bases.find((entry) => scriptRole(
      { value: entry.char, bbox: entry.bbox, labelId: entry.labelId },
      { value: candidate.char, bbox: candidate.bbox, labelId: candidate.labelId },
      layoutExamples,
    ))
    if (!base) return
    const role = scriptRole(
      { value: base.char, bbox: base.bbox, labelId: base.labelId },
      { value: candidate.char, bbox: candidate.bbox, labelId: candidate.labelId },
      layoutExamples,
    )
    if (!role) return
    const baseAtomIndex = wordAtoms.findIndex((atom) => atom.sourceId === base.id)
    const candidateAtomIndex = wordAtoms.findIndex((atom) => atom.sourceId === candidate.id)
    if (ordinaryWordScriptConflict(wordAtoms, baseAtomIndex, candidateAtomIndex)) return
    assignments.push({
      tokenId: candidate.id,
      anchorId: base.id,
      role,
    })
    assignedTokens.add(candidate.id)
  })
  return assignments
}

export const createMathLayoutExamples = (
  tokens: RecognitionToken[],
  assignments: MathLayoutAssignment[],
): MathLayoutExample[] => {
  const tokenMap = new Map(tokens.map((token) => [token.id, token]))
  const now = new Date().toISOString()
  return assignments.flatMap((assignment, index) => {
    const anchor = tokenMap.get(assignment.anchorId)
    const child = tokenMap.get(assignment.tokenId)
    if (!anchor?.labelId || !child?.labelId || anchor.id === child.id) return []
    const vector = relationVector(anchor.bbox, child.bbox)
    return [{
      id: `layout-${Date.now()}-${index}-${Math.random().toString(16).slice(2, 8)}`,
      anchorLabelId: anchor.labelId,
      childLabelId: child.labelId,
      role: assignment.role,
      relativeCenterX: Math.round(vector.relativeCenterX * 100_000) / 100_000,
      relativeCenterY: Math.round(vector.relativeCenterY * 100_000) / 100_000,
      relativeWidth: Math.round(vector.relativeWidth * 100_000) / 100_000,
      relativeHeight: Math.round(vector.relativeHeight * 100_000) / 100_000,
      createdAt: now,
    }]
  })
}

export const recognizedSentence = (tokens: RecognitionToken[]) => {
  const closingPunctuation = new Set(['.', ',', ';', ':', '!', '?', ')', ']'])
  const openingPunctuation = new Set(['(', '['])
  let previousChar = ''
  return tokens
    .filter((token) => !token.isLayout && token.letterStatus !== 'undecidable')
    .map((token) => {
      const char = token.labelId === 'operator_minus' ? '-' : token.char
      const separator = token.lineBreakBefore
        ? '\n'
        : token.spaceBefore && !closingPunctuation.has(char) && !openingPunctuation.has(previousChar) ? ' ' : ''
      previousChar = char
      return `${separator}${char}`
    })
    .join('')
}
