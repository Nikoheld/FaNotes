import { forwardRef, lazy, Suspense, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot, type Root as ReactRoot } from 'react-dom/client'
import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/latin-600.css'
import {
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete'
import {
  defaultKeymap,
  history,
  historyKeymap,
  isolateHistory,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from '@codemirror/commands'
import { insertNewlineContinueMarkupCommand, markdown } from '@codemirror/lang-markdown'
import { desktopThemeUsable, useDesktopTheme } from '../lib/desktopTheme'
import { foldKeysForLines, linesForFoldKeys, recallHeadingFolds, recallKeptHeadingFolds, rememberHeadingFolds } from '../lib/headingFolds'
import {
  bracketMatching,
  defaultHighlightStyle,
  ensureSyntaxTree,
  foldEffect,
  foldGutter,
  foldKeymap,
  foldable,
  foldedRanges,
  HighlightStyle,
  unfoldEffect,
  indentOnInput,
  syntaxTree,
  syntaxHighlighting,
} from '@codemirror/language'
import {
  Compartment,
  Facet,
  Prec,
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
  Transaction,
  type Extension,
  type ChangeSet,
  type Range,
  type TransactionSpec,
} from '@codemirror/state'
import {
  crosshairCursor,
  Decoration,
  drawSelection,
  dropCursor,
  EditorView,
  gutters,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  placeholder,
  rectangularSelection,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type KeyBinding,
  type ViewUpdate,
} from '@codemirror/view'
import { editorDefaultKeymap, editorSearchKeymap, rememberHistoryState, restoreHistoryState } from '../lib/editorHistoryCache'
import { listTabCommand } from '../lib/listIndent'
import { HeldTyping } from '../lib/heldTyping'
import { typeHeldKeys } from '../lib/heldKeys'
import { recallNoteCaret, rememberNoteCaret } from '../lib/noteCaretMemory'
import { closeSearchPanel, highlightSelectionMatches, openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { wikiLinkExtension } from '../lib/cmWikiLinkParser'
import { boxTableToolbar } from '../lib/boxTableToolbar'
import { cachedVaultImageUrl, imageCacheKey, readVaultImageUrl, rememberImageUrl, vaultImageLine } from '../lib/vaultImages'
import { isCodeBlockAt, linkOpening, openLinkAtCursor, openLinkFacet } from '../lib/cmLinkOpening'
import { isExternalNotePath } from '../lib/externalNote'
import { bareUrlsIn } from '../lib/hyperlinks'
import { docFlags, primeDocFlags } from '../lib/cmDocFlags'
import { TableWidget, flushTableEdits, formatTableCell, focusTableCell, tableBlocksOf, tableWidgetState } from './markdownTableWidget'
import { newTableText } from '../lib/markdownTable'
import { htmlTableToMarkdown } from '../lib/markdownTableDom'
import { htmlToMarkdown } from '../lib/htmlToMarkdown'
import { imageCandidates, isLocalImageSource } from '../lib/noteImagePaths'
import { createEditorFindPanel, openFindAndReplace } from '../lib/editorFindBar'
import { touchSelection } from '../lib/cmTouchSelection'
import type { AppSettings, DetectedTextLanguage } from '../types'
import type { EditActivity } from '../lib/pageStats'
import { createTrailingValueScheduler, type TrailingValueScheduler } from '../lib/trailingValueScheduler'
import {
  captureGhostTextAroundLock,
  ghostTextDiagnosticFields,
  applyPaperArrowNavigation,
  handlePaperEditorScroll,
  invalidatePaperEditorScrollSeal,
  lockPaperEditorScrollIfNeeded,
  lockPaperViewportScrollStayPut,
  PAPER_EDITOR_FLING_HOLD_FRAMES,
  paperEditorScrollSealed,
  resolvePaperCaretScroller,
  sealNestedEditorScroll,
  tickPaperViewportEditorScrollHold,
} from '../lib/paperCaretScroll'
import { bindPaperNoteText } from '../lib/noteTextStay'
import { buildTextMotionDiagnosticEvent, recordTextMotionDiagnostic } from '../lib/bugReport'
import { revealDocumentLine } from '../lib/noteOutline'
import { announcePaperCameraMoved } from '../lib/paperViewMemory'
import { fenceIsOpen, isFenceLine, liveMathPairs, toggleTaskLine } from '../lib/noteEveryday'
import { clientYFromTextAnchor, registerPaperTextAnchorProvider, textAnchorFromView } from '../lib/paperTextAnchor'
import { editorLineEndings, outsideUpdate, withOpenEnd } from '../lib/outsideText'
import { caretAfterLineFormat, formatLines, type LineFormat } from '../lib/lineFormat'
import { minimalReplacement } from '../lib/textReplacement'
import { inkMarkerBypass, inkMarkerExtension, repairInkMarkers, snapOutOfInkMarkers } from '../lib/inkMarkers'
import { translateUiText, uiText } from '../i18n'
import { analyzeLine, linkAddressAt, noteMarkdownExtensions, type FormatKind, type LineInfo } from '../lib/wordFormat'
import {
  FANOTES_MARKDOWN_MIME,
  activeActions,
  applyFormatsToRange,
  editorFormatStore,
  formatSelection,
  isWordMode,
  pendingFormatField,
  richPasteAnnotation,
  selectionHtml,
  selectionMarkdown,
  selectionPlainText,
  showMarksFacet,
  toggleFormat,
  wordBackspace,
  wordCharLeft,
  wordCharRight,
  wordDelete,
  wordLinkEnter,
  wordEditAnnotation,
  wordEditingState,
  wordGroupLeft,
  wordGroupRight,
  wordSelectCharLeft,
  wordSelectCharRight,
  wordSelectGroupLeft,
  wordSelectGroupRight,
  type PendingFormat,
} from '../lib/wordEditing'
import { primeSpellingCorrections, rerunSpellingCheck, setLanguageProfile, spellingCorrections, warmSpellingLanguages } from '../lib/spellingCorrections'
import { languageTag } from '../lib/languageDetect'
import { findStudyBlocks, hashText, STUDY_KIND_LABELS, type StudyBlockRef, type StudyKind } from '../lib/study/blocks'
import { hydrateVaultImages } from '../lib/study/imageTools'
import { readStudyBlock, renderStudyBlockHtml } from '../lib/study/registry'
import { keyOf } from '../lib/shortcutGuards'
import { guardEditorFocus, personIsInField, textEditorArrived, traceHandoff, typingNotTaken, type HeldKey } from '../lib/editorHandoff'

const LazyMarkdownPreview = lazy(() => import('./MarkdownPreview').then((module) => ({
  default: module.MarkdownPreview,
})))

let mathRendererPromise: Promise<typeof import('katex')> | null = null

function loadMathRenderer() {
  mathRendererPromise ??= Promise.all([
    import('katex'),
    import('katex/dist/katex.min.css'),
  ]).then(([module]) => module)
  const pending = mathRendererPromise
  // A failed import is not kept: the next widget tries again.
  pending.catch(() => { if (mathRendererPromise === pending) mathRendererPromise = null })
  return pending
}

export type MarkdownEditorSettings = Pick<
  AppSettings,
  | 'theme'
  | 'editorFont'
  | 'editorFontSize'
  | 'lineHeight'
  | 'showLineNumbers'
  | 'spellcheck'
  | 'autocorrect'
> & Partial<Pick<AppSettings, 'showFormattingMarks'>>

/** The default colours, but a heading carries no underline: only a link does. */
const noteHighlightStyle = HighlightStyle.define(defaultHighlightStyle.specs.map((spec) => (
  spec.textDecoration === 'underline' && spec.fontWeight === 'bold' ? { ...spec, textDecoration: 'none' } : spec
)))

const WORD_CHARACTER = /[\p{L}\p{N}]/u
const WORD_BOUNDARY = /^[\s.,;:!?)\]}»“"'…]+$/u

const editActivityKind = (transaction: Transaction): EditActivity['kind'] | null => {
  if (transaction.isUserEvent('input.autocorrect')) return 'autocorrect'
  if (transaction.isUserEvent('input.complete')) return 'suggestion'
  if (transaction.isUserEvent('input.paste') || transaction.isUserEvent('input.drop')) return 'paste'
  if (transaction.isUserEvent('input')) return 'type'
  if (transaction.isUserEvent('delete')) return 'delete'
  if (transaction.isUserEvent('undo')) return 'undo'
  if (transaction.isUserEvent('redo')) return 'redo'
  if (transaction.isUserEvent('move') || transaction.isUserEvent('select')) return 'other'
  // Programmatic edits (formatting toolbar, inserted ink markdown) are not typing.
  return transaction.annotation(Transaction.userEvent) ? 'other' : null
}

/** Counts what one user transaction did to the document, for the page statistics. */
export const editActivityFromTransaction = (transaction: Transaction): EditActivity | null => {
  if (!transaction.docChanged) return null
  const kind = editActivityKind(transaction)
  if (!kind) return null
  let inserted = 0
  let deleted = 0
  let wordsCompleted = 0
  let lineBreaks = 0
  transaction.changes.iterChanges((fromA, toA, _fromB, _toB, text) => {
    inserted += text.length
    deleted += toA - fromA
    if (kind !== 'type') return
    const typed = text.toString()
    for (let index = 0; index < typed.length; index += 1) if (typed.charCodeAt(index) === 10) lineBreaks += 1
    // A boundary typed right behind a word character finishes that word.
    if (WORD_BOUNDARY.test(typed) && fromA > 0) {
      const before = transaction.startState.doc.sliceString(fromA - 1, fromA)
      if (WORD_CHARACTER.test(before)) wordsCompleted += 1
    }
  })
  return { kind, inserted, deleted, wordsCompleted, lineBreaks }
}

export type MarkdownEditorProps = {
  content: string
  onChange: (content: string) => void
  onSave: (content: string) => void | Promise<void>
  settings: MarkdownEditorSettings
  /** Changing this value requests focus without remounting the editor. */
  focusToken?: string | number
  className?: string
  ariaLabel?: string
  readOnly?: boolean
  /** Uses the single paper-like live editor instead of a theme-colored source pane. */
  paperMode?: boolean
  /** Reports the locally detected keyboard-text language. */
  onLanguageDetected?: (language: DetectedTextLanguage) => void
  /** Reports every user edit for the note's quiet statistics (typed, pasted, deleted, undone …). */
  onEditActivity?: (activity: EditActivity) => void
  /** Note path: folded headings are remembered under it (local profile data, not in the note) and restored on open. */
  foldKey?: string
  /** A shared note open for live co-editing: the text, the others' cursors and a per-user undo come from it. */
  liveNote?: import('../lib/collab/liveNotes').LiveNote | null
  /** The shared note is being joined (it is `readOnly` meanwhile): the editor keeps focus and caret, and what is typed goes in after the join. */
  joining?: boolean
  /** False when this person may only read the shared note. */
  mayWrite?: boolean
  /** Text typed while the note was being joined that this person may not add to the shared text: keep it as a copy. */
  onLiveTypedAside?: (text: string, path: string) => void
  /** A key began to wait (lib/heldTyping.ts). */
  onTypingHeld?: () => void
  /** Vault path of the note: relative image paths resolve against its folder. */
  notePath?: string
  /** Follows a clicked link (web address or note link). Read once on mount; without it links stay inert. */
  onOpenLink?: (href: string) => void
  /**
   * A text box on a sheet or PDF page (components/NoteTextFieldEditor.tsx): the same editor with the same live preview, tables,
   * lists, math, links, spelling and undo, without what only a whole note has (line numbers, the remembered caret, the
   * sheet's scroll anchoring, ink anchors, study blocks). Fixed when the editor mounts.
   */
  embedded?: {
    /** Escape leaves the box (an open find panel closes first). */
    onEscape: () => void
    /** Where the caret goes on mount: an offset in the text, or 'all' / 'end'. */
    caret: number | 'all' | 'end'
    /** The box's undo history is kept (in memory) under this key while another box or the sheet has the keyboard. */
    historyKey: string
    /** A box holds at most this many characters. */
    maxChars: number
    placeholder: string
    /** Opened by a click on a cell of a table: that cell takes the keyboard (the table stays a table, not source). */
    table?: { offset: number; row: number; column: number; x: number; y: number }
  }
  /** Asked before the editor's own undo or redo; true when the step was one of the whole note (an inserted note). */
  onHistoryStep?: (direction: 'undo' | 'redo') => boolean
  /** Something was typed, pasted or formatted (no undo, no redo, no text from outside). */
  onNewStep?: () => void
}

export type MarkdownFormatAction =
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'heading4'
  | 'heading5'
  | 'heading6'
  | 'bold'
  | 'italic'
  | 'strike'
  | 'underline'
  | 'highlight'
  | 'subscript'
  | 'superscript'
  | 'inlineCode'
  | 'link'
  | 'quote'
  | 'bulletList'
  | 'numberedList'
  | 'checklist'
  | 'codeBlock'
  | 'table'
  /** A new table of the given size: `table:<rows>x<columns>`. */
  | `table:${number}x${number}`
  | 'mathBlock'
  | 'details'
  | 'horizontalRule'

export type MarkdownEditorHandle = {
  format: (action: MarkdownFormatAction) => boolean
  focus: () => void
  /**
   * The person goes on typing in a note they have just named: the caret goes to the end of its text (below the heading, when it
   * ends with one) and what `take` returns is typed there. False when this editor is not that of `path` or the note
   * cannot be written in yet; `take` is not called then.
   */
  continueAtEnd: (path: string, take: () => HeldKey[]) => boolean
  flushChanges: () => void
  /** For leaving, saving or closing the note: ends the wait of keys typed while it is being joined, then `flushChanges`. */
  settleHeldTyping: () => void
  /** The text with the keys that still wait typed into it; they go on waiting. Null when none do. */
  textWithHeldTyping: () => string | null
  revealLine: (line: number) => boolean
  /** `revealLine`, and pans the paper so the line is near the top (a followed heading link). */
  showLine: (line: number) => boolean
  /** 0-based line that sits at a client y (px, already divided by the sheet zoom by the caller); null without a view. */
  lineAtClientY: (clientY: number, zoom?: number) => number | null
  foldHeading: (line: number, collapsed: boolean) => boolean
  /** Ranges CodeMirror currently hides. A canvas PDF restores these after the sections open. */
  captureFolds: () => Array<{ from: number; to: number }>
  restoreFolds: (ranges: readonly { from: number; to: number }[]) => void
  /** Programmatic access used by add-ons; every call goes through a normal editor transaction. */
  getText: () => string | null
  /** Reads the coalescer and IME composition without flushing them. */
  changesPending: () => { coalescer: boolean; composing: boolean }
  getSelection: () => { from: number; to: number; text: string; line: number } | null
  insertText: (text: string, where: 'cursor' | 'start' | 'end' | 'line-end') => boolean
  replaceSelection: (text: string) => boolean
  /**
   * Applies several edits as ONE transaction (one undo step). `expected` is the document the positions refer to:
   * when the note changed in the meantime nothing is applied and false is returned.
   */
  applyChanges: (changes: ReadonlyArray<{ from: number; to: number; insert: string }>, expected?: string) => boolean
  /** Undoes the last editor transaction (the editor's own undo step). */
  undo: () => boolean
  /** How many steps the editor can take back and bring back. */
  historyDepth: () => { undo: number; redo: number } | null
  /** Inserts at the document position under a screen point (a note dragged from the tree); false when the point is outside this editor. */
  insertTextAtPoint: (text: string, x: number, y: number) => boolean
  /** Inserts at a document offset without moving the caret away from the user's text (a marker line for an inserted PDF). */
  insertAtOffset: (text: string, at: number) => boolean
  /** The document offset under a screen point; null when the point is outside this editor. */
  offsetAtPoint: (x: number, y: number) => number | null
  setText: (text: string) => boolean
  /** The edits that highlight the selected words, or take their highlight off; made here, applied by whoever owns the note (a read-only view). */
  highlightChanges: () => Array<{ from: number; to: number; insert: string }> | null
  /** Opens the find bar with the cursor in it. */
  openFind: () => boolean
  /** Turn the selected lines into tasks, or tick the tasks that are already there. */
  toggleTasks: () => boolean
}

function commitEditorChange(
  view: EditorView,
  from: number,
  to: number,
  insert: string,
  selectionFrom: number,
  selectionTo = selectionFrom,
) {
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.single(selectionFrom, selectionTo),
    scrollIntoView: true,
  })
  view.focus()
  return true
}

