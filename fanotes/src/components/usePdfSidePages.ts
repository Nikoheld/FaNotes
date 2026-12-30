import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { DrawingLibraryDocument, UnsavedSidePages } from '../types'
import type { DrawingSavePayload, DrawingSaveResult } from './DrawingBoard'
import { isUnreadableSidePages, judgeSidePages, uniteSidePages } from '../../electron/sidePagesMerge.mjs'
import { parseFamd } from '../lib/famd'
import { noteMoveTurn, notePathNow, writeNoteInk } from '../lib/noteMoves'
import { inkBaseOf, judgeInkNote, sureOfNote } from '../lib/inkNote'
import { apartWhy, isAnotherNote, newPageKey } from '../lib/unsavedInk'
import type { ApartWhy } from '../lib/inkStore'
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
export type PdfSideBoard = {
  path: string | null
  key: number
  document: DrawingLibraryDocument | null
  /** The save of this board and nobody else's: it alone knows which of its strokes belong beside the PDF, and what it started from. */
  onSaveDrawing?: (payload: DrawingSavePayload, notePath?: string | null) => Promise<DrawingSaveResult>
  /** The board is gone and could not write its page. */
  onUnsavedInk?: (payload: DrawingSavePayload, reason: 'failed' | 'unread') => void
}

/**
 * Pages beside a PDF whose board is gone and could not write them. `known`: the text of the file that board started from. `of`: the
 * PDF, as the ink on it says it (`inkBase`), `page` the board's. `apart`: another PDF has the name by now.
 */
