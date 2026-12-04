import { Copy, LoaderCircle, Send, Sparkles, Square, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { AiAskPayload, AiAskResult, AiConnection, AppSettings } from '../types'
import { activeAiConnection } from '../lib/aiProviderConnection'
import { AI_ASK_INK_EVENT, type AiAskInkDetail } from '../lib/aiAskInk'
import { MarkdownPreview } from './MarkdownPreview'
import { uiText } from '../i18n'

type Anchor = { left: number; top: number; bottom: number }
type Selected = { source: AiAskPayload['source']; text?: string; imageDataUrl?: string; anchor: Anchor; context?: string; touch?: boolean }
type Ask = Selected & { question: string; status: 'loading' | 'done' | 'error'; result?: AiAskResult; error?: string; id: number; /** Text received so far while the answer streams in. */ partial?: string; /** What the provider is doing before the first word: loading the model, or waiting after a busy answer. */ waiting?: 'loading' | 'retrying' }

const MIN_TEXT = 2
/** A PDF's text is read on demand; the answer does not wait longer than this for it. */
const CONTEXT_WAIT_MS = 4_000
/** Touch selections settle a moment after the finger lifts (double tap, handles): show the button after this. */
const TOUCH_SETTLE_MS = 180
const POPOVER_WIDTH = 360
const IGNORE = '.ai-ask-popover, .ai-ask-trigger, input, textarea, select, [contenteditable="true"]:not(.cm-content), .modal-backdrop, [role="dialog"]'

/** Which kind of content a DOM selection is in, or null when "Answer with AI" does not apply there. */
const sourceOf = (node: Node | null): AiAskPayload['source'] | null => {
  const element = node instanceof Element ? node : node?.parentElement ?? null
  if (!element || element.closest(IGNORE)) return null
  if (element.closest('.pdf-note-text-layer, .textLayer')) return 'pdf'
  if (element.closest('.cm-editor, .markdown-preview, .note-text-field-render, [data-ai-selectable]')) return 'note'
  return null
}

const anchorOfRange = (range: Range): Anchor | null => {
  const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 || rect.height > 0)
  const last = rects[rects.length - 1] ?? range.getBoundingClientRect()
  const first = rects[0] ?? last
  if (!last || (!last.width && !last.height)) return null
  return { left: Math.max(first.left, Math.min(last.right, first.left + 8)), top: first.top, bottom: last.bottom }
}

const placeBelow = (anchor: Anchor, width: number, height: number) => {
  const margin = 10
  const left = Math.max(margin, Math.min(window.innerWidth - width - margin, anchor.left))
  const below = anchor.bottom + 8
  const top = below + height + margin <= window.innerHeight ? below : Math.max(margin, anchor.top - height - 8)
  return { left, top }
}

const placeAbove = (anchor: Anchor, width: number, height: number) => {
  const margin = 10
  const above = anchor.top - height - 10
  if (above < margin) return placeBelow({ ...anchor, bottom: anchor.bottom + 28 }, width, height)
  return { left: Math.max(margin, Math.min(window.innerWidth - width - margin, anchor.left)), top: above }
}

/**
 * "Answer with AI": select text in a PDF or a note (or lasso handwriting, which the
 * ink board sends as a picture) and the connected AI provider answers it briefly.
 * Only mounted when an AI provider is connected (see activeAiConnection).
 */
