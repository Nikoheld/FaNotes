import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { userShares } from '../lib/sync/userShares'
import { publicShareLive } from '../lib/collab/publicShareLive'
import { liveMayJoin } from '../lib/noteInsert/liveGate'
import type { LiveNote, LivePerson } from '../lib/collab/liveNotes'
import type { LiveStatus } from '../lib/collab/liveChannel'

export type LiveNoteState = {
  note: LiveNote | null
  /** A shared note is being joined: typing waits for the shared text so nothing is overwritten. */
  connecting: boolean
  /** `connecting`, and this person may write: what is typed now goes into the note after the join. */
  joining: boolean
  /** False when this person may only read the shared note (also while it is being joined). */
  mayWrite: boolean
  status: LiveStatus | 'plain'
  people: readonly LivePerson[]
  /** 'link': an editable link share (text only; handwriting stays on the share's own merge). */
  kind: 'user' | 'link' | null
  /** The right in a shared note, also while it is not connected and for a PDF note; null for a note that is not shared, or whose right was never known. */
  canWrite: boolean | null
}

const NO_PEOPLE: readonly LivePerson[] = []
const subscribeNothing = () => () => undefined
const RETRY_OFFLINE_MS = 30_000
const RETRY_ABORTED_MS = 500

/**
 * Joins the open note for live co-editing when it belongs to an accepted share or an editable link
 * share. Everything else (Yjs, the editor binding) is loaded on demand, so unshared notes pay nothing.
 */
export function useLiveNote(path: string | null, onDiverged?: (copyPath: string) => void, options: { text?: boolean; /** The text of exactly this note right now, with everything typed (its editor flushed); null when it is not known. Read late, when the join needs it. Never the active tab's text for another path. */ read?: (path: string) => string | null } = {}): LiveNoteState {
  // A view without a text editor (a PDF note): a link share then only binds the ink, the file stays in sync by itself.
  const textEditor = options.text !== false
  const sharesState = useSyncExternalStore(userShares.subscribe, userShares.getState)
  const linkState = useSyncExternalStore(publicShareLive.subscribe, publicShareLive.getState)
  void sharesState
  void linkState
  const linkInfo = path ? publicShareLive.liveInfoFor(path) : null
  const info = linkInfo ?? (path ? userShares.liveInfoFor(path) : null)
  const link = Boolean(linkInfo)
  const key = path && info ? `${path}\n${info.shareId}\n${info.canWrite ? 'w' : 'r'}\n${link ? 'link' : 'user'}\n${textEditor ? 't' : 'v'}` : ''
  const readRef = useRef(options.read)
  readRef.current = options.read
  const divergedRef = useRef(onDiverged)
  divergedRef.current = onDiverged
  // The note is kept with the path it was joined for: after a switch to another note, the old one is never handed out.
  const [joined, setJoined] = useState<{ path: string; note: LiveNote } | null>(null)
  const note = joined && joined.path === path ? joined.note : null
  const setNote = (value: LiveNote | null) => setJoined(value && path ? { path, note: value } : null)
  const [settled, setSettled] = useState(false)

  useEffect(() => {
    if (!key || !path || !info) { setNote(null); setSettled(false); return }
    let cancelled = false
    let current: LiveNote | null = null
    let timer: number | null = null
    let unwait: (() => void) | null = null
    setSettled(false)
    const controller = new AbortController()
    // One attempt at a time per note: a wake or the offline timer during a running attempt asks for another one after it.
    let running = false
    let again = false
    const attempt = async () => {
      if (running) { again = true; return }
      running = true
      try {
        do {
          again = false
          if (current) break
          unwait?.()
          unwait = null
          if (timer !== null) { window.clearTimeout(timer); timer = null }
          await attemptOnce()
        } while (again && !cancelled)
      } finally {
        running = false
      }
    }
    const attemptOnce = async () => {
      let outcome: Awaited<ReturnType<typeof userShares.openLive>>
      await liveMayJoin(path)
      if (cancelled) return
      // A getter for this note's path, not a snapshot: the join waits for the file to be saved and packed, and typing goes on meanwhile.
      const latest = (joinPath: string) => (readRef.current ? readRef.current(joinPath) : null)
      try {
        outcome = link ? await publicShareLive.openLive(path, latest, { text: textEditor, signal: controller.signal }) : await userShares.openLive(path, latest, controller.signal)
      } catch (error) {
        console.warn('[live] could not join the note', error)
        outcome = { note: null, reason: 'offline' }
      }
      if (cancelled) {
        if (outcome.note) {
          if (link) publicShareLive.release(outcome.note, { text: textEditor })
          else void outcome.note.close()
        }
        return
      }
      if (outcome.note) {
        current = outcome.note
        const joinedNote = outcome.note
        // Closed from outside (the room's key was rotated, the share changed): join again.
        joinedNote.onClosed(() => { if (!cancelled && current === joinedNote) { current = null; setNote(null); setSettled(false); void attempt() } })
        setNote(outcome.note)
        setSettled(true)
        if (!link && outcome.note.diverged !== null) {
          void userShares.keepDivergedCopy(path, outcome.note.diverged).then((copy) => { if (copy) divergedRef.current?.(copy) }).catch(() => undefined)
        }
        return
      }
      // The note stays a plain, normally synced file for now. Try again when there is news.
      setNote(null)
      setSettled(true)
      unwait = (link ? publicShareLive : userShares).waitForLive(info.shareId, () => { if (!cancelled) void attempt() })
      if (outcome.reason === 'offline') timer = window.setTimeout(() => { timer = null; if (!cancelled) void attempt() }, RETRY_OFFLINE_MS)
      // Given up (the text was not known, the note was changed meanwhile): join again, do not guess.
      else if (outcome.reason === 'aborted') timer = window.setTimeout(() => { timer = null; if (!cancelled) void attempt() }, RETRY_ABORTED_MS)
    }
    void attempt()
    return () => {
      cancelled = true
      controller.abort()
      unwait?.()
      if (timer !== null) window.clearTimeout(timer)
      const closing = current
      current = null
      setNote(null)
      // A link share's session stays open without the editor (it keeps the file up to date).
      if (closing) {
        if (link) publicShareLive.release(closing, { text: textEditor })
        else void closing.close()
      }
    }
    // `info` is derived from `key`; the path and permission are in it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  const people = useSyncExternalStore(note ? note.onPeople.bind(note) : subscribeNothing, note ? note.people : () => NO_PEOPLE)
  const status = useSyncExternalStore(
    (listener) => (note ? note.channel.onStatus(listener) : () => undefined),
    () => (note ? note.status : 'plain'),
  )
  const connecting = Boolean(key) && !settled
  return { note, connecting, joining: connecting && Boolean(info?.canWrite), mayWrite: (info?.canWrite ?? true) && (note?.canWrite ?? true), status, people, kind: note ? (link ? 'link' : 'user') : null, canWrite: linkInfo?.canWrite ?? (path ? userShares.canWriteAt(path) : null) }
}
