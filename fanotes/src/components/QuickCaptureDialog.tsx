import { useId, useState } from 'react'
import { Inbox } from 'lucide-react'
import { DialogFrame } from './DialogFrame'
import { uiText } from '../i18n'
import './organise.css'

/** What was typed and neither added nor deleted: a dialog closed by Escape or a click beside it brings it back next time. */
let unsaved = ''

/** Ctrl+Shift+N: jot a thought down without leaving the current note; it lands as a to-do line in the Inbox note. */
export function QuickCaptureDialog({ onSave, onClose }: { onSave: (text: string) => Promise<boolean>; onClose: () => void }) {
  const titleId = useId()
  const [text, setText] = useState(unsaved)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (busy || !text.trim()) return
    setBusy(true)
    const ok = await onSave(text)
    if (ok) { unsaved = ''; onClose() }
    else setBusy(false)
  }
  return (
    <DialogFrame
      icon={<Inbox size={18} />}
      eyebrow={uiText('Schnellerfassung', 'Quick capture')}
      title={uiText('Gedanke in den Posteingang', 'Thought to the Inbox')}
      titleId={titleId}
      onClose={onClose}
      locked={busy}
      size="sm"
      className="quick-capture"
      footer={<>
        <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>{uiText('Abbrechen', 'Cancel')}</button>
        <button type="button" className="primary-button" onClick={() => void submit()} disabled={busy || !text.trim()}>{uiText('Hinzufügen', 'Add')}</button>
      </>}
    >
      <textarea
        className="quick-capture__text"
        // Not `autoFocus`: the dialog then would not know where the cursor was, and could not put it back.
        data-autofocus=""
        value={text}
        placeholder={uiText('Was fällt dir ein? Aufgabe, Idee, Frage …', 'What came to mind? Task, idea, question …')}
        aria-label={uiText('Notiz für den Posteingang', 'Note for the Inbox')}
        onChange={(event) => { unsaved = event.target.value; setText(event.target.value) }}
        onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void submit() } }}
      />
      <p className="quick-capture__hint">{uiText('Strg+Enter fügt hinzu. Die Notiz „Inbox“ wird bei Bedarf angelegt.', 'Ctrl+Enter adds it. The note "Inbox" is created when needed.')}</p>
    </DialogFrame>
  )
}