/**
 * Word-like inline formatting: toggles the format on the selection (removing it when all of it
 * already has it), or switches it on for the next typed text when nothing is selected.
 */
function runInlineToggle(view: EditorView, kind: Exclude<FormatKind, 'link'>) {
  const handled = toggleFormat(kind)(view)
  view.focus()
  editorFormatStore.publish(activeActions(view.state))
  return handled
}

function wrapSelection(view: EditorView, before: string, after: string, placeholder: string) {
  const { from, to } = view.state.selection.main
  const selected = view.state.sliceDoc(from, to)
  const body = selected || placeholder
  return commitEditorChange(
    view,
    from,
    to,
    `${before}${body}${after}`,
    from + before.length,
    from + before.length + body.length,
  )
}

function insertTemplate(view: EditorView, template: string, placeholder: string) {
  const { from, to } = view.state.selection.main
  const selected = view.state.sliceDoc(from, to)
  const body = selected || placeholder
  // As a function: `$$` or `$&` in the text is no replacement pattern.
  const insert = template.replace('{{selection}}', () => body)
  const selectionOffset = template.indexOf('{{selection}}')
  return commitEditorChange(
    view,
    from,
    to,
    insert,
    from + selectionOffset,
    from + selectionOffset + body.length,
  )
}

/** A block button of the formatting bar on the lines of the selection (lib/lineFormat.ts). The caret stays at its letter,
 *  and the press is one undo step of its own. */
function formatSelectedLines(view: EditorView, action: LineFormat) {
  const { state } = view
  const { anchor, head, from, to } = state.selection.main
  const first = state.doc.lineAt(from).number
  const end = state.doc.lineAt(to)
  const last = to > from && to === end.from ? end.number - 1 : end.number
  const before: string[] = []
  for (let number = 1; number < first; number += 1) before.push(state.doc.line(number).text)
  const lines: string[] = []
  for (let number = first; number <= last; number += 1) lines.push(state.doc.line(number).text)
  const next = formatLines(lines, action, fenceIsOpen(before))
  const changes: Array<{ from: number; to: number; insert: string }> = []
  const starts: number[] = []
  let delta = 0
  next.forEach((text, index) => {
    const line = state.doc.line(first + index)
    starts.push(line.from + delta)
    // Only the start of a line changes: what stands behind it (and its place in a shared note) is not written again.
    let kept = 0
    while (kept < text.length && kept < line.length && text[text.length - 1 - kept] === line.text[line.length - 1 - kept]) kept += 1
    if (text !== line.text) changes.push({ from: line.from, to: line.to - kept, insert: text.slice(0, text.length - kept) })
    delta += text.length - line.length
  })
  const place = (position: number) => {
    const line = state.doc.lineAt(position)
    const index = line.number - first
    return index < next.length ? starts[index] + caretAfterLineFormat(line.text, next[index], position - line.from) : position + delta
  }
  if (changes.length) view.dispatch({ changes, selection: EditorSelection.single(place(anchor), place(head)), userEvent: 'format', annotations: [wordEditAnnotation.of(true), isolateHistory.of('full')], scrollIntoView: true })
  view.focus()
  editorFormatStore.publish(activeActions(view.state))
  return true
}

function toggleTasksInView(view: EditorView) {
  if (view.state.readOnly) return false
  const { from, to } = view.state.selection.main
  const start = view.state.doc.lineAt(from)
  const endPos = to > from && to === view.state.doc.lineAt(to).from ? to - 1 : to
  const end = view.state.doc.lineAt(Math.max(from, endPos))
  const before: string[] = []
  for (let number = 1; number < start.number; number += 1) before.push(view.state.doc.line(number).text)
  let fence = fenceIsOpen(before)
  const changes: { from: number; to: number; insert: string }[] = []
  let cursor = end.to
  let delta = 0
  for (let number = start.number; number <= end.number; number += 1) {
    const line = view.state.doc.line(number)
    let next = line.text
    if (isFenceLine(line.text)) fence = !fence
    else if (!fence) next = toggleTaskLine(line.text)
    if (next !== line.text) changes.push({ from: line.from, to: line.to, insert: next })
    if (number === end.number) cursor = line.from + delta + next.length
    delta += next.length - line.text.length
  }
  if (!changes.length) return true
  view.dispatch({
    changes,
    selection: EditorSelection.cursor(cursor),
    scrollIntoView: true,
  })
  view.focus()
  return true
}

/** Inserts an empty pipe table at the selection, with a blank line on both sides, and moves into its first cell. */
export function insertTable(view: EditorView, rows: number, columns: number) {
  const { state } = view
  const { from, to } = state.selection.main
  const selected = state.sliceDoc(from, to).replace(/\s*\n\s*/gu, ' ').trim()
  const first = state.doc.lineAt(from)
  const last = state.doc.lineAt(to)
  const table = newTableText(rows, columns, selected)
  const atLineStart = from === first.from
  const before = from === 0 ? '' : atLineStart ? (state.doc.line(first.number - 1).text.trim() ? '\n' : '') : '\n\n'
  const restOfLine = state.sliceDoc(to, last.to).trim()
  const nextLine = last.number < state.doc.lines ? state.doc.line(last.number + 1).text : null
  const after = restOfLine ? '\n\n' : nextLine === null ? '\n' : nextLine.trim() ? '\n' : ''
  const insert = `${before}${table}${after}`
  const tableFrom = from + before.length
  const tableEnd = tableFrom + table.length
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.cursor(tableEnd + (restOfLine ? 2 : 1)),
    scrollIntoView: true,
    userEvent: 'table.edit',
  })
  window.requestAnimationFrame(() => { focusTableCell(view, tableFrom, 0, 0) })
  return true
}

export function applyMarkdownFormat(view: EditorView, action: MarkdownFormatAction) {
  const sized = /^table:(\d+)x(\d+)$/u.exec(action)
  if (sized) return insertTable(view, Number(sized[1]), Number(sized[2]))
  if (view.state.readOnly) return false
  switch (action) {
    case 'heading1':
    case 'heading2':
    case 'heading3':
    case 'heading4':
    case 'heading5':
    case 'heading6':
    case 'quote':
    case 'bulletList':
    case 'numberedList':
    case 'checklist': return formatSelectedLines(view, action)
    case 'bold': return runInlineToggle(view, 'strong')
    case 'italic': return runInlineToggle(view, 'emphasis')
    case 'strike': return runInlineToggle(view, 'strike')
    case 'underline': return runInlineToggle(view, 'underline')
    case 'highlight': return runInlineToggle(view, 'mark')
    case 'subscript': return runInlineToggle(view, 'sub')
    case 'superscript': return runInlineToggle(view, 'sup')
    case 'inlineCode': {
      const { from, to } = view.state.selection.main
      return view.state.sliceDoc(from, to).includes('\n')
        ? insertTemplate(view, '\n```\n{{selection}}\n```\n', 'Code')
        : runInlineToggle(view, 'code')
    }
    case 'link': {
      const { from, to } = view.state.selection.main
      // In a link already: its address, to change it.
      const info = analyzeLine(view.state, view.state.doc.lineAt(from))
      const inside = info.spans.find((span) => !span.loose && span.kind === 'link' && span.close.startsWith('](') && from >= span.from && to <= span.to)
      if (inside) {
        view.dispatch({ selection: EditorSelection.single(inside.closeFrom + 2, inside.to - 1), scrollIntoView: true })
        view.focus()
        return true
      }
      const label = view.state.sliceDoc(from, to) || translateUiText('Linktext')
      // A selected address is the target; its text can be typed over at once.
      if (/^https?:\/\/\S+$/iu.test(label)) return commitEditorChange(view, from, to, `[${label}](${label})`, from + 1, from + 1 + label.length)
      const url = 'https://'
      const insert = `[${label}](${url})`
      return commitEditorChange(view, from, to, insert, from + insert.length - url.length - 1, from + insert.length - 1)
    }
    case 'codeBlock': return insertTemplate(view, '\n```\n{{selection}}\n```\n', 'Code')
    case 'table': return insertTable(view, 3, 3)
    case 'mathBlock': return insertTemplate(view, '\n$$\n{{selection}}\n$$\n', 'f(x) = x^2')
    case 'details': return insertTemplate(view, `\n<details>\n<summary>${translateUiText('Titel')}</summary>\n\n{{selection}}\n\n</details>\n`, translateUiText('Einklappbarer Inhalt'))
    case 'horizontalRule': return insertTemplate(view, '\n\n---\n\n{{selection}}', '')
    default: return false
  }
}

function useSystemDarkMode() {
  const [isDark, setIsDark] = useState(() =>
    typeof window === 'undefined'
      ? true
      : window.matchMedia('(prefers-color-scheme: dark)').matches,
  )

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const update = (event: MediaQueryListEvent) => setIsDark(event.matches)
    setIsDark(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  return isDark
}

class TextWidget extends WidgetType {
  constructor(readonly text: string, readonly className: string) { super() }
  eq(other: TextWidget) { return other.text === this.text && other.className === this.className }
  toDOM() {
    const node = document.createElement('span')
    node.className = this.className
    node.textContent = this.text
    return node
  }
}

/**
 * Reads the pictures of a note that is about to open (the open waits for
 * this, capped), so its first frame lays them out at their size.
 */
export const prepareNoteImages = async (notePath: string, markdown: string) => {
  if (typeof window === 'undefined' || typeof window.fanotes?.readAssetDataUrl !== 'function' || !markdown.includes('![')) return
  const sources = new Set<string>()
  for (const line of markdown.split('\n')) {
    const image = vaultImageLine(line)
    if (image) sources.add(image.source)
    if (sources.size >= 12) break
  }
  await Promise.all([...sources].map(async (source) => {
    const key = imageCacheKey(notePath, source)
    if (cachedVaultImageUrl(key) !== undefined) return
    try {
      rememberImageUrl(key, await readVaultImageUrl(source, notePath))
    } catch {
      // Shown as missing by the editor, as before.
    }
  }))
}

/** A whole-line `![alt](vault/path.png)` drawn as the picture itself; the source shows while the caret is on the line. */
class ImageWidget extends WidgetType {
  constructor(readonly alt: string, readonly source: string, readonly notePath: string) { super() }
  eq(other: ImageWidget) { return other.alt === this.alt && other.source === this.source && other.notePath === this.notePath }
  toDOM(view: EditorView) {
    const frame = document.createElement('div')
    frame.className = 'cm-live-image'
    const image = document.createElement('img')
    image.alt = this.alt
    image.draggable = false
    image.dataset.mdPicture = this.source
    image.addEventListener('load', () => view.requestMeasure())
    image.addEventListener('error', () => { frame.textContent = this.alt || 'Bild nicht gefunden'; frame.classList.add('is-missing'); view.requestMeasure() })
    frame.append(image)
    const key = imageCacheKey(this.notePath, this.source)
    const cached = cachedVaultImageUrl(key)
    if (cached !== undefined) {
      // Painted in the frame that lays it out.
      image.decoding = 'sync'
      image.src = cached
      return frame
    }
    image.decoding = 'async'
    void readVaultImageUrl(this.source, this.notePath).then((url) => {
      rememberImageUrl(key, url)
      image.src = url
    }, () => image.dispatchEvent(new Event('error')))
    return frame
  }
  ignoreEvent() { return false }
}

class TaskWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly changeFrom: number) { super() }
  eq(other: TaskWidget) { return other.checked === this.checked && other.changeFrom === this.changeFrom }
  toDOM(view: EditorView) {
    const wrapper = document.createElement('span')
    wrapper.className = 'cm-live-task'
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.checked = this.checked
    checkbox.ariaLabel = this.checked ? 'Aufgabe als offen markieren' : 'Aufgabe als erledigt markieren'
    checkbox.addEventListener('change', () => {
      view.dispatch({ changes: { from: this.changeFrom, to: this.changeFrom + 3, insert: this.checked ? '[ ]' : '[x]' } })
      view.focus()
    })
    wrapper.append(checkbox, document.createTextNode(' '))
    return wrapper
  }
  ignoreEvent() { return true }
}

const INLINE_MATH_SOURCE = String.raw`(?<!\$)\$([^$\n]+?)\$(?!\$)`

export const editorMathKatexOptions = (display: boolean, throwOnError: boolean) => ({
  displayMode: display,
  output: 'htmlAndMathml' as const,
  strict: false as const,
  throwOnError,
  trust: false as const,
  maxExpand: 1000, maxSize: 50,
})

/** The math span the live editor would hand to KaTeX, taken from stored note text. */
export function editorMathSource(stored: string): { source: string; display: boolean } {
  const trimmed = stored.trim()
  const display = /^\$\$\s*([\s\S]*?)\s*\$\$$/u.exec(trimmed)
  if (display && display[1].trim()) return { source: display[1].trim(), display: true }
  const inline = new RegExp(`^${INLINE_MATH_SOURCE}$`, 'u').exec(trimmed)
  if (!inline) throw new Error('Der Ausdruck ist kein Mathematikabschnitt des Editors.')
  return { source: inline[1], display: false }
}

export async function renderEditorMathHtml(source: string, display = false): Promise<string> {
  const { default: katex } = await loadMathRenderer()
  return katex.renderToString(source, editorMathKatexOptions(display, true))
}

/** Renders one stored math span with the editor's KaTeX options. Invalid LaTeX throws. */
export async function renderInsertedLatex(stored: string): Promise<string> {
  const parsed = editorMathSource(stored)
  return renderEditorMathHtml(parsed.source, parsed.display)
}

/** Fills an inline-math node of a table cell once KaTeX has loaded. */
const renderTableCellMath = (node: HTMLElement, source: string) => {
  void loadMathRenderer().then(({ default: katex }) => {
    if (!node.isConnected) return
    try {
      katex.render(source, node, editorMathKatexOptions(false, false))
    } catch {
      node.textContent = source
    }
  }, () => undefined) // KaTeX unreachable: the source text stays
}
const tableWidgetOptions = { math: renderTableCellMath }

class MathWidget extends WidgetType {
  constructor(readonly source: string, readonly display: boolean) { super() }
  eq(other: MathWidget) { return other.source === this.source && other.display === this.display }
  toDOM() {
    const node = document.createElement('span')
    node.className = this.display ? 'cm-live-math-block' : 'cm-live-math-inline'
    node.textContent = this.source
    void loadMathRenderer().then(({ default: katex }) => {
      if (!node.isConnected) return
      try {
        katex.render(this.source, node, editorMathKatexOptions(this.display, false))
      } catch {
        node.textContent = this.source
      }
    }, () => undefined) // KaTeX unreachable: the source text stays
    return node
  }
  ignoreEvent() { return false }
}

type DetailsBlock = {
  from: number
  to: number
  startLine: number
  endLine: number
  summary: string
  body: string
  open: boolean
}

const cleanSummary = (value: string) => value
  .replace(/<[^>]*>/gu, '')
  .replace(/^(?:\*\*|__)(.*)(?:\*\*|__)$/u, '$1')
  .trim() || 'Details'

export function findDetailsBlocks(state: EditorState): DetailsBlock[] {
  const blocks: DetailsBlock[] = []
  if (!docFlags(state.doc).details) return blocks
  for (let number = 1; number <= state.doc.lines; number += 1) {
    const line = state.doc.line(number)
    // A `<details>` shown inside a code block is code, not a collapsible.
    if (/^\s*<details/iu.test(line.text) && insideMarkdownCode(state, line.from + line.text.indexOf('<') + 1)) continue
    const inline = /^\s*<details(\s+open)?\s*>\s*<summary>(.*?)<\/summary>\s*(.*?)\s*<\/details>\s*$/iu.exec(line.text)
    if (inline) {
      blocks.push({
        from: line.from,
        to: line.to,
        startLine: number,
        endLine: number,
        summary: cleanSummary(inline[2]),
        body: inline[3].trim(),
        open: Boolean(inline[1]),
      })
      continue
    }

    const opener = /^\s*<details(\s+open)?\s*>\s*(?:<summary>(.*?)<\/summary>)?\s*$/iu.exec(line.text)
    if (!opener) continue
    let summary = opener[2] ? cleanSummary(opener[2]) : ''
    let summaryLine = number
    if (!summary && number < state.doc.lines) {
      const nextLine = state.doc.line(number + 1)
      const summaryMatch = /^\s*<summary>(.*?)<\/summary>\s*$/iu.exec(nextLine.text)
      if (!summaryMatch) continue
      summary = cleanSummary(summaryMatch[1])
      summaryLine = number + 1
    }

    let depth = 1
    let closingLine = 0
    for (let candidate = summaryLine + 1; candidate <= state.doc.lines; candidate += 1) {
      const candidateText = state.doc.line(candidate).text
      const opens = [...candidateText.matchAll(/<details(?:\s|>)/giu)].length
      const closes = [...candidateText.matchAll(/<\/details\s*>/giu)].length
      depth += opens - closes
      if (depth <= 0) {
        closingLine = candidate
        break
      }
    }
    if (!closingLine) continue

    const summaryDocumentLine = state.doc.line(summaryLine)
    const closeDocumentLine = state.doc.line(closingLine)
    const bodyFrom = Math.min(summaryDocumentLine.to + 1, closeDocumentLine.from)
    const bodyTo = Math.max(bodyFrom, closeDocumentLine.from - 1)
    blocks.push({
      from: line.from,
      to: closeDocumentLine.to,
      startLine: number,
      endLine: closingLine,
      summary,
      body: state.sliceDoc(bodyFrom, bodyTo).trim(),
      open: Boolean(opener[1]),
    })
    number = closingLine
  }
  return blocks
}

