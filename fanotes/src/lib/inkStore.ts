import { uiFormat } from '../i18n'
import type { DrawingSavePayload, DrawingSaveResult, InkStroke } from '../components/DrawingBoard'
import type { DrawingLibraryDocument, UnsavedSidePages } from '../types'
import type { CarriedInk } from './carriedInk'
import { inkBaseNow, inkBaseOf, judgeInkNote, sureOfNote } from './inkNote'
import { noteMoveTurn, notePathNow } from './noteMoves'
import type { UnsavedInk, UnsavedPage, UnsavedWord } from './unsavedInk'

/**
 * How a window saves pages of handwriting and keeps those it cannot save: the main window, and a subject book in a window of its
 * own. Every board goes through this, so that each has the same rules.
 */

/** Why a page is set apart (`UnsavedReason`, APART_REASONS in electron/unsaved-work.cjs). */
export type ApartWhy = 'replaced' | 'gone' | 'unclear' | 'unread' | 'beside'
/** Who keeps the page of a board that is gone: the window, or the side pages of a PDF, which take it apart first. */
export type KeepsInk = (payload: DrawingSavePayload, reason: 'failed' | 'unread') => void

export type UnsentInk = Record<string, unknown> & { id?: string; title: string; drawingJson: string; noteRelativePath: string; pageKey?: string; pageHolds?: string[] }
/** A page of ink that could not be sent, as a save would send it. */
export const unsentInk = ({ inkSummary: _summary, boardKey: _board, notePath: _note, noteTurn: _turn, late: _late, why, inkBase, ...ink }: DrawingSavePayload, note: string, apart = false): UnsentInk => ({ ...ink, inkBase: inkBaseNow({ inkBase, pageKey: ink.pageKey }), noteRelativePath: note, ...(apart ? { apart, ...(why ? { why } : {}) } : {}) })

/** The path of a board's note now: the board knows the one it started with. */
export const boardNoteNow = (payload?: DrawingSavePayload | null) => payload?.notePath && (notePathNow(payload.notePath, payload.noteTurn ?? noteMoveTurn()) ?? payload.notePath)

/**
 * Writes a page of this board into the note at `path`, only if it is the one it was made on (`sureOfNote`). `settle`: the window
 * takes in what the note has now. `along`: what else is written with it.
 */
export const saveBoardInk = async (store: UnsavedInk<DrawingSavePayload>, payload: DrawingSavePayload, path: string | null, settle: () => Promise<unknown>, along: () => Record<string, unknown> = () => ({})) => {
  const { inkSummary: _summary, boardKey: _board, notePath: _note, noteTurn: _turn, why: _why, ...drawing } = payload
  return sureOfNote(payload.late, settle, async () => store.write({ ...payload, inkBase: await inkBaseOf(payload) }, (inkBase) => window.fanotes.saveDrawing({
    ...drawing, ...(inkBase === undefined ? {} : { inkBase }), noteRelativePath: path ?? undefined, ...along(),
  })))
}

/** Puts a waiting page into the recovery of unsaved work, or takes it out. `side`: that of strokes beside a PDF. True: it is stored. */
export const keepInRecovery = async (key: string, entry: { page: DrawingSavePayload & UnsavedPage; apart: boolean; whole: boolean } | null, sideOf: (key: string) => UnsavedSidePages | null | undefined = () => null): Promise<boolean> => {
  const store = window.fanotes?.unsaved?.keep
  if (!store) return false
  if (!entry) return store(key, null)
  const page = { ...entry.page, inkBase: await inkBaseOf(entry.page) }
  const side = entry.whole ? null : sideOf(key)
  if (!entry.whole) return side ? store(key, { side }) : false
  return store(key, { ...unsentInk(page, boardNoteNow(page) || '', entry.apart), pageKey: key })
}

/** The page a board of this note begins with instead of its file, when one waits that is this note's. */
export const waitingPage = async (store: UnsavedInk<DrawingSavePayload>, path: string) => {
  const waiting = store.pageFor(path)
  if (!waiting) return null
  const verdict = await judgeInkNote(path, waiting.page)
  if (verdict === 'other') store.setApart(waiting.key)
  // It can have been saved meanwhile, or a later state of it come.
  return verdict === 'same' ? store.pageFor(path) : null
}

/** What the window says of a page that could not be saved. `name`: of its note. */
export const unsavedInkWords = (name: string, word: UnsavedWord): { text: string; kind: 'success' | 'error' } => {
  const p = { p1: name }
  if (word === 'saved') return { kind: 'success', text: uiFormat('Die Handschrift in „{p1}“ ist jetzt gespeichert.', 'The handwriting in “{p1}” is saved now.', p) }
  return { kind: 'error', text: word === 'waits' ? uiFormat('Die Handschrift in „{p1}“ ist noch nicht gespeichert – neuer Versuch folgt.', 'The handwriting in “{p1}” is not saved yet – trying again.', p)
    : word === 'stored' ? uiFormat('Was du auf „{p1}“ gezeichnet hast, kann nicht auf diese Seite gespeichert werden. FaNotes behält es und bietet es dir beim nächsten Start als Kopie an.', 'What you drew on “{p1}” cannot be saved onto this page. FaNotes keeps it and offers it to you as a copy at the next start.', p)
      : uiFormat('Was du auf „{p1}“ gezeichnet hast, ist nur noch in diesem Fenster: FaNotes konnte es nirgends speichern. Schaffe Platz auf dem Datenträger, bevor du FaNotes beendest.', 'What you drew on “{p1}” is only in this window now: FaNotes could not store it anywhere. Free some disk space before you quit FaNotes.', p) }
}

/** What the window does for a board beside the open note's (the subject book). */
export type InkWindow = {
  /** `fresh`: from the file, never from a read that began before. Rejects when nobody could read it. */
  load: (path: string, fresh?: boolean) => Promise<DrawingLibraryDocument | null>
  save: (payload: DrawingSavePayload, path: string) => Promise<DrawingSaveResult>
  keep: KeepsInk
  /** A save has met another note under the name. It is over when that one is on the screen. */
  onOtherNote: (path: string) => Promise<void>
  /** Strokes that wait for the page of this note. */
  take: (path: string) => CarriedInk<InkStroke> | null
  /** Goes up when what waits for a note has changed: its page is read again. */
  turn: number
}
/** The board of the book. `giveWay`: another PDF has the name: that one is read, and what was drawn on the one before is set apart. */
export type BookInk = { path: string; giveWay: () => Promise<void> }
