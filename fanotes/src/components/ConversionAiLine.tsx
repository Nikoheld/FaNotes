import { Check, LoaderCircle, Send, Sparkles, Undo2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { Stroke } from '../../../src/types'
import { uiFormat, uiText } from '../i18n'
import { activeAiConnection, AI_PROVIDER_LABELS } from '../lib/aiProviderConnection'
import { aiRunSupported, readableError, resolveConnection, startAiRun, type AiRunHandle } from '../lib/aiActions/run'
import { getInkPersonalProfile } from '../lib/inkPersonalStore'
import type { InkRecognitionResult } from '../lib/inkRecognition'
import { keepTaughtWords, LINE_SYSTEM, lineAnswer, lineChoices, lineInkPicture, linePrompt, withSuggestion } from '../lib/inkLineAi'
import type { AppSettings } from '../types'
import { AiPicturePreview } from './AiFrontMenu'

type Props = {
  conversion: { result: InkRecognitionResult; strokes: Stroke[] }
  settings: AppSettings
  sourceWidth: number
  sourceHeight: number
  /** The text on the card, with everything the user changed. */
  text: string
  onText: (text: string) => void
  onSettingsChange: (changes: Partial<AppSettings>) => void
  /** A picture of a line is on its way to the provider: the card no longer says that everything stays on the device. */
  onSent?: () => void
}

const readings = new WeakMap<InkRecognitionResult, number>()
let readingCount = 0
/** Another reading starts from nothing: a request for the one before is cancelled, its answer never shown. */
const readingKey = (result: InkRecognitionResult) => {
  if (!readings.has(result)) readings.set(result, readingCount += 1)
  return readings.get(result)
}

/**
 * Lets the AI provider the user connected read one line of the handwriting. The user picks the line, sees its picture and
 * who gets it, and presses Send; the answer is a suggestion that changes the text only when it is accepted.
 */
export function ConversionAiLine(props: Props) {
  const connection = window.fanotes?.platform === 'web' || !aiRunSupported() ? null : activeAiConnection(props.settings)
  if (!connection) return null
  // The same for another provider: its name must never stand beside a picture or an answer of the one before.
  return <AskLine key={`${readingKey(props.conversion.result)}:${connection.provider}`} {...props} />
}

function AskLine({ conversion, settings, sourceWidth, sourceHeight, text, onText, onSettingsChange, onSent }: Props) {
  const choices = useMemo(() => lineChoices(conversion.result), [conversion])
  const [open, setOpen] = useState(false)
  /** Number of the line the user picked; none is picked for them. */
  const [picked, setPicked] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [suggestion, setSuggestion] = useState<{ text: string; kept: string[]; full: string } | null>(null)
  const [accepted, setAccepted] = useState<{ before: string; after: string } | null>(null)
  const runRef = useRef<AiRunHandle | null>(null)
  /** Counts up when a request is cancelled: it then neither sends nor shows anything. */
  const requestRef = useRef(0)
  const boxRef = useRef<HTMLDivElement>(null)
  useEffect(() => () => { requestRef.current += 1; runRef.current?.cancel() }, [])
  // The pressed button is gone after a step: the keyboard goes on at the next one instead of falling back to the page.
  const step = !open ? 'closed' : suggestion ? 'answer' : busy ? 'busy' : picked === null ? 'lines' : 'line'
  const lastStep = useRef(step)
  useEffect(() => {
    if (lastStep.current === step) return
    lastStep.current = step
    const focused = document.activeElement
    if (!focused || focused === document.body || boxRef.current?.contains(focused)) boxRef.current?.querySelector<HTMLElement>('[data-next]')?.focus({ preventScroll: true })
  }, [step])

  const line = picked === null ? undefined : conversion.result.lines[picked]
  const picture = useMemo(
    () => (line ? lineInkPicture(line, conversion.strokes, sourceWidth, sourceHeight) : null),
    [conversion, line, sourceHeight, sourceWidth],
  )
  const changed = useMemo(
    () => (suggestion && picked !== null ? withSuggestion(conversion.result.lines, picked, suggestion.text, text) : null),
    [conversion, picked, suggestion, text],
  )
  /** The answer with the words that were held back, too. Only when that gives another text. */
  const changedInFull = useMemo(() => {
    if (!suggestion?.kept.length || picked === null) return null
    const full = withSuggestion(conversion.result.lines, picked, suggestion.full, text)
    return full === changed ? null : full
  }, [changed, conversion, picked, suggestion, text])
  const canAccept = changed !== null && changed !== text
  const canAcceptInFull = changedInFull !== null && changedInFull !== text
  const connection = activeAiConnection(settings)
  if (!connection || !choices.length) return null
  const provider = AI_PROVIDER_LABELS[connection.provider]

  const cancel = () => { requestRef.current += 1; runRef.current?.cancel(); runRef.current = null; setBusy(false) }
  const pick = (at: number | null) => { cancel(); setPicked(at); setError(''); setSuggestion(null) }
  const close = () => { pick(null); setOpen(false) }
  const send = async () => {
    if (!picture || busy || !line) return
    const request = ++requestRef.current
    const current = () => requestRef.current === request
    setBusy(true)
    setError('')
    setAccepted(null)
    try {
      const ready = await resolveConnection(settings, onSettingsChange)
      if (!current()) return
      onSent?.()
      // Only the provider that is named here: no other one is tried when it fails.
      const run = startAiRun({ connection: ready, system: LINE_SYSTEM, prompt: linePrompt(line.language), imageDataUrl: picture, maxTokens: 400, temperature: 0 }, () => undefined)
      runRef.current = run
      const answer = await run.done
      // Cut off at the token limit: the end of the line would be missing without a word about it.
      const read = answer.truncated ? '' : lineAnswer(answer.text)
      const profile = read ? await getInkPersonalProfile().catch(() => null) : null
      if (!current()) return
      // Of both languages: words are stored under the language of the page, and a single line may have been read as the other one.
      const taught = new Set(Object.values(profile?.vocabulary ?? {}).flat())
      if (read) setSuggestion({ ...keepTaughtWords(line.text, read, taught), full: read })
      else setError(uiText('Auch die AI konnte diese Zeile nicht lesen.', 'The AI could not read this line either.'))
    } catch (problem) {
      if (current()) setError(readableError(problem))
    } finally {
      if (current()) { runRef.current = null; setBusy(false) }
    }
  }
  const accept = (next: string | null) => {
    if (next === null || next === text) return
    onText(next)
    setAccepted({ before: text, after: next })
    close()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !open) return
    event.preventDefault()
    event.stopPropagation()
    if (busy) cancel()
    else if (picked !== null) pick(null)
    else close()
  }

  if (!open) {
    return (
      <div className="conversion-ai" data-testid="conversion-ai" ref={boxRef}>
        {accepted && text === accepted.after && (
          <p className="conversion-ai-row" role="status">
            <span>{uiText('Vorschlag übernommen.', 'Suggestion accepted.')}</span>
            <button type="button" onClick={() => { onText(accepted.before); setAccepted(null) }}><Undo2 size={15} />{uiText('Zurücknehmen', 'Take back')}</button>
          </p>
        )}
        <button type="button" data-next onClick={() => setOpen(true)} data-testid="conversion-ai-open"><Sparkles size={15} />{uiText('Eine Zeile mit AI lesen …', 'Read a line with AI …')}</button>
      </div>
    )
  }
  return (
    <div className="conversion-ai is-open" data-testid="conversion-ai" ref={boxRef} role="group" aria-label={uiText('Eine Zeile mit AI lesen', 'Read a line with AI')} onKeyDown={onKeyDown}>
      <div className="conversion-ai-row">
        <strong>{suggestion ? uiFormat('Antwort von {p1}', 'Answer from {p1}', { p1: provider }) : line ? uiText('Diese Zeile senden?', 'Send this line?') : uiFormat('Welche Zeile soll {p1} lesen?', 'Which line should {p1} read?', { p1: provider })}</strong>
        <button type="button" className="is-icon" onClick={close} aria-label={uiText('Schließen', 'Close')} title={uiText('Schließen', 'Close')}><X size={15} /></button>
      </div>
      {!line && (
        <ul className="conversion-ai-lines">
          {choices.map(({ line: choice, at, unsure }, index) => (
            <li key={at}>
              <button type="button" data-next={index === 0 ? true : undefined} onClick={() => pick(at)}>
                <span data-i18n-ignore>{choice.text}</span>
                {unsure && <small>{uiText('unsicher', 'unsure')}</small>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {line && <>
        <AiPicturePreview src={picture ?? undefined} error={picture ? undefined : uiText('Von dieser Zeile gibt es kein Bild.', 'There is no picture of this line.')}>
          {uiFormat('Nur dieses Bild geht an {p1}, sobald du auf Senden drückst. Der Rest der Notiz bleibt hier.', 'Only this picture goes to {p1}, once you press Send. The rest of the note stays here.', { p1: provider })}
        </AiPicturePreview>
        <p className="conversion-ai-reading"><span>{uiText('Bisher gelesen:', 'Read so far:')}</span> <span data-i18n-ignore>{line.text}</span></p>
        {error && <p className="conversion-ai-error" role="alert">{error}</p>}
        {suggestion && (
          <div className="conversion-ai-suggestion" role="status">
            <p><span>{uiText('Vorschlag:', 'Suggestion:')}</span> <strong data-i18n-ignore data-testid="conversion-ai-suggestion">{suggestion.text}</strong></p>
            {suggestion.kept.length > 0 && <p><span>{uiText('Schon gelernt, bleibt:', 'Already learned, stays:')}</span> <span data-i18n-ignore>{suggestion.kept.join(', ')}</span></p>}
            {canAcceptInFull && <p><span>{uiText('Ganze Antwort:', 'Full answer:')}</span> <strong data-i18n-ignore data-testid="conversion-ai-full">{suggestion.full}</strong></p>}
            {!canAccept && !canAcceptInFull && (changed === null
              ? <p>{uiText('Du hast diese Stelle selbst geändert. Dein Text bleibt, wie er ist.', 'You changed this place yourself. Your text stays as it is.')}</p>
              : <p>{uiText('Das steht schon so im Text.', 'The text already says this.')}</p>)}
          </div>
        )}
        <div className="conversion-ai-row">
          {suggestion
            ? <>
              {canAccept && <button type="button" className="is-primary" data-next onClick={() => accept(changed)} data-testid="conversion-ai-accept"><Check size={15} />{uiText('Übernehmen', 'Apply')}</button>}
              {canAcceptInFull && <button type="button" data-next={canAccept ? undefined : true} onClick={() => accept(changedInFull)} data-testid="conversion-ai-accept-full">{uiText('Ganze Antwort übernehmen', 'Apply the full answer')}</button>}
            </>
            : <button type="button" className="is-primary" data-next={busy ? undefined : true} disabled={busy || !picture} onClick={() => void send()} data-testid="conversion-ai-send">
              {busy ? <LoaderCircle className="lw-spin" size={15} /> : <Send size={15} />}
              {uiFormat('An {p1} senden', 'Send to {p1}', { p1: provider })}
            </button>}
          {busy
            ? <button type="button" data-next onClick={cancel}>{uiText('Abbrechen', 'Cancel')}</button>
            : <button type="button" data-next={suggestion && !canAccept && !canAcceptInFull ? true : undefined} onClick={() => pick(null)}>{suggestion ? uiText('Verwerfen', 'Discard') : uiText('Andere Zeile', 'Another line')}</button>}
        </div>
      </>}
    </div>
  )
}