class DetailsWidget extends WidgetType {
  private root: ReactRoot | null = null

  constructor(
    readonly summary: string,
    readonly body: string,
    readonly open: boolean,
    readonly editPosition: number,
  ) { super() }

  eq(other: DetailsWidget) {
    return other.summary === this.summary && other.body === this.body && other.open === this.open && other.editPosition === this.editPosition
  }

  toDOM(view: EditorView) {
    const shell = document.createElement('div')
    shell.className = 'cm-live-details-shell'
    const details = document.createElement('details')
    details.className = 'cm-live-details'
    details.open = this.open
    const summary = document.createElement('summary')
    summary.textContent = this.summary
    const edit = document.createElement('button')
    edit.type = 'button'
    edit.className = 'cm-live-details-edit'
    edit.textContent = 'Bearbeiten'
    edit.ariaLabel = `Klappbereich „${this.summary}“ als Markdown bearbeiten`
    edit.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      view.dispatch({ selection: EditorSelection.cursor(this.editPosition), scrollIntoView: true })
      view.focus()
    })
    const content = document.createElement('div')
    content.className = 'cm-live-details-content'
    details.append(summary, edit, content)
    details.addEventListener('toggle', () => view.requestMeasure())
    shell.append(details)
    // The block belongs to itself: a finger tap on its header must not reach the editor, which would move the
    // caret into the block and swap the rendered block for its source before the tap toggles it.
    for (const type of ['touchstart', 'touchend', 'pointerdown', 'mousedown']) shell.addEventListener(type, (event) => event.stopPropagation())
    this.root = createRoot(content)
    this.root.render(
      <Suspense fallback={<div className="cm-live-details-loading">Inhalt wird dargestellt …</div>}>
        <LazyMarkdownPreview content={this.body} onOpenLink={view.state.facet(openLinkFacet) ?? undefined} emptyMessage="Dieser Klappbereich ist leer." />
      </Suspense>,
    )
    return shell
  }

  destroy() {
    this.root?.unmount()
    this.root = null
  }

  ignoreEvent() { return true }
}

class StudyBlockWidget extends WidgetType {
  constructor(readonly kind: StudyKind, readonly body: string, readonly from: number) { super() }
  eq(other: StudyBlockWidget) { return other.kind === this.kind && other.body === this.body && other.from === this.from }
  toDOM(view: EditorView) {
    const shell = document.createElement('div')
    shell.className = `cm-lw-shell lw-block lw-kind-${this.kind}`
    const content = document.createElement('div')
    content.className = 'lw-block-content'
    try { content.innerHTML = renderStudyBlockHtml(this.kind, this.body); hydrateVaultImages(content) } catch { content.textContent = 'Lernblock konnte nicht dargestellt werden.' }
    shell.append(content)
    return shell
  }
  ignoreEvent() { return true }
}

const readableCache = new Map<string, boolean>()
const studyBlockReadable = (block: StudyBlockRef) => {
  const key = `${block.kind}\u0000${block.body}`
  let ok = readableCache.get(key)
  if (ok === undefined) {
    ok = readStudyBlock(block.kind, block.body).ok
    if (readableCache.size > 200) readableCache.clear()
    readableCache.set(key, ok)
  }
  return ok
}

const studyBlockCache = new WeakMap<object, StudyBlockRef[]>()
const studyBlocksOf = (state: EditorView['state']) => {
  const key = state.doc as unknown as object
  let blocks = studyBlockCache.get(key)
  if (!blocks) {
    blocks = state.doc.length > 20 && docFlags(state.doc).study ? findStudyBlocks(state.doc.toString()) : []
    studyBlockCache.set(key, blocks)
  }
  return blocks
}

/** Vault path of the open note, so image references resolve against its folder. */
const notePathFacet = Facet.define<string, string>({ combine: (values) => values[0] ?? '' })

const SPAN_CLASSES: Record<FormatKind, string> = {
  strong: 'cm-live-strong',
  emphasis: 'cm-live-emphasis',
  strike: 'cm-live-strike',
  code: 'cm-live-code',
  sup: 'cm-live-sup',
  sub: 'cm-live-sub',
  underline: 'cm-live-underline',
  mark: 'cm-live-mark',
  link: 'cm-live-link',
}

/** A table shown as a table, not as its Markdown: the document range it covers. */
type DrawnTable = { from: number; to: number }

const buildLivePreviewDecorations = (view: EditorView) => {
  const decorations: Range<Decoration>[] = []
  /** Hidden markers: the caret steps over them as one piece. */
  const atomic: Range<Decoration>[] = []
  const visited = new Set<number>()
  const activeLines = new Set<number>()
  for (const range of view.state.selection.ranges) {
    activeLines.add(view.state.doc.lineAt(range.from).number)
    activeLines.add(view.state.doc.lineAt(range.to).number)
  }

  const mathLines = new Set<number>()
  const detailsLines = new Set<number>()
  // A box has no study blocks (cards, quizzes): they store their progress per note, not per box.
  const inBox = view.state.facet(embeddedFacet)
  for (const block of findDetailsBlocks(view.state)) {
    const isEditing = view.state.selection.ranges.some((range) => range.empty
      ? range.from > block.from && range.from < block.to
      : range.from < block.to && range.to > block.from)
    if (isEditing) continue
    for (let number = block.startLine; number <= block.endLine; number += 1) detailsLines.add(number)
    const hostLine = view.state.doc.line(block.startLine)
    decorations.push(Decoration.line({ attributes: { class: 'cm-live-details-host' } }).range(hostLine.from))
    decorations.push(Decoration.replace({
      widget: new DetailsWidget(block.summary, block.body, block.open, Math.min(block.from + 1, block.to)),
    }).range(hostLine.from, hostLine.to))
    for (let number = block.startLine + 1; number <= block.endLine; number += 1) {
      const hiddenLine = view.state.doc.line(number)
      decorations.push(Decoration.line({ attributes: { class: 'cm-live-details-hidden' } }).range(hiddenLine.from))
      if (hiddenLine.to > hiddenLine.from) decorations.push(Decoration.replace({}).range(hiddenLine.from, hiddenLine.to))
    }
  }
  const studyLines = new Set<number>()
  ;(inBox ? [] : studyBlocksOf(view.state)).forEach((block) => {
    // A block that cannot be read safely stays as source text so nothing is hidden or rewritten.
    if (!studyBlockReadable(block)) {
      decorations.push(Decoration.line({ attributes: { class: 'cm-lw-broken', title: 'Dieser Lernblock ist beschädigt oder unvollständig lesbar' } }).range(view.state.doc.line(block.startLine).from))
      return
    }
    const isEditing = view.state.selection.ranges.some((range) => range.from <= block.to && range.to >= block.from)
    if (isEditing) return
    for (let number = block.startLine; number <= block.endLine; number += 1) studyLines.add(number)
    const hostLine = view.state.doc.line(block.startLine)
    decorations.push(Decoration.line({ attributes: { class: 'cm-lw-host' } }).range(hostLine.from))
    decorations.push(Decoration.replace({ widget: new StudyBlockWidget(block.kind, block.body, block.from) }).range(hostLine.from, hostLine.to))
    for (let number = block.startLine + 1; number <= block.endLine; number += 1) {
      const hidden = view.state.doc.line(number)
      decorations.push(Decoration.line({ attributes: { class: 'cm-lw-hidden' } }).range(hidden.from))
      if (hidden.to > hidden.from) decorations.push(Decoration.replace({}).range(hidden.from, hidden.to))
    }
  })
  const mathPossible = docFlags(view.state.doc).math
  const mathPairs = mathPossible ? liveMathPairs(Array.from({ length: view.state.doc.lines }, (_, index) => view.state.doc.line(index + 1).text)) : []
  for (const [openIndex, closeIndex] of mathPairs) {
    const open = view.state.doc.line(openIndex + 1)
    const close = view.state.doc.line(closeIndex + 1)
    const intersectsSelection = view.state.selection.ranges.some((range) => range.to >= open.from && range.from <= close.to)
    const visible = view.visibleRanges.some((range) => range.to >= open.from && range.from <= close.to)
    if (intersectsSelection || !visible) continue
    for (let covered = open.number; covered <= close.number; covered += 1) mathLines.add(covered)
    const sourceFrom = Math.min(open.to + 1, close.from)
    const sourceTo = Math.max(sourceFrom, close.from - 1)
    decorations.push(Decoration.line({ attributes: { class: 'cm-live-math-host' } }).range(open.from))
    decorations.push(Decoration.replace({ widget: new MathWidget(view.state.sliceDoc(sourceFrom, sourceTo).trim(), true) }).range(open.from, open.to))
    for (let covered = open.number + 1; covered <= close.number; covered += 1) {
      const coveredLine = view.state.doc.line(covered)
      decorations.push(Decoration.line({ attributes: { class: 'cm-live-math-hidden' } }).range(coveredLine.from))
      if (coveredLine.to > coveredLine.from) decorations.push(Decoration.replace({}).range(coveredLine.from, coveredLine.to))
    }
  }

  const tableLines = new Set<number>()
  const tables: DrawnTable[] = []
  for (const block of tableBlocksOf(view.state)) {
    let taken = false
    for (let number = block.startLine; number <= block.endLine && !taken; number += 1) {
      taken = mathLines.has(number) || detailsLines.has(number) || studyLines.has(number)
    }
    // The table the caret is in stays Markdown source, so every character stays editable.
    // A box that opened on a table cell keeps the table until the selection moves (it may be the whole text, with no line outside).
    // In a box the caret of the text may sit in the table while a cell has the keyboard: the table stays a table then.
    const cellHasKeyboard = view.state.facet(embeddedFacet) && Boolean(view.dom.ownerDocument.activeElement?.closest('td, th') && view.dom.contains(view.dom.ownerDocument.activeElement))
    const isEditing = !cellHasKeyboard && !view.state.field(tableEntryField, false) && view.state.selection.ranges.some((range) => range.to >= block.from && range.from <= block.to)
    if (taken || isEditing) continue
    for (let number = block.startLine; number <= block.endLine; number += 1) tableLines.add(number)
    const head = view.state.doc.line(block.startLine)
    tables.push({ from: block.from, to: block.to })
    decorations.push(Decoration.line({ attributes: { class: 'cm-table-host' } }).range(head.from))
    decorations.push(Decoration.replace({ widget: new TableWidget(block.source, tableWidgetOptions) }).range(head.from, head.to))
    for (let number = block.startLine + 1; number <= block.endLine; number += 1) {
      const hidden = view.state.doc.line(number)
      decorations.push(Decoration.line({ attributes: { class: 'cm-table-hidden' } }).range(hidden.from))
      if (hidden.to > hidden.from) decorations.push(Decoration.replace({}).range(hidden.from, hidden.to))
    }
  }

  const wordMode = !view.state.facet(showMarksFacet)
  const tree = syntaxTree(view.state)
  const endpoints = view.state.selection.ranges.flatMap((range) => [range.anchor, range.head])
  const hide = (from: number, to: number, widget?: WidgetType) => {
    if (to <= from) return
    decorations.push(Decoration.replace(widget ? { widget } : {}).range(from, to))
    atomic.push(Decoration.replace({}).range(from, to))
  }
  const syntax = (from: number, to: number) => {
    if (to > from) decorations.push(Decoration.mark({ class: 'cm-live-syntax' }).range(from, to))
  }
  const markRange = (from: number, to: number, className: string) => {
    if (to > from) decorations.push(Decoration.mark({ class: className }).range(from, to))
  }

  /** Inline formatting of one line: hidden markers in Word mode, dimmed markers with "show formatting marks". */
  const addInlineDecorations = (info: LineInfo, active: boolean) => {
    const lineEndpoints = endpoints.filter((position) => position >= info.from && position <= info.to)
    const revealed = (from: number, openTo: number, closeFrom: number, to: number) => lineEndpoints.some((position) => (position > from && position < openTo) || (position > closeFrom && position < to))
    const claimed: Array<[number, number]> = []
    for (const span of info.spans) {
      if (span.loose) continue
      claimed.push([span.from, span.to])
      if (wordMode && !revealed(span.from, span.openTo, span.closeFrom, span.to)) {
        hide(span.from, span.openTo)
        hide(span.closeFrom, span.to)
      } else {
        syntax(span.from, span.openTo)
        syntax(span.closeFrom, span.to)
      }
      if (span.kind === 'link' && wordMode && view.state.facet(openLinkFacet)) {
        if (span.closeFrom > span.openTo) decorations.push(Decoration.mark({ class: 'cm-live-link', attributes: { title: uiText('Strg+Klick öffnet den Link', 'Ctrl+click opens the link') } }).range(span.openTo, span.closeFrom))
      } else markRange(span.openTo, span.closeFrom, SPAN_CLASSES[span.kind])
    }
    for (const atom of info.atoms) {
      claimed.push([atom.from, atom.to])
      if (atom.kind === 'escape') {
        if (wordMode) hide(atom.from, atom.innerFrom)
        else syntax(atom.from, atom.innerFrom)
      } else if (atom.kind === 'math') {
        const editing = wordMode
          ? view.state.selection.ranges.some((range) => (range.empty ? range.head > atom.from && range.head < atom.to : range.from < atom.to && range.to > atom.from))
          : active
        if (!editing) decorations.push(Decoration.replace({ widget: new MathWidget(info.text.slice(atom.from - info.from + 1, atom.to - info.from - 1), false) }).range(atom.from, atom.to))
      } else if (atom.kind === 'wiki') {
        if (wordMode && !revealed(atom.from, atom.innerFrom, atom.innerTo, atom.to)) {
          hide(atom.from, atom.innerFrom)
          hide(atom.innerTo, atom.to)
        } else {
          syntax(atom.from, atom.innerFrom)
          syntax(atom.innerTo, atom.to)
        }
        markRange(atom.innerFrom, atom.innerTo, 'cm-live-link')
      }
    }
    // Bare web addresses are links too (not inside code, links or other markup).
    if (view.state.facet(openLinkFacet)) {
      for (const url of bareUrlsIn(info.text)) {
        const from = info.from + url.from
        const to = info.from + url.to
        if (claimed.some(([a, b]) => from < b && to > a)) continue
        markRange(from, to, 'cm-live-link')
      }
    }
  }

  const addPrefixDecorations = (info: LineInfo, active: boolean) => {
    const prefix = info.prefix
    if (!prefix) return
    if (!wordMode) { syntax(prefix.from, prefix.to); return }
    // The "#" of a heading stays subtly visible while the caret is on that line (otherwise it would look like plain
    // text with a hidden toggle); on other lines the heading renders without it.
    if (prefix.kind === 'heading' && active) { syntax(prefix.from, prefix.to); return }
    if (prefix.kind === 'bullet') hide(prefix.from, prefix.to, new TextWidget('• ', 'cm-live-bullet'))
    else if (prefix.kind === 'task') hide(prefix.from, prefix.to, new TaskWidget(prefix.checked, prefix.boxFrom))
    else if (prefix.kind === 'ordered') hide(prefix.from, prefix.to, new TextWidget(`${prefix.number} `, 'cm-live-number'))
    else hide(prefix.from, prefix.to)
  }

  for (const visible of view.visibleRanges) {
    let position = visible.from
    while (position <= visible.to) {
      const line = view.state.doc.lineAt(position)
      if (!visited.has(line.from)) {
        visited.add(line.from)
        if (mathLines.has(line.number) || studyLines.has(line.number) || tableLines.has(line.number) || detailsLines.has(line.number)) {
          if (line.to >= visible.to || line.to >= view.state.doc.length) break
          position = line.to + 1
          continue
        }
        const active = activeLines.has(line.number)
        const metadata = /^\s*<!--\s*fanotes-(?:ink|worksheet):[a-zA-Z0-9_-]{1,96}\s*-->\s*$/u.exec(line.text)
          || /^\s*<!--\s*fanotes-famd:v1\b/u.test(line.text)
        if (metadata) {
          decorations.push(Decoration.line({ attributes: { class: 'cm-live-metadata' } }).range(line.from))
          if (line.to > line.from) decorations.push(Decoration.replace({}).range(line.from, line.to))
        } else if (!active && vaultImageLine(line.text) && typeof window !== 'undefined' && typeof window.fanotes?.readAssetDataUrl === 'function') {
          const image = vaultImageLine(line.text)!
          decorations.push(Decoration.line({ attributes: { class: 'cm-live-image-line' } }).range(line.from))
          decorations.push(Decoration.replace({ widget: new ImageWidget(image.alt, image.source, view.state.facet(notePathFacet)) }).range(line.from, line.to))
        } else if (line.text) {
          const info = analyzeLine(view.state, line, tree)
          const prefix = info.raw ? null : info.prefix
          const rule = !info.raw && /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/u.test(line.text)
          if (prefix?.kind === 'heading') {
            decorations.push(Decoration.line({ attributes: { class: `cm-live-heading cm-live-h${prefix.level}` } }).range(line.from))
          } else if (prefix?.kind === 'quote') {
            decorations.push(Decoration.line({ attributes: { class: 'cm-live-quote' } }).range(line.from))
          } else if (rule) {
            decorations.push(Decoration.line({ attributes: { class: 'cm-live-rule' } }).range(line.from))
            if (!active && wordMode && line.to > line.from) decorations.push(Decoration.replace({}).range(line.from, line.to))
          } else if (/^\s*\|.*\|\s*$/u.test(line.text)) {
            decorations.push(Decoration.line({ attributes: { class: /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*$/u.test(line.text) ? 'cm-live-table-rule' : 'cm-live-table-row' } }).range(line.from))
          }
          if (!info.raw && !rule) {
            addPrefixDecorations(info, active)
            addInlineDecorations(info, active)
          }
        }
      }
      if (line.to >= visible.to || line.to >= view.state.doc.length) break
      position = line.to + 1
    }
  }
  return { decorations: Decoration.set(decorations, true), atomic: Decoration.set(atomic, true), tables }
}

