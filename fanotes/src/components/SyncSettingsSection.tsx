import { readableError } from '../lib/fileErrors'
import { ArrowLeftRight, Bell, Check, ChevronRight, Clock, CloudOff, Globe, KeyRound, Laptop, LoaderCircle, LogOut, Mail, RefreshCw, ScrollText, Share2, ShieldCheck, SlidersHorizontal, Smartphone, Trash2, TriangleAlert, UserPlus } from 'lucide-react'
import { DeletedCloudNotes } from './DeletedCloudNotes'
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { getUiDateLocale, getUiLocale, translateUiText, uiText, uiFormat } from '../i18n'
import type { SyncEngine, SyncPublicState } from '../lib/sync/engine'
import { shareAgeLabel } from '../lib/sync/shareUx'
import { failedLabel, formatHeldLabel, syncStatusLabel } from '../lib/sync/status'
import { isResting, userShares } from '../lib/sync/userShares'
import { shareRestText } from './shareRestText'
import { deviceUsernameOf, deviceUsernameProblem, publicProfileNameFor } from '../lib/username'
import { translateSyncLogText } from '../lib/sync/logText'
import type { ProfilePort } from '../lib/sync/profile'
import { schoolStore } from '../lib/schulnetz/schoolStore'
import { SYNC_PAGE_TITLES, type SyncPage } from '../lib/syncSettingsPages'
import type { AppSettings } from '../types'
import { ProfileSettingsCard } from './ProfileSettingsCard'
import { SchoolSettingsCard } from './SchoolSettingsCard'
import './syncSettings.css'

type Props = {
  engine: SyncEngine
  syncState: SyncPublicState
  settings: AppSettings
  update: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void
  platform?: string
  /** The page to show (see resolveSyncPage). The caller owns it: its header carries the title and the back button. */
  page?: SyncPage
  onPage?: (page: SyncPage) => void
  /** Opens Settings → Konflikte. */
  onOpenConflicts?: () => void
  /** Starts the conversion where the format is on, and shows how it goes; where it is off, the page with its switch. */
  onOpenFormat?: () => void
  /** Replaces all settings at once (the public overview writes several fields together). */
  onChange?: (settings: AppSettings) => void
  profilePort?: ProfilePort
  profileOrigin?: string
}

type Notice = { kind: 'success' | 'error'; text: string } | null

