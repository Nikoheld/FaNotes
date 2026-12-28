import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { Baseline, Trash2 } from 'lucide-react'
import { ToolbarMenu } from './ToolbarMenu'
import { FormattingToolbar } from './FormattingToolbar'
import type { MarkdownEditorSettings, MarkdownFormatAction } from './MarkdownEditor'
import { flushNoteTextFieldEditors, loadNoteTextFieldEditor, loadedNoteTextFieldEditor, noteTextFieldEditor } from '../lib/noteTextFieldEditors'
import { applySimpleLatexButton, type SimpleLatexButton, type SimpleLatexOperands } from '../lib/simpleLatex'
import { formatTextFieldText, type TextFieldEdit } from '../lib/noteTextFieldFormat'
import { backspaceInTextField, enterInTextField, indentInTextField } from '../lib/noteTextFieldKeys'
import { noteLinkMarkerCss } from '../lib/noteLink'
import {
  noteTextFieldYOnSheet,
  noteTextFieldsWithBasis,
  clampAspect,
  NOTE_TEXT_FIELD_COLORS,
  NOTE_TEXT_FIELD_MAX_CHARS,
  NOTE_TEXT_FIELD_DEFAULT_WIDTH,
  readLastNoteTextFieldFontSize,
  NOTE_TEXT_FIELD_REFERENCE_PAGE_WIDTH,
  noteTextFieldPointFromRects,
  noteTextFieldGrab,
  noteTextFieldMoveTarget,
  type NoteTextFieldGrab,
  type NoteTextField,
  type NoteTextFieldForm,
  type NoteTextFieldPageRect,
  adjacentNoteTextField,
} from '../lib/noteTextField'
import { readUsedSheetZoom } from '../lib/paperView'
import { paperPagesSized, watchNoteEdits, watchPaperPages } from '../lib/watchPaperPages'
import { HAS_INK_EXTENT_CLASS } from '../lib/paperGrow'
import { SHEET_SECTION_TEXT_FIELDS_EVENT, sectionHiddenTextFields } from '../lib/sheetImage'
import { boxHeadingFoldKey } from '../lib/headingFolds'
import { toggleNoteTextTask } from '../lib/noteTextMarkdown'
import { noteTextCaretFromPoint } from '../lib/noteTextCaret'
import { NoteTextFieldMarkdown } from './NoteTextFieldMarkdown'
import { uiText } from '../i18n'
import './noteTextFieldTool.css'
import { keyOf } from '../lib/shortcutGuards'
import { formBoxPx, formIsSingleLine, layoutFormBox } from '../lib/pdfForm/fit'
import { screenBaselineShift, screenFormMeasure } from '../lib/pdfForm/screen'

type FieldLayout = {
  id: string
  /** Painted on the blank side page of its PDF page. */
  side: boolean
  left: number
  top: number
  width: number
  pageWidth: number
  /**
   * PDF notes: the page the box is on, in layer px, without the frame drawn around it (the PDF's own area).
   * A box fitted to a form field is laid out from these, so it lands on the printed line to the pixel.
   */
  pageLeft: number
  pageTop: number
  innerWidth: number
  innerHeight: number
  /** Multiplier from the stored font size to layout px (PDF pages scale with the window). */
  scale: number
  /** 1 / sheet zoom, so the chrome around a box keeps a constant on-screen size. */
  inverse: number
}

type GeometryPatch = { page?: number; x?: number; y?: number; width?: number; aspect?: number; side?: boolean }
type StylePatch = { fontSize?: number; color?: string | undefined; bold?: boolean | undefined }

type NoteTextFieldLayerProps = {
  fields: readonly NoteTextField[]
  placing: boolean
  pdf: boolean
  focusId?: string | null
  /**
   * PDF notes: whether the blank side pages are shown. False hides the boxes that sit on them (like the side
   * ink); left out where side pages do not exist (web), those boxes show on their PDF page.
   */
  sidePages?: boolean
  /**
   * False while the open note's sheet is not final yet (its handwriting is still being read, so the sheet has
   * not taken its page): the marks wait instead of showing on the short sheet and jumping a moment later.
   */
  layoutReady?: boolean
  /** Identifies the open note; the settled basis of one open never carries over to another note. */
  noteKey?: string
  /** Where the note is now; `noteKey` stays the same when it is renamed. */
  notePath?: string
  /** Key of the note's folded headings (lib/headingFolds.ts); each box keeps its own under it. */
  foldKey?: string
  /** The note has a handwriting page: the sheet is final once the ink board gave it that page. */
  inkPage?: boolean
  /** The note editor's settings: the box being edited is that editor (spelling, autocorrect, theme). */
  settings: MarkdownEditorSettings
  /** The boxes are only shown (a note in a window of its own, a shared note one may only read): an open box can be read and copied, not changed. */
  readOnly?: boolean
  onPlace: (point: { page: number; x: number; y: number; aspect?: number; side?: boolean; width?: number }) => void
  onText: (id: string, text: string) => void
  onGeometry: (id: string, patch: GeometryPatch, commit: boolean) => void
  onStyle: (id: string, patch: StylePatch) => void
  onFinish?: () => void
  onRemove: (id: string) => void
  /** A box was moved or made wider; `before` is where it stood. */
  onMoved?: (id: string, before: GeometryPatch & { form?: NoteTextFieldForm }) => void
  /** Strg+Z / Strg+Umschalt+Z in a box: takes its last move back (or makes it again) when nothing was typed in it since. */
  onStepMove?: (id: string, direction: 'undo' | 'redo') => boolean
  onFocusHandled?: () => void
  /** Boxes moved along with the sheet (not by the owner): same page position, new fractions. */
  onRemap?: (fields: readonly NoteTextField[]) => void
  onSelectedChange?: (id: string | null) => void
  /** Opens web, note and PDF page links; without it only web addresses open. */
  onOpenLink?: (href: string) => void
  /**
   * PDF notes with "Formularfelder": Tab, Shift+Tab or Enter in a box fitted to a form field goes to the next
   * or previous field of the page. Returns false when there is none (the key then keeps its usual meaning).
   */
  onFormStep?: (field: NoteTextField, direction: 1 | -1) => boolean
}

type Gesture =
  | { kind: 'move'; id: string; grab: NoteTextFieldGrab; startX: number; startY: number; moved: boolean; origin: GeometryPatch; form?: NoteTextFieldForm }
  | { kind: 'resize'; id: string; startX: number; startWidth: number; pageWidth: number; origin: GeometryPatch; form?: NoteTextFieldForm }

/**
 * While a box is moved or resized nothing under the pointer may be selected.
 * The press is taken over (preventDefault on pointerdown, pointer capture), which
 * also suppresses the mousedown whose preventDefault used to stop the browser
 * from starting a selection - so dragging over typed text selected it. This
 * stops the selection from starting at all, drops one that already exists and
 * ends with the gesture. The caret in the box being moved stays: without it the editor takes the start of the
 * text for its place, and the next key lands there.
 */
const lockTextSelection = (box: Element | null): (() => void) => {
  const stop = (event: Event) => event.preventDefault()
  document.addEventListener('selectstart', stop, true)
  document.addEventListener('dragstart', stop, true)
  document.documentElement.classList.add('is-text-field-gesture')
  try {
    const selection = window.getSelection()
    if (!box?.querySelector('.note-text-field-editor')?.contains(selection?.anchorNode ?? null)) selection?.removeAllRanges()
  } catch { /* no selection API */ }
  return () => {
    document.removeEventListener('selectstart', stop, true)
    document.removeEventListener('dragstart', stop, true)
    document.documentElement.classList.remove('is-text-field-gesture')
  }
}

