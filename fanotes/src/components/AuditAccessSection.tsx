import { ScanEye } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { getUiDateLocale, getUiLocale, translateUiText, uiFormat } from '../i18n'
import { clockText } from '../lib/audit/accessBar'
import type { AuditAccessEntry, AuditAccessStatus, AuditKeptFile } from '../types'
import { launchOf, Snippet, stdioSnippets } from './McpSettingsSection'
import './diagnostics.css'

const CHOICES: Record<number, string> = { 15: '15 Minuten', 60: '1 Stunde', 240: '4 Stunden', 480: '8 Stunden' }
/** Why it cannot be switched on, or was not just now (electron/audit/access-host.cjs). */
const REASONS: Record<string, string> = {
  'in-vault': 'Hier nicht möglich: Der Ordner mit den App-Daten liegt in deinem Vault oder in einem verknüpften Ordner.',
  'no-vault': 'Hier nicht möglich: Es ist kein Vault geöffnet.',
  'no-rights': 'Hier nicht möglich: Das Laufwerk mit den App-Daten schützt Dateien nicht vor anderen Benutzern.',
  'no-watch': 'Hier nicht möglich: FaNotes würde nicht bemerken, wenn etwas am Zugriff geändert wird, weil sich der Ordner mit den App-Daten nicht überwachen lässt.',
  portable: 'In der portablen Version nicht möglich: Sie wird bei jedem Start neu entpackt und beim Schließen gelöscht, ein AI-Programm könnte sich nicht mit ihr verbinden. Mit dem installierten FaNotes geht es.',
  'vault-changed': 'Nicht eingeschaltet, weil inzwischen ein anderer Vault geöffnet wurde.',
  'too-late': 'Nicht eingeschaltet, weil die Zeit schon abgelaufen war.',
}
/** Every reason of electron/audit/session.cjs ENDS. */
const ENDED: Record<string, string> = {
  'stopped-by-owner': 'Von dir beendet',
  closed: 'Beendet, weil FaNotes geschlossen wurde',
  expired: 'Zeit abgelaufen',
  updated: 'Beendet durch ein Update',
  off: 'Vom Programm beendet',
  'other-vault': 'Beendet, weil ein anderer Vault geöffnet wurde',
  restarted: 'Beendet durch einen Neustart des Computers',
  clock: 'Beendet, weil die Uhr verstellt wurde',
  'in-vault': 'Beendet, weil die App-Daten in einem verknüpften Ordner liegen',
  'not-from-here': 'Beendet, weil er nicht in FaNotes eingeschaltet wurde',
  removed: 'Beendet, weil seine Datei fehlte',
}

