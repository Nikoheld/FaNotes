/**
 * Handwriting recognition host for the Android tablet app.
 *
 * The tablet runs this page in a headless WebView so conversions use the desktop's own
 * recognition code: the GlyphenWerk glyph recognizer (`src/lib/recognition`), the FaNotes ink
 * recognizer (`inkRecognition`, line grouping, rendering and the language-model decoder in
 * `fanotes-recog` WASM), the mode selection, the math solver (nerdamer) and the step checker.
 * Only the ONNX line model runs natively, in ONNX Runtime for Android, reached through
 * `FaNotesRecognitionHost.infer` the way the desktop reaches its `fanotes-ocr` sidecar.
 *
 * The flows below follow `DrawingBoard.tsx` (`recognize`, `updateHiddenTranscript`,
 * `openMathSolverAtPoint`, `analyzeMathCorrectionSelection`, `verifyMathCorrectionLines`)
 * without the optional desktop-only engines (Qwen3-VL on the Intel NPU, the PosFormer formula
 * model). Nothing leaves the device: the page has no network access besides its own assets.
 */
import type { Stroke } from '../../../src/types'
import type { AutomaticRecognitionResult, RecognitionToken } from '../../../src/lib/recognition'
import { assessNeuralTextModeCandidate, hasDecisiveMathLayout, readsAsProse } from '../lib/recognitionModeSelection'
import { readsAsSteps } from '../lib/inkFormula'
import { readPageLines } from '../lib/pageReading'
import { polishRecognizedText } from '../lib/recognitionPolish'
import { groupMathInkLines } from '../lib/mathInkSelection'
import type { MathCheckResult } from '../lib/mathChecker'
import type { MathSolverAction } from '../lib/mathSolver'
import { loadBrowserSpellingResources, loadBrowserSpellingWordCandidates } from '../lib/spellingResources'
import { base64ToFloat32, float32ToBase64 } from './codec'
import { minBy } from '../../../src/lib/extent'
import type { InkRecognitionOptions } from '../lib/inkRecognition'

type Mode = 'math' | 'text'
type Preference = Mode | 'auto'
type Language = 'de' | 'en'

type Native = {
  /** Synchronous: returns `{ ok, value: { logits, dims } }` or `{ ok: false, error }`. */
  infer(imageBase64: string, width: number, height: number, threads: number, model: string): string
  /** The request body of call [id], read once (a page of ink can be megabytes). */
  payload(id: number): string
  result(id: number, json: string): void
  ready(): void
  /** The app's copy of what was taught ('' when there is none), and its newest version (`taughtBackup.ts`). */
  taught?(): string
  saveTaught?(json: string): void
  /** The database did not open: true when it did not in an earlier start of the app either. */
  databaseFailed?(): boolean
  databaseOpened?(): void
}

type Page = {
  strokes: Stroke[]
  width: number
  height: number
  language: Language
  /** Whether the ink model is installed; without it only the glyph recognizer runs. */
  neural: boolean
}

const native = (window as unknown as { FaNotesRecognitionHost?: Native }).FaNotesRecognitionHost ?? null

const unwrap = <T>(raw: string): T => {
  const envelope = JSON.parse(raw) as { ok: boolean; value?: T; error?: string }
  if (!envelope.ok) throw new Error(envelope.error || 'Die Stifterkennung ist fehlgeschlagen.')
  return envelope.value as T
}

const neuralEnabled = { current: false }

const installHost = () => {
  const api = (window as unknown as { fanotes?: Record<string, unknown> }).fanotes ?? {}
  ;(window as unknown as { fanotes: Record<string, unknown> }).fanotes = {
    ...api,
    // `web` makes inkRecognition fetch its manifest and language models from `./ocr/`, which
    // the app serves from the downloaded model folder.
    platform: 'web',
    loadSpellingResources: loadBrowserSpellingResources,
    loadSpellingWordCandidates: loadBrowserSpellingWordCandidates,
    recognizeInkLine: async (request: { input: Float32Array; width: number; height: number; threads?: number; model?: string }) => {
      if (!native || !neuralEnabled.current) throw new Error('Das Handschriftmodell ist auf diesem Gerät nicht installiert.')
      const value = unwrap<{ logits: string; dims: number[] }>(native.infer(
        float32ToBase64(request.input),
        request.width,
        request.height,
        Math.max(1, Math.min(4, request.threads ?? 2)),
        request.model === 'personal' ? 'personal' : 'base',
      ))
      return { logits: base64ToFloat32(value.logits), dims: value.dims, engine: 'fanotes-ink' as const }
    },
    inkPersonalModelState: async () => ({ installed: false }),
  }
}

