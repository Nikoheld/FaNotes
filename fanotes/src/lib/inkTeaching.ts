/**
 * Teaching the handwriting recognizer line by line (GlyphenWerk): one written line with its text, and a complete undo.
 * The lines go to the same store as confirmed conversions, so everything taught before keeps working.
 */
import type { Stroke } from '../../../src/types'
import type { InkLanguage } from './inkRecognition'
import { normalizeInkText } from './inkRecognition'
import { addInkPromptSamples, forgetInkTeaching } from './inkPersonalization'
import { getInkPersonalProfile, type InkLineSample, type InkPersonalProfile } from './inkPersonalStore'

/** What one taught line changed; `undoInkTeaching` takes exactly this back. */
export type InkTeachingStep = {
  sampleId: string
  text: string
  language: InkLanguage
  /** Words the vocabulary did not have before this line. */
  newWords: string[]
  /** The fitted style before this line, put back if it was fitted again since. */
  before: Pick<InkPersonalProfile, 'style' | 'fittedOn' | 'fittedAt' | 'errorBefore' | 'errorAfter'> | null
}

const letters = (text: string) => Array.from(normalizeInkText(text).toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''))

/** Share of the letters two texts have in common, in order (0 to 1). */
export const textAgreement = (first: string, second: string) => {
  const [a, b] = [letters(first), letters(second)]
  if (!a.length || !b.length) return 0
  let row = new Array<number>(b.length + 1).fill(0)
  for (const letter of a) {
    const next = [0]
    for (let index = 0; index < b.length; index += 1) next.push(letter === b[index] ? row[index] + 1 : Math.max(row[index + 1], next[index]))
    row = next
  }
  return row[b.length] / Math.max(a.length, b.length)
}

/** Below this the ink most likely shows another text than the one to write. Bad handwriting still agrees in most letters. */
export const SAME_TEXT = 0.45

export const looksLikeAnotherText = (wanted: string, read: string) => textAgreement(wanted, read) < SAME_TEXT

const newSampleId = () => `ink-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

export const teachInkLine = async (
  text: string,
  language: InkLanguage,
  strokes: Stroke[],
  sourceWidth: number,
  sourceHeight: number,
): Promise<InkTeachingStep> => {
  const profile = await getInkPersonalProfile()
  const sample: Partial<InkLineSample> = {
    id: newSampleId(),
    text: normalizeInkText(text),
    language,
    strokes,
    sourceWidth,
    sourceHeight,
    referenceHeight: 0,
    createdAt: new Date().toISOString(),
  }
  const { stored, newWords } = await addInkPromptSamples([sample])
  if (!stored) throw new Error('Diese Zeile konnte nicht gelernt werden.')
  return {
    sampleId: sample.id as string,
    text,
    language,
    newWords: newWords[language],
    before: profile && {
      style: profile.style,
      fittedOn: profile.fittedOn,
      fittedAt: profile.fittedAt,
      errorBefore: profile.errorBefore,
      errorAfter: profile.errorAfter,
    },
  }
}

export const undoInkTeaching = (step: InkTeachingStep) => forgetInkTeaching(step)
