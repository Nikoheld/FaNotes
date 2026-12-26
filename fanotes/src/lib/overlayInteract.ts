/**
 * Keyboard-mode note switches must stay clickable: the overlay is inert, holds
 * no global pointer lock, and is mounted only for notes with saved ink (report
 * 1788698537115: “Everything laggs, i can't press most of the things.”).
 * Saved handwriting itself always loads — a note switch in keyboard mode used
 * to skip the FAMD/ink read, and the handwriting looked deleted.
 */

export type OverlaySession<T = unknown> = { key: number; document: T | null }

/** An overlay session belongs to the note whose ink it was loaded for. */
export type NoteOverlaySession<T = unknown> = OverlaySession<T> & { path: string | null }

/**
 * The render right after a note switch still carries the previous note's
 * session while the active path is already the next note's — the switch
 * effect that replaces the session runs after that commit. Mounting the pair
 * put the previous note's ink on the next note's sheet; the sheet's different
 * size grew the page, marked the document dirty, and the unmount save then
 * wrote that ink under the next note (its marker, its `.famd`) and overwrote
 * the previous note's own record with the remapped strokes. A session renders
 * only for the note it belongs to.
 */
export const overlaySessionForNote = <T>(
  session: NoteOverlaySession<T>,
  notePath: string | null,
): NoteOverlaySession<T> => (
  session.path === notePath ? session : { key: 0, document: null, path: notePath }
)

export type OverlaySwitchState<T = unknown> = {
  drawingOpen: boolean
  session: OverlaySession<T>
}

/** Overlay / live canvas is a hit target only while Stift is on. */
export const overlayHitEnabled = (drawingOpen: boolean) => drawingOpen === true

/** Inline overlay is inert in keyboard mode so it cannot steal clicks or focus. */
export const overlayInert = (inline: boolean, inputActive: boolean) => (
  inline === true && inputActive !== true
)

/**
 * Capture-phase window pointer locks may run only while the inline overlay is
 * the input. Keyboard mode must not install them — leftover capture is what
 * makes ribbon/tab/note controls look dead.
 */
export const overlayGlobalPointerLockOn = (inline: boolean, inputActive: boolean) => (
  inline !== true || inputActive === true
)

/**
 * Keyboard mode unmounts the overlay on the switch itself (the previous note's
 * ink must not linger over the next note). Stift-on keeps a ready session so
 * the pen never waits for the FAMD/ink read.
 */
export const overlaySessionAfterNoteSwitch = <T>(
  switched: OverlaySwitchState<T>,
): OverlaySession<T> => (
  switched.drawingOpen === true
    ? switched.session
    : { key: 0, document: null }
)

/**
 * Saved handwriting is part of the note and shows in both input modes. Stift
 * mode always takes the ready session (an empty page is writable). Keyboard
 * mode mounts the overlay only for notes that actually have saved ink, inert
 * (`overlayInert`), so notes without handwriting stay as light as before and
 * chrome stays clickable — the 1788698537115 lag was a grow loop in the
 * overlay mount, not the mount itself.
 */
export const overlaySessionAfterInkReady = <T>(
  drawingOpen: boolean,
  loaded: OverlaySession<T>,
): OverlaySession<T> => (
  drawingOpen === true || loaded.document !== null
    ? loaded
    : { key: 0, document: null }
)

/** Ink stored inside the note's `.famd` companion carries no library id of its own. */
export const FAMD_INK_ID = 'famd-ink'

/**
 * A FAMD-embedded document takes the note's ink marker id, so its next save
 * updates that note's library record instead of one `famd-ink` record shared
 * by every note. Without a marker the id is cleared and Main assigns a fresh
 * one on save.
 */
export const noteInkDocument = <T extends { id: string }>(
  document: T,
  markerId: string | null,
): T => {
  if (document.id !== FAMD_INK_ID) return document
  return { ...document, id: markerId ?? '' }
}

/** The error of the main process for a drawing record that is there and cannot be read (RECORD_UNREADABLE in electron/main.cjs). */
export const isUnreadableInkRecord = (error: unknown) => (
  String((error as { message?: unknown } | null)?.message ?? error).includes('Die gespeicherte Handschrift der Notiz ist beschädigt')
)

/** What a board is given then: no page it can parse, so it says that the drawing could not be read and writes nothing. */
export const unreadableInkDocument = (markerId: string | null) => ({
  id: markerId ?? '', title: 'Handschrift', updatedAt: '', imageRelativePath: '', dataRelativePath: '', drawingJson: '{',
})

/**
 * Whether the board writes its stroke list. A page that has no record and no
 * ink writes nothing — the pen merely being switched on must not create a
 * `.famd` for every note. A page with a record (loaded from the note, or
 * written by this board) persists even when it is empty: erasing the last
 * stroke has to reach the vault, or the stroke is back on the next open.
 */
export const inkPagePersists = (strokeCount: number, hasRecord: boolean) => (
  strokeCount > 0 || hasRecord === true
)

/**
 * Whether the strokes in memory may not be written. They are not the note's page while it is still loading,
 * restoring, unreadable, or while the note's ink read has not answered: the pen may already be live then (the
 * read-timeout fallback), but a page of only the new strokes would replace the note's real ink.
 */
export const inkSaveBlocked = (state: {
  loadPending: boolean
  hydrating: boolean
  failed: boolean
  readOutstanding: boolean
}) => state.loadPending || state.hydrating || state.failed || state.readOutstanding

/** The loaded page with the strokes drawn on the empty board while its read was outstanding on top. */
export const inkStrokesAfterSlowLoad = <T>(loaded: readonly T[], drawnMeanwhile: readonly T[]): T[] => (
  drawnMeanwhile.length ? [...loaded, ...drawnMeanwhile] : [...loaded]
)

