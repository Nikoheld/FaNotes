// The vault as the page sees it: whether the signed-in account's vault is open, the student's own
// data read from it, and the changes the forms make. Mounted inside KantiProvider.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { deriveFromPassword, type SyncKdf } from '@sync/crypto'
import { useReloadHold } from '../lib/update'
import { useKanti } from '../state'
import { MemoryBackend, type VaultBackend } from './backend'
import { VaultClient, VaultError, createSyncApi } from './client'
import { pickKeyStore, type KeyStore } from './keystore'
import { ManagedArchiveError } from './managedArchive'
import { guardWrites } from './writeGuard'
import { emptyOwn, loadOwn, type OwnData } from './own'
import { isSlot, slotsInVault } from './files'
import { demoVaultFiles } from './demo'
import { createOwnActions, type OwnActions } from './actions'
import { schoolFolder } from './listOwner'

/**
 * off: demo or signed out; pair: signed in by a pairing code (no password, so no vault);
 * starting: looking for stored access or reading the own data for the first time; locked: the account is signed in
 * but the vault needs the password; ready: open; unavailable: the own data could not be loaded (yet);
 * refused: the server does not let this page sync the account's files (the new note format);
 * converting: another device is moving the files to or from that format right now.
 */
export type VaultMode = 'off' | 'pair' | 'starting' | 'locked' | 'ready' | 'unavailable' | 'refused' | 'converting'

/** Why the own data is not there or not current. */
export type VaultProblem = '' | 'failed' | 'refused' | 'converting'

/**
 * The mode of a signed-in account whose vault access exists. A refusal or a conversion that arrives while a form is
 * open (`held`) waits until the form is closed, so nothing typed is lost.
 */
export const openMode = ({ problem, loaded, held }: { problem: VaultProblem; loaded: boolean; held: boolean }): VaultMode => {
  if ((problem === 'refused' || problem === 'converting') && !(held && loaded)) return problem
  if (loaded) return 'ready'
  return problem ? 'unavailable' : 'starting'
}

export interface Vault {
  mode: VaultMode
  own: OwnData
  /** The own data was read at least once. */
  loaded: boolean
  error: string
  /** The access survives a page reload (IndexedDB works). */
  persistent: boolean
  /** The vault is the demo's in-memory one. */
  backendDemo: boolean
  /** The vault slot of the shown connection ('' = the first one), or null when none is chosen. */
  slot: string | null
  slots: string[]
  setSlot: (slot: string | null) => void
  backend: VaultBackend | null
  actions: OwnActions
  /** Called by the sign-in form with what it derived; never throws. */
  open: (input: { email: string; authKey: string; wrappingKey: CryptoKey }) => Promise<void>
  /** The "Entsperren" form: derives the keys from the password again. Throws on a wrong password. */
  unlock: (email: string, password: string) => Promise<void>
  reload: () => Promise<void>
  /** A change was written, also by a page that writes itself (a note, an upload). */
  saved: () => void
  /** State and conversion run of the account at the last load (see format.ts): what was listed under another is old. */
  stamp: string
  /** Keeps what is on screen while something is typed (see openMode); returns the release. */
  hold: () => () => void
  /** Error text of a failed change (it was not saved). */
  lastWriteError: string
  clearWriteError: () => void
}

const noActions = createOwnActions(() => null, () => {}, () => emptyOwn())

const OFF: Vault = {
  mode: 'off', own: emptyOwn(), loaded: false, error: '', persistent: false, backendDemo: false, slot: null, slots: [], setSlot: () => {}, backend: null, actions: noActions,
  open: async () => {}, unlock: async () => {}, reload: async () => {}, saved: () => {}, stamp: '', hold: () => () => {}, lastWriteError: '', clearWriteError: () => {},
}

/** Exported so tests can render the views in any state. */
export const VaultContext = createContext<Vault>(OFF)
export const useVault = () => useContext(VaultContext)

/** While `active`, a form is open: see openMode. */
export const useVaultHold = (active: boolean) => {
  const { hold } = useVault()
  useEffect(() => (active ? hold() : undefined), [active, hold])
  useReloadHold(active)
}

const SLOT_KEY = 'kanti-web:vault-slots'
const readSlots = (): Record<string, string> => {
  try { return JSON.parse(window.localStorage.getItem(SLOT_KEY) || '{}') as Record<string, string> } catch { return {} }
}
const saveSlots = (value: Record<string, string>) => { try { window.localStorage.setItem(SLOT_KEY, JSON.stringify(value)) } catch { /* kept for this page load only */ } }
const EMAIL_KEY = 'kanti-web:vault-email'

