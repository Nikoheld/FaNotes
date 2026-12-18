import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { userShares } from '../lib/sync/userShares'
import { publicShareLive } from '../lib/collab/publicShareLive'
import type { LiveNote, LivePerson } from '../lib/collab/liveNotes'
import type { LiveStatus } from '../lib/collab/liveChannel'

export type LiveNoteState = {
  note: LiveNote | null
  /** A shared note is being joined: typing waits for the shared text so nothing is overwritten. */
  connecting: boolean
  status: LiveStatus | 'plain'
  people: readonly LivePerson[]
  /** 'link': an editable link share (text only; handwriting stays on the share's own merge). */
  kind: 'user' | 'link' | null
}

const NO_PEOPLE: readonly LivePerson[] = []
const subscribeNothing = () => () => undefined
const RETRY_OFFLINE_MS = 30_000

/**
 * Joins the open note for live co-editing when it belongs to an accepted share or an editable link
 * share. Everything else (Yjs, the editor binding) is loaded on demand, so unshared notes pay nothing.
 */
export function useLiveNote(path: string | null, content: string, onDiverged?: (copyPath: string) => void, options: { text?: boolean; /** The note's text right now, with everything typed (the editor flushed). Read late, when the join needs it. */ read?: () => string } = {}): LiveNoteState {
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
  const contentRef = useRef(content)
  contentRef.current = content
  const readRef = useRef(options.read)
  readRef.current = options.read
  const divergedRef = useRef(onDiverged)
  divergedRef.current = onDiverged
  const [note, setNote] = useState<LiveNote | null>(null)
  const [settled, setSettled] = useState(false)

  useEffect(() => {
    if (!key || !path || !info) { setNote(null); setSettled(false); return }
    let cancelled = false
    let current: LiveNote | null = null
    let timer: number | null = null
    let unwait: (() => void) | null = null
    setSettled(false)
    const attempt = async () => {
      unwait?.()
      unwait = null
      let outcome: Awaited<ReturnType<typeof userShares.openLive>>
      // A getter, not a snapshot: the join waits for the file to be saved and packed, and typing goes on meanwhile.
      const latest = () => readRef.current?.() ?? contentRef.current
      try {
        outcome = link ? await publicShareLive.openLive(path, latest, { text: textEditor }) : await userShares.openLive(path, latest)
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
        const joined = outcome.note
        // Closed from outside (the room's key was rotated, the share changed): join again.
        joined.onClosed(() => { if (!cancelled && current === joined) { current = null; setNote(null); setSettled(false); void attempt() } })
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
      if (outcome.reason === 'offline') timer = window.setTimeout(() => { if (!cancelled) void attempt() }, RETRY_OFFLINE_MS)
    }
    void attempt()
    return () => {
      cancelled = true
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
  return { note, connecting: Boolean(key) && !settled, status, people, kind: note ? (link ? 'link' : 'user') : null }
}
