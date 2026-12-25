import { useEffect, useState } from 'react'
import { LoaderCircle, Trash2 } from 'lucide-react'
import type { DeletedCloudFile, SyncEngine } from '../lib/sync/engine'
import { uiFormat, uiText } from '../i18n'

type Props = { engine: Pick<SyncEngine, 'deletedInCloud' | 'deleteFromCloudForGood'>; disabled: boolean; formatBytes: (bytes: number) => string; formatWhen: (iso: string) => string }

const SHOWN = 200

/**
 * Deleted notes keep their earlier versions on the server and count towards the account's space. Here the user sees them with
 * their size and can delete chosen ones for good. Nothing is chosen beforehand, and nothing is deleted without the second click.
 * A server without the list (an older one) shows nothing at all.
 */
export function DeletedCloudNotes({ engine, disabled, formatBytes, formatWhen }: Props) {
  const [files, setFiles] = useState<DeletedCloudFile[] | null>(null)
  const [offered, setOffered] = useState(false)
  const [open, setOpen] = useState(false)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const load = async () => {
    const found = await engine.deletedInCloud()
    setFiles(found)
    setOffered(found !== null)
    setChosen(new Set())
  }
  // Opening the page only asks how much there is. Without an answer (offline) the card stays and can be asked again.
  useEffect(() => {
    let current = true
    engine.deletedInCloud().then((found) => { if (current) { setFiles(found); setOffered(found !== null) } }, () => { if (current) setOffered(true) })
    return () => { current = false }
  }, [engine])
  const run = async (task: () => Promise<void>) => {
    setBusy(true)
    setMessage('')
    try { await task() } catch (error) { setMessage(error instanceof Error ? error.message : uiText('Das hat nicht geklappt.', 'That did not work.')) } finally { setBusy(false); setAsking(false) }
  }
  const selected = (files ?? []).filter((file) => chosen.has(file.id))
  const sum = (list: DeletedCloudFile[]) => formatBytes(list.reduce((total, file) => total + file.bytes, 0))
  const remove = () => run(async () => {
    const done = await engine.deleteFromCloudForGood(selected)
    await load()
    setMessage(uiFormat('Wieder frei: {p1}', 'Freed: {p1}', { p1: formatBytes(done.freedBytes) }) + (done.kept ? ` · ${uiFormat('Nicht gelöscht, weil inzwischen geändert: {p1}', 'Not deleted, because changed meanwhile: {p1}', { p1: done.kept })}` : ''))
  })
  const toggle = (id: string) => { setAsking(false); setChosen((now) => { const next = new Set(now); if (!next.delete(id)) next.add(id); return next }) }
  const shown = open ? (files ?? []).slice(0, SHOWN) : []
  if (!offered) return null

  return (
    <div id="settings-sync-deleted" className="setting-card">
      <div className="setting-row">
        <div className="setting-copy">
          <span>Gelöschte Notizen in der Cloud</span>
          <small>Ihre früheren Fassungen bleiben gespeichert und belegen Speicher. Auch alte Fassungen umbenannter oder umgewandelter Notizen stehen hier.</small>
          {files && <small data-i18n-ignore>{files.length ? uiFormat('Gelöscht: {p1} · {p2}', 'Deleted: {p1} · {p2}', { p1: files.length, p2: sum(files) }) : uiText('Keine. Es gibt nichts zu löschen.', 'None. There is nothing to delete.')}</small>}
        </div>
        <div className="setting-control"><button type="button" className="secondary-button" disabled={disabled || busy || files?.length === 0} onClick={() => { setOpen(true); void run(load) }}>{busy && !asking && <LoaderCircle className="spin" size={14} />} {open ? 'Neu laden' : 'Anzeigen'}</button></div>
      </div>
      {shown.length > 0 && <>
        <ul className="sync-failed-list sync-deleted-list" data-i18n-ignore>
          {shown.map((file) => (
            <li key={file.id}><label>
              <input type="checkbox" checked={chosen.has(file.id)} disabled={busy} onChange={() => toggle(file.id)} />
              <strong>{file.path ?? uiText('Name nicht lesbar', 'Name cannot be read')}</strong>
              <small>{formatBytes(file.bytes)} · {uiFormat('gelöscht {p1}', 'deleted {p1}', { p1: formatWhen(file.deletedAt) })}</small>
            </label></li>
          ))}
          {files!.length > SHOWN && <li><small>{uiFormat('… und {p1} weitere', '… and {p1} more', { p1: files!.length - SHOWN })}</small></li>}
        </ul>
        <div className="setting-row">
          <div className="setting-copy">{asking && <small role="alert" data-i18n-ignore>{uiFormat('Ausgewählt: {p1} ({p2}). Danach kann kein Gerät die früheren Fassungen mehr aus der Cloud zurückholen.', 'Selected: {p1} ({p2}). After this, no device can get the earlier versions back from the cloud.', { p1: selected.length, p2: sum(selected) })}</small>}</div>
          <div className="setting-control">
            {asking
              ? <><button type="button" className="secondary-button" disabled={busy} onClick={() => setAsking(false)}>Abbrechen</button><button type="button" className="danger-button" disabled={busy} onClick={() => void remove()}>{busy ? <LoaderCircle className="spin" size={14} /> : <Trash2 size={14} />} Endgültig löschen</button></>
              : <><button type="button" className="secondary-button" disabled={busy} onClick={() => setChosen(chosen.size === shown.length ? new Set() : new Set(shown.map((file) => file.id)))}>{chosen.size === shown.length ? 'Auswahl aufheben' : 'Alle auswählen'}</button><button type="button" className="secondary-button" disabled={busy || !selected.length} onClick={() => setAsking(true)}><Trash2 size={14} /> Endgültig löschen …</button></>}
          </div>
        </div>
      </>}
      {message && <div className="setting-row"><div className="setting-copy"><small role="status" data-i18n-ignore>{message}</small></div></div>}
    </div>
  )
}
