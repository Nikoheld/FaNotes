import {
  BookOpenCheck, Check, CircleAlert, CircleHelp, Copy, Expand, Highlighter, Languages, Layers, Link2, ListChecks, ListTree, LoaderCircle,
  MoreHorizontal, Pencil, Plus, RefreshCw, ScanText, Send, Settings2, Shrink, Smile, Sparkles, SpellCheck2, Trash2, WandSparkles, X, Lightbulb, Baby, TextQuote, DraftingCompass, ListOrdered, ChevronLeft, FileText, Square, TextCursorInput,
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AppSettings } from '../types'
import { uiText, getUiLanguage, uiFormat } from '../i18n'
import { AVOIDED_TOOLBARS, closeFloatingMenus, exclusiveMenuOpen, registerAiMenuOpener, visibleRects } from '../lib/aiMenuBridge'
import { AI_ACTIONS, FRONT_ACTIONS, GROUP_ORDER, GROUP_TITLES, actionById, effectiveKind, isAvailable, isFrontAction, optionLabel, type AiActionDef, type AiActionIcon, type AiSource } from '../lib/aiActions/actions'
import { customToDef, loadCustomActions, removeCustomAction, saveCustomActions, upsertCustomAction, type CustomAiAction } from '../lib/aiActions/custom'
import { applyHunks, changesFor, diffText, hunksOf, type DiffSegment, type TextChange } from '../lib/aiActions/diff'
import { answerInsertionPoint, endInsertionPoint, insertionBlock, interpretResult, prepareRun, spacedInsertion, type AnswerTurn, type Interpreted, type PreparedRun, type RunInput } from '../lib/aiActions/flow'
import { extractResult } from '../lib/aiActions/parse'
import { areaErrorText, isNoPictureError } from '../lib/aiActions/pictures'
import type { Box } from '../lib/areaCapture/geometry'
import { activeAiConnection, AI_PROVIDER_LABELS, fallbackAiConnections } from '../lib/aiProviderConnection'
import { useFloatingWindow } from '../lib/floatingWindow'
import { readableError, resolveConnection, startAiRun, type AiRunHandle, type AiRunStatus } from '../lib/aiActions/run'
import { AI_ASK_INK_EVENT, type AiAskInkDetail } from '../lib/aiAskInk'
import { buildPdfImportantPrompt, parsePdfImportantMarks, PDF_IMPORTANT_SYSTEM, type PdfImportantMark, type PdfPageText } from '../lib/pdfImportantMarks'
import { readPdfPageTexts } from '../lib/pdfPageText'
import { appendQuestionCard } from '../lib/flashcards'
import { AiFrontMenu, AiPicturePreview } from './AiFrontMenu'
import { AreaSelectOverlay, visiblePanes } from './AreaSelectOverlay'
import type { MarkdownEditorHandle } from './MarkdownEditor'
import { MarkdownPreview } from './MarkdownPreview'
import { keyOf } from '../lib/shortcutGuards'
import { constructionBoard } from '../lib/aiConstruct/bridge'
import { fitScale } from '../lib/aiConstruct/ink'
import { constructRetryPrompt } from '../lib/aiConstruct/prompt'
import { AiConstructionPreview } from './AiConstructionPreview'
import { windowTop } from '../lib/windowTop'

type Anchor = { left: number; top: number; bottom: number }
type Target = {
  source: AiSource
  scope: 'selection' | 'note'
  text: string
  /** Position of `text` inside `doc` (editor notes). */
  from: number
  to: number
  /** The whole document the positions refer to. */
  doc: string | null
  imageDataUrl?: string
  editable: boolean
  anchor: Anchor
  /** A selected area of the page: only its picture and the question are sent. */
  area?: {
    box: Box
    /** The area lies in the second pane of a split view; answers about it can only be copied. */
    split: boolean
    /** Text that could be read in the area without a picture. */
    text: string
    /** Position in the note text the area ends at, when it touches typed text. */
    noteOffset: number | null
    busy?: boolean
    error?: string
  }
  /** The recognised text of an area was sent instead of its picture, because the user chose so. */
  textOnly?: boolean
}

type Session = {
  id: number
  def: AiActionDef
  target: Target
  option?: string
  instruction: string
  /** `stopped`: the user cancelled; `no-picture`: the model cannot read pictures, the card offers what does work. */
  status: 'input' | 'running' | 'done' | 'error' | 'stopped' | 'no-picture'
  phase?: AiRunStatus
  raw: string
  prepared?: PreparedRun
  input?: RunInput
  result?: Interpreted
  pdfPages?: PdfPageText[]
  pdfMarks?: PdfImportantMark[]
  picked: Set<number>
  error?: string
  truncated?: boolean
  /** Answers: the finished exchanges before this one, and the follow-up question asked now. */
  thread?: AnswerTurn[]
  followUp?: string
  /** A provider chosen for this picture, and those that turned out not to read pictures. */
  via?: string
  noPicture?: string[]
  /** Set when a fallback provider answered (the provider shown quietly in the card). */
  answeredBy?: { provider: string; fallbackFrom: string }
  /** Number of the answer that was already inserted. */
  inserted?: number
  /** Construct: the change asked for after a result; the model's second try at an invalid plan; the ghost is on the page. */
  refine?: string
  fixing?: boolean
  placing?: boolean
  /** Construct: placed smaller than true size because it does not fit (1 = true size). */
  scale?: number
}

/** `front`: Ask, Explain, Give solution. `list`: every other action ("More"). */
type Menu = { anchor: Anchor; target: Target; mode: 'front' | 'list' }

/** `request.actionId` that starts the area selection instead of an action. */
export const SELECT_AREA_ACTION = 'select-area'

export type AiActionsRequest = { token: number; actionId?: string } | null

const ICONS: Record<AiActionIcon, ReactNode> = {
  spell: <SpellCheck2 size={15} />, sparkles: <WandSparkles size={15} />, shorter: <Shrink size={15} />, longer: <Expand size={15} />, tone: <Smile size={15} />,
  simple: <Baby size={15} />, translate: <Languages size={15} />, explain: <Lightbulb size={15} />, solution: <ListOrdered size={15} />, summary: <TextQuote size={15} />, question: <CircleHelp size={15} />,
  cards: <Layers size={15} />, quiz: <ListChecks size={15} />, structure: <ListTree size={15} />, links: <Link2 size={15} />, highlight: <Highlighter size={15} />,
  transcribe: <ScanText size={15} />, construct: <DraftingCompass size={15} />, custom: <Sparkles size={15} />,
}

/** Width of the selection pill: the mark, three actions and "More". */
const PILL_WIDTH = 154
const IGNORE = '.ai-actions-card, .ai-actions-pill, .ai-actions-menu, input, textarea, select, [contenteditable="true"]:not(.cm-content), .modal-backdrop, [role="dialog"]'
const AUTO_INSERT_KEY = 'fanotes.ai.autoInsert.v1'
const MIN_TEXT = 2

const english = () => getUiLanguage() === 'en'
/** The user has to type something first: a question, or a construction task when there is no selected task to use. */
const needsTyping = (def: AiActionDef, target: Target, instruction: string | undefined) => !instruction?.trim()
  && (Boolean(def.needsInput) || (def.kind === 'construct' && target.scope !== 'selection' && target.source !== 'ink'))
const hasDrawingBoard = () => constructionBoard() !== null
const label = (pair: readonly [string, string]) => pair[english() ? 1 : 0]

