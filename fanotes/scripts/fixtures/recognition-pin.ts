// Characterization fixture for src/lib/recognition.ts. It builds a model from deterministic, warped personal
// samples plus the standard samples, lays glyphs out as words, sentences, formulas, fractions, roots and
// sums, and runs every public recognition entry point over them. The result is a stable summary plus a
// sha256 digest of the full output (floats rounded), so a refactor or a bug fix shows exactly what moved.
import { BASE_CATALOG } from '../../../src/data/catalog'
import {
  buildRecognitionModel,
  connectedTextSegmentationHypotheses,
  estimatePenLiftTextCharacterCount,
  groupRecognitionLines,
  recognizeAutomaticExpression,
  recognizeExpression,
  recognizeMathDocument,
  recognizedLatex,
  recognizedSentence,
  segmentStrokes,
  suggestMathLayoutAssignments,
  type RecognitionModel,
} from '../../../src/lib/recognition'
import { createStandardRecognitionSamples } from '../../../src/lib/standardRecognition'
import type { LabelDefinition, Sample, Stroke } from '../../../src/types'
import { SOURCE_HEIGHT, SOURCE_WIDTH, boundsOf, personalSample, transformStrokes } from './personal-audit-shared'

const VARIANTS_PER_LABEL = 6

type Glyph = { char: string; x: number; y: number; height: number; variant?: number }

const labelOf = (char: string) => {
  const label = BASE_CATALOG.find((entry) => entry.char === char)
  if (!label) throw new Error(`Missing label ${char}`)
  return label
}

const standardById = new Map<string, Sample>()

// Glyph strokes scaled to a box of `height` source pixels, left edge at x, top edge at y (all in source pixels).
const placeGlyph = (glyph: Glyph, order: number): Stroke[] => {
  const label = labelOf(glyph.char)
  const base = standardById.get(label.id)
  if (!base) throw new Error(`No standard sample for ${glyph.char}`)
  const strokes = glyph.variant === undefined || glyph.variant % 3 === 0 ? base.strokes : transformStrokes(base.strokes, glyph.variant, false)
  const bounds = boundsOf(strokes)
  const width = Math.max(1e-6, bounds.maxX - bounds.minX) * SOURCE_WIDTH
  const height = Math.max(1e-6, bounds.maxY - bounds.minY) * SOURCE_HEIGHT
  const wide = label.id === 'relation_equal' || label.id === 'operator_minus'
  const scale = wide ? glyph.height / Math.max(width, 1) : glyph.height / Math.max(height, 1)
  return strokes.map((stroke, strokeIndex) => ({
    ...stroke,
    baseWidth: Math.max(4.5, stroke.baseWidth),
    points: stroke.points.map((point, pointIndex) => ({
      ...point,
      x: (glyph.x + (point.x - bounds.minX) * SOURCE_WIDTH * scale) / SOURCE_WIDTH,
      y: (glyph.y + (point.y - bounds.minY) * SOURCE_HEIGHT * scale) / SOURCE_HEIGHT,
      t: order * 100_000 + strokeIndex * 1000 + pointIndex,
    })),
  }))
}

const word = (text: string, x: number, y: number, height: number, gap = 1.1, variantBase = 0): Glyph[] => {
  const glyphs: Glyph[] = []
  let cursor = x
  Array.from(text).forEach((char, index) => {
    if (char === ' ') { cursor += height * 0.9; return }
    glyphs.push({ char, x: cursor, y: char === 'g' || char === 'p' || char === 'y' ? y + height * 0.3 : y, height, variant: variantBase + index })
    cursor += height * gap * (char === 'i' || char === 'l' || char === '1' ? 0.5 : 0.85) + height * 0.45
  })
  return glyphs
}

const cases: Array<{ name: string; glyphs: Glyph[] }> = [
  { name: 'word-hallo', glyphs: word('hallo', 80, 100, 60) },
  { name: 'word-lernen-warped', glyphs: word('lernen', 80, 100, 56, 1.2, 20) },
  { name: 'word-Test', glyphs: word('Test', 80, 100, 64) },
  { name: 'sentence', glyphs: [...word('das ist', 60, 90, 52), ...word('gut', 420, 90, 52)] },
  { name: 'two-lines', glyphs: [...word('hallo', 80, 80, 50), ...word('welt', 80, 220, 50)] },
  { name: 'digits-12-34', glyphs: word('12 34', 80, 100, 60) },
  { name: 'tight-word', glyphs: word('mathe', 80, 100, 58, 0.8, 40) },
  { name: 'equation', glyphs: [...word('x', 80, 120, 60), { char: '+', x: 160, y: 130, height: 44 }, ...word('3', 240, 120, 60), { char: '=', x: 320, y: 135, height: 46 }, ...word('7', 400, 120, 60)] },
  { name: 'square', glyphs: [...word('x', 100, 150, 60), ...word('2', 170, 110, 32)] },
  { name: 'sum-limits', glyphs: [{ char: '∑', x: 200, y: 160, height: 90 }, ...word('n', 215, 270, 30), ...word('1', 215, 80, 30)] },
  { name: 'fraction', glyphs: [...word('1', 220, 90, 56), { char: '−', x: 190, y: 170, height: 110 }, ...word('2', 220, 200, 56)] },
  { name: 'root', glyphs: [{ char: '√', x: 160, y: 100, height: 90 }, ...word('9', 230, 120, 56)] },
  { name: 'mixed-word-digit', glyphs: word('abc 123', 80, 100, 56) },
  { name: 'single-t', glyphs: [{ char: 'T', x: 300, y: 200, height: 90 }] },
  { name: 'single-letter-e', glyphs: [{ char: 'e', x: 300, y: 200, height: 70 }] },
  { name: 'punct', glyphs: [...word('ja', 80, 100, 56), { char: '.', x: 190, y: 148, height: 8 }] },
]