type WaitingSide = { key: string; of?: string; page?: string; apart?: boolean; why?: ApartWhy; note: string; turn: number; source: string; known: string | null; done: boolean; running: Promise<void> | null }
const waitsFor = (path: string) => (side: WaitingSide) => !side.done && !side.apart && notePathNow(side.note, side.turn) === path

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
  /** The text of the companion `store` stands for, null for none. */
  known: string | null
  fileExists: boolean
  /** The companion is there and nobody can read it: `store` is without it, and what is drawn beside the PDF waits. */
  unreadable: 'damaged' | 'newer' | null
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
  /** The text the side strokes of this board were read from or last written as; what else the file has is not on it. */
  known: string | null
  fileExists: boolean
  /** The strokes of this board that wait because the companion cannot be read. */
  held: WaitingSide | null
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
  /** Somebody draws on the open board, or it has something unsaved. */
  boardInUse: () => boolean
  reloadNoteInk: (path: string) => void
  saveDrawing: (payload: DrawingSavePayload, notePath?: string | null) => Promise<DrawingSaveResult>
  onError: (message: string) => void
  /** The companion of the open PDF cannot be read. */
  onUnreadable: (state: 'damaged' | 'newer') => void
  /** Keeps ink whose board is gone and saves it again until it works (lib/unsavedInk.ts): the page of the PDF, and the strokes beside it. */
  keepPage: (payload: DrawingSavePayload, reason: 'failed' | 'unread') => void
  keepSide: (key: string, payload: DrawingSavePayload, save: () => Promise<unknown>, how: { stuck?: boolean; apart?: boolean }) => void
  /** This page belongs to no note there is: its own is gone, or another one has the name. */
  belongsNowhere: (payload: DrawingSavePayload) => ApartWhy | null
  /** The save met another PDF under the name. */
  onOtherNote: (payload: DrawingSavePayload, error: unknown) => void
  /** The window takes in what is in this file now (`sureOfNote`). */
  settle: (path: string) => Promise<unknown>
  /** Another PDF has the name of this page's. */
  setApart: (key: string) => void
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
  const waitingRef = useRef<WaitingSide[]>([])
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

  const readSource = useCallback(async (path: string): Promise<Source> => {
    // What still waits to be saved is on the page as well: the new board starts from both. Not when another PDF has the name.
    const waiting: WaitingSide[] = []
    for (const side of waitingRef.current.filter(waitsFor(path))) {
      const verdict = await judgeInkNote(path, { inkBase: side.of, pageKey: side.page, drawingJson: '', title: '' })
      if (verdict === 'same') waiting.push(side)
      if (verdict !== 'other') continue
      side.apart = true
      side.why = 'replaced'
      optionsRef.current.setApart(side.key)
    }
    const [pdfDocument, text] = await Promise.all([
      optionsRef.current.readPdfInk(path),
      window.fanotes.readPdfSidePages!(path),
    ])
    const state = judgeSidePages(text, parseFamd)
    const unreadable = state === 'damaged' || state === 'newer' ? state : null
    let store = unreadable ? null : parsePdfSidePages(text)
    for (const side of waiting) {
      const ours = parsePdfSidePages(side.source)
      if (ours) store = { ...ours, ink: uniteSidePages(parsePdfSidePages(side.known)?.ink, store?.ink, ours.ink).entries }
    }
    return { path, pdfDocument, pdfDrawing: parseDrawing(pdfDocument), store, known: waiting.length && store ? serializePdfSidePages(store) : unreadable ? null : text, fileExists: state === 'ok' || waiting.length > 0, unreadable }
  }, [])

  /**
   * Saves the open board, takes it down and reads the PDF ink and the side companion again.
   * With `strict` a failed save keeps the board (and its strokes) and returns false.
   */
  const reload = useCallback(async (path: string, strict = false): Promise<boolean> => {
    const token = ++loadTokenRef.current
    const open = contextRef.current
    if (!strict && open?.path === path && boardMountedRef.current && open.epoch === layoutRef.current?.epoch) {
      // Only the ink is new. The board stays until the other one can take its place at once: a stroke in between would have none.
      for (;;) {
        // `open.path`: the note can get another name meanwhile (`follow`).
        while (token === loadTokenRef.current && optionsRef.current.boardInUse()) await new Promise((resolve) => { window.setTimeout(resolve, 100) })
        const next = token === loadTokenRef.current ? await readSource(open.path).catch(() => null) : null
        if (token !== loadTokenRef.current) return true
        if (!next) await new Promise((resolve) => { window.setTimeout(resolve, 1_000) })
        else if (!optionsRef.current.boardInUse()) { setSource(next); return true }
      }
    }
    const saved = await flushOpenBoard()
    if (!saved && strict) {
      // Keep the board; a newer reload (if any) owns the token.
      if (token === loadTokenRef.current) loadTokenRef.current += 1
      return false
    }
    if (token !== loadTokenRef.current) return true
    contextRef.current = null
    setBoard(null)
    setSource(null)
    try {
      const next = await readSource(path)
      if (token !== loadTokenRef.current) return true
      setSource(next)
    } catch (error) {
      if (token !== loadTokenRef.current) return true
      optionsRef.current.onError(error instanceof Error ? error.message : 'Die leeren Seiten konnten nicht geladen werden.')
    }
    return true
  }, [flushOpenBoard, readSource])

  // Said once each time the note is opened, not with every read of the file.
  const toldRef = useRef(false)
  useEffect(() => { toldRef.current = false }, [activeNote, shown])
  useEffect(() => {
    if (!shown || !source?.unreadable || toldRef.current) return
    toldRef.current = true
    optionsRef.current.onUnreadable(source.unreadable)
  }, [shown, source])

  useEffect(() => {
    const { activePath } = optionsRef.current
    if (!shown || !activePath) {
      loadTokenRef.current += 1
      contextRef.current = null
      setBoard(null)
      setSource(null)
      return
    }
    void reload(activePath)
  }, [activeNote, reload, sessionKey, shown])

  /** One after the other: each starts from what the one before has written. */
  const saveWaiting = useCallback((side: WaitingSide): Promise<void> => {
    if (side.done) return Promise.resolve()
    side.running ??= (async () => {
      try {
        await writeNoteInk(side.note, side.turn, (path) => window.fanotes.writePdfSidePages!(path, side.source, side.known, { inkBase: side.of, late: true }))
        side.done = true
        waitingRef.current = waitingRef.current.filter((other) => other !== side)
      } catch (error) {
        if (isAnotherNote(error)) Object.assign(side, { apart: true, why: apartWhy(error) })
        throw error
      } finally { side.running = null }
    })()
    return side.running
  }, [])

  /**
   * The companion is there and cannot be read, so nothing is written over it. The strokes wait: they join the file when it can be
   * read again (the sync brings it back whole), or the recovery puts them into a copy. The board goes on, and has one entry.
   */
  const holdSide = useCallback((context: Context, text: string, payload: DrawingSavePayload, note: string, turn: number, base: string | undefined) => {
    const { held } = context
    if (held && !held.done && !held.running) {
      // Everything it had is erased again: nothing waits any more.
      if (held.known === null && !parsePdfSidePages(text)?.ink.length) {
        held.done = true
        waitingRef.current = waitingRef.current.filter((side) => side !== held)
        Object.assign(context, { held: null, known: null, fileExists: false })
        return
      }
      held.source = text
    } else {
      // This board began with strokes that wait as well: what it erased of them goes. Otherwise `known` is null: whatever the
      // file has when it is back, all of it stays.
      const began = held !== null || waitingRef.current.some(waitsFor(notePathNow(note, turn) ?? note))
      const side: WaitingSide = { key: newPageKey(), of: base, page: payload.pageKey, note, turn, source: text, known: began ? context.known : null, done: false, running: null }
      context.held = side
      waitingRef.current = [...waitingRef.current, side]
    }
    const side = context.held!
    optionsRef.current.keepSide(side.key, { ...payload, notePath: note, noteTurn: turn }, () => saveWaiting(side), { stuck: true })
    context.known = text
    context.fileExists = true
  }, [saveWaiting])

  /** The page of a board as its two files have it, in the layout it was drawn in. */
  const splitBoard = useCallback((context: Context, payload: DrawingSavePayload, path: string) => {
    const live = layoutRef.current
    // Only its own layout: by now another board of the same PDF can be laid out otherwise.
    if (contextRef.current === context && live?.path === context.path && live.epoch === context.epoch) context.layout = live.measure() ?? context.layout
    return splitPdfSideInk(JSON.parse(payload.drawingJson) as Record<string, unknown>, context.layout, context.merged, path)
  }, [])
  /** The PDF these strokes were drawn beside, as the ink on it says it. */
  const sideBase = (context: Context, payload: DrawingSavePayload) => inkBaseOf({ inkBase: context.inkVersion, pageKey: payload.pageKey })
  const pdfPage = (context: Context, payload: DrawingSavePayload, pdfDrawing: Record<string, unknown>): DrawingSavePayload => (
    { ...payload, drawingJson: JSON.stringify(pdfDrawing), ...(context.inkVersion === undefined ? {} : { inkBase: context.inkVersion }) }
  )

  const saveBoard = useCallback(async (context: Context, payload: DrawingSavePayload, notePathOverride?: string | null): Promise<DrawingSaveResult> => {
    const note = notePathOverride ?? inkSaveNote(payload.notePath, context.path) ?? context.path
    const turn = payload.noteTurn ?? noteMoveTurn()
    const split = splitBoard(context, payload, notePathNow(note, turn) ?? note)
    let sideError: unknown = null
    if (split.sideFingerprint !== context.lastSideFingerprint) {
      const text = serializePdfSidePages(split.store)
      const base = await sideBase(context, payload)
      try {
        // No file until a side page has ink; once written, an emptied page set is written too.
        if (split.store.ink.length || context.fileExists) {
          // This board can have started with them: written later they would bring back what it has erased.
          for (const side of waitingRef.current.filter(waitsFor(notePathNow(note, turn) ?? note))) await saveWaiting(side)
          await writeNoteInk(note, turn, (path) => sureOfNote(payload.late, () => optionsRef.current.settle(path), async () => window.fanotes.writePdfSidePages!(path, text, context.known, { inkBase: base || await sideBase(context, payload), late: payload.late })))
          context.known = text
          context.fileExists = true
        }
        context.lastSideFingerprint = split.sideFingerprint
      } catch (error) {
        if (isUnreadableSidePages(error)) {
          holdSide(context, text, payload, note, turn, base)
          context.lastSideFingerprint = split.sideFingerprint
        }
        // The ink on the PDF is written (or at least handed over) all the same; the save as a whole has failed.
        else if (isAnotherNote(error)) {
          optionsRef.current.onOtherNote(payload, error)
          throw error
        } else sideError = error ?? new Error('Die leeren PDF-Seiten konnten nicht gespeichert werden.')
      }
    }
    if (split.pdfFingerprint === context.lastPdfFingerprint) {
      if (sideError) throw sideError
      return { id: context.pdfDocument?.id || payload.id || '', title: payload.title, updatedAt: new Date().toISOString(), imageRelativePath: '', dataRelativePath: '', markdown: '' }
    }
    const result = await optionsRef.current.saveDrawing(pdfPage(context, payload, split.pdfDrawing), notePathOverride)
    if (result && typeof result === 'object' && 'inkVersion' in result && typeof result.inkVersion === 'string') context.inkVersion = result.inkVersion
    context.lastPdfFingerprint = split.pdfFingerprint
    if (sideError) throw sideError
    return result
  }, [holdSide, saveWaiting, splitBoard])

  /**
   * The board is gone and its save failed. Each part waits on its own, with what this board started from: whatever another board
   * of the PDF or another device writes until then stays.
   */
  const keepBoard = useCallback((context: Context, payload: DrawingSavePayload, reason: 'failed' | 'unread') => {
    const note = inkSaveNote(payload.notePath, context.path) ?? context.path
    const turn = payload.noteTurn ?? noteMoveTurn()
    const split = splitBoard(context, payload, notePathNow(note, turn) ?? note)
    if (split.sideFingerprint !== context.lastSideFingerprint && (split.store.ink.length || context.fileExists)) {
      // A later state of the same page takes the place of the one before.
      const key = `${payload.pageKey ?? newPageKey()}|`
      const nowhere = optionsRef.current.belongsNowhere(payload)
      const apart = reason === 'unread' || nowhere !== null
      const side: WaitingSide = { key, of: context.inkVersion, page: payload.pageKey, note, turn, source: serializePdfSidePages(split.store), known: context.known, done: false, running: null, ...(apart ? { apart, why: payload.why ?? nowhere ?? 'unread' } : {}) }
      waitingRef.current = [...waitingRef.current.filter((other) => other.key !== key), side]
      const save = async () => { side.of ||= await sideBase(context, payload); await saveWaiting(side) }
      optionsRef.current.keepSide(key, { ...payload, notePath: note, noteTurn: turn }, save, { apart })
    }
    if (split.pdfFingerprint !== context.lastPdfFingerprint) optionsRef.current.keepPage(pdfPage(context, { ...payload, notePath: note, noteTurn: turn }, split.pdfDrawing), reason)
  }, [saveWaiting, splitBoard])

  /** For the recovery of unsaved work. `open`: the unsaved page of the open board; its part on the PDF comes back, without the strokes beside it. */
  const reportOf = ({ key, note, turn, source, known, apart, why }: WaitingSide): UnsavedSidePages => ({ path: notePathNow(note, turn) ?? note, source, known, pageKey: key, ...(apart ? { apart, ...(why ? { why } : {}) } : {}) })
  const waitingSide = useCallback((key: string) => { const side = waitingRef.current.find((one) => one.key === key); return side ? reportOf(side) : null }, [])
  const unsaved = useCallback((open: DrawingSavePayload | null): { page: DrawingSavePayload | null; sidePages: UnsavedSidePages[] } => {
    const sidePages = waitingRef.current.map(reportOf)
    const context = contextRef.current
    if (!open || !context || !boardMountedRef.current) return { page: open, sidePages }
    const split = splitBoard(context, open, context.path)
    if (split.sideFingerprint !== context.lastSideFingerprint) sidePages.push({ path: context.path, source: serializePdfSidePages(split.store), known: context.known })
    return { page: split.pdfFingerprint === context.lastPdfFingerprint ? null : pdfPage(context, open, split.pdfDrawing), sidePages }
  }, [splitBoard])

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
    const context: Context = {
      path: source.path,
      source,
      epoch: layoutHandle.epoch,
      merged,
      layout,
      pdfDocument: source.pdfDocument,
      lastPdfFingerprint: merged.pdfFingerprint,
      lastSideFingerprint: merged.sideFingerprint,
      inkVersion: source.pdfDocument ? source.pdfDocument.inkVersion : '',
      known: source.known,
      fileExists: source.fileExists,
      held: null,
    }
    contextRef.current = context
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
        ...(source.pdfDocument?.pageKey ? { pageKey: source.pdfDocument.pageKey } : {}),
      },
      onSaveDrawing: (payload, notePath) => saveBoard(context, payload, notePath),
      onUnsavedInk: (payload, reason) => keepBoard(context, payload, reason),
    })
  }, [activePath, keepBoard, layoutHandle, reload, saveBoard, shown, source])

  /** Another PDF has the name of this one: its page takes the place of the open board. `aside`: right before, when nobody draws. */
  const replace = useCallback(async (path: string, aside: (page: DrawingLibraryDocument | null) => void, busy: () => boolean) => {
    const token = ++loadTokenRef.current
    for (;;) {
      const next = await readSource(path).catch(() => null)
      while (token === loadTokenRef.current && busy()) await new Promise((resolve) => { window.setTimeout(resolve, 40) })
      if (token !== loadTokenRef.current || !boardMountedRef.current) return
      if (next) {
        flushSync(() => { aside(next.pdfDocument); contextRef.current = null; setBoard(null); setSource(next) })
        return
      }
      await new Promise((resolve) => { window.setTimeout(resolve, 1_000) })
    }
  }, [readSource])

  const held = useRef<{ source: Source | null; board: PdfSideBoard | null }>({ source, board })
  held.current = { source, board }
  /** The open notes got new paths: everything known here goes along, in place, so that nothing is read or made again. */
  const follow = useCallback((followPath: (path: string) => string) => {
    for (const known of [held.current.source, held.current.board, layoutRef.current, contextRef.current]) if (known?.path) known.path = followPath(known.path)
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
    unsaved,
    waitingSide,
    replace,
    follow,
    toggle,
    onSideLayout,
    beforeSideRelayout,
    canSideRelayout,
  }
}
