import { useCallback, useMemo, useRef, useState } from 'react'
import type { DrawingSavePayload } from '../components/DrawingBoard'
import type { DrawingLibraryDocument } from '../types'
import { unsavedInkPages } from './closeSavers'
import { inkBaseOf, noteHasInk, noteTextShown, noteWithoutInk } from './inkNote'
import { boardNoteNow, keepInRecovery, saveBoardInk, unsavedInkWords, unsentInk, waitingPage, type ApartWhy, type BookInk, type InkWindow, type UnsentInk } from './inkStore'
import { noteMoveTurn, notePathNow, writeNoteInk } from './noteMoves'
import { isUnreadableInkRecord, unreadableInkDocument } from './overlayInteract'
import { AnotherNoteError, apartWhy, isAnotherNote, UnsavedInk, wasSetAside } from './unsavedInk'

type Notice = { id: number; text: string; kind: 'success' | 'error' }
const NOTICE_MS = { success: 4_000, error: 6_500 }

/** The handwriting of a book in a window of its own, by the rules of the main window: what cannot be saved is kept and said. */
export const useBookInk = (inkRef: { current: BookInk | null }) => {
  const [turn, setTurn] = useState(0)
  const [notices, setNotices] = useState<Notice[]>([])
  const noticeRef = useRef(0)
  const dismiss = useCallback((id: number) => setNotices((current) => current.filter((notice) => notice.id !== id)), [])
  const [store] = useState(() => new UnsavedInk<DrawingSavePayload>({
    pathOf: (page) => boardNoteNow(page) || '',
    onChange: () => setTurn((current) => current + 1),
    onSay: (path, word) => {
      const id = noticeRef.current += 1
      const { text, kind } = unsavedInkWords(path.replace(/^.*\//u, '').replace(/\.pdf$/iu, ''), word)
      setNotices((current) => [...current.filter((notice) => notice.text !== text).slice(-2), { id, text, kind }])
      window.setTimeout(() => dismiss(id), NOTICE_MS[kind])
    },
    keep: (key, entry) => keepInRecovery(key, entry),
  }))
  const [actions] = useState((): Omit<InkWindow, 'turn'> => {
    /** Pages that have met another book under their name. */
    const others = new Map<string, ApartWhy>()
    const nowhere = (payload: DrawingSavePayload) => others.get(payload.pageKey ?? '') ?? (payload.notePath !== undefined && notePathNow(payload.notePath, payload.noteTurn ?? noteMoveTurn()) === null ? 'gone' as const : null)
    const save: InkWindow['save'] = (payload, path) => writeNoteInk(path, payload.noteTurn ?? noteMoveTurn(), async (now) => {
      try {
        const asset = await saveBoardInk(store, payload, now, async () => { noteTextShown(now, null, []) })
        return { ...asset, markdown: '' }
      } catch (error) {
        if (!isAnotherNote(error)) throw error
        if (payload.pageKey !== undefined) others.set(payload.pageKey, apartWhy(error))
        if (!payload.late) window.setTimeout(() => { if (!wasSetAside(payload.pageKey)) void onOtherNote(now) }, 0)
        throw new AnotherNoteError('Unter diesem Namen liegt jetzt eine andere Notiz.', apartWhy(error))
      }
    })
    const onOtherNote = async (path: string) => { if (inkRef.current?.path === path) await inkRef.current.giveWay() }
    return {
      load: async (path) => {
        const waiting = await waitingPage(store, path)
        if (waiting) {
          const { key, page } = waiting
          const inkBase = await inkBaseOf(page)
          return { id: page.id ?? '', title: page.title, updatedAt: '', imageRelativePath: '', dataRelativePath: '', drawingJson: page.drawingJson, pageKey: key, ...(inkBase === undefined ? {} : { inkVersion: inkBase }) }
        }
        let stored: DrawingLibraryDocument | null
        try { stored = await window.fanotes.readFamdInk(path) } catch (error) {
          // Strokes are there that nobody could read: the board shows that and stays read-only.
          if (isUnreadableInkRecord(error)) return unreadableInkDocument(null)
          throw error
        }
        if (stored) noteHasInk(path)
        else noteWithoutInk(path)
        return stored
      },
      save,
      keep: (payload, reason) => {
        const why = payload.why ?? nowhere(payload) ?? (reason === 'unread' ? 'unread' : null)
        store.put({ ...payload, ...(why ? { why } : {}) }, why ? 'apart' : 'retry', (page) => {
          const gone = nowhere(page)
          if (gone) throw new AnotherNoteError('Diese Notiz gibt es nicht mehr.', gone)
          return save({ ...page, late: true }, page.notePath ?? '')
        })
      },
      onOtherNote,
      take: () => null,
    }
  })
  const ink = useMemo((): InkWindow => ({ ...actions, turn }), [actions, turn])
  /** Before the window closes: tries everything once more and gives what is still not saved. */
  const unsaved = useCallback(async (): Promise<UnsentInk[]> => {
    await store.flush()
    const pages = new Map<string, UnsentInk>()
    for (const { key, path, page, apart } of store.unsaved()) pages.set(key, { ...unsentInk(page, path, apart), pageKey: key })
    for (const { path, page } of unsavedInkPages()) {
      for (const held of page.pageHolds ?? []) pages.delete(held)
      pages.set(page.pageKey ?? path, unsentInk(page, path))
    }
    return [...pages.values()]
  }, [store])
  return { ink, notices, dismiss, unsaved }
}