installHost()

const engine = () => import('../../../src/lib/recognition')
const resources = () => import('../lib/handwritingDb').then((module) => module.loadRecognitionResources())
const ink = () => import('../lib/inkRecognition')

const averageConfidence = (tokens: RecognitionToken[]) => {
  const usable = tokens.filter((token) => !token.isLayout)
  return usable.length ? Math.round(usable.reduce((sum, token) => sum + token.confidence, 0) / usable.length) : 0
}

const loadAll = async () => {
  const [loaded, recognition] = await Promise.all([resources(), engine()])
  if (!loaded.model.length) throw new Error('Das lokale Standardmodell konnte nicht geladen werden.')
  return { loaded, recognition }
}

/**
 * What the writer taught this tablet. It learns lines and words only: fitting the reading to a writer runs the model hundreds
 * of times, which on a tablet would run beside the pen and off the battery.
 */
const personalization = async () => {
  const module = await import('../lib/inkPersonalization')
  module.setAutomaticStyleFit(false)
  restored ??= restoreTaught(module)
  await restored
  return module
}

type Personalization = typeof import('../lib/inkPersonalization')
/** True when the database holds what the app's copy has, so the copy may be written again. */
let restored: Promise<boolean> | null = null

/** Errors of a database that is damaged; not one from a newer version of the app or from a full disk. */
const DAMAGED = new Set(['UnknownError', 'NotFoundError', 'DataError'])

/**
 * Fills a new database from the app's copy, once: a mark in the database says that it is done, so a restore that was cut off
 * runs again (lines that are there already are skipped) and lines the writer took back do not return. A copy that cannot be read
 * now is tried again at the next start and never written over. A damaged database is made anew, but only with a good copy at hand
 * and when it failed in an earlier start of the app too: a nearly full disk gives the same error, and the copy has the newest lines only.
 */
const restoreTaught = async (module: Personalization) => {
  try {
    const store = await import('../lib/inkPersonalStore')
    const { unpackTaught } = await import('./taughtBackup')
    const usable = async () => {
      await Promise.all([store.getInkPersonalProfile(), store.countInkLineSamples()])
      const done = await store.hasRestoredInkCopy()
      native?.databaseOpened?.()
      return done
    }
    const copied = () => {
      const copy = native?.taught?.()
      return copy ? unpackTaught(copy) : null
    }
    let taught: ReturnType<typeof copied> = null
    try {
      if (await usable()) return true
      taught = copied()
    } catch (error) {
      if (!DAMAGED.has((error as Error)?.name)) throw error
      if (!native?.databaseFailed?.()) throw error
      taught = copied()
      if (!taught) throw error
      await store.deleteInkPersonalDatabase()
    }
    if (taught) {
      await module.importInkPersonalBundle(taught.bundle)
      if (!taught.enabled) await module.setInkPersonalizationEnabled(false)
    }
    await store.markInkCopyRestored()
    native?.databaseOpened?.()
    return true
  } catch {
    return false
  }
}

/** After every change of what is taught. The copy is a second one: a line that is stored does not fail because of it. */
const keepTaught = async () => {
  try {
    if (!native?.saveTaught || !await restored) return
    const [{ packTaught }, { listInkLineSamples, getInkPersonalProfile }] = await Promise.all([import('./taughtBackup'), import('../lib/inkPersonalStore')])
    native.saveTaught(packTaught(await listInkLineSamples(), await getInkPersonalProfile()))
  } catch {
    // The next change writes it.
  }
}

