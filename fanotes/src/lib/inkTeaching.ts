/**
 * Teaching the handwriting recognizer line by line (GlyphenWerk): one written line with its text, and a complete undo.
 * The lines go to the same store as confirmed conversions, so everything taught before keeps working.
 */
import type { Stroke } from '../../../src/types'
import type { InkLanguage } from './inkRecognition'
import { normalizeInkText } from './inkRecognition'
import { addInkPromptSamples, forgetInkTeaching } from './inkPersonalization'
import { getInkPersonalProfile, listInkLineSamples, markInkLineTaught, type InkLineSample, type InkLineTaught } from './inkPersonalStore'

/** A taught line and what it changed; `undoInkTeaching` takes exactly this back. */
export type InkTeachingStep = {
  sampleId: string
  text: string
  language: InkLanguage
  newWords: string[]
  /** Undefined for a line of an older version, which did not keep it. */
  before: InkLineTaught['before'] | undefined
}

const letters = (text: string) => Array.from(normalizeInkText(text).toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''))

/** For every letter of `wanted` whether `read` has it too, in the same order. */
const lettersFound = (wanted: string[], read: string[]) => {
  const width = read.length + 1
  const common = new Uint16Array((wanted.length + 1) * width)
  for (let i = wanted.length - 1; i >= 0; i -= 1) for (let j = read.length - 1; j >= 0; j -= 1) {
    common[i * width + j] = wanted[i] === read[j] ? common[(i + 1) * width + j + 1] + 1 : Math.max(common[(i + 1) * width + j], common[i * width + j + 1])
  }
  const found = new Array<boolean>(wanted.length).fill(false)
  for (let i = 0, j = 0; i < wanted.length && j < read.length;) {
    if (wanted[i] === read[j]) { found[i] = true; i += 1; j += 1 }
    else if (common[(i + 1) * width + j] >= common[i * width + j + 1]) i += 1
    else j += 1
  }
  return found
}

/** Share of the letters two texts have in common, in order (0 to 1). */
export const textAgreement = (first: string, second: string) => {
  const [a, b] = [letters(first), letters(second)]
  return a.length && b.length ? lettersFound(a, b).filter(Boolean).length / Math.max(a.length, b.length) : 0
}

/**
 * Below this the ink most likely shows another text than the one to write. Two different lines to write share up to 0.50 of
 * their letters by chance; a line with every third letter read wrong still agrees in 0.58.
 */
export const SAME_TEXT = 0.54

export const looksLikeAnotherText = (wanted: string, read: string) => textAgreement(wanted, read) < SAME_TEXT

/** Of a line that was read as written so far, this much must be there. A word that was read badly still has its length. */
const WHOLE_LINE = 0.88
/** The start of the wanted line, not another text: most of what was read is in it. */
const PART_OF_LINE = 0.75

/**
 * The words still missing when only a part of the wanted line is written; empty for a whole line and for another text.
 * A part learned as the whole line would teach letters that are not in the ink.
 */
export const missingWords = (wanted: string, read: string): string[] => {
  const [all, seen] = [letters(wanted), letters(read)]
  if (!seen.length || seen.length >= all.length * WHOLE_LINE) return []
  const found = lettersFound(all, seen)
  if (found.filter(Boolean).length < seen.length * PART_OF_LINE) return []
  let at = 0
  return normalizeInkText(wanted).split(' ').filter((word) => {
    const length = letters(word).length
    const has = found.slice(at, at + length).filter(Boolean).length
    at += length
    return length > 0 && has < length / 2
  })
}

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
  const taught: InkLineTaught = {
    newWords: newWords[language],
    before: profile && {
      style: profile.style,
      fittedOn: profile.fittedOn,
      fittedAt: profile.fittedAt,
      errorBefore: profile.errorBefore,
      errorAfter: profile.errorAfter,
    },
  }
  await markInkLineTaught(sample.id as string, taught)
  return { sampleId: sample.id as string, text, language, ...taught }
}

/** The newest line taught here, also from an earlier start of the app. */
export const lastInkTeaching = async (): Promise<InkTeachingStep | null> => {
  const sample = (await listInkLineSamples()).filter((entry) => entry.origin === 'prompt').at(-1)
  return sample ? { sampleId: sample.id, text: sample.text, language: sample.language, newWords: sample.taught?.newWords ?? [], before: sample.taught?.before } : null
}

export const undoInkTeaching = (step: InkTeachingStep) => forgetInkTeaching(step)