const MIN_BOX_HEIGHT = 1.9 // em

/** All at once: written, read, written. One by one, the page was laid out again for every box of the note. */
const fitTextAreas = (nodes: Iterable<HTMLTextAreaElement>) => {
  // One character per box, or a tick: the height is the field's.
  const areas = [...nodes].filter((node) => !node.dataset.formFixed)
  for (const node of areas) node.style.height = '0px'
  const heights = areas.map((node) => node.scrollHeight)
  areas.forEach((node, index) => { node.style.height = `${Math.max(heights[index], 0)}px` })
}

const fitTextArea = (node: HTMLTextAreaElement) => fitTextAreas([node])

/**
 * Runs one edit (markdown toolbar action, simple LaTeX button or shortcut) on the textarea of a text box:
 * the same selection rules as the note editor, then the selection is restored after React re-renders.
 */
function runTextFieldFormat(
  field: NoteTextField,
  makeEdit: (area: HTMLTextAreaElement | null) => (start: number, end: number) => TextFieldEdit,
  onText: (id: string, text: string) => void,
  area: HTMLTextAreaElement | null = document.querySelector<HTMLTextAreaElement>(`[data-note-text-field="${CSS.escape(field.id)}"]`),
) {
  const start = area?.selectionStart ?? field.text.length
  const end = area?.selectionEnd ?? field.text.length
  const edit = makeEdit(area)(start, end)
  if (edit.text.length > NOTE_TEXT_FIELD_MAX_CHARS) return
  if (!area || !replaceThroughEditor(area, edit.text)) onText(field.id, edit.text)
  if (area && area.value === edit.text) area.setSelectionRange(edit.start, edit.end)
  requestAnimationFrame(() => {
    // Typed on meanwhile (fast typing, key repeat): the caret is already where that text put it.
    if (!area || area.value !== edit.text) return
    area.focus({ preventScroll: true })
    area.setSelectionRange(edit.start, edit.end)
  })
}

/**
 * Writes `next` into the textarea as a typed edit (only the changed span), so Strg+Z / Strg+Umschalt+Z step
 * through toolbar formatting like they do in the note editor. False when the browser refuses the edit.
 */
function replaceThroughEditor(area: HTMLTextAreaElement, next: string): boolean {
  const before = area.value
  let head = 0
  while (head < before.length && head < next.length && before[head] === next[head]) head += 1
  let tail = 0
  while (tail < before.length - head && tail < next.length - head && before[before.length - 1 - tail] === next[next.length - 1 - tail]) tail += 1
  area.focus({ preventScroll: true })
  area.setSelectionRange(head, before.length - tail)
  const inserted = next.slice(head, next.length - tail)
  const done = inserted === '' ? document.execCommand('delete') : document.execCommand('insertText', false, inserted)
  return done && area.value === next
}

/** Same toolbar as the note editor (markdown actions) plus size, colour and remove for the selected text box. */
export function NoteTextFieldToolbar({ field, hideTypeable = false, onStyle, onText, onRemove, onLatexError }: {
  field: NoteTextField
  hideTypeable?: boolean
  onStyle: (id: string, patch: StylePatch) => void
  onText: (id: string, text: string) => void
  onRemove: (id: string) => void
  onLatexError?: (message: string) => void
}) {
  // The box being edited is the note editor: its own commands run the action. Without one (the plain field of the
  // first edit before the editor has loaded) the same actions are applied to the text.
  const format = (action: MarkdownFormatAction) => {
    const editor = noteTextFieldEditor(field.id)
    if (editor) { editor.format(action); return }
    runTextFieldFormat(field, (area) => (start, end) => formatTextFieldText(area?.value ?? field.text, start, end, action), onText)
  }
  const insertLatex = (button: SimpleLatexButton, operands: SimpleLatexOperands) => {
    const editor = noteTextFieldEditor(field.id)
    if (editor) {
      const text = editor.getText() ?? field.text
      const cursor = editor.getSelection()?.to ?? text.length
      const result = applySimpleLatexButton(text, button, operands, cursor)
      editor.insertText(result.note.slice(cursor, cursor + (result.note.length - text.length)), 'cursor')
      return
    }
    runTextFieldFormat(field, (area) => (_start, end) => {
      const text = area?.value ?? field.text
      const result = applySimpleLatexButton(text, button, operands, end)
      const added = result.note.length - text.length
      return { text: result.note, start: end + added, end: end + added }
    }, onText)
  }
  const custom = field.color ?? '#20222b'
  // Controls that need their own press (slider, colour picker) keep the native behaviour.
  const needsOwnPress = (target: EventTarget) => target instanceof Element && Boolean(target.closest('.lw-color-custom, .note-text-field-range'))
  const trailing = (
    <>
      <ToolbarMenu label="Schriftgröße und Farbe" icon={<Baseline aria-hidden="true" size={14} strokeWidth={2} />}>
        <label className="note-text-field-range" title="Schriftgröße">
          <span>Größe</span>
          <input
            type="range"
            aria-label="Schriftgröße"
            min={10}
            max={48}
            step={1}
            value={field.fontSize}
            onChange={(event) => onStyle(field.id, { fontSize: Number(event.target.value) })}
          />
          <output>{field.fontSize} px</output>
        </label>
        <div className="note-text-field-colors" role="group" aria-label="Schriftfarbe">
          {NOTE_TEXT_FIELD_COLORS.map((color) => (
            <button
              key={color.label}
              type="button"
              className={`note-text-field-swatch ${(field.color ?? undefined) === color.value ? 'is-on' : ''}`}
              style={{ '--swatch': color.css } as CSSProperties}
              aria-label={color.label}
              title={color.label}
              aria-pressed={(field.color ?? undefined) === color.value}
              onClick={() => onStyle(field.id, { color: color.value })}
            />
          ))}
          <label className="lw-color-custom" title="Eigene Farbe">
            <input type="color" aria-label="Eigene Farbe" value={custom} onChange={(event) => onStyle(field.id, { color: event.target.value })} />
            <span style={{ background: custom }} />
          </label>
        </div>
      </ToolbarMenu>
      <button type="button" className="is-danger" aria-label="Textfeld entfernen" title="Textfeld entfernen" onClick={() => onRemove(field.id)}><Trash2 size={14} aria-hidden="true" /></button>
    </>
  )
  return (
    <div
      className="note-text-field-toolbar"
      onPointerDown={(event) => {
        if (needsOwnPress(event.target)) { event.stopPropagation(); return }
        event.preventDefault(); event.stopPropagation()
      }}
      onMouseDown={(event) => { if (!needsOwnPress(event.target)) event.preventDefault() }}
    >
      {field.form ? (
        // A box fitted to a form field holds plain text: size, colour and remove only, no Markdown buttons.
        <div className="formatting-toolbar" aria-label="Formularfeld" role="toolbar">{trailing}</div>
      ) : (
        <FormattingToolbar
          hideTypeable={hideTypeable}
          onFormat={format}
          onInsertLatex={insertLatex}
          onLatexError={onLatexError}
          trackActive
          trailingSlots={2}
          trailing={trailing}
        />
      )}
    </div>
  )
}