/**
 * The board that saved gets its own page back. The note can have been left and opened again meanwhile: the board that is
 * open now loaded its page from the file and is told to look there (`file`). Handed the other board's page, it took every
 * stroke for a new one, because the file rounds.
 */
export const savedPageGoesTo = (
  session: { path: string | null; key: number },
  notePath: string | null,
  boardKey: number | undefined,
): 'board' | 'file' | 'nobody' => (session.path !== notePath ? 'nobody' : boardKey === undefined || session.key === boardKey ? 'board' : 'file')

/**
 * The note an ink save writes to: the one the board was made for, whatever is open by the time the save runs. `hostNote` is what
 * the host has open now; it counts only for a board that does not name its note. Before, every save took the host's note. A callback of
 * the app always runs as the latest render has it (`useContextFreeCallback`), so a board that saved while it closed was given
 * the note that had just opened, and its whole page replaced that note's handwriting.
 */
export const inkSaveNote = (boardNote: string | null | undefined, hostNote: string | null): string | null => boardNote ?? hostNote

export type AuthoredInkSave = { id: string | null; drawingJson: string }

/**
 * The document the board receives right after its own save is the snapshot
 * it just wrote. Loading it would put back every stroke erased — and drop
 * every stroke drawn — while the save was in flight, and clear the undo
 * history. Only a document this board did not author is loaded.
 */
export const inkDocumentIsOwnSave = (
  authored: AuthoredInkSave | null,
  sourceId: string | null,
  drawingJson: string,
) => (
  authored !== null
  && (authored.drawingJson === drawingJson || (authored.id !== null && authored.id === sourceId))
)

export type DrawingLoadStep = 'mergeRemote' | 'acknowledge' | 'unchanged' | 'reload'

/**
 * The open page's next payload. A changed document for this drawing is merged
 * even when the save made `inkDocumentIsOwnSave` true. The exact snapshot the
 * board just wrote is only acknowledged, so an erase during that save stays erased.
 */
export const drawingLoadStep = (input: {
  loadedId: string | null | undefined
  loadedJson: string | null
  sourceId: string | null
  nextJson: string
  authored: AuthoredInkSave | null
}): DrawingLoadStep => {
  const sameDocument = input.loadedId === input.sourceId
  const jsonChanged = input.loadedJson !== input.nextJson
  const exactEcho = input.authored !== null && input.authored.drawingJson === input.nextJson
  const savedId = input.authored !== null && input.authored.id !== null && input.authored.id === input.sourceId
  if (jsonChanged && !exactEcho && (sameDocument || savedId)) return 'mergeRemote'
  if (exactEcho) return 'acknowledge'
  if (sameDocument) return 'unchanged'
  if (inkDocumentIsOwnSave(input.authored, input.sourceId, input.nextJson)) return 'acknowledge'
  return 'reload'
}

/**
 * Modal chrome hosted inside the drawing board. The text-to-handwriting
 * dialog is a child of `.lw-drawing-board.is-inline.is-input-active`, so a
 * naive “closest board = ink” test would treat its sliders and textarea as
 * the sheet and steal pointer/keyboard/paste.
 */
export const DRAWING_MODAL_CHROME_SELECTOR = '.lw-tth-backdrop, .lw-tth-dialog'

export const DRAWING_INK_SURFACE_SELECTOR = '.lw-canvas-surface, .lw-tablet-canvas, .lw-drawing-board.is-inline.is-input-active'

/** Toolbar, ribbon, menus and form controls — never treat these as ink. */
export const DRAWING_CHROME_SELECTOR = [
  DRAWING_MODAL_CHROME_SELECTOR,
  '.lw-ink-section-control',
  '.editor-toolbar',
  '.toolbar-button',
  '.ink-toolbar-slot',
  '.lw-draw-toolbar',
  '.lw-draw-notice',
  '.lw-conversion-panel',
  '.lw-art-studio',
  '.lw-drafting-panel',
  '.lw-draw-footer',
  '.editor-more-menu',
  '.ribbon',
  '.tabs-bar',
  '.tabs-menu',
  '.note-tab',
  '.paper-view-hud',
  '.sidebar',
  '.ribbon-status',
  '[data-fanotes-drawing-chrome]',
  'button',
  'select',
  'input',
  'textarea',
  'a',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="dialog"]',
].join(', ')

/**
 * Real chrome under a hit. Modal dialogs inside an inline active board stay
 * chrome so a pointerdown cannot start a stroke or preventDefault a slider.
 */
export const drawingChromeFromHit = (hit: EventTarget | null): Element | null => {
  if (!(hit instanceof Element)) return null
  const modal = hit.closest(DRAWING_MODAL_CHROME_SELECTOR)
  if (modal) return hit.closest(DRAWING_CHROME_SELECTOR) ?? modal
  const sectionControl = hit.closest('.lw-ink-section-control')
  if (sectionControl) return sectionControl
  // Also on the sheet: a press on a margin word opens it instead of drawing a dot.
  const margin = hit.closest('.lw-margin-transcript')
  if (margin) return margin
  if (hit.closest(DRAWING_INK_SURFACE_SELECTOR)) return null
  return hit.closest(DRAWING_CHROME_SELECTOR)
}

export const drawingPointerStartsInk = (hit: EventTarget | null) => drawingChromeFromHit(hit) === null

export const isDrawingInkSurfaceTarget = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return false
  if (drawingChromeFromHit(target)) return false
  return Boolean(target.closest(DRAWING_INK_SURFACE_SELECTOR))
}
