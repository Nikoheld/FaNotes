import { ScanEye } from 'lucide-react'
import { useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { uiFormat } from '../i18n'
import { clockText } from '../lib/audit/accessBar'
import './auditBar.css'

/** "Prüfzugriff aktiv bis 14:30 · Zugriff beenden": above everything in every window, as long as an agent may look. */
function AuditBar({ until, stop }: { until: number; stop: () => Promise<unknown> }) {
  const [failed, setFailed] = useState(false)
  return (
    <div className="audit-bar" role="status">
      <ScanEye size={15} aria-hidden="true" />
      <span className="audit-bar-text">{failed ? 'Der Prüfzugriff konnte nicht beendet werden.' : uiFormat('Prüfzugriff aktiv bis {p1}', 'Audit access on until {p1}', { p1: clockText(until) })}</span>
      <button type="button" onClick={() => { setFailed(false); void stop().catch(() => setFailed(true)) }}>Zugriff beenden</button>
    </div>
  )
}

let root: Root | null = null
let host: HTMLElement | null = null

export const showAuditBar = (until: number, stop: () => Promise<unknown>) => {
  if (!host) {
    host = document.createElement('div')
    host.id = 'audit-bar-root'
    document.body.prepend(host)
    root = createRoot(host)
  }
  document.documentElement.classList.add('has-audit-bar')
  root?.render(<AuditBar until={until} stop={stop} />)
}

export const hideAuditBar = () => {
  document.documentElement.classList.remove('has-audit-bar')
  root?.unmount()
  host?.remove()
  root = null
  host = null
}