const sourceOf = (node: Node | null): 'note' | 'pdf' | null => {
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

const place = (anchor: Anchor, width: number, height: number) => {
  const margin = 10
  const left = Math.max(margin, Math.min(window.innerWidth - width - margin, anchor.left))
  const below = anchor.bottom + 8
  const top = below + height + margin <= window.innerHeight ? below : anchor.top - height - 8
  // The anchor can be scrolled out of view (a long note); the box must still open inside the window.
  return { left, top: Math.max(margin + windowTop(), Math.min(window.innerHeight - height - margin, top)) }
}

const overlapsAny = (box: { left: number; top: number; width: number; height: number }, rects: DOMRect[]) => rects.some((rect) => box.left < rect.right && rect.left < box.left + box.width && box.top < rect.bottom && rect.top < box.top + box.height)

/** Like `place`, but flips between below and above the anchor so the box never covers an open toolbar. Null: no free spot. */
const placeClear = (anchor: Anchor, width: number, height: number): { left: number; top: number } | null => {
  const avoid = visibleRects(AVOIDED_TOOLBARS)
  const first = place(anchor, width, height)
  if (!avoid.length || !overlapsAny({ ...first, width, height }, avoid)) return first
  const margin = 10
  const left = first.left
  for (const top of [anchor.top - height - 8, anchor.bottom + 8]) {
    if (top < margin + windowTop() || top + height + margin > window.innerHeight) continue
    if (!overlapsAny({ left, top, width, height }, avoid)) return { left, top }
  }
  return null
}

/** One editor transaction from "before" to "after": the unchanged head and tail stay out of the change. */
export const docChange = (before: string, after: string): TextChange[] => {
  if (before === after) return []
  let head = 0
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1
  let tail = 0
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1
  return [{ from: head, to: before.length - tail, insert: after.slice(head, after.length - tail) }]
}

const readAutoInsert = () => { try { return localStorage.getItem(AUTO_INSERT_KEY) === '1' } catch { return false } }

const errorText = (reason: string): string => ({
  empty: uiText('Die AI hat nichts zurückgegeben.', 'The AI returned nothing.'),
  protected: uiText('Das Ergebnis hätte Handschrift oder Notiz-Markierungen verändert und wurde verworfen. Nichts wurde geändert.', 'The result would have changed handwriting or note markers and was discarded. Nothing was changed.'),
  fence: uiText('Das Ergebnis hat einen Codeblock zerbrochen und wurde verworfen. Versuch es noch einmal.', 'The result broke a code block and was discarded. Try again.'),
  math: uiText('Das Ergebnis hat eine Formel zerbrochen und wurde verworfen. Versuch es noch einmal.', 'The result broke a formula and was discarded. Try again.'),
  format: uiText('Die Antwort hatte nicht das erwartete Format. Versuch es noch einmal oder wähle ein anderes Modell.', 'The answer was not in the expected format. Try again or choose another model.'),
  'content-lost': uiText('Das Ergebnis hat Inhalt weggelassen und wurde verworfen. Nichts wurde geändert.', 'The result left out content and was discarded. Nothing was changed.'),
  'too-long': uiText('Der Text ist für eine Aktion zu lang. Markiere einen kürzeren Abschnitt und versuche es erneut.', 'The text is too long for one action. Select a shorter section and try again.'),
  'empty-input': uiText('Wähle Text aus oder öffne eine Notiz mit Inhalt.', 'Select some text or open a note with content.'),
  plan: uiText('Die AI hat keinen gültigen Konstruktionsplan geliefert. Versuch es noch einmal oder formuliere die Aufgabe genauer.', 'The AI did not deliver a valid construction plan. Try again or state the task more precisely.'),
}[reason] ?? uiText('Die AI-Anfrage ist fehlgeschlagen.', 'The AI request failed.'))

export function AiActions({
  settings, connected, title, notePath, isPdf, pdfPath, readOnly, request, getEditor, getDocumentContext, getVaultNotes, transformNote, insertTextBox, textBoxesReadOnly, onSettingsChange, onOpenProvider, onApplyPdfMarks, toast,
}: {
  settings: AppSettings
  connected: boolean
  title: string
  notePath: string | null
  isPdf: boolean
  pdfPath: string | null
  readOnly: boolean
  request: AiActionsRequest
  getEditor: () => MarkdownEditorHandle | null
  getVaultNotes: () => Array<{ title: string; relativePath: string }>
  /** The whole note or PDF text, for answers about a selection. */
  getDocumentContext?: (source: 'pdf' | 'note' | 'ink') => Promise<string>
  /** Changes the open note without the editor (handwriting selections). Returns an undo function, or null when it could not. */
  transformNote: (change: (doc: string) => string) => (() => void) | null
  /** Puts a text box with an answer below a place of the open page. Returns an undo function, or null when it could not. */
  insertTextBox: (text: string, below: Box) => (() => void) | null
  /** The open note is shared with this user for reading only. */
  textBoxesReadOnly: boolean
  onSettingsChange: (changes: Partial<AppSettings>) => void
  onOpenProvider: () => void
  onApplyPdfMarks: (marks: PdfImportantMark[]) => void
  toast: (message: string, kind?: 'success' | 'error' | 'info', action?: { label: string; run: () => void }) => void
}) {
  const [menu, setMenu] = useState<Menu | null>(null)
  const [pill, setPill] = useState<{ anchor: Anchor; source: 'note' | 'pdf' } | null>(null)
  const [, setLayoutTick] = useState(0)
  const [session, setSession] = useState<Session | null>(null)
  const [customActions, setCustomActions] = useState<CustomAiAction[]>(() => loadCustomActions())
  const [autoInsert, setAutoInsert] = useState(readAutoInsert)
  const [cardHeight, setCardHeight] = useState(220)
  const idRef = useRef(0)
  const sessionRef = useRef<Session | null>(null)
  const handleRef = useRef<AiRunHandle | null>(null)
  const cardRef = useRef<HTMLElement>(null)
  const frameRef = useRef(0)
  /** The sheets an area can be drawn on while the selection layer is open, and the number of the picture being made. */
  const [panes, setPanes] = useState<ReturnType<typeof visiblePanes> | null>(null)
  const captureRef = useRef(0)
  /** The provider of the request on its way. */
  const providerRef = useRef('')
  const rawRef = useRef('')
  sessionRef.current = session
  const settingsRef = useRef(settings); settingsRef.current = settings
  const propsRef = useRef({ getEditor, getDocumentContext, getVaultNotes, transformNote, insertTextBox, textBoxesReadOnly, isPdf, pdfPath, readOnly, title, notePath, onSettingsChange, onApplyPdfMarks, toast, connected })
  propsRef.current = { getEditor, getDocumentContext, getVaultNotes, transformNote, insertTextBox, textBoxesReadOnly, isPdf, pdfPath, readOnly, title, notePath, onSettingsChange, onApplyPdfMarks, toast, connected }

  const customDefs = useMemo(() => customActions.map(customToDef), [customActions])
  const allDefs = useMemo(() => [...AI_ACTIONS, ...customDefs], [customDefs])

  // ---- what the action works on -------------------------------------------

  const captureTarget = useCallback((hint?: Anchor, domSource?: 'note' | 'pdf'): Target | null => {
    const props = propsRef.current
    const fallback: Anchor = (() => {
      const host = document.querySelector('.cm-editor, .pdf-note-text-layer, .textLayer, .markdown-preview')?.getBoundingClientRect()
      if (!host) return { left: 80, top: 120, bottom: 140 }
      // A note's editor grows with its text and the paper scrolls: use the top of its visible part.
      const top = Math.max(host.top, 40)
      return { left: host.left + 48, top: top + 64, bottom: top + 84 }
    })()
    const selection = window.getSelection()
    const domRange = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : null
    const domAnchor = domRange ? anchorOfRange(domRange) : null
    const anchor = hint ?? domAnchor ?? fallback
    const squeeze = (value: string) => value.replace(/[ \t]+/gu, ' ').trim()
    if (props.isPdf || domSource === 'pdf') {
      const text = domRange && sourceOf(selection?.anchorNode ?? null) === 'pdf' ? squeeze(selection?.toString() ?? '') : ''
      return { source: 'pdf', scope: text ? 'selection' : 'note', text, from: 0, to: 0, doc: null, editable: false, anchor }
    }
    const editor = props.getEditor()
    if (editor) {
      editor.flushChanges()
      const doc = editor.getText()
      if (doc !== null) {
        const sel = editor.getSelection()
        const editable = !props.readOnly
        if (sel && sel.to > sel.from && sel.text.trim()) return { source: 'note', scope: 'selection', text: sel.text, from: sel.from, to: sel.to, doc, editable, anchor }
        return { source: 'note', scope: 'note', text: doc, from: 0, to: doc.length, doc, editable, anchor }
      }
    }
    // Rendered view: only a read-only selection is available.
    const text = domRange ? squeeze(selection?.toString() ?? '') : ''
    return text ? { source: 'note', scope: 'selection', text, from: 0, to: 0, doc: null, editable: false, anchor } : null
  }, [])

  // ---- selection pill -----------------------------------------------------

  useEffect(() => {
    if (!connected) { setPill(null); return undefined }
    let frame = 0
    const read = () => {
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || !selection.rangeCount) { setPill(null); return }
      const source = sourceOf(selection.anchorNode)
      if (!source || sourceOf(selection.focusNode) !== source) { setPill(null); return }
      const anchor = anchorOfRange(selection.getRangeAt(0))
      if (!anchor || selection.toString().trim().length < MIN_TEXT) { setPill(null); return }
      // Another menu answers for this word (spelling suggestions, the page menu, a popover): never stack the pill on it.
      if (exclusiveMenuOpen()) { setPill(null); return }
      setPill({ anchor, source })
    }
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(read) }
    const onPointerUp = (event: PointerEvent) => { if (event.button === 0 && !(event.target instanceof Element && event.target.closest('.ai-actions-pill, .ai-actions-card, .ai-actions-menu'))) window.setTimeout(schedule, 0) }
    // A right-click opens a menu of its own: the pill steps aside for it.
    const onContextMenuHide = () => setPill(null)
    const onKeyUp = (event: KeyboardEvent) => { if (event.shiftKey || event.key === 'Shift' || (keyOf(event).toLowerCase() === 'a' && (event.ctrlKey || event.metaKey))) schedule() }
    const onSelectionChange = () => { const selection = window.getSelection(); if (!selection || selection.isCollapsed) setPill(null) }
    const hide = () => setPill(null)
    document.addEventListener('pointerup', onPointerUp, true)
    document.addEventListener('keyup', onKeyUp, true)
    document.addEventListener('contextmenu', onContextMenuHide, true)
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('contextmenu', onContextMenuHide, true)
      document.removeEventListener('pointerup', onPointerUp, true)
      document.removeEventListener('keyup', onKeyUp, true)
      document.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [connected])

  // While the pill is shown, a menu that opens after it (the spelling list answers asynchronously) hides it and a toolbar
  // that appears moves it. Nothing is observed while no pill is shown, so typing costs nothing.
  const pillAnchor = pill?.anchor ?? null
  useEffect(() => {
    if (!pillAnchor) return undefined
    let last = JSON.stringify(placeClear(pillAnchor, PILL_WIDTH, 34))
    let frame = 0
    const observer = new MutationObserver(() => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (exclusiveMenuOpen()) { setPill(null); return }
        const next = JSON.stringify(placeClear(pillAnchor, PILL_WIDTH, 34))
        if (next !== last) { last = next; setLayoutTick((value) => value + 1) }
      })
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => { cancelAnimationFrame(frame); observer.disconnect() }
  }, [pillAnchor])

  // ---- context menu in the editor -----------------------------------------

  useEffect(() => {
    if (!connected) return undefined
    const onContextMenu = (event: MouseEvent) => {
      // Another menu already answered (the editor's touch selection bar): never stack a second one.
      if (event.defaultPrevented || !(event.target instanceof Element) || event.target.closest(IGNORE) || !event.target.closest('.cm-editor, .markdown-preview, .pdf-note-text-layer, .textLayer')) return
      const domSource = event.target.closest('.pdf-note-text-layer, .textLayer') ? 'pdf' : 'note'
      const anchor = { left: event.clientX, top: event.clientY, bottom: event.clientY }
      const target = captureTarget(anchor, domSource)
      if (!target) return
      event.preventDefault()
      setPill(null)
      setMenu({ anchor, target, mode: 'front' })
    }
    document.addEventListener('contextmenu', onContextMenu)
    return () => document.removeEventListener('contextmenu', onContextMenu)
  }, [connected, captureTarget])

  // The menus that answer a right-click (spelling suggestions, the page menu) hand over to the AI list at their own spot.
  useEffect(() => {
    if (!connected) return undefined
    return registerAiMenuOpener((anchor, domSource) => {
      const target = captureTarget(anchor, domSource)
      if (!target) return false
      setPill(null)
      setMenu({ anchor, target, mode: 'front' })
      return true
    })
  }, [connected, captureTarget])

  // ---- run -----------------------------------------------------------------

  const cancelRun = useCallback(() => {
    idRef.current += 1
    cancelAnimationFrame(frameRef.current)
    handleRef.current?.cancel()
    handleRef.current = null
  }, [])

  const closeAll = useCallback(() => { cancelRun(); captureRef.current += 1; setSession(null); setMenu(null); setPill(null); setPanes(null) }, [cancelRun])
  useEffect(() => cancelRun, [cancelRun])
  // A different note: nothing from the old one may be applied to it.
  useEffect(() => { closeAll() }, [notePath, closeAll])

  const patch = useCallback((id: number, change: Partial<Session> | ((current: Session) => Partial<Session>)) => {
    setSession((current) => current && current.id === id ? { ...current, ...(typeof change === 'function' ? change(current) : change) } : current)
  }, [])

  const execute = useCallback(async (id: number, base: Session, extra: { previous?: string } = {}) => {
    const props = propsRef.current
    const { def, target } = base
    const fail = (message: string) => patch(id, { status: 'error', error: message })
    try {
      let text = target.text
      let pdfPages: PdfPageText[] | undefined
      const pdfMarking = target.source === 'pdf' && def.id === 'important'
      if (target.source === 'pdf' && (pdfMarking || !text)) {
        if (!props.pdfPath) throw new Error(errorText('empty-input'))
        const extracted = await readPdfPageTexts(props.pdfPath)
        if (id !== idRef.current) return
        pdfPages = extracted.pages
        if (!pdfPages.length) throw new Error(uiText('Dieses PDF enthält keinen auswählbaren Text.', 'This PDF has no selectable text.'))
        if (!text) text = pdfPages.map((page) => page.text).join('\n\n')
        patch(id, { pdfPages })
      }
      const doc = target.doc
      const input: RunInput = {
        def, source: target.source, editable: target.editable, scope: target.scope, text, title: props.title,
        option: base.option, instruction: base.instruction.trim() || undefined, previous: extra.previous, refine: base.refine,
        hasImage: Boolean(target.imageDataUrl), area: Boolean(target.area && target.imageDataUrl),
        thread: base.thread, followUp: base.followUp,
        labels: { answer: uiText('Antwort', 'Answer'), quiz: uiText('Quiz', 'Quiz') },
        ...(target.scope === 'selection' && doc ? { before: doc.slice(Math.max(0, target.from - 500), target.from), after: doc.slice(target.to, target.to + 500) } : {}),
        ...(target.scope === 'selection' && !target.area && props.getDocumentContext ? { context: await props.getDocumentContext(target.source) } : {}),
        ...(def.id === 'links' ? { vaultNotes: props.getVaultNotes() } : {}),
      }
      const prepared: PreparedRun = pdfMarking && pdfPages
        ? { system: PDF_IMPORTANT_SYSTEM, prompt: buildPdfImportantPrompt(pdfPages), temperature: 0.1, maxTokens: 3_000, spans: [], kind: 'marks' }
        : prepareRun(input)
      if (prepared.error) throw new Error(errorText(prepared.error === 'empty' ? 'empty-input' : prepared.error))
      patch(id, { status: 'running', raw: '', phase: undefined, prepared, input, result: undefined, error: undefined })
      rawRef.current = ''
      const main = await resolveConnection(settingsRef.current, props.onSettingsChange)
      if (id !== idRef.current) return
      // A provider picked for this picture gets it alone; otherwise the usual order applies.
      const chosen = base.via ? fallbackAiConnections(settingsRef.current, main).find((entry) => entry.provider === base.via) : undefined
      const connection = chosen ?? main
      const fallbacks = chosen ? [] : fallbackAiConnections(settingsRef.current, connection)
      providerRef.current = connection.provider
      const handle = startAiRun({ connection, fallbacks, system: prepared.system, prompt: prepared.prompt, imageDataUrl: target.imageDataUrl, maxTokens: prepared.maxTokens, temperature: prepared.temperature }, (streamed) => {
        rawRef.current = streamed
        if (!frameRef.current) frameRef.current = window.setTimeout(() => { frameRef.current = 0; if (id === idRef.current) patch(id, { raw: rawRef.current, phase: 'generating' }) }, 90)
      }, (phase) => { if (id === idRef.current) patch(id, { phase }) })
      handleRef.current = handle
      const result = await handle.done
      if (id !== idRef.current) return
      window.clearTimeout(frameRef.current); frameRef.current = 0
      let interpreted: Interpreted
      if (pdfMarking && pdfPages) {
        const marks = parsePdfImportantMarks(result.text, pdfPages)
        patch(id, { status: 'done', raw: result.text, pdfMarks: marks, picked: new Set(marks.map((_m, index) => index)), result: marks.length ? { kind: 'marks', marks: [] } : { kind: 'error', reason: 'format' }, truncated: result.truncated, answeredBy: result.fallbackFrom ? { provider: result.provider, fallbackFrom: result.fallbackFrom } : undefined })
        return
      }
      interpreted = interpretResult(input, prepared, result.text)
      let finalText = result.text
      if (interpreted.kind === 'error' && interpreted.reason === 'plan') {
        // One more try: the model sees its plan and what was wrong with it.
        patch(id, { fixing: true, raw: '', phase: undefined })
        rawRef.current = ''
        const again = startAiRun({ connection, fallbacks, system: prepared.system, prompt: constructRetryPrompt(prepared.prompt, result.text, interpreted.detail ?? ''), imageDataUrl: target.imageDataUrl, maxTokens: prepared.maxTokens, temperature: prepared.temperature }, (streamed) => {
          rawRef.current = streamed
          if (!frameRef.current) frameRef.current = window.setTimeout(() => { frameRef.current = 0; if (id === idRef.current) patch(id, { raw: rawRef.current, phase: 'generating' }) }, 90)
        }, (phase) => { if (id === idRef.current) patch(id, { phase }) })
        handleRef.current = again
        const second = await again.done
        if (id !== idRef.current) return
        window.clearTimeout(frameRef.current); frameRef.current = 0
        finalText = second.text
        interpreted = interpretResult(input, prepared, second.text)
      }
      if (interpreted.kind === 'error' && interpreted.reason === 'plan') { patch(id, { status: 'error', raw: finalText, fixing: false, error: `${errorText('plan')} (${interpreted.detail ?? ''})` }); return }
      if (interpreted.kind === 'construct') {
        const room = constructionBoard()?.room()
        patch(id, { status: 'done', raw: finalText, result: interpreted, fixing: false, picked: new Set(), scale: room ? fitScale(interpreted.drawing, room) : 1, truncated: result.truncated, answeredBy: result.fallbackFrom ? { provider: result.provider, fallbackFrom: result.fallbackFrom } : undefined })
        return
      }
      if (result.truncated && interpreted.kind === 'edit') interpreted = { kind: 'error', reason: 'format' }
      const picked = new Set<number>(
        interpreted.kind === 'edit' ? hunksOf(interpreted.segments).map((hunk) => hunk.id)
          : interpreted.kind === 'cards' ? interpreted.cards.map((_c, index) => index)
            : interpreted.kind === 'marks' ? interpreted.marks.map((_m, index) => index) : [],
      )
      const answeredBy = result.fallbackFrom ? { provider: result.provider, fallbackFrom: result.fallbackFrom } : undefined
      if (interpreted.kind === 'error') { patch(id, { status: 'error', raw: result.text, error: errorText(interpreted.reason) }); return }
      patch(id, { status: 'done', raw: result.text, result: interpreted, picked, truncated: result.truncated, answeredBy })
      if (interpreted.kind === 'insert' && readAutoInsert() && target.editable) window.setTimeout(() => applyRef.current?.(id), 0)
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      if (id !== idRef.current) return
      const message = readableError(error)
      if (target.imageDataUrl && isNoPictureError(message)) {
        patch(id, (current) => ({ status: 'no-picture', via: undefined, noPicture: [...new Set([...(current.noPicture ?? []), providerRef.current])] }))
        return
      }
      fail(message)
    }
  }, [patch])

  const applyRef = useRef<((id: number) => void) | null>(null)

  const begin = useCallback((def: AiActionDef, target: Target, options: { option?: string; instruction?: string } = {}) => {
    cancelRun()
    setMenu(null); setPill(null)
    const id = ++idRef.current
    const needsOption = Boolean(def.option) && options.option === undefined
    const needsText = needsTyping(def, target, options.instruction)
    const base: Session = { id, def, target, option: options.option ?? def.option?.fallback, instruction: options.instruction ?? '', status: 'input', raw: '', picked: new Set() }
    setSession(base)
    if (needsOption || needsText) return
    void execute(id, base)
  }, [cancelRun, execute])

  /** Runs the same request again; `changes` may pick another provider, or the text of the area instead of its picture. */
  const rerun = (changes: Partial<Session> = {}) => {
    if (!session) return
    cancelRun()
    const id = ++idRef.current
    const base: Session = { ...session, ...changes, id, status: 'running', raw: '', error: undefined, result: undefined, placing: false }
    setSession(base)
    void execute(id, base)
  }

  /** Stops a running request. The card stays with the question, so it can be tried again. */
  const stop = useCallback(() => {
    const current = sessionRef.current
    if (!current || current.status !== 'running') return
    cancelRun()
    const id = ++idRef.current
    setSession({ ...current, id, status: 'stopped', raw: '', phase: undefined, fixing: false })
  }, [cancelRun])

  const retry = (refine = '') => {
    if (!session) return
    if (session.def.kind === 'answer') {
      // A follow-up continues the conversation; the first question and every answer stay.
      const answer = session.result?.kind === 'answer' ? session.result.markdown : ''
      rerun(refine && answer ? { thread: [...(session.thread ?? []), { question: session.followUp ?? session.instruction, answer }], followUp: refine } : {})
      return
    }
    cancelRun()
    const id = ++idRef.current
    const construct = session.def.kind === 'construct'
    const base: Session = { ...session, id, instruction: construct ? session.instruction : refine || session.instruction, refine: construct ? refine || undefined : session.refine, status: 'running', error: undefined, placing: false }
    setSession(base)
    void execute(id, base, refine ? { previous: session.raw } : {})
  }

  // ---- apply -------------------------------------------------------------

  const applyDocTransform = (change: (doc: string) => string, expectedDoc: string | null, summary: string, explicit?: TextChange[]) => {
    const props = propsRef.current
    const editor = props.getEditor()
    if (editor && expectedDoc !== null) {
      editor.flushChanges()
      const current = editor.getText()
      if (current !== expectedDoc) { props.toast(uiText('Die Notiz hat sich geändert. Führe die Aktion noch einmal aus.', 'The note changed. Run the action again.'), 'error'); return false }
      const next = change(expectedDoc)
      // One transaction, so one undo step reverts the whole action.
      if (!editor.applyChanges(explicit ?? docChange(expectedDoc, next), expectedDoc)) { props.toast(uiText('Die Änderung konnte nicht übernommen werden.', 'The change could not be applied.'), 'error'); return false }
      props.toast(summary, 'success', { label: uiText('Rückgängig', 'Undo'), run: () => {
        const live = propsRef.current.getEditor()
        if (live && live.getText() === next && live.undo()) return
        propsRef.current.toast(uiText('Die Notiz wurde seitdem geändert. Mit Strg+Z gehst du Schritt für Schritt zurück.', 'The note changed since. Use Ctrl+Z to step back.'), 'info')
      } })
      return true
    }
    const undo = props.transformNote(change)
    if (!undo) { props.toast(uiText('Die Änderung konnte nicht übernommen werden.', 'The change could not be applied.'), 'error'); return false }
    props.toast(summary, 'success', { label: uiText('Rückgängig', 'Undo'), run: undo })
    return true
  }

  const apply = useCallback((id: number) => {
    const current = sessionRef.current
    if (!current || current.id !== id || current.status !== 'done' || !current.result) return
    const { result, target, def, picked } = current
    let ok = false
    /** A text box below the place the answer is about, for pages without a line of text to go below. */
    const insertBox = (text: string) => {
      const box = target.area?.box ?? { left: target.anchor.left, top: target.anchor.top, width: 1, height: Math.max(1, target.anchor.bottom - target.anchor.top) }
      const undo = propsRef.current.insertTextBox(text, box)
      if (!undo) {
        if (propsRef.current.textBoxesReadOnly) propsRef.current.toast(uiText('Diese geteilte Notiz kannst du nur lesen.', 'You can only read this shared note.'), 'info')
        else propsRef.current.toast(uiText('Die Antwort passt nicht in ein Textfeld auf dieser Seite. Kopiere sie stattdessen.', 'The answer does not fit into a text box on this page. Copy it instead.'), 'error')
        return false
      }
      propsRef.current.toast(uiText('Als Textfeld eingefügt.', 'Inserted as a text box.'), 'success', { label: uiText('Rückgängig', 'Undo'), run: undo })
      return true
    }
    if (result.kind === 'answer') {
      const doc = target.doc
      const at = target.area ? target.area.noteOffset : target.source === 'note' ? target.to : null
      if (doc !== null && at !== null) {
        ok = applyDocTransform((live) => {
          const point = target.scope === 'selection' && live === doc ? answerInsertionPoint(live, at) : endInsertionPoint(live)
          return `${live.slice(0, point)}${spacedInsertion(live, point, result.markdown)}${live.slice(point)}`
        }, doc, uiText('Eingefügt.', 'Inserted.'))
      } else ok = insertBox(result.markdown)
      // The card stays: the user may still want to ask a follow-up.
      if (ok) setSession((live) => live && live.id === id ? { ...live, inserted: (live.thread?.length ?? 0) + 1 } : live)
      return
    }
    if (result.kind === 'construct') {
      const board = constructionBoard()
      if (!board) { propsRef.current.toast(uiText('Öffne eine Seite mit Stiftebene, um die Konstruktion einzufügen.', 'Open a page with an ink layer to insert the construction.'), 'error'); return }
      // The card steps aside while the ghost follows the pointer; Esc brings it back.
      patch(id, { placing: true })
      void board.place(result.drawing, { scale: current.scale ?? 1 }).then((placed) => {
        if (sessionRef.current?.id !== id) return
        if (!placed.placed) { patch(id, { placing: false }); return }
        cancelRun(); setSession(null)
        propsRef.current.toast(uiText('Konstruktion eingefügt.', 'Construction inserted.'), 'success', { label: uiText('Rückgängig', 'Undo'), run: () => {
          if (!placed.undo()) propsRef.current.toast(uiText('Die Seite wurde seitdem geändert. Mit Strg+Z gehst du Schritt für Schritt zurück.', 'The page changed since. Use Ctrl+Z to step back.'), 'info')
        } })
      })
      return
    }
    if (result.kind === 'edit') {
      if (!picked.size) return
      const changes = changesFor(result.segments, picked, target.from)
      ok = applyDocTransform((live) => applyChangesToDoc(live, changes), target.doc ?? '',
        (picked.size === 1 ? uiText('1 Änderung übernommen.', '1 change applied.') : uiFormat('{p1} Änderungen übernommen.', '{p1} changes applied.', { p1: picked.size })), changes)
    } else if (result.kind === 'insert') {
      const block = insertionBlock(def, result.markdown, { summary: uiText('Zusammenfassung', 'Summary') })
      const doc = target.source === 'ink' ? null : target.doc
      if (propsRef.current.isPdf && target.source === 'ink') ok = insertBox(result.markdown)
      else ok = applyDocTransform((live) => {
        const at = target.scope === 'selection' && doc !== null && live === doc ? target.to : endInsertionPoint(live)
        return `${live.slice(0, at)}${spacedInsertion(live, at, block)}${live.slice(at)}`
      }, doc, uiText('Eingefügt.', 'Inserted.'))
    } else if (result.kind === 'cards') {
      const chosen = result.cards.filter((_card, index) => picked.has(index))
      if (!chosen.length) return
      ok = applyDocTransform((live) => chosen.reduce((text, card) => appendQuestionCard(text, card.front, card.back), live), target.doc,
        (chosen.length === 1 ? uiText('1 Karteikarte angelegt.', '1 flashcard added.') : uiFormat('{p1} Karteikarten angelegt.', '{p1} flashcards added.', { p1: chosen.length })))
    } else if (result.kind === 'marks') {
      if (current.pdfMarks) {
        const chosen = current.pdfMarks.filter((_mark, index) => picked.has(index))
        if (!chosen.length) return
        propsRef.current.onApplyPdfMarks(chosen)
        ok = true
      } else {
        const chosen = result.marks.filter((_mark, index) => picked.has(index))
        if (!chosen.length) return
        const changes: TextChange[] = chosen.flatMap((mark) => [{ from: target.from + mark.from, to: target.from + mark.from, insert: '<mark>' }, { from: target.from + mark.to, to: target.from + mark.to, insert: '</mark>' }])
        ok = applyDocTransform((live) => applyChangesToDoc(live, changes), target.doc, uiFormat('{p1} Stellen markiert.', '{p1} passages highlighted.', { p1: chosen.length }), changes)
      }
    }
    if (ok) { cancelRun(); setSession(null) }
  }, [cancelRun])
  applyRef.current = apply

  // ---- select an area --------------------------------------------------------

  const selectArea = useCallback(() => {
    closeAll()
    const found = visiblePanes()
    if (!found.length) { propsRef.current.toast(uiText('Öffne zuerst eine Notiz.', 'Open a note first.'), 'info'); return }
    setPanes(found)
  }, [closeAll])

  /** The rectangle is drawn: its picture is made on this device and shown. Nothing is sent before an action is pressed. */
  const areaSelected = useCallback((pane: HTMLElement, box: Box) => {
    setPanes(null)
    const props = propsRef.current
    const split = pane.closest('.is-split-pane') !== null
    const anchor: Anchor = { left: box.left, top: box.top, bottom: box.top + box.height }
    const editor = split || props.isPdf ? null : props.getEditor()
    editor?.flushChanges()
    const doc = editor?.getText() ?? null
    const target: Target = {
      source: 'ink', scope: 'selection', text: '', from: 0, to: 0, doc, editable: !props.readOnly && !split, anchor,
      area: { box, split, text: '', noteOffset: doc === null || !editor ? null : typedOffsetIn(pane, box, editor), busy: true },
    }
    setMenu({ anchor, target, mode: 'front' })
    const token = ++captureRef.current
    const finish = (change: Partial<Target>, area: Partial<NonNullable<Target['area']>>) => {
      if (token !== captureRef.current) return
      setMenu((current) => current?.target.area?.box === box ? { ...current, target: { ...current.target, ...change, area: { ...current.target.area!, busy: false, ...area } } } : current)
    }
    void import('../lib/areaCapture/capture')
      .then(({ captureArea }) => captureArea(pane, box))
      .then((picture) => finish({ imageDataUrl: picture.dataUrl }, { text: picture.text }), (error: unknown) => finish({}, { error: areaErrorText(error) }))
  }, [])

  // ---- opening from the palette / shortcut ---------------------------------

  const lastRequest = useRef(0)
  useEffect(() => {
    if (!request || request.token === lastRequest.current) return
    lastRequest.current = request.token
    if (!propsRef.current.connected) { onOpenProvider(); return }
    if (request.actionId === SELECT_AREA_ACTION) { selectArea(); return }
    const target = captureTarget()
    if (!target) { propsRef.current.toast(errorText('empty-input'), 'info'); return }
    const def = request.actionId ? allDefs.find((entry) => entry.id === request.actionId) : undefined
    const context = { source: target.source, editable: target.editable, hasText: true, drawing: hasDrawingBoard() }
    if (def) {
      if (!isAvailable(def, context)) { propsRef.current.toast(uiText('Diese Aktion passt nicht zu dieser Auswahl.', 'This action does not fit this selection.'), 'info'); return }
      begin(def, target)
    } else { setPill(null); setMenu({ anchor: target.anchor, target, mode: 'front' }) }
  }, [request, captureTarget, begin, allDefs, onOpenProvider, selectArea])

  // ---- handwriting selection ------------------------------------------------

  useEffect(() => {
    const onInk = (event: Event) => {
      const detail = (event as CustomEvent<AiAskInkDetail>).detail
      if (!detail?.imageDataUrl || !propsRef.current.connected) return
      const anchor = { left: detail.rect.left, top: detail.rect.top, bottom: detail.rect.bottom }
      const target: Target = { source: 'ink', scope: 'selection', text: '', from: 0, to: 0, doc: null, imageDataUrl: detail.imageDataUrl, editable: !propsRef.current.readOnly, anchor }
      setPill(null)
      setMenu({ anchor, target, mode: 'front' })
    }
    window.addEventListener(AI_ASK_INK_EVENT, onInk)
    return () => window.removeEventListener(AI_ASK_INK_EVENT, onInk)
  }, [])

  // ---- closing ---------------------------------------------------------------

  const open = Boolean(session || menu)
  // Opening the AI list closes the spelling menu and the page menu: one menu near the caret.
  useEffect(() => { if (menu) closeFloatingMenus() }, [menu])
  useEffect(() => {
    if (!open) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || sessionRef.current?.placing) return
      event.stopPropagation()
      // The first Escape stops a running request and keeps the question; the next one closes the card.
      if (sessionRef.current?.status === 'running') stop()
      else closeAll()
    }
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('.ai-actions-card, .ai-actions-menu, .ai-actions-pill')) return
      if (session && session.status !== 'input') return
      // A question that is being typed is not thrown away by a click beside the panel.
      if ([...document.querySelectorAll<HTMLInputElement>('.ai-front-ask input, .ai-actions-input input')].some((input) => input.value.trim())) return
      closeAll()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('pointerdown', onPointerDown, true) }
  }, [open, closeAll, stop, session, session?.status])

  useLayoutEffect(() => {
    const height = cardRef.current?.offsetHeight
    if (height && Math.abs(height - cardHeight) > 2) setCardHeight(height)
  })

  // ---- custom actions -------------------------------------------------------

  const [editing, setEditing] = useState<{ id?: string; title: string; prompt: string; kind: CustomAiAction['kind'] } | null>(null)
  const persistCustom = (next: CustomAiAction[]) => { setCustomActions(next); saveCustomActions(next) }
  const saveEditing = () => {
    if (!editing) return
    const next = upsertCustomAction(customActions, editing)
    if (!next) return
    persistCustom(next)
    setEditing(null)
  }

  // ---- render --------------------------------------------------------------

  if (!connected && !menu && !session && !panes) return null

  const pillPosition = pill && !menu && !session ? placeClear(pill.anchor, PILL_WIDTH, 34) : null
  const openPill = () => {
    if (!pill) return
    const target = captureTarget(pill.anchor, pill.source)
    if (target) { setMenu({ anchor: pill.anchor, target, mode: 'list' }); setPill(null) }
  }
  const runFromPill = (id: string) => {
    const def = allDefs.find((entry) => entry.id === id)
    const target = pill ? captureTarget(pill.anchor, pill.source) : null
    if (def && target) begin(def, target)
  }

  const cardWidth = Math.min(440, window.innerWidth - 20)
  const cardPosition = session ? placeClear(session.target.anchor, cardWidth, cardHeight) ?? place(session.target.anchor, cardWidth, cardHeight) : null

  return <>
    {pill && pillPosition && (
      <div className="ai-actions-pill" role="toolbar" aria-label={uiText('AI-Aktionen', 'AI actions')} style={{ left: pillPosition.left, top: pillPosition.top }}
        onPointerDown={(event) => event.preventDefault()} onMouseDown={(event) => event.preventDefault()}>
        <span className="ai-actions-pill-mark" aria-hidden="true"><Sparkles size={13} /></span>
        {FRONT_ACTIONS.map((id) => {
          const def = AI_ACTIONS.find((entry) => entry.id === id)
          if (!def) return null
          return <button type="button" key={id} title={label(def.title)} aria-label={label(def.title)} onClick={() => runFromPill(id)}>{ICONS[def.icon]}</button>
        })}
        <button type="button" title={uiText('Mehr Aktionen', 'More actions')} aria-label={uiText('Mehr Aktionen', 'More actions')} onClick={openPill}><MoreHorizontal size={15} /></button>
      </div>
    )}

    {menu && (
      <ActionMenu
        menu={menu} defs={allDefs} customIds={new Set(customDefs.map((def) => def.id))} editing={editing} connected={connected}
        onPick={(def, question) => begin(def, menu.target, question ? { instruction: question } : {})}
        onMode={(mode) => setMenu({ ...menu, mode })}
        onArea={selectArea}
        providerLabel={providerName(settings)}
        onEditCustom={(id) => { const action = customActions.find((entry) => entry.id === id); if (action) setEditing({ id: action.id, title: action.title, prompt: action.prompt, kind: action.kind }) }}
        onNewCustom={() => setEditing({ title: '', prompt: '', kind: 'edit' })}
        onChangeEditing={setEditing} onSaveEditing={saveEditing} onCancelEditing={() => setEditing(null)}
        onDeleteCustom={(id) => { persistCustom(removeCustomAction(customActions, id)); setEditing(null) }}
        onProvider={() => { closeAll(); onOpenProvider() }}
      />
    )}

    {panes && <AreaSelectOverlay panes={panes} onSelect={areaSelected} onCancel={() => setPanes(null)} />}

    {session && cardPosition && !session.placing && (
      <ResultCard
        key={session.def.id}
        session={session} position={cardPosition} width={cardWidth} cardRef={cardRef} autoInsert={autoInsert}
        onAutoInsert={(value) => { setAutoInsert(value); try { localStorage.setItem(AUTO_INSERT_KEY, value ? '1' : '0') } catch { /* not persisted */ } }}
        onClose={closeAll}
        onStop={stop}
        canInsert={!readOnly && !session.target.area?.split && (session.target.source !== 'note' || session.target.editable)}
        onResend={(question) => rerun(session.followUp !== undefined ? { followUp: question } : { instruction: question })}
        choices={session.status === 'no-picture' ? fallbackAiConnections(settings, activeAiConnection(settings) ?? { provider: settings.aiProvider, baseUrl: '', model: '', apiKey: '' })
          .map((entry) => entry.provider).filter((provider) => !session.noPicture?.includes(provider)) : []}
        onSendText={() => rerun({ target: { ...session.target, text: session.target.area?.text ?? '', imageDataUrl: undefined, textOnly: true } })}
        onVia={(provider) => rerun({ via: provider })}
        onProvider={onOpenProvider}
        onStart={(changes) => {
          const next = { ...session, ...changes }
          setSession(next)
          if (needsTyping(next.def, next.target, next.instruction)) return
          cancelRun()
          const id = ++idRef.current
          const run = { ...next, id, status: 'running' as const }
          setSession(run)
          void execute(id, run)
        }}
        onTogglePick={(index) => setSession((current) => {
          if (!current) return current
          const picked = new Set(current.picked)
          if (picked.has(index)) picked.delete(index); else picked.add(index)
          return { ...current, picked }
        })}
        onPickAll={(all) => setSession((current) => {
          if (!current) return current
          const count = current.result?.kind === 'edit' ? hunksOf(current.result.segments).length : current.result?.kind === 'cards' ? current.result.cards.length : current.pdfMarks?.length ?? (current.result?.kind === 'marks' ? current.result.marks.length : 0)
          return { ...current, picked: all ? new Set(Array.from({ length: count }, (_v, index) => index)) : new Set() }
        })}
        onApply={() => apply(session.id)}
        onRetry={retry}
        onScale={(scale) => setSession((current) => current ? { ...current, scale } : current)}
      />
    )}
  </>
}

