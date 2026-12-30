import { PdfShareHint } from './PdfShareHint'
import { readableError } from '../lib/fileErrors'
import { DialogFrame } from './DialogFrame'
import { Eye, LoaderCircle, Pencil, Share2, TriangleAlert } from 'lucide-react'
import { uiText, uiFormat } from '../i18n'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { usernameProblem } from '../lib/sync/crypto'
import { shareLookupName } from '../lib/username'
import type { SharePermission } from '../lib/sync/api'
import { isResting, userShares } from '../lib/sync/userShares'
import { findPickedShare, SHARE_CHANGED_MESSAGE, type SharePick } from '../lib/sync/shareSource'
import { shareRestText } from './shareRestText'

export type ShareWithUserTarget = { path: string; kind: 'note' | 'folder'; name: string; /** Which one it is, looked at when the dialog was opened; null when it was not there any more. */ pick: Promise<SharePick | null> }

type Props = {
  target: ShareWithUserTarget
  signedIn: boolean
  onClose: () => void
  /** Where the shared note is now: it can have been converted, renamed or moved while the dialog was open. */
  onFound: (pick: SharePick) => void
  onOpenAccountSettings: () => void
  /** Signed in without a username: chooses one right here (the account gets it, nothing else changes). */
  onClaimUsername?: (name: string) => Promise<void>
  toast: (message: string, kind?: 'info' | 'error' | 'success') => void
}

type Found = { username: string; fingerprint: string }

/**
 * Share a note or folder with a FaNotes username. The name is looked up only as an exact, complete match, so the
 * dialog cannot be used to browse accounts: there is no suggestion list and no partial search.
 */
