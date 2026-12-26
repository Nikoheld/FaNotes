import { ScrollText } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { getUiDateLocale, getUiLocale, translateUiText, uiFormat } from '../i18n'
import type { AuditJournalStatus } from '../types'
import './diagnostics.css'

const sizeText = (bytes: number) => {
  const [value, unit] = bytes >= 1024 ** 2 ? [bytes / 1024 ** 2, 'MB'] : [bytes / 1024, 'KB']
  return `${value.toLocaleString(getUiLocale(), { maximumFractionDigits: value < 10 ? 1 : 0 })} ${unit}`
}
const dayText = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString(getUiDateLocale(), { day: 'numeric', month: 'long', year: 'numeric' })

type Action = 'on' | 'off' | 'clear' | 'folder'
const FAILED: Record<Action, string> = {
  on: 'Das Protokoll konnte nicht eingeschaltet werden.',
  off: 'Das Protokoll ist aus. Die Einstellung ließ sich aber nicht speichern, nach dem nächsten Start läuft es wieder.',
  clear: 'Ein Teil des Protokolls ließ sich nicht löschen.',
  folder: 'Der Ordner ließ sich nicht öffnen.',
}

/** Settings card "Protokoll auf diesem Gerät": the journal of electron/audit. Its switch is no app setting, so no sync and no reset touches it. */
export function AuditSettingsSection() {
  const journal = window.fanotes?.audit?.journal
  const [status, setStatus] = useState<AuditJournalStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  const load = useCallback(() => { void journal?.('status').then(setStatus).catch(() => setStatus(null)) }, [journal])
  useEffect(load, [load])
  if (!journal || !status) return null

  const run = async (action: Action) => {
    setBusy(true)
    setNotice('')
    try {
      setStatus(await journal(action))
      if (action === 'clear') setNotice('Protokoll gelöscht.')
    } catch {
      setNotice(FAILED[action])
      load()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div id="settings-audit-journal" className="setting-card diagnostics-card">
      <div className="setting-card-title"><ScrollText size={16} /><span>Protokoll auf diesem Gerät</span></div>
      <div className="setting-row">
        <div className="setting-copy">
          <span>Protokoll führen</span>
          <small>Hält Ereignisse wie Start, Speichern, Sync und Fehler für die Fehlersuche fest, ohne Namen und Texte deiner Notizen. Es bleibt auf diesem Gerät und wird nie gesendet.</small>
        </div>
        <div className="setting-control">
          <button type="button" className={`toggle ${status.on ? 'is-on' : ''}`} role="switch" aria-checked={status.on} aria-label="Protokoll führen" disabled={busy} onClick={() => void run(status.on ? 'off' : 'on')}><span /></button>
        </div>
      </div>
      <div className="setting-row">
        <div className="setting-copy">
          <span>Gespeichertes Protokoll</span>
          <small data-i18n-ignore>{status.since ? uiFormat('{p1} seit {p2}', '{p1} since {p2}', { p1: sizeText(status.bytes), p2: dayText(status.since) }) : translateUiText('Noch leer')}</small>
          <small>Höchstens 20 MB und 30 Tage, Leistungswerte 12 Monate.</small>
        </div>
        <div className="setting-control diagnostics-actions">
          <button type="button" className="secondary-button" disabled={busy} onClick={() => void run('folder')}>Ordner öffnen</button>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => void run('clear')}>Löschen</button>
        </div>
      </div>
      {status.on && status.failure && <p className="diagnostics-notice" role="status">Im Moment kann nichts gespeichert werden. Prüfe, ob auf dem Laufwerk noch Platz ist.</p>}
      {notice && <p className="diagnostics-notice" role="status">{notice}</p>}
    </div>
  )
}