/** The provider that gets the request first, by name. */
const providerName = (settings: AppSettings) => {
  const connection = activeAiConnection(settings)
  return connection ? AI_PROVIDER_LABELS[connection.provider] : 'AI'
}

/**
 * Where in the note text an area ends, when it shows typed text. An area with only handwriting or pictures has no such
 * place, even though the (empty) lines of the note lie under it.
 */
const typedOffsetIn = (pane: HTMLElement, box: Box, editor: MarkdownEditorHandle): number | null => {
  let offset: number | null = null
  for (const line of pane.querySelectorAll<HTMLElement>('.cm-content > .cm-line')) {
    if (!line.textContent?.trim()) continue
    const rect = line.getBoundingClientRect()
    const x = Math.max(rect.left + 2, box.left)
    const y = Math.min(rect.bottom - 2, box.top + box.height - 1)
    if (x > Math.min(rect.right, box.left + box.width) || y < Math.max(rect.top, box.top)) continue
    offset = editor.offsetAtPoint(x, y) ?? offset
  }
  return offset
}

/** Applies editor-style changes to a string. */
const applyChangesToDoc = (text: string, changes: readonly TextChange[]): string => {
  let result = ''
  let cursor = 0
  for (const change of [...changes].sort((a, b) => a.from - b.from)) {
    result += text.slice(cursor, change.from) + change.insert
    cursor = change.to
  }
  return result + text.slice(cursor)
}

