import { useCallback, useEffect, useRef, useState } from 'react'
import type { DrawingLibraryDocument } from '../types'
import type { DrawingSavePayload, DrawingSaveResult } from './DrawingBoard'
import { noteMoveTurn, notePathNow, writeNoteInk } from '../lib/noteMoves'
import { inkSaveNote } from '../lib/overlayInteract'
import { inkJsonForRewrite } from '../lib/packedInk'
import {
  mergePdfSideInk,
  parsePdfSidePages,
  serializePdfSidePages,
  splitPdfSideInk,
  type MergedSideInk,
  type PdfSideLayout,
  type PdfSidePagesStore,
} from '../lib/pdfSidePages'

/** What PdfNoteView reports while side pages are laid out. `epoch` changes with any re-layout the ink must follow. */
export type PdfSideLayoutHandle = { path: string; epoch: string; measure: () => PdfSideLayout | null }

/** `path`: the PDF whose ink and side pages the document was made from. */
export type PdfSideBoard = { path: string | null; key: number; document: DrawingLibraryDocument | null }

const MEMORY_KEY = 'fanotes.pdfSidePages.v1'
/** Side boards get keys of their own, far from the app's drawing-session counter. */
let sideBoardKey = 1_000_000_000

const readMemory = (): Record<string, true> => {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(MEMORY_KEY) ?? '{}') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).filter(([, value]) => value === true)) as Record<string, true>
  } catch {
    return {}
  }
}

const writeMemory = (memory: Record<string, true>) => {
  try {
    window.localStorage.setItem(MEMORY_KEY, JSON.stringify(memory))
  } catch {
    // Without storage the toggle lasts for this window only.
  }
}

/** Side pages need the desktop bridge (the companion lives in the vault's `.fanotes/`). */
export const pdfSidePagesAvailable = () => (
  typeof window !== 'undefined'
  && window.fanotes?.platform !== 'web'
  && typeof window.fanotes?.readPdfSidePages === 'function'
  && typeof window.fanotes?.writePdfSidePages === 'function'
)

type Source = {
  path: string
  pdfDocument: DrawingLibraryDocument | null
  pdfDrawing: Record<string, unknown> | null
  store: PdfSidePagesStore | null
  fileExists: boolean
}

type Context = {
  path: string
  source: Source
  epoch: string
  merged: MergedSideInk
  layout: PdfSideLayout
  pdfDocument: DrawingLibraryDocument | null
  lastPdfFingerprint: string
  lastSideFingerprint: string
  /** The version of the ink on the PDF this board was made from (`inkBase` of a save). */
  inkVersion?: string
  fileExists: boolean
}

