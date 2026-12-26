import { useEffect, useState } from 'react'
import { HardDrive, LoaderCircle, Trash2 } from 'lucide-react'
import { uiFormat, uiText } from '../i18n'
import type { StorageRow } from '../types'

const formatBytes = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`

const TITLES: Record<StorageRow['id'], () => string> = {
  history: () => uiText('Versionsverlauf', 'Version history'),
  kept: () => uiText('Beiseitegelegte Arbeitskopien', 'Working copies set aside'),
  onenote: () => uiText('OneNote-Importwerkzeug', 'OneNote import tool'),
  backups: () => uiText('Sicherungen der alten Dateien', 'Backups of the old files'),
  worksheets: () => uiText('Bilder und Arbeitsblätter', 'Pictures and worksheets'),
}

/** What the store holds and, where something can go, what exactly the button deletes. */
const describe = (row: StorageRow) => {
  const size = { p1: row.count, p2: formatBytes(row.free) }
  switch (row.id) {
    case 'history': return row.free
      ? uiFormat('Löschbar: Versionen von .fanote-Notizen, die älter als 90 Tage sind (Anzahl: {p1}, {p2}). Du kannst sie danach nicht mehr ansehen oder zurückholen. Die neueste Version jeder Notiz und alles von gelöschten Notizen bleibt.', 'Can be deleted: versions of .fanote notes older than 90 days (count: {p1}, {p2}). You cannot view or restore them afterwards. The newest version of every note and everything of deleted notes stays.', size)
      : uiText('Nichts zu löschen. Löschen lassen sich nur Versionen von .fanote-Notizen, die älter als 90 Tage sind.', 'Nothing to delete. Only versions of .fanote notes older than 90 days can be deleted.')
    case 'kept': return row.free
      ? uiFormat('Nach einem Absturz beiseitegelegt. Löschbar: Kopien, deren Inhalt vollständig in deinen Notizen steht (Anzahl: {p1}, {p2}). Alle anderen bleiben.', 'Set aside after a crash. Can be deleted: copies whose content is completely in your notes (count: {p1}, {p2}). All others stay.', size)
      : uiText('Nach einem Absturz beiseitegelegt. Sie enthalten vielleicht etwas, das in keiner Notiz steht, und bleiben deshalb.', 'Set aside after a crash. They may hold something that is in no note, so they stay.')
    case 'onenote': return uiText('Keine Notizen. Beim nächsten OneNote-Import wird es neu entpackt.', 'No notes. The next OneNote import unpacks it again.')
    case 'backups': return uiText('Die Originale aus der Umwandlung ins neue Format. Jede Sicherung lässt sich einzeln löschen.', 'The originals from the conversion to the new format. Each backup can be deleted on its own.')
    default: return uiText('Gehören zu deinen Notizen und bleiben.', 'Belong to your notes and stay.')
  }
}

/** Settings → Files: what the stores beside the notes take on the disk. Nothing is deleted without a click and a second one. */
export function StorageSettings({ onOpenBackups }: { onOpenBackups: () => void }) {
  const [rows, setRows] = useState<StorageRow[] | null>(null)
  const [busy, setBusy] = useState<'reading' | StorageRow['id'] | null>(null)
  const [armed, setArmed] = useState<StorageRow['id'] | null>(null)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!armed) return undefined
    const timer = window.setTimeout(() => setArmed(null), 8000)
    return () => window.clearTimeout(timer)
  }, [armed])

  const run = async (step: 'reading' | StorageRow['id'], work: () => Promise<string>) => {
    setBusy(step)
    setNotice('')
    try {
      const done = await work()
      setRows(await window.fanotes.storageUse!())
      setNotice(done)
    } catch (error) {
      setNotice(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/u, '') : String(error))
    } finally {
      setBusy(null)
    }
  }
  const remove = (row: StorageRow) => {
    if (armed !== row.id) { setArmed(row.id); return }
    setArmed(null)
    void run(row.id, async () => uiFormat('{p1} gelöscht.', '{p1} deleted.', { p1: formatBytes((await window.fanotes.freeStorage!(row.id, row.before)).bytes) }))
  }

  return (
    <div id="settings-storage" className="setting-card" data-i18n-ignore>
      <div className="setting-card-title"><HardDrive size={16} /><span>{uiText('Speicherplatz', 'Storage')}</span></div>
      {rows === null && (
        <div className="setting-row">
          <div className="setting-copy"><small>{uiText('Zeigt, wie viel Platz Verlauf, Sicherungen und Hilfsdateien brauchen.', 'Shows how much space the history, backups and helper files take.')}</small></div>
          <div className="setting-control">
            <button type="button" className="settings-inline-button" disabled={busy !== null} onClick={() => void run('reading', async () => '')}>
              {busy === 'reading' && <LoaderCircle className="spin" size={14} />}{uiText('Anzeigen', 'Show')}
            </button>
          </div>
        </div>
      )}
      {rows?.length === 0 && <div className="setting-row"><div className="setting-copy"><small>{uiText('Hier liegt nichts.', 'There is nothing here.')}</small></div></div>}
      {rows?.map((row) => (
        <div key={row.id} className="setting-row" data-storage={row.id}>
          <div className="setting-copy"><span>{TITLES[row.id]()} · {formatBytes(row.bytes)}</span><small>{describe(row)}</small></div>
          <div className="setting-control">
            {row.id === 'backups' && <button type="button" className="settings-inline-button" onClick={onOpenBackups}>{uiText('Ansehen', 'View')}</button>}
            {row.free > 0 && (
              <button type="button" className={`settings-inline-button${armed === row.id ? ' is-armed' : ''}`} disabled={busy !== null} onClick={() => remove(row)}>
                {busy === row.id ? <LoaderCircle className="spin" size={14} /> : <Trash2 size={14} />}
                {armed === row.id ? uiFormat('{p1} endgültig löschen', 'Delete {p1} for good', { p1: formatBytes(row.free) }) : uiFormat('{p1} löschen', 'Delete {p1}', { p1: formatBytes(row.free) })}
              </button>
            )}
          </div>
        </div>
      ))}
      {notice && <div className="fanote-format-status" role="status"><span>{notice}</span></div>}
    </div>
  )
}