const recognizeNeural = async (page: Page, strokes: Stroke[], options: InkRecognitionOptions) => {
  if (!page.neural) return null
  const [{ recognizeInk }, { activateInkPersonalization }] = await Promise.all([ink(), personalization()])
  // The taught words are an extra: without them the line is read as before.
  await activateInkPersonalization(page.language).catch(() => null)
  return recognizeInk(strokes, page.language, page.width, page.height, options)
}

/**
 * Left-out ink to read too. `shown` is the reading on the card and `edited` what the user made of it: that is kept. Without
 * them it is a plain reading, for a caller that cannot say what was left out.
 */
type Include = { words: boolean; drawing: boolean; shown?: string; edited?: string }

/** `recognize` in `DrawingBoard.tsx`: the conversion of a selection or a page. */
const recognize = async (page: Page & { mode: Preference; lastMode: Mode; include?: Include }) => {
  const { loaded, recognition } = await loadAll()
  const strokes = page.strokes
  // More ink for a text that is on the card already: it stays a text, whatever the mode was.
  const merging = page.include?.shown !== undefined
  let resolvedMode: Mode = page.mode === 'math' && !merging ? 'math' : 'text'
  let recognized: RecognitionToken[] = []
  let value = ''
  let automatic = null as AutomaticRecognitionResult | null
  // The glyph recognizer costs more than linear in the strokes of a page (minutes for thousands), so it reads the page in
  // bands (as on the desktop), and a page that the line model reads as text (in automatic mode: clearly as prose) skips it.
  // No timer yield: a headless WebView may throttle timers (see `transcribe`).
  const runClassic = async () => {
    const { recognizeClassicPage } = await import('../lib/pageRecognition')
    const { createRecognitionGate } = await import('../lib/recognitionGate')
    const classic = await recognizeClassicPage(recognition, loaded, strokes, page.height, page.mode, page.language, page.lastMode, createRecognitionGate({ sliceMs: Infinity }))
    resolvedMode = classic.mode
    recognized = classic.tokens
    value = classic.value
    automatic = classic.automatic
  }
  if (!merging && (page.mode === 'math' || !page.neural)) await runClassic()
  let reading: Awaited<ReturnType<typeof recognizeNeural>> = null
  let engineName: 'glyphenwerk' | 'fanotes-ink' = 'glyphenwerk'
  let neuralError = ''
  /** What is not in the text; the card says it, and reads it too when asked (`include`). `drawing` are places in `strokes`. */
  let leftOut = { words: 0, drawing: [] as number[] }
  if ((page.mode !== 'math' || merging) && page.neural) {
    try {
      reading = await recognizeNeural(page, strokes, { include: page.include })
    } catch (error) {
      // The classic glyph result stays, as on the desktop.
      neuralError = error instanceof Error ? error.message : String(error)
      // Cancelled by the app (it refuses further model calls): do not start the slow fallback.
      if (merging || /abgebrochen/u.test(neuralError)) throw error
    }
    const enough = page.mode === 'text' ? Boolean(reading?.text.trim()) : Boolean(reading && (readsAsProse(reading.text, reading) || readsAsSteps(reading)))
    if (!enough && !merging) await runClassic()
  }
  const detected = automatic as AutomaticRecognitionResult | null
  let confidence = detected?.confidence ?? averageConfidence(recognized)
  let reason = detected?.reason ?? ''
  if (reading) {
    const compact = reading.text.replace(/\s/gu, '')
    const assessment = assessNeuralTextModeCandidate(reading.text, page.language, reading, detected)
    const usableExplicitText = (page.mode === 'text' || merging) && (compact.length >= 1 || assessment.letters >= 1)
    if (reading.text && (usableExplicitText || readsAsSteps(reading) || detected?.mode === 'text' || assessment.shouldUseText)) {
      resolvedMode = 'text'
      value = reading.text
      confidence = reading.confidence
      engineName = 'fanotes-ink'
      // Also a dash, a dot or an arrow that is no drawing for the reader but gave no text: "Ersetzen" must not take it away.
      const read = new Set([...reading.lines.flatMap((line) => line.strokeIndexes), ...reading.leftOut.words.flat()])
      leftOut = { words: reading.leftOut.words.length, drawing: strokes.map((_, at) => at).filter((at) => !read.has(at)) }
      reason = reading.personalized
        ? 'lokale Stifterkennung mit persönlicher Anpassung'
        : 'lokale Stifterkennung (Zeilenmodell mit Sprachmodell)'
    }
  }
  let edited = value
  if (page.include && merging) {
    if (engineName !== 'fanotes-ink') throw new Error('Das Ausgelassene konnte nicht gelesen werden.')
    const { mergeReading } = await import('../lib/readingMerge')
    const merged = mergeReading(page.include.shown ?? '', value, page.include.edited ?? '')
    if (merged === null) throw new Error('Dein korrigierter Text bleibt, wie er ist: Er liess sich mit dem neu Gelesenen nicht zusammenführen.')
    edited = merged
  }
  return { mode: resolvedMode, value, edited, confidence, reason, engine: engineName, neuralError, leftOut }
}

