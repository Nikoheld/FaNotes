import { RotateCcw } from 'lucide-react'
import { useEffect, useRef, type SyntheticEvent } from 'react'
import { createPortal } from 'react-dom'
import { FULL_RESET_KEEPS_TEXT, FULL_RESET_RESETS_TEXT } from '../lib/settingsReset'
import { useModalFocus } from '../lib/useModalFocus'

/**
 * "Verhalten zurücksetzen". It stands in <body>, not inside the settings' side column: there the column's own scrolling and
 * the keyboard trap of the settings held it. Escape closes this dialog only, and the focus goes back to what opened it.
 */
export function BehaviourResetDialog({ onClose, onReset }: { onClose: () => void; onReset: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useModalFocus(dialogRef)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  // React hands events of a portal to its parents too: a press here is not one on the settings behind it.
  const stop = (event: SyntheticEvent) => event.stopPropagation()
  return createPortal(
    <div className="settings-reset-dialog-backdrop" role="presentation" onMouseDown={stop} onClick={stop} onPointerDown={(event) => { event.stopPropagation(); if (event.target === event.currentTarget) onClose() }}>
      <div ref={dialogRef} className="settings-reset-dialog" role="alertdialog" aria-modal="true" aria-labelledby="settings-reset-title">
        <h3 id="settings-reset-title"><RotateCcw size={15} /> Verhalten auf Standard zurücksetzen?</h3>
        <p><b>Wird zurückgesetzt:</b> {FULL_RESET_RESETS_TEXT}</p>
        <p><b>Bleibt unverändert:</b> {FULL_RESET_KEEPS_TEXT}</p>
        <div className="settings-reset-dialog-actions">
          <button type="button" className="secondary-button" data-autofocus onClick={onClose}>Abbrechen</button>
          <button type="button" className="primary-button" onClick={onReset}>Zurücksetzen</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
