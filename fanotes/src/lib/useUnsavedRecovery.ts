// The other half of useCloseGuard: work that could not be saved at an earlier close waits in the profile
// (electron/unsaved-work.cjs). Once the app is up it is offered; notes go back in place only when their file is still the
// one the work was based on, otherwise as a copy beside it. Story files merge by paragraph, like two synced devices.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { UnsavedBatch, UnsavedRestoreResult } from '../types'
import { getUiDateLocale } from '../i18n'
import { friendlyFileError } from './fileErrors'
import { noteTextFingerprint } from '../../electron/noteTextMark.mjs'

export type UnsavedOffer = {
  ids: string[]
  restorable: boolean
  vaultPath: string | null
  notes: Array<{ path: string; title: string; when: string }>
}

export type UnsavedRecovery = {
  offer: UnsavedOffer | null
  busy: 'restore' | 'copy' | 'discard' | null
  error: string
  restore: () => void
  saveCopy: () => void
  discard: () => void
  later: () => void
}

type Options = {
  /** The start is over: the tree is shown and the last note is open. */
  ready: boolean
  toast: (message: string, kind?: 'success' | 'error' | 'info') => void
  /** Put back on disk: refresh the tree and what is open. */
  onRestored: (result: UnsavedRestoreResult) => Promise<void>
}

const whenText = (iso: string) => {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(getUiDateLocale(), { dateStyle: 'medium', timeStyle: 'short' })
}

const offerOf = (batches: UnsavedBatch[]): UnsavedOffer => {
  const notes = new Map<string, UnsavedOffer['notes'][number]>()
  // Newest first, so a note kept twice shows the later date.
  for (const batch of [...batches].reverse()) for (const note of batch.notes) if (!notes.has(note.path)) notes.set(note.path, { ...note, when: whenText(batch.at) })
  return { ids: batches.map((batch) => batch.id), restorable: batches.every((batch) => batch.reachable), vaultPath: batches[0]?.vaultPath ?? null, notes: [...notes.values()] }
}

/** Merges recovered story files into the vault. Resolves to the keys that are safe on disk now. */
const mergeStories = async (stories: UnsavedRestoreResult['stories']): Promise<string[]> => {
  const api = window.fanotes
  if (!stories.length || !api.storyRead || !api.storyWrite) return []
  const { mergeStoryFile } = await import('../writing/syncMerge')
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const done: string[] = []
  // Scenes before the manifest that names them, as a save does.
  for (const item of [...stories].sort((a, b) => Number(a.path.endsWith('/story.json')) - Number(b.path.endsWith('/story.json')))) {
    try {
      const disk = await api.storyRead(item.path)
      // Written over exactly what was read, or not at all.
      const guard = { expect: disk === null ? [] : [noteTextFingerprint(disk)] }
      if (disk !== null && disk !== item.content) {
        const outcome = mergeStoryFile(item.path, encoder.encode(item.content), encoder.encode(disk), { localMtimeMs: 0, remoteMtimeMs: 1 })
        if (outcome?.kind === 'merged') await api.storyWrite(item.path, decoder.decode(outcome.bytes), guard)
        else if (outcome?.kind === 'pick' && outcome.keep === 'local') await api.storyWrite(item.path, item.content, guard)
        // The file is newer or cannot be merged: it stays, and so does the stored version (a copy can be saved).
        else continue
      } else if (disk === null) await api.storyWrite(item.path, item.content, guard)
      done.push(item.key)
    } catch {
      // Not possible now: stays stored.
    }
  }
  return done
}

export function useUnsavedRecovery({ ready, toast, onRestored }: Options): UnsavedRecovery {
  const [offer, setOffer] = useState<UnsavedOffer | null>(null)
  const [busy, setBusy] = useState<UnsavedRecovery['busy']>(null)
  const [error, setError] = useState('')
  const postponedRef = useRef(new Set<string>())
  const waitingRef = useRef(false)
  const handlers = useRef({ toast, onRestored })
  handlers.current = { toast, onRestored }

  const look = useCallback(async () => {
    const api = window.fanotes.unsaved
    if (!api) return
    const batches = (await api.list().catch(() => [])).filter((batch) => !postponedRef.current.has(batch.id))
    const restorable = batches.filter((batch) => batch.reachable)
    // This vault's folder is away (an unplugged drive): say that the work is safe and look again when the window gets focus.
    const unreachable = batches.filter((batch) => batch.sameVault && !batch.reachable)
    if (unreachable.length && !waitingRef.current) handlers.current.toast('Deine ungespeicherten Änderungen sind auf diesem Gerät gesichert. FaNotes bietet sie an, sobald der Vault wieder erreichbar ist.', 'info')
    waitingRef.current = unreachable.length > 0
    const other = batches.filter((batch) => !batch.sameVault)
    // One vault at a time: its folder is named in the dialog.
    const shown = restorable.length ? restorable : other.filter((batch) => batch.vaultPath === other[0].vaultPath)
    setOffer(shown.length ? offerOf(shown) : null)
  }, [])

  useEffect(() => {
    if (!ready || !window.fanotes.unsaved) return
    void look()
    const onFocus = () => { if (waitingRef.current) void look() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [look, ready])

  const run = useCallback((kind: NonNullable<UnsavedRecovery['busy']>, task: () => Promise<void>, fallback: string) => {
    setBusy(kind)
    setError('')
    void task().catch((cause) => setError(friendlyFileError(cause, fallback))).finally(() => setBusy(null))
  }, [])

  const restore = useCallback(() => run('restore', async () => {
    if (!offer) return
    const api = window.fanotes.unsaved!
    const result = await api.restore(offer.ids)
    const merged = await mergeStories(result.stories)
    if (merged.length) await api.discard({ keys: merged })
    await handlers.current.onRestored(result)
    const inPlace = result.notes.filter((note) => note.outcome === 'restored' || note.outcome === 'unchanged').length + new Set(result.stories.filter((item) => merged.includes(item.key)).map((item) => item.path.split('.story/')[0])).size
    const copies = result.notes.filter((note) => note.outcome === 'copy').length
    if (copies) handlers.current.toast(copies === 1 ? 'Die gesicherte Fassung liegt als Kopie neben der Notiz.' : 'Die gesicherten Fassungen liegen als Kopien neben den Notizen.', 'success')
    else if (inPlace) handlers.current.toast('Die ungespeicherten Änderungen sind wiederhergestellt.', 'success')
    await look()
    if (result.notes.some((note) => note.outcome === 'kept') || merged.length < result.stories.length) setError('Ein Teil liess sich noch nicht wiederherstellen und bleibt gesichert. Du kannst davon eine Kopie speichern.')
  }, 'Die Änderungen konnten nicht wiederhergestellt werden.'), [look, offer, run])

  const saveCopy = useCallback(() => run('copy', async () => {
    if (offer && await window.fanotes.unsaved!.exportCopy(offer.ids)) handlers.current.toast('Die Kopie ist gespeichert.', 'success')
  }, 'Die Kopie konnte nicht gespeichert werden.'), [offer, run])

  const discard = useCallback(() => run('discard', async () => {
    if (!offer) return
    await window.fanotes.unsaved!.discard({ ids: offer.ids })
    await look()
  }, 'Die Änderungen konnten nicht gelöscht werden.'), [look, offer, run])

  const later = useCallback(() => {
    for (const id of offer?.ids ?? []) postponedRef.current.add(id)
    void look()
  }, [look, offer])

  return { offer, busy, error, restore, saveCopy, discard, later }
}
