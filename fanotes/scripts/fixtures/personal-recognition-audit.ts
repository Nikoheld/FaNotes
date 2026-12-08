import { BASE_CATALOG } from '../../../src/data/catalog'
import {
  buildRecognitionModel,
  connectedTextSegmentationHypotheses,
  recognizeExpression,
  recognizedSentence,
  segmentStrokes,
} from '../../../src/lib/recognition'
import { createStandardRecognitionSamples } from '../../../src/lib/standardRecognition'
import type { LabelDefinition, Sample } from '../../../src/types'
import { SOURCE_HEIGHT, SOURCE_WIDTH, boundsOf, personalSample, transformStrokes } from './personal-audit-shared'

const VARIANTS_PER_LABEL = 12

const run = async () => {
  const standard = await createStandardRecognitionSamples(BASE_CATALOG)
  const labels = BASE_CATALOG.filter((label) => (
    label.category === 'uppercase' ||
    label.category === 'lowercase' ||
    label.category === 'digits'
  ))
  const bases = labels.map((label) => {
    const candidates = standard
      .filter((sample) => sample.labelId === label.id)
      .filter((sample) => sample.pointCount >= 6 && sample.strokes.some((stroke) => stroke.points.length >= 4))
      .sort((first, second) => second.pointCount - first.pointCount)
    return { label, base: candidates[0] }
  }).filter((entry): entry is { label: LabelDefinition; base: Sample } => Boolean(entry.base))

  const personal = bases.flatMap(({ label, base }, labelIndex) => (
    Array.from({ length: VARIANTS_PER_LABEL }, (_, variant) => personalSample(
      label,
      transformStrokes(base.strokes, variant, false),
      labelIndex * VARIANTS_PER_LABEL + variant,
    ))
  ))
  const startedAt = performance.now()
  const model = await buildRecognitionModel([...personal, ...standard])
  const modelDurationMs = Math.round(performance.now() - startedAt)
  const results = bases.map(({ label, base }, index) => {
    const strokes = transformStrokes(base.strokes, 100 + index, true)
    const strokeBounds = boundsOf(strokes)
    const physicalAspect = (
      (strokeBounds.maxX - strokeBounds.minX) * SOURCE_WIDTH /
      Math.max(1, (strokeBounds.maxY - strokeBounds.minY) * SOURCE_HEIGHT)
    )
    const clusters = segmentStrokes(strokes, 'text')
    const hypothesisPartCounts = clusters.map((cluster) => (
      connectedTextSegmentationHypotheses(cluster).map((hypothesis) => hypothesis.length)
    ))
    const tokens = recognizeExpression(strokes, model, BASE_CATALOG, 'text', [], 'de')
    const hintedTokens = recognizeExpression(strokes, model, BASE_CATALOG, 'text', [], 'de', 1)
    return {
      expected: label.char,
      expectedId: label.id,
      recognized: recognizedSentence(tokens),
      recognizedWithSingleCharacterHint: recognizedSentence(hintedTokens),
      hintedConfidence: hintedTokens[0]?.confidence ?? 0,
      hintedPersonalConfidence: hintedTokens[0]?.personalConfidence ?? 0,
      hintedPersonalSupport: hintedTokens[0]?.personalSupport ?? 0,
      hintedVisualLabelId: hintedTokens[0]?.visualLabelId ?? '',
      hintedAlternatives: hintedTokens[0]?.alternatives.slice(0, 8) ?? [],
      labels: tokens.map((token) => token.labelId),
      confidence: tokens[0]?.confidence ?? 0,
      personalConfidence: tokens[0]?.personalConfidence ?? 0,
      strokeCount: strokes.length,
      physicalAspect: Math.round(physicalAspect * 1_000) / 1_000,
      clusterCount: clusters.length,
      hypothesisPartCounts,
      alternatives: tokens[0]?.alternatives.slice(0, 6).map((entry) => ({
        char: entry.char,
        labelId: entry.labelId,
        confidence: entry.confidence,
        personalConfidence: entry.personalConfidence,
      })) ?? [],
    }
  })
  const failures = results.filter((entry) => entry.recognized !== entry.expected)
  const hintedFailures = results.filter((entry) => entry.recognizedWithSingleCharacterHint !== entry.expected)
  const caseFailures = failures.filter((entry) => (
    entry.recognized.toLocaleLowerCase('de') === entry.expected.toLocaleLowerCase('de')
  ))
  return {
    labels: bases.length,
    suppliedSamples: personal.length,
    retainedSamples: model.filter((entry) => !entry.standard).length,
    prototypeClasses: model.prototypeSets.size,
    modelDurationMs,
    estimatedAccuracy: model.estimatedAccuracy,
    evaluatedSamples: model.evaluatedSamples,
    adaptiveWeights: model.weights,
    accuracy: Math.round((results.length - failures.length) / Math.max(1, results.length) * 10_000) / 100,
    hintedAccuracy: Math.round((results.length - hintedFailures.length) / Math.max(1, results.length) * 10_000) / 100,
    failures,
    hintedFailures,
    caseFailures,
  }
}

run().then((result) => {
  document.body.innerHTML = `<pre id="result">${JSON.stringify(result)}</pre>`
}).catch((error) => {
  document.body.innerHTML = `<pre id="error">${String(error?.stack || error)}</pre>`
})
