import { Globe } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import {
  accountProfilePort,
  claimUsername,
  createFetchProfilePort,
  createProfileOwnerId,
  isProfileOwnerId,
  enableProfileOverview,
  loadProfileNotes,
  profileHistoryReader,
  profileAppearanceFromSettings,
  ProfileRequestError,
  profilePath,
  resolveProfileOrigin,
  setProfileVisibility as profileVisibilityControl,
  type ProfilePort,
} from '../lib/sync/profile'
import { publicProfileNameFor, type AccountNameSource } from '../lib/username'
import type { AppSettings } from '../types'

/** The public-overview switch. The same function turns the published page off. */
export { profileVisibilityControl }

const readVaultNotes = async () => {
  const fanotes = typeof window !== 'undefined' ? window.fanotes : undefined
  if (!fanotes?.getTree || !fanotes.readNotePageStats) return []
  return loadProfileNotes(
    await fanotes.getTree(),
    (path) => fanotes.readNotePageStats!(path),
    profileHistoryReader(fanotes.listNoteHistory),
  )
}

export function ProfileSettingsCard({
  settings,
  onChange,
  port,
  origin,
  account,
  authHeaders,
  embedded = false,
}: {
  settings: AppSettings
  onChange?: (settings: AppSettings) => void
  port?: ProfilePort
  origin?: string
  /** The signed-in account. Its username is the public name; without one only an earlier claimed name is left. */
  account?: AccountNameSource
  authHeaders?: () => Record<string, string> | null
  /** On its own sub-page the page title names the card, so the card shows no title of its own. */
  embedded?: boolean
}) {
  const baseOrigin = origin ?? resolveProfileOrigin()
  const publicName = publicProfileNameFor(account, settings)
  const savedName = publicName?.name ?? ''
  const viaAccount = publicName?.viaAccount === true
  // The account's session proves the name on every write; a name claimed earlier proves itself with its device secret.
  const profilePort = useMemo(() => {
    const base = port ?? createFetchProfilePort()
    return viaAccount ? accountProfilePort(base, () => authHeaders?.() ?? null) : base
  }, [authHeaders, port, viaAccount])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const toggleGeneration = useRef(0)
  const publicOn = Boolean(settings.profilePublic && savedName)
  const accountName = account?.username?.trim() ?? ''

  const toggle = (enabled: boolean) => {
    if (enabled && !savedName) {
      setNotice({ kind: 'error', text: accountName ? 'Dieser Benutzername passt nicht zur öffentlichen Seite.' : 'Zuerst anmelden und einen Benutzernamen festlegen.' })
      return
    }
    const token = ++toggleGeneration.current
    const current = settingsRef.current
    const ownerId = isProfileOwnerId(current.profileOwnerId) ? current.profileOwnerId : createProfileOwnerId()
    setBusy(true)
    setNotice(null)
    void (async () => {
      try {
        if (!enabled) {
          await profileVisibilityControl({ enabled: false, username: savedName, ownerId, port: profilePort, origin: baseOrigin })
          if (toggleGeneration.current !== token) return
          onChange?.({ ...settingsRef.current, profileOwnerId: ownerId, profilePublic: false })
          setNotice({ kind: 'success', text: 'Die öffentliche Aktivitätsübersicht ist ausgeschaltet.' })
          return
        }
        // The public name is the account's username: claiming links the page to the account (any device of it may
        // publish). A name claimed earlier with this device's secret is already registered.
        if (viaAccount) {
          const claimed = await claimUsername({ username: savedName, ownerId, loadNotes: readVaultNotes, port: profilePort, origin: baseOrigin })
          if (toggleGeneration.current !== token) return
          onChange?.({ ...settingsRef.current, profileOwnerId: ownerId, profileUsername: claimed.username })
        }
        await enableProfileOverview({
          username: savedName,
          ownerId,
          loadNotes: readVaultNotes,
          appearance: profileAppearanceFromSettings(current),
          port: profilePort,
          origin: baseOrigin,
          stillEnabled: () => toggleGeneration.current === token,
          onPublic: () => {
            if (toggleGeneration.current !== token) return
            onChange?.({ ...settingsRef.current, profileOwnerId: ownerId, profileUsername: savedName, profilePublic: true })
            setNotice({ kind: 'success', text: 'Die öffentliche Aktivitätsübersicht ist eingeschaltet.' })
            setBusy(false)
          },
        })
      } catch (error) {
        if (toggleGeneration.current !== token) return
        const text = error instanceof ProfileRequestError && error.taken
          ? 'Dieser öffentliche Name ist schon vergeben.'
          : error instanceof ProfileRequestError && error.status === 401
            ? 'Bitte melde dich erneut an.'
            : 'Die Aktivitätsübersicht konnte nicht gespeichert werden.'
        setNotice({ kind: 'error', text })
      } finally {
        if (toggleGeneration.current === token) setBusy(false)
      }
    })()
  }

  return (
    <div id="settings-profile" className="setting-card">
      {!embedded && <div className="setting-card-title"><Globe size={16} /><span>Öffentliche Aktivitätsübersicht</span></div>}
      <div className="setting-row">
        <div className="setting-copy">
          <span>Die öffentliche Aktivitätsübersicht zeigen</span>
          <small>Beitritt, Notizanzahl, Zeit in FaNotes und aktive Tage, für alle sichtbar.</small>
        </div>
        <div className="setting-control">
          <button
            type="button"
            className={`toggle ${publicOn ? 'is-on' : ''}`}
            role="switch"
            aria-checked={publicOn}
            aria-label="Die öffentliche Aktivitätsübersicht zeigen"
            disabled={busy || !savedName}
            onClick={() => { void toggle(!settings.profilePublic) }}
          >
            <span />
          </button>
        </div>
      </div>
      <div className="setting-row">
        <div className="setting-copy">
          <span>Öffentliche Adresse</span>
          {!savedName && <small>{accountName
            ? 'Der Benutzername deines Kontos passt nicht zur öffentlichen Seite (Kleinbuchstaben, Ziffern, - und _, 3 bis 24 Zeichen).'
            : 'Die Adresse ist der Benutzername deines Kontos. Melde dich an und lege einen Benutzernamen fest.'}</small>}
        </div>
        {savedName && <div className="setting-control"><span className="sync-value selectable-text" data-i18n-ignore>{profilePath(savedName)}</span></div>}
      </div>
      {notice && <div className={`backup-notice is-${notice.kind}`} role="status"><span>{notice.text}</span></div>}
    </div>
  )
}