export function NoteTextFieldLayer({
  fields: allFields,
  placing,
  pdf,
  sidePages,
  layoutReady = true,
  noteKey,
  notePath = noteKey,
  foldKey,
  readOnly = false,
  inkPage = false,
  focusId,
  settings,
  onPlace,
  onText,
  onGeometry,
  onStyle,
  onFinish,
  onRemove,
  onMoved,
  onStepMove,
  onFocusHandled,
  onRemap,
  onSelectedChange,
  onOpenLink,
  onFormStep,
}: NoteTextFieldLayerProps) {
  const layerRef = useRef<HTMLDivElement>(null)
  const gestureRef = useRef<Gesture | null>(null)
  const unlockSelectionRef = useRef<(() => void) | null>(null)
  const beginSelectionLock = (grip: Element) => {
    unlockSelectionRef.current?.()
    unlockSelectionRef.current = lockTextSelection(grip.closest('.note-text-field'))
  }
  const endSelectionLock = () => {
    unlockSelectionRef.current?.()
    unlockSelectionRef.current = null
  }
  useEffect(() => () => { unlockSelectionRef.current?.(); unlockSelectionRef.current = null }, [])
  // Boxes folded away with a handwriting section body (lib/sheetImage.ts): not shown until the body opens again.
  const [sectionHidden, setSectionHidden] = useState<ReadonlySet<string>>(() => new Set())
  useLayoutEffect(() => {
    if (pdf) {
      setSectionHidden((current) => (current.size ? new Set() : current))
      return undefined
    }
    const paper = layerRef.current?.closest<HTMLElement>('.unified-paper')
    if (!paper) return undefined
    const read = () => {
      const next = sectionHiddenTextFields(paper)
      setSectionHidden((current) => (current.size === next.size && [...next].every((id) => current.has(id)) ? current : next))
    }
    read()
    paper.addEventListener(SHEET_SECTION_TEXT_FIELDS_EVENT, read)
    return () => paper.removeEventListener(SHEET_SECTION_TEXT_FIELDS_EVENT, read)
  }, [pdf, noteKey])
  // The boxes on screen. Edits and the basis stamp below always work on the whole list.
  const fields = useMemo(
    () => (pdf
      ? sidePages === false ? allFields.filter((field) => !field.side) : allFields
      : sectionHidden.size ? allFields.filter((field) => !sectionHidden.has(field.id)) : allFields),
    [allFields, pdf, sectionHidden, sidePages],
  )
  const fieldsRef = useRef(allFields)
  fieldsRef.current = allFields
  const [layout, setLayout] = useState<FieldLayout[]>([])
  const noteKeyRef = useRef(noteKey)
  noteKeyRef.current = noteKey
  /**
   * The basis boxes without one are laid out from, per note for as long as the app runs: the sheet's, taken
   * the first time the note's sheet is ready (its handwriting read and its saved page box on it), so they stay
   * where they first showed however the editor's estimate of the text height changes, also when the note is
   * opened again. Not written on open (see the edit watcher).
   */
  const shownBasisRef = useRef(new Map<string, number>())
  const [selectedId, setSelectedId] = useState<string | null>(null)
  useEffect(() => { onSelectedChange?.(selectedId) }, [selectedId, onSelectedChange])
  useEffect(() => () => onSelectedChange?.(null), [onSelectedChange])
  useEffect(() => {
    if (sectionHidden.size) setSelectedId((current) => (current && sectionHidden.has(current) ? null : current))
  }, [sectionHidden])
  const previousSelectedRef = useRef<string | null>(null)
  const composingRef = useRef(false)
  const onTextRef = useRef(onText)
  onTextRef.current = onText
  const selectedIdRef = useRef<string | null>(null)
  selectedIdRef.current = selectedId
  /** The text the box editor handed over last, per box: the app's copy may be a render behind it. */
  const reportedTextRef = useRef(new Map<string, string>())
  const reportText = useCallback((id: string, text: string) => {
    reportedTextRef.current.set(id, text)
    onTextRef.current(id, text)
  }, [])
  /**
   * What edits a box: the note editor ('cm', built for the one box being edited) or, when that editor has not loaded yet or the
   * box is a PDF form field, a plain field. Decided when the box takes the keyboard and kept until it lets go.
   */
  const engineRef = useRef(new Map<string, 'cm' | 'plain'>())
  const engineOf = useCallback((id: string): 'cm' | 'plain' => {
    let engine = engineRef.current.get(id)
    if (!engine) {
      const field = fieldsRef.current.find((item) => item.id === id)
      engine = !field?.form && loadedNoteTextFieldEditor() ? 'cm' : 'plain'
      engineRef.current.set(id, engine)
    }
    return engine
  }, [])
  /** Where the caret goes when the editor of a box opens (a click, Tab, a new box). */
  const entryRef = useRef<{ id: string; caret: number | 'all' | 'end'; table?: { offset: number; row: number; column: number; x: number; y: number } } | null>(null)
  const hasFields = allFields.length > 0
  useEffect(() => {
    if (placing || hasFields) void loadNoteTextFieldEditor().catch(() => undefined)
  }, [placing, hasFields])
  /** The keyboard goes to box `id`: its editor opens with the caret there, or the open editor / plain field takes the focus. */
  const focusField = useCallback((id: string, caret: number | 'all' | 'end' = 'end') => {
    if (engineOf(id) === 'cm') {
      const open = noteTextFieldEditor(id)
      if (selectedIdRef.current === id && open) {
        open.focus()
        return
      }
      entryRef.current = { id, caret }
      setSelectedId(id)
      return
    }
    const node = layerRef.current?.querySelector<HTMLTextAreaElement>(`[data-note-text-field="${CSS.escape(id)}"]`)
    if (!node) return
    node.focus()
    if (caret === 'all') node.select()
  }, [engineOf])
  const finishEditing = useCallback(() => {
    flushNoteTextFieldEditors()
    const active = document.activeElement
    if (active instanceof HTMLElement && active.closest('.note-text-field')) active.blur()
    setSelectedId(null)
  }, [])
  const onFinishRef = useRef(onFinish)
  onFinishRef.current = onFinish
  const onRemapRef = useRef(onRemap)
  onRemapRef.current = onRemap

  // The rendered Markdown is memoised on its text, so these read the current props.
  const readOnlyRef = useRef(readOnly)
  readOnlyRef.current = readOnly
  const toggleTask = useCallback((id: string, line: number) => {
    if (readOnlyRef.current) return
    const field = fieldsRef.current.find((item) => item.id === id)
    if (!field) return
    const next = toggleNoteTextTask(field.text, line)
    if (next === field.text) return
    onTextRef.current(id, next)
    onFinishRef.current?.()
  }, [])

  const onOpenLinkRef = useRef(onOpenLink)
  onOpenLinkRef.current = onOpenLink
  const openLink = useCallback((href: string) => {
    if (onOpenLinkRef.current) onOpenLinkRef.current(href)
    else void window.fanotes.openExternal(href).catch(() => {})
  }, [])

  // A click on the rendered text opens the box for typing, caret where it was clicked.
  const startEditing = useCallback((id: string, view: HTMLElement, x: number, y: number, target?: EventTarget | null) => {
    if (engineOf(id) === 'cm') {
      const text = fieldsRef.current.find((item) => item.id === id)?.text ?? ''
      // Inside a collapsible block the offsets are those of its own text: the caret goes to the block.
      const fold = target instanceof Element ? target.closest('[data-md-block]') : null
      const caret = fold ? Number(fold.getAttribute('data-md-block')) + 1 : noteTextCaretFromPoint(view, text, x, y) ?? text.length
      // A click on a table cell: the cell takes the keyboard in the editor, like in a note.
      const cell = target instanceof Element && !fold ? target.closest('td, th') : null
      const table = cell?.closest('table')
      const offset = Number(table?.querySelector('[data-md-from]')?.getAttribute('data-md-from'))
      const row = cell ? Array.from(table?.rows ?? []).indexOf(cell.parentElement as HTMLTableRowElement) : -1
      entryRef.current = {
        id,
        caret,
        ...(cell && Number.isFinite(offset) && row >= 0 ? { table: { offset, row, column: (cell as HTMLTableCellElement).cellIndex, x, y } } : {}),
      }
      setSelectedId(id)
      return
    }
    const node = layerRef.current?.querySelector<HTMLTextAreaElement>(`[data-note-text-field="${CSS.escape(id)}"]`)
    setSelectedId(id)
    if (!node) return
    node.focus({ preventScroll: true })
    // Measured now: the rendering is still on screen until React shows the textarea.
    const caret = noteTextCaretFromPoint(view, node.value, x, y) ?? node.value.length
    node.setSelectionRange(caret, caret)
  }, [engineOf])

  const measure = useCallback(() => {
    const layer = layerRef.current
    if (!layer) return
    const layerRect = layer.getBoundingClientRect()
    const paper = layer.closest('.unified-paper') as HTMLElement | null
    const host = paper ?? layer
    const layoutWidth = host.offsetWidth
    const layoutHeight = host.offsetHeight
    // The scale the sheet is painted at right now: the sheet's zoom plus a pinch / wheel preview transform that
    // is still on the plane. A measure that runs during a zoom (the PDF re-lays its pages on every step) must
    // divide the rects by this, not by the zoom value written to the CSS: the two differ for frames, and a box
    // laid out with the wrong one flew off its page for as long as the next measure took.
    const usedZoom = readUsedSheetZoom(host)
    const paintedZoom = !host.closest('.is-view-rotated') && layoutWidth > 1 ? host.getBoundingClientRect().width / layoutWidth : 0
    const zoom = Number.isFinite(paintedZoom) && paintedZoom > 0.01 ? paintedZoom : usedZoom
    const paperBox = {
      layoutWidth,
      layoutHeight,
      visualWidth: layoutWidth * zoom,
      visualHeight: layoutHeight * zoom,
    }
    // `y` is a fraction of the sheet's height at the time it was written, and that
    // height follows the typed text: a box with a basis (`aspect`) is placed from it
    // instead, so it stays at the same distance from the top however tall the sheet is.
    const sheetAspect = !pdf && layoutWidth > 1 && layoutHeight > 1 ? layoutHeight / layoutWidth : 0
    const ready = layoutReady && paperPagesSized(paper) && (!inkPage || Boolean(paper?.classList.contains(HAS_INK_EXTENT_CLASS)))
    if (ready && !pdf && noteKey && !shownBasisRef.current.has(noteKey)) {
      const aspect = layoutWidth > 1 && layoutHeight > 1 ? clampAspect(layoutHeight / layoutWidth) : undefined
      if (aspect !== undefined) shownBasisRef.current.set(noteKey, aspect)
    }
    const shownBasis = !pdf && noteKey ? shownBasisRef.current.get(noteKey) : undefined
    // Nothing is laid out on a sheet that is still taking its final size (its handwriting page, a PDF's
    // page boxes): a box placed there showed in the wrong spot and jumped once the sheet was ready.
    const next = !ready ? [] : fields.flatMap((field) => {
      const sidePage = pdf && field.side && sidePages
        ? paper?.querySelector<HTMLElement>(`[data-pdf-side-page="${field.page}"]`)
        : null
      const page = pdf
        ? sidePage ?? paper?.querySelector<HTMLElement>(`[data-pdf-page="${field.page}"]`)
        : null
      // The side pages are still being laid out: no place yet, rather than a jump over from the PDF page.
      if (pdf && field.side && sidePages && !sidePage) return []
      // The PDF's pages are not on the sheet yet (a slow load): no place yet. As a fraction of the
      // whole sheet the box showed somewhere far from its page until the pages came.
      if (pdf && !page) return []
      const pageRect = page?.getBoundingClientRect()
      const css = noteLinkMarkerCss(
        sheetAspect > 0 && (field.aspect ?? shownBasis) !== undefined
          ? { x: field.x, y: noteTextFieldYOnSheet({ y: field.y, aspect: field.aspect ?? shownBasis }, sheetAspect) }
          : field,
        paperBox,
        pageRect
          ? { left: pageRect.left, top: pageRect.top, width: pageRect.width, height: pageRect.height }
          : null,
        { left: layerRect.left, top: layerRect.top },
      )
      const pageWidth = Math.max(1, pageRect ? pageRect.width / zoom : layoutWidth)
      const origin = page && pageRect
        ? noteLinkMarkerCss({ x: 0, y: 0 }, paperBox, { left: pageRect.left + page.clientLeft * zoom, top: pageRect.top + page.clientTop * zoom, width: pageRect.width, height: pageRect.height }, { left: layerRect.left, top: layerRect.top })
        : { left: 0, top: 0 }
      return {
        id: field.id,
        side: Boolean(sidePage),
        left: css.left,
        top: css.top,
        width: Math.max(96, field.width * pageWidth),
        pageWidth,
        pageLeft: origin.left,
        pageTop: origin.top,
        innerWidth: Math.max(1, page ? page.clientWidth : pageWidth),
        innerHeight: Math.max(1, page ? page.clientHeight : layoutHeight),
        scale: pdf && pageRect ? pageWidth / NOTE_TEXT_FIELD_REFERENCE_PAGE_WIDTH : 1,
        inverse: 1 / Math.max(usedZoom, 0.05),
      }
    })
    setLayout((current) => (
      current.length === next.length
      && current.every((item, index) => (
        item.id === next[index].id
        && item.left === next[index].left
        && item.top === next[index].top
        && item.width === next[index].width
        && item.pageLeft === next[index].pageLeft
        && item.pageTop === next[index].pageTop
        && item.innerWidth === next[index].innerWidth
        && item.innerHeight === next[index].innerHeight
        && item.side === next[index].side
        && item.scale === next[index].scale
        && item.inverse === next[index].inverse
      ))
        ? current
        : next
    ))
  }, [fields, inkPage, layoutReady, noteKey, pdf, sidePages])

  const measureRef = useRef(measure)
  measureRef.current = measure
  useLayoutEffect(() => { measure() }, [measure])

  // One observer for as long as the layer lives. A growing page converts the marks in the same frame, and an observer
  // that is made anew while the observers are being served cannot report the sheet any more: "ResizeObserver loop".
  useLayoutEffect(() => {
    const layer = layerRef.current
    const paper = layer?.closest('.unified-paper')
    if (!paper || typeof ResizeObserver === 'undefined') return
    // The observer runs after layout and before paint. Rendering the new
    // positions right there keeps a sheet that just took its page (a note
    // opening) from painting one frame of the old layout.
    const again = () => measureRef.current()
    const unwatch = watchPaperPages(paper, () => flushSync(again), again)
    window.addEventListener('resize', again)
    return () => {
      unwatch()
      window.removeEventListener('resize', again)
    }
  }, [])

  const layoutReadyRef = useRef(layoutReady)
  layoutReadyRef.current = layoutReady
  const inkPageRef = useRef(inkPage)
  inkPageRef.current = inkPage

  // A box without a basis (older desktop builds, moved on Android) is a fraction of the sheet's height, and
  // that height follows the editor's estimate of the typed text: it shifted a few px whenever the editor
  // measured more lines. Once the opened sheet is settled (its page is on it and its size held still), the
  // box is laid out from that sheet's basis, at exactly the place it was shown, for the rest of this open.
  // Opening stays read-only: the basis is written only with the owner's next edit of the note (a write on
  // open could race newer edits from another device through sync).

  // The owner edits the note: boxes without a basis are saved with the one they are shown with.
  useEffect(() => {
    if (pdf) return undefined
    const view = layerRef.current?.closest('.unified-note-view, .paper-view') ?? layerRef.current?.closest('.unified-paper')
    if (!view) return undefined
    return watchNoteEdits(view, () => {
      const key = noteKeyRef.current
      const basis = key ? shownBasisRef.current.get(key) : undefined
      if (basis === undefined) return
      const current = fieldsRef.current
      if (!current.length || current.every((field) => field.aspect !== undefined)) return
      const next = noteTextFieldsWithBasis(current, basis)
      if (next !== current) onRemapRef.current?.(next)
    })
  }, [pdf])

  useLayoutEffect(() => {
    const layer = layerRef.current
    if (!layer) return
    fitTextAreas(layer.querySelectorAll<HTMLTextAreaElement>('[data-note-text-field]'))
  }, [fields, layout])

  // A freshly placed box takes the keyboard at once, without scrolling the sheet.
  useLayoutEffect(() => {
    if (!focusId) return
    const node = layerRef.current?.querySelector<HTMLTextAreaElement>(`[data-note-text-field="${CSS.escape(focusId)}"]`)
    if (!node) return
    if (engineOf(focusId) === 'cm') {
      // The editor opens in this commit and takes the keyboard in its layout effect: the first key goes into it.
      entryRef.current = { id: focusId, caret: 'end' }
    } else {
      node.focus({ preventScroll: true })
    }
    setSelectedId(focusId)
    onFocusHandled?.()
  }, [focusId, fields, onFocusHandled, engineOf])

  // Leaving a box that stayed empty removes it again.
  useEffect(() => {
    const previous = previousSelectedRef.current
    previousSelectedRef.current = selectedId
    for (const key of [...engineRef.current.keys()]) if (key !== selectedId) engineRef.current.delete(key)
    if (!selectedId) entryRef.current = null
    if (!previous || previous === selectedId) return
    // The editor handed over its last keys while it closed; the list the layer renders from may not show them yet.
    const reported = reportedTextRef.current.get(previous)
    reportedTextRef.current.delete(previous)
    const field = fieldsRef.current.find((item) => item.id === previous)
    if (field && (reported ?? field.text).trim() === '') onRemove(previous)
    else if (field) onFinish?.()
  }, [selectedId, onRemove, onFinish])

  // A press anywhere outside a box (page, ink, toolbar) finishes the edit.
  useEffect(() => {
    if (!selectedId) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      // The size/colour popover of the toolbar is portalled to <body> (ToolbarMenu), so it is not inside
      // .note-text-field-toolbar in the DOM; a press on its slider or swatches must not deselect the box.
      if (target instanceof Element && target.closest('.note-text-field, .note-text-field-toolbar, .ftb-popover, .ftb-grid')) return
      // A press that a tool swallows (pen, touch) never moves focus, so the box would keep typing unseen.
      finishEditing()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [selectedId, finishEditing])

  // A box that is only shown has no keyboard focus, so its editor never sees Escape.
  useEffect(() => {
    if (!selectedId || !readOnly) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) finishEditing() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [selectedId, readOnly, finishEditing])

  useEffect(() => {
    if (selectedId && !fields.some((field) => field.id === selectedId)) setSelectedId(null)
  }, [fields, selectedId])

  // A composition that never ends (the box unmounts, or focus leaves first) must not block deselecting later boxes.
  useEffect(() => {
    if (!selectedId) composingRef.current = false
  }, [selectedId])
  useEffect(() => () => { composingRef.current = false }, [])

  const pageRects = (): NoteTextFieldPageRect[] => {
    const layer = layerRef.current
    if (!layer) return []
    const paper = layer.closest('.unified-paper') as HTMLElement | null
    const rects: NoteTextFieldPageRect[] = []
    const pages = pdf ? paper?.querySelectorAll<HTMLElement>('[data-pdf-page], [data-pdf-side-page]') : null
    if (pages && pages.length) {
      pages.forEach((node) => {
        const rect = node.getBoundingClientRect()
        const side = node.dataset.pdfSidePage !== undefined
        const page = Number(side ? node.dataset.pdfSidePage : node.dataset.pdfPage)
        rects.push({ page: Number.isSafeInteger(page) && page >= 1 ? page : 1, side, left: rect.left, top: rect.top, width: rect.width, height: rect.height })
      })
    } else {
      const rect = (paper ?? layer).getBoundingClientRect()
      rects.push({ page: 1, left: rect.left, top: rect.top, width: rect.width, height: rect.height })
    }
    return rects
  }

  /**
   * Placing a box: a click puts one there, a drag across the page sets its width (the dashed outline shows where it will be).
   * The box is placed when the pointer is released; the editor then opens with the caret in it.
   */
  const placeRef = useRef<{ pointerId: number; x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [ghost, setGhost] = useState<{ left: number; top: number; width: number; dragging: boolean } | null>(null)
  useEffect(() => {
    if (!placing) { placeRef.current = null; setGhost(null) }
  }, [placing])
  const PLACE_DRAG_PX = 6
  /** Outline of the box a release now would place, in layer px; null outside every page. */
  const ghostAt = (x0: number, y0: number, x1: number, y1: number, pressed: boolean) => {
    const layer = layerRef.current
    if (!layer) return null
    const rects = pageRects()
    const point = noteTextFieldPointFromRects(rects, Math.min(x0, x1), y0)
    const page = point ? rects.find((rect) => rect.page === point.page && Boolean(rect.side) === Boolean(point.side)) : undefined
    if (!point || !page) return null
    const dragging = pressed && Math.abs(x1 - x0) >= PLACE_DRAG_PX
    const fraction = dragging ? Math.min(0.92, Math.max(0.12, Math.abs(x1 - x0) / page.width)) : NOTE_TEXT_FIELD_DEFAULT_WIDTH
    const bounds = layer.getBoundingClientRect()
    const k = layer.offsetWidth > 0 ? bounds.width / layer.offsetWidth : 1
    const left = Math.min(x0, x1)
    return {
      point: { ...point, width: dragging ? fraction : undefined },
      ghost: { left: (left - bounds.left) / k, top: (y0 - bounds.top) / k, width: (fraction * page.width) / k, dragging },
    }
  }

  const handlePlace = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!placing || event.button > 0) return
    const target = event.target as HTMLElement | null
    if (target?.closest('.note-text-field')) return
    event.preventDefault()
    event.stopPropagation()
    placeRef.current = { pointerId: event.pointerId, x0: event.clientX, y0: event.clientY, x1: event.clientX, y1: event.clientY }
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setGhost(ghostAt(event.clientX, event.clientY, event.clientX, event.clientY, true)?.ghost ?? null)
  }

  const movePlace = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!placing) return
    const gesture = placeRef.current
    if (!gesture) {
      // Hovering (mouse, pen): the outline follows the pointer so it is clear what a click does.
      if (event.pointerType === 'touch') return
      setGhost(ghostAt(event.clientX, event.clientY, event.clientX, event.clientY, false)?.ghost ?? null)
      return
    }
    if (event.pointerId !== gesture.pointerId) return
    gesture.x1 = event.clientX
    gesture.y1 = event.clientY
    setGhost(ghostAt(gesture.x0, gesture.y0, gesture.x1, gesture.y1, true)?.ghost ?? null)
  }

  const endPlace = (event: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    const gesture = placeRef.current
    if (!gesture || event.pointerId !== gesture.pointerId) return
    placeRef.current = null
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    if (!commit) { setGhost(null); return }
    const placed = ghostAt(gesture.x0, gesture.y0, event.clientX, event.clientY, true)
    setGhost(null)
    if (placed) onPlace({ ...placed.point, aspect: sheetAspectNow() })
  }

  const sheetRatioNow = () => {
    const sheet = layerRef.current?.closest('.unified-paper') as HTMLElement | null
    return sheet && sheet.offsetWidth > 1 ? sheet.offsetHeight / sheet.offsetWidth : 0
  }

  /** Height/width of the sheet as laid out now; undefined on a PDF, whose boxes sit on pages. */
  const sheetAspectNow = () => {
    const ratio = pdf ? 0 : sheetRatioNow()
    return ratio > 0 ? clampAspect(ratio) : undefined
  }

  const beginMove = (field: NoteTextField, event: ReactPointerEvent<HTMLElement>) => {
    if (readOnly || event.button > 0) return
    // From where it is shown: `y` alone counts from the height the sheet had when the box was written.
    const basis = pdf ? undefined : field.aspect ?? (noteKey ? shownBasisRef.current.get(noteKey) : undefined)
    const shownY = basis === undefined ? field.y : noteTextFieldYOnSheet({ y: field.y, aspect: basis }, sheetRatioNow())
    const grab = noteTextFieldGrab(pageRects(), { ...field, y: shownY }, event.clientX, event.clientY)
    if (!grab) return
    event.preventDefault()
    event.stopPropagation()
    setSelectedId(field.id)
    beginSelectionLock(event.currentTarget)
    gestureRef.current = { kind: 'move', id: field.id, grab, startX: event.clientX, startY: event.clientY, moved: false, origin: { page: field.page, side: Boolean(field.side), x: field.x, y: field.y, aspect: field.aspect }, form: field.form }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const beginResize = (field: NoteTextField, event: ReactPointerEvent<HTMLElement>) => {
    if (readOnly || event.button > 0) return
    const box = layout.find((item) => item.id === field.id)
    event.preventDefault()
    event.stopPropagation()
    setSelectedId(field.id)
    beginSelectionLock(event.currentTarget)
    gestureRef.current = {
      kind: 'resize',
      id: field.id,
      startX: event.clientX,
      startWidth: field.width,
      pageWidth: box?.pageWidth ?? 1,
      origin: { width: field.width },
      form: field.form,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const applyGesture = (event: ReactPointerEvent<HTMLElement>, commit: boolean) => {
    const gesture = gestureRef.current
    if (!gesture) return
    const field = fieldsRef.current.find((item) => item.id === gesture.id)
    if (!field) return
    if (gesture.kind === 'move') {
      // Pressed and let go: the stored place stays as it is, also its basis.
      if (!gesture.moved && event.clientX === gesture.startX && event.clientY === gesture.startY) return
      const target = noteTextFieldMoveTarget(pageRects(), gesture.grab, event.clientX, event.clientY)
      if (!target) return
      const next = { ...target, aspect: sheetAspectNow() }
      if (next.page !== field.page || next.side !== Boolean(field.side) || Math.abs(next.x - field.x) > 1e-4 || Math.abs(next.y - field.y) > 1e-4) {
        gesture.moved = true
        onGeometry(gesture.id, next, commit)
      } else if (commit && gesture.moved) {
        onGeometry(gesture.id, next, true)
      }
      return
    }
    const host = layerRef.current?.closest('.unified-paper') as HTMLElement | null
    const zoom = host ? readUsedSheetZoom(host) : 1
    const delta = (event.clientX - gesture.startX) / Math.max(zoom, 0.01) / gesture.pageWidth
    onGeometry(gesture.id, { width: Math.min(gesture.startWidth + delta, 0.98 - field.x) }, commit)
  }

  const endGesture = (event: ReactPointerEvent<HTMLElement>) => {
    applyGesture(event, true)
    const gesture = gestureRef.current
    gestureRef.current = null
    endSelectionLock()
    if (!gesture) return
    if (gesture.kind === 'move' ? gesture.moved : event.clientX !== gesture.startX) onMoved?.(gesture.id, { ...gesture.origin, form: gesture.form })
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    const open = noteTextFieldEditor(gesture.id)
    // A table cell that has the keyboard keeps it.
    if (event.currentTarget.closest('.note-text-field')?.querySelector('.note-text-field-editor')?.contains(document.activeElement)) return
    if (open) open.focus()
    else {
      layerRef.current
        ?.querySelector<HTMLTextAreaElement>(`[data-note-text-field="${CSS.escape(gesture.id)}"]`)
        ?.focus({ preventScroll: true })
    }
  }

  /** The system took the pointer away (palm rejection, a touch gesture): the box goes back to where it was. */
  const cancelGesture = (event: ReactPointerEvent<HTMLElement>) => {
    const gesture = gestureRef.current
    gestureRef.current = null
    endSelectionLock()
    if (!gesture) return
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    onGeometry(gesture.id, gesture.origin, true)
  }

  const finish = (textarea: HTMLTextAreaElement) => {
    textarea.blur()
    setSelectedId(null)
  }

  /** Strg+Z right after a box was moved or made wider puts it back; the text typed before that is the step after. */
  const onBoxKeyCapture = (field: NoteTextField, event: ReactKeyboardEvent<HTMLElement>) => {
    const key = keyOf(event).toLowerCase()
    if (!(event.ctrlKey || event.metaKey) || event.altKey || (key !== 'z' && key !== 'y')) return
    if (!onStepMove?.(field.id, key === 'y' || event.shiftKey ? 'redo' : 'undo')) return
    event.preventDefault()
    event.stopPropagation()
  }

  const onKeyDown = (field: NoteTextField, event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    // Keys that belong to an input method (Esc closes the candidate list, Enter commits it) are not ours,
    // and the sheet's own shortcuts must not see them either.
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation()
      return
    }
    // AltGr arrives as ctrl+alt: those keys type characters (@ € { [ ]), they are not shortcuts.
    const mod = (event.ctrlKey || event.metaKey) && !event.altKey
    if (event.key === 'Escape' || (mod && event.key === 'Enter')) {
      event.preventDefault()
      event.stopPropagation()
      finish(event.currentTarget)
      return
    }
    // A box fitted to a form field: Tab / Shift+Tab walk through the fields of the PDF, Enter in a one-line
    // field goes on to the next one, and a tick is taken out with the keys that would clear it.
    if (field.form && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const position = layout.find((item) => item.id === field.id)
      const single = formIsSingleLine(field.form, position ? position.innerHeight / position.innerWidth : 1.414)
      const step = event.key === 'Tab' ? (event.shiftKey ? -1 : 1) : event.key === 'Enter' && !event.shiftKey && single ? 1 : 0
      if (field.form.kind === 'check' && [' ', 'Enter', 'Backspace', 'Delete'].includes(event.key)) {
        event.preventDefault()
        event.stopPropagation()
        onRemove(field.id)
        return
      }
      if (step) {
        event.preventDefault()
        event.stopPropagation()
        if (onFormStep?.(field, step)) return
        if (event.key === 'Enter') { finish(event.currentTarget); return }
        // No further field: on to the next text box of the note, like Tab between ordinary boxes.
        const next = adjacentNoteTextField(fields, field.id, step)
        if (next) focusField(next.id, 'all')
        else finish(event.currentTarget)
        return
      }
      // Plain text: no list or Markdown keys in a form field.
      if (!mod) event.stopPropagation()
      return
    }
    // Lists, checklists and quotes continue like in the note editor: Enter adds the next item (an empty item
    // ends the list), Backspace behind a marker removes it, Tab / Shift+Tab indent or outdent list items.
    if (!event.ctrlKey && !event.metaKey && !event.altKey) {
      const area = event.currentTarget
      const [start, end] = [area.selectionStart, area.selectionEnd]
      const plain = !event.shiftKey
      const keyEdit = event.key === 'Enter' && plain ? (text: string) => enterInTextField(text, start, end)
        : event.key === 'Backspace' && plain ? (text: string) => backspaceInTextField(text, start, end)
          : event.key === 'Tab' ? (text: string) => indentInTextField(text, start, end, event.shiftKey)
            : null
      const edit = keyEdit?.(area.value)
      if (edit && edit.text.length <= NOTE_TEXT_FIELD_MAX_CHARS) {
        event.preventDefault()
        event.stopPropagation()
        runTextFieldFormat(field, () => () => edit, onText, area)
        return
      }
    }
    // Worksheets: Tab / Shift+Tab walks through the answer boxes in reading order. Before the first
    // and after the last box Tab keeps its normal meaning.
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const next = adjacentNoteTextField(fields, field.id, event.shiftKey ? -1 : 1)
      if (next) {
        event.preventDefault()
        event.stopPropagation()
        focusField(next.id, 'all')
        return
      }
    }
    // Same shortcuts as the note editor (Strg+B / I / K): they write markdown around the selection.
    const shortcut = mod && !event.shiftKey ? ({ b: 'bold', i: 'italic', k: 'link' } as const)[keyOf(event).toLowerCase() as 'b' | 'i' | 'k'] : undefined
    if (shortcut) {
      event.preventDefault()
      event.stopPropagation()
      runTextFieldFormat(field, (area) => (start, end) => formatTextFieldText(area?.value ?? field.text, start, end, shortcut), onText, event.currentTarget)
      return
    }
    // Typing must never reach tool keys, delete or undo handlers of the sheet.
    if (!mod || ['z', 'y', 'a', 'c', 'v', 'x'].includes(keyOf(event).toLowerCase())) event.stopPropagation()
  }

  /** Keys typed in the editor of a box: the editor ran its own commands first; what is left must not reach the sheet. */
  const onEditorKeyDown = (field: NoteTextField, event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation()
      return
    }
    const mod = (event.ctrlKey || event.metaKey) && !event.altKey
    // Worksheets: Tab / Shift+Tab walks through the answer boxes in reading order (a list item indents instead, in the editor).
    if (event.key === 'Tab' && !event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const next = adjacentNoteTextField(fields, field.id, event.shiftKey ? -1 : 1)
      if (next) {
        event.preventDefault()
        event.stopPropagation()
        focusField(next.id, 'all')
        return
      }
    }
    // Typing must never reach tool keys, delete or undo handlers of the sheet.
    if (!mod || ['z', 'y', 'a', 'c', 'v', 'x'].includes(keyOf(event).toLowerCase())) event.stopPropagation()
  }

  return (
    <div
      ref={layerRef}
      className={`note-text-layer ${placing ? 'is-placing' : ''} ${readOnly ? 'is-read-only' : ''}`}
      onPointerDown={placing ? handlePlace : undefined}
      onPointerMove={placing ? movePlace : undefined}
      onPointerUp={placing ? (event) => endPlace(event, true) : undefined}
      onPointerCancel={placing ? (event) => endPlace(event, false) : undefined}
      onPointerLeave={placing ? () => { if (!placeRef.current) setGhost(null) } : undefined}
    >
      {placing && ghost && (
        <div className={`note-text-field-ghost ${ghost.dragging ? 'is-dragging' : ''}`} style={{ left: ghost.left, top: ghost.top, width: ghost.width, fontSize: `${readLastNoteTextFieldFontSize() * (layout[0]?.scale ?? 1)}px`, '--tf-inv': layout[0]?.inverse ?? 1 } as CSSProperties} aria-hidden="true">
          <span className="note-text-field-ghost-caption">{uiText('Klicken zum Setzen, Ziehen für die Breite, Esc zum Beenden', 'Click to place, drag for the width, Esc to cancel')}</span>
        </div>
      )}
      {fields.map((field) => {
        const position = layout.find((item) => item.id === field.id)
        const selected = selectedId === field.id
        const scale = position?.scale ?? 1
        const inverse = position?.inverse ?? 1
        const empty = field.text.trim() === ''
        const rendered = !selected && !empty
        const Editor = selected && !field.form ? loadedNoteTextFieldEditor() : null
        const editing = Boolean(Editor) && engineOf(field.id) === 'cm'
        const entry = entryRef.current
        const style = {
          left: position?.left ?? 0,
          top: position?.top ?? 0,
          width: position?.width ?? 180,
          opacity: position ? 1 : 0,
          ...(position ? {} : { pointerEvents: 'none' }),
          '--tf-inv': inverse,
          '--tf-ink': field.color ?? '#20222b',
        } as CSSProperties
        // Fitted to a form field of the PDF page: plain text at the exact size and baseline, no box chrome
        // that would shift it. Shown on its page only (not while the box waits for a place).
        if (field.form && pdf && position && !position.side) {
          const form = field.form
          const mono = form.kind === 'comb'
          const measureText = screenFormMeasure(Boolean(field.bold))
          const laid = layoutFormBox(
            formBoxPx(form, position.innerWidth, position.innerHeight, position.pageLeft, position.pageTop),
            field.text || ' ',
            measureText,
            screenBaselineShift(mono),
          )
          const fixed = form.kind === 'comb' || form.kind === 'check'
          const advance = mono ? measureText('0', laid.size, true) : 0
          const spacing = mono && laid.cell ? laid.cell - advance : 0
          return (
            <div
              key={field.id}
              className={`note-text-field is-form is-form-${form.kind} ${selected ? 'is-selected' : ''} ${empty ? 'is-empty' : ''}`}
              style={{ left: laid.left, top: laid.top, width: laid.width, '--tf-inv': inverse, '--tf-ink': field.color ?? '#20222b' } as CSSProperties}
              onKeyDownCapture={(event) => onBoxKeyCapture(field, event)}
              onFocus={() => setSelectedId(field.id)}
              onBlur={(event) => {
                const next = event.relatedTarget
                if (next instanceof Element && next.closest('.note-text-field-toolbar, .ftb-popover, .ftb-grid')) return
                if (next instanceof Node && !event.currentTarget.contains(next) && !composingRef.current) setSelectedId((current) => current === field.id ? null : current)
              }}
            >
              {form.kind !== 'check' && (
                <button
                  type="button"
                  tabIndex={-1}
                  className="note-text-field-move"
                  aria-label="Textfeld verschieben"
                  title="Textfeld verschieben"
                  onMouseDown={(event) => event.preventDefault()}
                  onPointerDown={(event) => beginMove(field, event)}
                  onPointerMove={(event) => applyGesture(event, false)}
                  onPointerUp={endGesture}
                  onPointerCancel={cancelGesture}
                >
                  <span aria-hidden="true" />
                </button>
              )}
              <textarea
                key="text"
                data-note-text-field={field.id}
                data-form-field={form.kind}
                data-form-fixed={fixed ? 'true' : undefined}
                aria-label={form.kind === 'check' ? 'Kästchen' : 'Formularfeld'}
                value={field.text}
                rows={1}
                wrap={form.kind === 'comb' ? 'off' : undefined}
                readOnly={readOnly || form.kind === 'check'}
                maxLength={form.kind === 'comb' ? Math.max(1, form.cells ?? 1) : NOTE_TEXT_FIELD_MAX_CHARS}
                spellCheck={false}
                style={{
                  fontSize: `${laid.size}px`,
                  lineHeight: `${laid.lineHeight}px`,
                  height: fixed ? `${laid.height}px` : undefined,
                  minHeight: `${laid.lineHeight}px`,
                  padding: mono ? `0 0 0 ${Math.max(0, spacing / 2)}px` : `0 ${laid.padX}px`,
                  letterSpacing: mono ? `${spacing}px` : undefined,
                  textAlign: form.kind === 'check' ? 'center' : laid.align,
                  fontWeight: field.bold ? 700 : 400,
                }}
                onChange={(event) => {
                  if (form.kind === 'check') return
                  const value = form.kind === 'comb'
                    ? Array.from(event.target.value.replace(/\s+/gu, ' ')).slice(0, Math.max(1, form.cells ?? 1)).join('')
                    : event.target.value
                  onText(field.id, value)
                }}
                onClick={form.kind === 'check' && !readOnly ? (event) => { event.preventDefault(); onRemove(field.id) } : undefined}
                onCompositionStart={() => { composingRef.current = true }}
                onCompositionEnd={(event) => {
                  composingRef.current = false
                  const wrap = event.currentTarget.closest('.note-text-field')
                  if (wrap && !wrap.contains(document.activeElement)) setSelectedId((current) => current === field.id ? null : current)
                }}
                onKeyDown={(event) => onKeyDown(field, event)}
                onPointerDown={(event) => event.stopPropagation()}
              />
            </div>
          )
        }
        return (
          <div
            key={field.id}
            data-side={position?.side || undefined}
            data-fold-key={foldKey ? boxHeadingFoldKey(foldKey, field.id) : undefined}
            className={`note-text-field ${selected ? 'is-selected' : ''} ${empty ? 'is-empty' : ''} ${rendered ? 'is-rendered' : ''}`}
            style={style}
            onKeyDownCapture={(event) => onBoxKeyCapture(field, event)}
            onFocus={(event) => {
              // Tabbing to a link or checkbox of the rendered text does not start an edit.
              if (event.target instanceof Element && event.target.closest('.note-text-field-render')) return
              setSelectedId(field.id)
            }}
            onBlur={(event) => {
              const next = event.relatedTarget
              // Focus moving into the toolbar or its menus (formula fields, size slider) keeps the box selected.
              if (next instanceof Element && next.closest('.note-text-field-toolbar, .ftb-popover, .ftb-grid')) return
              if (next instanceof Node && !event.currentTarget.contains(next) && !composingRef.current) setSelectedId((current) => current === field.id ? null : current)
            }}
          >
            <button
              type="button"
              tabIndex={-1}
              className="note-text-field-move"
              aria-label="Textfeld verschieben"
              title="Textfeld verschieben"
              onMouseDown={(event) => event.preventDefault()}
              onPointerDown={(event) => beginMove(field, event)}
              onPointerMove={(event) => applyGesture(event, false)}
              onPointerUp={endGesture}
              onPointerCancel={cancelGesture}
            >
              <span aria-hidden="true" />
            </button>
            {editing && Editor && (
              <div
                className={`note-text-field-editor ${empty ? 'is-empty' : ''}`}
                data-note-text-field-editor={field.id}
                data-snapshot={empty ? undefined : 'hide'}
                style={{ fontSize: `${field.fontSize * scale}px`, minHeight: `${MIN_BOX_HEIGHT}em`, fontWeight: field.bold ? 700 : 400 }}
                onKeyDown={(event) => onEditorKeyDown(field, event)}
                onCompositionStart={() => { composingRef.current = true }}
                onCompositionEnd={(event) => {
                  composingRef.current = false
                  const wrap = event.currentTarget.closest('.note-text-field')
                  if (wrap && !wrap.contains(document.activeElement)) setSelectedId((current) => current === field.id ? null : current)
                }}
                onPointerDown={(event) => event.stopPropagation()}
              >
                <Editor
                  id={field.id}
                  text={field.text}
                  settings={settings}
                  notePath={notePath ?? ''}
                  historyKey={`${noteKey ?? ''}#${field.id}`}
                  foldKey={foldKey ? boxHeadingFoldKey(foldKey, field.id) : undefined}
                  caret={entry?.id === field.id ? entry.caret : 'end'}
                  table={entry?.id === field.id ? entry.table : undefined}
                  onChange={reportText}
                  onEscape={finishEditing}
                  onOpenLink={openLink}
                  readOnly={readOnly}
                />
              </div>
            )}
            {/* The same key as in a form field: a new one is drawn as a plain box until it is measured, and keeps its input and the keyboard. */}
            <textarea
              key="text"
              data-note-text-field={field.id}
              data-snapshot={empty ? undefined : 'hide'}
              value={field.text}
              rows={1}
              readOnly={readOnly}
              maxLength={NOTE_TEXT_FIELD_MAX_CHARS}
              placeholder="Text eingeben …"
              spellCheck
              hidden={editing}
              tabIndex={editing ? -1 : undefined}
              style={{
                fontSize: `${field.fontSize * scale}px`,
                minHeight: `${MIN_BOX_HEIGHT}em`,
                fontWeight: field.bold ? 700 : 400,
                ...(editing ? { display: 'none' } : {}),
              }}
              onChange={(event) => {
                fitTextArea(event.currentTarget)
                onText(field.id, event.target.value)
              }}
              onCompositionStart={() => { composingRef.current = true }}
              onCompositionEnd={(event) => {
                composingRef.current = false
                // Focus may have left while the composition was open: the blur that was ignored then is due now.
                const wrap = event.currentTarget.closest('.note-text-field')
                if (wrap && !wrap.contains(document.activeElement)) setSelectedId((current) => current === field.id ? null : current)
              }}
              onKeyDown={(event) => onKeyDown(field, event)}
              onPointerDown={(event) => event.stopPropagation()}
            />
            {!empty && (
              <div
                className="note-text-field-render"
                data-snapshot="show"
                data-i18n-ignore
                style={{
                  fontSize: `${field.fontSize * scale}px`,
                  minHeight: `${MIN_BOX_HEIGHT}em`,
                  fontWeight: field.bold ? 700 : 400,
                }}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => startEditing(field.id, event.currentTarget, event.clientX, event.clientY, event.target)}
              >
                <NoteTextFieldMarkdown
                  text={field.text}
                  onToggleTask={(line) => toggleTask(field.id, line)}
                  onOpenLink={openLink}
                  notePath={notePath}
                  foldKey={foldKey ? boxHeadingFoldKey(foldKey, field.id) : undefined}
                  editing={editing}
                  vaultLinks={Boolean(onOpenLink)}
                />
              </div>
            )}
            <button
              type="button"
              tabIndex={-1}
              className="note-text-field-resize"
              aria-label="Textfeldbreite ändern"
              title="Textfeldbreite ändern"
              onMouseDown={(event) => event.preventDefault()}
              onPointerDown={(event) => beginResize(field, event)}
              onPointerMove={(event) => applyGesture(event, false)}
              onPointerUp={endGesture}
              onPointerCancel={cancelGesture}
            >
              <span aria-hidden="true" />
            </button>
          </div>
        )
      })}
    </div>
  )
}