/** Word mode: the caret steps over hidden markers in one press; Backspace/Delete remove visible characters. */
const wordKeymap: KeyBinding[] = [
  { key: 'ArrowLeft', run: wordCharLeft, shift: wordSelectCharLeft },
  { key: 'ArrowRight', run: wordCharRight, shift: wordSelectCharRight },
  { key: 'Mod-ArrowLeft', mac: 'Alt-ArrowLeft', run: wordGroupLeft, shift: wordSelectGroupLeft },
  { key: 'Mod-ArrowRight', mac: 'Alt-ArrowRight', run: wordGroupRight, shift: wordSelectGroupRight },
  { key: 'Backspace', run: wordBackspace },
  { key: 'Delete', run: wordDelete },
]

/** Word's superscript (Ctrl+Shift+Plus) and subscript (Ctrl+#) keys, by the character typed. */
export const formatShortcutOf = (event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): 'superscript' | 'subscript' | null => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null
  if (event.shiftKey && (event.key === '+' || (event.key === '*' && event.code === 'BracketRight'))) return 'superscript'
  if (event.key === '#') return 'subscript'
  return null
}

/** Copies the selection as plain text and HTML for other apps and as Markdown for FaNotes. */
const copyWordSelection = (event: ClipboardEvent, view: EditorView, cut: boolean) => {
  if (!isWordMode(view.state) || !event.clipboardData) return false
  const ranges = view.state.selection.ranges.filter((range) => !range.empty)
  if (!ranges.length) return false
  const { state } = view
  event.preventDefault()
  event.clipboardData.clearData()
  event.clipboardData.setData('text/plain', ranges.map((range) => selectionPlainText(state, range.from, range.to)).join('\n'))
  event.clipboardData.setData('text/html', `<meta charset="utf-8">${ranges.map((range) => selectionHtml(state, range.from, range.to)).join('')}`)
  event.clipboardData.setData(FANOTES_MARKDOWN_MIME, ranges.map((range) => selectionMarkdown(state, range.from, range.to)).join('\n'))
  if (cut && !state.readOnly) view.dispatch({ changes: ranges.map((range) => ({ from: range.from, to: range.to })), userEvent: 'delete.cut', scrollIntoView: true })
  return true
}

/** Typing mode with an input method: the composed text gets the armed formats once it is finished. */
const compositionFormats = new WeakMap<EditorView, { pos: number; pending: PendingFormat }>()

/**
 * A freshly mounted editor can hold the focus for a moment without a DOM selection (the old note's selection went away with
 * its DOM, CodeMirror sets the new one after its first measure). A key typed in that moment finds nowhere to insert and the
 * browser drops it without even a beforeinput. Set the selection before the browser acts on the key.
 */
const selectionBeforeKey = EditorView.domEventHandlers({
  keydown: (event, view) => {
    const selection = (view.root as Document | ShadowRoot & { getSelection?: () => Selection | null }).getSelection?.() ?? null
    // No selection, or one that lies outside the editor (a click on the page around it moved it there): the browser finds no
    // insertion point either way.
    const inside = selection !== null && selection.rangeCount > 0 && selection.anchorNode !== null && view.contentDOM.contains(selection.anchorNode)
    if (!selection || inside || !view.hasFocus) return false
    view.focus()
    traceHandoff(`key ${event.key} without a selection in the editor (${selection.rangeCount} ranges), after focus: ${selection.rangeCount}`)
    // The browser picks the insertion target before the keydown handlers run, so a selection set only now does not rescue
    // this key (it is dropped without a beforeinput): type a plain character ourselves rather than lose it.
    if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || view.state.readOnly) return false
    event.preventDefault()
    view.dispatch(view.state.replaceSelection(event.key), { userEvent: 'input.type', scrollIntoView: true })
    return true
  },
})

const wordDomHandlers = EditorView.domEventHandlers({
  keydown(event, view) {
    const action = formatShortcutOf(event)
    if (!action || view.state.readOnly) return false
    event.preventDefault()
    // Ctrl+Shift+Plus also zooms the sheet on some layouts; in the editor it is Word's superscript.
    event.stopPropagation()
    applyMarkdownFormat(view, action)
    return true
  },
  copy: (event, view) => copyWordSelection(event, view, false),
  cut: (event, view) => copyWordSelection(event, view, true),
  compositionstart(_event, view) {
    const pending = view.state.field(pendingFormatField, false)
    const main = view.state.selection.main
    if (pending && main.empty && pending.pos === main.head) compositionFormats.set(view, { pos: main.head, pending })
    else compositionFormats.delete(view)
    return false
  },
  compositionend(_event, view) {
    const start = compositionFormats.get(view)
    compositionFormats.delete(view)
    if (!start) return false
    window.setTimeout(() => {
      if (view.composing) return
      const head = view.state.selection.main.head
      const spec = applyFormatsToRange(view.state, start.pos, head, start.pending.fmt)
      if (spec) view.dispatch(spec)
    }, 0)
    return false
  },
})

/** True when `position` lies inside a code block or inline code: rich clipboard HTML must paste as plain text there. */
export const insideMarkdownCode = (state: EditorState, position: number): boolean => {
  const tree = syntaxTree(state)
  for (let node: { name: string; parent: unknown } | null = tree.resolveInner(position, 0); node; node = node.parent as typeof node) {
    if (/^(?:FencedCode|CodeBlock|InlineCode)$/u.test(node.name)) return true
  }
  return false
}

/** Markdown pasted into a list item, heading or quote with no text yet replaces its mark when it brings its own. */
const pasteMarkdown = (view: EditorView, markdown: string) => {
  const { state } = view
  const { from, to } = state.selection.main
  const line = state.doc.lineAt(from)
  const info = analyzeLine(state, line)
  const bare = isWordMode(state) && from === to && !info.raw && info.prefix && from >= info.prefix.to && !state.sliceDoc(info.prefix.to, line.to).trim()
    && /^(?:#{1,6} |> ?|[-*+] |\d{1,9}[.)] )/u.test(markdown)
  const start = bare ? info.prefix!.from : from
  const indent = bare ? state.sliceDoc(line.from, start) : ''
  const insert = bare && !indent.trim() ? markdown.replace(/\n(?=[^\n])/gu, `\n${indent}`) : markdown
  view.dispatch({
    changes: { from: start, to: bare ? line.to : to, insert },
    selection: EditorSelection.cursor(start + insert.length),
    scrollIntoView: true,
    userEvent: 'input.paste',
    annotations: bare ? [richPasteAnnotation.of(true), wordEditAnnotation.of(true)] : richPasteAnnotation.of(true),
  })
}

/** Ctrl+Shift+V pastes the plain-text flavour: remembered from the key press to the paste event right after it. */
let plainPasteRequestedAt = 0

/** Pasting a table from Word, a spreadsheet or a web page writes a Markdown pipe table; other rich HTML becomes Markdown text. */
const tablePaste = EditorView.domEventHandlers({
  keydown(event) {
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && keyOf(event).toLowerCase() === 'v') plainPasteRequestedAt = Date.now()
    return false
  },
  paste(event, view) {
    if (view.state.readOnly) return false
    if (Date.now() - plainPasteRequestedAt < 1000) { plainPasteRequestedAt = 0; return false }
    // Inside code the clipboard's plain text goes in as typed: no Markdown from the HTML flavour (it would nest fences).
    if (insideMarkdownCode(view.state, view.state.selection.main.from)) return false
    // In the address of a link the plain text too, without the line break a copied address often ends with.
    const main = view.state.selection.main
    if (isWordMode(view.state) && linkAddressAt(analyzeLine(view.state, view.state.doc.lineAt(main.from)), main.from, main.to)) {
      const address = (event.clipboardData?.getData('text/plain') ?? '').trim().replace(/\s+/gu, '%20')
      if (!address) return false
      event.preventDefault()
      view.dispatch(view.state.update(view.state.replaceSelection(address), { userEvent: 'input.paste', scrollIntoView: true }))
      return true
    }
    // Copied in FaNotes: the Markdown itself, formatting included.
    const internal = event.clipboardData?.getData(FANOTES_MARKDOWN_MIME) ?? ''
    if (internal) {
      event.preventDefault()
      pasteMarkdown(view, internal)
      return true
    }
    const html = event.clipboardData?.getData('text/html') ?? ''
    if (!html) return false
    const table = htmlTableToMarkdown(html)
    if (!table) {
      const markdown = htmlToMarkdown(html)
      if (!markdown) return false
      event.preventDefault()
      pasteMarkdown(view, markdown)
      return true
    }
    event.preventDefault()
    const { from, to } = view.state.selection.main
    const line = view.state.doc.lineAt(from)
    const before = from === line.from ? '' : '\n\n'
    const tail = view.state.doc.lineAt(to)
    const after = to === tail.to && tail.number === view.state.doc.lines ? '\n' : '\n\n'
    const insert = `${before}${table}${after}`
    view.dispatch({
      changes: { from, to, insert },
      selection: EditorSelection.cursor(from + insert.length),
      scrollIntoView: true,
      userEvent: 'input.paste',
    })
    return true
  },
})

/**
 * A large insertion that arrives as typed text (dictation, remote input, automation) would make the
 * browser edit the DOM in one huge text node, which is slow and super-linear. CodeMirror takes it
 * as one transaction instead, like a paste (QA-003).
 */
const BULK_INSERT_CHARS = 4000
const bulkInsert = EditorView.domEventHandlers({
  beforeinput(event, view) {
    if (event.inputType !== 'insertText' || event.isComposing || view.state.readOnly) return false
    const data = event.data
    if (!data || data.length < BULK_INSERT_CHARS) return false
    event.preventDefault()
    view.dispatch(view.state.update(view.state.replaceSelection(data), { scrollIntoView: true, userEvent: 'input.type' }))
    return true
  },
})

/** Arrow keys step from the text above or below a rendered table into its first or last row. */
const enterTableByArrow = (direction: 1 | -1) => (view: EditorView) => {
  const selection = view.state.selection.main
  if (!selection.empty) return false
  const line = view.state.doc.lineAt(selection.head)
  const neighbour = line.number + direction
  if (neighbour < 1 || neighbour > view.state.doc.lines) return false
  const block = tableBlocksOf(view.state).find((entry) => neighbour >= entry.startLine && neighbour <= entry.endLine)
  if (!block) return false
  const target = view.moveVertically(selection, direction === 1)
  const landed = view.state.doc.lineAt(target.head).number
  if (landed !== neighbour && !(landed >= block.startLine && landed <= block.endLine)) return false
  return focusTableCell(view, block.from, direction === 1 ? 0 : 'last', 0)
}

/** True in the editor of a text box. */
const embeddedFacet = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) })

/** Embedded editors only: true from opening on a table cell until the selection is set again. */
const openedOnTable = StateEffect.define<null>()
const tableEntryField = StateField.define<boolean>({
  create: () => false,
  update: (value, transaction) => transaction.effects.some((effect) => effect.is(openedOnTable)) || (value && !transaction.selection),
})

const livePreview = ViewPlugin.fromClass(class {
  decorations: DecorationSet
  atomic: DecorationSet
  tables: DrawnTable[]

  constructor(view: EditorView) {
    const built = buildLivePreviewDecorations(view)
    this.decorations = built.decorations
    this.atomic = built.atomic
    this.tables = built.tables
  }

  update(update: ViewUpdate) {
    const reparsed = syntaxTree(update.startState) !== syntaxTree(update.state)
    // Pictures are found from the note's folder: they are drawn anew when it moves.
    const modeChanged = update.startState.facet(showMarksFacet) !== update.state.facet(showMarksFacet) || update.startState.facet(notePathFacet) !== update.state.facet(notePathFacet)
    if (update.docChanged || update.selectionSet || update.viewportChanged || reparsed || modeChanged) {
      if (update.docChanged) primeDocFlags(update.startState.doc, update.state.doc, update.changes)
      const built = buildLivePreviewDecorations(update.view)
      this.decorations = built.decorations
      this.atomic = built.atomic
      this.tables = built.tables
    }
  }
}, {
  decorations: (value) => value.decorations,
  provide: (plugin) => [
    EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomic ?? Decoration.none),
    EditorView.editorAttributes.compute([showMarksFacet], (state) => ({ class: state.facet(showMarksFacet) ? 'cm-show-marks' : 'cm-word-mode' })),
  ],
})

const setSpellingDecorations = StateEffect.define<DecorationSet>()
const spellingDecorations = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (decorations, transaction) => {
    let next = decorations.map(transaction.changes)
    for (const effect of transaction.effects) if (effect.is(setSpellingDecorations)) next = effect.value
    return next
  },
})

/**
 * The spelling marks to draw: none on the lines of a drawn table, where they cannot be seen. Every check also writes the language of
 * each line; in a short text that changes while typing, and a changed mark at the start of a table's line made CodeMirror build the
 * table anew, which took the keyboard out of the cell being typed in.
 */
const drawnSpelling = new WeakMap<EditorView, { all: DecorationSet; tables: DrawnTable[]; shown: DecorationSet }>()
const spellingOutsideTables = (view: EditorView): DecorationSet => {
  const all = view.state.field(spellingDecorations, false) ?? Decoration.none
  const tables = view.plugin(livePreview)?.tables ?? []
  if (!tables.length) return all
  const known = drawnSpelling.get(view)
  if (known && known.all === all && known.tables === tables) return known.shown
  const shown = tables.reduce((set, table) => set.update({ filterFrom: table.from, filterTo: table.to, filter: (from) => from < table.from || from > table.to }), all)
  drawnSpelling.set(view, { all, tables, shown })
  return shown
}

const LANGUAGE_NAMES = { de: 'Deutsch', en: 'Englisch', fr: 'Französisch' } as const

