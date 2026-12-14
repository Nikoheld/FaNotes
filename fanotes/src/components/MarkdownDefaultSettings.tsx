import { Check, FileText, LoaderCircle } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

type Status = { supported: boolean; platform: string; isDefault: boolean }

/**
 * Settings card "Markdown-Dateien": FaNotes as the program for .md and .markdown files (desktop only). Linux sets the
 * default itself (xdg-mime); Windows does not let programs do that, so the button opens its page for default apps.
 */
export function MarkdownDefaultSettings() {
  const api = window.fanotes?.markdownDefault
  const [status, setStatus] = useState<Status | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const load = useCallback(() => { void api?.status().then(setStatus).catch(() => setStatus(null)) }, [api])
  useEffect(() => { load() }, [load])

  if (!api || !status?.supported) return null
  const windows = status.platform === 'win32'

  const choose = () => {
    setBusy(true)
    setMessage('')
    void api.set()
      .then((result) => {
        if (!result.ok) setMessage('Das ließ sich nicht einstellen. Wähle FaNotes in den Einstellungen deines Systems als Programm für Markdown-Dateien.')
        else if (result.kind === 'settings') setMessage('Die Windows-Einstellungen sind geöffnet. Wähle dort FaNotes für .md und .markdown.')
        load()
      })
      .catch(() => setMessage('Das ließ sich nicht einstellen. Wähle FaNotes in den Einstellungen deines Systems als Programm für Markdown-Dateien.'))
      .finally(() => setBusy(false))
  }

  return (
    <div id="settings-markdown-default" className="setting-card">
      <div className="setting-card-title"><FileText size={16} /><span>Markdown-Dateien</span></div>
      <div className="setting-row">
        <div className="setting-copy">
          <span>FaNotes als Standard für Markdown-Dateien</span>
          <small>{windows
            ? 'FaNotes steht schon unter „Öffnen mit“ für .md und .markdown. Windows erlaubt es Programmen nicht, sich selbst zum Standard zu machen; der Knopf öffnet die Windows-Einstellungen bei FaNotes. Dateien außerhalb deines Tresors werden dort an Ort und Stelle bearbeitet, nichts wird kopiert.'
            : 'FaNotes steht schon unter „Öffnen mit“ für .md und .markdown. Der Knopf setzt FaNotes als Standardprogramm für diese Dateien. Dateien außerhalb deines Tresors werden dort an Ort und Stelle bearbeitet, nichts wird kopiert.'}</small>
        </div>
        <div className="setting-control">
          <button type="button" className="secondary-button" disabled={busy || (!windows && status.isDefault)} onClick={choose}>
            {busy ? <LoaderCircle className="spin" size={14} /> : status.isDefault && !windows ? <Check size={14} /> : null}
            {status.isDefault && !windows ? 'FaNotes ist der Standard' : windows ? 'Windows-Einstellungen öffnen' : 'Als Standard festlegen'}
          </button>
        </div>
      </div>
      {message && <div className="setting-callout" role="status">{message}</div>}
    </div>
  )
}
