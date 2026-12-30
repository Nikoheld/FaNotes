import { useEffect, useState, useSyncExternalStore } from 'react'
import { FileArchive, FolderOpen, LoaderCircle, RotateCcw, Trash2, TriangleAlert } from 'lucide-react'
import { getUiDateLocale, uiFormat, uiText } from '../i18n'
import { oldNotesImporter } from '../lib/fanote/importClient'
import { apartLine, leftLine, leftReason, lostLine } from '../lib/fanote/importNotice'
import { fanoteMigration } from '../lib/fanote/migrationClient'
import type { AppSettings } from '../types'

const formatBytes = (bytes: number) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(bytes >= 104857600 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`)
const formatDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(getUiDateLocale(), { dateStyle: 'medium' }) : '')

type Props = {
  settings: AppSettings
  onToggle: (value: boolean) => void
}

/** Settings → Experimentell: the .fanote format switch with conversion status, undo and the legacy backups. */
export function FanoteFormatSettings({ settings, onToggle }: Props) {
  const state = useSyncExternalStore(fanoteMigration.subscribe, fanoteMigration.getState, fanoteMigration.getState)
  const left = useSyncExternalStore(oldNotesImporter.subscribe, oldNotesImporter.getLeft, oldNotesImporter.getLeft)
  const look = [
    ...state.backups.flatMap((backup) => backup.conflicts ?? []).map((path) => ({ path: path.replace(/\.fanote$/iu, ''), text: uiText('Alte Fassung einer Notiz, die es schon gibt. Vergleiche beide und lösche die Fassung, die du nicht brauchst.', 'Old version of a note that already exists. Compare the two and delete the version you do not need.') })),
    ...(state.status?.lost ?? []).map(lostLine),
    ...(state.status?.apart ?? []).map(apartLine),
    ...left.filter((note) => note.reason !== 'empty').map((note) => {
      const { path, reason } = leftLine(note)
      return { path, text: note.reason === 'same-name' ? reason : uiFormat('Bleibt im alten Format. {p1}', 'Stays in the old format. {p1}', { p1: reason }) }
    }),
  ]
  const empty = left.filter((note) => note.reason === 'empty')
  const [armed, setArmed] = useState<string | null>(null)
  useEffect(() => { void fanoteMigration.refresh() }, [])
  useEffect(() => {
    if (!armed) return undefined
    const timer = window.setTimeout(() => setArmed(null), 6000)
    return () => window.clearTimeout(timer)
  }, [armed])
  const busy = state.phase === 'checking' || state.phase === 'converting' || state.phase === 'reverting'
  // Any run not converted back yet (an older one too) keeps the undo offered.
  // The account converted on another device (or an undo is unfinished): the undo is for the whole account (review 2, H2).
  const converted = ((state.status?.phase === 'finished' || state.status?.phase === 'running') && state.status.total > 0) || (state.status?.runsToRevert ?? 0) > 0 || state.server?.state === 'converted' || (state.server?.state === 'reverting' && state.server.youAreLeader)
  const confirm = (key: string, action: () => void) => {
    if (armed === key) { setArmed(null); action() } else setArmed(key)
  }

  return (
    <>
      <div className="setting-row">
        <div className="setting-copy">
          <span>Neues Notizformat (.fanote)</span>
          <small>Jede Notiz wird eine einzige .fanote-Datei mit Vorschau. Bestehende Notizen werden automatisch umgewandelt, nachdem die alten Dateien gesichert wurden. Andere Editoren können die .md-Dateien danach nicht mehr bearbeiten. Die Umwandlung lässt sich rückgängig machen.</small>
        </div>
        <div className="setting-control">
          <button
            type="button"
            className={`toggle ${settings.experimentalFanoteFormat ? 'is-on' : ''}`}
            role="switch"
            aria-checked={settings.experimentalFanoteFormat}
            aria-label="Neues Notizformat (.fanote)"
            disabled={busy}
            onClick={() => {
              // A user event: only this switches a conversion that was undone back on (not loading the settings).
              if (!settings.experimentalFanoteFormat) fanoteMigration.userTurnedOn()
              onToggle(!settings.experimentalFanoteFormat)
            }}
          ><span /></button>
        </div>
      </div>
      {(settings.experimentalFanoteFormat || converted || busy || state.phase === 'error') && (
        <div className="fanote-format-status" role="status" aria-live="polite">
          {busy && <LoaderCircle className="spin" size={14} />}
          {!busy && state.phase === 'finished' && !state.deferred && <FileArchive size={14} />}
          {state.phase === 'error' && <TriangleAlert size={14} />}
          <span>
            {state.phase === 'checking' && 'Prüfe, ob die Umwandlung starten kann …'}
            {state.phase === 'converting' && 'Notizen werden umgewandelt'}
            {state.phase === 'reverting' && 'Umwandlung wird rückgängig gemacht'}
            {state.phase === 'waiting-devices' && 'Die Umwandlung wartet auf andere Geräte.'}
            {state.phase === 'finished' && !state.deferred && (left.length ? 'Die übrigen Notizen sind im neuen Format.' : 'Alle Notizen sind im neuen Format.')}
            {state.phase === 'error' && (state.message || 'Die Umwandlung ist fehlgeschlagen.')}
            {state.phase === 'finished' && state.deferred && 'Bereit. Die Umwandlung startet automatisch.'}
            {(state.phase === 'idle' || state.phase === 'off') && (state.message || (converted ? 'Die Notizen sind im neuen Format.' : 'Bereit. Die Umwandlung startet automatisch.'))}
          </span>
          {state.progress && busy && <strong>{state.progress.done} / {state.progress.total}</strong>}
        </div>
      )}
      {state.leftOut > 0 && !busy && (
        <div className="fanote-format-status" role="status">
          <span>{state.leftOut === 1 ? uiText('1 Notiz wurde ausgelassen, weil ihr Ordner nicht da ist. Ihre alten Dateien liegen in der Sicherung.', '1 note was left out because its folder is not there. Its old files are in the backup.') : uiFormat('{p1} Notizen wurden ausgelassen, weil ihr Ordner nicht da ist. Ihre alten Dateien liegen in der Sicherung.', '{p1} notes were left out because their folder is not there. Their old files are in the backup.', { p1: state.leftOut })}</span>
        </div>
      )}
      {state.phase === 'waiting-devices' && state.blocking.length > 0 && (
        <div className="fanote-format-devices">
          <span>Diese Geräte können das neue Format noch nicht lesen. Aktualisieren oder abmelden:</span>
          <ul>
            {state.blocking.map((device) => (
              <li key={device.deviceId}>
                <b data-i18n-ignore="">{device.name}</b>
                <small>{device.platform}{device.version ? ` · ${device.version}` : ''} · <span>zuletzt aktiv</span> {formatDate(device.lastSeenAt)}</small>
              </li>
            ))}
          </ul>
          <button type="button" className="settings-inline-button" onClick={() => void fanoteMigration.retry()}>Erneut prüfen</button>
        </div>
      )}
      {look.length > 0 && (
        <div className="fanote-format-devices">
          <span>Diese Notizen brauchen einen Blick:</span>
          <ul>
            {look.slice(0, 50).map((note, index) => <li key={`${index} ${note.path}`}><b translate="no">{note.path}</b><small>{note.text}</small></li>)}
            {look.length > 50 && <li key="more">… (+{look.length - 50})</li>}
          </ul>
        </div>
      )}
      {empty.length > 0 && (
        <div className="fanote-format-devices">
          <span>Diese Notizen sind noch leer:</span>
          <ul>
            {empty.slice(0, 50).map((note) => <li key={note.path}><b translate="no">{note.path}</b><small>{leftReason(note.reason)}</small></li>)}
            {empty.length > 50 && <li key="more">… (+{empty.length - 50})</li>}
          </ul>
        </div>
      )}
      {state.phase === 'error' && settings.experimentalFanoteFormat && (
        <div className="fanote-format-actions"><button type="button" className="settings-inline-button" onClick={() => void fanoteMigration.retry()}>Erneut prüfen</button></div>
      )}
      {converted && !busy && (
        <div className="setting-row">
          <div className="setting-copy">
            <span>Umwandlung rückgängig machen</span>
            <small>Stellt die alten Dateien aus der Sicherung wieder her. Notizen, die seit der Umwandlung geändert wurden, werden aus dem neuen Format zurückgeschrieben.</small>
          </div>
          <div className="setting-control">
            <button
              type="button"
              className={`settings-inline-button${armed === 'revert' ? ' is-armed' : ''}`}
              onClick={() => confirm('revert', () => { void fanoteMigration.revert().then((done) => { if (done) onToggle(false) }) })}
            ><RotateCcw size={14} />{armed === 'revert' ? 'Wirklich rückgängig machen' : 'Rückgängig machen'}</button>
          </div>
        </div>
      )}
      {state.backups.length > 0 && (
        <div className="fanote-format-backups">
          <span className="fanote-format-backups__title">Sicherungen der alten Dateien</span>
          <small>Die Originale bleiben hier erhalten, bis du sie löschst.</small>
          <ul>
            {state.backups.map((backup) => (
              <li key={backup.id}>
                <span>
                  <b>{formatDate(backup.createdAt)}</b>
                  <small>
                    {backup.notes ?? '?'} <span>Notizen</span> · {formatBytes(backup.bytes)}
                    {Boolean(backup.duplicates) && <> · <span>{backup.duplicates === 1 ? uiText('1 alte Kopie entfernt', '1 old copy removed') : uiFormat('{p1} alte Kopien entfernt', '{p1} old copies removed', { p1: backup.duplicates })}</span></>}
                    {backup.reverted && <> · <span>wiederhergestellt</span></>}
                    {backup.offerDelete && <> · <span>älter als 90 Tage, kann gelöscht werden</span></>}
                  </small>
                </span>
                <span className="fanote-format-backups__actions">
                  <button type="button" className="settings-inline-button" onClick={() => { void window.fanotes.revealInFolder(`.fanotes/legacy-backup/${backup.id}`).catch(() => undefined) }}>
                    <FolderOpen size={13} />Ordner öffnen
                  </button>
                  {!backup.inProgress && !backup.reverted && backup.revertible !== false && (
                    <button type="button" className="settings-inline-button" disabled={busy} onClick={() => confirm(`restore-${backup.id}`, () => { void fanoteMigration.restoreBackup(backup.id).then((done) => { if (done && (state.status?.runsToRevert ?? 1) <= 1) onToggle(false) }) })}>
                      <RotateCcw size={13} />{armed === `restore-${backup.id}` ? 'Wirklich wiederherstellen' : 'Wiederherstellen'}
                    </button>
                  )}
                  {!backup.inProgress && (
                    <button type="button" className={`settings-inline-button${backup.offerDelete ? ' is-offered' : ''}`} disabled={busy} onClick={() => confirm(`delete-${backup.id}`, () => { void fanoteMigration.deleteBackup(backup.id) })}>
                      <Trash2 size={13} />{armed === `delete-${backup.id}` ? 'Wirklich löschen' : 'Löschen'}
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}
