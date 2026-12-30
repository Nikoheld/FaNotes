import { foldName, originalPath, windowsName, WindowsNames } from '../../../electron/windowsNames.mjs'
// Shares between FaNotes users. A note or a folder is shared with another
// account by username, end-to-end encrypted (see crypto.ts "Sharing keys" and
// fanotes-site/user-shares.mjs). This manager:
//   - keeps a push channel (Server-Sent Events) open while the app runs, so a
//     share, an acceptance, a change or a revocation shows up at once;
//   - turns accepted incoming shares into files under "Mit mir geteilt/<person>/<name>";
//   - pushes the owner's files (and the recipient's edits when the share
//     allows editing) and pulls the other side's changes;
//   - removes the local copy the moment a share is revoked.
// It is independent of vault cloud sync: it works with that switched off.
// Live co-editing of an open shared note (collab/liveNotes.ts) rides on the same
// push stream; this manager hands it the share key, the session and the "live"
// events, and keeps the file sync out of the way of a note that is being edited live.
import type { SyncHostApi, SyncScanEntry } from '../../types'
import { DEFAULT_UPLOAD_LIMITS, SyncApi, SyncApiError, type SharePermission, type ShareStatus, type SyncSession, type SyncUploadLimits, type UserShareIncoming, type UserShareOutgoing } from './api'
import {
  decryptBytes, decryptMeta, decryptShareTitle, deriveShareKeys, encryptBytes, encryptMeta, encryptShareTitle, fileIdFor, keyFingerprint, newShareKey, randomBytes, sha256Hex, toHex, unwrapRoomKey, unwrapShareKey, wrapRoomKey, wrapShareKey,
  type ShareTitle, type SyncKeys,
} from './crypto'
import { isSyncablePath, type SyncEngine } from './engine'
import { SHARED_INBOX_FOLDER } from './sharedInbox'
import { archivesReplacing, replacedByArchive } from './archivePaths'
import { isTelling, otherNotes, recognisesNote, sameText, TELLING_BYTES, type OtherNotes, type ProofFile } from './shareProof'
import { hasOwnText, notePrint } from './share'
import { chosenShareSource, SHARE_CHANGED_MESSAGE, type ChosenShareSource, isDoubt, isSourceAt, lookAtShareSource, movedInFolder, PAGE_KNOWN_MS, proveShareSource, sharePauseLabel, shareSourceLookup, shrunkTo, type FolderMemory, type FoldersThere, type SharePause, type ShareSource } from './shareSource'
import { inkIsOfAnother } from './shareOwner'
import { ENTRY_NOTE_MD } from '../fanote/manifest'
import { famdBytesDamaged, noteSyncKind, stripFamdPayload } from '../famd'
import type { LiveChannel, LiveFile, LivePort, LiveStore } from '../collab/liveChannel'
import type { LiveNote } from '../collab/liveNotes'
import { LiveRevisions } from './liveRevisions'
import { plainLines, shortHash, withoutEnd } from './liveText'

export type UserShareView = {
  id: string
  role: 'owner' | 'recipient'
  kind: 'note' | 'folder'
  permission: SharePermission
  status: ShareStatus
  /** Decrypted title; empty when this device could not open the share key. */
  name: string
  /** The other person's username. */
  peer: string
  /** Recipient only: where the share lives in the vault once accepted. */
  localRoot: string | null
  /** Owner only: the shared path in the vault. */
  sourcePath: string | null
  createdAt: string
  problem: string | null
  /**
   * Owner, while `vault` is 'ask': nothing of the share ever arrived, and it is not certain that the note at this path (its file) is
   * the one that was shared. Otherwise the doubt is about the vault.
   */
  unsent?: string
  /** Files of this share that were not taken over because their name is that of one of the person's own notes (a quiet hint, no error). */
  held: number
  /**
   * Whether the share belongs to the open vault: 'here'; 'other' (made or received in another vault); 'ask' (not known for
   * sure). Anything but 'here' rests completely: no pull, push, delete or live joining, whatever lies at the same path here.
   */
  vault: 'here' | 'other' | 'ask'
}

/** The shared archive was converted back: the share stands still until the note is shared again or converted again. */
export const isConvertedBack = (share: UserShareView) => share.vault === 'here' && share.problem === sharePauseLabel('reverted')

/** Whether the note stands still for somebody it was shared with because its conversion was undone, and was not shared with them again. */
export const isConvertedBackAt = (shares: readonly UserShareView[], path: string) => {
  const own = shares.filter((share) => share.role === 'owner' && share.kind === 'note' && share.sourcePath === path && share.vault === 'here' && (share.status === 'accepted' || share.status === 'pending'))
  return own.some((share) => isConvertedBack(share) && !own.some((other) => other.peer === share.peer && !isConvertedBack(other)))
}

/** Whether a share stands still here that would otherwise be in sync (one that was declined, left or not accepted yet does not). */
export const isResting = (share: UserShareView) => share.vault !== 'here' && (share.status === 'accepted' || (share.role === 'owner' && share.status === 'pending'))

export type UserSharesState = {
  /** False while the account has no username: nobody can share with it yet. */
  ready: boolean
  /** The push channel is open. */
  live: boolean
  shares: UserShareView[]
  blocked: string[]
  /** Incoming shares that wait for the user to accept or decline. */
  pending: UserShareView[]
  error: string | null
}

/**
 * `own`: this device uploaded that version (so a later live session must treat it as its user's text, not as the other side's).
 * `live`: where the revision was written, as its metadata says: the room of a session, `~` and the room while that was out of reach,
 * '' without a session. Missing: not looked at yet (an older app wrote this record).
 */
type FileBase = { rel: string; revision: number; sha256: string; size: number; mtimeMs: number; own?: boolean; live?: string }
/**
 * The text of the last revision of a shared note's file that this device had in step with the share and that was in its live document
 * too. Belongs to one share, path and room.
 */
type LiveMemory = { v: 1; share: string; rel: string; room: string; text: string }

/**
 * `held`: files of the share that were not taken over because the owner has another note of that name; kept by id with
 * the revision seen and the share-relative path, looked at again on every pull (the path may be free later).
 */
type ShareLocal = { cursor: number; files: Record<string, FileBase>; localRoot?: string; /** The right in a received share when the server listed it last: used until it lists the shares again (a start without a connection). */ canWrite?: boolean; held?: Record<string, { revision: number; rel: string }>
  /** Files written as a copy because their name was taken under another spelling: per file id the revision, the copy's path and the hash written. */
  copies?: Record<string, { revision: number; path: string; sha256: string }>
  /** The copy made of this device's own version when both sides changed a file: per file id the shared revision, the local hash copied and the copy's path. Not made again while the shared file cannot be written. */
  kept?: Record<string, { revision: number; localSha: string; path: string }>
  /** Owner: which note this share sends (shareSource.ts). */
  source?: ShareSource
  /** Owner: what an accepted share holds, when the server listed it last: used until it lists the shares again (a start without a connection). */
  own?: { path: string; folder: boolean }
  /**
   * Owner: the archive that holds the note of a share made before the title named it (`ShareTitle.archivePath`): 2026.12.1 to
   * 2026.12.2-beta.4 never sent anything of a converted note. Set once it is certain which note that is (`adoptArchive`, `continueHere`).
   */
  archive?: string
  /** The owner said that the share goes on in this vault: `source` is what lay there then, and is looked up anew after the first pull. */
  goesOn?: true
}
/** Which vault each share belongs to on this device. One per account, for all vaults (the sync state above is per vault). */
type ShareVaults = { v: 1; accountId: string; shares: Record<string, { vault: string; mark: string }>; /** Shares whose resting was said once. */ told?: string[] }
/** At most this many files are read to find out whether a share belongs to the open vault. */
const PROOF_FILES = 20
/** Other notes read to know what a template brought into them, and how big they may be. */
const OTHER_NOTES = 60
const OTHER_NOTE_BYTES = 512 * 1024
const TELL_RESTING_MS = 60_000
/** What one refresh or one sync of a share works with from start to end, see `UserShareManager.cycle`. */
type Cycle = { host: SyncHostApi; session: SyncSession; vaultId: string; stateId: string; persisted: PersistedShares; current: () => boolean }
type PersistedShares = {
  v: 1; accountId: string; shares: Record<string, ShareLocal>
  /** Renamed or deleted in the app before the list of shares was here (no connection): looked at when it is, see `loseSources`. */
  early?: { path: string; file: string }[]
}

// A legacy scan cannot see mapped files. A missing file in a nonempty share
// means deletion there, so keep these bases out of the old reader's files map.
type StoredShare = ShareLocal & { windowsFiles?: ShareLocal['files']; windowsCursor?: number }

const storeShares = (data: PersistedShares) => {
  const shares: Record<string, StoredShare> = {}
  for (const [id, local] of Object.entries(data.shares)) {
    const files = Object.entries(local.files)
    const mapped = files.filter(([, file]) => originalPath(file.rel) !== file.rel)
    if (!mapped.length) { shares[id] = local; continue }
    const windowsFiles = Object.fromEntries(mapped)
    shares[id] = { ...local, windowsFiles, windowsCursor: local.cursor, files: Object.fromEntries(files.filter(([key]) => !windowsFiles[key])) }
  }
  return JSON.stringify({ ...data, shares })
}

const readShares = (raw: string | null) => {
  if (!raw) return null
  const parsed = JSON.parse(raw) as Partial<PersistedShares>
  for (const local of Object.values<StoredShare>(parsed.shares ?? {})) {
    if (!local.windowsFiles) continue
    local.files = { ...local.windowsFiles, ...local.files }
    // An older client went past changes to these files.
    if (local.windowsCursor !== local.cursor) local.cursor = 0
    delete local.windowsCursor
    delete local.windowsFiles
  }
  return parsed
}

export type UserShareHooks = {
  onApplied?: (change: { written: string[]; removed: string[] }) => void
  isPathBusy?: (path: string) => boolean
  /**
   * The note holds something that is not saved yet, or waits for a decision of the person. Unlike `isPathBusy`, a note that is only
   * open with the pen out is not among them. Missing: nothing is known, and an open note waits.
   */
  hasUnsaved?: (path: string) => boolean
  /** The .fanote archive that holds the note the tree shows under `logicalPath` (decided by the tree entry, never by the name); null for a plain file. */
  archiveOf?: (logicalPath: string) => string | null
  /** Saves what is typed or drawn and packs the open working copies of these archives. Rejects when that did not work. */
  prepareFiles?: (paths: string[]) => Promise<void>
  /** A share from somebody arrived and waits for a decision (or was accepted automatically). */
  onIncoming?: (share: UserShareView) => void
  /**
   * A share this device had was revoked or left. `kept`: files of the copy that stay, because they hold changes made here
   * that never reached the share (or could not be compared).
   */
  onGone?: (share: UserShareView, why: 'revoked' | 'left', kept: string[]) => void
  /** Somebody declined a share of this account. A block looks the same: the server tells the owner nothing more. */
  onDeclined?: (share: UserShareView) => void
  /** Older texts of a note from its version history (Markdown, and its ink), newest first. */
  formerTexts?: (path: string) => Promise<string[]>
  /** These shares rest until the user says where they belong (told once per share). */
  onResting?: (shares: UserShareView[]) => void
  now?: () => number
}

const LOCAL_DEBOUNCE_MS = 1_500
const SAFETY_REFRESH_MS = 90_000
/** `sharedRoots`: how long the server may take, and how long its answer counts. */
const ROOTS_TIMEOUT_MS = 10_000
const ROOTS_FRESH_MS = 10_000
/** How often an open list of shares asks the server while the push channel is down. */
const WATCH_POLL_MS = 5_000
const RECONNECT_MIN_MS = 1_000
/** The server's keep-alive comes every 30 s (20 s on older servers). */
const STREAM_SILENCE_MS = 100_000
const RECONNECT_MAX_MS = 30_000
/** The per-file share limit when the server does not say (older servers): 50 MiB. */
const DEFAULT_SHARE_MAX_FILE_BYTES = 50 * 1024 * 1024
/** Encryption adds a nonce and a tag; the server's limits count the ciphertext. */
const ENCRYPTION_OVERHEAD_BYTES = 28

/**
 * The largest plaintext a share upload may carry: the server's share limit, and at most one request, because share
 * uploads have no chunked form and the proxy in front of the server refuses larger bodies (FANOTE-CHUNKED-UPLOAD).
 */
export const shareFileLimit = (limits: SyncUploadLimits) => Math.min(limits.shareMaxFileBytes ?? DEFAULT_SHARE_MAX_FILE_BYTES, limits.maxSingleRequestBytes) - ENCRYPTION_OVERHEAD_BYTES

/** The message for files a share cannot carry. They stay on this device. */
export const shareTooLargeMessage = (names: string[], limitBytes: number) => {
  const megabytes = Math.floor(limitBytes / 1024 / 1024)
  return names.length === 1
    ? `„${names[0]}“ ist zu groß zum Teilen (höchstens ${megabytes} MB pro Datei). Die Datei bleibt auf diesem Gerät.`
    : `${names.length} Dateien sind zu groß zum Teilen (höchstens ${megabytes} MB pro Datei). Sie bleiben auf diesem Gerät.`
}

const emptyState = (): UserSharesState => ({ ready: false, live: false, shares: [], blocked: [], pending: [], error: null })

const safeSegment = (raw: string, fallback: string) => {
  const cleaned = raw.replace(/[\u0000-\u001f\\/:*?"<>|]/gu, ' ').replace(/\s+/gu, ' ').trim().replace(/^\.+/u, '').replace(/[. ]+$/u, '').slice(0, 80)
  return cleaned || fallback
}

const relIsSafe = (rel: string, localAliases: boolean) => Boolean(rel) && rel.length <= 512 && !rel.includes('\0') && !rel.includes('\\') && isSyncablePath(rel, { localAliases })

const dirname = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1)
/** The host refused a write or a removal: the file is not the one it was decided on any more (SyncHostApi `expect`). */
const isStaleWrite = (error: unknown) => error instanceof Error && error.message.includes('SYNC_STALE')
const stripNoteExtension = (name: string) => name.replace(/\.(md|markdown|famd|pdf|fanote)$/iu, '')

/**
 * The files of one plain note: `Mathe.md` or `Mathe.pdf` with its ink companion `Mathe.famd`; a handwriting page
 * (`Mathe.famd`) alone. `Mathe.md` and `Mathe.pdf` can be two different notes, so neither brings the other along.
 */
const noteFamily = (notePath: string) => {
  if (/\.famd$/iu.test(notePath)) return new Set([notePath])
  return new Set([notePath, `${stripNoteExtension(notePath)}.famd`])
}

const decodeText = (bytes: Uint8Array) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
/** The text of a note's file: of the archive's note entry, or the file itself. Null for other files and what cannot be read. */
const noteTextOf = async (path: string, bytes: Uint8Array): Promise<string | null> => {
  if (/\.(md|markdown)$/iu.test(path)) return decodeText(bytes)
  if (!/\.fanote$/iu.test(path)) return null
  try {
    const { openFanote } = await import('../fanote')
    const archive = openFanote(bytes)
    return archive.has(ENTRY_NOTE_MD) ? await archive.readText(ENTRY_NOTE_MD) : null
  } catch { return null }
}
/** Not remembered only means that the file is looked at once more: nothing waits for it or fails because of it. */
const rememberQuietly = (task: Promise<void>) => task.catch((error: unknown) => { console.warn('[shares] the text of a live note could not be remembered', error instanceof Error ? error.message : error) })
/** How many earlier texts of a live document are recognised at the next start. */
const LIVE_STATES_KEPT = 400
/** A join waits this long for a revision that came to the server without the session. */
const LIVE_READ_MS = 3_000
/** How long the last saves of a session that ended are still told apart from others. */
const LIVE_LEFT_MS = 60_000

/** What the editor needs to know to join a shared note live. */
export type LiveNoteInfo = { shareId: string; rel: string; canWrite: boolean; role: 'owner' | 'recipient'; peer: string; username: string; deviceId: string }
export type LiveOpenOutcome = { note: LiveNote } | { note: null; reason: 'unavailable' | 'offline' | 'denied' | 'idle' | 'aborted' }

/**
 * The checksum of the readable file, from the encrypted metadata; null when that cannot be read. Never the one in the server's
 * list: that one is of the encrypted file (from an older app: of the readable one).
 */
const sharedSha = async (keys: SyncKeys, file: { id: string; meta?: string | null }) => (file.meta ? decryptMeta(keys, file.id, file.meta).then((meta) => meta.sha256, () => null) : null)

/** What can still be said about a share that ended while the app was closed: its folder is `Mit mir geteilt/<person>/<name>`. */
const endedView = (id: string, localRoot: string): UserShareView => ({
  id, role: 'recipient', kind: 'folder', permission: 'read', status: 'accepted', name: basename(localRoot), peer: basename(dirname(localRoot)),
  localRoot, sourcePath: null, createdAt: '', problem: null, held: 0, vault: 'here',
})

type Opened = { view: UserShareView; keys: SyncKeys; title: ShareTitle | null; raw: UserShareIncoming | UserShareOutgoing }

/** The next piece of the stream, or an error when nothing at all came for `ms`. */
const readWithin = async (reader: ReadableStreamDefaultReader<Uint8Array>, ms: number) => {
  let timer = 0
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_resolve, reject) => { timer = window.setTimeout(() => reject(new Error('The push channel went silent.')), ms) }),
    ])
  } finally {
    window.clearTimeout(timer)
  }
}

