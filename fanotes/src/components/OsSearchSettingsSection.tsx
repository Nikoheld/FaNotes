import { Check, LoaderCircle, Search, TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { AppSettings, OsSearchSetupResult, OsSearchStatus } from '../types'

type Props = {
  settings: AppSettings
  update: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void
}

/** Settings card "Systemsuche": FaNotes notes in Windows Search, GNOME, KRunner, rofi and file indexers (desktop only). */
export function OsSearchSettingsSection({ settings, update }: Props) {
  const api = window.fanotes
  const available = Boolean(api?.getOsSearchStatus)
  const [status, setStatus] = useState<OsSearchStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<OsSearchSetupResult | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    if (!api?.getOsSearchStatus) return
    void api.getOsSearchStatus().then(setStatus).catch(() => setStatus(null))
  }, [api])

  // The settings are saved a moment after a toggle; ask again then.
  useEffect(() => {
    load()
    const timer = window.setTimeout(load, 900)
    return () => window.clearTimeout(timer)
  }, [load, settings.osSearchEnabled])

  if (!available || status?.supported === false) return null
  const isWindows = status?.platform === 'win32'

  const setup = () => {
    if (!api?.setupOsSearch) return
    setBusy(true)
    setError('')
    void api.setupOsSearch()
      .then((done) => { setResult(done); load() })
      .catch(() => setError('Die Systemsuche konnte nicht eingerichtet werden.'))
      .finally(() => setBusy(false))
  }

  return (
    <div id="settings-os-search" className="setting-card">
      <div className="setting-card-title"><Search size={16} /><span>Systemsuche</span></div>
      <div className="setting-row">
        <div className="setting-copy">
          <span>In der Systemsuche anzeigen</span>
          <small>FaNotes legt für jede Notiz eine reine Textdatei mit Titel, Text, Handschrift-Erkennung, PDF-Text und Arbeitsblatt-Text an. So finden Windows-Suche, GNOME, KDE und Linux-Dateisuchen deine Notizen, und ein Klick öffnet die Notiz in FaNotes. Die Dateien enthalten nur, was die Notizen schon im Klartext enthalten, und bleiben auf diesem Gerät. Ordner, die du von der Synchronisation oder vom AI-Zugriff ausnimmst, werden nicht aufgenommen. Beim Ausschalten werden alle Dateien und Einträge entfernt.</small>
        </div>
        <div className="setting-control">
          <button type="button" className={`toggle ${settings.osSearchEnabled ? 'is-on' : ''}`} role="switch" aria-checked={settings.osSearchEnabled} aria-label="In der Systemsuche anzeigen" onClick={() => update('osSearchEnabled', !settings.osSearchEnabled)}><span /></button>
        </div>
      </div>
      {settings.osSearchEnabled && status && status.warning === 'cloud-off' && <div className="setting-callout" role="alert"><TriangleAlert size={15} /> Dein Dokumente-Ordner liegt in einem Cloud-Ordner und es gibt keinen lokalen Ort ohne Synchronisation. Die Systemsuche bleibt aus, damit kein Notiztext in die Cloud hochgeladen wird.</div>}
      {settings.osSearchEnabled && status && status.warning !== 'cloud-off' && (
        <>
          <div className="setting-row">
            <div className="setting-copy">
              <span>Ordner der Suchdateien</span>
              <small><span>{status.count === 1 ? '1 Datei' : `${status.count} Dateien`}</span> · Sie liegen bewusst außerhalb des Vaults und werden nie synchronisiert.</small>
            </div>
            <div className="setting-control"><input data-i18n-ignore readOnly value={status.folder} aria-label="Ordner der Suchdateien" /></div>
          </div>
          {status.warning === 'cloud-moved' && <div className="setting-callout" role="status"><TriangleAlert size={15} /> Dein Dokumente-Ordner liegt in einem Cloud-Ordner. Die Suchdateien enthalten Klartext und werden deshalb nicht dort, sondern in einem lokalen Ordner gespeichert, der nicht synchronisiert wird.</div>}
          {status.warning === 'not-indexed' && <div className="setting-callout" role="alert"><TriangleAlert size={15} /> Dieser Ordner gehört nicht zu den Orten, die die Windows-Suche standardmäßig durchsucht. Füge ihn unter Einstellungen, Datenschutz und Sicherheit, Windows durchsuchen, Suchorte hinzu.</div>}
          <div className="setting-row">
            <div className="setting-copy">
              <span>{isWindows ? 'Windows-Suche einrichten' : 'Systemsuche einrichten'}</span>
              <small>{isWindows
                ? 'Die Installation richtet das schon ein. Bei der portablen Version, oder wenn du die Einträge entfernt hast, trägt dieser Knopf die Dateiendung .fnsearch für deinen Benutzer in die Registrierung ein. Danach findet die Windows-Suche den Text der Notizen, sobald sie die Dateien indiziert hat.'
                : 'Schreibt nur Dateien in deinen Benutzerordner (~/.local/share): GNOME-Suchanbieter, KRunner-Modul, Dateityp für Tracker und Baloo sowie Skripte für rofi, wofi, fuzzel, bemenu und walker. Es werden keine Systemdateien verändert.'}</small>
            </div>
            <div className="setting-control">
              <button type="button" className="secondary-button" disabled={busy} onClick={setup}>
                {busy ? <LoaderCircle className="spin" size={14} /> : status.integrated ? <Check size={14} /> : null}
                {status.integrated ? 'Erneut einrichten' : isWindows ? 'Windows-Suche einrichten' : 'Systemsuche einrichten'}
              </button>
            </div>
          </div>
          {error && <div className="setting-callout" role="alert">{error}</div>}
          {!isWindows && (result?.hint || status.hint) && (
            <div className="setting-row">
              <div className="setting-copy">
                <span>Tastenkürzel für Hyprland (ML4W Dotfiles)</span>
                <small>Füge diese Zeilen in ~/.config/hypr/conf/custom.conf ein, oder in eine andere Datei, die deine hyprland.conf einbindet. In GNOME und KDE ist nichts weiter nötig: einfach in der Übersicht oder in KRunner tippen.</small>
                <small data-i18n-ignore>{(result?.scriptsPath || status.scriptsPath)}/fanotes-search "word"</small>
              </div>
              <div className="setting-control"><textarea data-i18n-ignore readOnly rows={5} aria-label="Hyprland-Tastenkürzel" value={result?.hint || status.hint} style={{ fontFamily: 'var(--mono-font, monospace)', fontSize: 12 }} /></div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