// ---------------------------------------------------------------------------

function ActionMenu({ menu, defs, customIds, editing, connected, providerLabel, onPick, onMode, onArea, onEditCustom, onNewCustom, onChangeEditing, onSaveEditing, onCancelEditing, onDeleteCustom, onProvider }: {
  menu: Menu
  defs: readonly AiActionDef[]
  customIds: ReadonlySet<string>
  editing: { id?: string; title: string; prompt: string; kind: CustomAiAction['kind'] } | null
  connected: boolean
  providerLabel: string
  onPick: (def: AiActionDef, question?: string) => void
  onMode: (mode: Menu['mode']) => void
  onArea: () => void
  onEditCustom: (id: string) => void
  onNewCustom: () => void
  onChangeEditing: (value: { id?: string; title: string; prompt: string; kind: CustomAiAction['kind'] }) => void
  onSaveEditing: () => void
  onCancelEditing: () => void
  onDeleteCustom: (id: string) => void
  onProvider: () => void
}) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(360)
  const { target } = menu
  const context = { source: target.source, editable: target.editable, hasText: true, drawing: hasDrawingBoard() }
  const available = useMemo(() => defs.filter((def) => !isFrontAction(def.id) && isAvailable(def, context)), [defs, target.source, target.editable]) // eslint-disable-line react-hooks/exhaustive-deps
  const needle = query.trim().toLowerCase()
  const shown = needle ? available.filter((def) => `${def.title[0]} ${def.title[1]} ${def.hint[0]} ${def.hint[1]}`.toLowerCase().includes(needle)) : available
  useEffect(() => { setActive(0) }, [needle])
  useLayoutEffect(() => { const next = ref.current?.offsetHeight; if (next && Math.abs(next - height) > 2) setHeight(next) })
  // The preview picture gets its size only when it is loaded: the panel moves up then instead of reaching out of the window.
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(() => setHeight((current) => (Math.abs(element.offsetHeight - current) > 2 ? element.offsetHeight : current)))
    observer.observe(element)
    return () => observer.disconnect()
  }, [menu.mode, Boolean(editing)]) // eslint-disable-line react-hooks/exhaustive-deps
  const width = Math.min(320, window.innerWidth - 20)
  const position = placeClear(menu.anchor, width, height) ?? place(menu.anchor, width, height)
  const floating = useFloatingWindow(ref, position)
  const grouped = GROUP_ORDER.map((group) => ({ group, items: shown.filter((def) => def.group === group) })).filter((entry) => entry.items.length)
  const flat = grouped.flatMap((entry) => entry.items)
  const scopeText = target.area ? uiText('Ausgewählter Bereich', 'Selected area') : target.source === 'ink' ? uiText('Handschrift-Auswahl', 'Handwriting selection') : target.scope === 'selection' ? uiText('Auswahl', 'Selection') : uiText('Ganze Notiz', 'Whole note')

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive((value) => Math.min(flat.length - 1, value + 1)) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive((value) => Math.max(0, value - 1)) }
    else if (event.key === 'Enter' && flat[active] && !noPictureYet) { event.preventDefault(); onPick(flat[active]) }
  }
  useEffect(() => { ref.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }) }, [active])

  if (editing) {
    return (
      <div ref={ref} className="ai-actions-menu ai-actions-form" role="dialog" aria-label={uiText('Eigene Aktion', 'Custom action')} style={{ ...floating.style, width }}>
        <label><span>{uiText('Name', 'Name')}</span><input autoFocus value={editing.title} maxLength={60} placeholder={uiText('z. B. Prüfungsfrage', 'e.g. Exam question')} onChange={(event) => onChangeEditing({ ...editing, title: event.target.value })} /></label>
        <label><span>{uiText('Anweisung', 'Instruction')}</span><textarea rows={4} value={editing.prompt} maxLength={4000} placeholder={uiText('Was soll die AI mit dem Text machen?', 'What should the AI do with the text?')} onChange={(event) => onChangeEditing({ ...editing, prompt: event.target.value })} /></label>
        <label><span>{uiText('Ergebnis', 'Result')}</span>
          <select value={editing.kind} onChange={(event) => onChangeEditing({ ...editing, kind: event.target.value as CustomAiAction['kind'] })}>
            <option value="edit">{uiText('Text ersetzen (mit Vorschau)', 'Replace text (with preview)')}</option>
            <option value="answer">{uiText('Nur antworten', 'Answer only')}</option>
            <option value="insert">{uiText('Unter der Auswahl einfügen', 'Insert below the selection')}</option>
          </select>
        </label>
        <div className="ai-actions-form-buttons">
          {editing.id && <button type="button" className="ai-actions-danger" onClick={() => onDeleteCustom(editing.id!)} title={uiText('Aktion löschen', 'Delete action')} aria-label={uiText('Aktion löschen', 'Delete action')}><Trash2 size={14} /></button>}
          <span />
          <button type="button" onClick={onCancelEditing}>{uiText('Abbrechen', 'Cancel')}</button>
          <button type="button" className="ai-actions-primary" disabled={!editing.title.trim() || !editing.prompt.trim()} onClick={onSaveEditing}>{uiText('Speichern', 'Save')}</button>
        </div>
      </div>
    )
  }

  const picture = target.area || target.imageDataUrl ? (
    <AiPicturePreview src={target.imageDataUrl} busy={target.area?.busy} error={target.area?.error}>
      {target.area
        ? uiFormat('Nur dieses Bild und deine Frage gehen an {p1}, sobald du eine Aktion wählst.', 'Only this picture and your question go to {p1}, once you choose an action.', { p1: providerLabel })
        : uiFormat('Dieses Bild, deine Frage und der Text der Notiz gehen an {p1}, sobald du eine Aktion wählst.', 'This picture, your question and the text of the note go to {p1}, once you choose an action.', { p1: providerLabel })}
    </AiPicturePreview>
  ) : undefined
  const noPictureYet = Boolean(target.area && !target.imageDataUrl)

  if (connected && menu.mode === 'front') {
    return (
      <div ref={ref} className="ai-actions-menu is-front" role="dialog" aria-label={uiText('AI-Aktionen', 'AI actions')} style={{ ...floating.style, width }}>
        <AiFrontMenu
          scope={scopeText} picture={picture} disabled={noPictureYet} dragHandlers={floating.dragHandlers}
          onAsk={(question) => onPick(actionById('ask')!, question)}
          onAction={(id) => onPick(actionById(id)!)}
          onArea={document.querySelector('.paper-view .paper-sheet-plane') ? onArea : undefined}
          onMore={() => onMode('list')} onProvider={onProvider}
        />
      </div>
    )
  }

  return (
    <div ref={ref} className="ai-actions-menu" role="menu" aria-label={uiText('AI-Aktionen', 'AI actions')} style={{ ...floating.style, width }} onKeyDown={onKeyDown}>
      <div className="ai-actions-menu-head" {...floating.dragHandlers}>
        <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder={connected ? uiText('Aktion suchen …', 'Search actions …') : uiText('AI nicht verbunden', 'AI not connected')} aria-label={uiText('Aktion suchen', 'Search actions')} disabled={!connected} />
        <small>{scopeText}</small>
        {picture}
      </div>
      <div className="ai-actions-menu-list">
        {!connected && <button type="button" className="ai-actions-connect" onClick={onProvider}><Settings2 size={15} /><span><strong>{uiText('AI-Anbieter verbinden', 'Connect an AI provider')}</strong><small>{uiText('Lokal oder in der Cloud', 'Local or in the cloud')}</small></span></button>}
        {connected && grouped.map(({ group, items }) => (
          <div key={group} role="group" aria-label={label(GROUP_TITLES[group])}>
            <p className="ai-actions-group">{label(GROUP_TITLES[group])}</p>
            {items.map((def) => {
              const index = flat.indexOf(def)
              return (
                <div className="ai-actions-row" key={def.id}>
                  <button type="button" role="menuitem" data-ai-action={def.id} data-active={index === active} disabled={noPictureYet} className={index === active ? 'is-active' : ''} onMouseEnter={() => setActive(index)} onClick={() => onPick(def)}>
                    <span className="ai-actions-icon">{ICONS[def.icon]}</span>
                    <span><strong>{label(def.title)}</strong><small>{label(def.hint)}</small></span>
                  </button>
                  {customIds.has(def.id) && <button type="button" className="ai-actions-edit" title={uiText('Bearbeiten', 'Edit')} aria-label={uiText('Aktion bearbeiten', 'Edit action')} onClick={() => onEditCustom(def.id)}><Pencil size={13} /></button>}
                </div>
              )
            })}
          </div>
        ))}
        {connected && !grouped.length && <p className="ai-actions-empty">{uiText('Keine passende Aktion.', 'No matching action.')}</p>}
      </div>
      {connected && <div className="ai-actions-menu-foot">
        <button type="button" onClick={() => onMode('front')} title={uiText('Zurück zu Fragen, Erklären und Lösung', 'Back to Ask, Explain and Give solution')} aria-label={uiText('Zurück zu Fragen, Erklären und Lösung', 'Back to Ask, Explain and Give solution')}><ChevronLeft size={14} /></button>
        <button type="button" onClick={onNewCustom}><Plus size={14} />{uiText('Eigene Aktion', 'New custom action')}</button>
        <button type="button" onClick={onProvider} title={uiText('Anbieter und Modell', 'Provider and model')} aria-label={uiText('Anbieter und Modell', 'Provider and model')}><Settings2 size={14} /></button>
      </div>}
    </div>
  )
}