function spellingExtensions(onLanguageDetected: (language: DetectedTextLanguage) => void): Extension {
  const plugin = ViewPlugin.fromClass(class {
    private timer: number | null = null
    private idle: number | null = null
    private generation = 0
    private destroyed = false

    constructor(view: EditorView) {
      // Opening a note must stay inside the sub-three-second startup budget.
      // A real edit still checks after 360 ms; an untouched first page waits
      // until the app is interactive before loading and hashing dictionaries.
      this.schedule(view, 3200)
    }

    update(update: ViewUpdate) {
      if (update.transactions.some((transaction) => transaction.effects.some((effect) => effect.is(rerunSpellingCheck)))) this.schedule(update.view, 0)
      else if (update.docChanged) this.schedule(update.view, 360)
      else if (update.viewportChanged || update.selectionSet) this.schedule(update.view, 220)
    }

    private cancelScheduled() {
      if (this.timer !== null) window.clearTimeout(this.timer)
      if (this.idle !== null && 'cancelIdleCallback' in window) window.cancelIdleCallback(this.idle)
      this.timer = null
      this.idle = null
    }

    private schedule(view: EditorView, delay: number) {
      this.cancelScheduled()
      const generation = ++this.generation
      this.timer = window.setTimeout(() => {
        this.timer = null
        // A spell checker chunk that cannot load must not raise an unhandled rejection on every edit.
        const run = () => { void this.check(view, generation).catch(() => undefined) }
        if ('requestIdleCallback' in window) {
          this.idle = window.requestIdleCallback(() => {
            this.idle = null
            run()
          }, { timeout: 700 })
        } else run()
      }, delay)
    }

    private async check(view: EditorView, generation: number) {
      const doc = view.state.doc
      const segments = new Map<number, { from: number; text: string }>()
      for (const range of view.visibleRanges) {
        const first = doc.lineAt(range.from)
        const last = doc.lineAt(Math.max(range.from, range.to))
        for (let lineNumber = first.number; lineNumber <= last.number; lineNumber += 1) {
          const line = doc.line(lineNumber)
          segments.set(line.from, { from: line.from, text: line.text })
        }
      }
      const visibleSegments = [...segments.values()]
      const firstFrom = visibleSegments[0]?.from ?? 0
      const lastSegment = visibleSegments.at(-1)
      const lastTo = lastSegment ? lastSegment.from + lastSegment.text.length : 0
      const ignoredRanges: Array<{ from: number; to: number }> = []
      if (lastTo >= firstFrom) {
        syntaxTree(view.state).iterate({
          from: firstFrom,
          to: lastTo,
          enter: (node) => {
            if (/^(?:CodeBlock|FencedCode|InlineCode|CodeText|URL|LinkDestination|Autolink|HTMLBlock|HTMLTag|Comment)$/u.test(node.name)) {
              ignoredRanges.push({ from: node.from, to: node.to })
              return false
            }
            return undefined
          },
        })
        const visibleText = doc.sliceString(firstFrom, lastTo)
        for (const match of visibleText.matchAll(/\$\$[\s\S]*?\$\$/gu)) {
          const from = firstFrom + (match.index ?? 0)
          ignoredRanges.push({ from, to: from + match[0].length })
        }
      }
      const cursorPositions = view.state.selection.ranges.flatMap((range) => [range.anchor, range.head])
      const { checkSpelling } = await import('../lib/spelling')
      // The language profile reads the whole note, but only for lines it has not seen yet and within a time
      // budget: a long note is taken in over a few passes instead of one long task.
      const result = await checkSpelling({ segments: visibleSegments, ignoredRanges, cursorPositions, document: doc })
      if (this.destroyed || generation !== this.generation || view.state.doc !== doc) return

      const decorations: Range<Decoration>[] = []
      for (const line of result.lines) {
        decorations.push(Decoration.line({
          attributes: {
            lang: languageTag(line.language),
            'data-spelling-language': line.language,
            'data-spelling-confident': line.confident ? 'true' : 'false',
          },
        }).range(line.from))
      }
      // A line that mixes languages (a vocabulary pair, a quotation) also marks each passage.
      const passagesByLine = new Map<number, typeof result.passages>()
      for (const passage of result.passages) {
        const lineFrom = doc.lineAt(passage.from).from
        passagesByLine.set(lineFrom, [...(passagesByLine.get(lineFrom) ?? []), passage])
      }
      for (const passages of passagesByLine.values()) {
        if (passages.length < 2 || passages.every((passage) => passage.language === passages[0].language)) continue
        for (const passage of passages) {
          if (!passage.language || passage.to <= passage.from) continue
          decorations.push(Decoration.mark({
            attributes: { lang: languageTag(passage.language), 'data-spelling-passage': passage.language },
          }).range(passage.from, passage.to))
        }
      }
      for (const error of result.errors) {
        decorations.push(Decoration.mark({
          class: 'cm-spelling-error',
          attributes: {
            lang: languageTag(error.language),
            'data-spelling-word': error.word,
            'data-spelling-language': error.language,
            title: `Möglicher Rechtschreibfehler · ${LANGUAGE_NAMES[error.language]}`,
          },
        }).range(error.from, error.to))
      }
      view.dom.dataset.detectedLanguage = result.detectedLanguage
      view.dom.dataset.detectedLanguages = result.languages.join(',')
      view.contentDOM.lang = languageTag(result.languages[0] ?? null)
      view.dispatch({ effects: [setSpellingDecorations.of(Decoration.set(decorations, true)), setLanguageProfile.of(result.profile)] })
      onLanguageDetected(result.detectedLanguage)
      warmSpellingLanguages(result.languages)
      if (!result.profileComplete) this.schedule(view, 80)
    }

    destroy() {
      this.destroyed = true
      this.generation += 1
      this.cancelScheduled()
    }
  })
  return [spellingDecorations, EditorView.decorations.of(spellingOutsideTables), plugin]
}

/** Red squiggle under a misspelled word. Painted in the span's own box so the glyphs stay put. */
const spellingWave = (color: string) => {
  const stroke = color.replace('#', '%23')
  return `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='6' height='3' viewBox='0 0 6 3'%3E%3Cpath d='M0 2.2Q1.5.4 3 2.2T6 2.2' fill='none' stroke='${stroke}' stroke-width='.7'/%3E%3C/svg%3E")`
}

// CodeMirror mounts every theme's StyleModule into the document for good (it is never unmounted), and a
// new `EditorView.theme(...)` is a new module. Building one per editor creation added ~30 CSS rules for every
// note opened, so the style sheet grew without bound and every style recalculation got slower. The same
// appearance now reuses one extension.
const appearanceCache = new Map<string, Extension>()

function editorAppearance(
  settings: MarkdownEditorSettings,
  dark: boolean,
  paperMode = false,
): Extension {
  const key = JSON.stringify([settings.editorFont, settings.editorFontSize, settings.lineHeight, dark, paperMode])
  const cached = appearanceCache.get(key)
  if (cached) return cached
  const built = buildEditorAppearance(settings, dark, paperMode)
  // Settings are dragged through many values (a font size slider); a handful of the latest ones is plenty.
  if (appearanceCache.size >= 16) appearanceCache.delete(appearanceCache.keys().next().value as string)
  appearanceCache.set(key, built)
  return built
}

function buildEditorAppearance(
  settings: MarkdownEditorSettings,
  dark: boolean,
  paperMode = false,
): Extension {
  const surface = EditorView.theme(
    {
      '&': {
        height: '100%',
        backgroundColor: 'transparent',
        color: 'var(--text-primary)',
        fontSize: `${settings.editorFontSize}px`,
      },
      '&.cm-focused': { outline: 'none' },
      '.cm-scroller': {
        overflow: paperMode ? 'clip' : 'auto',
        overscrollBehavior: paperMode ? 'none' : 'auto',
        fontFamily: settings.editorFont,
        lineHeight: String(settings.lineHeight),
      },
      '.cm-content': {
        minHeight: '100%',
        padding: '28px clamp(20px, 4vw, 64px) 42vh',
        caretColor: 'var(--accent)',
      },
      '.cm-line': { padding: '0 2px' },
      '.cm-cursor, .cm-dropCursor': {
        borderLeftColor: 'var(--accent)',
        borderLeftWidth: '2px',
      },
      '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
        backgroundColor: 'color-mix(in srgb, var(--accent) 28%, transparent)',
      },
      '.cm-activeLine': {
        backgroundColor: 'color-mix(in srgb, var(--accent) 5%, transparent)',
      },
      '.cm-gutters': {
        backgroundColor: 'transparent',
        border: 'none',
        color: 'var(--text-faint)',
        paddingLeft: '8px',
      },
      '.cm-activeLineGutter': {
        backgroundColor: 'transparent',
        color: 'var(--text-muted)',
      },
      '.cm-foldGutter .cm-gutterElement': {
        cursor: 'pointer',
        opacity: '0.62',
      },
      '.cm-panels': {
        backgroundColor: 'var(--surface-elevated)',
        color: 'var(--text-primary)',
      },
      '.cm-panels.cm-panels-top': {
        borderBottom: '1px solid var(--border)',
      },
      '.cm-textfield': {
        backgroundColor: 'var(--surface-input)',
        border: '1px solid var(--border)',
        borderRadius: '6px',
        color: 'var(--text-primary)',
        outline: 'none',
      },
      '.cm-tooltip': {
        backgroundColor: 'var(--surface-elevated)',
        border: '1px solid var(--border)',
        borderRadius: '9px',
        boxShadow: 'var(--shadow-lg)',
        color: 'var(--text-primary)',
        overflow: 'hidden',
        // The host under the editor stage ignores hits so it cannot cover the note.
        pointerEvents: 'auto',
      },
      '.cm-searchMatch': {
        backgroundColor: 'color-mix(in srgb, var(--warning) 32%, transparent)',
        outline: '1px solid color-mix(in srgb, var(--warning) 62%, transparent)',
      },
      '.cm-searchMatch.cm-searchMatch-selected': {
        backgroundColor: 'color-mix(in srgb, var(--accent) 36%, transparent)',
      },
      // A background wave, not text-decoration. Chrome's wavy underline is a
      // separate paint for that span and sits the word off the rest of the line.
      '.cm-spelling-error': {
        textDecoration: 'none',
        backgroundImage: spellingWave(dark ? '#ff8d90' : '#c03543'),
        backgroundRepeat: 'repeat-x',
        backgroundPosition: 'left bottom',
        backgroundSize: '6px 3px',
        display: 'inline',
        margin: '0',
        padding: '0',
        border: '0',
        verticalAlign: 'baseline',
        font: 'inherit',
        letterSpacing: 'inherit',
        lineHeight: 'inherit',
      },
      // A word autocorrect just changed: dotted accent underline until the next edit elsewhere.
      '.cm-autocorrected': {
        textDecoration: 'none',
        backgroundImage: 'radial-gradient(circle, var(--accent) 0.7px, transparent 0.85px)',
        backgroundRepeat: 'repeat-x',
        backgroundPosition: 'left bottom',
        backgroundSize: '5px 3px',
      },
      '.cm-tooltip:has(> .cm-spelling-menu)': {
        border: '1px solid var(--border)',
        borderRadius: '10px',
        boxShadow: 'var(--shadow-lg)',
        backgroundColor: 'var(--surface-elevated)',
      },
      '.cm-spelling-menu': {
        minWidth: '200px',
        maxWidth: '320px',
        padding: '6px',
        fontFamily: 'var(--ui-font)',
        fontSize: '13px',
        lineHeight: '1.35',
        display: 'flex',
        flexDirection: 'column',
        gap: '4px',
      },
      '.cm-spelling-menu__word': {
        padding: '4px 8px 2px',
        color: 'var(--text-muted)',
        fontSize: '12px',
        textDecorationLine: 'underline',
        textDecorationStyle: 'wavy',
        textDecorationColor: 'var(--danger)',
        textUnderlineOffset: '3px',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      '.cm-spelling-menu__suggestions, .cm-spelling-menu__actions': {
        display: 'flex',
        flexDirection: 'column',
      },
      '.cm-spelling-menu__actions': {
        borderTop: '1px solid var(--border)',
        paddingTop: '4px',
      },
      '.cm-spelling-menu__note': {
        padding: '5px 8px',
        color: 'var(--text-faint)',
        fontStyle: 'italic',
      },
      '.cm-spelling-menu__item': {
        appearance: 'none',
        border: 'none',
        background: 'transparent',
        color: 'var(--text-primary)',
        font: 'inherit',
        textAlign: 'left',
        padding: '5px 8px',
        borderRadius: '6px',
        cursor: 'pointer',
      },
      '.cm-spelling-menu__suggestion': {
        fontWeight: '600',
      },
      '.cm-spelling-menu__ignore, .cm-spelling-menu__learn, .cm-spelling-menu__revert': {
        color: 'var(--text-muted)',
      },
      '.cm-spelling-menu__item:hover, .cm-spelling-menu__item:focus-visible': {
        backgroundColor: 'color-mix(in srgb, var(--accent) 14%, transparent)',
        color: 'var(--text-primary)',
        outline: 'none',
      },
    },
    { dark },
  )

  return [syntaxHighlighting(noteHighlightStyle), surface]
}

function lineNumberExtensions(enabled: boolean): Extension {
  if (!enabled) return []
  return [lineNumbers(), highlightActiveLineGutter()]
}

/** How far a pressed pointer moves before the press counts as a drag, in px. */
const SELECTION_DRAG_START_PX = 4

/**
 * Scrolls the page along while a text selection is dragged to its upper or lower edge. A press alone never does
 * anything here: near the edge it used to scroll the page away under the pointer and select text, which the next
 * letter then replaced.
 */
const selectionDragAutoScroll = ViewPlugin.fromClass(class {
  private activePointer: number | null = null
  /** Where the selection starts when the press was beside the text; null: the editor's own selection counts. */
  private anchor: number | null = null
  private pressed: EditorSelection | null = null
  private startX = 0
  private startY = 0
  private clientX = 0
  private clientY = 0
  private dragging = false
  private animationFrame = 0
  private readonly pointerSurface: HTMLElement

  constructor(private readonly view: EditorView) {
    // The paper editor contains generous page padding. A selection may start
    // there (especially when dragging back from the end of a long note), so
    // listening only on CodeMirror misses a legitimate upward drag. The
    // closest unified page scroller is still local to this note/editor.
    this.pointerSurface = view.dom.closest<HTMLElement>('.unified-note-view') ?? view.dom
    this.pointerSurface.addEventListener('pointerdown', this.pointerDown)
  }

  private pointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || this.view.state.readOnly || !(event.target instanceof Element)) return
    const inText = this.view.contentDOM.contains(event.target)
    // Only the text itself or the empty paper around it. What lies on the paper (text boxes, pictures, the ink
    // board with its section buttons) and what stands in the text as an element (tick, picture, table, link
    // button) keeps its press. A finger beside the text moves the page.
    if (!inText && (event.pointerType === 'touch' || !event.target.contains(this.view.dom))) return
    if (inText && event.target.closest('[contenteditable="false"], button, input, select, textarea')) return
    this.stop()
    this.activePointer = event.pointerId
    this.startX = this.clientX = event.clientX
    this.startY = this.clientY = event.clientY
    this.pressed = this.view.state.selection
    this.anchor = inText ? null : this.view.posAtCoords({ x: event.clientX, y: event.clientY }, false)
    window.addEventListener('pointermove', this.pointerMove, { passive: true })
    // Not `once`: another pointer's release (a palm, a second finger) would consume the listener and the
    // tracked pointer's own release would never arrive. `stop` removes both.
    window.addEventListener('pointerup', this.pointerUp)
    window.addEventListener('pointercancel', this.pointerUp)
    // The window loses the pointer without a release (another window comes up).
    window.addEventListener('blur', this.stop)
  }

  private pointerMove = (event: PointerEvent) => {
    if (event.pointerId !== this.activePointer) return
    if ((event.buttons & 1) === 0) {
      this.stop()
      return
    }
    this.clientX = event.clientX
    this.clientY = event.clientY
    this.dragging ||= Math.hypot(this.clientX - this.startX, this.clientY - this.startY) >= SELECTION_DRAG_START_PX
    if (this.dragging) this.schedule()
  }

  private pointerUp = (event: PointerEvent) => {
    if (event.pointerId === this.activePointer) this.stop()
  }

  private schedule = () => {
    if (!this.animationFrame) this.animationFrame = window.requestAnimationFrame(this.tick)
  }

  private scrollContainer = () => {
    const paper = resolvePaperCaretScroller(this.view.dom)
    if (paper) return paper
    let candidate: HTMLElement | null = this.view.scrollDOM
    while (candidate) {
      const overflowY = window.getComputedStyle(candidate).overflowY
      if (
        (overflowY === 'auto' || overflowY === 'scroll') &&
        candidate.scrollHeight > candidate.clientHeight + 1
      ) return candidate
      candidate = candidate.parentElement
    }
    return this.view.scrollDOM
  }

  private tick = () => {
    this.animationFrame = 0
    if (this.activePointer === null) return
    // A press in the text: only once the editor has begun a selection with this drag (a finger that moves the page has not).
    const { main } = this.view.state.selection
    if (this.anchor === null && (main.empty || (this.pressed && this.view.state.selection.eq(this.pressed)))) {
      this.schedule()
      return
    }
    const scroller = this.scrollContainer()
    const bounds = scroller.getBoundingClientRect()
    const edge = Math.min(84, Math.max(38, bounds.height * 0.14))
    const upperDistance = bounds.top + edge - this.clientY
    const lowerDistance = this.clientY - (bounds.bottom - edge)
    const direction = upperDistance > 0 ? -1 : lowerDistance > 0 ? 1 : 0
    if (direction) {
      const overflow = direction < 0 ? upperDistance : lowerDistance
      const velocity = direction * Math.min(32, Math.max(3, 3 + overflow / edge * 25))
      const previousTop = scroller.scrollTop
      scroller.scrollTop += velocity
      if (scroller.scrollTop !== previousTop) {
        const head = this.view.posAtCoords({
          x: Math.max(bounds.left + 3, Math.min(bounds.right - 3, this.clientX)),
          y: direction < 0 ? bounds.top + 3 : bounds.bottom - 3,
        }, false)
        const anchor = this.anchor ?? main.anchor
        if (head !== null && head !== main.head) {
          this.view.dispatch({ selection: EditorSelection.single(anchor, head) })
        }
      }
    }
    if (direction) this.schedule()
  }

  private stop = () => {
    this.activePointer = null
    this.anchor = null
    this.pressed = null
    this.dragging = false
    window.removeEventListener('pointermove', this.pointerMove)
    window.removeEventListener('pointerup', this.pointerUp)
    window.removeEventListener('pointercancel', this.pointerUp)
    window.removeEventListener('blur', this.stop)
    if (this.animationFrame) window.cancelAnimationFrame(this.animationFrame)
    this.animationFrame = 0
  }

  destroy() {
    this.stop()
    this.pointerSurface.removeEventListener('pointerdown', this.pointerDown)
  }
})