export class UserShareManager {
  private host: SyncHostApi | null = null
  private hooks: UserShareHooks = {}
  private session: SyncSession | null = null
  private identity: { username: string; publicKey: string; privateKey: CryptoKey } | null = null
  private snapshot = emptyState()
  private listeners = new Set<() => void>()
  private persisted: PersistedShares | null = null
  private stateId: string | null = null
  private opened = new Map<string, Opened>()
  /** The server has listed the shares since the start: `opened` is what counts. */
  private listed = false
  private unsubscribe: (() => void) | null = null
  private unsubscribeLocal: (() => void) | null = null
  private unsubscribeRetry: (() => void) | null = null
  private removeOnline: (() => void) | null = null
  private abort: AbortController | null = null
  private reconnect = RECONNECT_MIN_MS
  /** Starting the shares failed (offline at the start, for example): tried again by the safety timer. */
  private startFailed = false
  private reconnectTimer: number | null = null
  private safetyTimer: number | null = null
  private localTimer: number | null = null
  private refreshing: Promise<void> | null = null
  private refreshAgain = false
  private readonly queues = new Map<string, Promise<void>>()
  private knownIncoming = new Set<string>()
  /** Shares this user just left or declined themselves: no "was revoked" notice for those. */
  private readonly selfInitiated = new Set<string>()
  private firstRefresh = true
  private generation = 0
  /** The vault the share state was loaded for; file calls are bound to it. */
  private vaultId: string | null = null
  private disposed = false
  /** Open live notes by share id: they receive the "live" push events. */
  private readonly liveChannels = new Map<string, Set<LiveChannel>>()
  /** Notes being edited live, keyed by share id and vault path. Their files are not pulled over or conflict-copied. */
  private readonly livePaths = new Map<string, number>()
  /** Owner's shares that stand still because their note is missing, unreadable or not certain (shareSource.ts). */
  private readonly standing = new Map<string, SharePause>()
  /** The note picked for a share made in this run, until its state is stored. */
  private readonly picked = new Map<string, ShareSource>()
  /** Passes of a share that wait for something (a last save, a writer who may join), by share id. */
  private readonly shareTimers = new Map<string, { at: number; timer: number }>()
  /** Files the last pull left for later because a session just ended: not uploaded either, by share id. */
  private readonly waitingFiles = new Map<string, Set<string>>()
  /** What the file sync knows about a live note's files, by the same key. Kept a moment after the session for its last saves. */
  private readonly liveRevisions = new Map<string, LiveRevisions>()
  /**
   * The same for a note that is being joined. The file sync leaves it alone: neither side's file is newer yet, so a pull would
   * keep the local one as a conflict copy, and a push (rebaseLive) would write it over what others saved meanwhile.
   */
  private readonly joiningPaths = new Map<string, number>()
  private readonly liveWaiters = new Map<string, Set<() => void>>()

  constructor(private readonly engine: SyncEngine, private readonly api: SyncApi = new SyncApi()) {}

  /** Files a share cannot carry, by share id: shown as the share's problem instead of a proxy's error page. */
  private oversized = new Map<string, string>()
  private limitsCache: { limits: SyncUploadLimits; until: number } | null = null

  private async uploadLimits() {
    const now = Date.now()
    if (this.limitsCache && now < this.limitsCache.until) return this.limitsCache.limits
    const limits = await this.api.uploadLimits().catch(() => null)
    this.limitsCache = { limits: limits ?? DEFAULT_UPLOAD_LIMITS, until: now + (limits ? 60 * 60_000 : 5 * 60_000) }
    return this.limitsCache.limits
  }

  // ── External store ──────────────────────────────────────────────────────

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getState = () => this.snapshot