// ---------------------------------------------------------------------------

function ResultCard({ session, position, width, cardRef, autoInsert, canInsert, choices, onAutoInsert, onClose, onStop, onResend, onSendText, onVia, onProvider, onStart, onTogglePick, onPickAll, onApply, onRetry, onScale }: {
  session: Session
  position: { left: number; top: number }
  width: number
  cardRef: React.RefObject<HTMLElement | null>
  autoInsert: boolean
  /** The answer can go into the open note: below the text, or as a text box on a PDF page or handwriting. */
  canInsert: boolean
  /** Other connected providers that may read the picture. */
  choices: readonly string[]
  onAutoInsert: (value: boolean) => void
  onClose: () => void
  onStop: () => void
  /** Sends the same request again with this (possibly changed) question. */
  onResend: (question: string) => void
  onSendText: () => void
  onVia: (provider: string) => void
  onProvider: () => void
  onStart: (changes: Partial<Session>) => void
  onTogglePick: (index: number) => void
  onPickAll: (all: boolean) => void
  onApply: () => void
  onRetry: (refine?: string) => void
  onScale: (scale: number) => void
}) {
  const { def, target, status, result } = session
  const floating = useFloatingWindow(cardRef, position, 'fanotes.aiCardPosition')
  const [draft, setDraft] = useState('')
  const [copied, setCopied] = useState(false)
  const kind = effectiveKind(def, { source: target.source, editable: target.editable, hasText: true })
  const streamed = extractResult(session.raw, false).text
  const bodyRef = useRef<HTMLDivElement>(null)
  const questionRef = useRef<HTMLDivElement>(null)
  const resendRef = useRef<HTMLInputElement>(null)
  /** The card shows questions and answers as one conversation (Ask, Explain, Give solution and own "answer only" actions). */
  const conversation = def.kind === 'answer'
  const question = (session.followUp ?? session.instruction).trim()
  const canEditQuestion = conversation && Boolean(question) && (status === 'error' || status === 'stopped')
  const sendableText = !def.needsImage && target.area?.text ? target.area.text : ''
  // A new question scrolls to the top of the card, so its answer is read from the start.
  useEffect(() => {
    setCopied(false)
    const body = bodyRef.current
    const asked = questionRef.current
    if (body && asked && session.thread?.length) body.scrollTop += asked.getBoundingClientRect().top - body.getBoundingClientRect().top - 8
  }, [session.followUp, session.thread?.length])
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => { if (status === 'input') inputRef.current?.focus() }, [status])

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (status !== 'done' || !result || result.kind === 'answer') return
    const inInput = event.target instanceof HTMLInputElement
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey || !inInput) && !(event.target instanceof HTMLButtonElement)) { event.preventDefault(); onApply() }
  }

  const refine = (event: React.FormEvent) => { event.preventDefault(); const text = draft.trim(); if (text) { setDraft(''); onRetry(text) } }
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); setCopied(true) } catch { setCopied(false) } }
  const where = def.kind === 'construct' && session.instruction.trim() ? session.instruction.trim() : target.textOnly ? uiText('Text des Bereichs', 'Text of the area') : target.area ? uiText('Ausgewählter Bereich', 'Selected area') : target.source === 'ink' ? uiText('Handschrift', 'Handwriting') : target.scope === 'selection' ? uiText('Auswahl', 'Selection') : uiText('Ganze Notiz', 'Whole note')
  const optionText = def.option ? optionLabel(def, session.option, english()) : ''

  const hunks = result?.kind === 'edit' ? hunksOf(result.segments) : []
  const pickedCount = session.picked.size
  const total = result?.kind === 'edit' ? hunks.length : result?.kind === 'cards' ? result.cards.length : session.pdfMarks?.length ?? (result?.kind === 'marks' ? result.marks.length : 0)
  const noChange = result?.kind === 'edit' && hunks.length === 0

  return (
    <section ref={cardRef} className={`ai-actions-card ${status === 'running' ? 'is-running' : ''}`} role="dialog" aria-label={label(def.title)} style={{ ...floating.style, width }} onKeyDown={onKeyDown}>
      <header {...floating.dragHandlers} title={uiText('Zum Verschieben ziehen', 'Drag to move')}>
        <span className="ai-actions-icon">{ICONS[def.icon]}</span>
        <div><strong>{label(def.title)}{optionText ? ` · ${optionText}` : ''}</strong><small>{where}{session.answeredBy ? ` · ${uiText('über', 'via')} ${AI_PROVIDER_LABELS[session.answeredBy.provider as keyof typeof AI_PROVIDER_LABELS] ?? session.answeredBy.provider}` : ''}</small></div>
        <button type="button" className="ai-actions-x" onClick={onClose} aria-label={uiText('Schließen', 'Close')} title={uiText('Schließen (Esc)', 'Close (Esc)')}><X size={15} /></button>
      </header>

      <div className="ai-actions-body" ref={bodyRef} aria-live="polite">
        {(status === 'input' || status === 'no-picture') && target.imageDataUrl && <AiPicturePreview src={target.imageDataUrl} />}
        {conversation && (session.thread ?? []).map((turn, index) => (
          <div className="ai-question-row" key={index}>
            {turn.question && <p className="ai-question" data-i18n-ignore="">{turn.question}</p>}
            <MarkdownPreview content={turn.answer} className="ai-actions-answer" />
          </div>
        ))}
        {conversation && question && status !== 'input' && !canEditQuestion && <div className="ai-question-row" ref={questionRef}><p className="ai-question" data-i18n-ignore="">{question}</p></div>}
        {status === 'input' && (
          <div className="ai-actions-input">
            {def.option && (
              <div className="ai-actions-chips" role="group" aria-label={label(def.title)}>
                {def.option.choices.map((choice) => (
                  <button type="button" key={choice.value} className={session.option === choice.value ? 'is-on' : ''} onClick={() => { if (def.needsInput) onStart({ option: choice.value }); else onStart({ option: choice.value }) }}>{label(choice.label)}</button>
                ))}
              </div>
            )}
            {def.needsInput && (
              <form onSubmit={(event) => { event.preventDefault(); if (draft.trim()) onStart({ instruction: draft.trim() }) }}>
                <input ref={inputRef} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={uiText('Deine Frage zu dieser Auswahl …', 'Your question about this selection …')} aria-label={uiText('Frage', 'Question')} />
                <button type="submit" className="ai-actions-x" disabled={!draft.trim()} aria-label={uiText('Frage senden', 'Send question')}><Send size={14} /></button>
              </form>
            )}
            {def.kind === 'construct' && (
              <form onSubmit={(event) => { event.preventDefault(); const task = draft.trim(); if (task) { setDraft(''); onStart({ instruction: task }) } }}>
                <input ref={inputRef} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={uiText('z. B. Dreieck mit a = 5 cm, b = 6 cm, γ = 60° und Umkreis', 'e.g. triangle with a = 5 cm, b = 6 cm, γ = 60° and its circumcircle')} aria-label={uiText('Konstruktionsaufgabe', 'Construction task')} />
                <button type="submit" className="ai-actions-x" disabled={!draft.trim()} aria-label={uiText('Konstruieren', 'Construct')}><Send size={14} /></button>
              </form>
            )}
          </div>
        )}

        {status === 'running' && (
          <div className="ai-actions-stream">
            <p className="ai-actions-status"><LoaderCircle size={14} className="spin" />{session.phase === 'loading' ? uiText('Das Modell wird geladen …', 'The model is loading …') : session.phase === 'retrying' ? uiText('Der Anbieter ist ausgelastet, neuer Versuch …', 'The provider is busy, retrying …')
              : kind === 'construct' ? (session.fixing ? uiText('Der Plan wird korrigiert …', 'Correcting the plan …') : uiFormat('Die AI plant die Konstruktion … {p1} Elemente', 'The AI is planning the construction … {p1} elements', { p1: (session.raw.match(/"type"\s*:/gu) ?? []).length }))
                : uiText('Die AI arbeitet …', 'The AI is working …')}</p>
            {streamed && (kind === 'answer' || kind === 'insert'
              ? <MarkdownPreview content={streamed} className="ai-actions-answer" />
              : kind === 'edit' ? <pre className="ai-actions-raw" data-i18n-ignore="">{streamed}</pre> : null)}
          </div>
        )}

        {status === 'error' && <p className="ai-actions-error" role="alert"><CircleAlert size={15} />{session.error}</p>}
        {status === 'stopped' && <p className="ai-actions-note" role="status">{uiText('Abgebrochen. Du kannst es noch einmal versuchen.', 'Cancelled. You can try again.')}</p>}
        {canEditQuestion && (
          <form className="ai-actions-input" onSubmit={(event) => { event.preventDefault(); const text = (resendRef.current?.value ?? '').trim(); if (text) onResend(text) }}>
            <input key={session.id} ref={resendRef} defaultValue={question} maxLength={4000} aria-label={uiText('Frage', 'Question')} />
          </form>
        )}
        {status === 'no-picture' && (
          <div className="ai-no-picture" role="alert">
            <p>{uiFormat('{p1} kann mit dem gewählten Modell keine Bilder lesen.', '{p1} cannot read pictures with the selected model.', { p1: AI_PROVIDER_LABELS[(session.noPicture?.at(-1) ?? '') as keyof typeof AI_PROVIDER_LABELS] ?? 'AI' })}</p>
            {sendableText && <>
              <p>{uiText('Dieser Text wurde im Bereich erkannt:', 'This text was recognised in the area:')}</p>
              <blockquote data-i18n-ignore="">{target.area?.text}</blockquote>
            </>}
            <div className="ai-no-picture-choices">
              {sendableText && <button type="button" onClick={onSendText}><FileText size={14} />{uiText('Nur diesen Text senden', 'Send only this text')}</button>}
              {choices.map((provider) => <button type="button" key={provider} onClick={() => onVia(provider)}><Send size={13} />{uiFormat('Bild an {p1} senden', 'Send the picture to {p1}', { p1: AI_PROVIDER_LABELS[provider as keyof typeof AI_PROVIDER_LABELS] ?? provider })}</button>)}
              <button type="button" onClick={onProvider}><Settings2 size={14} />{uiText('Anbieter und Modell', 'Provider and model')}</button>
            </div>
          </div>
        )}

        {status === 'done' && result?.kind === 'edit' && (
          noChange ? <p className="ai-actions-note">{uiText('Hier gibt es nichts zu ändern.', 'There is nothing to change here.')}</p> : <>
            {result.check.warnings.includes('much-shorter') && <p className="ai-actions-warn"><CircleAlert size={13} />{uiText('Das Ergebnis ist deutlich kürzer. Prüfe, dass nichts fehlt.', 'The result is much shorter. Check that nothing is missing.')}</p>}
            {result.check.warnings.includes('much-longer') && <p className="ai-actions-warn"><CircleAlert size={13} />{uiText('Das Ergebnis ist deutlich länger.', 'The result is much longer.')}</p>}
            <DiffView segments={result.segments} picked={session.picked} onToggle={onTogglePick} />
          </>
        )}

        {status === 'done' && result?.kind === 'answer' && <MarkdownPreview content={result.markdown} className="ai-actions-answer" />}

        {status === 'done' && result?.kind === 'construct' && <ConstructSummary result={result} scale={session.scale ?? 1} onScale={onScale} />}

        {status === 'done' && result?.kind === 'insert' && <>
          <MarkdownPreview content={insertionBlock(def, result.markdown, { summary: uiText('Zusammenfassung', 'Summary') })} className="ai-actions-answer ai-actions-insertion" />
          <p className="ai-actions-note">{target.source === 'ink' ? uiText('Wird in die Notiz eingefügt.', 'Will be inserted into the note.') : target.scope === 'selection' ? uiText('Wird unter der Auswahl eingefügt.', 'Will be inserted below the selection.') : uiText('Wird am Ende der Notiz eingefügt.', 'Will be inserted at the end of the note.')}</p>
        </>}

        {status === 'done' && result?.kind === 'cards' && (
          <ul className="ai-actions-picks">
            {result.cards.map((card, index) => (
              <li key={index}><label><input type="checkbox" checked={session.picked.has(index)} onChange={() => onTogglePick(index)} /><span data-i18n-ignore=""><strong>{card.front}</strong><small>{card.back}</small></span></label></li>
            ))}
          </ul>
        )}

        {status === 'done' && result?.kind === 'marks' && (
          <ul className="ai-actions-picks">
            {(session.pdfMarks ?? result.marks).map((mark, index) => (
              <li key={index}><label><input type="checkbox" checked={session.picked.has(index)} onChange={() => onTogglePick(index)} /><span><mark data-i18n-ignore="">{mark.quote}</mark>{'page' in mark && <small>{uiText('Seite', 'Page')} {mark.page}</small>}</span></label></li>
            ))}
          </ul>
        )}
        {status === 'done' && result?.kind === 'error' && <p className="ai-actions-error" role="alert"><CircleAlert size={15} />{errorText(result.reason)}</p>}
      </div>

      {status === 'done' && result && result.kind !== 'error' && (
        <footer>
          {(result.kind === 'edit' && !noChange) && <button type="button" className="ai-actions-primary" disabled={!pickedCount} onClick={onApply}><Check size={14} />{pickedCount === total ? uiText('Alle übernehmen', 'Accept all') : uiFormat('{p1} von {p2} übernehmen', 'Accept {p1} of {p2}', { p1: pickedCount, p2: total })}</button>}
          {result.kind === 'insert' && <button type="button" className="ai-actions-primary" disabled={!target.editable} onClick={onApply}><Check size={14} />{uiText('Einfügen', 'Insert')}</button>}
          {result.kind === 'construct' && <button type="button" className="ai-actions-primary" onClick={onApply} title={uiText('Die Konstruktion folgt dem Zeiger; ein Klick setzt sie, Esc bricht ab', 'The construction follows the pointer; a click places it, Esc cancels')}><DraftingCompass size={14} />{uiText('Platzieren', 'Place')}</button>}
          {result.kind === 'cards' && <button type="button" className="ai-actions-primary" disabled={!pickedCount} onClick={onApply}><BookOpenCheck size={14} />{uiFormat('{p1} Karten anlegen', 'Add {p1} cards', { p1: pickedCount })}</button>}
          {result.kind === 'marks' && <button type="button" className="ai-actions-primary" disabled={!pickedCount} onClick={onApply}><Highlighter size={14} />{uiFormat('{p1} markieren', 'Highlight {p1}', { p1: pickedCount })}</button>}
          {result.kind === 'answer' && canInsert && <button type="button" disabled={session.inserted === (session.thread?.length ?? 0) + 1} onClick={onApply} title={uiText('Unter der Auswahl in die Notiz einfügen', 'Insert into the note below the selection')}><TextCursorInput size={14} />{session.inserted === (session.thread?.length ?? 0) + 1 ? uiText('Eingefügt', 'Inserted') : uiText('In Notiz einfügen', 'Insert into note')}</button>}
          {result.kind === 'answer' && <button type="button" onClick={() => void copy(result.markdown)}><Copy size={14} />{copied ? uiText('Kopiert', 'Copied') : uiText('Kopieren', 'Copy')}</button>}
          {(result.kind === 'edit' && hunks.length > 1) && <button type="button" onClick={() => onPickAll(pickedCount < total)}>{pickedCount < total ? uiText('Alle wählen', 'Select all') : uiText('Keine', 'None')}</button>}
          {(result.kind === 'cards' || result.kind === 'marks') && total > 1 && <button type="button" onClick={() => onPickAll(pickedCount < total)}>{pickedCount < total ? uiText('Alle wählen', 'Select all') : uiText('Keine', 'None')}</button>}
          <span className="ai-actions-spacer" />
          {result.kind === 'insert' && def.kind === 'insert' && <label className="ai-actions-auto" title={uiText('Zusätzliche Inhalte künftig sofort einfügen. Rückgängig geht immer.', 'Insert added content right away from now on. Undo always works.')}><input type="checkbox" checked={autoInsert} onChange={(event) => onAutoInsert(event.target.checked)} />{uiText('Künftig direkt', 'Auto-insert')}</label>}
          <button type="button" className="ai-actions-x" onClick={() => onRetry()} title={uiText('Nochmal versuchen', 'Try again')} aria-label={uiText('Nochmal versuchen', 'Try again')}><RefreshCw size={14} /></button>
          <button type="button" onClick={onClose}>{result.kind === 'answer' ? uiText('Schließen', 'Close') : uiText('Verwerfen', 'Reject')}</button>
        </footer>
      )}
      {status === 'done' && result && result.kind !== 'error' && result.kind !== 'marks' && (
        <form className="ai-actions-refine" onSubmit={refine}>
          <input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={result.kind === 'answer' ? uiText('Nachfragen …', 'Ask a follow-up …') : result.kind === 'construct' ? uiText('Anpassen, z. B. „ohne Umkreis“ …', 'Refine, e.g. “without the circumcircle” …') : uiText('Anpassen, z. B. „kürzer“ …', 'Refine, e.g. “shorter” …')} aria-label={uiText('Ergebnis anpassen', 'Refine the result')} />
          <button type="submit" className="ai-actions-x" disabled={!draft.trim()} aria-label={uiText('Senden', 'Send')}><Send size={14} /></button>
        </form>
      )}
      {(status === 'error' || status === 'stopped') && <footer><button type="button" className="ai-actions-primary" onClick={() => { const text = resendRef.current?.value.trim(); if (canEditQuestion && text) onResend(text); else onRetry() }}><RefreshCw size={14} />{uiText('Nochmal', 'Try again')}</button><span className="ai-actions-spacer" /><button type="button" onClick={onClose}>{uiText('Schließen', 'Close')}</button></footer>}
      {status === 'running' && <footer><span className="ai-actions-spacer" /><button type="button" onClick={onStop}><Square size={12} />{uiText('Abbrechen', 'Cancel')}</button></footer>}
    </section>
  )
}