const BACKGROUND_RECOGNITION_CHUNK = 24

/** `backgroundRecognitionChunks` in `DrawingBoard.tsx`: rows of at most 24 strokes, top to bottom. */
const backgroundChunks = (strokes: Stroke[]) => {
  const ordered = strokes
    .map((stroke) => {
      let left = 1
      let centerY = 0
      let top = 1
      stroke.points.forEach((point) => {
        left = Math.min(left, point.x)
        top = Math.min(top, point.y)
        centerY += point.y
      })
      return { stroke, left, top, centerY: centerY / Math.max(1, stroke.points.length) }
    })
    .sort((first, second) => first.centerY - second.centerY || first.left - second.left)
  const chunks: Array<{ strokes: Stroke[]; top: number }> = []
  for (let index = 0; index < ordered.length; index += BACKGROUND_RECOGNITION_CHUNK) {
    const slice = ordered.slice(index, index + BACKGROUND_RECOGNITION_CHUNK)
    chunks.push({ strokes: slice.map((entry) => entry.stroke), top: minBy(slice, (entry) => entry.top) })
  }
  return chunks
}

/**
 * `updateHiddenTranscript` in `DrawingBoard.tsx` for the strokes the app passes. Each chunk keeps
 * its top as the page anchor (`searchInkAnchor.ts`), so a search hit scrolls to the line.
 */
