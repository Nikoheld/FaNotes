import { minBy, maxBy } from '../extent'
import type { RecognitionLanguage, RecognitionToken } from '../recognition'
import { SOURCE_HEIGHT, SOURCE_WIDTH, clamp, median } from './shared'
import { lexicalWordEvidence } from './lexicon'

type TextLine = {
  tokens: RecognitionToken[]
  minY: number
  maxY: number
  centerY: number
  referenceHeight: number
}

type TextGapAnalysis = {
  gaps: number[]
  compactGap: number
  threshold: number
}

const analyzeTextGaps = (
  lineTokens: RecognitionToken[],
  closingPunctuation: Set<string>,
  openingPunctuation: Set<string>,
): TextGapAnalysis => {
  const substantive = lineTokens.filter((token) => (
    !closingPunctuation.has(token.char) && !openingPunctuation.has(token.char)
  ))
  const widths = substantive.map((token) => token.bbox[2]).filter((width) => width > 0.004)
  const heights = substantive.map((token) => token.bbox[3]).filter((height) => height > 0.008)
  const typicalWidth = median(widths.length ? widths : lineTokens.map((token) => token.bbox[2]))
  const xHeightAsWidth = median(heights.length ? heights : lineTokens.map((token) => token.bbox[3])) *
    SOURCE_HEIGHT / SOURCE_WIDTH
  const inkExtent = (token: RecognitionToken) => {
    const points = token.strokes.flatMap((stroke) => stroke.points)
    if (!points.length) return null
    return {
      left: minBy(points, (point) => point.x),
      right: maxBy(points, (point) => point.x),
    }
  }
  const pairGaps = lineTokens.slice(1).map((token, index) => {
    const previous = lineTokens[index]
    if (closingPunctuation.has(token.char) || openingPunctuation.has(previous.char)) return 0
    const previousInk = inkExtent(previous)
    const tokenInk = inkExtent(token)
    // Token boxes from a forced cut can touch even when the ink has a real
    // word gap. Measure that gap from the strokes when both glyphs have ink.
    if (previousInk && tokenInk) return Math.max(0, tokenInk.left - previousInk.right)
    return Math.max(0, token.bbox[0] - (previous.bbox[0] + previous.bbox[2]))
  })
  const eligible = pairGaps.filter((gap) => gap > 0.0015).sort((first, second) => first - second)
  const compactPopulation = eligible.slice(0, Math.max(1, Math.ceil(eligible.length * 0.58)))
  const compactGap = median(compactPopulation)
  let threshold = clamp(
    Math.max(
      typicalWidth * 0.62,
      xHeightAsWidth * 0.34,
      compactGap + Math.max(0.0055, compactGap * 0.3),
    ),
    0.016,
    0.058,
  )

  if (eligible.length >= 2) {
    let bestSplit: { threshold: number; strength: number } | null = null
    for (let index = 0; index < eligible.length - 1; index += 1) {
      const lower = eligible.slice(0, index + 1)
      const upper = eligible.slice(index + 1)
      const lowerCenter = median(lower)
      const upperCenter = median(upper)
      const separation = upperCenter - lowerCenter
      const lowerDeviations = lower.map((gap) => Math.abs(gap - lowerCenter))
      const compactVariation = median(lowerDeviations)
      const balanced = Math.min(lower.length, upper.length) / Math.max(lower.length, upper.length)
      const minimumSeparation = Math.max(0.006, xHeightAsWidth * 0.085, compactVariation * 2.8)
      const sufficientlyDistinct = (
        separation >= minimumSeparation &&
        upperCenter >= lowerCenter * 1.62 + 0.0035 &&
        // A single naturally wider join inside an unknown name used to form
        // its own statistical cluster and could lower the threshold below a
        // third of a normal glyph width. Require the larger cluster to also
        // look like physical whitespace at the current writing scale. Compact
        // genuine word gaps remain available; small intra-word variation no
        // longer becomes a boundary merely because it is the largest gap.
        // A lone detached join inside one handwritten word is often the
        // largest gap on the line. It must not become whitespace merely by
        // forming its own one-item cluster. Use a conservative absolute
        // letter-width floor here; later lexical partitioning can still
        // recover compact boundaries between two known words, and the neural
        // line path supplies independent evidence for unknown phrases.
        upperCenter >= Math.max(typicalWidth * 0.65, xHeightAsWidth * 0.24)
      )
      if (!sufficientlyDistinct) continue
      const strength = separation / Math.max(0.004, lowerCenter + compactVariation) * (0.72 + balanced * 0.28)
      const candidate = {
        threshold: (lower.at(-1)! + upper[0]) / 2,
        strength,
      }
      if (!bestSplit || candidate.strength > bestSplit.strength) bestSplit = candidate
    }
    if (bestSplit) threshold = clamp(bestSplit.threshold, 0.0135, 0.058)
  }

  return { gaps: pairGaps, compactGap, threshold }
}

