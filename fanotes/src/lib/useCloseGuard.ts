// Closing a window with unsaved work (desktop). The main process asks (X, Ctrl+Q, tray, a restart into an update, the OS
// session ending); this hook saves everything and answers. When saving fails the main process stores the content in the
// profile first, and then the user decides in one dialog: try again, save a copy, quit without saving, or stay. Nothing is
// asked when the OS session ends: the content is stored and the app goes.
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { CloseRequest, UnsavedReport, UnsavedSummary } from '../types'

export type CloseFailure = Omit<UnsavedReport, 'stage' | 'quiet'>

type Options = {
  /** Saves everything this window holds. Resolves to what could not be saved, or null. */
  flush: (request: CloseRequest) => Promise<CloseFailure | null>
  /** The unsaved text right now, for saves that never come back (a dead network drive). */
  snapshot?: () => CloseFailure
  /** Everything is on disk: the last steps before the window goes. */
  afterSaved?: () => Promise<void>
  /** Shared with the owner: true from the request until the window is gone or the user stays. */
  inProgressRef?: MutableRefObject<boolean>
}

export type CloseGuard = {
  /** A close is being handled; error messages of the single saves are not shown meanwhile. */
  active: boolean
  summary: UnsavedSummary | null
  /** What the dialog is doing right now. */
  busy: 'retry' | 'copy' | null
  /** Counts failed attempts, so the dialog can say that trying again did not help. */
  attempts: number
  copyError: string
  retry: () => void
  saveCopy: () => void
  quitAnyway: () => void
  cancel: () => void
  /** The close did not happen after all (an update that could not start). */
  reset: () => void
}

/** Saves that take longer are handed to the main process as they are. */
const SNAPSHOT_AFTER_MS = 5_000
const SNAPSHOT_AFTER_SESSION_MS = 700

function reportSnapshot(snapshot: NonNullable<Options['snapshot']>) {
  try { void window.fanotes.unsaved?.report({ ...snapshot(), stage: 'saving' }).catch(() => undefined) } catch { /* the saves go on */ }
}

export function useCloseGuard(options: Options): CloseGuard {
  const [active, setActive] = useState(false)
  const [summary, setSummary] = useState<UnsavedSummary | null>(null)
  const [busy, setBusy] = useState<CloseGuard['busy']>(null)
  const [attempts, setAttempts] = useState(0)
  const [copyError, setCopyError] = useState('')
  const optionsRef = useRef(options)
  optionsRef.current = options
  const ownProgress = useRef(false)
  const progress = options.inProgressRef ?? ownProgress

  const reset = useCallback(() => {
    progress.current = false
    setActive(false)
    setSummary(null)
    setBusy(null)
    setAttempts(0)
    setCopyError('')
  }, [progress])

  const run = useCallback(async (request: CloseRequest) => {
    const api = window.fanotes
    progress.current = true
    setActive(true)
    const { snapshot, flush, afterSaved } = optionsRef.current
    const late = snapshot ? window.setTimeout(() => reportSnapshot(snapshot), request.sessionEnding ? SNAPSHOT_AFTER_SESSION_MS : SNAPSHOT_AFTER_MS) : 0
    let failure: CloseFailure | null
    try {
      failure = await flush(request)
    } catch (error) {
      failure = { ...(snapshot?.() ?? { notes: [] }) }
      failure.failed = [...(failure.failed ?? []), { path: failure.activePath ?? '', message: error instanceof Error ? error.message : String(error) }]
    }
    window.clearTimeout(late)
    let next: UnsavedSummary | null = null
    try {
      next = failure ? await api.unsaved?.report({ ...failure, stage: 'failed', quiet: request.quiet }) ?? null
        : request.quiet ? null : await api.unsaved?.check() ?? null
    } catch (error) {
      // The main process could not even describe it: ask anyway, and never claim that something was stored.
      next = {
        notes: (failure?.notes ?? []).filter((note) => note.unsaved).map((note) => ({ path: note.path, title: note.path.split('/').pop() ?? note.path, reason: 'other' as const })),
        settings: false, stored: false, exportable: false, vaultPath: null, vaultReachable: true,
      }
      if (!next.notes.length) next.notes.push({ path: '', title: '', reason: 'other' })
    }
    if (request.quiet) {
      if (!failure) api.confirmClose()
      reset()
      return
    }
    // The main process has stored it and ends the app itself.
    if (failure && request.sessionEnding) return
    if (next) {
      setBusy(null)
      setAttempts((count) => count + 1)
      setSummary(next)
      return
    }
    await afterSaved?.().catch(() => undefined)
    api.confirmClose()
  }, [progress, reset])

  useEffect(() => window.fanotes?.onBeforeClose?.((request) => {
    if (!progress.current) void run(request ?? {})
    // Logoff can overtake a long close. Main takes the window in three seconds, before the next ordinary snapshot.
    else if (request?.sessionEnding && optionsRef.current.snapshot) {
      const snapshot = optionsRef.current.snapshot
      window.setTimeout(() => reportSnapshot(snapshot), SNAPSHOT_AFTER_SESSION_MS)
    }
  }), [progress, run])

  const retry = useCallback(() => {
    setBusy('retry')
    setCopyError('')
    // Like a fresh click on X: the main process arms its watchdog, lets a pop-out window save, and asks again.
    progress.current = false
    window.fanotes.requestClose()
  }, [progress])

  const quitAnyway = useCallback(() => { window.fanotes.confirmClose({ kept: true }) }, [])

  const saveCopy = useCallback(() => {
    setBusy('copy')
    setCopyError('')
    void window.fanotes.unsaved!.exportCopy().then((result) => {
      setBusy(null)
      // The copy is written: closing is what the user asked for. The stored work is offered again at the next start.
      if (result) window.fanotes.confirmClose({ kept: true })
    }, (error) => {
      setBusy(null)
      setCopyError(error instanceof Error ? error.message : String(error))
    })
  }, [])

  const cancel = useCallback(() => {
    window.fanotes.cancelClose()
    reset()
  }, [reset])

  return { active, summary, busy, attempts, copyError, retry, saveCopy, quitAnyway, cancel, reset }
}