const transcribe = async (page: Page & { mode: Preference; lastMode: Mode; lineLanguage?: 'de' | 'en' | 'fr' }) => {
  const { loaded, recognition } = await loadAll()
  const activeMode: Mode = page.mode === 'auto' ? page.lastMode : page.mode
  const lines: Array<{ y: number; text: string; kind: Mode }> = []
  // No timer yield between chunks (unlike the desktop renderer): nothing else runs on this page,
  // and a headless WebView may throttle timers like a background tab.
  for (const chunk of backgroundChunks(page.strokes)) {
    const automatic = page.mode === 'auto'
      ? recognition.recognizeAutomaticExpression(chunk.strokes, loaded.model, loaded.labels, loaded.layoutExamples, page.language, page.lastMode)
      : null
    const backgroundMode = (automatic?.mode as Mode | undefined) ?? activeMode
    const ambiguous = Boolean(automatic && automatic.mathScore - automatic.textScore < 2.2)
    const decisiveMath = Boolean(automatic && hasDecisiveMathLayout(automatic.mathValue))
    const couldBeText = Boolean(automatic && page.mode === 'auto' && !decisiveMath)
    if (backgroundMode === 'text' || ambiguous || couldBeText) {
      const textTokens = automatic?.mode === 'text'
        ? automatic.tokens
        : recognition.recognizeExpression(chunk.strokes, loaded.model, loaded.labels, 'text', loaded.layoutExamples, page.language)
      const personalEvidence = textTokens.some((token) => (
        (token.personalSupport ?? 0) > 0 || token.alternatives.some((alternative) => (alternative.personalSupport ?? 0) > 0)
      ))
      let neuralValue = ''
      try {
        const result = await recognizeNeural(page, chunk.strokes, { readEverything: true })
        if (result) {
          const assessment = assessNeuralTextModeCandidate(result.text, page.language, result, automatic)
          const minimum = backgroundMode === 'text' ? personalEvidence ? 0 : 32 : 54
          if (
            result.confidence >= minimum
            && assessment.letters >= (backgroundMode === 'text' ? 1 : 3)
            && assessment.wordLike
            && !assessment.explicitFormulaSyntax
            && (backgroundMode === 'text' || assessment.shouldUseText)
          ) neuralValue = result.text.trim()
        }
      } catch {
        // The classic local recognizer remains the offline fallback.
      }
      const language = page.lineLanguage ?? page.language
      if (neuralValue) {
        lines.push({ y: chunk.top, text: polishRecognizedText(neuralValue, language), kind: 'text' })
      } else if (automatic?.mode === 'math') {
        const mathValue = automatic.value.trim()
        if (mathValue) lines.push({ y: chunk.top, text: mathValue, kind: 'math' })
      } else {
        const textValue = (automatic?.mode === 'text' ? automatic.value : recognition.recognizedSentence(textTokens)).trim()
        if (textValue) lines.push({ y: chunk.top, text: polishRecognizedText(textValue, language), kind: 'text' })
      }
    } else {
      const mathTokens = automatic?.mode === 'math'
        ? automatic.tokens
        : recognition.recognizeExpression(chunk.strokes, loaded.model, loaded.labels, 'math', loaded.layoutExamples, page.language)
      const mathValue = (automatic?.mode === 'math' ? automatic.value : recognition.recognizedLatex(mathTokens, loaded.layoutExamples)).trim()
      if (mathValue) lines.push({ y: chunk.top, text: mathValue, kind: 'math' })
    }
  }
  return { lines }
}

/** `openMathSolverAtPoint` without the point search: the app passes the selected strokes. */
const readMath = async (page: Page) => {
  const { loaded, recognition } = await loadAll()
  const recognized = recognition.recognizeExpression(page.strokes, loaded.model, loaded.labels, 'math', loaded.layoutExamples, page.language)
  return {
    input: recognition.recognizedText(recognized, loaded.layoutExamples).trim(),
    latex: recognition.recognizedLatex(recognized, loaded.layoutExamples).trim(),
    confidence: averageConfidence(recognized),
  }
}

const WORKER_FAILED = /konnte nicht gestartet werden/u

/** The desktop runs both in a Worker with a timeout; if a WebView cannot start one, run in the page. */
const solve = async (request: { input: string; action: MathSolverAction; variable?: string }) => {
  const { solveMathExpressionSafely } = await import('../lib/mathSolverClient')
  try {
    return await solveMathExpressionSafely(request.input, request.action, request.variable || undefined)
  } catch (error) {
    if (!(error instanceof Error && WORKER_FAILED.test(error.message))) throw error
    const { solveMathExpression } = await import('../lib/mathSolver')
    return solveMathExpression(request.input, request.action, request.variable || undefined)
  }
}

const checkMath = async (inputs: string[]) => {
  const { checkMathStepsSafely } = await import('../lib/mathCheckerClient')
  try {
    return await checkMathStepsSafely(inputs)
  } catch (error) {
    if (!(error instanceof Error && WORKER_FAILED.test(error.message))) throw error
    const { checkMathSteps } = await import('../lib/mathChecker')
    return checkMathSteps(inputs)
  }
}

type CorrectionLine = {
  input: string
  latex: string
  confidence: number
  recognitionRisk: boolean
  confirmed: boolean
  rect: { x: number; y: number; width: number; height: number }
}

