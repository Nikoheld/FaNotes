import { Bot, CircleAlert, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { useModalFocus } from '../lib/useModalFocus'
import type { AppSettings } from '../types'
import { uiText } from '../i18n'
import { AiProviderSettings, useAiProvider } from './AiProviderSettings'

/**
 * AI provider and model. The actions themselves (rewrite, explain, flashcards, …) live where the text is:
 * the selection menu, the editor's context menu and the command palette (see AiActions.tsx).
 */
export function AiPanel({ settings, onSettingsChange, onClose }: {
  settings: AppSettings
  onSettingsChange: (settings: Partial<AppSettings>) => void
  onClose: () => void
}) {
  const dialogRef = useRef<HTMLElement>(null)
  useModalFocus(dialogRef)
  const [error, setError] = useState('')
  const ai = useAiProvider({ settings, onSettingsChange, running: false, onError: setError, onReset: () => setError('') })

  return (
    <div className="modal-backdrop lm-studio-backdrop" role="presentation" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose() }} onKeyDown={(event) => { if (event.key === 'Escape') onClose() }}>
      <section ref={dialogRef} className="lm-studio-panel ai-panel ai-panel-settings" role="dialog" aria-modal="true" aria-labelledby="ai-panel-title">
        <header className="lm-studio-header">
          <span className="lm-studio-mark"><Bot size={22} /></span>
          <div>
            <h2 id="ai-panel-title">{uiText('AI-Anbieter', 'AI provider')}</h2>
            <p>{uiText('Verbinde einen Anbieter und wähle ein Modell. Die AI-Aktionen findest du bei markiertem Text, im Kontextmenü und mit Strg+Umschalt+A.', 'Connect a provider and choose a model. AI actions appear when you select text, in the context menu and with Ctrl+Shift+A.')}</p>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={uiText('Schließen', 'Close')}><X size={18} /></button>
        </header>
        <div className="lm-studio-body">
          <aside className="lm-studio-config">
            <AiProviderSettings ctl={ai} />
            {error && <div className="lm-error" role="alert"><CircleAlert size={16} /><span>{error}</span></div>}
          </aside>
        </div>
      </section>
    </div>
  )
}

export default AiPanel