export const arrangeTextTokens = (tokens: RecognitionToken[]) => {
  const clean = tokens
    .filter((token) => !token.isLayout)
    .map((token) => ({
      ...token,
      alternatives: token.alternatives.map((alternative) => ({ ...alternative })),
      layout: undefined,
      spaceBefore: false,
      lineBreakBefore: false,
    }))
  const lines: TextLine[] = []

  ;[...clean]
    .sort((first, second) => second.bbox[3] - first.bbox[3])
    .forEach((token) => {
      const [, y, , height] = token.bbox
      const centerY = y + height / 2
      const matching = lines
        .map((line) => {
          const overlap = Math.min(y + height, line.maxY) - Math.max(y, line.minY)
          const tolerance = Math.max(0.05, Math.min(0.135, line.referenceHeight * 0.58 + height * 0.2))
          return { line, distance: Math.abs(centerY - line.centerY), overlap, tolerance }
        })
        .filter((entry) => entry.overlap > Math.min(height, entry.line.referenceHeight) * 0.08 || entry.distance <= entry.tolerance)
        .sort((first, second) => first.distance - second.distance)[0]

      if (!matching) {
        lines.push({ tokens: [token], minY: y, maxY: y + height, centerY, referenceHeight: height })
        return
      }

      matching.line.tokens.push(token)
      matching.line.minY = Math.min(matching.line.minY, y)
      matching.line.maxY = Math.max(matching.line.maxY, y + height)
      matching.line.centerY = median(matching.line.tokens.map((entry) => entry.bbox[1] + entry.bbox[3] / 2))
      matching.line.referenceHeight = median(matching.line.tokens.map((entry) => entry.bbox[3]))
    })

  const closingPunctuation = new Set(['.', ',', ';', ':', '!', '?', ')', ']'])
  const openingPunctuation = new Set(['(', '['])
  const ordered: RecognitionToken[] = []

  lines
    .sort((first, second) => first.centerY - second.centerY)
    .forEach((line, lineIndex) => {
      const lineTokens = line.tokens.sort((first, second) => first.bbox[0] - second.bbox[0])
      const gapAnalysis = analyzeTextGaps(lineTokens, closingPunctuation, openingPunctuation)

      lineTokens.forEach((token, tokenIndex) => {
        if (tokenIndex === 0) {
          token.lineBreakBefore = lineIndex > 0
        } else {
          const previous = lineTokens[tokenIndex - 1]
          const gap = gapAnalysis.gaps[tokenIndex - 1]
          token.spaceBefore = (
            gap >= gapAnalysis.threshold &&
            !closingPunctuation.has(token.char) &&
            !openingPunctuation.has(previous.char)
          )
        }
        ordered.push(token)
      })
    })

  return ordered
}

