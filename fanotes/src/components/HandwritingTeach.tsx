import { Check, Eraser, LoaderCircle, PenLine, SkipForward, Undo2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import DrawingCanvas, { type DrawingCanvasHandle } from '../../../src/components/DrawingCanvas'
import type { CanvasState, Stroke } from '../../../src/types'
import type { InkLanguage } from '../lib/inkRecognition'
import { INK_TEACH_PROMPTS } from '../lib/inkTeachPrompts'
import type { InkTeachingStep } from '../lib/inkTeaching'
import { keepUntilTaught } from '../lib/teachingInProgress'
import type { InkPersonalizationSummary } from '../lib/inkPersonalization'

const WIDTH = 1_200
const HEIGHT = 240
const EMPTY: CanvasState = { hasInk: false, canUndo: false, canRedo: false, pointCount: 0 }

type Outcome =
  | { kind: 'learned'; read: string; correct: boolean }
  | { kind: 'other-text'; read: string }
  | { kind: 'part'; missing: string }
  | { kind: 'undone'; text: string }
  | { kind: 'error'; text: string }

const percent = (value: number) => `${value.toFixed(1)} %`

/**
 * Teaching by writing lines. One line at a time: FaNotes shows a text, reads what was written, and learns it. Every line can
 * be taken back, newest first, also after a restart; everything else stays.
 */
export function HandwritingTeach({ initialLanguage, themeKey, onLineNotKept }: {
  initialLanguage: InkLanguage
  themeKey: string
  /** The user left while the line was read, and it needed an answer or could not be read. */
  onLineNotKept?: () => void
}) {
  const canvas = useRef<DrawingCanvasHandle>(null)
  const strokes = useRef<Stroke[]>([])
  const [ink, setInk] = useState<CanvasState>(EMPTY)
  const [language, setLanguage] = useState<InkLanguage>(initialLanguage)
  const [position, setPosition] = useState<Record<InkLanguage, number>>({ de: 0, en: 0 })
  const [summary, setSummary] = useState<InkPersonalizationSummary | null>(null)
  const [last, setLast] = useState<InkTeachingStep | null>(null)
  const [busy, setBusy] = useState<'teach' | 'undo' | 'switch' | null>(null)
  const [fitting, setFitting] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const alive = useRef(true)

  const prompts = INK_TEACH_PROMPTS[language]
  const prompt = prompts[position[language] % prompts.length]

  const refresh = useCallback(async () => {
    const [{ inkPersonalizationSummary }, { lastInkTeaching }] = await Promise.all([import('../lib/inkPersonalization'), import('../lib/inkTeaching')])
    const [next, newest] = await Promise.all([inkPersonalizationSummary(), lastInkTeaching()])
    if (alive.current) {
      setSummary(next)
      setLast(newest)
    }
    return next
  }, [])

  useEffect(() => {
    alive.current = true
    const fail = (reason: unknown) => {
      if (alive.current) setOutcome({ kind: 'error', text: reason instanceof Error ? reason.message : 'Das Gelernte konnte nicht geladen werden.' })
    }
    // Continue with the first line that is not taught yet.
    void Promise.all([refresh(), import('../lib/inkPersonalStore').then(({ listInkLineSamples }) => listInkLineSamples())]).then(([, samples]) => {
      const taught = new Set(samples.map((sample) => `${sample.language}:${sample.text}`))
      const first = (key: InkLanguage) => Math.max(0, INK_TEACH_PROMPTS[key].findIndex((text) => !taught.has(`${key}:${text}`)))
      if (alive.current) setPosition({ de: first('de'), en: first('en') })
    }).catch(fail)
    return () => { alive.current = false }
  }, [refresh])

  const inkChanged = useCallback((state: CanvasState) => {
    setInk(state)
    // The next line has begun: what is said about the one before would look like it is about this one.
    if (state.hasInk) setOutcome((current) => (current?.kind === 'learned' || current?.kind === 'undone' ? null : current))
  }, [])

  const clear = () => {
    canvas.current?.clear()
    strokes.current = []
  }
  const next = () => {
    clear()
    setPosition((current) => ({ ...current, [language]: current[language] + 1 }))
  }

  const run = async (kind: NonNullable<typeof busy>, action: () => Promise<void>) => {
    if (busy) return
    setBusy(kind)
    // "Gemerkt" of the line before must not stand there while this one is not stored yet.
    if (kind !== 'switch') setOutcome(null)
    try {
      await keepUntilTaught(action())
    } catch (reason) {
      if (alive.current) setOutcome({ kind: 'error', text: reason instanceof Error ? reason.message : 'Das hat nicht geklappt.' })
      else if (kind === 'teach') onLineNotKept?.()
    } finally {
      if (alive.current) setBusy(null)
    }
  }

  const fit = async (action: () => Promise<unknown>) => {
    if (alive.current) setFitting(true)
    try {
      await action()
      await refresh()
    } catch (reason) {
      if (alive.current) setOutcome({ kind: 'error', text: reason instanceof Error ? reason.message : 'Das hat nicht geklappt.' })
    } finally {
      if (alive.current) setFitting(false)
    }
  }

  const teach = (anyway = false) => run('teach', async () => {
    const written = strokes.current
    if (!written.length) return
    const [{ recognizeInk, normalizeInkText }, { activateInkPersonalization, fitInkPersonalStyle, inkStyleFitDue }, teaching] = await Promise.all([
      import('../lib/inkRecognition'), import('../lib/inkPersonalization'), import('../lib/inkTeaching'),
    ])
    await activateInkPersonalization(language).catch(() => null)
    const read = (await recognizeInk(written, language, WIDTH, HEIGHT)).text.replace(/\s+/gu, ' ').trim()
    const missing = anyway ? [] : teaching.missingWords(prompt, read)
    const question: Outcome | null = missing.length ? { kind: 'part', missing: missing.join(' ') }
      : !anyway && teaching.looksLikeAnotherText(prompt, read) ? { kind: 'other-text', read } : null
    if (question) {
      if (alive.current) setOutcome(question)
      else onLineNotKept?.()
      return
    }
    await teaching.teachInkLine(prompt, language, written, WIDTH, HEIGHT)
    if (!alive.current) return
    setOutcome({ kind: 'learned', read, correct: normalizeInkText(read) === normalizeInkText(prompt) })
    next()
    await refresh()
    // Runs beside the writing: the next line does not wait for it.
    if (await inkStyleFitDue()) void fit(fitInkPersonalStyle)
  })

  const undo = () => run('undo', async () => {
    const { lastInkTeaching, undoInkTeaching } = await import('../lib/inkTeaching')
    const step = await lastInkTeaching()
    if (!step) return
    await undoInkTeaching(step)
    if (!alive.current) return
    const index = INK_TEACH_PROMPTS[step.language].indexOf(step.text)
    setLanguage(step.language)
    if (index >= 0) setPosition((current) => ({ ...current, [step.language]: index }))
    clear()
    setOutcome({ kind: 'undone', text: step.text })
    await refresh()
  })

  const toggle = () => run('switch', async () => {
    const { setInkPersonalizationEnabled } = await import('../lib/inkPersonalization')
    await setInkPersonalizationEnabled(!summary?.enabled)
    await refresh()
  })

  if (summary && !summary.available) {
    return <div className="hand-teach"><p className="hand-teach-note">Die Stifterkennung läuft nur in der Desktop-App für Windows und Linux.</p></div>
  }

  const goal = summary?.minimumLines ?? 8
  const lines = summary?.lines ?? 0
  const measured = summary && summary.errorBefore !== null && summary.errorAfter !== null
  const better = measured && (summary.errorAfter as number) < (summary.errorBefore as number)
  return (
    <div className="hand-teach" data-testid="hand-teach">
      <div className="hand-teach-prompt">
        <span>Schreibe diese Zeile</span>
        <div className="hand-teach-languages" role="group" aria-label="Sprache der Zeile">
          {(['de', 'en'] as const).map((key) => (
            <button key={key} type="button" aria-pressed={language === key} disabled={busy !== null} onClick={() => { setLanguage(key); setOutcome(null); clear() }}>{key.toUpperCase()}</button>
          ))}
        </div>
      </div>
      <p className="hand-teach-text" lang={language} data-i18n-ignore="">{prompt}</p>

      <div className="hand-teach-sheet" aria-busy={busy === 'teach'}>
        <DrawingCanvas
          ref={canvas}
          brushSize={3}
          pressureEnabled
          inkTheme={themeKey}
          label="Schreibfläche für diese Zeile"
          sourceWidth={WIDTH}
          sourceHeight={HEIGHT}
          onStateChange={inkChanged}
          onStrokesChange={(value) => { strokes.current = value }}
        />
        {!ink.hasInk && <span aria-hidden="true"><PenLine size={16} /> Hier schreiben</span>}
      </div>

      <div className="hand-teach-actions">
        <button type="button" className="icon-button" disabled={!ink.canUndo || busy !== null} title="Letzten Strich zurücknehmen" aria-label="Letzten Strich zurücknehmen" onClick={() => canvas.current?.undo()}><Undo2 size={17} /></button>
        <button type="button" className="icon-button" disabled={!ink.hasInk || busy !== null} title="Schreibfläche leeren" aria-label="Schreibfläche leeren" onClick={clear}><Eraser size={17} /></button>
        <button type="button" className="icon-button" disabled={busy !== null} title="Andere Zeile" aria-label="Andere Zeile" onClick={() => { setOutcome(null); next() }}><SkipForward size={17} /></button>
        <button type="button" className="primary-button" disabled={!ink.hasInk || busy !== null} onClick={() => void teach()}>
          {busy === 'teach' ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />} <span>Beibringen</span>
        </button>
      </div>

      <div className="hand-teach-outcome" role="status">
        {busy === 'teach' ? <span>Wird gelesen …</span> : outcome?.kind === 'learned' ? <span>{outcome.correct ? 'Richtig gelesen und gemerkt.' : <><span>Gemerkt. Gelesen wurde:</span> <q data-i18n-ignore="">{outcome.read || '…'}</q></>}</span>
            : outcome?.kind === 'other-text' ? <>
              <span><span>Das sieht nach einem anderen Text aus:</span> <q data-i18n-ignore="">{outcome.read || '…'}</q></span>
              <button type="button" className="settings-inline-button" onClick={() => { clear(); setOutcome(null) }}>Neu schreiben</button>
              <button type="button" className="settings-inline-button" onClick={() => void teach(true)}>Trotzdem beibringen</button>
            </>
              : outcome?.kind === 'part' ? <>
                <span><span>Die Zeile ist noch nicht ganz da. Es fehlt:</span> <q data-i18n-ignore="">{outcome.missing}</q></span>
                <button type="button" className="settings-inline-button" onClick={() => setOutcome(null)}>Weiterschreiben</button>
                <button type="button" className="settings-inline-button" onClick={() => void teach(true)}>Trotzdem beibringen</button>
              </>
              : outcome?.kind === 'undone' ? <span><span>Zurückgenommen:</span> <q data-i18n-ignore="">{outcome.text}</q></span>
                : outcome?.kind === 'error' ? <span className="is-error">{outcome.text}</span> : null}
        {last && outcome?.kind !== 'other-text' && outcome?.kind !== 'part' && (
          <button type="button" className="settings-inline-button" disabled={busy !== null} title={last.text} onClick={() => void undo()}><Undo2 size={14} /> Letzte Zeile zurücknehmen</button>
        )}
      </div>

      <section className="hand-teach-state" aria-label="Was FaNotes über deine Schrift weiss">
        <div>
          <strong>{lines}</strong>
          <span>gelernte Zeilen</span>
          {lines < goal && <progress max={goal} value={lines} aria-label={`${lines} von ${goal} Zeilen bis zur Anpassung`} />}
        </div>
        <div>
          <strong data-testid="hand-teach-errors">{measured ? better ? `${percent(summary.errorBefore as number)} → ${percent(summary.errorAfter as number)}` : percent(summary.errorBefore as number) : '–'}</strong>
          <span>{fitting ? <><LoaderCircle className="spin" size={12} /> FaNotes passt sich an deine Schrift an …</> : measured ? better ? 'Lesefehler auf Zeilen, die nicht zum Lernen dienten' : 'Lesefehler, durch Anpassen noch nicht kleiner' : 'Lesefehler: ab 12 Zeilen messbar'}</span>
        </div>
        <label className="hand-teach-switch">
          <span>Gelerntes verwenden</span>
          <button type="button" className={`toggle ${summary?.enabled ? 'is-on' : ''}`} role="switch" aria-checked={summary?.enabled ?? false} aria-label="Gelerntes verwenden" disabled={!summary || busy !== null} onClick={() => void toggle()}><span /></button>
        </label>
      </section>
    </div>
  )
}