/** Construct result: title, true size, the steps, and a smaller scale when it does not fit the page. */
function ConstructSummary({ result, scale, onScale }: { result: Extract<Interpreted, { kind: 'construct' }>; scale: number; onScale: (scale: number) => void }) {
  const { drawing } = result
  const room = constructionBoard()?.room()
  const fit = room ? fitScale(drawing, room) : 1
  const cm = (mm: number) => (mm / 10).toFixed(1)
  return (
    <div className="ai-actions-construct">
      <p className="ai-actions-note"><strong data-i18n-ignore="">{result.title || uiText('Konstruktion', 'Construction')}</strong> · {cm(drawing.width)} × {cm(drawing.height)} cm</p>
      <AiConstructionPreview drawing={drawing} />
      {fit < 1 && <>
        <p className="ai-actions-warn"><CircleAlert size={13} />{uiText('Die Konstruktion ist grösser als der freie Platz auf der Seite.', 'The construction is larger than the free space on the page.')}</p>
        <label className="ai-actions-auto"><input type="checkbox" checked={scale < 1} onChange={(event) => onScale(event.target.checked ? fit : 1)} />{uiFormat('Verkleinert platzieren (Massstab {p1} %)', 'Place it smaller (scale {p1} %)', { p1: Math.round(fit * 100) })}</label>
      </>}
    </div>
  )
}