export const refineTextSpacing = (
  tokens: RecognitionToken[],
  language: RecognitionLanguage,
) => {
  const closingPunctuation = new Set(['.', ',', ';', ':', '!', '?', ')', ']'])
  const openingPunctuation = new Set(['(', '['])
  const lines: RecognitionToken[][] = []
  tokens.forEach((token) => {
    if (!lines.length || token.lineBreakBefore) lines.push([])
    lines.at(-1)!.push(token)
  })
  let changed = false

  lines.forEach((lineTokens) => {
    if (lineTokens.length < 2) return
    const gapAnalysis = analyzeTextGaps(lineTokens, closingPunctuation, openingPunctuation)
    const isLetter = (token: RecognitionToken) => /^\p{L}$/u.test(token.char)
    const wordStart = (index: number) => {
      let start = index
      while (
        start > 0 &&
        !lineTokens[start].spaceBefore &&
        isLetter(lineTokens[start - 1]) &&
        isLetter(lineTokens[start])
      ) start -= 1
      return start
    }
    const wordEnd = (index: number) => {
      let end = index
      while (
        end + 1 < lineTokens.length &&
        !lineTokens[end + 1].spaceBefore &&
        isLetter(lineTokens[end]) &&
        isLetter(lineTokens[end + 1])
      ) end += 1
      return end
    }
    const value = (start: number, end: number) =>
      lineTokens.slice(start, end + 1).map((token) => token.char).join('')

    // Remove a geometrically marginal false space when joining both sides
    // produces a real word. This is especially important for detached
    // cursive joins and narrow letters.
    for (let index = 1; index < lineTokens.length; index += 1) {
      const token = lineTokens[index]
      if (!token.spaceBefore || !isLetter(lineTokens[index - 1]) || !isLetter(token)) continue
      const leftStart = wordStart(index - 1)
      const rightEnd = wordEnd(index)
      const left = lexicalWordEvidence(value(leftStart, index - 1), language)
      const right = lexicalWordEvidence(value(index, rightEnd), language)
      const joined = lexicalWordEvidence(value(leftStart, rightEnd), language)
      const gap = gapAnalysis.gaps[index - 1]
      const bothFragmentsUnknown = !left.knownWord && !right.knownWord
      const marginalBoundary = gap <= Math.max(
        gapAnalysis.threshold * (bothFragmentsUnknown ? 1.9 : 1.42),
        gapAnalysis.compactGap + (bothFragmentsUnknown ? 0.024 : 0.014),
      )
      if (joined.knownWord && (!left.knownWord || !right.knownWord) && marginalBoundary) {
        token.spaceBefore = false
        changed = true
      }
    }

    // Recover a missing boundary only when geometry is locally salient and
    // both resulting words are known. Unknown names and technical terms are
    // therefore not fragmented merely to satisfy the dictionary.
    let segmentStart = 0
    while (segmentStart < lineTokens.length) {
      while (segmentStart < lineTokens.length && !isLetter(lineTokens[segmentStart])) segmentStart += 1
      if (segmentStart >= lineTokens.length) break
      let segmentEnd = segmentStart
      while (
        segmentEnd + 1 < lineTokens.length &&
        !lineTokens[segmentEnd + 1].spaceBefore &&
        isLetter(lineTokens[segmentEnd + 1])
      ) segmentEnd += 1
      if (segmentEnd - segmentStart >= 3) {
        const joined = lexicalWordEvidence(value(segmentStart, segmentEnd), language)
        if (!joined.knownWord) {
          const length = segmentEnd - segmentStart + 1
          const partitions: ({ score: number; cuts: number[] } | null)[] = Array.from(
            { length: length + 1 },
            () => null,
          )
          partitions[0] = { score: 0, cuts: [] }
          for (let end = 2; end <= length; end += 1) {
            for (let start = 0; start <= end - 2; start += 1) {
              const previous = partitions[start]
              if (!previous) continue
              const evidence = lexicalWordEvidence(
                value(segmentStart + start, segmentStart + end - 1),
                language,
              )
              if (!evidence.knownWord) continue
              if (start > 0) {
                const boundaryIndex = segmentStart + start
                const gap = gapAnalysis.gaps[boundaryIndex - 1]
                // One positive gap in an otherwise touching line is the word
                // gap itself. Treating it as the compact letter spacing makes
                // the 1.55 factor unreachable, so hallo|mathe never splits.
                const lonePositiveGap = gapAnalysis.gaps.filter((entry) => entry > 0.0015).length === 1
                const salientGap = lonePositiveGap
                  ? gap >= gapAnalysis.threshold * 0.72
                  : gap >= Math.max(
                    gapAnalysis.threshold * 0.72,
                    gapAnalysis.compactGap * 1.55 + 0.0035,
                  )
                if (!salientGap) continue
              }
              const boundaryBonus = start > 0
                ? gapAnalysis.gaps[segmentStart + start - 1] /
                  Math.max(0.006, gapAnalysis.threshold) * 0.25
                : 0
              const candidate = {
                score: previous.score + evidence.score - 0.12 + boundaryBonus,
                cuts: start > 0
                  ? [...previous.cuts, segmentStart + start]
                  : previous.cuts,
              }
              if (!partitions[end] || candidate.score > partitions[end]!.score) partitions[end] = candidate
            }
          }
          const partition = partitions[length]
          if (partition?.cuts.length) {
            partition.cuts.forEach((index) => { lineTokens[index].spaceBefore = true })
            changed = true
          }
        }
      }
      segmentStart = segmentEnd + 1
    }
  })
  return changed
}
