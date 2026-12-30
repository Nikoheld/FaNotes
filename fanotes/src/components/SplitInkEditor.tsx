import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { DrawingBoard } from './DrawingBoard'
import type { DrawingBoardHandle, DrawingBoardProps, DrawingSavePayload, DrawingSaveResult } from './DrawingBoard'
import { registerCloseSaver } from '../lib/closeSavers'
import { splitInkBoardFor, type SplitInkLoaded } from '../lib/splitInk'
import { isAnotherNote, wasSetAside } from '../lib/unsavedInk'
import { externalInkRetryDelay } from '../lib/inkExternalReload'
import type { AppSettings, DrawingLibraryDocument, PaperStyle } from '../types'

/** Pen editor for the focused split pane and for a subject book. It keeps its own undo stack and autosave. */
/** `unsaved`: also a stroke that is still under the pen. `replace`: another note has the name: its page takes the place of the board, `aside` right before. */
export type SplitInkFlush = { unsaved: () => boolean; flush: () => Promise<void>; board: () => DrawingBoardHandle | null; replace: (aside: () => void) => Promise<void> }

export function SplitInkEditor({
  path,
  noteName,
  title,
  load,
  settings,
  paper,
  onSaveDrawing,
  onUnsavedInk,
  onOtherNote,
  takeCarriedInk,
  flushRef,
  inputActive = true,
  sectionsEnabled = true,
}: {
  path: string
  /** Stays the same when the note is renamed or moved: its board stays too. */
  noteName: string
  title: string
  /** `fresh`: from the file, never from a read that began before. */
  load: (fresh?: boolean) => Promise<DrawingLibraryDocument | null>
  settings: AppSettings
  paper?: PaperStyle
  onSaveDrawing: (payload: DrawingSavePayload, notePath: string) => Promise<DrawingSaveResult>
  onUnsavedInk: DrawingBoardProps['onUnsavedInk']
  /** The board could not save because another note has the name now. It is over when that one is on the screen. */
  onOtherNote: () => Promise<void>
  takeCarriedInk: DrawingBoardProps['takeCarriedInk']
  /** What the rest of the app asks before the note or the app closes; null while no board is shown here. */
  flushRef: { current: SplitInkFlush | null }
  /** False: the page is only shown. */
  inputActive?: boolean
  sectionsEnabled?: boolean
}) {
  const [loaded, setLoaded] = useState<SplitInkLoaded<DrawingLibraryDocument> | null>(null)
  /** Counts the pages read while the board is open: their new strokes join it. */
  const [arrived, setArrived] = useState(0)
  /** Goes up when the open board could not take a page: it is made again, once everything on it is saved. */
  const [boardTurn, setBoardTurn] = useState(0)
  const [refused, setRefused] = useState(0)
  const remadeRef = useRef(0)
  /** Counts the saves of a board of this note that has closed: the open one does not have what they wrote. */
  const [savedElsewhere, setSavedElsewhere] = useState(0)
  // The rest of the app asks here before it closes, renames or deletes: this board is not the one of the open note.
  const boardRef = useRef<DrawingBoardHandle>(null)
  const dirtyRef = useRef(false)
  const aliveRef = useRef(true)
  const asideRef = useRef<{ run: () => void; done: () => void } | null>(null)
  const otherNoteRef = useRef(onOtherNote)
  otherNoteRef.current = onOtherNote
  const pathRef = useRef(path)
  pathRef.current = path
  useEffect(() => {
    const unsaved = () => dirtyRef.current || Boolean(boardRef.current?.penDown())
    // One after the other: two first saves at once would each make a page of their own.
    let last: Promise<unknown> = Promise.resolve()
    const flush = () => {
      const run = last.then(async () => {
        for (let round = 0; round < 4 && unsaved(); round += 1) {
          const board = boardRef.current
          try { await board?.flush(); return } catch (error) {
            if (!isAnotherNote(error)) throw error
            // It has given way already: the next one has strokes of its own.
            if (!wasSetAside(board?.pageKey)) { await otherNoteRef.current(); return }
          }
        }
      })
      last = run.catch(() => undefined)
      return run
    }
    const unregister = registerCloseSaver({
      get path() { return pathRef.current },
      save: async () => { await flush(); return true },
      ink: () => {
        const page = unsaved() ? boardRef.current?.unsavedInk(true) : null
        return page ? { path: pathRef.current, page } : null
      },
    })
    aliveRef.current = true
    flushRef.current = { unsaved, flush, board: () => boardRef.current, replace: (aside) => new Promise((resolve) => {
      asideRef.current?.done()
      asideRef.current = { run: aside, done: resolve }
      setRefused((current) => current + 1)
    }) }
    return () => { unregister(); aliveRef.current = false; flushRef.current = null; asideRef.current?.done() }
  }, [flushRef])
  // A board that has closed still reports, when its last save ends: that says nothing about the next one.
  const shownRef = useRef<string | null>(null)
  if (shownRef.current !== noteName) {
    shownRef.current = noteName
    dirtyRef.current = false
    remadeRef.current = refused
  }
  const noteDirty = (dirty: boolean) => {
    if (!aliveRef.current || shownRef.current !== noteName) return
    dirtyRef.current = dirty
  }
  /** One board: made again for another note and after a refused page. */
  const board = useMemo(() => ({ noteName, boardTurn }), [boardTurn, noteName])
  const boardNowRef = useRef(board)
  boardNowRef.current = board
  const loadedRef = useRef(loaded)
  loadedRef.current = loaded
  const savesRef = useRef(0)
  /** The page of the last save, until a page of the file has been taken: the board must know it as its own before it is given another. */
  const savedJsonRef = useRef<string | null>(null)
  /** The board gets the page it saved back, as the board of the open note does: the next page of the file is compared with that one. */
  const save = async (payload: DrawingSavePayload) => {
    const turn = ++savesRef.current
    const result = await onSaveDrawing(payload, payload.notePath ?? path)
    if (!aliveRef.current || shownRef.current !== noteName) return result
    if (boardNowRef.current !== board) {
      setSavedElsewhere((current) => current + 1)
      return result
    }
    // Only the newest: an older page would be compared with what the board has written since.
    if (turn === savesRef.current && result && typeof result === 'object' && 'id' in result) {
      const { id, title: savedTitle, updatedAt, imageRelativePath = '', dataRelativePath = '', inkVersion } = result
      savedJsonRef.current = payload.drawingJson
      setLoaded({
        path: noteName,
        document: { id, title: savedTitle ?? payload.title, updatedAt: updatedAt ?? new Date().toISOString(), imageRelativePath, dataRelativePath, drawingJson: payload.drawingJson, ...(inkVersion ? { inkVersion } : {}) },
      })
    }
    return result
  }
  // Reads the page: at first, when it changed in the file, and when the board could not take one. A page is given to an open board only
  // while everything on it is saved and no pen is down, and one that was read while the board saved is read again. What cannot be read
  // leaves the page as it is. Nothing is hurried here: a flush would end the stroke under the pen, and the board saves by itself.
  useEffect(() => {
    let cancelled = false
    const remake = refused !== remadeRef.current
    const open = () => loadedRef.current?.path === noteName
    const busy = () => open() && (asideRef.current ? Boolean(boardRef.current?.penDown()) : dirtyRef.current || Boolean(boardRef.current?.inUse())
      || (savedJsonRef.current !== null && loadedRef.current?.document?.drawingJson !== savedJsonRef.current))
    setLoaded((prev) => (prev && prev.path === noteName ? prev : null))
    void (async () => {
      let missing = 0
      for (let attempt = 0; !cancelled; attempt += 1) {
        if (!busy()) {
          const saves = savesRef.current
          const first = !open()
          const read = await load(!first).then((value) => ({ value }), () => null)
          if (cancelled) return
          if (read && !busy() && saves === savesRef.current) {
            if (read.value || first || asideRef.current) {
              const show = () => {
                savedJsonRef.current = null
                setLoaded({ path: noteName, document: read.value })
                setArrived((current) => current + 1)
                if (remake) {
                  remadeRef.current = refused
                  setBoardTurn((current) => current + 1)
                }
              }
              const aside = asideRef.current
              asideRef.current = null
              if (!aside) { show(); return }
              // The page of another note: nothing can be drawn between the two boards.
              flushSync(() => { aside.run(); dirtyRef.current = false; show() })
              aside.done()
              return
            }
            // No handwriting there any more: the page on the board stays. It may only be about to be written.
            missing += 1
            if (missing > 20) return
          }
        }
        await new Promise((resolve) => { window.setTimeout(resolve, externalInkRetryDelay(attempt)) })
      }
    })()
    return () => { cancelled = true }
  }, [load, noteName, refused, savedElsewhere])
  // Only the note whose ink was loaded gets a board. The board is keyed by that note, so switching notes unmounts
  // the old board (its unmount save still goes to its own note) instead of reusing it with the new note's path.
  const ready = splitInkBoardFor(loaded, noteName)
  if (!ready) return null
  const document = ready.document
  return (
    <Fragment key={boardTurn}>
      <DrawingBoard
        key={noteName}
        externalInkSeq={arrived}
        onExternalInkRefused={() => setRefused((current) => current + 1)}
        ref={boardRef}
        settings={settings}
        drawingId={document?.id}
        initialDrawingJson={document?.drawingJson}
        packedInk={document?.packedInk}
        inkVersion={document ? document.inkVersion : null}
        inkPageKey={document?.pageKey}
        title={title}
        inline
        inputActive={inputActive}
        pagePaperStyle={paper}
        sectionsEnabled={sectionsEnabled}
        // Never the board of the open note: a save that ends when the note has become that one sends its board to the file.
        boardKey={-1}
        notePath={path}
        onSaveDrawing={save}
        onClose={() => undefined}
        onInsertMarkdown={() => false}
        onSettingsChange={() => undefined}
        onDirtyChange={noteDirty}
        onUnsavedInk={onUnsavedInk}
        takeCarriedInk={takeCarriedInk}
        onOpenGlyphenWerk={() => undefined}
      />
    </Fragment>
  )
}