/**
 * A blinking caret keeps the compositor and GPU process awake for as long as the editor
 * is focused. After a few seconds without typing or caret movement the caret stays solid
 * (like the Windows caret blink timeout); the next edit or selection change blinks again.
 */
const CARET_REST_MS = 8000
const caretRest = ViewPlugin.fromClass(class {
  private timer: number | undefined

  constructor(readonly view: EditorView) {
    this.arm()
  }

  update(update: ViewUpdate) {
    if (update.docChanged || update.selectionSet || update.focusChanged) this.arm()
  }

  private arm() {
    this.view.dom.classList.remove('fn-caret-rest')
    window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => this.view.dom.classList.add('fn-caret-rest'), CARET_REST_MS)
  }

  destroy() {
    window.clearTimeout(this.timer)
  }
})

const paperCaretLock = ViewPlugin.fromClass(class {
  private flingFrames = 0
  private flingId = 0
  private measureQueued = false
  private paper: HTMLElement | null = null

  constructor(readonly view: EditorView) {
    this.paper = resolvePaperCaretScroller(this.view.dom)
    this.view.scrollDOM.addEventListener('scroll', this.onEditorLayerScroll)
    this.paper?.addEventListener('scroll', this.onPaperScroll, { passive: true })
    if (this.view.dom.closest('.unified-paper, .paper-view')) {
      sealNestedEditorScroll(this.view.scrollDOM)
      lockPaperEditorScrollIfNeeded(this.view.dom)
    }
  }

  private holdFling = () => {
    const tick = tickPaperViewportEditorScrollHold(
      resolvePaperCaretScroller(this.view.dom) ?? this.paper,
      this.flingFrames,
    )
    this.flingFrames = tick.remainingFrames
    this.flingId = this.flingFrames > 0 ? requestAnimationFrame(this.holdFling) : 0
  }

  private stayPut = (paper: HTMLElement | null) => {
    const captured = captureGhostTextAroundLock(paper, this.view.dom)
    const now = Date.now()
    if (captured.slip.slip) {
      recordTextMotionDiagnostic(buildTextMotionDiagnosticEvent({
        at: now,
        ...ghostTextDiagnosticFields(captured.before, captured.slip),
      }), now)
    }
    if (captured.back.back) {
      recordTextMotionDiagnostic(buildTextMotionDiagnosticEvent({
        at: now + 1,
        ...ghostTextDiagnosticFields(captured.after, captured.back),
      }), now + 1)
    }
    this.flingFrames = PAPER_EDITOR_FLING_HOLD_FRAMES
    if (!this.flingId) this.flingId = requestAnimationFrame(this.holdFling)
  }

  private onEditorLayerScroll = () => {
    const paper = resolvePaperCaretScroller(this.view.dom) ?? this.paper
    if (paperEditorScrollSealed(paper)) return
    this.stayPut(paper)
  }

  private onPaperScroll = () => {
    // The paper view seals the same layers. A second walk on this event,
    // plus a fresh 16-frame hold, was the scroll hitch.
    if (paperEditorScrollSealed(this.paper)) return
    this.stayPut(this.paper)
  }

  update(update: ViewUpdate) {
    const paper = resolvePaperCaretScroller(update.view.dom) ?? this.paper
    if (paper && paper !== this.paper) {
      this.paper?.removeEventListener('scroll', this.onPaperScroll)
      this.paper = paper
      this.paper.addEventListener('scroll', this.onPaperScroll, { passive: true })
    }
    if (update.docChanged || update.geometryChanged) {
      invalidatePaperEditorScrollSeal(paper)
      this.stayPut(paper)
    } else if (
      // Decoration-only or other no-op updates cannot move the caret or the layout.
      (update.selectionSet || update.viewportChanged || update.focusChanged)
      && !paperEditorScrollSealed(paper)
    ) {
      this.stayPut(paper)
    }
    if (update.docChanged && !this.measureQueued && update.transactions.some((tr) => !tr.annotation(Transaction.userEvent))) {
      // A line the editor has not measured yet counts as one full text line
      // until its measure pass (next frame); the hidden fanotes-ink marker
      // line is 0 px high, so for one frame the text column, the sheet below
      // it and the ink page (which only ever grows) were 28 px too tall.
      // Programmatic edits (marker attach, sync pulls) settle before paint.
      this.measureQueued = true
      queueMicrotask(() => {
        this.measureQueued = false
        // `measure` is public at runtime but not in the typings.
        const view = this.view as EditorView & { measure?: () => void }
        if (view.dom.isConnected && typeof view.measure === 'function') view.measure()
      })
    }
    if (!update.docChanged && !update.selectionSet) return
    const followCaret = update.transactions.some((tr) => {
      const user = tr.annotation(Transaction.userEvent) ?? ''
      if (user.includes('pointer')) return false
      return user === 'select' || user.startsWith('select.') || user === 'input' || user.startsWith('input.')
    })
    update.view.requestMeasure({
      key: 'fanotes-paper-caret',
      read: (view) => view.coordsAtPos(view.state.selection.main.head),
      write: (caret, view) => {
        if (followCaret) applyPaperArrowNavigation(view.dom, caret)
        else lockPaperEditorScrollIfNeeded(view.dom, caret)
      },
    })
  }

  destroy() {
    if (this.flingId) cancelAnimationFrame(this.flingId)
    this.view.scrollDOM.removeEventListener('scroll', this.onEditorLayerScroll)
    this.paper?.removeEventListener('scroll', this.onPaperScroll)
  }
})

/**
 * On paper the editor does not scroll itself and CodeMirror's scroll requests are swallowed: the sheet's
 * scroller has to be panned. A line outside the rendered window is placed by its estimated height.
 */
const showPositionOnPaper = (view: EditorView, position: number) => {
  const scroller = view.dom.closest<HTMLElement>('.paper-view, .unified-note-view')
  if (!scroller) return
  const rendered = position >= view.viewport.from && position <= view.viewport.to
  const node = rendered ? view.domAtPos(position).node : null
  const line = (node instanceof Element ? node : node?.parentElement)?.closest('.cm-line')
  const top = line ? line.getBoundingClientRect().top : view.documentTop + view.lineBlockAt(position).top * view.scaleY
  scroller.scrollTop += top - scroller.getBoundingClientRect().top - scroller.clientHeight * 0.2
  // The user asked for this spot: a remembered camera must not pull the sheet back.
  announcePaperCameraMoved(scroller)
}

/**
 * Dispatches outside changes and keeps the text in its place in the window: the caret's line while it is on the screen,
 * else the line at the top. The sheet's scroller does not do that itself (`overflow-anchor: none`), so lines that came
 * in above pushed everything down. A read-only note (handwriting open) is left alone, its ink must not move.
 */
const dispatchInPlace = (view: EditorView, spec: TransactionSpec & { changes: ChangeSet }) => {
  const scroller = view.state.readOnly || view.dom.closest('.note-text-field') ? null : resolvePaperCaretScroller(view.dom)
  const frame = scroller?.getBoundingClientRect()
  const caret = frame && view.hasFocus ? view.coordsAtPos(view.state.selection.main.head) : null
  const caretShown = Boolean(frame && caret && caret.bottom > frame.top && caret.top < frame.bottom)
  const anchor = frame && (caretShown || scroller!.scrollTop > 0) ? textAnchorFromView(view, caretShown ? caret!.top : frame.top) : null
  const before = anchor && clientYFromTextAnchor(view, anchor)
  view.dispatch(spec)
  if (!scroller || !anchor || before === null) return
  // New lines have an estimated height until they are measured. `measure` is public at runtime but not in the typings.
  ;(view as EditorView & { measure?: () => void }).measure?.()
  const after = clientYFromTextAnchor(view, { ...anchor, pos: spec.changes.mapPos(anchor.pos, 1) })
  if (after === null || Math.abs(after - before) < 0.5) return
  scroller.scrollTop += after - before
  announcePaperCameraMoved(scroller)
}

const paperScrollHandler = EditorView.scrollHandler.of((view, range) => (
  handlePaperEditorScroll(view, range)
))

