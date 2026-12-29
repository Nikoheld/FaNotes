import { Fragment, useEffect, useRef, useState } from 'react'
import { DrawingBoard } from './DrawingBoard'
import type { DrawingBoardHandle, DrawingBoardProps, DrawingSavePayload, DrawingSaveResult } from './DrawingBoard'
import { registerCloseSaver } from '../lib/closeSavers'
import { readUntilItWorks, splitInkBoardFor, type SplitInkLoaded } from '../lib/splitInk'
import { externalInkRetryDelay } from '../lib/inkExternalReload'
import type { AppSettings, DrawingLibraryDocument, PaperStyle } from '../types'

/** Pen editor for the focused split pane. It keeps its own undo stack and autosave. */
/** `unsaved`: also a stroke that is still under the pen. */
export type SplitInkFlush = { unsaved: () => boolean; flush: () => Promise<void> }

export function SplitInkEditor({
  path,
  noteName,
  title,
  load,
  settings,
  paper,
  onSaveDrawing,
  onUnsavedInk,
  flushRef,
}: {
  path: string
  /** Stays the same when the note is renamed or moved: its board stays too. */
  noteName: string
  title: string
  load: () => Promise<DrawingLibraryDocument | null>
  settings: AppSettings
  paper?: PaperStyle
  onSaveDrawing: (payload: DrawingSavePayload, notePath: string) => Promise<DrawingSaveResult>
  onUnsavedInk: DrawingBoardProps['onUnsavedInk']
  /** What the rest of the app asks before the note or the app closes; null while no board is shown here. */
  flushRef: { current: SplitInkFlush | null }
}) {
  const [loaded, setLoaded] = useState<SplitInkLoaded<DrawingLibraryDocument> | null>(null)
  /** Counts the pages read while the board is open: their new strokes join it. */
  const [arrived, setArrived] = useState(0)
  /** Goes up when the open board could not take a page: it is made again, once everything on it is saved. */
  const [boardTurn, setBoardTurn] = useState(0)
  const [refused, setRefused] = useState(0)
  const remadeRef = useRef(0)
  useEffect(() => {
    let cancelled = false
    setLoaded((prev) => (prev && prev.path === noteName ? prev : null))
    void readUntilItWorks(load, () => !cancelled).then((read) => {
      if (!read) return
      setLoaded({ path: noteName, document: read.value })
      setArrived((current) => current + 1)
    })
    return () => { cancelled = true }
  }, [load, noteName])
  // The rest of the app asks here before it closes, renames or deletes: this board is not the one of the open note.
  const boardRef = useRef<DrawingBoardHandle>(null)
  const dirtyRef = useRef(false)
  const aliveRef = useRef(true)
  const pathRef = useRef(path)
  pathRef.current = path
  useEffect(() => {
    const unsaved = () => dirtyRef.current || Boolean(boardRef.current?.penDown())
    const flush = async () => { if (unsaved()) await boardRef.current?.flush() }
    const unregister = registerCloseSaver({
      get path() { return pathRef.current },
      save: async () => { await flush(); return true },
      ink: () => {
        const page = unsaved() ? boardRef.current?.unsavedInk(true) : null
        return page ? { path: pathRef.current, page } : null
      },
    })
    aliveRef.current = true
    flushRef.current = { unsaved, flush }
    return () => { unregister(); aliveRef.current = false; flushRef.current = null }
  }, [flushRef])
  // A board that has closed still reports, when its last save ends: that says nothing about the next one.
  const shownRef = useRef<string | null>(null)
  if (shownRef.current !== noteName) {
    shownRef.current = noteName
    dirtyRef.current = false
  }
  const noteDirty = (dirty: boolean) => {
    if (!aliveRef.current || shownRef.current !== noteName) return
    dirtyRef.current = dirty
  }
  useEffect(() => {
    if (refused === remadeRef.current) return undefined
    let cancelled = false
    const inUse = () => dirtyRef.current || Boolean(boardRef.current?.inUse())
    void (async () => {
      for (let attempt = 0; !cancelled; attempt += 1) {
        if (inUse()) await boardRef.current?.flush().catch(() => undefined)
        const read = inUse() ? null : await readUntilItWorks(load, () => !cancelled)
        if (cancelled) return
        if (read && !inUse()) {
          remadeRef.current = refused
          setLoaded({ path: noteName, document: read.value })
          setBoardTurn((current) => current + 1)
          return
        }
        await new Promise((resolve) => { window.setTimeout(resolve, externalInkRetryDelay(attempt)) })
      }
    })()
    return () => { cancelled = true }
  }, [load, noteName, refused])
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
        title={`Handschrift · ${title}`}
        inline
        inputActive
        pagePaperStyle={paper}
        sectionsEnabled
        // Never the board of the open note: a save that ends when the note has become that one sends its board to the file.
        boardKey={-1}
        notePath={path}
        onSaveDrawing={(payload) => onSaveDrawing(payload, payload.notePath ?? path)}
        onClose={() => undefined}
        onInsertMarkdown={() => false}
        onSettingsChange={() => undefined}
        onDirtyChange={noteDirty}
        onUnsavedInk={onUnsavedInk}
        onOpenGlyphenWerk={() => undefined}
      />
    </Fragment>
  )
}