const round = (value: unknown): unknown => {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 1e5) / 1e5 : String(value)
  if (Array.isArray(value)) return value.map(round)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as object).sort()) {
      if (key === 'imageData') { out[key] = (value as Record<string, string>)[key]?.length ?? 0; continue }
      out[key] = round((value as Record<string, unknown>)[key])
    }
    return out
  }
  return value
}

const sha256 = async (text: string) => {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

const run = async () => {
  const standard = await createStandardRecognitionSamples(BASE_CATALOG)
  standard.forEach((sample) => {
    const current = standardById.get(sample.labelId)
    if (!current || sample.pointCount > current.pointCount) standardById.set(sample.labelId, sample)
  })
  const personalLabels = BASE_CATALOG.filter((label: LabelDefinition) => (
    label.category === 'uppercase' || label.category === 'lowercase' || label.category === 'digits'
    || label.id.startsWith('operator_plus') || label.id === 'relation_equal'
  ))
  const personal = personalLabels.flatMap((label, labelIndex) => {
    const base = standardById.get(label.id)
    if (!base) return []
    return Array.from({ length: VARIANTS_PER_LABEL }, (_, variant) => personalSample(
      label, transformStrokes(base.strokes, variant, false), labelIndex * VARIANTS_PER_LABEL + variant,
    ))
  })
  const models: Array<{ name: string; model: RecognitionModel }> = [
    { name: 'personal', model: await buildRecognitionModel([...personal, ...standard]) },
    { name: 'standard', model: await buildRecognitionModel(standard) },
  ]
  const layoutExamples = [{
    id: 'pin-layout', anchorLabelId: 'operator_sum', childLabelId: '*', role: 'lower_limit' as const,
    relativeCenterX: 0, relativeCenterY: 0.9, relativeWidth: 0.4, relativeHeight: 0.4, createdAt: new Date(0).toISOString(),
  }]
  const output: Record<string, unknown>[] = []
  for (const { name: modelName, model } of models) {
    for (const entry of cases) {
      const strokes = entry.glyphs.flatMap((glyph, order) => placeGlyph(glyph, order))
      const text = recognizeExpression(strokes, model, BASE_CATALOG, 'text', [], 'de')
      const textEn = recognizeExpression(strokes, model, BASE_CATALOG, 'text', [], 'en')
      const hinted = recognizeExpression(strokes, model, BASE_CATALOG, 'text', [], 'de', entry.glyphs.length)
      const math = recognizeExpression(strokes, model, BASE_CATALOG, 'math', layoutExamples, 'de')
      const document = recognizeMathDocument(strokes, model, BASE_CATALOG, layoutExamples, 'de')
      const automatic = recognizeAutomaticExpression(strokes, model, BASE_CATALOG, layoutExamples, 'de', 'text')
      const automaticHinted = recognizeAutomaticExpression(
        strokes, model, BASE_CATALOG, layoutExamples, 'de', 'math', entry.glyphs.length,
        entry.glyphs.map((glyph) => glyph.char).join(''), entry.glyphs.slice(0, 2).map((glyph) => glyph.char).join(''),
      )
      const clusters = segmentStrokes(strokes, 'text')
      output.push({
        model: modelName,
        case: entry.name,
        text: recognizedSentence(text),
        textEn: recognizedSentence(textEn),
        hinted: recognizedSentence(hinted),
        latex: recognizedLatex(math, layoutExamples),
        documentLatex: recognizedLatex(document, layoutExamples),
        automatic: { mode: automatic.mode, value: automatic.value, reason: automatic.reason, confidence: automatic.confidence },
        automaticHinted: { mode: automaticHinted.mode, value: automaticHinted.value },
        full: round({
          text, textEn, hinted, math, document, automatic, automaticHinted,
          assignments: suggestMathLayoutAssignments(math, layoutExamples),
          clusters: clusters.map((cluster) => ({
            minX: cluster.minX, minY: cluster.minY, maxX: cluster.maxX, maxY: cluster.maxY, strokes: cluster.strokes.length,
            hypotheses: connectedTextSegmentationHypotheses(cluster).map((hypothesis) => hypothesis.length),
          })),
          mathClusters: segmentStrokes(strokes, 'math').length,
          lines: groupRecognitionLines(strokes).length,
          penLift: estimatePenLiftTextCharacterCount(strokes),
        }),
      })
    }
  }
  const summary = output.map((row) => `${row.model}\t${row.case}\ttext=${row.text}\ten=${row.textEn}\thint=${row.hinted}\tlatex=${row.latex}\tdoc=${row.documentLatex}\tauto=${JSON.stringify(row.automatic)}`)
  const parts = {
    standard: await sha256(JSON.stringify(standard.map((sample) => [sample.id, sample.imageData, sample.strokes]))),
    weights: await sha256(JSON.stringify(models.map(({ model }) => round(model.weights)))),
    entries: await sha256(JSON.stringify(models.map(({ model }) => model.map((entry) => [entry.sampleId, entry.trust])))),
  }
  return { digest: await sha256(JSON.stringify(output)), summary, rows: output.length, parts }
}

run().then((result) => {
  document.body.innerHTML = `<pre id="result">${JSON.stringify(result)}</pre>`
}).catch((error) => {
  document.body.innerHTML = `<pre id="error">${String(error?.stack || error)}</pre>`
})
