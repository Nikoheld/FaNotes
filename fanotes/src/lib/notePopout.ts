// Notes and PDFs in windows of their own: what the main window and such a window tell each other.
//
// The pop-out never writes. Its note stays a tab of the main window (`popout`, and `hidden` while only the pop-out shows
// it), so autosave, conflicts, the .fanote working copy, rename, trash, sync and the questions at quit treat it like any
// open note. What the user marks in the pop-out is sent here as an edit, and shows there once the main window has it.

import { companionNotePath, isPdfNotePath } from './famd'
import { isExternalNotePath } from './externalNote'
import type { PdfNoteMarkRequest } from './pdfMarkHistory'
import type { AppSettings, NoteTab, PaperStyle } from '../types'
import type { TabHold } from './useExternalTabChanges'

export type TextChangeSpec = { from: number; to: number; insert: string }

/** The note as the main window has it now. */
export type NotePopoutState = {
  id: string
  path: string
  title: string
  pdf: boolean
  content: string
  /** Why nothing can be changed at the moment (a conflict, a deleted file). */
  hold: TabHold['kind'] | null
  /** Paper chosen for this note, when the main window knows it. */
  paper: PaperStyle | null
  /** Counts up when handwriting, text boxes, links or the PDF's pictures changed on disk: read them again. */
  rev: number
  /** Number of this state; a text edit names the one it was made from. */
  seq: number
}

export type NotePopoutView = { id?: string; state?: NotePopoutState | null; settings?: Partial<AppSettings> | null; onTop?: boolean }

/** What a pop-out asks of the main window; `closed` comes from the main process when its window went away. */
export type NotePopoutRequest =
  | { type: 'return' }
  | { type: 'edit' }
  | { type: 'link'; href: string }
  | { type: 'open'; path: string }
  | { type: 'mark-pdf'; edit: PdfNoteMarkRequest }
  | { type: 'mark-text'; changes: TextChangeSpec[]; seq: number }

export type NotePopoutIncoming = (NotePopoutRequest | { type: 'closed' }) & { id: string }

/** What the main window tells a pop-out besides the note itself. */
export type NotePopoutMessage =
  | { type: 'reveal'; anchor: string }
  /** The edit was made from a text that is not the current one. */
  | { type: 'stale' }

export type NotePopoutApi = {
  open: (request: { id: string; path: string; title: string; at?: { x: number; y: number } | null; quiet?: boolean }) => Promise<{ id: string; existing: boolean }>
  publish: (update: { ids?: string[]; states?: NotePopoutState[]; settings?: Partial<AppSettings> }) => Promise<boolean>
  /** Brings a pop-out to the front; without an id the main window. */
  focus: (id?: string) => Promise<boolean>
  tell: (id: string, message: NotePopoutMessage) => Promise<boolean>
  /** Where a dragged tab was let go, when that is outside the main window (null also where the system does not say). */
  dropPoint: () => Promise<{ x: number; y: number } | null>
  onRequest: (callback: (request: NotePopoutIncoming) => void) => () => void
  read: () => Promise<NotePopoutView | null>
  ask: (request: NotePopoutRequest) => Promise<boolean>
  setOnTop: (on: boolean) => Promise<boolean>
  onView: (callback: (view: NotePopoutView) => void) => () => void
  onMessage: (callback: (message: NotePopoutMessage) => void) => () => void
}

const HASH = '#note-popout='

/** The id of the pop-out this window is, or null in every other window. */
export const notePopoutId = (hash: string): string | null => {
  if (!hash.startsWith(HASH)) return null
  try { return decodeURIComponent(hash.slice(HASH.length)) || null } catch { return null }
}

/** Notes and PDFs; a story, a web page or an Office file has its own view. */
export const canPopOut = (path: string | null | undefined): path is string => Boolean(path) && /\.(?:md|markdown|pdf)$/iu.test(path!)

/** The tabs the tab bar shows; the others are open only in a window of their own. */
export const visibleTabs = <T extends Pick<NoteTab, 'hidden'>>(tabs: readonly T[]): T[] => tabs.filter((tab) => !tab.hidden)

/** The tabs after `path` was closed in the tab bar: a note with its own window goes on there. */
export const tabsAfterClose = <T extends Pick<NoteTab, 'path' | 'popout' | 'hidden'>>(tabs: readonly T[], path: string, keepPopout: boolean): T[] => (
  tabs.flatMap((tab) => (tab.path !== path ? [tab] : keepPopout && tab.popout ? [{ ...tab, hidden: true }] : []))
)

/** `text` with the edits (positions in `text`, in any order); null when they do not fit it. */
export const applyTextChanges = (text: string, changes: readonly TextChangeSpec[]): string | null => {
  let next = text
  let before = text.length
  for (const change of [...changes].sort((a, b) => b.from - a.from)) {
    const { from, to, insert } = change
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > before || typeof insert !== 'string') return null
    next = next.slice(0, from) + insert + next.slice(to)
    before = from
  }
  return next
}

// Named one by one: the settings also hold keys and tokens, which have no business in another window.
const VIEW_SETTINGS = [
  'theme', 'accent', 'accentSecondary', 'uiFont', 'uiLanguage', 'editorFont', 'editorFontSize', 'previewFontSize', 'lineHeight', 'contentWidth',
  'readableLineLength', 'sidebarWidth', 'rightPanelWidth', 'showLineNumbers', 'showFormattingMarks', 'compactMode', 'reduceMotion', 'glassEffects',
  'workspaceBackground', 'customCss', 'paperStyle', 'paperSquareMm', 'smoothing', 'viewZoomSpeed', 'viewZoomMax',
] as const satisfies ReadonlyArray<keyof AppSettings>

export const popoutSettings = (settings: AppSettings): Partial<AppSettings> => (
  Object.fromEntries(VIEW_SETTINGS.flatMap((key) => (settings[key] === undefined ? [] : [[key, settings[key]]]))) as Partial<AppSettings>
)

/** Whether a change reported for `changed` can have touched what is drawn over the note at `path`. */
export const touchesNoteLayers = (path: string, changed: string) => (
  changed === path || (!isExternalNotePath(path) && changed === companionNotePath(path, '.famd')) || (isPdfNotePath(path) && changed.startsWith(`${path}.`))
)