function DiffView({ segments, picked, onToggle }: { segments: readonly DiffSegment[]; picked: ReadonlySet<number>; onToggle: (id: number) => void }) {
  return (
    <div className="ai-actions-diff" role="group" aria-label={uiText('Änderungen', 'Changes')}>
      {segments.map((segment, index) => segment.kind === 'same'
        ? <span key={index} data-i18n-ignore="">{trimSame(segment.text, index === 0, index === segments.length - 1)}</span>
        : (
          <button type="button" key={index} role="checkbox" aria-checked={picked.has(segment.hunk.id)} className={`ai-actions-hunk ${picked.has(segment.hunk.id) ? 'is-on' : 'is-off'}`}
            title={picked.has(segment.hunk.id) ? uiText('Änderung übernehmen: an. Klicken zum Ablehnen.', 'Change accepted. Click to reject.') : uiText('Änderung abgelehnt. Klicken zum Übernehmen.', 'Change rejected. Click to accept.')}
            onClick={() => onToggle(segment.hunk.id)}>
            {segment.hunk.before && <del data-i18n-ignore="">{showWhitespace(segment.hunk.before)}</del>}
            {segment.hunk.after && <ins data-i18n-ignore="">{showWhitespace(segment.hunk.after)}</ins>}
          </button>
        ))}
    </div>
  )
}

const showWhitespace = (text: string) => text.trim() ? text : text.replace(/\n/gu, '↵').replace(/ /gu, '·')

/** Long unchanged stretches are cut to their edges so the review stays short. */
const trimSame = (text: string, first: boolean, last: boolean): string => {
  const limit = 140
  if (text.length <= limit * 2 + 20) return text
  return `${first ? '' : text.slice(0, limit)} … ${last ? '' : text.slice(-limit)}`
}