  private set(patch: Partial<UserSharesState>) {
    this.snapshot = { ...this.snapshot, ...patch }
    this.snapshot.pending = this.snapshot.shares.filter((share) => share.role === 'recipient' && share.status === 'pending')
    for (const listener of [...this.listeners]) {
      try { listener() } catch (error) { console.error('[shares] listener failed', error) }
    }
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────

  attach(host: SyncHostApi, hooks: UserShareHooks) {
    this.host = host
    this.hooks = hooks
  }

  /**
   * Everything of one refresh or sync, taken at its start: file calls name the vault it began in, so the desktop host refuses
   * them after a vault switch, and a cycle that is overtaken ends at its next file call instead of going on with the files or
   * the state of the vault that is open then. Null while there is no vault or no sign-in.
   */
  private cycle(): Cycle | null {
    const { host, session, vaultId, stateId, persisted, generation } = this
    if (!host || !session || !vaultId || !stateId || persisted?.accountId !== session.accountId) return null
    const current = () => generation === this.generation && this.session === session && this.vaultId === vaultId
    const check = () => { if (!current()) throw new Error('The vault or the account changed.') }
    const guarded = async <T>(call: () => Promise<T>) => {
      check()
      const result = await call()
      check()
      return result
    }
    return {
      session, vaultId, stateId, persisted, current,
      host: {
        ...host,
        scan: () => guarded(() => host.scan(vaultId)),
        read: (path) => guarded(() => host.read(path, vaultId)),
        write: (path, bytes, mtimeMs, _vault, expect) => guarded(() => host.write(path, bytes, mtimeMs, vaultId, expect)),
        remove: (path, _vault, expect) => guarded(() => host.remove(path, vaultId, expect)),
        ...(host.unavailable ? { unavailable: () => guarded(() => host.unavailable!(vaultId)) } : {}),
        ...(host.stat ? { stat: (path: string) => guarded(() => host.stat!(path, vaultId)) } : {}),
        ...(host.vaultMark ? { vaultMark: () => guarded(() => host.vaultMark!(vaultId)) } : {}),
      },
    }
  }

  /** Follows the sync engine's sign-in state: opens the channel on sign-in, closes it on sign-out. */
  start() {
    if (this.unsubscribe) return
    this.disposed = false
    let signedInAs = ''
    const follow = () => {
      const account = this.engine.getState().account
      const key = account ? `${account.accountId}:${account.username ?? ''}` : ''
      if (key === signedInAs) return
      signedInAs = key
      if (account) void this.begin()
      else void this.end()
    }
    this.unsubscribe = this.engine.subscribe(follow)
    this.unsubscribeLocal = this.engine.onLocalChange(() => this.notifyLocalChange())
    // Back online, or "Jetzt synchronisieren": look at every share again and push what was edited while the network was away.
    const retry = () => { if (this.session) void this.refresh() }
    this.unsubscribeRetry = this.engine.onSyncRequest(retry)
    window.addEventListener('online', retry)
    this.removeOnline = () => window.removeEventListener('online', retry)
    follow()
  }

  dispose() {
    this.disposed = true
    this.unsubscribe?.()
    this.unsubscribeLocal?.()
    this.unsubscribeRetry?.()
    this.removeOnline?.()
    this.unsubscribeRetry = null
    this.removeOnline = null
    this.unsubscribe = null
    this.unsubscribeLocal = null
    void this.end()
  }

  /** The vault changed: shares are looked up again for the new vault. */
  async switchVault() {
    // Also while a start is still running (it waits for the server and has no session yet): it was for the vault before.
    if (!this.unsubscribe || !this.engine.getSession()) return
    await this.end(false)
    await this.begin()
  }

  private async begin() {
    if (!this.host || this.disposed) return
    const generation = ++this.generation
    this.startFailed = false
    await this.end(false)
    this.generation = generation
    const session = this.engine.getSession()
    if (!session) return
    try {
      // Read first: without a connection the next step fails, and the last known rights are in there.
      const vaultId = await this.host.vaultId()
      if (generation !== this.generation) return
      const stateId = await sha256Hex(new TextEncoder().encode(`shares:${vaultId}`))
      const persisted = await this.loadPersisted(session.accountId, stateId)
      if (generation !== this.generation) return
      // All three at once: the shares of one vault are never saved into the state of another.
      this.vaultId = vaultId
      this.stateId = stateId
      this.persisted = persisted
      this.set({})
      const identity = await this.engine.sharingIdentity()
      if (generation !== this.generation) return
      this.session = session
      this.identity = identity
      if (!identity) {
        // No username, so no shares. The channel still says when another device of this account changed the vault.
        this.set({ ready: false, shares: [], blocked: [], error: null })
        this.connect()
        return
      }
      this.firstRefresh = true
      this.set({ ready: true, error: null })
      await this.refresh()
      this.connect()
      this.armSafetyTimer()
    } catch (error) {
      if (generation !== this.generation) return
      this.set({ error: error instanceof Error ? error.message : 'Freigaben konnten nicht gestartet werden.' })
      // Not a reason to miss what the account's other devices do. The shares are tried again with the safety timer.
      this.session = session
      this.startFailed = true
      this.connect()
      this.armSafetyTimer()
    }
  }

  private async end(clear = true) {
    this.generation += clear ? 1 : 0
    this.abort?.abort()
    this.abort = null
    for (const timer of [this.reconnectTimer, this.safetyTimer, this.localTimer]) if (timer !== null) window.clearTimeout(timer)
    for (const { timer } of this.shareTimers.values()) window.clearTimeout(timer)
    this.shareTimers.clear()
    this.waitingFiles.clear()
    // What a session of this vault had read says nothing about the files of the next one.
    this.liveRevisions.clear()
    this.reconnectTimer = null
    this.safetyTimer = null
    this.localTimer = null
    this.session = null
    this.identity = null
    this.opened.clear()
    this.listed = false
    this.standing.clear()
    this.proven.clear()
    this.knownIncoming.clear()
    for (const channels of this.liveChannels.values()) for (const channel of [...channels]) void channel.close()
    this.liveChannels.clear()
    this.roomKeys.clear()
    this.set({ live: false, ...(clear ? { ...emptyState() } : {}) })
  }

  // ── Persistence ─────────────────────────────────────────────────────────

  private async loadPersisted(accountId: string, stateId: string): Promise<PersistedShares> {
    try {
      const raw = this.host ? await this.host.readState(stateId) : null
      const parsed = readShares(raw)
      if (parsed?.v === 1 && parsed.accountId === accountId && parsed.shares && typeof parsed.shares === 'object') return { v: 1, accountId, shares: parsed.shares, ...(Array.isArray(parsed.early) ? { early: parsed.early } : {}) }
    } catch { /* start fresh */ }
    return { v: 1, accountId, shares: {} }
  }

  private async save(cycle: Cycle) {
    // Into the state of the vault it belongs to. Loaded anew meanwhile (the vault was left and opened again): that one counts.
    if (cycle.stateId === this.stateId && cycle.persisted !== this.persisted) return
    await cycle.host.writeState(cycle.stateId, storeShares(cycle.persisted))
  }

  // ── The vault a share belongs to ────────────────────────────────────────

  private shareVaults: ShareVaults | null = null

  /** Shares found to belong to the open vault since it was opened, with its id and mark: not proven again while a note is being edited. */
  private readonly proven = new Map<string, string>()

  /** `UserShareView.unsent` of the shares looked at last, by share id. */
  private readonly unsent = new Map<string, string>()

  private async loadShareVaults(accountId: string): Promise<ShareVaults> {
    if (this.shareVaults?.accountId === accountId) return this.shareVaults
    const raw = await this.host!.readState(await this.shareVaultsId(accountId))
    if (this.shareVaults?.accountId === accountId) return this.shareVaults
    let shares: ShareVaults['shares'] = {}
    let told: string[] = []
    try {
      const parsed = raw ? JSON.parse(raw) as Partial<ShareVaults> : null
      if (parsed?.v === 1 && parsed.accountId === accountId && parsed.shares && typeof parsed.shares === 'object') {
        shares = parsed.shares
        if (Array.isArray(parsed.told)) told = parsed.told
      }
    } catch { /* not readable: every share is looked at as if its vault was never noted */ }
    this.shareVaults = { v: 1, accountId, shares, told }
    return this.shareVaults
  }

  private shareVaultsId(accountId: string) {
    return sha256Hex(new TextEncoder().encode(`share-vaults:${accountId}`))
  }

  private async bindToVault(accountId: string, id: string, vault: string, mark: string) {
    const vaults = await this.loadShareVaults(accountId)
    this.proven.set(id, `${vault}:${mark}`)
    if (vaults.shares[id]?.vault === vault && vaults.shares[id].mark === mark) return
    vaults.shares[id] = { vault, mark }
    await this.host!.writeState(await this.shareVaultsId(accountId), JSON.stringify(vaults))
  }

  /** The mark of the open vault's folder; empty when the file system gives none. */
  private markOf(cycle: Cycle) {
    return cycle.host.vaultMark?.().catch(() => '') ?? Promise.resolve('')
  }

  /**
   * Whether a share belongs to the open vault. Noted when it is made or accepted: the vault id (its path) and the mark of its
   * folder. The path alone never counts: another folder may lie there now, and another mark says so (a restored backup asks
   * once). Without a note (an older version, another device of the account) or without a mark (some drives give none) the share
   * is bound only when what lies here is known to be its content.
   */
  private async vaultOf(cycle: Cycle, entry: Opened, mark: string): Promise<UserShareView['vault']> {
    const { host, session, vaultId, persisted } = cycle
    const { id, role, status } = entry.view
    this.unsent.delete(id)
    const noted = (await this.loadShareVaults(session.accountId)).shares[id]
    if (noted && noted.vault !== vaultId) {
      if (!mark || noted.mark !== mark) return 'other'
      // The vault folder was renamed or moved on the computer: the share goes on where it stopped.
      const former = await host.readState(await this.stateIdOf(noted.vault))
      const before = readShares(former)
      if (!cycle.current()) return 'ask'
      if (before?.accountId === session.accountId && before.shares?.[id]) persisted.shares[id] = before.shares[id]
      await this.save(cycle)
      await this.bindToVault(session.accountId, id, vaultId, mark)
      return 'here'
    }
    if (noted && ((mark && noted.mark === mark) || this.proven.get(id) === `${vaultId}:${mark}`)) return 'here'
    if (noted?.mark && mark) return 'ask'
    if (status !== 'accepted' && (role === 'recipient' || status !== 'pending')) return noted && !mark ? 'here' : 'ask'
    // Older versions synced a share in every vault that was opened: with more than one, nobody can tell which was meant.
    if (!noted && await host.otherStateNames?.(id, cycle.stateId)) return 'ask'
    const local = persisted.shares[id]
    // Received here and nothing of it has arrived yet: there is nothing to recognise and nothing to lose.
    const awaited = role === 'recipient' && noted && !noted.mark && !mark && local && !Object.keys(local.files).length
    const known = awaited || (!noted && await this.adoptArchive(cycle, entry, mark)) ? true : local
      ? await this.holdsKnownFiles(cycle, entry, local, !noted)
      // A received share without any trace on this device is new here (accepted automatically, or on another device).
      : role === 'recipient' || await this.holdsSharedFiles(cycle, entry, null)
    if (!known || !cycle.current()) return 'ask'
    await this.bindToVault(session.accountId, id, vaultId, mark)
    return 'here'
  }

  /**
   * A share of a converted note made by 2026.12.1 to 2026.12.2-beta.4: its title names the plain note only, no file of that name was
   * there, and nothing was ever sent. It goes on as the share of the archive once it is certain which one was shared:
   * - this very archive is in the share already (another device of the account went on with it), or
   * - nothing is in the share, this device's own conversion made the archive the tree shows under that name, and neither it nor a folder it
   *   lies in, up to the vault's own, was touched since the share was made. Saved or renamed since: another note may have had the name when it was shared, and
   *   nothing tells. Then the share rests, and the owner is asked (`tellResting`, `continueHere`).
   * Returns whether the share belongs to the archive, and with it to this vault.
   */
  private async adoptArchive(cycle: Cycle, entry: Opened, mark: string) {
    const { host, session, vaultId, persisted } = cycle
    const { id, role, kind, sourcePath, createdAt } = entry.view
    const local = persisted.shares[id]
    // `source`: made or looked at by a version that knows its note.
    if (role !== 'owner' || kind !== 'note' || !sourcePath || !local || this.archiveOfShare(entry) || local.source || this.picked.has(id) || Object.keys(local.files).length) return false
    const there = await shareSourceLookup()?.(sourcePath).catch(() => null)
    if (there?.vaultId !== vaultId) return false
    const { entries } = await this.api.shareChanges(session, id, 0)
    // Nothing of the share ever arrived anywhere: the doubt is about the note at its place, not about the vault.
    const place = there.source === 'file' ? sourcePath : there.source === 'archive' ? there.archive : undefined
    if (place && !entries.length) this.unsent.set(id, place)
    if (there.source !== 'archive' || !there.archive || !there.created || there.readPath !== sourcePath || there.hidden || there.stale) return false
    const made = Date.parse(createdAt)
    const fileId = await fileIdFor(entry.keys, originalPath(basename(there.archive)))
    const shared = entries.find((file) => file.id === fileId && !file.deleted)
    // (Without a mark the drive may not keep the times of its files either.)
    const certain = shared ? await sharedSha(entry.keys, shared) === await this.hashOf(host, there.archive)
      : !entries.length && Boolean(mark && there.proven) && there.restsSince !== undefined && there.restsSince <= made && Date.parse(there.created) <= made
    // Still the same after the server was asked.
    const now = certain ? await shareSourceLookup()?.(sourcePath).catch(() => null) : null
    if (!certain || !cycle.current() || now?.vaultId !== vaultId || now.archive !== there.archive || now.created !== there.created || (!shared && now.restsSince !== there.restsSince)) return false
    local.archive = there.archive
    local.source = { archive: there.archive, created: there.created }
    await this.save(cycle)
    return true
  }

  private stateIdOf(vaultId: string) {
    return sha256Hex(new TextEncoder().encode(`shares:${vaultId}`))
  }

  /**
   * This folder is the vault that synced the share: the share's synced files are here as they were, or, for notes that were
   * edited or converted since, still recognised in themselves or in their history; or most files recorded for the vault itself
   * are untouched.
   * `unnoted`: a share from before vaults were noted, and this is the only vault that ever synced it. There most files are
   * enough, and a note that kept most of its lines is recognised. A noted share is asked about because the drive gives no mark:
   * the folder may be another vault into which the files were copied, so nothing may be missing (it would be deleted at the
   * friend's), nothing unknown may lie there (it would be sent), and only exact content counts.
   */
  private async holdsKnownFiles(cycle: Cycle, entry: Opened, local: ShareLocal, unnoted: boolean) {
    const { host, session } = cycle
    const here = { ...entry, view: { ...entry.view, vault: 'here' as const } }
    const root = this.rootFor(here)
    const synced = Object.entries(local.files)
    if (!root || !synced.length) return false
    // A single note that was sent consists of the note and its ink: one of them may be edited. Nothing may be missing or unknown there either.
    const needed = unnoted || root.family ? Math.floor(synced.length / 2) + 1 : synced.length
    const scan = new Map((await host.scan()).map((file) => [file.path, file]))
    const paths = new Set(synced.map(([, base]) => this.pathFor(root.dir, base.rel)))
    const onDisk = new Set(scan.keys())
    // As in `push`: what would be deleted at the friend's. A file of another note of that name never is.
    const missing = synced.some(([, base]) => {
      const path = this.pathFor(root.dir, base.rel)
      return !onDisk.has(path) && !replacedByArchive(path, onDisk) && !this.isOtherNote(here, base.rel)
    })
    const foreign = !unnoted && (missing || (this.canPush(entry) && await this.unknownFiles(here, scan, paths, local)))
    const changed: typeof synced = []
    let known = 0
    let telling = unnoted
    let others: Promise<OtherNotes> | null = null
    const othersOnce = () => (others ??= this.readOtherNotes(host, scan, paths))
    for (const item of foreign ? [] : synced) {
      const path = this.pathFor(root.dir, item[1].rel)
      if (scan.get(path)?.size === item[1].size && await this.hashOf(host, path).catch(() => '') === item[1].sha256) {
        known += 1
        // Too short to say something: then the time it was last synced with tells the very file from another with the same few words.
        telling ||= (item[1].size < TELLING_BYTES && item[1].mtimeMs > 0 && scan.get(path)?.mtimeMs === item[1].mtimeMs) || await isTelling({ path, bytes: await host.read(path) }, othersOnce)
      } else changed.push(item)
      if (telling && known >= needed) return true
    }
    if (await this.isKnownVault(cycle, entry.view.id, scan)) return true
    if (foreign) return false
    const notes = changed.filter(([, base]) => /\.(md|markdown|famd|fanote|pdf)$/iu.test(base.rel)).slice(0, PROOF_FILES)
    for (const [index, [fileId, base]] of notes.entries()) {
      if (known + notes.length - index < needed) return false
      const path = this.pathFor(root.dir, base.rel)
      const present = onDisk.has(path) ? [path] : archivesReplacing(path, onDisk)
      if (!present.length) continue
      const download = await this.api.shareDownload(session, entry.view.id, fileId)
      if ('deleted' in download) continue
      const shared = { path, bytes: await decryptBytes(entry.keys, fileId, download.blob) }
      const settled = await sha256Hex(shared.bytes) === base.sha256
      let recognised = false
      for (const candidate of present) recognised ||= await recognisesNote(shared, { path: candidate, bytes: await host.read(candidate) }, !unnoted, await othersOnce(), settled)
      const sources = await othersOnce()
      if (!recognised && /\.(md|markdown|famd)$/iu.test(path)) {
        const text = new TextDecoder().decode(shared.bytes)
        recognised = (await this.hooks.formerTexts?.(path) ?? []).some((former) => sameText(text, former, !unnoted, sources))
      }
      if (recognised) { known += 1; telling = true }
      if (telling && known >= needed) return cycle.current()
    }
    return false
  }

  /** Whether something lies at the share's place that would be sent and was not in the share at the last sync (an archive in the place of a note was). */
  private async unknownFiles(here: Opened, scan: Map<string, SyncScanEntry>, paths: ReadonlySet<string>, local: ShareLocal | null) {
    const onDisk = new Set(scan.keys())
    const expected = new Set([...paths, ...Object.values(local?.copies ?? {}).map((copy) => copy.path)])
    for (const path of paths) if (!onDisk.has(path)) for (const archive of archivesReplacing(path, onDisk)) expected.add(archive)
    const files = this.listLocal(here, [...scan.values()], shareFileLimit(await this.uploadLimits()), [])
    return [...files.values()].some((file) => !expected.has(file.path))
  }

  /** Notes of the vault that are not the share's own files or copies of them; templates first, then the nearest folder. */
  private readOtherNotes(host: SyncHostApi, scan: Map<string, SyncScanEntry>, own: ReadonlySet<string>) {
    const stems = new Set([...own].map((path) => foldName(stripNoteExtension(path))))
    const folders = new Set([...own].map(dirname))
    const rank = (path: string) => (/^(Vorlagen|Templates)\//u.test(path) ? 0 : folders.has(dirname(path)) ? 1 : 2)
    const files = [...scan.values()]
      .filter((file) => /\.(md|markdown|famd|fanote)$/iu.test(file.path) && file.size <= OTHER_NOTE_BYTES && !stems.has(foldName(stripNoteExtension(file.path)).replace(/ \(konflikt .*$/u, '')))
      .sort((a, b) => rank(a.path) - rank(b.path))
      .slice(0, OTHER_NOTES)
    return otherNotes((async function* read(): AsyncGenerator<ProofFile> {
      for (const file of files) {
        const bytes = await host.read(file.path).catch(() => null)
        if (bytes) yield { path: file.path, bytes }
      }
    })())
  }

  /** Most files that the account sync or another share recorded for this vault are here, untouched since (name, size, time and content). */
  private async isKnownVault(cycle: Cycle, shareId: string, scan: Map<string, SyncScanEntry>) {
    const recorded: Array<{ path: string; size: number; mtimeMs: number; sha256: string }> = []
    const account = await cycle.host.readState(cycle.vaultId).catch(() => null)
    try {
      const files = account ? (JSON.parse(account) as { files?: Record<string, { size: number; mtimeMs: number; sha256: string }> }).files : null
      for (const [path, file] of Object.entries(files ?? {})) if (!path.startsWith('.fanotes/')) recorded.push({ ...file, path })
    } catch { /* not readable: no proof */ }
    for (const [id, other] of Object.entries(cycle.persisted.shares)) {
      if (id !== shareId && other.localRoot) for (const base of Object.values(other.files)) recorded.push({ ...base, path: this.pathFor(other.localRoot, base.rel) })
    }
    const telling = recorded.filter((file) => file.size >= TELLING_BYTES)
    const untouched = telling.filter((file) => scan.get(file.path)?.size === file.size && scan.get(file.path)?.mtimeMs === file.mtimeMs)
    if (untouched.length * 2 <= telling.length) return false
    for (const file of untouched.slice(0, PROOF_FILES)) if (await this.hashOf(cycle.host, file.path).catch(() => '') !== file.sha256) return false
    return true
  }

  /** When a share was first found resting for no known vault, by share id (this run). */
  private readonly askedSince = new Map<string, number>()

  /**
   * Says once, for good, that shares rest until the user decides. Not at the first look: on a new device the cloud sync
   * may still be bringing the notes. Nothing is said while nothing lies at the share's place.
   */
  private async tellResting(cycle: Cycle, unsure: UserShareView[]) {
    const { host, session } = cycle
    const now = Date.now()
    for (const id of this.askedSince.keys()) if (!unsure.some((share) => share.id === id)) this.askedSince.delete(id)
    for (const share of unsure) if (!this.askedSince.has(share.id)) this.askedSince.set(share.id, now)
    if (!this.hooks.onResting || this.engine.getState().status === 'syncing') return
    const vaults = await this.loadShareVaults(session.accountId)
    const due = unsure.filter((share) => !vaults.told?.includes(share.id) && now - this.askedSince.get(share.id)! >= TELL_RESTING_MS)
    if (!due.length) return
    const paths = (await host.scan()).map((file) => file.path)
    const shown = due.filter((share) => {
      const entry = this.opened.get(share.id)
      const root = entry ? this.rootFor({ ...entry, view: { ...share, vault: 'here' } }) : null
      if (!root) return false
      return root.family ? [...root.family, ...(root.logical ?? [])].some((path) => paths.includes(path) || replacedByArchive(path, new Set(paths))) : paths.some((path) => path.startsWith(`${root.dir}/`))
    })
    if (!shown.length || !cycle.current()) return
    vaults.told = [...(vaults.told ?? []), ...shown.map((share) => share.id)]
    await host.writeState(await this.shareVaultsId(session.accountId), JSON.stringify(vaults))
    this.hooks.onResting(shown)
  }

  /** The files here are the ones in the share, and no others that would be sent: for a note the note itself and its ink, for a folder every file. */
  private async holdsSharedFiles(cycle: Cycle, entry: Opened, receivedRoot: string | null) {
    const { host, session } = cycle
    const root = receivedRoot === null ? this.rootFor({ ...entry, view: { ...entry.view, vault: 'here' } }) : { dir: receivedRoot, family: null }
    if (!root) return false
    const prefix = root.dir ? `${root.dir}/` : ''
    const here = new Map<string, SyncScanEntry>()
    const maxBytes = shareFileLimit(await this.uploadLimits())
    for (const file of await host.scan()) {
      if (root.family ? !root.family.has(file.path) : !file.path.startsWith(prefix)) continue
      if (file.size > maxBytes || !relIsSafe(file.path.slice(prefix.length), this.engine.usesWindowsNames())) continue
      here.set(await fileIdFor(entry.keys, originalPath(file.path.slice(prefix.length))), file)
    }
    if (!here.size) return false
    const shared = (await this.api.shareChanges(session, entry.view.id, 0)).entries.filter((file) => !file.deleted)
    const family = root.family ? new Set(await Promise.all([...root.family].map((path) => fileIdFor(entry.keys, originalPath(path.slice(prefix.length)))))) : null
    const main = root.family ? await fileIdFor(entry.keys, originalPath([...root.family][0].slice(prefix.length))) : null
    const wanted = family ? shared.filter((file) => family.has(file.id)) : shared
    if (main && !wanted.some((file) => file.id === main)) return false
    const wantedIds = new Set(wanted.map((file) => file.id))
    if (this.canPush(entry) && [...here.keys()].some((id) => !wantedIds.has(id))) return false
    let bytes = 0
    for (const file of wanted) {
      const local = here.get(file.id)
      if (!local || await this.hashOf(host, local.path) !== await sharedSha(entry.keys, file)) return false
      bytes += local.size
    }
    return bytes >= TELLING_BYTES
  }

  /**
   * The user says that a resting share goes on in the open vault. It starts afresh: what is missing here comes back from
   * the share and what differs is kept as a conflict copy, so nothing is deleted on either side.
   */
  async continueHere(id: string) {
    this.requireSession()
    const cycle = this.cycle()
    const entry = this.opened.get(id)
    if (!cycle || !entry) return
    const { session, vaultId, persisted } = cycle
    const mark = await this.markOf(cycle)
    // What lies there now is what the yes is about: that is remembered (shareSource.ts), nothing from before.
    const archive = await this.unsentArchive(cycle, entry)
    const source = archive ?? await this.sourceNow(cycle, entry)
    if (!cycle.current()) return
    const former = persisted.shares[id]
    const localRoot = former?.localRoot
    const adopted = archive?.archive ?? former?.archive
    persisted.shares[id] = { cursor: 0, files: {}, ...(localRoot ? { localRoot } : {}), ...(adopted ? { archive: adopted } : {}), ...(source ? { source, goesOn: true as const } : {}) }
    this.picked.delete(id)
    this.standing.delete(id)
    await this.save(cycle)
    await this.bindToVault(session.accountId, id, vaultId, mark)
    await this.refresh()
  }

  /** The archive the tree shows under the name of an old share that never held a file (`adoptArchive`): what the owner says yes to. */
  private async unsentArchive(cycle: Cycle, entry: Opened): Promise<(ShareSource & { archive: string }) | undefined> {
    const { id, role, kind, sourcePath } = entry.view
    if (role !== 'owner' || kind !== 'note' || !sourcePath || this.archiveOfShare(entry)) return undefined
    const there = await shareSourceLookup()?.(sourcePath).catch(() => null)
    if (there?.vaultId !== cycle.vaultId || there.source !== 'archive' || !there.archive || !there.created || there.readPath !== sourcePath || there.hidden || there.stale) return undefined
    // With files in it the share keeps its format.
    if ((await this.api.shareChanges(cycle.session, id, 0)).entries.some((file) => !file.deleted)) return undefined
    return { archive: there.archive, created: there.created }
  }

  private localFor(cycle: Cycle, id: string): ShareLocal {
    return (cycle.persisted.shares[id] ??= { cursor: 0, files: {} })
  }

  // ── Push channel ────────────────────────────────────────────────────────

  private connect() {
    if (this.disposed || !this.session) return
    const generation = this.generation
    const controller = new AbortController()
    this.abort = controller
    const session = this.session
    void (async () => {
      try {
        const response = await this.api.openEvents(session, controller.signal)
        if (generation !== this.generation) return
        this.set({ live: true })
        // Anything that happened while the channel was down is picked up now.
        void this.refresh()
        for (const channels of this.liveChannels.values()) for (const channel of channels) void channel.resync()
        for (const waiters of this.liveWaiters.values()) for (const wake of [...waiters]) wake()
        const reader = response.body!.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        for (;;) {
          // The server writes at least every HEARTBEAT: a longer silence is a dead connection (the laptop slept, the
          // network changed) that would otherwise stay "open" for good while every event is lost.
          const { done, value } = await readWithin(reader, STREAM_SILENCE_MS)
          if (done) break
          this.reconnect = RECONNECT_MIN_MS
          buffer += decoder.decode(value, { stream: true })
          let index = buffer.indexOf('\n\n')
          while (index >= 0) {
            this.handleEvent(buffer.slice(0, index))
            buffer = buffer.slice(index + 2)
            index = buffer.indexOf('\n\n')
          }
        }
      } catch (error) {
        if (controller.signal.aborted) return
        // Signed out on the server: the engine drops the sign-in, which ends the shares too (no reconnect).
        if (error instanceof SyncApiError && error.unauthorized) { void this.engine.sessionRejected(session); return }
      }
      if (generation !== this.generation || controller.signal.aborted) return
      controller.abort()
      this.set({ live: false })
      this.reconnectTimer = window.setTimeout(() => { this.reconnectTimer = null; this.connect() }, this.reconnect)
      this.reconnect = Math.min(RECONNECT_MAX_MS, this.reconnect * 2)
    })()
  }

  private handleEvent(block: string) {
    const type = /^event: (.*)$/mu.exec(block)?.[1]
    const dataText = /^data: (.*)$/mu.exec(block)?.[1]
    let data: { id?: string } | null = null
    try { data = dataText ? JSON.parse(dataText) as { id?: string } : null } catch { data = null }
    if (type === 'vault' || type === 'ready') {
      // `ready` carries the revision too: what happened while the channel was down. A server without it is asked.
      const revision = (data as { rev?: unknown } | null)?.rev
      if (typeof revision === 'number') this.engine.remoteChanged(revision)
      else if (type === 'ready') this.engine.remoteChanged(null)
    } else if (type === 'shares') void this.refresh()
    else if (type === 'files' && data?.id) void this.syncShare(data.id)
    else if (type === 'live-room' && data?.id) {
      // The room of a note changed (another collaborator started it, or the owner rotated the key after a revoke).
      if ((data as { f?: string }).f !== this.session?.deviceId) this.closeLive(data.id)
    } else if (type === 'live' && data?.id) this.routeLive(data as { id: string; c: string; k: string; q?: number; f?: string; d?: string; big?: boolean })
  }

  private routeLive(event: { id: string; c: string; k: string; q?: number; f?: string; d?: string; big?: boolean }) {
    // A room's messages carry the sender's share id, so they are matched by channel, not by share.
    for (const channels of this.liveChannels.values()) for (const channel of [...channels]) void channel.handlePush(event)
    // A note that was waiting for somebody to start the session wakes up when the first message arrives.
    if (event.k !== 'p') for (const waiters of this.liveWaiters.values()) for (const wake of [...waiters]) wake()
  }

  private armSafetyTimer() {
    if (this.safetyTimer !== null) window.clearTimeout(this.safetyTimer)
    this.safetyTimer = window.setTimeout(() => {
      this.safetyTimer = null
      if (!this.session) return
      if (this.startFailed) { void this.begin(); return }
      // With the channel open nothing needs polling. Without it, this keeps shares from going stale.
      // A resting share may become clear: the cloud sync has brought its note meanwhile.
      if (!this.snapshot.live || this.snapshot.shares.some((share) => share.problem || (share.vault === 'ask' && isResting(share)))) void this.refresh()
      this.armSafetyTimer()
    }, SAFETY_REFRESH_MS)
  }

  /** The app saved something: shares whose files changed here are pushed. */
  notifyLocalChange() {
    if (!this.session || this.localTimer !== null) return
    this.localTimer = window.setTimeout(() => {
      this.localTimer = null
      for (const entry of this.opened.values()) {
        if (this.canPush(entry)) void this.syncShare(entry.view.id)
      }
    }, LOCAL_DEBOUNCE_MS)
  }

  // ── Refresh ─────────────────────────────────────────────────────────────

  refresh(): Promise<void> {
    this.forgetRoots()
    if (this.refreshing) {
      this.refreshAgain = true
      return this.refreshing
    }
    this.refreshing = this.doRefresh().finally(() => {
      this.refreshing = null
      if (this.refreshAgain) {
        this.refreshAgain = false
        void this.refresh()
      }
    })
    return this.refreshing
  }

  /**
   * A list of shares is on screen: look now, and keep looking while the push channel is down (a proxy that holds back
   * event streams, a reconnect that waits), so an answer shows within seconds. Returns the function that ends it.
   */
  watch(): () => void {
    void this.refresh()
    let asking = false
    const timer = window.setInterval(() => {
      // One question at a time: a server that does not answer must not collect requests.
      if (asking || this.snapshot.live) return
      asking = true
      void this.refreshIfChanged().finally(() => { asking = false })
    }, WATCH_POLL_MS)
    return () => window.clearInterval(timer)
  }

  /** Only the listing, so polling does not scan the vault: a full refresh follows when a share changed. */
  private async refreshIfChanged() {
    const session = this.session
    if (!session || this.refreshing) return
    const listing = await this.api.listShares(session).catch(() => null)
    if (!listing || session !== this.session) return
    const listed = [...listing.outgoing, ...listing.incoming]
    if (listed.length !== this.opened.size || listed.some((raw) => this.opened.get(raw.id)?.raw.rev !== raw.rev)) void this.refresh()
  }

  private async open(raw: UserShareIncoming | UserShareOutgoing): Promise<Opened> {
    const identity = this.identity!
    const cached = this.opened.get(raw.id)
    if (cached) return { ...cached, raw, view: { ...cached.view, permission: raw.permission, status: raw.status } }
    const owner = raw.role === 'owner'
    const base: UserShareView = {
      id: raw.id,
      role: raw.role,
      kind: raw.kind,
      permission: raw.permission,
      status: raw.status,
      name: '',
      peer: owner ? (raw as UserShareOutgoing).recipient.username : (raw as UserShareIncoming).owner.username,
      localRoot: null,
      sourcePath: null,
      createdAt: raw.createdAt,
      problem: null,
      held: Object.keys(this.persisted?.shares[raw.id]?.held ?? {}).length,
      vault: 'ask',
    }
    try {
      const shareKey = await unwrapShareKey(owner ? (raw as UserShareOutgoing).ownerKeyWrap : (raw as UserShareIncoming).keyWrap, identity.privateKey)
      const keys = await deriveShareKeys(shareKey)
      shareKey.fill(0)
      const title = await decryptShareTitle(keys, raw.nameEnc)
      if (owner && this.engine.usesWindowsNames()) {
        title.rootPath = this.engine.localPath(title.rootPath)
        if (title.archivePath) title.archivePath = this.engine.localPath(title.archivePath)
      }
      return { view: { ...base, name: title.name, sourcePath: owner ? title.rootPath : null }, keys, title, raw }
    } catch (error) {
      return { view: { ...base, problem: error instanceof Error ? error.message : 'Diese Freigabe konnte nicht geöffnet werden.' }, keys: null as unknown as SyncKeys, title: null, raw }
    }
  }

  private async doRefresh() {
    const session = this.session
    const cycle = this.cycle()
    if (!session || !cycle || !this.identity) return
    const generation = this.generation
    try {
      const listing = await this.api.listShares(session)
      if (generation !== this.generation) return
      const mark = await this.markOf(cycle)
      const next = new Map<string, Opened>()
      const unsure: UserShareView[] = []
      for (const raw of [...listing.outgoing, ...listing.incoming]) {
        const opened = await this.open(raw)
        // Not known because something failed (no answer, a file that cannot be read): it rests until the next look.
        const found = this.openable(opened) ? await this.vaultOf(cycle, opened, mark).catch(() => null) : null
        const vault = found ?? 'ask'
        if (generation !== this.generation) return
        const unsent = found === 'ask' ? this.unsent.get(opened.view.id) : undefined
        opened.view = { ...opened.view, vault, ...(unsent ? { unsent } : {}) }
        if (found === 'ask' && isResting(opened.view)) unsure.push(opened.view)
        if (vault !== 'here') {
          this.standing.delete(opened.view.id)
          opened.view.localRoot = null
          opened.view.held = 0
        } else if (opened.view.role === 'recipient' && opened.view.status === 'accepted') {
          const local = this.localFor(cycle, opened.view.id)
          if (!local.localRoot) {
            const localRoot = await this.chooseLocalRoot(cycle, opened)
            if (generation !== this.generation) return
            local.localRoot = localRoot
          }
          local.canWrite = opened.view.permission === 'edit'
          opened.view.localRoot = local.localRoot
        } else if (opened.view.role === 'recipient') {
          opened.view.localRoot = this.persisted?.shares[opened.view.id]?.localRoot ?? null
        } else if (opened.view.status === 'accepted' && opened.view.sourcePath) {
          this.localFor(cycle, opened.view.id).own = { path: opened.view.sourcePath, folder: opened.view.kind === 'folder' }
        } else {
          delete cycle.persisted.shares[opened.view.id]?.own
        }
        next.set(raw.id, opened)
      }
      const previous = this.opened
      this.opened = next
      this.listed = true
      for (const change of cycle.persisted.early ?? []) this.loseNotes(cycle, change)
      delete cycle.persisted.early
      const views = [...next.values()].map((entry) => entry.view)
      this.set({ shares: views, blocked: listing.blocked.map((entry) => entry.username), error: null })

      // Shares that disappeared or ended: drop the local copy now.
      const removedFiles: string[] = []
      for (const [id, entry] of previous) {
        const current = next.get(id)
        if (entry.view.role === 'owner' && entry.view.status === 'pending' && current?.view.status === 'declined') this.hooks.onDeclined?.(current.view)
        const ended = !current || (entry.view.role === 'recipient' && current.view.status !== 'accepted' && entry.view.status === 'accepted')
        if (!ended || entry.view.role !== 'recipient') continue
        // In a vault the share does not belong to, a file at its path is the user's own.
        const dropped = entry.view.vault === 'here' ? await this.dropLocalCopy(cycle, id) : { removed: [], kept: [] }
        removedFiles.push(...dropped.removed)
        if (!cycle.current()) return
        const mine = this.selfInitiated.delete(id)
        if (entry.view.status === 'accepted' && (!mine || dropped.kept.length)) this.hooks.onGone?.(entry.view, mine || current ? 'left' : 'revoked', dropped.kept)
      }
      // Shares that ended while the app was closed: nothing but what this vault remembers of them is left.
      for (const [id, local] of Object.entries(cycle.persisted.shares)) {
        if (next.has(id) || previous.has(id) || !local.localRoot) continue
        const noted = (await this.loadShareVaults(session.accountId)).shares[id]
        // Only in the folder the share was received in: without its mark that is not certain, and the files stay.
        if (!mark || noted?.vault !== cycle.vaultId || noted.mark !== mark) continue
        const dropped = await this.dropLocalCopy(cycle, id)
        removedFiles.push(...dropped.removed)
        if (!cycle.current()) return
        if (dropped.removed.length || dropped.kept.length) this.hooks.onGone?.(endedView(id, local.localRoot), 'revoked', dropped.kept)
      }
      for (const id of Object.keys(cycle.persisted.shares)) if (!next.has(id)) delete cycle.persisted.shares[id]
      await this.save(cycle)
      if (!cycle.current()) return
      if (removedFiles.length) this.hooks.onApplied?.({ written: [], removed: removedFiles })

      // New incoming shares: tell the user. The very first listing after start-up does not count as news.
      for (const entry of next.values()) {
        const view = entry.view
        if (view.role !== 'recipient' || this.knownIncoming.has(view.id)) continue
        this.knownIncoming.add(view.id)
        if (!this.firstRefresh) this.hooks.onIncoming?.(view)
      }
      this.firstRefresh = false
      void this.tellResting(cycle, unsure).catch(() => undefined)

      for (const entry of next.values()) {
        const view = entry.view
        // A transient sync error leaves `problem` set but must not stop the next attempt (QA-013); only an unopenable share is skipped.
        if (!this.openable(entry)) continue
        if (view.role === 'owner' && (view.status === 'accepted' || view.status === 'pending')) void this.syncShare(view.id)
        if (view.role === 'recipient' && view.status === 'accepted') void this.syncShare(view.id)
      }
    } catch (error) {
      if (error instanceof SyncApiError && error.unauthorized) { void this.engine.sessionRejected(session); return }
      if (generation === this.generation) this.set({ error: error instanceof Error ? error.message : 'Freigaben konnten nicht geladen werden.' })
    }
  }

  private async chooseLocalRoot(cycle: Cycle, entry: Opened) {
    const segment = (raw: string, fallback: string) => {
      const safe = safeSegment(raw, fallback)
      return this.engine.usesWindowsNames() ? windowsName(safe) : safe
    }
    const owner = segment(entry.view.peer, 'Benutzer')
    const wanted = segment(entry.view.kind === 'note' ? stripNoteExtension(entry.view.name) : entry.view.name, 'Freigabe')
    const taken = new Set(Object.entries(cycle.persisted.shares).filter(([id]) => id !== entry.view.id).map(([, local]) => local.localRoot))
    const scan = await cycle.host.scan()
    // A folder of that name with other files in it is the user's own; the share's files from an earlier installation are taken up again.
    const free = async (dir: string) => !taken.has(dir) && (!scan.some((file) => file.path.startsWith(`${dir}/`)) || await this.holdsSharedFiles(cycle, entry, dir))
    let candidate = `${SHARED_INBOX_FOLDER}/${owner}/${wanted}`
    for (let index = 2; !await free(candidate); index += 1) candidate = `${SHARED_INBOX_FOLDER}/${owner}/${wanted} (${index})`
    return candidate
  }

  /**
   * The copy of a share that ended goes away, but only what the share has too: a file that was changed here since its last
   * sync, that is being edited, or that cannot be read stays where it is, with the other files of the same note.
   */
  private async dropLocalCopy(cycle: Cycle, id: string): Promise<{ removed: string[]; kept: string[] }> {
    const local = cycle.persisted.shares[id]
    const removed: string[] = []
    const kept: string[] = []
    if (!local?.localRoot) return { removed, kept }
    const { host } = cycle
    const onDisk = new Set((await host.scan()).map((file) => file.path))
    const files = Object.values(local.files).map((base) => ({ base, path: `${local.localRoot}/${base.rel}` })).filter(({ path }) => onDisk.has(path))
    const unsent = async (file: typeof files[number]) => this.hooks.isPathBusy?.(file.path) === true || await this.hashOf(host, file.path).catch(() => '') !== file.base.sha256
    const keep = new Set<string>()
    for (const file of files) if (await unsent(file)) keep.add(stripNoteExtension(file.path))
    for (const file of files) {
      if (!cycle.current()) return { removed, kept }
      // Asked again right before: the user may have typed while the other files were read.
      if (keep.has(stripNoteExtension(file.path)) || await unsent(file)) {
        kept.push(file.path)
        continue
      }
      if (!cycle.current()) return { removed, kept }
      try {
        await host.remove(file.path, undefined, { sha256: file.base.sha256 })
        removed.push(file.path)
      } catch (error) {
        // Saved since it was read a moment ago: it stays. Otherwise it is already gone.
        if (isStaleWrite(error)) kept.push(file.path)
      }
    }
    return { removed, kept }
  }

  // ── Per-share sync ──────────────────────────────────────────────────────

  /**
   * False when the share key or title could not be opened. `view.problem` is NOT the test: a failed network call also sets
   * it (shown in the sidebar), and treating that as permanent made an edit made offline never upload after reconnect.
   */
  private openable(entry: Opened) {
    return entry.title !== null
  }

  private canPush(entry: Opened) {
    const view = entry.view
    if (!this.openable(entry)) return false
    if (view.role === 'owner') return view.status === 'accepted' || view.status === 'pending'
    return view.status === 'accepted' && view.permission === 'edit'
  }

  /** One sync of one share at a time: pull what changed, then push local changes. */
  syncShare(id: string): Promise<void> {
    const previous = this.queues.get(id) ?? Promise.resolve()
    const run = previous.then(() => this.runShare(id), () => this.runShare(id))
    const settled = run.catch(() => undefined)
    this.queues.set(id, settled)
    void settled.then(() => { if (this.queues.get(id) === settled) this.queues.delete(id) })
    return run.catch(() => undefined)
  }

  /** Shared notes and PDFs whose `X.famd` is the handwriting of the other file of their name (docs/FANOTE_FORMAT.md 11.6). */
  private readonly withoutInk = new Set<string>()

  private familyOf(path: string) {
    return this.withoutInk.has(path) ? new Set([path]) : noteFamily(path)
  }

  /** Asked before each sync of the share. Without an answer nothing is sent this time, or a share could get the ink of another note. */
  private async askWhoseInk(entry: Opened) {
    const foreign = await this.isInkOfAnother(entry, 'share')
    if (foreign === null) return
    if (foreign) this.withoutInk.add(entry.view.sourcePath!)
    else this.withoutInk.delete(entry.view.sourcePath!)
  }

  /** Null: a share for which this is no question. */
  private async isInkOfAnother(entry: Opened, operation?: 'share') {
    const { role, kind, sourcePath, vault } = entry.view
    if (role !== 'owner' || kind !== 'note' || vault !== 'here' || !sourcePath || !/\.(?:md|markdown|pdf)$/iu.test(sourcePath) || this.archiveOfShare(entry)) return null
    return inkIsOfAnother(sourcePath, operation)
  }

  private rootFor(entry: Opened): { dir: string; family: Set<string> | null; logical?: Set<string> } | null {
    // Everything that touches files or joins a note live asks here first: a share of another vault has nothing in this one.
    if (entry.view.vault !== 'here') return null
    if (entry.view.role === 'recipient') {
      const local = this.persisted?.shares[entry.view.id]
      return local?.localRoot ? { dir: local.localRoot, family: null } : null
    }
    const source = entry.view.sourcePath
    if (!source) return null
    if (entry.view.kind === 'folder') return { dir: source, family: null }
    // A converted note is stored as its archive; the tree names it by the logical path. The archive is the note's one file:
    // `X.pdf` or `X.md` next to it can be other notes and are not part of this share.
    const archive = this.archiveOfShare(entry)
    if (archive) return { dir: dirname(archive), family: new Set([archive]), logical: new Set([source]) }
    return { dir: dirname(source), family: this.familyOf(source) }
  }

  /**
   * True for a file of the share that is another note with the same name as the shared one: a share made by an older
   * version also carried `X.pdf` next to `X.md`, and the owner's own `X.pdf` is a different note. Such a file is never
   * written over the owner's one, never deleted there and never removed from the share when the owner deletes or renames
   * hers; it stays in the share and on the friend's side. Everything else the friend puts into the share arrives as ever
   * (conflict copies of the note in all their forms, the "typed aside" copies, new files).
   */
  private isOtherNote(entry: Opened, rel: string) {
    const root = this.rootFor(entry)
    if (!root?.family || rel.includes('/')) return false
    const path = this.pathFor(root.dir, rel)
    if (root.family.has(path) || root.logical?.has(path)) return false
    if (!/\.(md|markdown|pdf|famd|fanote)$/iu.test(rel)) return false
    const stem = (name: string) => foldName(stripNoteExtension(basename(name)))
    const stems = new Set([...root.family, ...(root.logical ?? [])].map(stem))
    return stems.has(stem(rel))
  }

  private listLocal(entry: Opened, scan: SyncScanEntry[], maxBytes: number, oversized: string[]): Map<string, SyncScanEntry> {
    const root = this.rootFor(entry)
    const found = new Map<string, SyncScanEntry>()
    if (!root) return found
    const prefix = root.dir ? `${root.dir}/` : ''
    for (const file of scan) {
      if (prefix && !file.path.startsWith(prefix)) continue
      if (root.family && !root.family.has(file.path)) continue
      const rel = file.path.slice(prefix.length)
      if (!relIsSafe(rel, this.engine.usesWindowsNames())) continue
      if (root.family && rel.includes('/')) continue
      if (file.size > maxBytes) {
        oversized.push(rel)
        continue
      }
      found.set(rel, file)
    }
    return found
  }

  // ── Which note it is ────────────────────────────────────────────────────

  /** The one file of a shared converted note, as the share names it. */
  private archiveOfShare(entry: Opened) {
    return entry.view.kind === 'note' ? entry.title?.archivePath ?? this.persisted?.shares[entry.view.id]?.archive : undefined
  }

  private sourceOf(entry: Opened): ShareSource | undefined {
    const archive = this.archiveOfShare(entry)
    return this.persisted?.shares[entry.view.id]?.source ?? this.picked.get(entry.view.id) ?? (archive ? { archive } : undefined)
  }

  /** What lies at the share's path now, to be remembered as its note. Only where the person or this very sync put it there. */
  private async sourceNow(cycle: Cycle, entry: Opened): Promise<ShareSource | undefined> {
    const { role, kind, sourcePath } = entry.view
    if (role !== 'owner' || !sourcePath) return undefined
    const chosen = await chosenShareSource(sourcePath, kind === 'note' ? this.sourceOf(entry)?.archive : undefined).catch(() => undefined)
    return chosen?.vaultId === cycle.vaultId ? chosen.source : undefined
  }

  /** Folders that go on only because nothing new is in them: nothing but these files is uploaded, also when more arrive meanwhile. */
  private readonly checked = new Map<string, ReadonlySet<string>>()

  /**
   * Whether an owner's share may send now: 'send', 'pull' (nothing is sent, what the friend wrote still arrives) or 'stop'
   * (another note may have its name: nothing goes either way). Received shares live in a folder the app chose.
   * Which vault a share belongs to is settled before (`vaultOf`): one that rests here is not looked at, and remembers nothing of this vault.
   */
  private async gate(cycle: Cycle, entry: Opened): Promise<'send' | 'pull' | 'stop'> {
    const { id, sourcePath } = entry.view
    if (entry.view.vault !== 'here') return 'stop'
    if (!shareSourceLookup() || entry.view.role !== 'owner' || !sourcePath) return 'send'
    const verdict = await lookAtShareSource({ path: sourcePath, known: this.sourceOf(entry), vaultId: cycle.vaultId, rawArchive: true })
    if (!verdict || !cycle.current() || this.opened.get(id)?.title !== entry.title) return 'stop'
    const local = this.localFor(cycle, id)
    /** Notes of the folder just went away: neither these deletions nor what comes in their place go out yet. */
    const wait = (source: ShareSource) => {
      local.source = source
      this.syncShareIn(id, 60_000)
      return 'stop' as const
    }
    if (verdict.go === 'wait') return wait(verdict.source)
    // The archive was converted back to plain files. A share keeps its format, so it stands still, and it still remembers which archive
    // it was: converted again, the same one (`created`) goes on. (A note shared as a plain file goes on with that file.)
    if (verdict.go !== 'stop' && verdict.source.file && this.archiveOfShare(entry)) {
      this.standing.set(id, 'reverted')
      this.closeLive(id)
      return 'stop'
    }
    // Nobody joins its live session while the server is asked.
    if (verdict.go === 'ask' && !this.standing.has(id)) { this.standing.set(id, 'unchecked'); this.closeLive(id) }
    const proven = verdict.go === 'send' ? { ok: true as const, source: verdict.source }
      : verdict.go === 'stop' ? { ok: false as const, why: verdict.why, source: verdict.source }
        : await this.prove(cycle, entry, verdict.source, verdict.readPath, verdict.tidied).catch(() => ({ ok: false as const, why: 'unreadable' as const, source: this.sourceOf(entry) }))
    if (!cycle.current() || this.opened.get(id)?.title !== entry.title) return 'stop'
    if (verdict.go !== 'stop' && proven.ok) {
      this.standing.delete(id)
      if ('files' in proven && !verdict.tidied?.settled) return wait(proven.source)
      if ('files' in proven) this.checked.set(id, new Set(proven.files))
      else this.checked.delete(id)
      local.source = 'files' in proven ? shrunkTo(proven.source) : proven.source
      // The note became an archive after it was shared as a plain file: live editing goes on, its files do not
      // (docs/FANOTE_FORMAT.md 9: a share keeps its format).
      return !verdict.source.archive || verdict.source.archive === this.archiveOfShare(entry) ? 'send' : 'pull'
    }
    const why = proven.ok ? 'other' : proven.why
    if (!proven.ok && proven.source) local.source = proven.source
    // A candidate that turned out to be another note.
    else if (local.source?.maybe && why === 'other') delete local.source
    this.standing.set(id, why)
    this.closeLive(id)
    return why === 'missing' ? 'pull' : 'stop'
  }

  /** Prints of the files the server gave for a proof: any version of a share's file is one its note had, so asking again can wait. */
  private readonly pages = new Map<string, { at: number; print: string }>()

  /**
   * The proof that what lies there is what the share holds, exactly (proveShareSource): what was last synced, else the server's
   * version. A folder is known by the files last synced; a title or an empty form is in many notes and does not count.
   */
  private async prove(cycle: Cycle, entry: Opened, source: ShareSource, readPath: string, tidied?: { source: ShareSource; own: { archive: string }[] }) {
    const root = this.rootFor(entry)
    const { host, session } = cycle
    const known = this.sourceOf(entry)
    const files = cycle.persisted.shares[entry.view.id]?.files ?? {}
    if (!root) return { ok: false as const, why: 'unchecked' as const, source: known }
    const isText = (path: string) => /\.(md|markdown)$/iu.test(path)
    const visible = (bytes: Uint8Array) => stripFamdPayload(new TextDecoder().decode(bytes))
    if (entry.view.kind === 'folder') {
      const scan = await host.scan()
      const onDisk = new Set(scan.map((file) => file.path))
      const mine: string[] = []
      const theirs: string[] = []
      /** The files that are there exactly as the share has them. */
      const certain = new Set(tidied?.own.map(({ archive }) => archive))
      for (const base of Object.values(files)) {
        const path = this.pathFor(root.dir, base.rel)
        const same = onDisk.has(path) && await this.hashOf(host, path) === base.sha256
        if (same) certain.add(path)
        if (same && isText(path) && !hasOwnText(visible(await host.read(path)))) continue
        theirs.push(`${base.rel}\n${base.sha256}`)
        if (same) mine.push(`${base.rel}\n${base.sha256}`)
      }
      const whole = [...this.listLocal(entry, scan, Infinity, []).values()].map(({ path }) => (certain.has(path) ? '' : path))
      return proveShareSource(known, source, mine, async () => theirs, tidied && { mine: whole, page: async () => [], tidied: tidied.source })
        .then((proven) => (!proven.ok ? { ...proven, source: known } : proven.tidied ? { ok: true as const, source: proven.source, files: [...certain] } : { ok: true as const, source: proven.source }))
    }
    const shared = this.archiveOfShare(entry) ?? entry.view.sourcePath!
    const fileId = await fileIdFor(entry.keys, originalPath(basename(shared)))
    const path = source.archive ?? shared
    const bytes = await host.read(path)
    const isArchive = /\.fanote$/iu.test(shared)
    const printOf = async (content: Uint8Array) => (isText(shared) ? notePrint({ text: visible(content) }) : sha256Hex(content))
    const mine = isArchive ? source.created ?? ''
      : source.archive ? await notePrint({ text: stripFamdPayload(await window.fanotes.readFile(readPath)) })
        : await printOf(bytes)
    return proveShareSource(known, source, [mine], async () => {
      if (path === shared && files[fileId]?.sha256 === await sha256Hex(bytes)) return [mine]
      const key = `${entry.view.id}\n${fileId}`
      const page = this.pages.get(key)
      if (page && Date.now() - page.at < PAGE_KNOWN_MS) return [page.print]
      // No such file there is an answer: it proves nothing.
      const download = await this.api.shareDownload(session, entry.view.id, fileId).catch((error: unknown) => {
        if (error instanceof SyncApiError && error.status === 404) return { deleted: true as const }
        throw error
      })
      let print = ''
      if (!('deleted' in download)) {
        const theirs = await decryptBytes(entry.keys, fileId, download.blob)
        if (isArchive) {
          const { openFanote } = await import('../fanote/archive')
          print = (await openFanote(theirs)).manifest.created
        } else print = await printOf(theirs)
      }
      this.pages.set(key, { at: Date.now(), print })
      return [print]
    })
  }

  /** Whether any own share waits for its note (its notice can go only when `recheck` finds it again). */
  standsStill() { return this.standing.size > 0 }

  /** The tree changed: a share whose note was replaced stands still at once (and leaves its live session), one that is back goes on. */
  async recheck(path?: string) {
    const cycle = this.cycle()
    if (!shareSourceLookup() || !cycle) return
    for (const entry of [...this.opened.values()]) {
      const { id, role, status, vault } = entry.view
      if (role !== 'owner' || vault !== 'here' || (status !== 'accepted' && status !== 'pending') || !this.openable(entry)) continue
      if (path !== undefined && !this.noteRootFor(entry, path)) continue
      const before = this.standing.get(id)
      await this.gate(cycle, entry)
      if (!cycle.current()) return
      if (this.opened.get(id)?.title !== entry.title) continue
      if (before !== this.standing.get(id)) void this.syncShare(id)
    }
  }

  /**
   * Another note is about to be shown at this path: the shares of the old one stand still, and leave its live session, until
   * `recheck` has found their own note there again. A shared folder goes on: whatever lies in it belongs to it.
   */
  leaveNote(path: string) {
    let left = false
    for (const entry of this.opened.values()) {
      const { id, role, kind } = entry.view
      if (!shareSourceLookup() || role !== 'owner' || kind === 'folder' || this.standing.has(id) || !this.noteRootFor(entry, path)) continue
      this.standing.set(id, 'unchecked')
      this.closeLive(id)
      left = true
    }
    if (left) this.set({})
  }

  /**
   * A note or folder was moved, renamed or deleted in the app (`file`: the entry on disk): a new one at its path must not follow
   * its shares. An archive is recognised by itself. Returns the shares, for `foundSources` (undo). A shared folder it lies in
   * takes the change along (`to`, `inside`, `there`: see movedInFolder). A share that rests in this vault has nothing at that path.
   */
  loseSources(change: { path: string; file: string; to?: string; inside?: readonly string[]; there?: FoldersThere }): string[] {
    if (!this.listed) { this.keepForLater(change); return [] }
    const cycle = this.cycle()
    if (!cycle) return []
    const changed = this.followInFolders(cycle, change)
    const ids = this.loseNotes(cycle, change)
    if (ids.length || changed) void this.save(cycle)
    return ids
  }

  /** The own shared folders that follow what the app changes in them: looked into right before that (`lookIntoFolders`). */
  sharedFolders(): FolderMemory[] {
    return [...this.opened.values()].flatMap((entry) => {
      const { id, role, vault, sourcePath } = entry.view
      const held = this.sourceOf(entry)?.held
      return role === 'owner' && vault === 'here' && sourcePath && held && !isDoubt(this.standing.get(id)) ? [{ root: sourcePath, held }] : []
    })
  }

  /**
   * Which share the note belongs to is not known yet, but a new note of its name must not go out later. (Notes in shared folders need
   * no such care: what is missing there is seen, and a new note in the folder belongs to it.)
   */
  private keepForLater({ path, file }: { path: string; file: string }) {
    const { host, stateId, persisted } = this
    if (!host || !stateId || !persisted || !shareSourceLookup() || !Object.keys(persisted.shares).length) return
    persisted.early = [...(persisted.early ?? []).filter((item) => item.path !== path || item.file !== file), { path, file }]
    void host.writeState(stateId, storeShares(persisted)).catch(() => undefined)
  }

  /** The shares of single loose notes at the path: their note is gone. */
  private loseNotes(cycle: Cycle, change: { path: string; file: string }): string[] {
    const ids: string[] = []
    for (const entry of this.opened.values()) {
      const source = this.sourceOf(entry)
      if (entry.view.role !== 'owner' || entry.view.vault !== 'here' || !entry.view.sourcePath || source?.archive || source?.gone || !isSourceAt(entry.view.sourcePath, source, change.path, change.file)) continue
      this.localFor(cycle, entry.view.id).source = { ...source, gone: true }
      this.closeLive(entry.view.id)
      ids.push(entry.view.id)
    }
    return ids
  }

  /**
   * The memory of every own shared folder the change lies in. Not while the share stands still because its folder is not certain or
   * not there, or rests: what is renamed or deleted in the folder of that name now need not be what is remembered, and a memory
   * without notes would take any folder for the shared one.
   */
  private followInFolders(cycle: Cycle, change: { path: string; file: string; to?: string; inside?: readonly string[]; there?: FoldersThere }) {
    let changed = false
    for (const entry of this.opened.values()) {
      if (entry.view.role !== 'owner' || entry.view.vault !== 'here' || !entry.view.sourcePath || isDoubt(this.standing.get(entry.view.id))) continue
      const source = this.sourceOf(entry)
      const followed = movedInFolder(entry.view.sourcePath, source, { ...change, from: change.path })
      if (followed === source) continue
      this.localFor(cycle, entry.view.id).source = followed
      changed = true
    }
    return changed
  }

  foundSources(ids: readonly string[]) {
    const cycle = this.cycle()
    if (!cycle) return
    for (const id of ids) {
      const local = cycle.persisted.shares[id]
      if (!local?.source?.gone) continue
      const { gone: _gone, ...source } = local.source
      if (Object.keys(source).length) local.source = source
      else delete local.source
    }
    if (ids.length) void this.save(cycle).then(() => this.recheck())
  }

  private async runShare(id: string) {
    const session = this.session
    const entry = this.opened.get(id)
    const cycle = this.cycle()
    if (!session || !entry || !cycle || !this.openable(entry)) return
    if (entry.view.role === 'recipient' && entry.view.status !== 'accepted') return
    const root = this.rootFor(entry)
    if (!root) return
    const generation = this.generation
    try {
      const written: string[] = []
      const removed: string[] = []
      await this.askWhoseInk(entry)
      const may = await this.gate(cycle, entry)
      if (generation !== this.generation || this.session !== session) return
      if (may !== 'stop') await this.pull(cycle, entry, root.dir, written, removed)
      if (generation !== this.generation || this.session !== session) return
      const local = this.localFor(cycle, id)
      if (may !== 'stop' && local.goesOn) {
        // Where both versions differed, the shared one has the name now and the one that lay here is a conflict copy.
        const source = await this.sourceNow(cycle, entry)
        if (!cycle.current()) return
        if (source) local.source = source
        delete local.goesOn
      }
      if (may === 'send' && this.canPush(entry)) {
        const conflicted = await this.push(cycle, entry, root.dir, generation)
        if (conflicted && cycle.current()) await this.pull(cycle, entry, root.dir, written, removed)
      }
      await this.save(cycle)
      if (!cycle.current()) return
      if (written.length || removed.length) this.hooks.onApplied?.({ written, removed })
      const paused = this.standing.get(id)
      const problem = paused ? sharePauseLabel(paused) : this.oversized.get(id) ?? null
      if (entry.view.problem !== problem) this.patchView(id, { problem })
    } catch (error) {
      // Overtaken by a vault switch or a sign-out. What was written until then is remembered for the vault it was written in.
      if (!cycle.current()) { await this.save(cycle).catch(() => undefined); return }
      if (error instanceof SyncApiError && (error.status === 404 || error.status === 403)) {
        // Revoked or no longer allowed: the next listing settles it.
        void this.refresh()
        return
      }
      if (error instanceof SyncApiError && error.unauthorized) { void this.engine.sessionRejected(session); return }
      this.patchView(id, { problem: error instanceof Error ? error.message : 'Diese Freigabe konnte nicht abgeglichen werden.' })
    }
  }

  /** Looks at a share again after `ms`. One timer per share, the earliest one asked for: a pass that waits never adds a second. */
  private syncShareIn(id: string, ms: number) {
    const at = Date.now() + ms
    const pending = this.shareTimers.get(id)
    if (pending && pending.at <= at) return
    if (pending) window.clearTimeout(pending.timer)
    this.shareTimers.set(id, { at, timer: window.setTimeout(() => { this.shareTimers.delete(id); void this.syncShare(id) }, ms) })
  }

  private patchView(id: string, patch: Partial<UserShareView>) {
    const entry = this.opened.get(id)
    if (!entry) return
    entry.view = { ...entry.view, ...patch }
    this.set({ shares: this.snapshot.shares.map((view) => (view.id === id ? entry.view : view)) })
  }

  private async pull(cycle: Cycle, entry: Opened, dir: string, written: string[], removed: string[]) {
    // After every wait the next file call of `host` ends the pull when another vault is open.
    const { host, session } = cycle
    const local = this.localFor(cycle, entry.view.id)
    const page = await this.api.shareChanges(session, entry.view.id, local.cursor)
    if (!cycle.current()) return
    // Files held back earlier are looked at again every time: the path may be free now.
    const heldAgain = Object.entries(local.held ?? {}).filter(([id]) => !page.entries.some((candidate) => candidate.id === id))
    if (!page.entries.length && !heldAgain.length) {
      local.cursor = Math.max(local.cursor, page.rev)
      return
    }
    const scan = await host.scan()
    const byPath = new Map(scan.map((file) => [file.path, file]))
    // Each share has its own relative namespace. Keep its local bases and write
    // guards in disk names, but address the same file and live room on every OS.
    const prefix = dir ? dir + '/' : ''
    const mapped = this.engine.usesWindowsNames() ? new WindowsNames([
      ...Object.values(local.files).map((file) => file.rel),
      ...scan.filter((file) => file.path.startsWith(prefix)).map((file) => file.path.slice(prefix.length)),
    ]) : null
    // Every name on disk under one key: a path that is taken under another spelling is taken.
    const byFold = new Map<string, string[]>()
    const track = (path: string) => { const key = foldName(path); byFold.set(key, [...(byFold.get(key) ?? []), path]) }
    for (const file of scan) track(file.path)
    const takenBy = (path: string) => byFold.get(foldName(path)) ?? []
    let deferred = false
    /** A session that just ended: looked at again soon. */
    let waits = 0
    this.waitingFiles.delete(entry.view.id)
    const wait = (path: string, left: LiveRevisions) => {
      if (!cycle.current()) return
      waits = Math.max(waits, left.settlesIn)
      this.waitingFiles.set(entry.view.id, (this.waitingFiles.get(entry.view.id) ?? new Set()).add(path))
    }
    const pending = [
      ...page.entries,
      ...heldAgain.map(([id, held]) => ({ id, revision: held.revision, deleted: false, retry: held.rel })),
    ] as Array<(typeof page.entries)[number] & { retry?: string }>
    for (const remote of pending) {
      const base = local.files[remote.id]
      if (base && base.revision >= remote.revision) continue
      if (remote.retry !== undefined && !base && takenBy(this.pathFor(dir, remote.retry)).length) continue
      if (remote.deleted) {
        if (local.held?.[remote.id]) delete local.held[remote.id]
        if (local.copies?.[remote.id]) delete local.copies[remote.id]
        if (local.kept?.[remote.id]) delete local.kept[remote.id]
        if (base && this.isOtherNote(entry, base.rel)) continue
        if (base) {
          const path = this.pathFor(dir, base.rel)
          const current = byPath.get(path)
          // A local edit that the owner's delete never saw is kept as a plain local file.
          // The scan above may be older than a save made while entries were downloaded: the file itself decides.
          if (current && await this.hashOf(host, path) !== base.sha256) {
            delete local.files[remote.id]
            continue
          }
          if (this.hooks.isPathBusy?.(path)) { deferred = true; continue }
          if (current) {
            try {
              await host.remove(path, undefined, { sha256: base.sha256 })
            } catch (error) {
              if (!isStaleWrite(error)) throw error
              // Saved since it was read a moment ago: kept as a plain local file, as above.
              delete local.files[remote.id]
              continue
            }
            removed.push(path)
            // The friend deleted it: the folder is still the shared one, however little is left.
            // (It was the very file of the last sync, so it is the one that is remembered.)
            const { sourcePath } = entry.view
            this.followInFolders(cycle, { path, file: path, ...(sourcePath ? { there: new Map([[sourcePath, local.source?.held ?? '']]) } : {}) })
          }
          delete local.files[remote.id]
        }
        continue
      }
      if (base && this.isLiveOrJoining(entry.view.id, this.pathFor(dir, base.rel))) {
        // Written without the session (its writer was not in it): the session takes the text in.
        await this.readIntoLive(cycle, entry, this.pathFor(dir, base.rel), remote, false)
        deferred = true
        continue
      }
      const download = await this.api.shareDownload(session, entry.view.id, remote.id)
      if ('deleted' in download) { delete local.held?.[remote.id]; delete local.copies?.[remote.id]; continue }
      const meta = await decryptMeta(entry.keys, remote.id, download.meta)
      if (!relIsSafe(meta.path, false) || (await fileIdFor(entry.keys, meta.path)) !== remote.id) continue
      if (mapped) meta.path = base && originalPath(base.rel).normalize('NFC') === meta.path.normalize('NFC')
        ? base.rel : mapped.local(meta.path)
      // The owner's own other note with the same name is not this share's: a friend's old copy never overwrites it
      // (it stays in the share and on the friend's side, and is looked at again on every pull). A file with nothing of
      // the owner's at its name, in any spelling, arrives.
      const hold = () => { local.held = { ...(local.held ?? {}), [remote.id]: { revision: download.revision, rel: meta.path } } }
      if (this.isOtherNote(entry, meta.path) && takenBy(this.pathFor(dir, meta.path)).length) {
        hold()
        continue
      }
      const copyRecord = local.copies?.[remote.id]
      // A copy that was written for exactly this revision is not written again (a page that is read again, another file of
      // the page that waits).
      if (copyRecord && copyRecord.revision >= download.revision && !(local.files[remote.id])) continue
      const plain = await decryptBytes(entry.keys, remote.id, download.blob)
      if (await sha256Hex(plain) !== meta.sha256) throw new Error('Eine geteilte Datei ist beschädigt angekommen.')
      const path = this.pathFor(dir, meta.path)
      if (this.hooks.isPathBusy?.(path)) { deferred = true; continue }
      // A note that is open for live editing is the live state's to write: the shared file will
      // match it once the session ends, and a pull now would only produce a conflict copy.
      if (this.isLiveOrJoining(entry.view.id, path)) { deferred = true; continue }
      const mtime = meta.mtimeMs || (this.hooks.now?.() ?? Date.now())
      // A file that cannot be written (a name the system refuses, a full disk) does not stop the others: it is kept as held
      // (shown quietly in the share list) and tried again on the next pull.
      // `sha256`: the file this was decided on (null: there was none). A save that got in between, also of an open .fanote
      // that was only packed now, is not written over: 'stale', and the next pull looks again.
      const tryWrite = async (target: string, bytes: Uint8Array, at: number, sha256: string | null) => {
        try { return await host.write(target, bytes, at, undefined, { sha256 }) } catch (error) {
          if (!cycle.current()) throw error
          if (isStaleWrite(error)) return 'stale' as const
          console.warn('[shares] a shared file could not be written', error instanceof Error ? error.message : error)
          return null
        }
      }
      const existing = byPath.get(path)
      if (!existing && takenBy(path).length) {
        // The name is taken under another spelling (case or Unicode form): never written over. What arrived becomes a
        // conflict copy like any file both sides changed. One record per file: the same revision is not copied again, a
        // newer one replaces the earlier copy only while that is exactly as written; a copy somebody worked on is left alone.
        let target = ''
        const again = copyRecord && byPath.has(copyRecord.path) && !this.hooks.isPathBusy?.(copyRecord.path) && await this.hashOf(host, copyRecord.path).catch(() => '') === copyRecord.sha256
        if (again) target = copyRecord.path
        else target = this.conflictPath(path, byPath, (candidate) => takenBy(candidate).length > 0)
        const result = await tryWrite(target, plain, mtime, again ? copyRecord.sha256 : null)
        if (result === 'stale') { deferred = true; continue }
        if (!result) { hold(); continue }
        if (!byPath.has(target)) track(target)
        byPath.set(target, result)
        written.push(target)
        local.copies = { ...(local.copies ?? {}), [remote.id]: { revision: download.revision, path: target, sha256: meta.sha256 } }
        delete local.held?.[remote.id]
        continue
      }
      let seen: string | null = null
      let keptNow = ''
      if (existing) {
        // Never trust the scan's size and mtime here: it was taken before the downloads, and a save since then
        // would be replaced without a conflict copy.
        const left = this.canPush(entry) ? this.liveRevisions.get(`${entry.view.id}\n${path}`) : undefined
        const settling = left?.settling === true
        // The session ended a moment ago: its last text may still have to be packed into the archive here.
        if (left && settling && /\.fanote$/iu.test(path) && !await (this.hooks.prepareFiles?.([path]) ?? Promise.resolve()).then(() => true, () => false)) { wait(path, left); continue }
        const currentHash = await this.hashOf(host, path)
        seen = currentHash
        if (currentHash === meta.sha256) {
          local.files[remote.id] = { rel: meta.path, revision: download.revision, sha256: meta.sha256, size: existing.size, mtimeMs: existing.mtimeMs, live: meta.live ?? '' }
          if (left) await this.rememberSaved(left, path, plain)
          delete local.held?.[remote.id]
          delete local.copies?.[remote.id]
          continue
        }
        let newer = false
        if (left) {
          const text = this.isLiveText(left, path) ? decodeText(await host.read(path)) : null
          const own = currentHash !== base?.sha256
          const order = text === null || left.knows(remote.id, download.revision) ? null : left.compare(meta.live, decodeText(plain), text)
          newer = order === 'there'
          if (own && (order === 'here' || left.covers(remote.id, download.revision, text))) {
            // The session that just ended had this revision in it, and so has the file here: it is uploaded on top, no copy.
            local.files[remote.id] = { rel: meta.path, revision: download.revision, sha256: meta.sha256, size: -1, mtimeMs: -1, live: meta.live ?? '' }
            continue
          }
          // The last save of the session here, or the next one of somebody who is still in it, decides. If neither comes in time
          // the file is handled like any other below: with a copy.
          if (settling && meta.live === left.room && (own ? !newer : text !== null && !left.isLast(text))) { wait(path, left); continue }
        }
        // `newer`: others went on in the session after it ended here, and their text holds all of this one.
        if (!newer && (!base || currentHash !== base.sha256)) {
          // Both sides changed it: the shared version takes the path, the local one is kept next to it.
          const made = local.kept?.[remote.id]
          // A copy of exactly this local text was made before (the shared file could not be written then): once is enough, whatever
          // shared revision it was made for. If it is gone or does not hold this text, the local text has no copy: write one again.
          const copyHolds = made && byPath.has(made.path) && await this.hashOf(host, made.path).catch(() => '') === currentHash
          if (!copyHolds) {
            const copy = this.conflictPath(path, byPath, (candidate) => takenBy(candidate).length > 0)
            const here = await host.read(path)
            const kept = await sha256Hex(here) === currentHash ? await tryWrite(copy, here, existing.mtimeMs, null) : 'stale'
            if (kept === 'stale') { deferred = true; continue }
            if (!kept) { hold(); continue }
            keptNow = copy
            byPath.set(copy, existing)
            track(copy)
            written.push(copy)
            local.kept = { ...(local.kept ?? {}), [remote.id]: { revision: download.revision, localSha: currentHash, path: copy } }
          }
        }
      }
      const result = await tryWrite(path, plain, mtime, seen)
      if (result === 'stale') {
        deferred = true
        // The copy made above holds a text that is outdated by now: the next pull makes one of the new text.
        if (keptNow && await host.remove(keptNow, undefined, { sha256: seen }).then(() => true, () => false)) {
          byPath.delete(keptNow)
          written.splice(written.lastIndexOf(keptNow), 1)
          delete local.kept?.[remote.id]
        }
        continue
      }
      if (!result) { hold(); continue }
      if (!byPath.has(path)) track(path)
      byPath.set(path, result)
      written.push(path)
      local.files[remote.id] = { rel: meta.path, revision: download.revision, sha256: meta.sha256, size: result.size, mtimeMs: result.mtimeMs, live: meta.live ?? '' }
      // Only now, with the file written and recorded, is it no longer held.
      delete local.held?.[remote.id]
      delete local.copies?.[remote.id]
      delete local.kept?.[remote.id]
    }
    if (!cycle.current()) return
    // A save, here or by the others, starts a sync by itself: only the end of the wait needs a timer.
    if (this.waitingFiles.has(entry.view.id)) { deferred = true; this.syncShareIn(entry.view.id, waits + 20) }
    if (!deferred) local.cursor = Math.max(local.cursor, page.rev)
    this.showHeld(entry.view.id, Object.keys(local.held ?? {}).length)
  }

  private showHeld(id: string, count: number) {
    const entry = this.opened.get(id)
    if (entry && (entry.view.held ?? 0) !== count) this.patchView(id, { held: count })
  }

  private pathFor(dir: string, rel: string) {
    return dir ? `${dir}/${rel}` : rel
  }

  private conflictPath(path: string, existing: Map<string, SyncScanEntry>, taken: (path: string) => boolean = () => false) {
    const dot = path.lastIndexOf('.')
    const hasExtension = dot > path.lastIndexOf('/') + 1
    const stem = hasExtension ? path.slice(0, dot) : path
    const extension = hasExtension ? path.slice(dot) : ''
    const stamp = new Date(this.hooks.now?.() ?? Date.now()).toISOString().slice(0, 16).replace('T', ' ').replace(':', '-')
    let candidate = `${stem} (Konflikt ${stamp})${extension}`
    for (let index = 2; existing.has(candidate) || taken(candidate); index += 1) candidate = `${stem} (Konflikt ${stamp} ${index})${extension}`
    return candidate
  }

  private async hashOf(host: SyncHostApi, path: string) {
    return sha256Hex(await host.read(path))
  }

  /** Returns true when the server held a newer version of something that was uploaded (a pull should follow). */
  private async push(cycle: Cycle, entry: Opened, dir: string, generation: number): Promise<boolean> {
    const { host, session } = cycle
    const stale = () => generation !== this.generation || !cycle.current()
    const local = this.localFor(cycle, entry.view.id)
    const scan = await host.scan()
    const maxBytes = shareFileLimit(await this.uploadLimits())
    const oversized: string[] = []
    let damaged = false
    const files = this.listLocal(entry, scan, maxBytes, oversized)
    let conflicted = false
    let besides: Set<string> | null = null
    const noteBeside = (famd: string) => {
      besides ??= new Set(scan.filter((file) => /\.(?:md|markdown|pdf)$/iu.test(file.path)).map((file) => foldName(stripNoteExtension(file.path))))
      return besides.has(foldName(stripNoteExtension(famd)))
    }
    const copyHashes = new Map(Object.values(local.copies ?? {}).map((copy) => [copy.path, copy.sha256]))
    for (const [rel, file] of files) {
      if (stale()) return false
      const fileId = await fileIdFor(entry.keys, originalPath(rel))
      const base = local.files[fileId]
      // Two Unicode forms or a manually copied alias can have the same server ID.
      // Never use the first file's revision to replace it with the second.
      if (base && base.rel !== rel && files.has(base.rel)) continue
      const path = this.pathFor(dir, rel)
      const key = `${entry.view.id}\n${path}`
      const live = this.liveRevisions.get(key)
      const confirm = live?.mustConfirm(fileId) === true
      if (base && base.size === file.size && base.mtimeMs === file.mtimeMs && !confirm) continue
      if (this.waitingFiles.get(entry.view.id)?.has(path) || this.joiningPaths.has(key)) continue
      // Open with the pen out and everything saved: what the other side never got goes out all the same, else there is nothing to open there.
      const first = this.hooks.isPathBusy?.(path) === true
      if (first && (base || !await this.isFirstUpload(cycle, entry, fileId, path))) continue
      if (this.checked.get(entry.view.id)?.has(path) === false) continue
      const isArchive = /\.fanote$/iu.test(rel)
      // An archive that is locked or not there for a moment holds up no other file of the share.
      const bytes = await host.read(path).catch((error: unknown) => { if (isArchive) return null; throw error })
      if (!bytes || (isArchive && !bytes.length)) { damaged = true; continue }
      if (!bytes.length && file.size > 0) throw new Error(sharePauseLabel('unreadable'))
      const sha = await sha256Hex(bytes)
      // A copy this device wrote for a file whose name was taken under another spelling is not its own file until somebody
      // changes it: it is not sent back (the owner would get a duplicate of their own).
      if (copyHashes.get(path) === sha) continue
      if (base && base.sha256 === sha && !confirm) {
        local.files[fileId] = { ...base, size: file.size, mtimeMs: file.mtimeMs }
        continue
      }
      // Cut off or damaged (a sync or a copy that is not done yet): the other side keeps the last whole version of this file.
      // A `.famd` of a later app version is whole and goes along.
      if (/\.famd$/iu.test(rel) ? famdBytesDamaged(bytes, noteBeside(path)) : noteSyncKind(rel, bytes) === 'unreadable') { damaged = true; continue }
      // Replaced while it was read: not sent.
      if (await this.gate(cycle, entry) !== 'send' || stale()) return false
      // Its handwriting can have become that of another file since it was asked for (askWhoseInk).
      if (/\.famd$/iu.test(rel) && await this.isInkOfAnother(entry)) continue
      // Drawn on while it was read: the save that follows starts another pass.
      if (first && this.hooks.hasUnsaved?.(path) !== false) continue
      const text = live && this.isLiveText(live, path) ? decodeText(bytes) : null
      const blob = await encryptBytes(entry.keys, fileId, bytes)
      // The server gets the checksum of what it stores. That of the readable file is inside the encrypted metadata.
      const blobSha = await sha256Hex(blob)
      const inside = live && text === null ? await noteTextOf(path, bytes) : null
      const origin = live?.origin(text, inside) ?? ''
      const meta = await encryptMeta(entry.keys, fileId, { path: originalPath(rel), mtimeMs: file.mtimeMs, size: bytes.length, sha256: sha, live: origin })
      try {
        const revision = await this.api.shareUpload(session, entry.view.id, fileId, base?.revision ?? 0, meta, blobSha, blob)
        if (text !== null) live?.addSynced(text)
        live?.uploaded(fileId, origin)
        local.files[fileId] = { rel, revision, sha256: sha, size: file.size, mtimeMs: file.mtimeMs, own: true, live: origin }
        if (live) await this.rememberSaved(live, path, bytes)
      } catch (error) {
        if (error instanceof SyncApiError && error.conflict) {
          // Somebody else put this file into the share in this moment: from here on it waits like any other open note.
          if (first) continue
          // The join began during this upload: it is looked at again when the join has ended.
          if (this.joiningPaths.has(`${entry.view.id}\n${path}`)) continue
          // Both people write the same merged text while a note is live; the second upload only needs the newer base.
          if (this.livePaths.has(`${entry.view.id}\n${path}`) && await this.rebaseLive(cycle, entry, fileId, sha, rel, file, local, blob, blobSha, meta, path, text, origin, bytes)) continue
          conflicted = true
          continue
        }
        if (error instanceof SyncApiError && error.tooLarge) {
          // Refused as too large (by the server, or the proxy's HTML page): reported, and the other files go on.
          oversized.push(rel)
          continue
        }
        throw error
      }
    }
    if (oversized.length) this.oversized.set(entry.view.id, shareTooLargeMessage(oversized, maxBytes))
    else if (damaged) this.oversized.set(entry.view.id, sharePauseLabel('unreadable'))
    else this.oversized.delete(entry.view.id)
    // A file that was synced and is now gone locally becomes a delete. If the whole folder vanished (moved, or a drive
    // that is not mounted), nothing is deleted: that is not an intent to remove the shared content.
    const known = Object.entries(local.files)
    // A note share only lists the note and its twin, but the pull also writes what the other side added next to
    // them (a conflict copy of the recipient). That file is outside the list, not gone: removing it from the share
    // would take the recipient's copy away on their side too.
    const onDisk = new Set(scan.map((file) => file.path))
    // A legacy note that a .fanote archive replaced here is not gone for the share: shares stay in the legacy format
    // (docs/FANOTE_FORMAT.md 9), so removing it would delete the note on the other side.
    // A linked folder or drive that is not reachable right now has no files in the scan: that is not a delete.
    const offline = await (host.unavailable?.() ?? Promise.resolve([] as string[])).catch(() => ['']) 
    const unreachable = (path: string) => offline.some((folder) => folder === '' || path === folder || path.startsWith(`${folder}/`))
    const missing = known.filter(([, base]) => !files.has(base.rel) && !onDisk.has(this.pathFor(dir, base.rel)) && !replacedByArchive(this.pathFor(dir, base.rel), onDisk) && !this.isOtherNote(entry, base.rel) && !unreachable(this.pathFor(dir, base.rel)))
    // Only while other files of the share are still found: a share whose whole source is gone looks the same when the
    // last file was deleted and when the note or folder was renamed, moved or its drive unmounted. A rename is not
    // told apart here, so the recipients keep their copy instead of losing it (nothing is lost; a deleted last
    // file simply stays in the share).
    if (missing.length && files.size > 0) {
      for (const [fileId, base] of missing) {
        if (stale()) return conflicted
        try {
          await this.api.shareRemoveFile(session, entry.view.id, fileId, base.revision)
          delete local.files[fileId]
        } catch (error) {
          if (error instanceof SyncApiError && error.conflict) { conflicted = true; continue }
          if (error instanceof SyncApiError && error.status === 404) { delete local.files[fileId]; continue }
          throw error
        }
      }
    }
    return conflicted
  }

  /**
   * Whether an open note with nothing unsaved was never in this share, as the server says: also a deleted file is still in its list,
   * and that one is not brought back here. Without an answer the pass ends, and nothing is sent.
   */
  private async isFirstUpload(cycle: Cycle, entry: Opened, fileId: string, path: string) {
    if (this.hooks.hasUnsaved?.(path) !== false) return false
    const { entries } = await this.api.shareChanges(cycle.session, entry.view.id, 0)
    return !entries.some((file) => file.id === fileId)
  }

  private isLiveText(live: LiveRevisions, path: string) {
    return live.note.path === path && /\.(md|markdown)$/iu.test(path) && !this.hooks.archiveOf?.(path)
  }

  /**
   * A newer revision of a live note's file is on the server: the session learns what is in it. A text that was written without
   * the session is merged into it; what cannot be merged is kept as a conflict copy when `copy` asks for it (before the
   * session's file takes its place). A note that is only being joined is left alone.
   */
  private async readIntoLive(cycle: Cycle, entry: Opened, path: string, remote: { id: string; revision: number; meta: string | null }, copy: boolean, stop?: () => boolean) {
    const { host, session } = cycle
    const live = this.liveRevisions.get(`${entry.view.id}\n${path}`)
    if (!live || live.note.closed || this.standing.has(entry.view.id) || !cycle.current() || !this.canPush(entry) || live.knows(remote.id, remote.revision)) return
    // From the session: it is in the room already, nothing to fetch.
    if (remote.meta && (await decryptMeta(entry.keys, remote.id, remote.meta)).live === live.room) {
      if (!live.note.closed) live.read(remote.id, remote.revision, live.room, null, null)
      return
    }
    const isText = this.isLiveText(live, path)
    // An archive: its text goes into the session as well. What else is in it (handwriting) is not merged here: it is kept as a copy.
    const inArchive = !isText && live.note.path !== null && this.hooks.archiveOf?.(live.note.path) === path
    if (!isText && !copy && (!inArchive || live.readText(remote.id, remote.revision))) return
    if (!cycle.current()) return
    const wait = stop ? 0 : live.waitFor(remote.id, remote.revision)
    if (wait > 0) {
      this.syncShareIn(entry.view.id, wait + 20)
      return
    }
    const download = await this.api.shareDownload(session, entry.view.id, remote.id)
    if ('deleted' in download) return
    const meta = await decryptMeta(entry.keys, remote.id, download.meta)
    const bytes = await decryptBytes(entry.keys, remote.id, download.blob)
    if (await sha256Hex(bytes) !== meta.sha256) throw new Error('Eine geteilte Datei ist beschädigt angekommen.')
    let base: string | null = null
    if (isText) {
      const last = this.localFor(cycle, entry.view.id).files[remote.id]?.sha256
      const current = await host.read(path).then(decodeText, () => null)
      for (const text of [...live.syncedTexts, current, await this.liveMemories.get(live)?.common() ?? null]) {
        if (base === null && text !== null && await sha256Hex(new TextEncoder().encode(text)) === last) base = text
      }
    }
    const archived = inArchive && !live.readText(remote.id, download.revision) ? await noteTextOf(path, bytes) : null
    if (archived !== null) {
      const last = this.localFor(cycle, entry.view.id).files[remote.id]?.sha256
      base = live.archiveText(last)
      const current = base === null ? await host.read(path).catch(() => null) : null
      if (current && await sha256Hex(current) === last) base = await noteTextOf(path, current)
      base ??= await this.liveMemories.get(live)?.common() ?? null
    }
    // From here to the merge without a wait: another pass may have read the same revision, or the session ended.
    if (stop?.() || this.standing.has(entry.view.id) || !cycle.current() || live.note.closed || live.knows(remote.id, download.revision)) return
    if (archived !== null) live.readArchive(remote.id, download.revision, meta.live, archived, base)
    if (!isText && !copy) return
    if (live.read(remote.id, download.revision, meta.live, isText ? decodeText(bytes) : null, base) || !copy) return
    const target = this.conflictPath(path, new Map((await host.scan()).map((file) => [file.path, file])))
    await host.write(target, bytes, meta.mtimeMs || (this.hooks.now?.() ?? Date.now()))
    live.copied(remote.id, download.revision)
    this.hooks.onApplied?.({ written: [target], removed: [] })
  }

  /** Before a join is handed out: a revision of the note's text that came to the server without the session is in it. */
  private async readBeforeLive(cycle: Cycle, entry: Opened, info: LiveNoteInfo, path: string, stop: () => boolean) {
    const local = this.localFor(cycle, entry.view.id)
    const archive = this.hooks.archiveOf?.(path) ?? null
    const fileId = await fileIdFor(entry.keys, originalPath(archive ? this.archiveRel(archive, info) : info.rel))
    const base = local.files[fileId]
    if (!base) return
    const page = await this.api.shareChanges(cycle.session, entry.view.id, local.cursor)
    const remote = page.entries.find((candidate) => candidate.id === fileId)
    if (remote && !remote.deleted && remote.revision > base.revision) await this.readIntoLive(cycle, entry, archive ?? path, remote, false, stop)
  }

  /**
   * A live note's upload was behind: take the server's revision as the base. If the server already holds the same text nothing
   * is uploaded. Otherwise the file is written over it, but only when nothing of that revision is lost: it came from the
   * session, was merged into it (and the file has it), or is kept as a copy. Until then the upload waits for the next save.
   */
  private async rebaseLive(cycle: Cycle, entry: Opened, fileId: string, sha: string, rel: string, file: SyncScanEntry, local: ShareLocal, blob: Uint8Array, blobSha: string, meta: string, path: string, text: string | null, origin: string, bytes: Uint8Array) {
    const { session } = cycle
    const page = await this.api.shareChanges(session, entry.view.id, 0)
    const remote = page.entries.find((candidate) => candidate.id === fileId)
    if (!remote) return false
    const same = !remote.deleted && await sharedSha(entry.keys, remote) === sha
    if (!cycle.current()) return true
    if (same) {
      const written = remote.meta ? await decryptMeta(entry.keys, remote.id, remote.meta).then((value) => value.live ?? '', () => undefined) : undefined
      if (!cycle.current()) return true
      local.files[fileId] = { rel, revision: remote.revision, sha256: sha, size: file.size, mtimeMs: file.mtimeMs, own: true, live: written }
      const live = this.liveRevisions.get(`${entry.view.id}\n${path}`)
      if (live) await this.rememberSaved(live, path, bytes)
      return true
    }
    if (!remote.deleted) {
      await this.readIntoLive(cycle, entry, path, remote, true)
      if (!cycle.current()) return true
      if (!this.liveRevisions.get(`${entry.view.id}\n${path}`)?.covers(fileId, remote.revision, text)) return true
    }
    // Refused once and prepared before that: whether it may still go out is asked again.
    if (await this.gate(cycle, entry) !== 'send' || !cycle.current()) return true
    try {
      const revision = await this.api.shareUpload(session, entry.view.id, fileId, remote.revision, meta, blobSha, blob)
      if (text !== null) this.liveRevisions.get(`${entry.view.id}\n${path}`)?.addSynced(text)
      local.files[fileId] = { rel, revision, sha256: sha, size: file.size, mtimeMs: file.mtimeMs, own: true, live: origin }
      const live = this.liveRevisions.get(`${entry.view.id}\n${path}`)
      if (live) await this.rememberSaved(live, path, bytes)
      return true
    } catch (error) {
      // Another upload came in between: read that one too, then try again.
      if (error instanceof SyncApiError && error.conflict) { this.notifyLocalChange(); return false }
      throw error
    }
  }

  // ── Live co-editing ─────────────────────────────────────────────────────

  private noteRootFor(entry: Opened, path: string): string | null {
    const root = this.rootFor(entry)
    if (!root) return null
    const prefix = root.dir ? `${root.dir}/` : ''
    if (prefix && !path.startsWith(prefix)) return null
    if (root.family && !root.family.has(path) && !root.logical?.has(path)) return null
    const rel = path.slice(prefix.length)
    return relIsSafe(rel, this.engine.usesWindowsNames()) ? rel : null
  }

  /** The share a vault path belongs to, when the note can be edited live (accepted; either side may read, edit permission may write). */
  liveInfoFor(path: string): LiveNoteInfo | null {
    if (!this.session || !this.identity || !/\.(md|markdown|famd)$/iu.test(path)) return null
    for (const entry of this.opened.values()) {
      const view = entry.view
      if (!this.openable(entry) || view.status !== 'accepted') continue
      const rel = this.noteRootFor(entry, path)
      if (!rel || !this.isLiveSource(entry, path)) continue
      const canWrite = view.role === 'owner' || view.permission === 'edit'
      return { shareId: view.id, rel, canWrite, role: view.role, peer: view.peer, username: this.identity.username, deviceId: this.session.deviceId }
    }
    return null
  }

  /** The note the tree shows under the path is the shared one, as far as the last look says. */
  private isLiveSource(entry: Opened, path: string) {
    if (!shareSourceLookup() || entry.view.role !== 'owner') return true
    if (this.standing.has(entry.view.id)) return false
    if (entry.view.kind === 'folder' || !this.hooks.archiveOf) return true
    return this.hooks.archiveOf(path) === (this.sourceOf(entry)?.archive ?? null)
  }

  /**
   * The right in the share that any file of the vault belongs to, PDF notes too (they have no live text session). Until
   * the server has listed the shares, the last known one. Null: not in a share, or not known.
   */
  canWriteAt(path: string): boolean | null {
    if (this.listed) {
      for (const entry of this.opened.values()) {
        const { role, status, permission } = entry.view
        if (status === 'accepted' && this.noteRootFor(entry, path)) return role === 'owner' || permission === 'edit'
      }
      return null
    }
    const account = this.engine.getSession()?.accountId
    if (!account || this.persisted?.accountId !== account) return null
    return Object.values(this.persisted.shares).find((local) => local.localRoot && path.startsWith(`${local.localRoot}/`))?.canWrite ?? null
  }

  /** The archive's path inside the share: the note's folder in the share plus the archive's own name. */
  private archiveRel(archive: string, info: LiveNoteInfo) {
    const cut = info.rel.lastIndexOf('/')
    return `${cut >= 0 ? info.rel.slice(0, cut + 1) : ''}${basename(archive)}`
  }

  /**
   * True when the note changed on this device since it was last synced with the share. A note stored as an archive
   * (the tree names it `X.md`, the share holds `X.fanote`) is judged by its archive, but only once what is typed or
   * drawn is saved and packed: an archive that still equals its synced state while the editor holds newer text is an
   * edit made here, never "unchanged" (a live session or a pull would then replace the text).
   */
  async isLocallyModified(path: string, info: LiveNoteInfo) {
    const local = this.persisted?.shares[info.shareId]
    const entry = this.opened.get(info.shareId)
    const cycle = this.cycle()
    if (!local || !entry || !cycle) return true
    const { host } = cycle
    const archive = this.hooks.archiveOf?.(path) ?? null
    if (archive && !/\.fanote$/iu.test(archive)) return true
    if (archive) {
      const base = local.files[await fileIdFor(entry.keys, originalPath(this.archiveRel(archive, info)))]
      if (!base) return true
      try {
        if (this.hooks.prepareFiles) await this.hooks.prepareFiles([archive])
        else if (this.hooks.isPathBusy?.(archive)) return true
        if (this.hooks.isPathBusy?.(archive)) return true
        return await this.hashOf(host, archive) !== base.sha256
      } catch {
        return true
      }
    }
    const base = local.files[await fileIdFor(entry.keys, originalPath(info.rel))]
    if (!base) return true
    try {
      // Typed text that is not saved yet is an edit too: the file is brought up to date before it is compared.
      if (this.hooks.prepareFiles) await this.hooks.prepareFiles([path])
      return base.own === true || await this.hashOf(host, path) !== base.sha256
    } catch {
      return true
    }
  }

  // ── What file and live document both had (for the next time the note is opened together) ──

  private async memoryId(vaultId: string, info: { shareId: string; rel: string }) {
    return sha256Hex(new TextEncoder().encode(JSON.stringify(['live-file', vaultId, info.shareId, info.rel])))
  }

  /** The text file and live document both had last. Null: not known (never written, unreadable, or of another share, path or room). */
  private async commonText(host: SyncHostApi, vaultId: string, info: { shareId: string; rel: string }, room: string): Promise<string | null> {
    try {
      const raw = await host.readState(await this.memoryId(vaultId, info))
      const found = raw ? JSON.parse(raw) as Partial<LiveMemory> : null
      return found?.v === 1 && found.share === info.shareId && found.rel === info.rel && found.room === room && typeof found.text === 'string' ? found.text : null
    } catch { return null }
  }

  /**
   * Remembers the text, but only once the live document that holds it is saved on this device: after a crash in between, the file is
   * looked at again.
   */
  private async rememberText(host: SyncHostApi, vaultId: string, info: { shareId: string; rel: string }, room: string, channel: LiveChannel, text: string) {
    // A closed channel has saved itself when it closed.
    if (!(channel.isClosed ? channel.saved : await channel.saveNow())) return
    const memory: LiveMemory = { v: 1, share: info.shareId, rel: info.rel, room, text: plainLines(text) }
    const id = await this.memoryId(vaultId, info)
    // What cannot be written is not remembered: an older text there would be wrong, no text only means "not known".
    await host.writeState(id, JSON.stringify(memory)).catch(() => host.writeState(id, null).catch(() => undefined))
  }

  /** The file of a note that is (or was a moment ago) edited live is in step with the share: if its text is one the session had, both have it. */
  private async rememberSaved(live: LiveRevisions, path: string, bytes: Uint8Array) {
    const memory = this.liveMemories.get(live)
    if (!memory) return
    const text = await noteTextOf(path, bytes)
    if (text !== null && /\.fanote$/iu.test(path)) live.archiveSynced(await sha256Hex(bytes), text)
    if (text !== null && live.had(text)) await rememberQuietly(memory.remember(text))
  }

  /** The remembered text of a session that runs here (`rememberText` and `commonText` with its share, path and room). */
  private readonly liveMemories = new WeakMap<LiveRevisions, { remember: (text: string) => Promise<void>; common: () => Promise<string | null> }>()

  /**
   * Where the note's file comes from: `unchanged` since it was last synced with the share, and `live` as in FileBase. A record of an
   * older app does not say it: then the server is asked once (null: it could not be asked). `text`: the note's text in the file.
   */
  private async fileOrigin(cycle: Cycle, entry: Opened, path: string, info: LiveNoteInfo): Promise<{ unchanged: boolean; live: string | null; text: string | null }> {
    const archive = this.hooks.archiveOf?.(path) ?? null
    const local = this.localFor(cycle, info.shareId)
    const id = await fileIdFor(entry.keys, originalPath(archive ? this.archiveRel(archive, info) : info.rel))
    const base = local.files[id]
    const bytes = base ? await cycle.host.read(archive ?? path).catch(() => null) : null
    if (!base || !bytes || await sha256Hex(bytes) !== base.sha256) return { unchanged: false, live: '', text: null }
    const text = await noteTextOf(archive ?? path, bytes)
    if (base.live === undefined) {
      const entries = await this.api.shareChanges(cycle.session, info.shareId, 0).then((page) => page.entries, () => null)
      if (!entries) return { unchanged: true, live: null, text }
      const remote = entries.find((candidate) => candidate.id === id)
      const live = remote?.meta && remote.revision === base.revision ? (await decryptMeta(entry.keys, id, remote.meta)).live ?? '' : ''
      if (local.files[id] === base) local.files[id] = { ...base, live }
      return { unchanged: true, live, text }
    }
    return { unchanged: true, live: base.live, text }
  }

  /** Whether the note is in a share that is open, or offered: the other person can have accepted before this device hears of it. */
  isShared(path: string) {
    return this.isAccepted(path) || [...this.opened.values()].some((entry) => entry.view.role === 'owner' && entry.view.status === 'pending' && this.noteRootFor(entry, path) !== null)
  }

  /** Whether the note is in a share that somebody accepted: as the server listed it, before that as it was listed last. */
  isAccepted(path: string) {
    if (this.canWriteAt(path) !== null) return true
    const account = this.engine.getSession()?.accountId
    if (this.listed || !account || this.persisted?.accountId !== account) return false
    return Object.values(this.persisted.shares).some(({ own }) => own && (own.folder ? path.startsWith(`${own.path}/`) : own.path === path || this.familyOf(own.path).has(path)))
  }

  /** Whether the note is open together in any share, being joined, or not yet closed again. */
  isLive(path: string) { return [...this.opened.keys()].some((shareId) => this.isLiveOrJoining(shareId, path)) }

  private isLiveOrJoining(shareId: string, path: string) {
    const key = `${shareId}\n${path}`
    return this.livePaths.has(key) || this.joiningPaths.has(key)
  }

  /** Takes the note's files out of the file sync (in `paths`) until the returned function is called. */
  private guardFiles(paths: Map<string, number>, shareId: string, path: string, archive: string | null) {
    const guarded = [...this.familyOf(path), ...(archive ? [archive] : [])].map((member) => `${shareId}\n${member}`)
    for (const guard of guarded) paths.set(guard, (paths.get(guard) ?? 0) + 1)
    return () => {
      for (const guard of guarded) {
        const count = (paths.get(guard) ?? 1) - 1
        if (count <= 0) paths.delete(guard)
        else paths.set(guard, count)
      }
    }
  }

  /** Calls `wake` when the note's share has live traffic or the push channel comes back. Returns the unsubscribe. */
  waitForLive(shareId: string, wake: () => void) {
    const set = this.liveWaiters.get(shareId) ?? new Set<() => void>()
    set.add(wake)
    this.liveWaiters.set(shareId, set)
    return () => { set.delete(wake) }
  }

  /**
   * Joins a shared note for live editing. `localText` is the note's text as the editor has it. Resolves with the live
   * note (text, ink, presence) or the reason it is not available, in which case the note stays a plain synced file.
   */
  /**
   * `read(path)` returns the text of exactly that note, or null when it is not known (the note is not open any more, it was
   * renamed). It is read as late as possible, after the file is saved and packed. `signal` says the join was given up.
   * A join that is given up (aborted, the note renamed or converted meanwhile, its text unknown) writes nothing to the room,
   * the outbox, the cache or the file, and ends with reason 'aborted': the caller joins again.
   */
  async openLive(path: string, read: (path: string) => string | null, signal?: AbortSignal): Promise<LiveOpenOutcome> {
    const info = this.liveInfoFor(path)
    if (!info) return { note: null, reason: 'unavailable' }
    const release = this.guardFiles(this.joiningPaths, info.shareId, path, this.hooks.archiveOf?.(path) ?? null)
    try {
      return await this.joinLive(path, read, signal)
    } finally {
      release()
      // What the file sync left alone meanwhile is looked at now, joined or not.
      void this.syncShare(info.shareId)
    }
  }

  private async joinLive(path: string, read: (path: string) => string | null, signal?: AbortSignal): Promise<LiveOpenOutcome> {
    const info = this.liveInfoFor(path)
    const session = this.session
    const entry = info ? this.opened.get(info.shareId) : null
    const cycle = this.cycle()
    if (!info || !session || !entry || !this.host || !cycle) return { note: null, reason: 'unavailable' }
    const host = this.host
    // A folder whose notes just went away waits without standing still: nobody joins then, and it is tried again.
    const stopped = async (): Promise<LiveOpenOutcome | null> => {
      const may = await this.gate(cycle, entry)
      if (!this.liveInfoFor(path)) return { note: null, reason: 'unavailable' }
      return may === 'stop' ? { note: null, reason: 'offline' } : null
    }
    const notNow = await stopped()
    if (notNow) return notNow
    const archiveAtStart = this.hooks.archiveOf?.(path) ?? null
    // The join is no longer wanted: asked after every wait and before anything is written.
    const gaveUp = () => {
      if (signal?.aborted || !cycle.current()) return true
      const now = this.liveInfoFor(path)
      if (!now || now.shareId !== info.shareId || now.rel !== info.rel) return true
      return (this.hooks.archiveOf?.(path) ?? null) !== archiveAtStart
    }
    const aborted: LiveOpenOutcome = { note: null, reason: 'aborted' }
    // Usually the text both sides had last: what the other person saves without the session is merged against it.
    const startText = archiveAtStart ? null : await cycle.host.read(path).then(decodeText, () => null)
    const perShare = (await fileIdFor(entry.keys, `live:${originalPath(info.rel)}`)).slice(0, 32)
    const room = await this.ensureRoom(cycle, entry, info, perShare, path)
    if (!room) return { note: null, reason: 'idle' }
    if (gaveUp()) return aborted
    const channelId = room.room
    const vaultId = await host.vaultId()
    const storeId = await sha256Hex(new TextEncoder().encode(`live:${vaultId}:${info.shareId}:${channelId}`))
    let revisions: LiveRevisions | null = null
    /** Texts the live document had here in earlier sessions, as short hashes. */
    let earlier: number[] = []
    const store: LiveStore = {
      load: async () => {
        const raw = await host.readState(storeId)
        if (!raw) return null
        const { fromBase64 } = await import('./crypto')
        try {
          const parsed = JSON.parse(raw) as { s: string; p: string | null; q: number; h?: unknown }
          if (Array.isArray(parsed.h)) earlier = parsed.h.filter((value): value is number => typeof value === 'number')
          return { state: fromBase64(parsed.s), pending: parsed.p ? fromBase64(parsed.p) : null, seq: parsed.q }
        } catch { return null }
      },
      save: async (record) => {
        const { toBase64 } = await import('./crypto')
        await host.writeState(storeId, JSON.stringify({ s: toBase64(record.state), p: record.pending ? toBase64(record.pending) : null, q: record.seq, h: [...new Set([...earlier, ...(revisions?.stateHashes() ?? [])])].slice(-LIVE_STATES_KEPT) }))
      },
    }
    const port: LivePort = {
      send: (body) => this.api.liveSend(this.requireSession(), info.shareId, channelId, body),
      fetch: (since) => this.api.liveFetch(this.requireSession(), info.shareId, channelId, since),
    }
    const { openLiveNote } = await import('../collab/liveNotes')
    const before = read(path)
    if (before === null || gaveUp()) return aborted
    const wasModified = await this.isLocallyModified(path, info)
    // The server was asked meanwhile, and the room gets the text now: looked at once more.
    const replaced = await stopped()
    if (replaced) return replaced
    if (gaveUp()) return aborted
    // Read after the file was saved and packed: what was typed meanwhile is part of the text and counts as an edit made here.
    const text = read(path)
    if (text === null) return aborted
    const modified = wasModified || text !== before
    // Text that came into the file without the session is not in the live document: it is merged in, against the text both had last.
    // Where the file comes from cannot be found out: no session on a guess, the note stays a plain file and it is tried again.
    const origin = await this.fileOrigin(cycle, entry, path, info)
    if (gaveUp()) return aborted
    const now = read(path)
    if (now === null) return aborted
    const base = await this.commonText(host, vaultId, info, channelId)
    if (gaveUp()) return aborted
    // What the window shows is what the file holds, and that is the last revision this device had in step with the share.
    const inStep = origin.unchanged && origin.text !== null && withoutEnd(origin.text) === withoutEnd(now)
    const file: LiveFile = { base, fromRoom: inStep && (origin.live === null ? null : origin.live === channelId), held: (value) => earlier.includes(shortHash(withoutEnd(value))) }
    const outcome = await openLiveNote({ info, port, keys: room.keys, channelId, store }, now, modified || now !== text, () => gaveUp() || read(path) === null, file)
    if (!outcome.note) return outcome
    const { note } = outcome
    note.path = path
    if (gaveUp()) { await note.close(); return aborted }
    const channels = this.liveChannels.get(info.shareId) ?? new Set<LiveChannel>()
    channels.add(note.channel)
    this.liveChannels.set(info.shareId, channels)
    const archive = this.hooks.archiveOf?.(path) ?? null
    const release = this.guardFiles(this.livePaths, info.shareId, path, archive)
    const running = new LiveRevisions(note, channelId, [startText, note.channel.cachedText])
    revisions = running
    const remember = (value: string) => this.rememberText(host, vaultId, info, channelId, note.channel, value)
    this.liveMemories.set(running, { remember, common: () => this.commonText(host, vaultId, info, channelId) })
    // The file's text is in the live document now, unless it was kept as a copy. A text the share does not have yet is not remembered:
    // the next file of somebody else would seem to have taken its lines out. It is when it is uploaded.
    if (note.diverged === null && inStep) await rememberQuietly(remember(now))
    // The sync put a newer file there while the window still showed the text before it: that one is taken in as well.
    const there = info.canWrite ? await this.fileOrigin(cycle, entry, path, info) : null
    if (there?.unchanged && there.text !== null && withoutEnd(there.text) !== withoutEnd(now) && !running.had(there.text) && !earlier.includes(shortHash(withoutEnd(there.text)))) {
      if (note.closed || gaveUp()) { await note.close(); return aborted }
      if (there.live === null || note.channel.status !== 'live') { await note.close(); return { note: null, reason: 'offline' } }
      if (there.live !== channelId) note.mergeFile(base, there.text)
      await rememberQuietly(remember(there.text))
    }
    const members = [...this.familyOf(path), ...(archive ? [archive] : [])].map((member) => `${info.shareId}\n${member}`)
    for (const member of members) this.liveRevisions.set(member, running)
    // An upload that waited for the room to catch up goes on.
    note.channel.onStatus((status) => { if (status === 'live') this.notifyLocalChange() })
    note.onClosed(() => {
      channels.delete(note.channel)
      release()
      window.setTimeout(() => { for (const member of members) if (this.liveRevisions.get(member) === running) this.liveRevisions.delete(member) }, LIVE_LEFT_MS)
      // The shared file takes over again: whatever the session wrote is uploaded now.
      this.notifyLocalChange()
      void this.syncShare(info.shareId)
    })
    // If this takes too long or fails, the file sync does it (pull, or the first upload).
    await Promise.race([
      this.readBeforeLive(cycle, entry, info, path, gaveUp).catch(() => undefined),
      new Promise((resolve) => { window.setTimeout(resolve, LIVE_READ_MS) }),
    ])
    if (gaveUp()) { await note.close(); return aborted }
    note.text = note.ytext.toString()
    return outcome
  }

  // ── Live rooms: several collaborators in one note ─────────────────────

  /** Room keys this device created or opened, so the owner can wrap them for a share accepted later. */
  private readonly roomKeys = new Map<string, Uint8Array>()

  private async roomKeysFrom(raw: Uint8Array) {
    return deriveShareKeys(raw)
  }

  /**
   * The room of this note: the one the server already maps for this share, or a new one (a writer may start it).
   * The owner also puts every other accepted share of the same note into the same room.
   */
  private async ensureRoom(cycle: Cycle, entry: Opened, info: LiveNoteInfo, perShare: string, path: string): Promise<{ room: string; keys: SyncKeys } | null> {
    const { session } = cycle
    const open = async (): Promise<{ room: string; keys: SyncKeys } | null> => {
      const found = await this.api.liveRoom(session, info.shareId, perShare)
      if (!found.room || !found.wrap) return null
      const raw = await unwrapRoomKey(entry.keys, perShare, found.wrap)
      this.roomKeys.set(found.room, raw)
      return { room: found.room, keys: await this.roomKeysFrom(raw) }
    }
    let result = await open()
    if (!result && info.canWrite) {
      const raw = randomBytes(32)
      const room = toHex(randomBytes(16))
      try {
        await this.api.putLiveRoom(session, info.shareId, { channel: perShare, room, wrap: await wrapRoomKey(entry.keys, perShare, raw) })
        this.roomKeys.set(room, raw)
        result = { room, keys: await this.roomKeysFrom(raw) }
      } catch (error) {
        if (!(error instanceof SyncApiError && error.conflict)) throw error
        result = await open()
      }
    }
    if (result && info.role === 'owner') await this.unifyRoom(cycle, entry, path, result.room).catch(() => undefined)
    return result
  }

  /** Owner: every other accepted share of this note joins the room (wrapped under that share's key). */
  private async unifyRoom(cycle: Cycle, own: Opened, path: string, room: string) {
    const raw = this.roomKeys.get(room)
    if (!raw) return
    const { session } = cycle
    for (const other of [...this.opened.values()]) {
      if (other === own || other.view.id === own.view.id || other.view.role !== 'owner' || other.view.status !== 'accepted' || other.view.problem) continue
      const rel = this.noteRootFor(other, path)
      if (!rel) continue
      // Its note can be another one that had this name before: that friend does not get into the room of this note.
      if (await this.gate(cycle, other) === 'stop' || !this.isLiveSource(other, path)) continue
      const channel = (await fileIdFor(other.keys, `live:${originalPath(rel)}`)).slice(0, 32)
      const current = await this.api.liveRoom(session, other.view.id, channel)
      if (current.room === room) continue
      await this.api.putLiveRoom(session, other.view.id, { channel, room, wrap: await wrapRoomKey(other.keys, channel, raw) })
    }
  }

  /** Owner, before revoking a share: every room it was part of moves to a new key for the shares that stay. */
  private async rotateRoomsBefore(session: SyncSession, removedId: string) {
    const removed = this.opened.get(removedId)
    if (!removed || removed.view.role !== 'owner') return
    const { rooms } = await this.api.liveRooms(session, removedId)
    if (!rooms.length) return
    const stay = [...this.opened.values()].filter((other) => other.view.id !== removedId && other.view.role === 'owner' && other.view.status === 'accepted' && !other.view.problem)
    for (const old of new Set(rooms.map((entry) => entry.room))) {
      const fresh = toHex(randomBytes(16))
      const raw = randomBytes(32)
      for (const other of stay) {
        const mine = (await this.api.liveRooms(session, other.view.id)).rooms.filter((entry) => entry.room === old)
        for (const mapping of mine) {
          await this.api.putLiveRoom(session, other.view.id, { channel: mapping.channel, room: fresh, wrap: await wrapRoomKey(other.keys, mapping.channel, raw) })
          this.roomKeys.set(fresh, raw)
        }
        if (mine.length) this.closeLive(other.view.id)
      }
      this.roomKeys.delete(old)
    }
  }

  /** Closes this device's live notes of a share (they reopen on the new room or key). */
  private closeLive(shareId: string) {
    for (const channel of [...(this.liveChannels.get(shareId) ?? [])]) void channel.close()
  }

  /** A shared copy of the local text that the live state could not take over (kept next to the note). */
  async keepDivergedCopy(path: string, text: string, name?: string) {
    const host = this.cycle()?.host
    if (!host) return null
    const existing = new Map((await host.scan()).map((file) => [file.path, file]))
    // A copy that failed before was announced under `name` (the close dialog looks for it there).
    const copy = name && !existing.has(name) ? name : this.conflictPath(path, existing)
    await host.write(copy, new TextEncoder().encode(text), this.hooks.now?.() ?? Date.now())
    return copy
  }

  // ── User actions ────────────────────────────────────────────────────────

  /** An exact username lookup. Rejects when there is no such account. The fingerprint lets two people compare keys out of band. */
  async lookup(username: string): Promise<{ username: string; publicKey: string; fingerprint: string }> {
    const session = this.requireSession()
    const found = await this.api.lookupUser(session, username.trim())
    return { ...found, fingerprint: await keyFingerprint(found.publicKey) }
  }

  /**
   * Shares a vault note or folder with a user. The files go up right away and appear on the other side at once.
   * `replaces`: an ended share (declined, left) that this one takes the place of.
   */
  async share(options: { path: string; kind: 'note' | 'folder'; username: string; permission: SharePermission; replaces?: string; /** The archive that holds the note (from the tree entry). */ archivePath?: string; /** Which note it is, from a dialog that looked already (findPickedShare). */ chosen?: ChosenShareSource }) {
    const session = this.requireSession()
    const identity = this.identity
    if (!identity) throw new Error('Wähle zuerst einen Benutzernamen, damit andere dir etwas teilen können und du teilen kannst.')
    // Which note this is, looked at before anything waits.
    const chosen = options.chosen ?? await chosenShareSource(options.path, options.kind === 'note' ? options.archivePath : undefined).catch(() => undefined)
    // Converted, renamed or gone since the tree was read: such a share would not know its note and never send anything.
    if (shareSourceLookup() && (!chosen || chosen.vaultId !== this.vaultId)) throw new Error(SHARE_CHANGED_MESSAGE)
    // The path is one of the vault that is open now, also when the user opens another one before the server answers.
    const cycle = this.cycle()
    const mark = cycle ? await this.markOf(cycle) : ''
    const recipient = await this.api.lookupUser(session, options.username.trim())
    const shareKey = newShareKey()
    const keys = await deriveShareKeys(shareKey)
    const rootPath = originalPath(options.path)
    const name = options.kind === 'note' ? stripNoteExtension(basename(rootPath)) : basename(rootPath)
    this.forgetRoots()
    const created = await this.api.createShare(session, {
      recipient: recipient.username,
      kind: options.kind,
      permission: options.permission,
      keyWrap: await wrapShareKey(shareKey, recipient.publicKey),
      ownerKeyWrap: await wrapShareKey(shareKey, identity.publicKey),
      nameEnc: await encryptShareTitle(keys, { name, kind: options.kind, rootPath, ...(options.kind === 'note' && options.archivePath ? { archivePath: originalPath(options.archivePath) } : {}) }),
    })
    if (chosen) this.picked.set(created.share.id, chosen.source)
    this.forgetRoots()
    shareKey.fill(0)
    if (cycle) await this.bindToVault(session.accountId, created.share.id, cycle.vaultId, mark).catch(() => undefined)
    // Left over when this fails: the old entry stays in the list and can be removed there.
    if (options.replaces) await this.api.removeShare(session, options.replaces).catch(() => undefined)
    await this.refresh()
    await this.syncShare(created.share.id)
    return created.share.id
  }

  async respond(id: string, accept: boolean, block = false) {
    const session = this.requireSession()
    const cycle = this.cycle()
    if (!accept) this.selfInitiated.add(id)
    // Accepted here means received here; noted first, so a refresh that comes in between already knows.
    else if (cycle) await this.bindToVault(session.accountId, id, cycle.vaultId, await this.markOf(cycle))
    try {
      await this.api.respondShare(session, id, { accept, block })
    } catch (error) {
      // Nothing happened on the server: when the owner ends this share later, that is news again.
      this.selfInitiated.delete(id)
      throw error
    }
    await this.refresh()
  }

  async setPermission(id: string, permission: SharePermission) {
    await this.api.setSharePermission(this.requireSession(), id, permission)
    await this.refresh()
  }

  /**
   * Owner: revokes at once. Recipient: leaves the share.
   * Resolves false when the room-key rotation before the revoke failed (twice); the share is revoked anyway,
   * and the caller tells the owner that the removed person may still hold the old live key.
   */
  async remove(id: string): Promise<boolean> {
    this.selfInitiated.add(id)
    // The people who stay get a new room key first, so the one who goes receives nothing they can read afterwards.
    let rotated = true
    if (this.session) {
      const session = this.session
      rotated = await this.rotateRoomsBefore(session, id).then(() => true, () => false)
      if (!rotated) rotated = await this.rotateRoomsBefore(session, id).then(() => true, () => false)
    }
    this.closeLive(id)
    try {
      await this.api.removeShare(this.requireSession(), id)
    } catch (error) {
      this.selfInitiated.delete(id)
      throw error
    }
    await this.refresh()
    return rotated
  }

  async block(username: string) {
    await this.api.blockUser(this.requireSession(), username)
    await this.refresh()
  }

  async unblock(username: string) {
    await this.api.unblockUser(this.requireSession(), username)
    await this.refresh()
  }

  /** First note file of an accepted share that was already downloaded, for opening a shared note from the sidebar. A conflict copy only when nothing else is there. */
  firstNotePath(id: string): string | null {
    if (this.opened.get(id)?.view.vault !== 'here') return null
    const local = this.persisted?.shares[id]
    if (!local?.localRoot) return null
    const isCopy = (rel: string) => Number(/ \(Konflikt [^/]*\)\.[^./]+$/u.test(rel))
    const rels = Object.values(local.files).map((base) => base.rel).filter((rel) => /\.(md|markdown|famd|fanote)$/iu.test(rel)).sort((a, b) => isCopy(a) - isCopy(b) || Number(/\.famd$/iu.test(a)) - Number(/\.famd$/iu.test(b)) || a.localeCompare(b))
    return rels.length ? this.pathFor(local.localRoot, rels[0]) : null
  }

  /** The last answer of `sharedRoots`, and a count that goes up whenever a share may have changed. */
  private roots: { at: number; generation: number; vaultId: string | null; paths: string[] } | null = null
  private rootsEpoch = 0
  private forgetRoots() {
    this.roots = null
    this.rootsEpoch += 1
  }

  /**
   * The vault paths that take part in a share (the owner's shared notes and folders, received shares), as the server
   * knows them. Null when that is not known for sure (not loaded, no answer within 10 s, a share this device cannot
   * open): nothing is converted or imported then, because a shared note must stay in the legacy format
   * (docs/FANOTE_FORMAT.md 9). Only the listing: the sync can stand still for it, so no share is synced here. An
   * answer counts for 10 s, unless this app changed a share or heard of a change.
   */
  async sharedRoots(): Promise<string[] | null> {
    if (!this.session) return this.engine.getSession() ? null : []
    // This account and this vault: both change here and in the engine one after the other. Without a username there are no shares.
    const current = () => Boolean(this.session) && this.session?.accountId === this.engine.getSession()?.accountId
      && (!this.identity || this.vaultId === this.engine.getState().vaultId)
    if (!current() || this.startFailed) return null
    if (!this.identity) return this.snapshot.error ? null : []
    // Where the received shares are in this vault; not read yet right after the start.
    if (this.persisted?.accountId !== this.session.accountId) return null
    if (this.roots && this.roots.generation === this.generation && this.roots.vaultId === this.vaultId && Date.now() - this.roots.at < ROOTS_FRESH_MS) return this.roots.paths
    // Asked once more when a share changed while the answer was on its way.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { generation, rootsEpoch } = this
      const paths = await this.listRoots(this.session).catch(() => null)
      if (!paths || generation !== this.generation || !current()) return null
      if (rootsEpoch !== this.rootsEpoch) continue
      this.roots = { at: Date.now(), generation, vaultId: this.vaultId, paths }
      return paths
    }
    return null
  }

  private async listRoots(session: SyncSession): Promise<string[] | null> {
    const listing = await this.api.listShares(session, { timeoutMs: ROOTS_TIMEOUT_MS })
    const paths: string[] = []
    for (const raw of [...listing.outgoing, ...listing.incoming]) {
      if (raw.role === 'owner') {
        const opened = await this.open(raw)
        const { sourcePath } = opened.view
        if (!sourcePath) return null
        paths.push(sourcePath)
        // A shared note that is a converted one keeps its logical path above and is known by its archive as well.
        const archive = this.archiveOfShare(opened)
        if (archive) paths.push(archive)
      } else {
        // Not stored here yet: it will be under "Mit mir geteilt", which is never imported.
        const localRoot = this.persisted?.shares[raw.id]?.localRoot
        if (localRoot) paths.push(localRoot)
      }
    }
    return paths
  }

  /** The shares of one vault path, for the share dialog. */
  sharesOf(path: string) {
    return this.snapshot.shares.filter((share) => share.role === 'owner' && share.sourcePath === path && share.vault !== 'other')
  }

  private requireSession() {
    if (!this.session) throw new Error('Du bist nicht angemeldet.')
    return this.session
  }
}

/** The app-wide instance: follows the sync engine's account and keeps the push channel open. */
import { syncEngine } from './engine'
export const userShares = new UserShareManager(syncEngine)