export function AiSelectionAsk({ settings, title, getEditorSelectionText, getDocumentContext, onSettingsChange }: {
  settings: AppSettings
  title: string
  /** The whole note or PDF as text, sent along as context so the answer fits the document. */
  getDocumentContext?: (source: AiAskPayload['source']) => string | Promise<string>
  /** The editor's own selection: CodeMirror only puts the visible lines into the DOM. */
  getEditorSelectionText?: () => string | null
  onSettingsChange: (changes: Partial<AppSettings>) => void
}) {
  const [selected, setSelected] = useState<Selected | null>(null)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [followUp, setFollowUp] = useState('')
  const [copied, setCopied] = useState(false)
  const [popoverHeight, setPopoverHeight] = useState(180)
  const popoverRef = useRef<HTMLElement>(null)
  const requestRef = useRef(0)
  const activeRequestRef = useRef('')
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const titleRef = useRef(title)
  titleRef.current = title
  const editorTextRef = useRef(getEditorSelectionText)
  editorTextRef.current = getEditorSelectionText
  const onSettingsChangeRef = useRef(onSettingsChange)
  onSettingsChangeRef.current = onSettingsChange
  const contextRef = useRef(getDocumentContext)
  contextRef.current = getDocumentContext
  /** A finger or pen is down on the button: the tap may collapse the selection, the button must stay until it lifts. */
  const pressingTriggerRef = useRef(false)
  /** The finger already asked on pointerup; the click that follows must not ask a second time. */
  const askedByTapRef = useRef(0)
  const lastPointerRef = useRef<string>('mouse')

  const readSelection = useCallback(() => {
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || !selection.rangeCount) { setSelected(null); return }
    const source = sourceOf(selection.anchorNode)
    if (!source || sourceOf(selection.focusNode) !== source) { setSelected(null); return }
    const range = selection.getRangeAt(0)
    const anchor = anchorOfRange(range)
    const inEditor = Boolean((selection.anchorNode instanceof Element ? selection.anchorNode : selection.anchorNode?.parentElement)?.closest('.cm-editor'))
    const text = ((inEditor ? editorTextRef.current?.() : null) || selection.toString()).replace(/[ \t]+/gu, ' ').trim()
    if (!anchor || text.length < MIN_TEXT) { setSelected(null); return }
    setSelected({ source, text, anchor, touch: lastPointerRef.current === 'touch' })
  }, [])

  useEffect(() => {
    let frame = 0
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(readSelection) }
    // Only after the pointer or keys let go, so the button does not jump around while dragging.
    let settle = 0
    let pointersDown = 0
    const onPointerDown = (event: PointerEvent) => { lastPointerRef.current = event.pointerType; pointersDown += 1 }
    const onPointerUp = (event: PointerEvent) => {
      pointersDown = Math.max(0, pointersDown - 1)
      if (event.target instanceof Element && event.target.closest('.ai-ask-trigger, .ai-ask-popover')) return
      // A finger's double tap selects the word after the second lift, so wait for it to settle.
      window.clearTimeout(settle)
      settle = window.setTimeout(schedule, event.pointerType === 'mouse' ? 0 : TOUCH_SETTLE_MS)
    }
    const onKeyUp = (event: KeyboardEvent) => { if (event.shiftKey || event.key === 'Shift' || (event.key.toLowerCase() === 'a' && (event.ctrlKey || event.metaKey))) schedule() }
    const onSelectionChange = () => {
      // Tapping the button itself can collapse the selection first (Chromium does on touch); the button stays.
      if (pressingTriggerRef.current) return
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed) { window.clearTimeout(settle); setSelected(null); return }
      // Touch selections also change without a pointerup of ours (selection handles, the system's double tap).
      if (lastPointerRef.current !== 'mouse' && !pointersDown) {
        window.clearTimeout(settle)
        settle = window.setTimeout(schedule, TOUCH_SETTLE_MS)
      }
    }
    const onScroll = () => setSelected(null)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('pointerup', onPointerUp, true)
    document.addEventListener('pointercancel', onPointerUp, true)
    document.addEventListener('keyup', onKeyUp, true)
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(settle)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('pointerup', onPointerUp, true)
      document.removeEventListener('pointercancel', onPointerUp, true)
      document.removeEventListener('keyup', onKeyUp, true)
      document.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
    }
  }, [readSelection])

  const connectionForRequest = useCallback(async (): Promise<AiConnection> => {
    const current = settingsRef.current
    const connection = activeAiConnection(current)
    if (!connection) throw new Error(uiText('Verbinde zuerst einen AI-Anbieter und wähle ein Modell.', 'Connect an AI provider and choose a model first.'))
    if (connection.provider !== 'grok' || connection.grokUsage !== 'build') return connection
    if (window.fanotes.platform === 'web' || !window.fanotes.grokBuild) throw new Error('Grok Build verbindest du in der Desktop-App. Im Browser bleibt der API-Schlüssel.')
    const session = await window.fanotes.grokBuild({ action: 'refresh', refreshToken: current.grokBuildRefreshToken, accessToken: current.grokBuildAccessToken, expiresAt: current.grokBuildExpiresAt })
    if (!session?.accessToken) throw new Error('Melde dich zuerst bei Grok Build an.')
    if (session.rotated) onSettingsChangeRef.current({ grokUsage: 'build', grokBuildAccessToken: session.accessToken, grokBuildRefreshToken: session.refreshToken ?? '', grokBuildExpiresAt: session.expiresAt ?? 0 })
    return { ...connection, apiKey: session.accessToken, grokUsage: 'build' }
  }, [])

  const documentContext = useCallback(async (source: AiAskPayload['source']): Promise<string> => {
    const read = contextRef.current
    if (!read) return ''
    try {
      let timer = 0
      const timeout = new Promise<string>((resolve) => { timer = window.setTimeout(() => resolve(''), CONTEXT_WAIT_MS) })
      const text = await Promise.race([Promise.resolve(read(source)), timeout])
      window.clearTimeout(timer)
      return typeof text === 'string' ? text : ''
    } catch {
      return ''
    }
  }, [])

  const run = useCallback((target: Selected, question = '') => {
    const id = ++requestRef.current
    setSelected(null)
    setCopied(false)
    setFollowUp('')
    setAsk({ ...target, question, status: 'loading', id })
    // Streams partial text and lets the user stop the request (desktop; the web build answers in one piece).
    const requestId = `ask-${Date.now().toString(36)}-${id}`
    activeRequestRef.current = requestId
    const unsubscribe = window.fanotes.onAiStream?.((event) => {
      if (event.requestId !== requestId) return
      if (event.kind === 'text') setAsk((current) => current && current.id === id ? { ...current, partial: event.text ?? '', waiting: undefined } : current)
      else if (event.status === 'loading' || event.status === 'retrying') setAsk((current) => current && current.id === id && !current.partial ? { ...current, waiting: event.status as 'loading' | 'retrying' } : current)
      else if (event.status === 'generating') setAsk((current) => current && current.id === id ? { ...current, waiting: undefined } : current)
    })
    void (async () => {
      try {
        if (!window.fanotes.aiAsk) throw new Error(uiText('Diese FaNotes-Version kann noch keine AI-Fragen stellen.', 'This FaNotes version cannot ask the AI yet.'))
        // The whole document goes along once per selection; a follow-up reuses it.
        let context = target.context
        if (context === undefined) {
          context = await documentContext(target.source)
          if (requestRef.current !== id) return
          setAsk((current) => current && current.id === id ? { ...current, context } : current)
        }
        const result = await window.fanotes.aiAsk({
          connection: await connectionForRequest(),
          source: target.source,
          title: titleRef.current,
          ...(target.text ? { text: target.text } : {}),
          ...(target.imageDataUrl ? { imageDataUrl: target.imageDataUrl } : {}),
          ...(question ? { question } : {}),
          requestId,
          ...(context ? { context } : {}),
        })
        if (requestRef.current === id) setAsk((current) => current && current.id === id ? { ...current, status: 'done', result, partial: undefined, waiting: undefined } : current)
      } catch (error) {
        const message = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, '') : uiText('Die AI-Anfrage ist fehlgeschlagen.', 'The AI request failed.')
        if (requestRef.current === id) setAsk((current) => current && current.id === id ? { ...current, status: 'error', error: message, waiting: undefined } : current)
      } finally {
        unsubscribe?.()
        if (activeRequestRef.current === requestId) activeRequestRef.current = ''
      }
    })()
  }, [connectionForRequest, documentContext])

  // Handwriting: the ink board renders the lassoed strokes and sends them here.
  useEffect(() => {
    const onInk = (event: Event) => {
      const detail = (event as CustomEvent<AiAskInkDetail>).detail
      if (!detail?.imageDataUrl) return
      run({ source: 'ink', imageDataUrl: detail.imageDataUrl, anchor: { left: detail.rect.left, top: detail.rect.top, bottom: detail.rect.bottom } })
    }
    window.addEventListener(AI_ASK_INK_EVENT, onInk)
    return () => window.removeEventListener(AI_ASK_INK_EVENT, onInk)
  }, [run])

  const stop = useCallback(() => {
    const requestId = activeRequestRef.current
    if (requestId) void window.fanotes.aiCancel?.(requestId)
  }, [])
  const close = useCallback(() => { requestRef.current += 1; stop(); setAsk(null) }, [stop])

  useEffect(() => {
    if (!ask) return undefined
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }
    const onPointerDown = (event: PointerEvent) => { if (!(event.target instanceof Element && event.target.closest('.ai-ask-popover, .ai-ask-trigger'))) close() }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('pointerdown', onPointerDown, true) }
  }, [ask, close])

  useLayoutEffect(() => {
    const height = popoverRef.current?.offsetHeight
    if (height && Math.abs(height - popoverHeight) > 2) setPopoverHeight(height)
  })

  const submitFollowUp = (event: FormEvent) => {
    event.preventDefault()
    const question = followUp.trim()
    if (!ask || !question) return
    run(ask, question)
  }

  const copyAnswer = async () => {
    if (!ask?.result) return
    try { await navigator.clipboard.writeText(ask.result.answer); setCopied(true) } catch { setCopied(false) }
  }

  // A finger's selection has the system's drag handles right below it, which would catch the tap: go above.
  const triggerPosition = selected ? (selected.touch ? placeAbove(selected.anchor, 190, 34) : placeBelow(selected.anchor, 190, 34)) : null
  const popoverPosition = ask ? placeBelow(ask.anchor, Math.min(POPOVER_WIDTH, window.innerWidth - 20), popoverHeight) : null

  return <>
    {selected && !ask && triggerPosition && (
      <button
        type="button"
        className="ai-ask-trigger"
        style={{ left: triggerPosition.left, top: triggerPosition.top }}
        // Keep the text selection: a normal mousedown would collapse it before the click.
        onPointerDown={(event) => {
          event.preventDefault()
          if (event.pointerType !== 'mouse') pressingTriggerRef.current = true
        }}
        onPointerUp={(event) => {
          if (event.pointerType === 'mouse' || !pressingTriggerRef.current) return
          pressingTriggerRef.current = false
          // A finger asks on lift: on touch the click can be swallowed or land after the selection collapsed.
          askedByTapRef.current = performance.now()
          run(selected)
        }}
        onPointerCancel={() => { pressingTriggerRef.current = false }}
        onPointerLeave={(event) => { if (event.pointerType !== 'mouse') pressingTriggerRef.current = false }}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (performance.now() - askedByTapRef.current < 800) return
          run(selected)
        }}
        title={uiText('Die Auswahl an deinen AI-Anbieter senden und kurz beantworten lassen', 'Send the selection to your AI provider for a short answer')}
      >
        <Sparkles size={14} /><span>{uiText('Mit AI beantworten', 'Answer with AI')}</span>
      </button>
    )}
    {ask && popoverPosition && (
      <section
        ref={popoverRef}
        className="ai-ask-popover"
        role="dialog"
        aria-label={uiText('AI-Antwort', 'AI answer')}
        style={{ left: popoverPosition.left, top: popoverPosition.top, width: Math.min(POPOVER_WIDTH, window.innerWidth - 20) }}
      >
        <header>
          <span className="ai-ask-icon"><Sparkles size={14} /></span>
          <div>
            <strong>{ask.question || uiText('AI-Antwort', 'AI answer')}</strong>
            <small>{ask.source === 'ink' ? uiText('Handschrift als Bild', 'Handwriting as a picture') : ask.source === 'pdf' ? uiText('PDF-Auswahl', 'PDF selection') : uiText('Notiz-Auswahl', 'Note selection')}{ask.result ? ` · ${ask.result.model}` : ''}</small>
          </div>
          <button type="button" className="ai-ask-icon-button" onClick={close} aria-label={uiText('Schließen', 'Close')} title={uiText('Schließen (Esc)', 'Close (Esc)')}><X size={15} /></button>
        </header>
        <div className="ai-ask-body" aria-live="polite">
          {ask.status === 'loading' && ask.partial && <MarkdownPreview content={ask.partial} className="ai-ask-answer" />}
          {ask.status === 'loading' && !ask.partial && <p className="ai-ask-loading"><LoaderCircle size={15} className="spin" /> {ask.waiting === 'loading' ? uiText('Das Modell wird geladen. Beim ersten Mal kann das dauern …', 'The model is loading. The first time can take a while …') : ask.waiting === 'retrying' ? uiText('Der Anbieter ist ausgelastet. Neuer Versuch …', 'The provider is busy. Trying again …') : uiText('Die AI denkt nach …', 'The AI is thinking …')}</p>}
          {ask.status === 'error' && <p className="ai-ask-error">{ask.error}</p>}
          {ask.status === 'done' && ask.result && <MarkdownPreview content={ask.result.answer} className="ai-ask-answer" />}
        </div>
        <footer>
          <form onSubmit={submitFollowUp}>
            <input value={followUp} onChange={(event) => setFollowUp(event.target.value)} placeholder={uiText('Nachfragen …', 'Ask a follow-up …')} aria-label={uiText('Eigene Frage zur Auswahl', 'Your own question about the selection')} maxLength={1000} disabled={ask.status === 'loading'} />
            {ask.status === 'loading'
              ? <button type="button" className="ai-ask-icon-button" onClick={stop} aria-label={uiText('Anfrage abbrechen', 'Stop the request')} title={uiText('Anfrage abbrechen', 'Stop the request')}><Square size={13} /></button>
              : <button type="submit" className="ai-ask-icon-button" disabled={!followUp.trim()} aria-label={uiText('Frage senden', 'Send question')} title={uiText('Frage senden', 'Send question')}><Send size={14} /></button>}
          </form>
          <button type="button" className="ai-ask-icon-button" disabled={ask.status !== 'done'} onClick={() => void copyAnswer()} aria-label={uiText('Antwort kopieren', 'Copy answer')} title={copied ? uiText('Kopiert', 'Copied') : uiText('Antwort kopieren', 'Copy answer')}><Copy size={14} /></button>
        </footer>
      </section>
    )}
  </>
}
