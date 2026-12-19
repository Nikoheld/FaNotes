import { CircleAlert, CircleHelp, Lightbulb, ListOrdered, LoaderCircle, MoreHorizontal, Settings2, SquareDashedMousePointer } from 'lucide-react'
import { useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { uiText } from '../i18n'
import type { FRONT_ACTIONS } from '../lib/aiActions/actions'
import './aiArea.css'

export type FrontActionId = (typeof FRONT_ACTIONS)[number]

/** The picture that will be sent, small, with a line that says what goes where. */
export function AiPicturePreview({ src, busy, error, children }: { src?: string; busy?: boolean; error?: string; children?: ReactNode }) {
  return (
    <figure className="ai-picture">
      {error
        ? <p className="ai-actions-error" role="alert"><CircleAlert size={15} />{error}</p>
        : <div className="ai-picture-frame">{src ? <img src={src} alt={uiText('Bild, das gesendet wird', 'Picture that will be sent')} draggable={false} /> : busy ? <LoaderCircle size={18} className="spin" aria-label={uiText('Bild wird erstellt …', 'Creating the picture …')} /> : null}</div>}
      {children && !error && <figcaption>{children}</figcaption>}
    </figure>
  )
}

/** The three main actions. "More" opens the list with every other action. */
export function AiFrontMenu({ scope, picture, disabled, dragHandlers, onAsk, onAction, onArea, onMore, onProvider }: {
  scope: string
  picture?: ReactNode
  /** The picture is still being made, or could not be made. */
  disabled?: boolean
  dragHandlers: HTMLAttributes<HTMLElement>
  onAsk: (question: string) => void
  onAction: (id: Exclude<FrontActionId, 'ask'>) => void
  /** Missing where no sheet is open. */
  onArea?: () => void
  onMore: () => void
  onProvider: () => void
}) {
  const [question, setQuestion] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => { inputRef.current?.focus({ preventScroll: true }) }, [])
  const ask = () => { const text = question.trim(); if (!text) inputRef.current?.focus(); else if (!disabled) onAsk(text) }
  return <>
    <div className="ai-front">
      {picture}
      <form className="ai-front-ask" onSubmit={(event) => { event.preventDefault(); ask() }}>
        <input ref={inputRef} value={question} maxLength={4000} onChange={(event) => setQuestion(event.target.value)} placeholder={uiText('Deine Frage …', 'Your question …')} aria-label={uiText('Frage', 'Question')} />
      </form>
      <div className="ai-front-actions">
        <button type="button" data-ai-front="ask" disabled={disabled} onClick={ask}><CircleHelp size={15} />{uiText('Fragen', 'Ask')}</button>
        <button type="button" data-ai-front="explain" disabled={disabled} onClick={() => onAction('explain')}><Lightbulb size={15} />{uiText('Erklären', 'Explain')}</button>
        <button type="button" data-ai-front="solve" disabled={disabled} title={uiText('Schritt für Schritt bis zum Resultat', 'Step by step to the result')} onClick={() => onAction('solve')}><ListOrdered size={15} />{uiText('Lösung geben', 'Give solution')}</button>
      </div>
    </div>
    <div className="ai-front-foot">
      <small {...dragHandlers} title={uiText('Zum Verschieben ziehen', 'Drag to move')}>{scope}</small>
      {onArea && <button type="button" data-ai-front="area" onClick={onArea} title={uiText('Bereich auswählen und als Bild senden', 'Select an area and send it as a picture')} aria-label={uiText('Bereich auswählen', 'Select an area')}><SquareDashedMousePointer size={16} /></button>}
      <button type="button" data-ai-front="more" onClick={onMore} title={uiText('Mehr Aktionen', 'More actions')} aria-label={uiText('Mehr Aktionen', 'More actions')}><MoreHorizontal size={17} /></button>
      <button type="button" onClick={onProvider} title={uiText('Anbieter und Modell', 'Provider and model')} aria-label={uiText('Anbieter und Modell', 'Provider and model')}><Settings2 size={15} /></button>
    </div>
  </>
}