export function ShareWithUserDialog({ target, signedIn, onClose, onFound, onOpenAccountSettings, onClaimUsername, toast }: Props) {
  const state = useSyncExternalStore(userShares.subscribe, userShares.getState, userShares.getState)
  const [name, setName] = useState('')
  const [permission, setPermission] = useState<SharePermission>('read')
  const [found, setFound] = useState<Found | null>(null)
  const [lookupState, setLookupState] = useState<'idle' | 'busy' | 'missing' | 'nokey' | 'limited' | 'failed'>('idle')
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [claimName, setClaimName] = useState('')
  const [claiming, setClaiming] = useState(false)
  // Harmless variants of a username (an "@", spaces, capitals, a pasted profile link) find the person as well.
  const lookupInput = shareLookupName(name)
  const nameProblem = lookupInput.email
    ? uiText('Das ist eine E-Mail-Adresse. Gib den FaNotes-Benutzernamen der Person ein.', 'That is an e-mail address. Enter the person’s FaNotes username.')
    : usernameProblem(lookupInput.name)

  useEffect(() => {
    setFound(null)
    setError(null)
    const trimmed = lookupInput.name
    if (!trimmed || nameProblem) { setLookupState('idle'); return }
    setLookupState('busy')
    let cancelled = false
    // A short pause so typing does not fire one request per key.
    const timer = window.setTimeout(() => {
      userShares.lookup(trimmed).then((result) => {
        if (cancelled) return
        setFound({ username: result.username, fingerprint: result.fingerprint })
        setLookupState('idle')
      }).catch((reason: unknown) => {
        if (cancelled) return
        const status = (reason as { status?: number } | null)?.status
        // The server's code for "this name exists, the person has not set up sharing yet" (the status stays 404 for older apps).
        const code = (reason as { body?: { code?: unknown } | null } | null)?.body?.code
        setLookupState(status === 429 ? 'limited' : code === 'no-sharing-key' ? 'nokey' : status === 404 ? 'missing' : 'failed')
      })
    }, 500)
    return () => { cancelled = true; window.clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookupInput.name, nameProblem, attempt])

  const existing = state.shares.filter((share) => share.role === 'owner' && share.sourcePath === target.path && share.vault !== 'other')

  // While the dialog is open, the answers of the other people show up by themselves.
  useEffect(() => userShares.watch(), [])

  const shareWith = async (username: string, withPermission: SharePermission, replaces?: string) => {
    setBusy(true)
    setError(null)
    try {
      const picked = await target.pick
      const now = picked && await findPickedShare(picked, () => window.fanotes.getTree())
      if (!now) throw new Error(SHARE_CHANGED_MESSAGE)
      onFound(now)
      await userShares.share({ path: now.path, kind: target.kind, username, permission: withPermission, replaces, archivePath: now.archive, chosen: now.chosen })
      toast(`„${target.name}“ wurde mit ${username} geteilt.`, 'success')
      return true
    } catch (reason) {
      setError(readableError(reason, 'Das Teilen hat nicht geklappt.'))
      return false
    } finally {
      setBusy(false)
    }
  }

  const submit = async () => {
    if (!found || !await shareWith(found.username, permission)) return
    setName('')
    setFound(null)
  }

  const claim = async () => {
    if (!onClaimUsername) return
    setClaiming(true)
    setError(null)
    try {
      await onClaimUsername(claimName)
      setClaimName('')
    } catch (reason) {
      setError(readableError(reason, uiText('Der Benutzername konnte nicht festgelegt werden.', 'The username could not be set.')))
    } finally {
      setClaiming(false)
    }
  }

  const ready = signedIn && state.ready
  return (
    <DialogFrame
      icon={<Share2 size={18} />}
      eyebrow="Teilen"
      title={uiFormat('„{p1}“ mit einem Benutzer teilen', 'Share “{p1}” with a user', { p1: target.name })}
      dynamicTitle
      titleId="fanotes-share-user-title"
      className="share-user-dialog"
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="secondary-button" onClick={onClose}>Schließen</button>
          {ready && <button type="button" className="primary-button" disabled={busy || !found} onClick={() => void submit()}>{busy ? <LoaderCircle className="spin" size={14} /> : <Share2 size={14} />} Teilen</button>}
        </>
      )}
    >
          {!ready && (!signedIn || !onClaimUsername) && (
            <p className="share-user-hint">
              {!signedIn ? 'Dafür brauchst du ein FaNotes-Konto. Es geht ohne E-Mail und ohne Passwort.' : 'Dafür braucht dein Konto einen Benutzernamen.'}{' '}
              <button type="button" className="settings-link-button" onClick={onOpenAccountSettings}>Zu den Konto-Einstellungen</button>
            </p>
          )}
          {!ready && signedIn && onClaimUsername && (
            <form className="share-user-claim" onSubmit={(event) => { event.preventDefault(); void claim() }}>
              <p className="share-user-hint">Damit du teilen kannst und andere dir etwas teilen können, braucht dein Konto einen Benutzernamen. Er kann später nicht geändert werden.</p>
              <label className="share-user-field">
                <span>Benutzername wählen</span>
                <input data-i18n-ignore autoFocus data-autofocus="" type="text" autoComplete="off" spellCheck={false} maxLength={32} value={claimName} placeholder={uiText('z. B. anna.f', 'e.g. anna.f')} onChange={(event) => setClaimName(event.target.value)} />
              </label>
              {claimName.trim() !== '' && usernameProblem(claimName.trim()) && <p className="share-user-status" data-i18n-ignore>{usernameProblem(claimName.trim())}</p>}
              <button type="submit" className="primary-button" disabled={claiming || !claimName.trim() || Boolean(usernameProblem(claimName.trim()))}>{claiming ? <LoaderCircle className="spin" size={14} /> : null} Benutzernamen festlegen</button>
              {error && <p className="share-user-error" role="alert"><TriangleAlert size={13} /> {error}</p>}
            </form>
          )}
          {ready && (
            <>
              <label className="share-user-field">
                <span>FaNotes-Benutzername</span>
                <input data-i18n-ignore autoFocus data-autofocus="" type="text" autoComplete="off" spellCheck={false} maxLength={120} value={name} placeholder={uiText('genauer Benutzername', 'exact username')} onChange={(event) => setName(event.target.value)} />
              </label>
              <p className="share-user-status" role="status" aria-live="polite">
                {lookupState === 'busy' && <><LoaderCircle className="spin" size={13} /> Sucht …</>}
                {found && <span data-i18n-ignore>{uiText('Gefunden: ', 'Found: ')}<strong>{found.username}</strong>{uiText(' · Schlüssel ', ' · key ')}{found.fingerprint}</span>}
                {lookupState === 'missing' && !found && 'Kein Konto mit genau diesem Benutzernamen. Prüfe die Schreibweise. Wenn die Person noch keinen Benutzernamen hat, muss sie ihn in den Einstellungen unter „Konto & Sync“ → „Konto & Sicherheit“ festlegen.'}
                {lookupState === 'nokey' && !found && 'Diesen Benutzernamen gibt es, aber Teilen ist dort noch nicht eingerichtet. Die Person muss FaNotes einmal auf einem Computer öffnen und mit eingeschaltetem Sync angemeldet sein. Danach kannst du ihr etwas teilen.'}
                {lookupState === 'failed' && <>Die Suche hat nicht geklappt. Prüfe die Internetverbindung. <button type="button" className="settings-link-button" onClick={() => setAttempt((count) => count + 1)}>Erneut versuchen</button></>}
                {lookupState === 'limited' && 'Zu viele Suchen. Bitte später erneut versuchen.'}
                {lookupState === 'idle' && !found && name.trim() && nameProblem}
              </p>
              <fieldset className="share-user-permission">
                <legend>Berechtigung für die Person</legend>
                <label><input type="radio" name="share-permission" checked={permission === 'read'} onChange={() => setPermission('read')} /><Eye size={14} /> Nur lesen</label>
                <label><input type="radio" name="share-permission" checked={permission === 'edit'} onChange={() => setPermission('edit')} /><Pencil size={14} /> Bearbeiten</label>
              </fieldset>
              <p className="share-user-hint">Ende-zu-Ende verschlüsselt: Nur du und diese Person können es lesen. Beim ersten Mal muss sie die Freigabe annehmen. Widerrufen wirkt sofort.<PdfShareHint path={target.kind === 'note' ? target.path : ''} /></p>
              {error && <p className="share-user-error" role="alert"><TriangleAlert size={13} /> {error}</p>}
              {existing.length > 0 && (
                <ul className="share-user-list">
                  {existing.map((share) => (
                    <li key={share.id}>
                      <span data-i18n-ignore>{share.peer}</span>
                      <small>{share.status === 'pending' ? 'wartet auf Annahme' : share.status === 'declined' ? 'hat die Freigabe abgelehnt' : share.status === 'left' ? 'hat die Freigabe verlassen' : share.permission === 'edit' ? 'darf bearbeiten' : 'darf lesen'}</small>
                      {(share.problem || isResting(share)) && <small className="share-user-list__problem" role="status">{share.problem ?? shareRestText(share)}</small>}
                      {share.status === 'declined' || share.status === 'left'
                        ? (
                          <>
                            <button type="button" className="secondary-button" disabled={busy} onClick={() => void shareWith(share.peer, share.permission, share.id)}>Erneut teilen</button>
                            <button type="button" className="secondary-button" disabled={busy} onClick={() => void userShares.remove(share.id).catch((reason: unknown) => setError(readableError(reason, 'Das hat nicht geklappt.')))}>Entfernen</button>
                          </>
                        )
                        : <button type="button" className="secondary-button" onClick={() => void userShares.remove(share.id).then((rotated) => { if (rotated) toast(uiFormat('Die Freigabe an {p1} wurde widerrufen.', 'The share with {p1} was revoked.', { p1: share.peer }), 'info'); else setError('Die Freigabe wurde widerrufen, aber der Raumschlüssel konnte nicht erneuert werden. Wer entfernt wurde, könnte den alten Live-Schlüssel noch besitzen.') }).catch((reason: unknown) => setError(readableError(reason, 'Widerrufen hat nicht geklappt.')))}>Widerrufen</button>}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
    </DialogFrame>
  )
}
