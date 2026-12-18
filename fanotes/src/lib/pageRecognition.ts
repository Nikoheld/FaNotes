/**
 * The classic glyph recognizer for a whole page, one band of lines at a time.
 *
 * `recognizeExpression` and `recognizeAutomaticExpression` cost more than linear in the strokes they get, so one call over a
 * page of thousands of strokes ran for minutes on the main thread. Here a big page is cut into bands at gaps between lines
 * (see recognitionBands), each band is recognized on its own and the pieces are joined. A page of at most
 * CLASSIC_CHUNK_THRESHOLD strokes is recognized in one call, exactly as before.
 */
import type { LabelDefinition, Stroke } from '../../../src/types'
import type * as Recognition from '../../../src/lib/recognition'
import type { RecognitionGate } from './recognitionGate'
import { classicBands } from './recognitionBands'

export { CLASSIC_CHUNK_THRESHOLD, classicBands } from './recognitionBands'

type RecognitionModule = typeof Recognition
type Resources = { model: Recognition.RecognitionModel; labels: LabelDefinition[]; layoutExamples: Recognition.MathLayoutExample[] }

const prefixed = (tokens: Recognition.RecognitionToken[], band: number) => (band === 0
  ? tokens
  : tokens.map((token) => ({ ...token, id: `b${band}-${token.id}` })))

export type ClassicPageResult = {
  mode: Recognition.RecognitionMode
  tokens: Recognition.RecognitionToken[]
  value: string
  automatic: Recognition.AutomaticRecognitionResult | null
}

/** Recognizes the page in the requested mode (`auto` detects it). Yields through `gate` between bands. */
export const recognizeClassicPage = async (
  engine: RecognitionModule,
  loaded: Resources,
  strokes: Stroke[],
  sourceHeight: number,
  requestedMode: Recognition.RecognitionMode | 'auto',
  language: Recognition.RecognitionLanguage,
  fallbackMode: Recognition.RecognitionMode,
  gate: RecognitionGate,
  onProgress?: (done: number, total: number) => void,
): Promise<ClassicPageResult> => {
  const bands = classicBands(strokes, sourceHeight)
  const tokens: Recognition.RecognitionToken[] = []
  const values: string[] = []
  const automatics: Array<{ result: Recognition.AutomaticRecognitionResult; strokes: number }> = []
  for (let index = 0; index < bands.length; index += 1) {
    await gate()
    onProgress?.(index, bands.length)
    const band = bands[index]
    if (requestedMode === 'auto') {
      const result = engine.recognizeAutomaticExpression(band, loaded.model, loaded.labels, loaded.layoutExamples, language, fallbackMode)
      automatics.push({ result, strokes: band.length })
      tokens.push(...prefixed(result.tokens, index))
      values.push(result.value)
    } else {
      const recognized = requestedMode === 'math'
        ? engine.recognizeMathDocument(band, loaded.model, loaded.labels, loaded.layoutExamples, language)
        : engine.recognizeExpression(band, loaded.model, loaded.labels, requestedMode, loaded.layoutExamples, language)
      tokens.push(...prefixed(recognized, index))
      values.push(requestedMode === 'math'
        ? engine.recognizedLatex(recognized, loaded.layoutExamples)
        : engine.recognizedSentence(recognized))
    }
  }
  if (requestedMode !== 'auto') return { mode: requestedMode, tokens, value: values.join('\n'), automatic: null }
  if (automatics.length === 1) return { mode: automatics[0].result.mode, tokens, value: values[0], automatic: automatics[0].result }
  const total = automatics.reduce((sum, entry) => sum + entry.strokes, 0) || 1
  const weighted = (pick: (result: Recognition.AutomaticRecognitionResult) => number) => (
    automatics.reduce((sum, entry) => sum + pick(entry.result) * entry.strokes, 0) / total
  )
  const mathStrokes = automatics.filter((entry) => entry.result.mode === 'math').reduce((sum, entry) => sum + entry.strokes, 0)
  const mode: Recognition.RecognitionMode = mathStrokes * 2 > total ? 'math' : 'text'
  const lead = automatics
    .filter((entry) => entry.result.mode === mode)
    .sort((first, second) => second.strokes - first.strokes)[0]?.result ?? automatics[0].result
  const automatic: Recognition.AutomaticRecognitionResult = {
    ...lead,
    mode,
    tokens,
    value: values.join('\n'),
    textValue: automatics.map((entry) => entry.result.textValue).join('\n'),
    mathValue: automatics.map((entry) => entry.result.mathValue).join('\n'),
    confidence: Math.round(weighted((result) => result.confidence)),
    textScore: weighted((result) => result.textScore),
    mathScore: weighted((result) => result.mathScore),
  }
  return { mode, tokens, value: automatic.value, automatic }
}
