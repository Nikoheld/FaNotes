import { LoaderCircle, TriangleAlert, UserRound } from 'lucide-react'
import { useState } from 'react'
import { DialogFrame } from './DialogFrame'
import { ProfileRequestError, normalizeUsername } from '../lib/sync/profile'
import type { PublicShareIdentity } from '../lib/collab/publicShareLive'

type Props = {
  purpose: 'owner' | 'join'
  initial: string
  /** Claims the name on the server (unique, no e-mail needed) and saves it in the settings. */
  onClaim: (name: string) => Promise<PublicShareIdentity>
  /** The claimed identity, or null when the person cancelled. */
  onDone: (identity: PublicShareIdentity | null) => void
}

/**
 * Asked once before editing a shared note together: the others see this name next to the cursor and in the
 * list of people. It is the FaNotes username of the profile (unique on the server, no account or e-mail).
 */
export function ShareUsernameDialog({ purpose, initial, onClaim, onDone }: Props) {
  const [draft, setDraft] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const valid = Boolean(normalizeUsername(draft))

  const submit = async () => {
    if (!valid || busy) return
    setBusy(true)
    setError('')
    try {
      onDone(await onClaim(draft))
    } catch (reason) {
      setBusy(false)
      setError(reason instanceof ProfileRequestError && reason.taken
        ? 'Dieser Benutzername ist schon vergeben.'
        : reason instanceof Error ? reason.message : 'Der Benutzername konnte nicht gespeichert werden.')
    }
  }

  return (
    <DialogFrame
      icon={<UserRound size={16} />}
      title="Benutzernamen festlegen"
      titleId="fanotes-share-username-title"
      onClose={() => onDone(null)}
      locked={busy}
      size="sm"
      className="share-username-dialog"
      footer={(
        <>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => onDone(null)}>Abbrechen</button>
          <button type="button" className="primary-button" disabled={!valid || busy} onClick={() => void submit()}>
            {busy ? <LoaderCircle className="spin" size={14} /> : null} Festlegen
          </button>
        </>
      )}
    >
      <form onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <p className="share-user-hint">
          {purpose === 'join'
            ? 'Um diese Notiz mitzubearbeiten, brauchst du einen FaNotes-Benutzernamen. Die anderen sehen ihn bei deinem Cursor.'
            : 'Damit andere live mitschreiben können, brauchst du einen FaNotes-Benutzernamen. Die anderen sehen ihn bei deinem Cursor.'}
        </p>
        <label className="share-user-field">
          <span>Benutzername</span>
          <input
            data-i18n-ignore
            autoFocus
            type="text"
            autoComplete="username"
            spellCheck={false}
            maxLength={24}
            value={draft}
            onChange={(event) => { setDraft(event.target.value); setError('') }}
          />
        </label>
        <p className="share-user-hint">3 bis 24 Zeichen: Kleinbuchstaben, Ziffern, - und _. Kein Konto und keine E-Mail nötig.</p>
        {error && <p className="share-user-error" role="alert"><TriangleAlert size={13} /> {error}</p>}
      </form>
    </DialogFrame>
  )
}
