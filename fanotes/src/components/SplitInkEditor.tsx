import { useEffect, useState } from 'react'
import { DrawingBoard } from './DrawingBoard'
import type { DrawingSavePayload, DrawingSaveResult } from './DrawingBoard'
import { splitInkBoardFor, type SplitInkLoaded } from '../lib/splitInk'
import type { AppSettings, DrawingLibraryDocument, PaperStyle } from '../types'

/** Pen editor for the focused split pane. It keeps its own undo stack and autosave. */
export function SplitInkEditor({
  path,
  noteName,
  title,
  load,
  settings,
  paper,
  onSaveDrawing,
}: {
  path: string
  /** Stays the same when the note is renamed or moved: its board stays too. */
  noteName: string
  title: string
  load: () => Promise<DrawingLibraryDocument | null>
  settings: AppSettings
  paper?: PaperStyle
  onSaveDrawing: (payload: DrawingSavePayload, notePath: string) => Promise<DrawingSaveResult>
}) {
  const [loaded, setLoaded] = useState<SplitInkLoaded<DrawingLibraryDocument> | null>(null)
  useEffect(() => {
    let cancelled = false
    setLoaded((prev) => (prev && prev.path === noteName ? prev : null))
    void load().then((next) => { if (!cancelled) setLoaded({ path: noteName, document: next }) })
    return () => { cancelled = true }
  }, [load, noteName])
  // Only the note whose ink was loaded gets a board. The board is keyed by that note, so switching notes unmounts
  // the old board (its unmount save still goes to its own note) instead of reusing it with the new note's path.
  const ready = splitInkBoardFor(loaded, noteName)
  if (!ready) return null
  const document = ready.document
  return (
    <DrawingBoard
      key={noteName}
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
      notePath={path}
      onSaveDrawing={(payload) => onSaveDrawing(payload, payload.notePath ?? path)}
      onClose={() => undefined}
      onInsertMarkdown={() => false}
      onSettingsChange={() => undefined}
      onDirtyChange={() => undefined}
      onOpenGlyphenWerk={() => undefined}
    />
  )
}
