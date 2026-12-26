import type { SyncPublicState } from './engine'

/** 24-hour HH:MM of a point in time, in the device's time zone. The same text in every UI language. */
const clockTime = (ms: number) => {
  const date = new Date(ms)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** Changes from other devices that wait for a note to be saved or readable. They are not "in sync" yet. */
const heldLabel = (count: number) => (count === 1 ? '1 Änderung von einem anderen Gerät wartet' : `${count} Änderungen von anderen Geräten warten`)

/** Files that stayed on this device although they should be on the server. */
export const failedLabel = (count: number) => (count === 1 ? '1 Datei nicht hochgeladen' : `${count} Dateien nicht hochgeladen`)

/** A large file going up in chunks: how much of it is on the server, as ` · 42 %`. */
const uploadShare = (bytes?: { done: number; total: number }) => (bytes && bytes.total > 0 ? ` · ${Math.min(100, Math.floor((bytes.done / bytes.total) * 100))} %` : '')
/** Notes in the new format (and deletes of the legacy files they replace) that wait for the account or the server. */
export const formatHeldLabel = (count: number) => (count === 1 ? '1 Notiz im neuen Format wartet' : `${count} Notizen im neuen Format warten`)

/** Short status text shared by the status bar and the settings section. */
export const syncStatusLabel = (state: SyncPublicState) => {
  if (state.account && state.vaultSync === false && state.status === 'idle') return 'Cloud-Sync aus'
  const waiting = [...(state.heldRemote > 0 ? [heldLabel(state.heldRemote)] : []), ...((state.formatHeld ?? 0) > 0 ? [formatHeldLabel(state.formatHeld ?? 0)] : [])]
  const held = waiting.map((text) => ` · ${text}`).join('')
  switch (state.status) {
    case 'syncing': return state.progress && state.progress.total ? `${state.progress.phase === 'pull' ? 'Holt' : state.progress.phase === 'push' ? 'Lädt hoch' : 'Prüft'} ${state.progress.done}/${state.progress.total}${uploadShare(state.progress.bytes)}` : 'Synchronisiert …'
    case 'idle': return state.failed.length ? `${failedLabel(state.failed.length)}${held}` : waiting.join(' · ') || 'Synchron' // "Synchron" beside notes that wait would be wrong
    case 'offline': return 'Offline – wartet auf Verbindung'
    case 'error': return 'Sync-Fehler'
    case 'paused': return `${state.pausedUntil ? `Sync pausiert – geht um ${clockTime(state.pausedUntil)} weiter` : 'Sync pausiert'}${held}`
    case 'stopping': return 'Synchronisierung angehalten …'
    case 'signed-out': return 'Nicht angemeldet'
    default: return 'Sync nicht verfügbar'
  }
}