export const browserLabel = (agent = typeof navigator === 'undefined' ? '' : navigator.userAgent): string => {
  if (/Edg\//u.test(agent)) return 'Edge'
  if (/Firefox\//u.test(agent)) return 'Firefox'
  if (/Chrom(e|ium)\//u.test(agent)) return 'Chrome'
  if (/Safari\//u.test(agent)) return 'Safari'
  return 'Browser'
}

export const deviceName = () => `Kanti+ im Browser · ${browserLabel()}`

const refreshMs = 5 * 60 * 1000

export const VaultProvider = ({ children, backend: injected }: { children: ReactNode; backend?: VaultBackend }) => {
  const kanti = useKanti()
  const { phase, session, demo, connections, active } = kanti
  const [client, setClient] = useState<VaultClient | null>(null)
  const [starting, setStarting] = useState(true)
  const [problem, setProblem] = useState<VaultProblem>('')
  const [stamp, setStamp] = useState('')
  const [holds, setHolds] = useState(0)
  const [own, setOwn] = useState<OwnData>(() => emptyOwn())
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [lastWriteError, setWriteError] = useState('')
  const [slotMap, setSlotMap] = useState<Record<string, string>>(() => (typeof window === 'undefined' ? {} : readSlots()))
  const [slots, setSlots] = useState<string[]>([])
  const storeRef = useRef<KeyStore | null>(null)
  const loadedAt = useRef(0)
  const ownRef = useRef(own)
  ownRef.current = own
  const demoBackend = useMemo(() => (demo ? new MemoryBackend(demoVaultFiles()) : null), [demo])
  const raw: VaultBackend | null = injected || demoBackend || client
  const backend = useMemo(() => (raw ? guardWrites(raw) : null), [raw])
  // Where the access cannot be kept, a reload would lock the own data until the password is typed again.
  useReloadHold(Boolean(client && !client.persistent))
  const fanotesAccount = session?.account === 'fanotes'

  const keyStore = useCallback(async () => {
    storeRef.current ||= await pickKeyStore()
    return storeRef.current
  }, [])
  const clientOptions = useCallback(async () => ({ origin: window.location.origin, store: await keyStore() }), [keyStore])

  // The first connection of the account is the app's original storage slot; others need a choice.
  const slot: string | null = !active ? null : active.id in slotMap ? (isSlot(slotMap[active.id]) ? slotMap[active.id] : null) : connections[0]?.id === active.id ? '' : null
  const school = schoolFolder(active?.baseUrl || '')
  const setSlot = useCallback((value: string | null) => {
    if (!active) return
    setSlotMap((current) => {
      const next = { ...current }
      if (value === null) delete next[active.id]
      else next[active.id] = value
      saveSlots(next)
      return next
    })
  }, [active])

  // Look for access kept by an earlier page load.
  useEffect(() => {
    if (injected || demo) { setStarting(false); return undefined }
    let live = true
    void (async () => {
      try {
        const restored = await VaultClient.restore(await clientOptions())
        if (live && restored) setClient(restored)
      } catch { /* no stored access */ }
      if (live) setStarting(false)
    })()
    return () => { live = false }
  }, [injected, demo, clientOptions])

  // Ending the Kanti+ session ends the vault access with it: sync logout and wipe IndexedDB. This runs when the
  // phase becomes "signed out" (a sign-out, an expired session, or no session at page load), not while the
  // sign-in form is still open: it opens the vault before the Kanti+ session starts.
  const clientRef = useRef<VaultClient | null>(null)
  clientRef.current = client
  useEffect(() => {
    if (phase !== 'signedOut' || demo || injected) return
    const held = clientRef.current
    setClient(null)
    setOwn(emptyOwn())
    setLoaded(false)
    setProblem('')
    try { window.sessionStorage.removeItem(EMAIL_KEY) } catch { /* nothing kept */ }
    if (held) void held.logout()
    else void keyStore().then((store) => store.wipe())
  }, [phase, demo, injected, keyStore])

  const fail = useCallback((failure: unknown) => {
    if (failure instanceof VaultError && failure.code === 'unauthorized') {
      // The sync session is gone (changed password, removed device): ask for the password again.
      setClient((held) => { void held?.forget(); return null })
      setOwn(emptyOwn())
      setLoaded(false)
      setProblem('')
      return
    }
    if (failure instanceof VaultError && (failure.code === 'refused' || failure.code === 'converting')) setProblem(failure.code)
    // A later network error does not replace what is known about a refusal or a conversion.
    else setProblem((held) => (held === 'refused' || held === 'converting' ? held : 'failed'))
    setError(failure instanceof Error ? failure.message : String(failure))
  }, [])

  const reload = useCallback(async () => {
    if (!backend) return
    try {
      const next = await loadOwn(backend, slot, school)
      setStamp(await backend.formatStamp?.() ?? '')
      setOwn(next)
      setLoaded(true)
      setError('')
      setProblem('')
      loadedAt.current = Date.now()
      const paths = (await backend.list().catch(() => [])).map((entry) => entry.path)
      setSlots(slotsInVault(paths))
    } catch (failure) { fail(failure) }
  }, [backend, slot, school, fail])

  const ready = Boolean(backend) && (demo || phase === 'ready')
  useEffect(() => {
    if (!ready) return undefined
    void reload()
    const refreshIfStale = () => { if (document.visibilityState === 'visible' && Date.now() - loadedAt.current > 30_000) void reload() }
    const timer = window.setInterval(refreshIfStale, refreshMs)
    document.addEventListener('visibilitychange', refreshIfStale)
    window.addEventListener('focus', refreshIfStale)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', refreshIfStale); window.removeEventListener('focus', refreshIfStale) }
  }, [ready, reload])

  const open = useCallback<Vault['open']>(async ({ email, authKey, wrappingKey }) => {
    try {
      const options = await clientOptions()
      const signedIn = await VaultClient.login({ email, authKey, wrappingKey, deviceName: deviceName() }, options)
      setProblem('')
      setError('')
      setClient(signedIn)
      try { window.sessionStorage.setItem(EMAIL_KEY, email) } catch { /* the unlock form asks again */ }
    } catch (failure) { fail(failure) }
  }, [clientOptions, fail])

  const unlock = useCallback<Vault['unlock']>(async (email, password) => {
    const options = await clientOptions()
    const api = createSyncApi(options.origin)
    const { kdf } = await api.prelogin(email.trim())
    const { authKey, wrappingKey } = await deriveFromPassword(password, kdf as SyncKdf)
    const signedIn = await VaultClient.login({ email: email.trim(), authKey, wrappingKey, deviceName: deviceName() }, options)
    setProblem('')
    setError('')
    setClient(signedIn)
    try { window.sessionStorage.setItem(EMAIL_KEY, email.trim()) } catch { /* ignore */ }
  }, [clientOptions])

  // A write that went through shows that no conversion is running: the notice goes, and the page reads anew.
  const problemRef = useRef(problem)
  problemRef.current = problem
  const saved = useCallback(() => {
    if (problemRef.current !== 'converting') return
    setProblem('')
    void reload()
  }, [reload])

  const onWriteFailure = useCallback((problem: unknown) => {
    if (problem instanceof VaultError && problem.code === 'unauthorized') { fail(problem); return }
    if (problem instanceof VaultError && problem.code === 'refused') { fail(problem); setWriteError(kanti.t.vaultRefusedSave); return }
    if (problem instanceof VaultError && problem.code === 'converting') { fail(problem); setWriteError(kanti.t.vaultConvertingSave); return }
    // The reload says it on the page; an open form stays as it is.
    if (problem instanceof VaultError && problem.code === 'unconfirmed') { setWriteError(kanti.t.vaultSavingOffSave); void reload(); return }
    if (problem instanceof VaultError && problem.code === 'too-large') { setWriteError(kanti.t.vaultTooLargeSave); return }
    if (problem instanceof ManagedArchiveError) { setWriteError(kanti.t.archiveNotSaved(problem.problem)); return }
    if (problem instanceof VaultError && problem.code === 'gone') { setWriteError(kanti.t.vaultEntryGone); return }
    if (problem instanceof VaultError && problem.code === 'calendar') { setWriteError(kanti.t.vaultCalendarGone); return }
    setWriteError(problem instanceof Error ? problem.message : String(problem))
  }, [fail, reload, kanti.t])
  const actions = useMemo(() => createOwnActions(() => backend, (next) => { setOwn({ ...next, savingBlocked: false }); setWriteError(''); saved() }, () => ownRef.current, { slot, school, onFailure: onWriteFailure }), [backend, slot, school, saved, onWriteFailure])

  const mode: VaultMode = demo || injected ? 'ready'
    : phase !== 'ready' ? 'off'
      : !fanotesAccount ? 'pair'
        : client ? openMode({ problem, loaded, held: holds > 0 })
          : starting ? 'starting' : 'locked'

  const hold = useCallback(() => {
    setHolds((count) => count + 1)
    return () => setHolds((count) => count - 1)
  }, [])

  // A refused or converting account shows no own data, also not what an earlier load read.
  const nothing = useMemo(() => emptyOwn(), [])
  const value = useMemo<Vault>(() => ({
    mode, own: mode === 'refused' || mode === 'converting' ? nothing : own, loaded, error, persistent: demo ? false : (client?.persistent ?? false), backendDemo: demo, slot, slots, setSlot, backend: mode === 'ready' ? backend : null,
    // Nothing offers a change while the own data is not there.
    actions: mode === 'ready' && !own.savingBlocked ? actions : { ...actions, writable: false, schoolWritable: false },
    open, unlock, reload, saved, stamp, hold, lastWriteError, clearWriteError: () => setWriteError(''),
  }), [mode, nothing, own, loaded, error, demo, client, slot, slots, setSlot, backend, actions, open, unlock, reload, saved, stamp, hold, lastWriteError])
  return <VaultContext.Provider value={value}>{children}</VaultContext.Provider>
}