export const MarkdownEditor = forwardRef<MarkdownEditorHandle, MarkdownEditorProps>(function MarkdownEditor({
  content,
  onChange,
  onSave,
  settings,
  focusToken,
  className = '',
  ariaLabel = 'Markdown-Editor',
  readOnly = false,
  paperMode = false,
  onLanguageDetected,
  onEditActivity,
  foldKey,
  liveNote = null,
  joining = false,
  mayWrite = true,
  onLiveTypedAside,
  onTypingHeld,
  notePath = '',
  onOpenLink,
  embedded,
  onHistoryStep,
  onNewStep,
}: MarkdownEditorProps, forwardedRef) {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  /** Types what waited for this note at the caret, and keeps the keyboard here for a moment. */
  const typeHereRef = useRef<((keys: HeldKey[]) => void) | null>(null)
  const syncingExternalContent = useRef(false)
  const onChangeRef = useRef(onChange)
  const onSaveRef = useRef(onSave)
  const foldKeyRef = useRef(foldKey)
  foldKeyRef.current = foldKey
  const onLanguageDetectedRef = useRef(onLanguageDetected)
  const onEditActivityRef = useRef(onEditActivity)
  const onOpenLinkRef = useRef(onOpenLink)
  onOpenLinkRef.current = onOpenLink
  const embeddedRef = useRef(embedded)
  embeddedRef.current = embedded
  const onHistoryStepRef = useRef(onHistoryStep)
  onHistoryStepRef.current = onHistoryStep
  const onNewStepRef = useRef(onNewStep)
  onNewStepRef.current = onNewStep
  const changeSchedulerRef = useRef<TrailingValueScheduler<() => string> | null>(null)
  /** The text the app has of this note: what this editor last reported, or last took over from it. */
  const appTextRef = useRef(content)
  /** Reported texts the app has not handed back yet, oldest first. */
  const reportedRef = useRef<string[]>([])
  /** What was typed since, as changes of `appTextRef`. */
  const unsentRef = useRef<ChangeSet | null>(null)
  const initialConfigurationAppliedRef = useRef(false)
  const heldTyping = useMemo(() => new HeldTyping(), [])
  /** The person is in a field when this note appears: it does not take the keyboard from there. */
  const leaveFocusRef = useRef(false)
  useLayoutEffect(() => { heldTyping.onHeld = onTypingHeld ?? null }, [heldTyping, onTypingHeld])
  // Before the editor mounts: keys held during a note switch arrive with the mount.
  useLayoutEffect(() => { if (joining) heldTyping.holding = true }, [heldTyping, joining])
  /** Types what waited into the note, or keeps it as a copy when this person may only read it. Also works while the note is locked. */
  const settleHeldTypingRef = useRef(() => {})
  settleHeldTypingRef.current = () => {
    const view = viewRef.current
    if (!mayWrite) heldTyping.holding = false
    if (!view || !heldTyping.waiting) return
    if (!mayWrite) {
      const aside = heldTyping.setAside(view)
      if (aside !== null) onLiveTypedAside?.(aside, liveNote?.path ?? notePath)
      return
    }
    // The join goes on: it reads the text late and merges what was typed meanwhile (mergeLateTyping).
    const locked = view.state.readOnly
    // Only the lock of the text: the element stays as it is, or the focus would go.
    if (locked) view.dispatch({ effects: compartments.editable.reconfigure(editableExtension.slice(1)) })
    heldTyping.finish(view)
    if (locked) view.dispatch({ effects: compartments.editable.reconfigure(editableExtension) })
    heldTyping.holding = joining
  }
  // Not editable, but it can have the focus while the note is being joined. An editable note has the tabindex too: taking it
  // away at the end of the join would drop the focus.
  const editableExtension = [
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    !readOnly || joining ? EditorView.contentAttributes.of({ tabindex: '0', ...(joining ? { 'aria-busy': 'true' } : {}) }) : [],
  ]
  const autocorrectEnabled = settings.spellcheck && settings.autocorrect && !readOnly
  const autocorrectEnabledRef = useRef(autocorrectEnabled)
  autocorrectEnabledRef.current = autocorrectEnabled
  const systemDark = useSystemDarkMode()
  const desktopTheme = useDesktopTheme()
  const resolvedTheme = settings.theme === 'hyprland'
    ? (desktopThemeUsable(desktopTheme) ? (desktopTheme.dark ? 'dark' : 'light') : (systemDark ? 'dark' : 'light'))
    : settings.theme === 'system' ? (systemDark ? 'dark' : 'light') : settings.theme
  const dark = !paperMode && resolvedTheme !== 'light' && resolvedTheme !== 'sepia' && resolvedTheme !== 'snow'

  const compartments = useMemo(
    () => ({
      appearance: new Compartment(),
      lineNumbers: new Compartment(),
      contentAttributes: new Compartment(),
      editable: new Compartment(),
      spelling: new Compartment(),
      history: new Compartment(),
      live: new Compartment(),
      marks: new Compartment(),
      path: new Compartment(),
    }),
    [],
  )

  /** Headings that were folded already when their ink section folded (headingFolds.ts), and how to store that. */
  const keptFoldsRef = useRef(new Set<string>())
  const keepFoldsRef = useRef(() => {})

  onChangeRef.current = onChange
  onSaveRef.current = onSave
  onLanguageDetectedRef.current = onLanguageDetected
  onEditActivityRef.current = onEditActivity

  useImperativeHandle(forwardedRef, () => ({
    format: (action) => {
      const view = viewRef.current
      if (!view || readOnly) return false
      // The caret is in a cell of a table: the button works there, never on the line the editor had its caret in before.
      return formatTableCell(view, action) ?? applyMarkdownFormat(view, action)
    },
    focus: () => viewRef.current?.focus(),
    continueAtEnd: (path, take) => {
      const view = viewRef.current
      if (!view || notePath !== path || readOnly || view.state.readOnly || !typeHereRef.current) return false
      const end = view.state.doc.length
      const insert = /^#{1,6}\s/u.test(view.state.doc.lineAt(end).text) ? '\n\n' : ''
      // The empty lines are no step of the person: undo takes back what was typed, not the room for it.
      view.dispatch({ changes: { from: end, insert }, selection: { anchor: end + insert.length }, scrollIntoView: true, annotations: Transaction.addToHistory.of(false) })
      view.focus()
      typeHereRef.current(take())
      return true
    },
    flushChanges: () => {
      const view = viewRef.current
      if (view) flushTableEdits(view)
      changeSchedulerRef.current?.flush()
    },
    settleHeldTyping: () => {
      settleHeldTypingRef.current()
      const view = viewRef.current
      if (view) flushTableEdits(view)
      changeSchedulerRef.current?.flush()
    },
    textWithHeldTyping: () => (viewRef.current && mayWrite ? heldTyping.peek(viewRef.current) : null),
    foldHeading: (line, collapsed) => {
      const view = viewRef.current
      if (!view) return false
      const lineInfo = view.state.doc.line(Math.min(view.state.doc.lines, Math.max(1, Math.trunc(line))))
      // The range as it was folded: the text may have changed since, and an unfold only takes the exact one.
      const folded: Array<{ from: number; to: number }> = []
      foldedRanges(view.state).between(lineInfo.from, lineInfo.to, (from, to) => { if (from >= lineInfo.from && from <= lineInfo.to) folded.push({ from, to }) })
      const [key] = foldKeysForLines(view.state.doc.toString(), [lineInfo.number])
      const kept = keptFoldsRef.current
      if (!collapsed) {
        // Text the user had folded before the section stays folded.
        if (key && kept.delete(key)) { keepFoldsRef.current(); return false }
        if (!folded.length) return false
        view.dispatch({ effects: folded.map((range) => unfoldEffect.of(range)) })
        return true
      }
      if (key && folded.length) kept.add(key)
      else if (key) kept.delete(key)
      if (folded.length) { keepFoldsRef.current(); return false }
      const range = foldable(view.state, lineInfo.from, lineInfo.to)
      if (!range) return false
      view.dispatch({ effects: foldEffect.of(range) })
      return true
    },
    lineAtClientY: (clientY, zoom = 1) => {
      const view = viewRef.current
      if (!view) return null
      const block = view.lineBlockAtHeight((clientY - view.documentTop) / (zoom > 0 ? zoom : 1))
      return view.state.doc.lineAt(block.from).number - 1
    },
    captureFolds: () => {
      const view = viewRef.current
      if (!view) return []
      const ranges: Array<{ from: number; to: number }> = []
      foldedRanges(view.state).between(0, view.state.doc.length, (from, to) => {
        ranges.push({ from, to })
      })
      return ranges
    },
    restoreFolds: (ranges) => {
      const view = viewRef.current
      if (!view) return
      const effects = []
      foldedRanges(view.state).between(0, view.state.doc.length, (from, to) => {
        effects.push(unfoldEffect.of({ from, to }))
      })
      const length = view.state.doc.length
      for (const range of ranges) {
        if (range.from >= 0 && range.to <= length && range.from < range.to) {
          effects.push(foldEffect.of({ from: range.from, to: range.to }))
        }
      }
      if (effects.length) view.dispatch({ effects })
    },
    revealLine: (line) => {
      const view = viewRef.current
      if (!view) return false
      const target = revealDocumentLine(view.state.doc, line)
      if (!target) return false
      view.dispatch({
        selection: EditorSelection.cursor(target.from),
        effects: EditorView.scrollIntoView(target.from, { y: 'start', yMargin: 48 }),
      })
      view.focus()
      return true
    },
    showLine: (line) => {
      const view = viewRef.current
      const target = view ? revealDocumentLine(view.state.doc, line) : null
      if (!view || !target) return false
      view.dispatch({ selection: EditorSelection.cursor(target.from), effects: EditorView.scrollIntoView(target.from, { y: 'start', yMargin: 48 }) })
      view.focus()
      showPositionOnPaper(view, target.from)
      return true
    },
    getText: () => viewRef.current?.state.doc.toString() ?? null,
    changesPending: () => ({
      coalescer: changeSchedulerRef.current?.pending() ?? false,
      composing: viewRef.current?.composing ?? false,
    }),
    getSelection: () => {
      const view = viewRef.current
      if (!view) return null
      const { from, to } = view.state.selection.main
      return { from, to, text: view.state.sliceDoc(from, to), line: view.state.doc.lineAt(from).number }
    },
    insertText: (text, where) => {
      const view = viewRef.current
      if (!view || readOnly) return false
      const { doc } = view.state
      const head = view.state.selection.main.head
      const at = where === 'start' ? 0 : where === 'end' ? doc.length : where === 'line-end' ? doc.lineAt(head).to : head
      return commitEditorChange(view, at, at, text, at + text.length)
    },
    insertTextAtPoint: (text, x, y) => {
      const view = viewRef.current
      if (!view || readOnly) return false
      const box = view.dom.getBoundingClientRect()
      if (x < box.left || x > box.right || y < box.top || y > box.bottom) return false
      const at = view.posAtCoords({ x, y }) ?? view.state.selection.main.head
      return commitEditorChange(view, at, at, text, at + text.length)
    },
    insertAtOffset: (text, at) => {
      const view = viewRef.current
      if (!view || readOnly) return false
      const position = Math.min(Math.max(0, Math.floor(at)), view.state.doc.length)
      const head = view.state.selection.main.head
      return commitEditorChange(view, position, position, text, head >= position ? head + text.length : head)
    },
    offsetAtPoint: (x, y) => {
      const view = viewRef.current
      if (!view) return null
      const box = view.dom.getBoundingClientRect()
      if (x < box.left || x > box.right || y < box.top || y > box.bottom) return null
      return view.posAtCoords({ x, y }) ?? null
    },
    replaceSelection: (text) => {
      const view = viewRef.current
      if (!view || readOnly) return false
      const { from, to } = view.state.selection.main
      return commitEditorChange(view, from, to, text, from + text.length)
    },
    applyChanges: (changes, expected) => {
      const view = viewRef.current
      if (!view || readOnly || !changes.length) return false
      if (expected !== undefined && view.state.doc.toString() !== expected) return false
      const length = view.state.doc.length
      if (changes.some((change) => change.from < 0 || change.to < change.from || change.to > length)) return false
      view.dispatch({ changes: changes.map((change) => ({ from: change.from, to: change.to, insert: change.insert })), userEvent: 'ai.apply', scrollIntoView: true })
      view.focus()
      return true
    },
    historyDepth: () => (viewRef.current ? { undo: undoDepth(viewRef.current.state), redo: redoDepth(viewRef.current.state) } : null),
    undo: () => {
      const view = viewRef.current
      if (!view || readOnly) return false
      const done = undo(view)
      view.focus()
      return done
    },
    setText: (text) => {
      const view = viewRef.current
      if (!view || readOnly) return false
      const length = view.state.doc.length
      return commitEditorChange(view, 0, length, text, Math.min(text.length, view.state.selection.main.head))
    },
    highlightChanges: () => {
      const view = viewRef.current
      const range = view?.state.selection.main
      if (!view || !range || range.empty) return null
      return formatSelection(view.state, range.from, range.to, 'mark', null)?.changes ?? null
    },
    openFind: () => {
      const view = viewRef.current
      return view ? openSearchPanel(view) : false
    },
    toggleTasks: () => {
      const view = viewRef.current
      if (!view || readOnly) return false
      return toggleTasksInView(view)
    },
  }), [readOnly, notePath])

  /**
   * What is remembered for the note goes by its path, and a renamed or moved note keeps this editor (its key is the note's name,
   * lib/noteMoves). A text box: no remembered caret, folds or sheet anchoring (they belong to a whole note), its own undo key.
   */
  const keptUnderRef = useRef({ caret: '', history: '', folds: foldKey })
  const boxHistory = embedded?.historyKey
  useLayoutEffect(() => {
    Object.assign(keptUnderRef.current, { caret: boxHistory === undefined ? notePath : '', history: boxHistory ?? notePath, folds: foldKey })
    const view = viewRef.current
    if (view && view.state.facet(notePathFacet) !== notePath) view.dispatch({ effects: compartments.path.reconfigure(notePathFacet.of(notePath)) })
  }, [boxHistory, compartments, foldKey, notePath])

  // The note tab is visible in the same commit. CodeMirror's content node has
  // to exist before that commit yields, or the first keystrokes miss the editor.
  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return
    const box = embeddedRef.current
    const kept = keptUnderRef.current
    const changeScheduler = createTrailingValueScheduler((readContent: () => string) => {
      const nextContent = readContent()
      appTextRef.current = nextContent
      reportedRef.current.push(nextContent)
      unsentRef.current = null
      onChangeRef.current(nextContent)
    })
    changeSchedulerRef.current = changeScheduler

    const saveKeymap = keymap.of([
      {
        key: 'Mod-s',
        preventDefault: true,
        run: (view) => {
          changeScheduler.flush()
          void Promise.resolve(onSaveRef.current(view.state.doc.toString())).catch(
            (error: unknown) => console.error('Markdown konnte nicht gespeichert werden.', error),
          )
          return true
        },
      },
    ])

    // Heading folds: restored once the document has text, saved (debounced) when a fold or the text changes.
    const foldPath = kept.folds
    const storedFolds = foldPath ? recallHeadingFolds(foldPath) : []
    keptFoldsRef.current = new Set(foldPath ? recallKeptHeadingFolds(foldPath) : [])
    let foldsReady = !storedFolds.length
    let foldTimer: number | null = null
    let caretTimer: number | null = null
    let caretToRemember: { anchor: number; head: number } | null = null
    const persistCaret = () => {
      if (caretTimer !== null) { window.clearTimeout(caretTimer); caretTimer = null }
      if (caretToRemember && kept.caret) rememberNoteCaret(kept.caret, caretToRemember)
      caretToRemember = null
    }
    let foldView: EditorView | null = null
    const persistFolds = () => {
      foldTimer = null
      if (!kept.folds || !foldView) return
      const { state: current } = foldView
      const lines: number[] = []
      foldedRanges(current).between(0, current.doc.length, (from) => { lines.push(current.doc.lineAt(from).number) })
      rememberHeadingFolds(kept.folds, foldKeysForLines(current.doc.toString(), lines), undefined, undefined, keptFoldsRef.current)
    }
    keepFoldsRef.current = persistFolds
    const applyStoredFolds = () => {
      if (foldsReady || !foldView || foldView.state.doc.length === 0) return
      foldsReady = true
      const target = foldView
      ensureSyntaxTree(target.state, target.state.doc.length, 300)
      const effects = linesForFoldKeys(target.state.doc.toString(), storedFolds).flatMap((line) => {
        const info = target.state.doc.line(line)
        const range = foldable(target.state, info.from, info.to)
        return range ? [foldEffect.of(range)] : []
      })
      if (effects.length) target.dispatch({ effects })
    }

    // Plain Tab indents; after Escape the next Tab leaves the editor (keyboard users are not trapped).
    let tabEscape = false
    const stateExtensions = [
        highlightSpecialChars(),
        selectionBeforeKey,
        compartments.history.of(history()),
        tableWidgetState,
        compartments.live.of([]),
        compartments.path.of(notePathFacet.of(notePath)),
        // The paper scroller (not .cm-scroller) pans the sheet. "Fixed" gutters
        // are `position: sticky; left: 0` and would ride over the first glyphs
        // (82% white) whenever the zoomed sheet is scrolled sideways.
        gutters({ fixed: false }),
        // In a box a click on an arrow must not take the keyboard from the text.
        foldGutter(box ? { domEventHandlers: { mousedown: (_view, _line, event) => { event.preventDefault(); return true } } } : {}),
        drawSelection(),
        caretRest,
        box ? [] : selectionDragAutoScroll,
        touchSelection,
        box ? [] : [paperCaretLock, paperScrollHandler],
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        // In a box the bar floats clear of it (lib/boxTableToolbar.ts).
        search({ top: true, createPanel: createEditorFindPanel }),
        // Enter on an empty list item ends the list, like in a text box; the default of the language package adds a line first.
        // In the address of a link it ends the address, also in a list.
        Prec.high(keymap.of([{ key: 'Enter', run: wordLinkEnter }, { key: 'Enter', run: insertNewlineContinueMarkupCommand({ nonTightLists: false }) }])),
        markdown({ extensions: noteMarkdownExtensions }),
        compartments.marks.of(showMarksFacet.of(Boolean(settings.showFormattingMarks))),
        wordEditingState(),
        // Below the highest keymaps (autocorrect undo on Backspace, tables, menus), above the default ones.
        Prec.high(keymap.of(wordKeymap)),
        wordDomHandlers,
        openLinkFacet.of(onOpenLinkRef.current ? (href: string) => onOpenLinkRef.current?.(href) : null),
        // Before the other handlers: a click on a link opens it instead of moving the caret.
        onOpenLinkRef.current ? linkOpening : [],
        livePreview,
        // The ink anchors are hidden, atomic and protected wherever they sit (never visible, never split).
        box ? [] : inkMarkerExtension(),
        box ? [
          embeddedFacet.of(true),
          boxTableToolbar,
          tableEntryField.init(() => Boolean(box.table)),
          placeholder(box.placeholder),
          // Typing and pasting stop at the box's limit; text from outside (a sync merge) is never cut here.
          EditorState.transactionFilter.of((transaction) => (
            transaction.docChanged && transaction.annotation(Transaction.addToHistory) !== false
            && transaction.newDoc.length > box.maxChars && transaction.newDoc.length > transaction.startState.doc.length ? [] : transaction
          )),
        ] : [],
        tablePaste,
        bulkInsert,
        EditorView.lineWrapping,
        saveKeymap,
        // A step of the whole note (an inserted note) that is next in line goes before the editor's own.
        // Read from the event: with Caps Lock on, Shift+Z arrives as a small z, which a key table takes for an undo.
        Prec.highest(EditorView.domEventHandlers({ keydown: (event) => {
          if (!(event.ctrlKey || event.metaKey) || event.altKey) return false
          const key = event.key.toLowerCase()
          return key === 'z' || (key === 'y' && !event.shiftKey) ? onHistoryStepRef.current?.(key === 'y' || event.shiftKey ? 'redo' : 'undo') ?? false : false
        } })),
        keymap.of([
          { key: 'Mod-Shift-z', preventDefault: true, run: redo },
          { key: 'Mod-b', preventDefault: true, run: (view) => applyMarkdownFormat(view, 'bold') },
          { key: 'Mod-i', preventDefault: true, run: (view) => applyMarkdownFormat(view, 'italic') },
          { key: 'Mod-u', preventDefault: true, run: (view) => applyMarkdownFormat(view, 'underline') },
          { key: 'Mod-k', preventDefault: true, run: (view) => applyMarkdownFormat(view, 'link') },
          // A box: Ctrl+Enter ticks the tasks under the caret like in a note, and on any other line leaves the box (as it always did).
          ...(box ? [{
            key: 'Mod-Enter',
            preventDefault: true,
            run: (target: EditorView) => {
              const { from, to } = target.state.selection.main
              for (let number = target.state.doc.lineAt(from).number; number <= target.state.doc.lineAt(to).number; number += 1) {
                if (/^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]/u.test(target.state.doc.line(number).text)) return toggleTasksInView(target)
              }
              embeddedRef.current?.onEscape()
              return true
            },
          }] : []),
          { key: 'Mod-Enter', preventDefault: true, run: (view) => toggleTasksInView(view) },
          { key: 'Alt-Enter', run: openLinkAtCursor },
          { key: 'ArrowDown', run: enterTableByArrow(1) },
          { key: 'ArrowUp', run: enterTableByArrow(-1) },
          ...(box ? [{ key: 'Escape', run: (target: EditorView) => { if (closeSearchPanel(target)) return true; embeddedRef.current?.onEscape(); return true } }] : []),
          { key: 'Escape', run: () => { tabEscape = true; return false } },
          { key: 'Tab', run: (target) => { if (tabEscape) { tabEscape = false; return false } return listTabCommand(false)(target) } },
          { key: 'Shift-Tab', run: (target) => { if (tabEscape) { tabEscape = false; return false } return listTabCommand(true)(target) } },
          ...closeBracketsKeymap,
          ...editorDefaultKeymap,
          // On a PDF page Ctrl+F stays the find of the whole PDF note, which searches its boxes too.
          ...(box ? [{ key: 'Mod-f', run: (target: EditorView) => !target.dom.closest('.pdf-note-page') && openSearchPanel(target) }] : []),
          { key: 'Mod-h', preventDefault: true, run: openFindAndReplace },
          ...editorSearchKeymap.filter((binding) => !box || binding.key !== 'Mod-f'),
          ...historyKeymap,
          ...foldKeymap,
          ...completionKeymap,
        ]),
        compartments.appearance.of(editorAppearance(settings, dark, paperMode)),
        compartments.lineNumbers.of(lineNumberExtensions(settings.showLineNumbers)),
        compartments.contentAttributes.of(
          EditorView.contentAttributes.of({
            'aria-label': ariaLabel,
            autocapitalize: 'sentences',
            autocomplete: 'off',
            // The browser's own spellcheck paints a second wave and can shift the word.
            spellcheck: 'false',
          }),
        ),
        compartments.editable.of(editableExtension),
        heldTyping.extension,
        compartments.spelling.of(settings.spellcheck
          ? spellingExtensions((language) => onLanguageDetectedRef.current?.(language))
          : []),
        spellingCorrections({
          autocorrectEnabled: () => autocorrectEnabledRef.current,
        }),
        EditorView.domEventHandlers({
          keydown: (event) => { if (event.key !== 'Escape' && event.key !== 'Tab') tabEscape = false },
          blur: () => { tabEscape = false },
        }),
        EditorView.updateListener.of((update) => {
          if (update.transactions.some((transaction) => transaction.docChanged && transaction.annotation(Transaction.addToHistory) !== false && !transaction.isUserEvent('undo') && !transaction.isUserEvent('redo'))) onNewStepRef.current?.()
          if (update.selectionSet && kept.caret) {
            // The caret is remembered per note on this device (not in the note file, no edit).
            const { anchor, head } = update.state.selection.main
            caretToRemember = { anchor, head }
            if (caretTimer !== null) window.clearTimeout(caretTimer)
            caretTimer = window.setTimeout(persistCaret, 400)
          }
          if (update.view.hasFocus && (update.selectionSet || update.docChanged || update.focusChanged || update.transactions.some((transaction) => transaction.effects.length > 0))) {
            editorFormatStore.publish(activeActions(update.state))
          }
          if (foldPath) {
            if (!foldsReady) {
              if (update.docChanged) window.setTimeout(applyStoredFolds, 0)
            } else if (update.docChanged || update.transactions.some((transaction) => transaction.effects.some((effect) => effect.is(foldEffect) || effect.is(unfoldEffect)))) {
              if (foldTimer !== null) window.clearTimeout(foldTimer)
              // A box draws its folds itself when it is left: they are stored by then.
              if (box && !update.docChanged) persistFolds()
              else foldTimer = window.setTimeout(persistFolds, 400)
            }
          }
          if (update.docChanged && !syncingExternalContent.current) {
            // CodeMirror paints immediately. React, word count, outline and
            // autosave receive one trailing snapshot per short typing burst.
            unsentRef.current = unsentRef.current ? unsentRef.current.compose(update.changes) : update.changes
            changeScheduler.push(() => {
              const text = update.state.doc.toString()
              if (!box) bindPaperNoteText(resolvePaperCaretScroller(update.view.dom), text)
              return text
            })
            const report = onEditActivityRef.current
            if (report) {
              for (const transaction of update.transactions) {
                const activity = editActivityFromTransaction(transaction)
                if (activity) report(activity)
              }
            }
          }
        }),
    ]
    const remembered = kept.caret ? recallNoteCaret(kept.caret) : null
    const rememberedSelection = remembered
      ? EditorSelection.single(snapOutOfInkMarkers(content, Math.min(remembered.anchor, content.length)), snapOutOfInkMarkers(content, Math.min(remembered.head, content.length)))
      : undefined
    const boxSelection = box
      ? (box.caret === 'all' ? EditorSelection.single(0, content.length) : EditorSelection.single(box.caret === 'end' ? content.length : Math.max(0, Math.min(box.caret, content.length))))
      : undefined
    const restored = restoreHistoryState(kept.history, content, stateExtensions)
    // A new note under a name that was in use before: its selected title counts, not the caret kept with the old undo history.
    const state = (restored && rememberedSelection && !boxSelection ? restored.update({ selection: rememberedSelection }).state : restored)
      ?? EditorState.create({ doc: content, selection: boxSelection ?? rememberedSelection, extensions: stateExtensions })
    window.addEventListener('pagehide', persistCaret)

    const view = new EditorView({ state, parent: host })
    viewRef.current = view
    foldView = view
    // What was typed since this note was chosen waited for its editor (lib/editorHandoff): it goes in at the caret the note opens
    // with, as one step for undo, and the editor takes the focus unless the person went to a field meanwhile.
    const arrived = box ? null : textEditorArrived(notePath)
    leaveFocusRef.current = !box && personIsInField()
    traceHandoff(`mount active=${document.activeElement?.tagName} held=${arrived ? arrived.keys.length : 'none'}`)
    const typeHere = (keys: HeldKey[]) => {
      if (heldTyping.holding) { for (const key of keys) { if (typeof key === 'string') heldTyping.hold(view, key); else heldTyping.holdKey(view, key) } }
      else if (!view.dom.isConnected || view.state.readOnly) typingNotTaken(keys)
      else typeHeldKeys(view, keys)
    }
    typeHereRef.current = (keys) => {
      if (keys.length > 0) typeHere(keys)
      guardEditorFocus(() => { if (view.dom.isConnected) view.focus() }, typeHere, () => view.dom.isConnected)
    }
    if (arrived) {
      if (arrived.focus) view.focus()
      if (arrived.keys.length > 0) typeHere(arrived.keys)
      if (arrived.focus) guardEditorFocus(() => { if (view.dom.isConnected) view.focus() }, typeHere, () => view.dom.isConnected)
    }
    // A note that already holds a damaged ink anchor is repaired once on open (same link, never doubled); the
    // change travels the normal way, so the repaired text is what autosave writes.
    const repairedOnOpen = box ? state.doc.toString() : repairInkMarkers(state.doc.toString())
    if (repairedOnOpen !== state.doc.toString()) {
      const span = minimalReplacement(state.doc.toString(), repairedOnOpen)
      view.dispatch({ changes: { from: span.from, to: span.to, insert: span.insert }, annotations: [Transaction.addToHistory.of(false), inkMarkerBypass.of(true)] })
    }
    applyStoredFolds()
    if (box) {
      // The caret of a restored history state is where it was left: this open decides (a click, Tab, a new box).
      if (state.selection.main.anchor !== (boxSelection?.main.anchor ?? -1) || state.selection.main.head !== (boxSelection?.main.head ?? -1)) view.dispatch({ selection: boxSelection, effects: box.table ? [openedOnTable.of(null)] : [] })
      view.focus()
      if (box.table) {
        const table = box.table
        // The widget is drawn by the editor's first measure: try again for a few frames until the cell exists.
        const enterCell = (attempt: number) => {
          if (view.dom.isConnected === false) return
          const blocks = tableBlocksOf(view.state)
          const block = blocks.find((entry) => table.offset >= entry.from && table.offset <= entry.to) ?? (Number.isFinite(table.offset) ? undefined : blocks[0])
          if (block && focusTableCell(view, block.from, table.row, table.column)) {
            // The same spot the click was on (the table looks the same in the box as at rest): put the caret there.
            const cell = view.dom.ownerDocument.elementFromPoint(table.x, table.y)?.closest('td, th')
            const range = cell && view.dom.contains(cell) ? view.dom.ownerDocument.caretRangeFromPoint?.(table.x, table.y) : null
            if (range && cell?.contains(range.startContainer)) {
              const selection = view.dom.ownerDocument.getSelection()
              selection?.removeAllRanges()
              selection?.addRange(range)
            }
            return
          }
          if (attempt < 6) window.requestAnimationFrame(() => enterCell(attempt + 1))
        }
        enterCell(0)
      }
    } else {
      bindPaperNoteText(resolvePaperCaretScroller(host), state.doc.toString())
    }
    // The paper camera remembers the text under the viewport edge, not a
    // pixel offset: CodeMirror only estimates the height of unrendered lines.
    const unregisterAnchor = box ? () => undefined : registerPaperTextAnchorProvider(host, {
      anchorAtClientY: (clientY) => textAnchorFromView(view, clientY),
      clientYForAnchor: (anchor) => clientYFromTextAnchor(view, anchor),
    })

    return () => {
      unregisterAnchor()
      window.removeEventListener('pagehide', persistCaret)
      persistCaret()
      if (foldTimer !== null) { window.clearTimeout(foldTimer); persistFolds() }
      // Left before the join was done: what waited is an edit of this note like one made without a connection.
      settleHeldTypingRef.current()
      changeScheduler.flush()
      changeSchedulerRef.current = null
      viewRef.current = null
      typeHereRef.current = null
      rememberHistoryState(kept.history, view.state)
      // Only a switch to a note that mounts a text editor holds keys; a PDF, or an editor closed on its own, holds nothing.
      view.destroy()
    }
    // Editor state is configured through compartments after initial creation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compartments])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    // EditorState.create already received the current props above. Avoid an
    // immediate second full CodeMirror reconfiguration on the first mount;
    // this used to rebuild every compartment and spelling plugin before the
    // user could type a single character.
    if (!initialConfigurationAppliedRef.current) {
      initialConfigurationAppliedRef.current = true
      return
    }
    view.dispatch({
      effects: [
        compartments.appearance.reconfigure(editorAppearance(settings, dark, paperMode)),
        compartments.lineNumbers.reconfigure(
          lineNumberExtensions(settings.showLineNumbers),
        ),
        compartments.contentAttributes.reconfigure(
          EditorView.contentAttributes.of({
            'aria-label': ariaLabel,
            autocapitalize: 'sentences',
            autocomplete: 'off',
            spellcheck: 'false',
          }),
        ),
        compartments.editable.reconfigure(editableExtension),
        compartments.spelling.reconfigure(settings.spellcheck
          ? spellingExtensions((language) => onLanguageDetectedRef.current?.(language))
          : []),
      ],
    })
    if (!settings.spellcheck) onLanguageDetectedRef.current?.('unknown')
    // Only the settings the editor really uses: the whole settings object changes with every unrelated
    // switch (reduce motion, snow, ...), and reconfiguring the editor then costs time in a large note (QA-035).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ariaLabel, compartments, dark, joining, readOnly, settings.editorFont, settings.editorFontSize, settings.lineHeight, settings.showLineNumbers, settings.spellcheck])

  // "Show formatting marks" only swaps the facet the live preview and Word-mode commands read.
  const showMarks = Boolean(settings.showFormattingMarks)
  useEffect(() => {
    const view = viewRef.current
    if (!view || view.state.facet(showMarksFacet) === showMarks) return
    view.dispatch({ effects: compartments.marks.reconfigure(showMarksFacet.of(showMarks)) })
    if (view.hasFocus) editorFormatStore.publish(activeActions(view.state))
  }, [compartments, showMarks])

  // Text from the app: an echo of what this editor reported, or text from outside (sync, file reload, share, ink marker).
  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view) return
    const reported = reportedRef.current
    if (content === appTextRef.current) { reported.length = 0; return }
    // The app renders behind the typing: under load this is an older report while a newer one is on its way. Taking it
    // for outside text removed the last keys and put them back behind the caret.
    const echo = reported.indexOf(content)
    if (echo >= 0) { reported.splice(0, echo + 1); return }

    const next = editorLineEndings(content)
    // Outside text may carry a damaged ink anchor: repair it on the way in.
    const base = editorLineEndings(appTextRef.current)
    const unsent = unsentRef.current
    const update = outsideUpdate(view.state, base, unsent, withOpenEnd(view.state, base, unsent, embeddedRef.current ? next : repairInkMarkers(next)))
    appTextRef.current = content
    reported.length = 0
    unsentRef.current = null
    const scheduler = changeSchedulerRef.current
    scheduler?.cancel()
    syncingExternalContent.current = true
    try {
      // React owns this change. It must not become an undo step itself.
      if (!update.changes.empty) dispatchInPlace(view, { ...update, annotations: [Transaction.addToHistory.of(false), inkMarkerBypass.of(true)] })
    } finally {
      syncingExternalContent.current = false
    }
    const text = view.state.doc.toString()
    if (!embeddedRef.current) bindPaperNoteText(resolvePaperCaretScroller(view.dom), text)
    // Keys the app had not seen yet stayed in the text (or an anchor was repaired): it gets both together now.
    if (text !== next) {
      scheduler?.push(() => text)
      scheduler?.flush()
    }
  }, [content])

  // A report the app got together with a newer one never comes back on its own.
  useLayoutEffect(() => { if (content === appTextRef.current) reportedRef.current.length = 0 })

  // What waited is typed once the note can be edited: after the editor took the shared text over, or at once when the join failed.
  const boundNoteRef = useRef<typeof liveNote>(null)
  const finishHeldTypingRef = useRef(() => {})
  finishHeldTypingRef.current = () => {
    if (!viewRef.current || joining) return
    if (!mayWrite) settleHeldTypingRef.current()
    else if (!readOnly && boundNoteRef.current === liveNote) heldTyping.finish(viewRef.current)
  }

  const onLiveTypedAsideRef = useRef(onLiveTypedAside)
  onLiveTypedAsideRef.current = onLiveTypedAside
  // Live co-editing: the editor takes the shared text over, then every edit and cursor goes through Yjs.
  useEffect(() => {
    const view = viewRef.current
    if (!view || !liveNote) return
    // Only the note this editor shows: a live note of another path (the hook still holds the old one for a moment after a switch) is never bound.
    if (notePath && liveNote.path !== null && liveNote.path !== notePath) return
    let cancelled = false
    void import('../lib/collab/liveEditor').then(({ liveEditorExtension }) => {
      if (cancelled || viewRef.current !== view) return
      if (notePath && liveNote.path !== null && liveNote.path !== notePath) return
      const current = view.state.doc.toString()
      // Text typed after the note was handed the local text (a retry, the join itself) is not overwritten: it joins the shared text.
      const late = liveNote.mergeLateTyping(current)
      if (late && 'aside' in late) onLiveTypedAsideRef.current?.(late.aside, liveNote.path ?? notePath)
      const shared = liveNote.ytext.toString()
      if (current !== shared) {
        // The shared text is the truth now; this is not an undo step. The editor reports it like any change,
        // so the app's copy and the autosave follow.
        dispatchInPlace(view, { ...outsideUpdate(view.state, current, null, shared), annotations: Transaction.addToHistory.of(false) })
        // Reported at once: the shared text is not typing. While it waited for the report, a recovered file with the same
        // edit could arrive as outside text and be merged in a second time.
        changeSchedulerRef.current?.flush()
      }
      view.dispatch({ effects: [compartments.history.reconfigure([]), compartments.live.reconfigure(liveEditorExtension(liveNote))] })
      boundNoteRef.current = liveNote
      finishHeldTypingRef.current()
    }).catch((error: unknown) => {
      // The note is an ordinary one then: what waited must not wait for ever.
      console.warn('[live] could not bind the editor', error)
      if (cancelled) return
      boundNoteRef.current = liveNote
      finishHeldTypingRef.current()
    })
    return () => {
      cancelled = true
      boundNoteRef.current = null
      if (viewRef.current === view) {
        view.dispatch({ effects: [compartments.live.reconfigure([]), compartments.history.reconfigure(history())] })
      }
    }
  }, [compartments, liveNote])

  useEffect(() => { finishHeldTypingRef.current() }, [joining, liveNote, mayWrite, readOnly])

  useEffect(() => {
    if (!autocorrectEnabled) return
    // The exact word lists (≈4.5 MB) load once, after the note is interactive,
    // so opening a note stays inside the startup budget. Until then the
    // spellchecker still underlines; autocorrect simply waits.
    let idle: number | null = null
    const timer = window.setTimeout(() => {
      const run = () => { primeSpellingCorrections().catch((error: unknown) => console.warn('Autokorrektur konnte die Wortlisten nicht laden:', error)) }
      if ('requestIdleCallback' in window) idle = window.requestIdleCallback(run, { timeout: 4_000 })
      else run()
    }, 2_500)
    return () => {
      window.clearTimeout(timer)
      if (idle !== null && 'cancelIdleCallback' in window) window.cancelIdleCallback(idle)
    }
  }, [autocorrectEnabled])

  useEffect(() => {
    const flushWhenHidden = () => {
      if (document.hidden) changeSchedulerRef.current?.flush()
    }
    document.addEventListener('visibilitychange', flushWhenHidden)
    return () => document.removeEventListener('visibilitychange', flushWhenHidden)
  }, [])

  useEffect(() => {
    if (focusToken === undefined) return
    if (leaveFocusRef.current) { leaveFocusRef.current = false; return }
    const frame = window.requestAnimationFrame(() => { if (!personIsInField()) viewRef.current?.focus() })
    return () => window.cancelAnimationFrame(frame)
  }, [focusToken])

  return (
    <>
      <div
        className={`markdown-editor ${paperMode ? 'paper-mode' : ''} ${embedded ? 'is-embedded' : ''} ${className}`.trim()}
        data-theme={dark ? 'dark' : 'light'}
        ref={hostRef}
      />
    </>
  )
})

export default MarkdownEditor