/** `verifyMathCorrectionLines`: an unconfirmed risky line stops the automatic verdict. */
const verifyLines = async (lines: CorrectionLine[]): Promise<MathCheckResult> => {
  const checked = await checkMath(lines.map((line) => line.input))
  const unconfirmed = lines.findIndex((line) => !line.confirmed && line.recognitionRisk)
  if (unconfirmed < 0) return checked
  return {
    status: 'uncertain',
    errorLineIndex: unconfirmed,
    lines: checked.lines.map((line, index) => index === unconfirmed
      ? { ...line, status: 'uncertain', message: 'Die Handschrifterkennung dieser Zeile ist für eine automatische Fehleraussage zu unsicher.' }
      : index > unconfirmed ? { ...line, status: 'unchecked', message: 'Noch nicht geprüft' } : line),
    message: `Bestätige oder korrigiere zuerst Schritt ${unconfirmed + 1}; mindestens ein Zeichen ist mehrdeutig (${lines[unconfirmed].confidence} % mittlere Sicherheit).`,
  }
}

/** `analyzeMathCorrectionSelection`: one recognized line per written step, then the check. */
const checkSteps = async (page: Page) => {
  const groups = groupMathInkLines(page.strokes, { width: page.width, height: page.height })
  if (groups.length < 2) throw new Error('Im gewählten Bereich wurden nicht mindestens zwei getrennte Rechenzeilen gefunden.')
  if (groups.length > 20) throw new Error('Wähle höchstens 20 Rechenschritte auf einmal aus.')
  const { loaded, recognition } = await loadAll()
  const lines: CorrectionLine[] = groups.map((group) => {
    const recognized = recognition.recognizeExpression(group.strokes, loaded.model, loaded.labels, 'math', loaded.layoutExamples, page.language)
    const usable = recognized.filter((token) => !token.isLayout)
    const confidence = averageConfidence(recognized)
    const ambiguous = usable.some((token) => {
      const ranked = [...token.alternatives].sort((left, right) => right.confidence - left.confidence)
      return token.confidence < 42 || (ranked.length > 1 && ranked[0].char !== ranked[1].char && ranked[0].confidence - ranked[1].confidence < 5)
    })
    return {
      input: recognition.recognizedText(recognized, loaded.layoutExamples).trim(),
      latex: recognition.recognizedLatex(recognized, loaded.layoutExamples).trim(),
      confidence,
      recognitionRisk: confidence < 62 || ambiguous,
      confirmed: false,
      rect: group.rect,
    }
  })
  return { lines, result: await verifyLines(lines) }
}

/**
 * A page for the search (`usePageReading.ts` on the desktop): the whole page read by the line model, one entry per
 * written line, and on a page that is no prose (with `formulas`) also the formulas the glyph recognizer finds.
 */
const readPage = async (page: Page & { formulas?: string }) => {
  // Nobody waits for it: one core, the others stay with the app.
  const reading = await recognizeNeural(page, page.strokes, { readEverything: true, threads: 1 })
  if (!reading) throw new Error('Das Handschriftmodell ist auf diesem Gerät nicht installiert.')
  const formulas: Array<{ y: number; text: string; kind: Mode }> = []
  if (page.formulas && !readsAsProse(reading.text, reading)) {
    const { loaded, recognition } = await loadAll()
    for (const chunk of backgroundChunks(page.strokes)) {
      const read = recognition.recognizeAutomaticExpression(chunk.strokes, loaded.model, loaded.labels, loaded.layoutExamples, page.language, 'math')
      const text = read.mode === 'math' ? read.value.trim() : ''
      if (text) formulas.push({ y: chunk.top, text, kind: 'math' })
    }
  }
  const { inkReadsWhole } = await ink()
  return { page: readPageLines(reading), lines: formulas, whole: inkReadsWhole(page.strokes) }
}