const formatBytes = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toLocaleString(getUiLocale(), { maximumFractionDigits: 2 })} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toLocaleString(getUiLocale(), { maximumFractionDigits: 1 })} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`

const formatWhen = (iso: string | null) => {
  if (!iso) return uiText('noch nie', 'never')
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return uiText('unbekannt', 'unknown')
  return date.toLocaleString(getUiDateLocale(), { dateStyle: 'medium', timeStyle: 'short' })
}

/** "Synchronisiert · vor 2 Min": the state in plain words and how old it is. Problems have their own line below it. */
const statusLine = (state: SyncPublicState) => {
  if (state.vaultSync === false) return translateUiText('Cloud-Sync ist aus – das Konto bleibt für Freigaben angemeldet.')
  const age = state.lastSyncAt ? shareAgeLabel(state.lastSyncAt) : ''
  const calm = state.status === 'idle' && state.failed.length === 0 && state.heldRemote === 0 && (state.formatHeld ?? 0) === 0
  if (calm) return age ? `${uiText('Synchronisiert', 'Synced')} · ${age}` : uiText('Noch nicht synchronisiert', 'Not synced yet')
  const label = state.status === 'idle' && (state.failed.length > 0 || (state.formatHeld ?? 0) > 0)
    ? translateUiText('Nicht alles synchronisiert')
    : translateUiText(syncStatusLabel({ ...state, formatHeld: 0 }))
  if (age && state.status === 'idle') return `${label} · ${age}`
  return age && state.status !== 'syncing' && state.status !== 'stopping' ? `${label} · ${uiFormat('zuletzt synchronisiert {p1}', 'last synced {p1}', { p1: age })}` : label
}

/** One sub-page. All of them stay mounted: leaving one keeps what was typed and lets a running request finish. */
function Page({ id, current, children }: { id: SyncPage; current: SyncPage; children: ReactNode }) {
  return (
    <div className="sync-page" data-page={id} hidden={id !== current} role="group" aria-label={id === 'overview' ? 'Konto & Sync' : SYNC_PAGE_TITLES[id]} tabIndex={-1}>
      {children}
    </div>
  )
}

function PageRow({ page, icon, value, onPage }: { page: Exclude<SyncPage, 'overview'>; icon: ReactNode; value?: ReactNode; onPage?: (page: SyncPage) => void }) {
  return (
    <button type="button" className="sync-page-row" data-sync-page={page} onClick={() => onPage?.(page)}>
      {icon}
      <span className="sync-page-row-label">{SYNC_PAGE_TITLES[page]}</span>
      {value !== undefined && <span className="sync-page-row-value">{value}</span>}
      <ChevronRight className="sync-page-row-chevron" size={16} aria-hidden="true" />
    </button>
  )
}

/** One problem: one line, one action. */
function Problem({ id, page, children, action, onAction, disabled }: { id?: string; page?: SyncPage; children: ReactNode; action: string; onAction?: () => void; disabled?: boolean }) {
  const textId = useId()
  return (
    <div id={id} className="sync-problem">
      <TriangleAlert size={15} aria-hidden="true" />
      <span id={textId}>{children}</span>
      <button type="button" className="secondary-button" data-sync-page={page} aria-describedby={textId} disabled={disabled} onClick={onAction}>{action}</button>
    </div>
  )
}

function ToggleRow({ label, help, on, onToggle }: { label: string; help?: string; on: boolean; onToggle: () => void }) {
  return (
    <div className="setting-row">
      <div className="setting-copy"><span>{label}</span>{help && <small>{help}</small>}</div>
      <div className="setting-control"><button type="button" className={`toggle ${on ? 'is-on' : ''}`} role="switch" aria-checked={on} aria-label={label} onClick={onToggle}><span /></button></div>
    </div>
  )
}

export function SyncSettingsSection({ engine, syncState, settings, update, platform, page = 'overview', onPage, onOpenConflicts, onOpenFormat, onChange, profilePort, profileOrigin }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const deviceName = deviceUsernameOf(settings)
  // The name this device already uses is offered first, for a new account and for claiming one on an account that has none.
  const [username, setUsername] = useState(deviceName)
  const [email, setEmail] = useState('')
  const [deviceKeyAccounts, setDeviceKeyAccounts] = useState<Array<{ accountId: string; username: string }>>([])
  const [claimName, setClaimName] = useState(deviceName)
  const [addEmail, setAddEmail] = useState('')
  const [addEmailPassword, setAddEmailPassword] = useState('')
  const sharesState = useSyncExternalStore(userShares.subscribe, userShares.getState, userShares.getState)
  const [password, setPassword] = useState('')
  const [passwordRepeat, setPasswordRepeat] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [currentPassword, setCurrentPassword] = useState('')
  const [nextPassword, setNextPassword] = useState('')
  const [nextPasswordRepeat, setNextPasswordRepeat] = useState('')
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deletePassword, setDeletePassword] = useState('')
  const [emailOpen, setEmailOpen] = useState(false)
  const { linked: schoolLinked } = useSyncExternalStore(schoolStore.subscribe, schoolStore.getState, schoolStore.getState)
  const [, setTick] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const shownPage = useRef<SyncPage>('overview')
  const shownSignedIn = useRef(Boolean(syncState.account))
  const signedIn = Boolean(syncState.account)
  useEffect(() => (page === 'shares' ? userShares.watch() : undefined), [page])
  const unavailable = syncState.status === 'unavailable'

  // A name claimed for the public page before accounts owned usernames becomes this device's own name.
  useEffect(() => {
    if (!settings.deviceUsername && deviceName) update('deviceUsername', deviceName)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (signedIn) return
    let cancelled = false
    void Promise.resolve(engine.deviceKeyAccounts?.() ?? []).then((accounts) => { if (!cancelled) setDeviceKeyAccounts(accounts) }).catch(() => undefined)
    return () => { cancelled = true }
  }, [engine, signedIn, syncState.status])

  useEffect(() => {
    if (!signedIn) return
    void engine.refreshAccount({ onlyIfChanged: true }).catch(() => undefined)
  }, [engine, signedIn, syncState.lastSyncAt])

  // "vor 2 Min" gets older while the page is open.
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  // Focus follows the page: into a sub-page when it opens, back to its row when it closes. A message belongs to the
  // page it appeared on, except the one a sign-in or sign-out leaves behind (that changes the page by itself).
  useEffect(() => {
    const previous = shownPage.current
    const sameAccount = shownSignedIn.current === signedIn
    shownPage.current = page
    shownSignedIn.current = signedIn
    if (previous === page) return
    if (sameAccount) setNotice(null)
    const root = rootRef.current
    root?.closest('.settings-scroll')?.scrollTo?.({ top: 0 })
    if (!root || document.activeElement?.closest('.settings-nav nav')) return
    const opener = page === 'overview' ? root.querySelector<HTMLElement>(`[data-page="overview"] [data-sync-page="${previous}"]`) : null
    const target = opener ?? root.querySelector<HTMLElement>(`[data-page="${page}"]`)
    target?.focus({ preventScroll: opener === null })
  }, [page, signedIn])

  /** The resting share whose "Hier weiterführen …" was pressed: asked once more before anything of this vault is shared. */
  const [continueShare, setContinueShare] = useState<string | null>(null)
  const run = async (label: string, task: () => Promise<void>, success?: string) => {
    setBusy(label)
    setNotice(null)
    try {
      await task()
      if (success) setNotice({ kind: 'success', text: success })
      return true
    } catch (error) {
      setNotice({ kind: 'error', text: readableError(error, 'Das hat nicht geklappt.') })
      return false
    } finally {
      setBusy(null)
    }
  }

  const submitAccount = () => {
    if (mode === 'register' && password && password !== passwordRepeat) {
      setNotice({ kind: 'error', text: 'Die beiden Passwörter stimmen nicht überein.' })
      return
    }
    void run(mode, async () => {
      if (mode === 'register') await engine.createAccount({ username, email, password })
      else await engine.login(username, password)
      setPassword('')
      setPasswordRepeat('')
    }, mode === 'register' ? 'Konto erstellt. Cloud-Sync ist aus, bis du ihn einschaltest.' : 'Angemeldet – die Notizen des Kontos werden geholt.')
  }

  const deviceKeyAccount = syncState.account?.credential === 'device-key'
  const canKeepDeviceKey = (engine.supportsDeviceKey?.() ?? false)
  const noPassword = mode === 'register' && !password && canKeepDeviceKey

  const toggleVaultSync = () => {
    const next = !settings.syncVaultEnabled
    update('syncVaultEnabled', next)
    // The setting reaches the engine through the app's settings reference; let that settle first.
    window.setTimeout(() => engine.vaultSyncChanged(), 0)
  }

  /** The notes of another account go into this one: the same switch as above, for someone who read what it means. */
  const adoptForeignVault = () => {
    update('syncVaultEnabled', true)
    window.setTimeout(() => engine.vaultSyncChanged(), 0)
    onPage?.('overview')
  }

  const submitPassword = () => {
    if (nextPassword !== nextPasswordRepeat) {
      setNotice({ kind: 'error', text: 'Die beiden neuen Passwörter stimmen nicht überein.' })
      return
    }
    void run('password', async () => {
      await engine.changePassword(deviceKeyAccount ? '' : currentPassword, nextPassword)
      setCurrentPassword('')
      setNextPassword('')
      setNextPasswordRepeat('')
    }, 'Passwort geändert. Alle anderen Geräte müssen sich neu anmelden.')
  }

  const info = syncState.info
  const usage = info?.usage
  const usagePercent = usage && usage.quotaBytes > 0 ? Math.min(100, Math.round((usage.bytes / usage.quotaBytes) * 100)) : 0
  const isWeb = platform === 'web' || platform === 'browser-preview'
  const account = syncState.account
  const failedCount = syncState.failed.length
  const formatHeld = syncState.formatHeld ?? 0
  const storageFull = (usage !== undefined && usage.quotaBytes > 0 && usage.bytes >= usage.quotaBytes) || syncState.failed.some((item) => item.reason.startsWith('Der Speicher des Kontos ist voll'))
  const foreignVault = syncState.foreignVault ?? null
  const hasProblems = Boolean(syncState.error) || storageFull || failedCount > 0 || syncState.openConflicts > 0 || foreignVault !== null || formatHeld > 0 || deviceKeyAccount || (account !== null && !account.username)
  const profileOn = Boolean(settings.profilePublic && publicProfileNameFor(account, settings)?.name)
  const onOff = (on: boolean) => on ? 'An' : 'Aus'

  const noticeLine = notice && <div className={`backup-notice is-${notice.kind}`} role="status">{notice.kind === 'success' ? <Check size={14} /> : <TriangleAlert size={14} />}<span>{notice.text}</span></div>
  const profileRow = <PageRow page="profile" icon={<Globe size={16} />} value={onOff(profileOn)} onPage={onPage} />
  const schoolRow = schoolLinked && <PageRow page="school" icon={<Bell size={16} />} value={onOff(settings.schoolNotify !== false)} onPage={onPage} />
  const logRow = syncState.log.length > 0 && <PageRow page="log" icon={<ScrollText size={16} />} value={syncState.log.length === 1 ? '1 Eintrag' : `${syncState.log.length} Einträge`} onPage={onPage} />

  return (
    <div ref={rootRef} className="sync-settings">
      {noticeLine}

      <Page id="overview" current={page}>
        {unavailable && <div className="setting-card"><div className="setting-row"><div className="setting-copy"><span><CloudOff size={14} /> Sync steht in dieser Umgebung nicht zur Verfügung.</span><small>Die Anwendung stellt keinen Dateizugriff für den Sync bereit.</small></div></div></div>}

        {!unavailable && !signedIn && syncState.error && <div className="backup-notice is-error" role="alert"><TriangleAlert size={14} /><span>{syncState.error}</span>{syncState.status === 'error' && <button type="button" className="secondary-button" data-sync-restore disabled={busy !== null} onClick={() => void run('restore', () => engine.restoreSession())}><RefreshCw size={14} /> Erneut versuchen</button>}</div>}

        {!unavailable && !signedIn && (
          <div id="settings-sync-account" className="setting-card sync-account-card">
            <div className="setting-card-title"><KeyRound size={16} /><span>Konto</span>
              <div className="sync-mode-switch" role="tablist">
                <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'is-active' : ''} onClick={() => { setMode('login'); setNotice(null) }}>Anmelden</button>
                <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'is-active' : ''} onClick={() => { setMode('register'); setNotice(null); if (!username.trim()) setUsername(deviceName) }}>Konto erstellen</button>
              </div>
            </div>
            <form className="sync-form" onSubmit={(event) => { event.preventDefault(); submitAccount() }}>
              <p className="sync-form-intro">Deine Notizen auf allen Geräten, Ende-zu-Ende verschlüsselt, und direkt mit anderen teilen.</p>
              <div className="sync-form-grid">
                <label><span>{mode === 'register' ? 'Benutzername' : 'Benutzername oder E-Mail-Adresse'}</span><input data-i18n-ignore type="text" autoComplete="username" spellCheck={false} required minLength={3} maxLength={mode === 'register' ? 32 : 254} value={username} placeholder={mode === 'register' ? uiText('z. B. anna.f', 'e.g. anna.f') : uiText('dein Benutzername', 'your username')} onChange={(event) => setUsername(event.target.value)} />{mode === 'register' && <small>Kann später nicht geändert werden.</small>}</label>
                <label><span>{mode === 'register' && canKeepDeviceKey ? 'Passwort (optional)' : 'Passwort'}</span><input data-i18n-ignore type="password" autoComplete={mode === 'register' ? 'new-password' : 'current-password'} required={!(mode === 'register' && canKeepDeviceKey)} minLength={mode === 'register' && password ? 10 : 1} value={password} placeholder={mode === 'register' ? uiText('Mindestens 10 Zeichen', 'At least 10 characters') : ''} onChange={(event) => { setPassword(event.target.value); if (!event.target.value) setPasswordRepeat('') }} />{mode === 'register' && password && <small>Kann nicht zurückgesetzt werden, wenn du es vergisst.</small>}</label>
                {mode === 'register' && password && <label><span>Passwort wiederholen</span><input data-i18n-ignore type="password" autoComplete="new-password" required value={passwordRepeat} onChange={(event) => setPasswordRepeat(event.target.value)} /></label>}
                {mode === 'register' && <label><span>E-Mail-Adresse (optional)</span><input data-i18n-ignore type="email" autoComplete="email" spellCheck={false} value={email} placeholder="du@example.com" onChange={(event) => setEmail(event.target.value)} /></label>}
                <label><span>Name dieses Geräts</span><input data-i18n-ignore type="text" maxLength={80} value={settings.syncDeviceName} placeholder={isWeb ? 'Browser' : uiText('z. B. Laptop', 'e.g. Laptop')} onChange={(event) => update('syncDeviceName', event.target.value)} /></label>
              </div>
              {noPassword && <div className="backup-notice is-error" role="alert"><TriangleAlert size={14} /><span>Ohne Passwort/E-Mail ist dein Konto weg, wenn du dieses Gerät verlierst. Du kannst beides später hinzufügen.</span></div>}
              <div className="sync-form-actions">
                <button type="submit" className="primary-button" disabled={busy !== null || !username.trim() || (!password && !(mode === 'register' && canKeepDeviceKey))}>
                  {busy === mode ? <LoaderCircle className="spin" size={15} /> : mode === 'register' ? <UserPlus size={15} /> : <KeyRound size={15} />}
                  {busy === mode ? 'Schlüssel wird berechnet …' : mode === 'register' ? 'Konto erstellen' : 'Anmelden'}
                </button>
                <small>{mode === 'register' ? 'Cloud-Sync ist zuerst aus: Nichts wird hochgeladen, bis du ihn einschaltest.' : 'Vorhandene Notizen bleiben erhalten, abweichende Fassungen werden als Konfliktkopie gesichert.'}</small>
              </div>
            </form>
            {mode === 'login' && deviceKeyAccounts.map((entry) => (
              <div key={entry.accountId} className="setting-row sync-known-account">
                <div className="setting-copy"><span data-i18n-ignore>{entry.username}</span><small>Konto ohne Passwort, der Schlüssel liegt auf diesem Gerät.</small></div>
                <div className="setting-control"><button type="button" className="secondary-button" disabled={busy !== null} onClick={() => void run('device-key', () => engine.loginWithDeviceKey(entry.accountId), 'Angemeldet.')}><KeyRound size={14} /> Mit Gerätschlüssel anmelden</button></div>
              </div>
            ))}
          </div>
        )}

        {!unavailable && !signedIn && (
          <div className="setting-card sync-page-list">
            <div className="setting-row">
              <div className="setting-copy"><span>Benutzername auf diesem Gerät</span><small>Für geteilte Notizen ohne Konto, nur auf diesem Gerät gespeichert.</small></div>
              <div className="setting-control"><input data-i18n-ignore type="text" autoComplete="off" spellCheck={false} maxLength={32} aria-label="Benutzername auf diesem Gerät" value={settings.deviceUsername} placeholder={uiText('z. B. anna.f', 'e.g. anna.f')} onChange={(event) => { update('deviceUsername', event.target.value); if (mode === 'register') setUsername(event.target.value) }} />{settings.deviceUsername.trim() !== '' && deviceUsernameProblem(settings.deviceUsername.trim()) && <small className="sync-field-problem">{deviceUsernameProblem(settings.deviceUsername.trim())}</small>}</div>
            </div>
            {profileRow}
            {schoolRow}
            {logRow}
          </div>
        )}

        {!unavailable && account && (
          <div id="settings-sync-account" className={`setting-card sync-status-card is-${syncState.status}`}>
            <div id="settings-sync-status" className="sync-status-hero">
              <span className="sync-status-icon">{syncState.status === 'syncing' || syncState.status === 'stopping' ? <LoaderCircle className="spin" size={20} /> : syncState.status === 'offline' ? <CloudOff size={20} /> : syncState.status === 'error' || (syncState.status === 'idle' && failedCount > 0) ? <TriangleAlert size={20} /> : syncState.status === 'paused' ? <Clock size={20} /> : <ShieldCheck size={20} />}</span>
              <div className="sync-status-copy">
                <strong className={`selectable-text${account.username ? ' sync-account-name' : ''}`} data-i18n-ignore>{account.username || account.email || uiText('Noch kein Benutzername', 'No username yet')}</strong>
                <p data-i18n-ignore title={syncState.lastSyncAt ? uiFormat('Zuletzt synchronisiert: {p1}', 'Last synced: {p1}', { p1: formatWhen(syncState.lastSyncAt) }) : undefined}>{statusLine(syncState)}</p>
                {usage && <p className="sync-usage"><span data-i18n-ignore>{(usage.files === 1 ? uiFormat('1 Datei · {p2} von {p3}', '1 file · {p2} of {p3}', { p2: formatBytes(usage.bytes), p3: formatBytes(usage.quotaBytes) }) : uiFormat('{p1} Dateien · {p2} von {p3}', '{p1} files · {p2} of {p3}', { p1: usage.files, p2: formatBytes(usage.bytes), p3: formatBytes(usage.quotaBytes) }))}</span><span className={`sync-usage-bar${usagePercent >= 95 ? ' is-full' : ''}`} aria-hidden><span style={{ width: `${usagePercent}%` }} /></span></p>}
              </div>
              <button type="button" className="primary-button" disabled={syncState.status === 'syncing' || syncState.status === 'stopping'} onClick={() => void run('sync', () => engine.syncNow('manual'))}><RefreshCw className={syncState.status === 'syncing' ? 'spin' : ''} size={15} /> Jetzt synchronisieren</button>
            </div>
            <ToggleRow label="Notizen in der Cloud synchronisieren" on={settings.syncVaultEnabled} onToggle={toggleVaultSync} help={foreignVault !== null ? 'Nur einschalten, wenn die Notizen auf diesem Gerät in dieses Konto gehören.' : 'Aus: nichts aus deinem Vault wird hochgeladen. Freigaben funktionieren trotzdem.'} />
          </div>
        )}

        {!unavailable && account && hasProblems && (
          <div className="setting-card sync-problems" role="status">
            {syncState.error && <Problem action="Erneut versuchen" disabled={busy !== null || syncState.status === 'syncing' || syncState.status === 'stopping'} onAction={() => void run('sync', () => engine.syncNow('manual'))}>{syncState.error}</Problem>}
            {foreignVault !== null && <Problem page="foreign" action="Details" onAction={() => onPage?.('foreign')}><span data-i18n-ignore>{foreignVault ? uiFormat('Die Notizen hier gehören zum Konto „{p1}“', 'The notes here belong to the account “{p1}”', { p1: foreignVault }) : uiText('Die Notizen hier gehören zu einem anderen Konto', 'The notes here belong to another account')}</span></Problem>}
            {(failedCount > 0 || storageFull) && <Problem page={failedCount > 0 ? 'failed' : 'options'} action="Ansehen" onAction={() => onPage?.(failedCount > 0 ? 'failed' : 'options')}>{storageFull && <>Speicher voll</>}{storageFull && failedCount > 0 && ' · '}{failedCount > 0 && <span data-i18n-ignore>{translateUiText(failedLabel(failedCount))}</span>}</Problem>}
            {syncState.openConflicts > 0 && <Problem id="settings-sync-conflicts" action="Vergleichen" onAction={onOpenConflicts}>{syncState.openConflicts === 1 ? 'Eine Datei hat zwei Fassungen' : `${syncState.openConflicts} Dateien haben zwei Fassungen`}</Problem>}
            {formatHeld > 0 && <Problem action={settings.experimentalFanoteFormat || window.fanotes?.fanoteFormatForced ? 'Umwandeln' : 'Ansehen'} onAction={onOpenFormat}><span data-i18n-ignore title={uiText('Notizen im neuen Format (.fanote) und das Löschen der alten Dateien, die sie ersetzen, warten, bis das Konto umgewandelt ist (Einstellungen → Experimentell) und die umgewandelte Notiz auf dem Server ist. Bis dahin bleiben sie auf diesem Gerät.', 'Notes in the new format (.fanote), and deleting the old files they replace, wait until the account is converted (Settings → Experimental) and the converted note is on the server. Until then they stay on this device.')}>{translateUiText(formatHeldLabel(formatHeld))}</span><small>Sie bleiben auf diesem Gerät, bis das Konto umgewandelt ist.</small></Problem>}
            {!account.username && <Problem page="security" action="Festlegen" onAction={() => onPage?.('security')}>Ohne Benutzernamen kann niemand direkt mit dir teilen</Problem>}
            {deviceKeyAccount && <Problem page="security" action="Passwort hinzufügen" onAction={() => onPage?.('security')}>Ohne Passwort verlierst du das Konto mit diesem Gerät</Problem>}
          </div>
        )}

        {!unavailable && account && (
          <div className="setting-card sync-page-list">
            <PageRow page="options" icon={<SlidersHorizontal size={16} />} value={settings.syncAutomatic ? 'Automatisch' : 'Nur manuell'} onPage={onPage} />
            <PageRow page="devices" icon={<Laptop size={16} />} value={info ? <span data-i18n-ignore>{info.devices.length}</span> : undefined} onPage={onPage} />
            <PageRow page="shares" icon={<Share2 size={16} />} value={sharesState.ready ? (sharesState.shares.length > 0 ? <span data-i18n-ignore>{sharesState.shares.length}</span> : 'Keine') : undefined} onPage={onPage} />
            {profileRow}
            {schoolRow}
            <PageRow page="security" icon={<KeyRound size={16} />} value={deviceKeyAccount ? 'Ohne Passwort' : 'Ende-zu-Ende verschlüsselt'} onPage={onPage} />
            {logRow}
          </div>
        )}
        {unavailable && (schoolRow || logRow) && <div className="setting-card sync-page-list">{schoolRow}{logRow}</div>}
      </Page>

      {!unavailable && account && (
        <>
          <Page id="options" current={page}>
            <div id="settings-sync-options" className="setting-card">
              <ToggleRow label="Automatisch synchronisieren" help="Aus: nur über „Jetzt synchronisieren“." on={settings.syncAutomatic} onToggle={() => update('syncAutomatic', !settings.syncAutomatic)} />
              <ToggleRow label="Anhänge synchronisieren" help="Aus: nur Notizen und PDFs, ohne Bilder und andere Dateien." on={settings.syncAttachments !== false} onToggle={() => update('syncAttachments', settings.syncAttachments === false)} />
              <ToggleRow label="Handschriftmodell synchronisieren" help="Deine persönlichen Schriftbeispiele aus GlyphenWerk." on={settings.syncHandwritingModel} onToggle={() => update('syncHandwritingModel', !settings.syncHandwritingModel)} />
              <ToggleRow label="Versionsverlauf synchronisieren" help="Die lokalen Sicherungen früherer Fassungen." on={settings.syncNoteHistory} onToggle={() => update('syncNoteHistory', !settings.syncNoteHistory)} />
            </div>
            <div className="setting-card">
              <div className="setting-row sync-folders-row">
                <div className="setting-copy"><span>Ordner nur auf diesem Gerät</span><small>Ein Ordner je Zeile, zum Beispiel Physik/Buch. Alles andere wird synchronisiert.</small></div>
                <div className="setting-control"><textarea spellCheck={false} value={settings.syncExcludedFolders} rows={4} aria-label="Ordner nur auf diesem Gerät" onChange={(event) => update('syncExcludedFolders', event.target.value)} /></div>
              </div>
            </div>
            {page === 'options' && <DeletedCloudNotes key={account.accountId} engine={engine} disabled={busy !== null} formatBytes={formatBytes} formatWhen={formatWhen} />}
          </Page>

          <Page id="devices" current={page}>
            <div className="setting-card">
              <div className="setting-row">
                <div className="setting-copy"><span>Name dieses Geräts</span><small>Erscheint in der Geräteliste und im Namen von Konfliktkopien.</small></div>
                <div className="setting-control"><input data-i18n-ignore type="text" maxLength={80} aria-label={uiText('Name dieses Geräts', 'Name of this device')} value={settings.syncDeviceName} placeholder={isWeb ? 'Browser' : uiText('z. B. Laptop', 'e.g. Laptop')} onChange={(event) => update('syncDeviceName', event.target.value)} /></div>
              </div>
            </div>
            <div id="settings-sync-devices" className="setting-card">
              {!info && <div className="setting-row"><div className="setting-copy"><small>Geräteliste wird geladen …</small></div></div>}
              {info?.devices.map((device) => (
                <div key={device.id} className="setting-row sync-device-row">
                  <div className="setting-copy">
                    <span data-i18n-ignore>{device.platform === 'web' || device.platform === 'browser-preview' ? <Globe size={14} /> : device.platform === 'android' ? <Smartphone size={14} /> : <Laptop size={14} />} {device.name}{device.current ? <em>{uiText(' · dieses Gerät', ' · this device')}</em> : null}</span>
                    <small>Zuletzt aktiv: {formatWhen(device.lastSeenAt)}</small>
                  </div>
                  <div className="setting-control">
                    {!device.current && <button type="button" className="secondary-button" disabled={busy !== null} onClick={() => void run(`device-${device.id}`, () => engine.removeDevice(device.id), `„${device.name}“ wurde abgemeldet.`)}><LogOut size={14} /> Abmelden</button>}
                  </div>
                </div>
              ))}
            </div>
          </Page>

          <Page id="shares" current={page}>
            <div id="settings-sync-shares" className="setting-card">
              {!sharesState.ready && (account.username
                ? <div className="setting-row"><div className="setting-copy"><span>Freigaben werden vorbereitet …</span><small>{sharesState.error ?? 'Einen Moment.'}</small></div></div>
                : <div className="setting-row"><div className="setting-copy"><span>Noch kein Benutzername</span><small>Lege einen Benutzernamen fest, um zu teilen und Freigaben zu erhalten.</small></div><div className="setting-control"><button type="button" className="secondary-button" onClick={() => onPage?.('security')}>Festlegen</button></div></div>)}
              {sharesState.ready && sharesState.shares.length === 0 && <div className="setting-row"><div className="setting-copy"><span>Noch keine Freigaben</span><small>Rechtsklick auf eine Notiz oder einen Ordner → „Mit FaNotes-Benutzer teilen …“. Empfangenes erscheint in der Seitenleiste unter „Mit mir geteilt“.</small></div></div>}
              {sharesState.shares.map((share) => (
                <div key={share.id} className="setting-row">
                  <div className="setting-copy">
                    <span data-i18n-ignore>{share.name || uiText('Geteilte Freigabe ohne Titel', 'Untitled share')} · {share.role === 'owner' ? uiFormat('an {p1}', 'to {p1}', { p1: share.peer }) : uiFormat('von {p1}', 'from {p1}', { p1: share.peer })}</span>
                    <small>{share.status === 'pending' ? 'Wartet auf Annahme' : share.status === 'declined' ? 'Hat die Freigabe abgelehnt' : share.status === 'left' ? 'Hat die Freigabe verlassen' : share.permission === 'edit' ? 'Darf bearbeiten' : 'Darf lesen'}{share.problem ? <> · <span>{share.problem}</span></> : ''}{share.held > 0 ? ` · ${share.held === 1 ? uiText('1 Datei heisst wie eine eigene Notiz von dir und wurde nicht übernommen.', '1 file has the name of one of your own notes and was not taken over.') : uiFormat('{p1} Dateien heissen wie eigene Notizen von dir und wurden nicht übernommen.', '{p1} files have the names of your own notes and were not taken over.', { p1: String(share.held) })}` : ''}</small>
                    {isResting(share) && <small>{shareRestText(share)}</small>}
                    {continueShare === share.id && <small role="alert" data-i18n-ignore="">{share.role === 'owner' ? uiFormat('Danach wird geteilt, was in diesem Vault hier liegt: „{p1}“. Wo beide Fassungen abweichen, bleibt deine als Konfliktkopie.', 'From then on, what is here in this vault is shared: “{p1}”. Where the two versions differ, yours is kept as a conflict copy.', { p1: share.unsent ?? share.sourcePath ?? share.name }) : 'Die Dateien der Freigabe liegen danach in diesem Vault.'}</small>}
                  </div>
                  <div className="setting-control">
                    {isResting(share) && (continueShare === share.id
                      ? <button type="button" className="secondary-button" disabled={busy !== null} onClick={() => void run(`vault-${share.id}`, () => userShares.continueHere(share.id), 'Die Freigabe geht in diesem Vault weiter.').then(() => setContinueShare(null))}>Ja, hier weiterführen</button>
                      : <button type="button" className="secondary-button" disabled={busy !== null} onClick={() => setContinueShare(share.id)}>Hier weiterführen …</button>)}
                    {share.role === 'owner' && share.status !== 'declined' && share.status !== 'left' && <button type="button" className="secondary-button" disabled={busy !== null} onClick={() => void run(`perm-${share.id}`, () => userShares.setPermission(share.id, share.permission === 'edit' ? 'read' : 'edit'))}>{share.permission === 'edit' ? 'Nur lesen' : 'Bearbeiten erlauben'}</button>}
                    {share.role === 'owner' && (share.status === 'declined' || share.status === 'left')
                      ? <button type="button" className="secondary-button" disabled={busy !== null} onClick={() => void run(`share-${share.id}`, () => userShares.remove(share.id).then(() => undefined), 'Eintrag entfernt.')}>Entfernen</button>
                      : <button type="button" className="secondary-button" disabled={busy !== null} onClick={() => void run(`share-${share.id}`, () => userShares.remove(share.id).then((rotated) => { if (!rotated) throw new Error('Die Freigabe wurde widerrufen, aber der Raumschlüssel konnte nicht erneuert werden. Wer entfernt wurde, könnte den alten Live-Schlüssel noch besitzen.') }), share.role === 'owner' ? 'Freigabe widerrufen. Der Zugriff ist sofort weg.' : 'Freigabe verlassen.')}>{share.role === 'owner' ? 'Widerrufen' : 'Verlassen'}</button>}
                  </div>
                </div>
              ))}
              {sharesState.blocked.map((name) => (
                <div key={`blocked-${name}`} className="setting-row">
                  <div className="setting-copy"><span data-i18n-ignore>{name}</span><small>Blockiert: Freigaben dieser Person kommen nicht bei dir an.</small></div>
                  <div className="setting-control"><button type="button" className="secondary-button" disabled={busy !== null} onClick={() => void run(`unblock-${name}`, () => userShares.unblock(name), 'Blockierung aufgehoben.')}>Entsperren</button></div>
                </div>
              ))}
            </div>
          </Page>

          <Page id="failed" current={page}>
            <div id="settings-sync-failed" className="setting-card">
              {failedCount > 0
                ? <>
                    <div className="setting-row">
                      <div className="setting-copy"><span data-i18n-ignore>{translateUiText(failedLabel(failedCount))}</span><small>Sie sind nur auf diesem Gerät. Der Sync versucht es bei jedem Durchlauf erneut.</small></div>
                      <div className="setting-control"><button type="button" className="secondary-button" disabled={busy !== null || syncState.status === 'syncing'} onClick={() => void run('retry', () => engine.retryFailed())}><RefreshCw className={syncState.status === 'syncing' ? 'spin' : ''} size={14} /> Erneut versuchen</button></div>
                    </div>
                    <ul className="sync-failed-list" data-i18n-ignore>
                      {syncState.failed.slice(0, 50).map((item) => (
                        <li key={item.path}><strong>{item.path}</strong><small>{translateUiText(item.reason)}</small></li>
                      ))}
                      {failedCount > 50 && <li><small>{uiFormat('… und {p1} weitere', '… and {p1} more', { p1: failedCount - 50 })}</small></li>}
                    </ul>
                  </>
                : <div className="setting-row"><div className="setting-copy"><span>Keine offenen Dateien</span></div></div>}
            </div>
          </Page>

          {foreignVault !== null && (
            <Page id="foreign" current={page}>
              <div id="settings-sync-foreign" className="setting-card sync-foreign-vault">
                <p className="sync-text" data-i18n-ignore>{foreignVault
                  ? uiFormat('Die Notizen auf diesem Gerät wurden zuletzt mit dem Konto „{p1}“ synchronisiert. Cloud-Sync bleibt aus, damit sie nicht in dieses Konto kopiert werden. Schalte ihn nur ein, wenn sie in dieses Konto gehören.', 'The notes on this device were last synced with the account “{p1}”. Cloud sync stays off so they are not copied into this account. Only turn it on if they belong to this account.', { p1: foreignVault })
                  : uiText('Die Notizen auf diesem Gerät wurden zuletzt mit einem anderen Konto synchronisiert. Cloud-Sync bleibt aus, damit sie nicht in dieses Konto kopiert werden. Schalte ihn nur ein, wenn sie in dieses Konto gehören.', 'The notes on this device were last synced with another account. Cloud sync stays off so they are not copied into this account. Only turn it on if they belong to this account.')}</p>
                <div className="sync-text-actions"><button type="button" className="secondary-button" onClick={adoptForeignVault}><ArrowLeftRight size={14} /> Mit diesem Konto synchronisieren</button></div>
              </div>
            </Page>
          )}

          <Page id="security" current={page}>
            <div id="settings-sync-security" className="setting-card">
              {account.username
                ? <div className="setting-row"><div className="setting-copy"><span>Benutzername</span><small>Auf allen Geräten gleich, nicht änderbar.{deviceName && deviceName !== account.username && <> Ohne Anmeldung gilt auf diesem Gerät: <span data-i18n-ignore>{deviceName}</span>.</>}</small></div><div className="setting-control"><span className="sync-value selectable-text" data-i18n-ignore>{account.username}</span></div></div>
                : <form className="sync-form" onSubmit={(event) => { event.preventDefault(); void run('claim', async () => { await engine.claimUsername(claimName); if (!deviceName) update('deviceUsername', claimName.trim()); setClaimName('') }, 'Benutzername gesetzt. Jetzt kannst du teilen und andere können mit dir teilen.') }}>
                    <label><span>{deviceName ? 'Benutzername für das Konto' : 'Benutzername wählen'}</span><input data-i18n-ignore type="text" autoComplete="off" spellCheck={false} required minLength={3} maxLength={32} value={claimName} placeholder={uiText('z. B. anna.f', 'e.g. anna.f')} onChange={(event) => setClaimName(event.target.value)} /></label>
                    <div className="sync-form-actions"><button type="submit" className="primary-button" disabled={busy !== null || !claimName.trim()}>{busy === 'claim' ? <LoaderCircle className="spin" size={15} /> : <UserPlus size={15} />} Benutzernamen festlegen</button><small>Kann später nicht geändert werden.</small></div>
                  </form>}
              <div className="setting-row">
                <div className="setting-copy"><span>E-Mail-Adresse</span><small>{account.email ? <span data-i18n-ignore className="selectable-text">{account.email}</span> : 'Optional, nur zur Wiederherstellung deines Zugangs.'}</small></div>
                <div className="setting-control"><button type="button" className="secondary-button" aria-expanded={emailOpen} aria-label={account.email ? 'E-Mail-Adresse ändern' : 'E-Mail-Adresse hinzufügen'} onClick={() => setEmailOpen((open) => !open)}><Mail size={14} /> {account.email ? 'Ändern' : 'Hinzufügen'}</button></div>
              </div>
              {emailOpen && (
                <form className="sync-form" onSubmit={(event) => { event.preventDefault(); void run('email', async () => { await engine.setEmail(addEmail, deviceKeyAccount ? undefined : addEmailPassword); setAddEmail(''); setAddEmailPassword(''); setEmailOpen(false) }, 'E-Mail-Adresse gespeichert.') }}>
                  <div className="sync-form-grid">
                    <label><span>Neue E-Mail-Adresse</span><input autoFocus data-i18n-ignore type="email" autoComplete="email" spellCheck={false} required value={addEmail} placeholder="du@example.com" onChange={(event) => setAddEmail(event.target.value)} /></label>
                    {!deviceKeyAccount && <label><span>Aktuelles Passwort</span><input data-i18n-ignore type="password" autoComplete="current-password" required value={addEmailPassword} onChange={(event) => setAddEmailPassword(event.target.value)} /></label>}
                  </div>
                  <div className="sync-form-actions"><button type="submit" className="secondary-button" disabled={busy !== null || !addEmail.trim() || (!deviceKeyAccount && !addEmailPassword)}>{busy === 'email' ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />} Speichern</button></div>
                </form>
              )}
            </div>

            <div id="settings-sync-password" className="setting-card">
              <div className="setting-card-title"><KeyRound size={16} /><span>{deviceKeyAccount ? 'Passwort hinzufügen' : 'Passwort ändern'}</span></div>
              <form className="sync-form" onSubmit={(event) => { event.preventDefault(); submitPassword() }}>
                {deviceKeyAccount && <div className="backup-notice is-error"><TriangleAlert size={14} /><span>Ohne Passwort/E-Mail ist dein Konto weg, wenn du dieses Gerät verlierst. Mit einem Passwort meldest du dich auch auf anderen Geräten an.</span></div>}
                <div className="sync-form-grid is-password">
                  {!deviceKeyAccount && <label><span>Aktuelles Passwort</span><input data-i18n-ignore type="password" autoComplete="current-password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} /></label>}
                  <label><span>Neues Passwort</span><input data-i18n-ignore type="password" autoComplete="new-password" required minLength={10} value={nextPassword} placeholder={uiText('Mindestens 10 Zeichen', 'At least 10 characters')} onChange={(event) => setNextPassword(event.target.value)} /></label>
                  <label><span>Neues Passwort wiederholen</span><input data-i18n-ignore type="password" autoComplete="new-password" required value={nextPasswordRepeat} onChange={(event) => setNextPasswordRepeat(event.target.value)} /></label>
                </div>
                <div className="sync-form-actions">
                  <button type="submit" className="secondary-button" disabled={busy !== null || (!deviceKeyAccount && !currentPassword) || !nextPassword}>{busy === 'password' ? <LoaderCircle className="spin" size={15} /> : <KeyRound size={15} />} {deviceKeyAccount ? 'Passwort hinzufügen' : 'Passwort ändern'}</button>
                  <small>{deviceKeyAccount ? 'Ein vergessenes Passwort kann nicht zurückgesetzt werden.' : 'Andere Geräte müssen sich danach neu anmelden.'}</small>
                </div>
              </form>
            </div>

            <div className="setting-card">
              <div id="settings-sync-overview" className="setting-row">
                <div className="setting-copy"><span>Ende-zu-Ende verschlüsselt</span><small>Jede Datei wird auf diesem Gerät verschlüsselt. Der Server speichert nur Chiffrate und zufällige IDs, weder Inhalte noch Dateinamen sind lesbar. Ein vergessenes Passwort kann deshalb nicht zurückgesetzt werden.</small></div>
              </div>
              <div id="settings-sync-logout" className="setting-row">
                <div className="setting-copy"><span>Auf diesem Gerät abmelden</span><small>Die Notizen bleiben auf diesem Gerät.</small></div>
                <div className="setting-control"><button type="button" className="secondary-button" disabled={busy !== null} onClick={() => void run('logout', () => engine.logout(), 'Abgemeldet. Die Notizen bleiben auf diesem Gerät.')}><LogOut size={14} /> Abmelden</button></div>
              </div>
            </div>

            <div id="settings-sync-delete" className={`setting-card sync-delete-card${deleteOpen ? ' is-open' : ''}`}>
              <div className="setting-row">
                <div className="setting-copy"><span>Konto und alle Daten auf dem Server löschen</span><small>Die Notizen auf deinen Geräten bleiben erhalten. Andere Geräte werden abgemeldet.</small></div>
                <div className="setting-control">
                  {!deleteOpen
                    ? <button type="button" className="backup-delete-button" disabled={busy !== null} onClick={() => setDeleteOpen(true)}><Trash2 size={14} /> Konto löschen</button>
                    : <form className="backup-inline-confirm is-danger" role="alert" onSubmit={(event) => { event.preventDefault(); void run('delete', () => engine.deleteAccount(deviceKeyAccount ? '' : deletePassword), 'Konto und Serverdaten wurden gelöscht.').then((ok) => { if (ok) { setDeleteOpen(false); setDeletePassword('') } }) }}>
                      <span>{deviceKeyAccount ? 'Das Konto und seine Cloud-Daten sind danach unwiderruflich weg.' : 'Zur Bestätigung dein Passwort:'}</span>
                      {!deviceKeyAccount && <input data-i18n-ignore type="password" autoComplete="current-password" required value={deletePassword} onChange={(event) => setDeletePassword(event.target.value)} />}
                      <button type="button" className="secondary-button" onClick={() => { setDeleteOpen(false); setDeletePassword('') }}>Abbrechen</button>
                      <button type="submit" className="danger-button" disabled={busy !== null || (!deviceKeyAccount && !deletePassword)}>Endgültig löschen</button>
                    </form>}
                </div>
              </div>
            </div>
          </Page>
        </>
      )}

      {!unavailable && (
        <Page id="profile" current={page}>
          <ProfileSettingsCard key={account?.accountId ?? 'signed-out'} embedded settings={settings} onChange={onChange} port={profilePort} origin={profileOrigin} account={account} authHeaders={() => engine.authHeaders()} />
        </Page>
      )}
      {schoolLinked && <Page id="school" current={page}><SchoolSettingsCard settings={settings} onChange={update} /></Page>}
      {syncState.log.length > 0 && (
        <Page id="log" current={page}>
          <div id="settings-sync-log" className="setting-card">
            <ul className="sync-log">{syncState.log.slice().reverse().slice(0, 40).map((entry) => <li key={`${entry.at}-${entry.text}`} className={`is-${entry.level}`}><time>{formatWhen(entry.at)}</time><span data-i18n-ignore>{translateSyncLogText(entry.text)}</span></li>)}</ul>
          </div>
        </Page>
      )}
    </div>
  )
}
