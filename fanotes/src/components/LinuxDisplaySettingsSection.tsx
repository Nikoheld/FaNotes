import { Check, Copy, MonitorSmartphone, TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { DisplayModeChoice, DisplayModeState } from '../types'
import { linuxDisplayHint } from '../lib/linuxDisplay'

/**
 * Settings card "Anzeigesystem" (Linux desktop only): X11 or native Wayland. The choice is stored in a small file that the
 * launcher reads (electron/display-mode.cjs) and applies at the next start. If the Wayland start ever fails, FaNotes
 * returns to X11 by itself and says so here.
 */
export function LinuxDisplaySettingsSection() {
  const api = window.fanotes
  const [state, setState] = useState<DisplayModeState | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')

  const load = useCallback(() => {
    if (!api?.getDisplayMode) return
    void api.getDisplayMode().then(setState).catch(() => setState(null))
  }, [api])
  useEffect(load, [load])

  if (!api?.getDisplayMode || !state?.supported || !state.waylandSession) return null

  const choose = (mode: DisplayModeChoice) => {
    if (!api.setDisplayMode) return
    setError('')
    void api.setDisplayMode(mode).then(setState).catch(() => setError('Die Auswahl konnte nicht gespeichert werden.'))
  }
  const hint = linuxDisplayHint(state)
  const copy = (kind: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(kind)
      window.setTimeout(() => setCopied(''), 1800)
    }).catch(() => undefined)
  }
  const options: Array<{ id: DisplayModeChoice; label: string }> = [
    { id: 'auto', label: 'Automatisch' },
    { id: 'wayland', label: 'Wayland' },
    { id: 'x11', label: 'X11' },
  ]
  const changed = state.mode !== 'auto' && state.mode !== state.active

  return (
    <div id="settings-linux-display" className="setting-card">
      <div className="setting-card-title"><MonitorSmartphone size={16} /><span>Anzeigesystem</span></div>
      <div className="setting-row">
        <div className="setting-copy">
          <span>Fenstersystem</span>
          <small>
            Wayland zeichnet bei jeder Skalierung scharf und arbeitet direkt mit deinem Desktop zusammen. X11 läuft über XWayland und ist der bewährte Weg für Stift und Touchpad. Automatisch wählt für dich. Die Änderung gilt ab dem nächsten Start.
          </small>
        </div>
        <div className="setting-control">
          <div className="segmented compact" role="radiogroup" aria-label="Fenstersystem">
            {options.map((option) => (
              <button
                type="button"
                key={option.id}
                role="radio"
                aria-checked={state.mode === option.id}
                className={state.mode === option.id ? 'active' : ''}
                onClick={() => choose(option.id)}
              >{option.label}</button>
            ))}
          </div>
        </div>
      </div>
      <div className="setting-row" data-display-active={state.active}>
        <div className="setting-copy">
          <small>
            {state.active === 'wayland' ? 'Jetzt aktiv: Wayland' : 'Jetzt aktiv: X11 (XWayland)'}
            {changed && <span> · {'die Auswahl gilt ab dem nächsten Start'}</span>}
          </small>
        </div>
      </div>
      {state.waylandFailed && (
        <div className="setting-callout" role="alert">
          <TriangleAlert size={15} /><span>Wayland ließ sich zuletzt nicht starten. FaNotes nutzt deshalb X11.</span>
          <button type="button" className="secondary-button" onClick={() => choose('wayland')}>Wayland erneut versuchen</button>
        </div>
      )}
      {hint.startCommandDecides && <div className="setting-callout" role="status"><TriangleAlert size={15} /><span>Der Startbefehl legt das Anzeigesystem fest (--ozone-platform), deshalb ändert die Auswahl hier nichts. Entferne die Option aus dem Startbefehl oder dem Desktop-Eintrag, wenn FaNotes hier entscheiden soll.</span></div>}
      {hint.penAutoNote && <div className="setting-row"><div className="setting-copy"><small>Ein Stift wurde erkannt: „Automatisch“ bleibt bei X11, bis du Wayland mit deinem Stift ausprobiert hast. Wayland kannst du oben jederzeit wählen; startet es nicht, kehrt FaNotes von selbst zu X11 zurück.</small></div></div>}
      {hint.zeroScalingHelp && (
        <div className="setting-code-hint">
          <span>Scharf unter X11: Hyprland skaliert das XWayland-Fenster hoch. Diese Zeile in deiner Hyprland-Konfiguration schaltet das ab, FaNotes übernimmt dann die Skalierung selbst.</span>
          {hint.zeroScalingLines.map((line) => (
            <div key={line.kind} className="setting-code-row">
              <code>{line.text}</code>
              <button type="button" className="icon-button" aria-label={line.label} title={line.label} onClick={() => copy(line.kind, line.text)}>
                {copied === line.kind ? <Check size={14} /> : <Copy size={14} />}
              </button>
            </div>
          ))}
        </div>
      )}
      {error && <div className="setting-callout" role="alert"><TriangleAlert size={15} /><span>{error}</span></div>}
    </div>
  )
}