/** What the GlyphenWerk screen shows: the lines to write, the next one that is not taught yet, and what is taught. */
const teachState = async () => {
  const [{ inkPersonalizationSummary }, { lastInkTeaching }, { listInkLineSamples }, { INK_TEACH_PROMPTS }] = await Promise.all([
    personalization(), import('../lib/inkTeaching'), import('../lib/inkPersonalStore'), import('../lib/inkTeachPrompts'),
  ])
  const [summary, last, samples] = await Promise.all([inkPersonalizationSummary(), lastInkTeaching(), listInkLineSamples()])
  const taught = new Set(samples.map((sample) => `${sample.language}:${sample.text}`))
  const next = (language: Language) => Math.max(0, INK_TEACH_PROMPTS[language].findIndex((text) => !taught.has(`${language}:${text}`)))
  return {
    prompts: INK_TEACH_PROMPTS,
    next: { de: next('de'), en: next('en') },
    lines: summary.lines,
    words: summary.vocabulary,
    enabled: summary.enabled,
    last: last && { text: last.text, language: last.language },
  }
}

/** `teach` in `HandwritingTeach.tsx`: reads the line first; nothing is kept while there is a question about it. */
const teach = async (page: Page & { text: string; anyway: 'yes' | 'no' }) => {
  if (!page.neural) throw new Error('Das Handschriftmodell ist auf diesem Gerät nicht installiert.')
  const [{ recognizeInk, normalizeInkText }, { activateInkPersonalization }, teaching] = await Promise.all([ink(), personalization(), import('../lib/inkTeaching')])
  await activateInkPersonalization(page.language).catch(() => null)
  const read = (await recognizeInk(page.strokes, page.language, page.width, page.height)).text.replace(/\s+/gu, ' ').trim()
  if (page.anyway !== 'yes') {
    const missing = teaching.missingWords(page.text, read)
    if (missing.length) return { kind: 'part', read, missing: missing.join(' ') }
    if (teaching.looksLikeAnotherText(page.text, read)) return { kind: 'other-text', read }
  }
  await teaching.teachInkLine(page.text, page.language, page.strokes, page.width, page.height)
  await keepTaught()
  return { kind: 'learned', read, correct: normalizeInkText(read) === normalizeInkText(page.text) }
}

/** Takes the newest taught line back; null when there is none. */
const undoTeach = async () => {
  const [{ lastInkTeaching, undoInkTeaching }] = await Promise.all([import('../lib/inkTeaching'), personalization()])
  const step = await lastInkTeaching()
  if (!step) return null
  await undoInkTeaching(step)
  await keepTaught()
  return { text: step.text, language: step.language }
}

const methods: Record<string, (payload: never) => Promise<unknown>> = {
  recognize,
  transcribe,
  readPage,
  readMath,
  solve,
  checkSteps,
  verifyLines: (payload: { lines: CorrectionLine[] }) => verifyLines(payload.lines),
  teachState,
  teach,
  undoTeach,
  useTaught: async (request: { enabled: boolean }) => {
    await (await personalization()).setInkPersonalizationEnabled(request.enabled)
    await keepTaught()
    return true
  },
  /** The words of a text the user inserted. The desktop keeps the written lines too, to fit itself to them; see `personalization`. */
  learnWords: async (request: { text: string; language: Language }) => {
    const learned = await (await personalization()).learnInkWords(request.text, request.language)
    if (learned) await keepTaught()
    return learned
  },
  warm: async () => {
    await loadAll()
    return true
  },
}

const reply = (id: number, body: unknown) => {
  const json = JSON.stringify(body)
  if (native) native.result(id, json)
  else window.dispatchEvent(new CustomEvent('fanotes-recognition-result', { detail: { id, json } }))
}

/**
 * Entry for `evaluateJavascript`: the body comes from `FaNotesRecognitionHost.payload` unless given,
 * the answer goes back through `FaNotesRecognitionHost.result`.
 */
const call = (id: number, method: string, payloadJson?: string) => {
  const run = methods[method]
  if (!run) {
    reply(id, { ok: false, error: `Unbekannte Anfrage: ${method}` })
    return
  }
  void (async () => {
    try {
      const body = payloadJson ?? native?.payload(id) ?? '{}'
      const payload = JSON.parse(body || '{}') as { neural?: boolean }
      neuralEnabled.current = Boolean(payload.neural)
      reply(id, { ok: true, value: await run(payload as never) })
    } catch (error) {
      reply(id, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  })()
}

;(window as unknown as { FaNotesRecognition: unknown }).FaNotesRecognition = { call }
native?.ready()