const parseDrawing = (document: DrawingLibraryDocument | null): Record<string, unknown> | null => {
  if (!document) return null
  try {
    const parsed = JSON.parse(inkJsonForRewrite(document)) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

/**
 * Side pages beside a PDF note: the per-note toggle, and while it is on the
 * one ink board that covers the PDF pages and the side pages. The board opens
 * a merged document (`mergePdfSideInk`) and every save is split back into the
 * PDF's own ink and the side companion (`splitPdfSideInk`).
 */
export function usePdfSidePages(options: {
  activePath: string | null
  /** The same note under any path: a rename or a move leaves the board and its page as they are. */
  activeNote: string | null
  isPdfActive: boolean
  /** The drawing session's key for the active note; a new key means the note's ink was read again. */
  sessionKey: number
  title: string
  readPdfInk: (path: string) => Promise<DrawingLibraryDocument | null>
  flushBoard: () => Promise<void>
  reloadNoteInk: (path: string) => void
  saveDrawing: (payload: DrawingSavePayload, notePath?: string | null) => Promise<DrawingSaveResult>
  onError: (message: string) => void
}) {
  const { activePath, activeNote, isPdfActive, sessionKey } = options
  const available = pdfSidePagesAvailable()
  const [memory, setMemory] = useState<Record<string, true>>(() => (available ? readMemory() : {}))
  const shown = Boolean(available && isPdfActive && activePath && memory[activePath])
  const [source, setSource] = useState<Source | null>(null)
  const [layoutHandle, setLayoutHandle] = useState<PdfSideLayoutHandle | null>(null)
  const [board, setBoard] = useState<PdfSideBoard | null>(null)
  const optionsRef = useRef(options)
  optionsRef.current = options
  const contextRef = useRef<Context | null>(null)
  /** The board of a PDF that was left can still save: only its own context tells its side pages from the PDF. */
  const leftContextsRef = useRef(new Map<string, Context>())
  const leaveContext = useCallback((next: string | null) => {
    const context = contextRef.current
    if (context && context.path !== next) leftContextsRef.current.set(context.path, context)
    contextRef.current = null
  }, [])
  const layoutRef = useRef<PdfSideLayoutHandle | null>(null)
  layoutRef.current = layoutHandle
  const loadTokenRef = useRef(0)
  const boardMountedRef = useRef(false)
  boardMountedRef.current = board !== null

  /** Saves the open board. False when that failed: the strokes are still only on the board, so it must stay. */
  const flushOpenBoard = useCallback(async (): Promise<boolean> => {
    if (!boardMountedRef.current) return true
    try {
      await optionsRef.current.flushBoard()
      return true
    } catch (error) {
      optionsRef.current.onError(error instanceof Error && error.message ? error.message : 'Die Handschrift konnte nicht gespeichert werden.')
      return false
    }
  }, [])

  /**
   * Saves the open board, takes it down and reads the PDF ink and the side companion again.
   * With `strict` a failed save keeps the board (and its strokes) and returns false.
   */
  const reload = useCallback(async (path: string, strict = false): Promise<boolean> => {
    const token = ++loadTokenRef.current
    const saved = await flushOpenBoard()
    if (!saved && strict) {
      // Keep the board; a newer reload (if any) owns the token.
      if (token === loadTokenRef.current) loadTokenRef.current += 1
      return false
    }
    if (token !== loadTokenRef.current) return true
    leaveContext(path)
    setBoard(null)
    setSource(null)
    try {
      const [pdfDocument, text] = await Promise.all([
        optionsRef.current.readPdfInk(path),
        window.fanotes.readPdfSidePages!(path),
      ])
      if (token !== loadTokenRef.current) return true
      setSource({ path, pdfDocument, pdfDrawing: parseDrawing(pdfDocument), store: parsePdfSidePages(text), fileExists: text !== null })
    } catch (error) {
      if (token !== loadTokenRef.current) return true
      optionsRef.current.onError(error instanceof Error ? error.message : 'Die leeren Seiten konnten nicht geladen werden.')
    }
    return true
  }, [flushOpenBoard, leaveContext])

  useEffect(() => {
    const { activePath } = optionsRef.current
    if (!shown || !activePath) {
      loadTokenRef.current += 1
      leaveContext(activePath)
      setBoard(null)
      setSource(null)
      return
    }
    void reload(activePath)
  }, [activeNote, leaveContext, reload, sessionKey, shown])

  // Merge once the companion is read and PdfNoteView laid the pairs out.
  useEffect(() => {
    if (!shown || !source || !layoutHandle || source.path !== activePath || layoutHandle.path !== activePath) return
    const current = contextRef.current
    if (current?.source === source) {
      // Already open: a new layout (rotation, page sizes) saves and reads again first.
      if (current.epoch !== layoutHandle.epoch) void reload(source.path)
      return
    }
    const layout = layoutHandle.measure()
    if (!layout) return
    const merged = mergePdfSideInk(source.pdfDrawing, source.store, layout, { title: `Handschrift · ${optionsRef.current.title}` })
    leftContextsRef.current.delete(source.path)
    contextRef.current = {
      path: source.path,
      source,
      epoch: layoutHandle.epoch,
      merged,
      layout,
      pdfDocument: source.pdfDocument,
      lastPdfFingerprint: merged.pdfFingerprint,
      lastSideFingerprint: merged.sideFingerprint,
      inkVersion: source.pdfDocument ? source.pdfDocument.inkVersion : '',
      fileExists: source.fileExists,
    }
    sideBoardKey += 1
    setBoard({
      path: source.path,
      key: sideBoardKey,
      document: {
        id: source.pdfDocument?.id ?? '',
        title: source.pdfDocument?.title ?? String(merged.drawing.title ?? ''),
        updatedAt: source.pdfDocument?.updatedAt ?? new Date().toISOString(),
        imageRelativePath: source.pdfDocument?.imageRelativePath ?? '',
        dataRelativePath: source.pdfDocument?.dataRelativePath ?? '',
        drawingJson: JSON.stringify(merged.drawing),
        packedInk: null,
      },
    })
  }, [activePath, layoutHandle, reload, shown, source])

  const onSaveDrawing = useCallback(async (payload: DrawingSavePayload, notePathOverride?: string | null): Promise<DrawingSaveResult> => {
    const boardNote = notePathOverride ?? inkSaveNote(payload.notePath, optionsRef.current.activePath)
    const turn = payload.noteTurn ?? noteMoveTurn()
    const notePath = boardNote && notePathNow(boardNote, turn)
    const context = contextRef.current?.path === notePath ? contextRef.current : leftContextsRef.current.get(notePath ?? '')
    if (!context || notePath !== context.path) return optionsRef.current.saveDrawing(payload, notePathOverride)
    const drawing = JSON.parse(payload.drawingJson) as Record<string, unknown>
    const live = layoutRef.current?.path === context.path ? layoutRef.current.measure() : null
    const split = splitPdfSideInk(drawing, live ?? context.layout, context.merged, context.path)
    let sideError: unknown = null
    if (split.sideFingerprint !== context.lastSideFingerprint) {
      try {
        // No file until a side page has ink; once written, an emptied page set is written too.
        if (split.store.ink.length || context.fileExists) {
          await writeNoteInk(boardNote ?? context.path, turn, (path) => window.fanotes.writePdfSidePages!(path, serializePdfSidePages(split.store)))
          context.fileExists = true
        }
        context.lastSideFingerprint = split.sideFingerprint
      } catch (error) {
        // The ink on the PDF is written (or at least handed over) all the same; the save as a whole has failed.
        sideError = error ?? new Error('Die leeren PDF-Seiten konnten nicht gespeichert werden.')
      }
    }
    if (split.pdfFingerprint === context.lastPdfFingerprint) {
      if (sideError) throw sideError
      return { id: context.pdfDocument?.id || payload.id || '', title: payload.title, updatedAt: new Date().toISOString(), imageRelativePath: '', dataRelativePath: '', markdown: '' }
    }
    const result = await optionsRef.current.saveDrawing({ ...payload, drawingJson: JSON.stringify(split.pdfDrawing), ...(context.inkVersion === undefined ? {} : { inkBase: context.inkVersion }) }, notePathOverride)
    if (result && typeof result === 'object' && 'inkVersion' in result && typeof result.inkVersion === 'string') context.inkVersion = result.inkVersion
    context.lastPdfFingerprint = split.pdfFingerprint
    if (sideError) throw sideError
    return result
  }, [])

  const held = useRef<{ source: Source | null; board: PdfSideBoard | null }>({ source, board })
  held.current = { source, board }
  /** The open notes got new paths: everything known here goes along, in place, so that nothing is read or made again. */
  const follow = useCallback((followPath: (path: string) => string) => {
    for (const known of [held.current.source, held.current.board, layoutRef.current, contextRef.current, ...leftContextsRef.current.values()]) if (known?.path) known.path = followPath(known.path)
    leftContextsRef.current = new Map([...leftContextsRef.current.values()].map((context) => [context.path, context]))
    setMemory((current) => {
      if (!Object.keys(current).some((path) => followPath(path) !== path)) return current
      const next = Object.fromEntries(Object.keys(current).map((path) => [followPath(path), true])) as Record<string, true>
      writeMemory(next)
      return next
    })
  }, [])

  const toggle = useCallback(async () => {
    const path = optionsRef.current.activePath
    if (!available || !path || !optionsRef.current.isPdfActive) return
    // A failed save keeps the board and its strokes: no toggle until it works.
    if (!(await flushOpenBoard())) return
    const turningOff = Boolean(memory[path])
    leftContextsRef.current.delete(path)
    loadTokenRef.current += 1
    contextRef.current = null
    setBoard(null)
    setSource(null)
    setMemory((current) => {
      const next = { ...current }
      if (turningOff) delete next[path]
      else next[path] = true
      writeMemory(next)
      return next
    })
    // The plain board opens the PDF ink as the side board last saved it.
    if (turningOff) optionsRef.current.reloadNoteInk(path)
  }, [available, flushOpenBoard, memory])

  const onSideLayout = useCallback((handle: PdfSideLayoutHandle | null) => {
    setLayoutHandle((current) => (current?.epoch === handle?.epoch && current?.path === handle?.path ? current : handle))
  }, [])

  /** Rotation re-lays the pages out: save and take the board down first, then read again. */
  const beforeSideRelayout = useCallback(async (): Promise<boolean> => {
    const path = optionsRef.current.activePath
    if (!path) return true
    return reload(path, true)
  }, [reload])

  /** Saves the open board before a re-layout; false (error shown) keeps the board as it is. */
  const canSideRelayout = useCallback(() => flushOpenBoard(), [flushOpenBoard])

  return {
    available,
    shown,
    /** Null: the normal board. `key: 0`: no board until the side pages are merged. */
    // The render right after a switch between two PDFs still has the previous one's board: it never shows on the next note.
    board: shown ? (board && board.path === activePath ? board : { path: activePath, key: 0, document: null }) : null,
    onSaveDrawing,
    follow,
    toggle,
    onSideLayout,
    beforeSideRelayout,
    canSideRelayout,
  }
}