const sizeText = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024)).toLocaleString(getUiLocale())} KB`
const whenText = (time: number) => new Date(time).toLocaleString(getUiDateLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const describe = (entry: AuditAccessEntry) => {
  if (entry.k === 'start') return translateUiText('Eingeschaltet')
  if (entry.k === 'end') return translateUiText(ENDED[entry.reason ?? ''] ?? 'Beendet')
  if (entry.k === 'more') return uiFormat('{p1} weitere Zugriffe ohne Notiztext', '{p1} more accesses without note text', { p1: (entry.n ?? 1).toLocaleString(getUiLocale()) })
  const read = !entry.ok ? 'keine Antwort' : entry.text ? 'mit Notiztext' : entry.names ? 'mit Namen' : 'ohne Namen'
  return [entry.tool, translateUiText(read), sizeText(entry.b ?? 0), (entry.n ?? 1) > 1 && `${entry.n?.toLocaleString(getUiLocale())}×`, entry.who && uiFormat('nennt sich {p1}', 'calls itself {p1}', { p1: entry.who })].filter(Boolean).join(' · ')
}
const FILE: Record<AuditKeptFile['kind'], string> = { snapshot: 'Stand zum Vergleichen', report: 'Bericht', picture: 'Bild des Fensters', preview: 'Seiten einer Notiz' }
const describeFile = (file: AuditKeptFile) => [translateUiText(FILE[file.kind]), translateUiText(['picture', 'preview'].includes(file.kind) ? 'mit Notiztext' : file.names ? 'mit Namen' : 'ohne Namen'), sizeText(file.bytes)].join(' · ')

/** Settings card "Prüfzugriff": the only place where the access for an agent can be asked for (docs/AUDIT.md). */
export function AuditAccessSection() {
  const access = window.fanotes?.audit?.access
  const [status, setStatus] = useState<AuditAccessStatus | null>(null)
  const [minutes, setMinutes] = useState(60)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  const load = useCallback(() => { void access?.status().then(setStatus).catch(() => setStatus(null)) }, [access])
  useEffect(() => { load(); return access?.onChange(load) }, [access, load])
  if (!access || !status) return null

  const ask = async () => {
    setBusy(true)
    setNotice('')
    try {
      const next = await access.ask(minutes)
      setStatus(next)
      if (next.failed && !next.blocked) setNotice(REASONS[next.failed] ?? 'Der Prüfzugriff konnte nicht eingeschaltet werden.')
    } catch {
      setNotice('Der Prüfzugriff konnte nicht eingeschaltet werden.')
    } finally {
      setBusy(false)
    }
  }
  const stop = async () => {
    setNotice('')
    try { await access.stop() } catch { setNotice('Der Prüfzugriff konnte nicht beendet werden. Versuche es noch einmal.') }
    load()
  }
  const openFiles = async () => { setNotice(''); try { await access.openFiles() } catch { setNotice('Der Ordner ließ sich nicht öffnen.') } }
  const clearFiles = async () => {
    setNotice('')
    try { setStatus(await access.clearFiles()) } catch { setNotice('Ein Teil der Dateien ließ sich nicht löschen.'); load() }
  }
  const launch = status.tool ? launchOf({ ...status.tool, copied: true }) : null
  const snippets = launch && status.tool ? stdioSnippets('fanotes-audit', { ...launch, args: [...launch.args, 'mcp'] }, status.tool.platform) : null

  return (
    <div id="settings-audit-access" className="setting-card diagnostics-card">
      <div className="setting-card-title"><ScanEye size={16} /><span>Prüfzugriff</span></div>
      <div className="setting-row">
        <div className="setting-copy">
          <span>Ein AI-Programm nachsehen lassen</span>
          <small>Für die Fehlersuche auf diesem Computer. Das Programm liest das Protokoll, die Einstellungen, den Sync-Stand und alle Notizen, mit Namen und Text, und kann das Fenster von FaNotes ansehen. An Notizen und Einstellungen ändert es nichts. Was es liest, kann es an seinen Anbieter senden.</small>
          <small>Die in FaNotes gespeicherten Passwörter und Schlüssel sieht es nicht. Was du in Notizen geschrieben hast, sieht es.</small>
          <small data-i18n-ignore role="status">{status.on
            ? uiFormat('Eingeschaltet seit {p1}. Er endet um {p2}, oder wenn du FaNotes schließt.', 'On since {p1}. It ends at {p2}, or when you close FaNotes.', { p1: clockText(status.from), p2: clockText(status.until) })
            : translateUiText('Ausgeschaltet')}</small>
        </div>
        <div className="setting-control diagnostics-actions">
          {status.on
            ? <button type="button" className="secondary-button" onClick={() => void stop()}>Zugriff beenden</button>
            : (
              <>
                <select value={minutes} aria-label="Dauer des Prüfzugriffs" disabled={busy || Boolean(status.blocked)} onChange={(event) => setMinutes(Number(event.target.value))}>
                  {status.choices.map((choice) => <option key={choice} value={choice}>{CHOICES[choice]}</option>)}
                </select>
                <button type="button" className="secondary-button" disabled={busy || Boolean(status.blocked)} onClick={() => void ask()}>Einschalten …</button>
              </>
            )}
        </div>
      </div>
      <p className="diagnostics-privacy">Nur du kannst ihn einschalten, hier und mit einer Bestätigung. Solange er an ist, steht das oben in jedem Fenster. Er endet nach der gewählten Zeit, oder wenn du FaNotes schließt. Nach einem Absturz läuft er weiter, bis die Zeit um ist. Er ersetzt keinen Schutz vor fremden Programmen: Was mit deinem Benutzerkonto läuft, kann deine Dateien auch ohne ihn lesen.</p>
      {status.blocked && <p className="diagnostics-notice" role="status">{REASONS[status.blocked]}</p>}
      {notice && <p className="diagnostics-notice" role="status">{notice}</p>}
      {status.blocked !== 'portable' && <details className="diagnostics-details">
        <summary>Programm verbinden</summary>
        {snippets ? (
          <div>
            <p>Einmal einrichten genügt. Solange der Prüfzugriff aus ist, bekommt das Programm keine Antworten.</p>
            <Snippet label="Claude Code" text={snippets.claudeCode} display={snippets.claudeCode} />
            <Snippet label="Andere Programme (mcpServers-JSON)" text={snippets.stdioJson} display={snippets.stdioJson} />
          </div>
        ) : <div><p>Das Prüfwerkzeug konnte nicht bereitgestellt werden. Prüfe, ob auf dem Laufwerk noch Platz ist.</p></div>}
      </details>}
      {status.files.length > 0 && <details className="diagnostics-details">
        <summary>Gespeicherte Dateien</summary>
        <div>
          <p>Das Programm kann Berichte und den Stand deines Vaults zum Vergleichen speichern, ohne Notiztext und nur auf diesem Gerät. Sie bleiben auch nach dem Zugriff, je 10. Nach etwa 90 Tagen löscht FaNotes sie, wenn du es startest. Bilder des Fensters und Seiten von Notizen löscht FaNotes, wenn der Zugriff endet.</p>
          <ul className="audit-access-log" data-i18n-ignore>{status.files.map((file) => <li key={file.id}><time dateTime={new Date(file.at).toISOString()}>{whenText(file.at)}</time> {describeFile(file)}</li>)}</ul>
          <div className="diagnostics-actions">
            <button type="button" className="secondary-button" onClick={() => void openFiles()}>Ordner öffnen</button>
            <button type="button" className="secondary-button" onClick={() => void clearFiles()}>Löschen</button>
          </div>
        </div>
      </details>}
      <details className="diagnostics-details">
        <summary>Bisherige Zugriffe</summary>
        <div>
          <p>Jeder Zugriff wird aufgeschrieben, nur auf diesem Gerät. Nach 90 Tagen löscht FaNotes die Einträge, wenn du es startest. Gleiche hintereinander stehen in einer Zeile, ältere sind zusammengefasst. Gesuchte Wörter und Antworten werden nicht aufgezeichnet.</p>
          {status.entries.length
            ? <ul className="audit-access-log" data-i18n-ignore>{status.entries.map((entry, index) => <li key={`${entry.t}-${index}`}><time dateTime={new Date(entry.t).toISOString()}>{whenText(entry.t)}</time> {describe(entry)}</li>)}</ul>
            : <p>Noch keine Zugriffe</p>}
        </div>
      </details>
    </div>
  )
}
