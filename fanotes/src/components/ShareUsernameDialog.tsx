import { readableError } from '../lib/fileErrors'
import { LoaderCircle, TriangleAlert, UserRound } from 'lucide-react'
import { useState } from 'react'
import { DialogFrame } from './DialogFrame'
import { deviceUsernameProblem } from '../lib/username'
import type { PublicShareIdentity } from '../lib/collab/publicShareLive'

type Props = {
  purpose: 'owner' | 'join'
  initial: string
  /** Signed in to a FaNotes account: the name is claimed on the account (unique, the same on every device). */
  signedIn: boolean
  /** Signed out: saves the name on this device only. Signed in: claims it on the account. */
  onClaim: (name: string) => Promise<PublicShareIdentity>
  /** The claimed identity, or null when the person cancelled. */
  onDone: (identity: PublicShareIdentity | null) => void
}

/**
 * Asked once before editing a shared note together: the others see this name next to the cursor and in the
 * list of people. Without an account it is this device's name (local only, shown as unverified); signed in it
 * becomes the account's username.
 */
export function ShareUsernameDialog({ purpose, initial, signedIn, onClaim, onDone }: Props) {
  const [draft, setDraft] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const problem = deviceUsernameProblem(draft)
  const valid = !problem
  const [touched, setTouched] = useState(false)
  // Says why the name does not work as soon as that is clear: right away for forbidden characters, after leaving the field for a short name.
  const shownProblem = draft.trim() && problem && (touched || draft.trim().length >= 3) ? problem : ''

  const submit = async () => {
    if (!valid || busy) return
    setBusy(true)
    setError('')
    try {
      onDone(await onClaim(draft))
    } catch (reason) {
      setBusy(false)
      setError(readableError(reason, 'Der Benutzername konnte nicht gespeichert werden.'))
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
            ? 'Um diese Notiz mitzubearbeiten, brauchst du einen Benutzernamen. Die anderen sehen ihn bei deinem Cursor.'
            : 'Damit andere live mitschreiben können, brauchst du einen Benutzernamen. Die anderen sehen ihn bei deinem Cursor.'}
        </p>
        <label className="share-user-field">
          <span>Benutzername</span>
          <input
            data-i18n-ignore
            autoFocus
            data-autofocus=""
            type="text"
            autoComplete="username"
            spellCheck={false}
            maxLength={32}
            value={draft}
            aria-invalid={shownProblem ? true : undefined}
            aria-describedby={shownProblem ? 'fanotes-share-username-problem' : undefined}
            onBlur={() => { if (draft.trim()) setTouched(true) }}
            onChange={(event) => { setDraft(event.target.value); setError('') }}
          />
          {shownProblem && <span id="fanotes-share-username-problem" className="share-user-problem" role="status">{shownProblem}</span>}
        </label>
        <p className="share-user-hint">{signedIn
          ? 'Der Name gehört ab jetzt zu deinem Konto, ist auf allen deinen Geräten gleich und kann nicht geändert werden. 3 bis 32 Zeichen: Buchstaben, Ziffern, Punkt, Unterstrich und Bindestrich.'
          : 'Der Name bleibt nur auf diesem Gerät und gilt als nicht überprüft. Mit einem FaNotes-Konto gehört er dir auf allen Geräten. 3 bis 32 Zeichen: Buchstaben, Ziffern, Punkt, Unterstrich und Bindestrich.'}</p>
        {error && <p className="share-user-error" role="alert"><TriangleAlert size={13} /> {error}</p>}
      </form>
    </DialogFrame>
  )
}
