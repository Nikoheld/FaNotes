// The sync engine: keeps a vault and the account's encrypted store on the
// server converged. It runs in the renderer (desktop and web share it) on top
// of a SyncHostApi that gives it raw access to every file in the vault.
//
// One cycle:  pull (apply remote changes newer than our cursor)
//           → scan (find files that changed locally since the last cycle)
//           → push (upload changes with the base revision we know; the server
//             rejects a stale base with 409, which sends us back to pull)
//
// Conflicts never destroy anything: when both sides changed the same file,
// the remote version takes the path and the local version is kept next to it
// as "Name (Konflikt <Gerät> <Datum>).ext", which is then uploaded as a new
// file so every device ends up with both.
import { trackActivity } from '../stallMonitor'
import { ageWord, baseReason, baseWord, kindOfSyncPath, platformWord, sizeWord, syncErrorWord, type ConflictFacts, type MergeWhy, type SyncDiagnosticEvent } from './conflictInfo'
import type { SyncHostApi, SyncScanEntry } from '../../types'
import { managedKindOfPath } from './managedMerge'
import { conflictFamdName, extensionOfName, famdHolds, famdOwner, folderKey, nameKey, readFamdFacts, typedText } from '../../../electron/famdOwner.mjs'
import { canonicalSyncBytes, identitySyncBytes, isFamdSyncPath, isFanoteSyncPath, noteIsNewer, parseFamd, stripFamdPayload, type NoteSyncKind } from '../famd'
import { isOnlyZeros, isZeroedFile } from '../zeroedFile'
import { canonicalHashOf, canonicalNote, identityOf, isUnreadable, judgeNote, type JudgedNote } from './noteJudge'
import { baseCreated, fanoteBaseParts, fanoteCreated, fanoteKindOf, isNoteKept, isOlderOtherKind, lostOnlyItsPreview, muchSmaller } from './fanoteMerge'
import { isAnotherNote, madeAtAnotherTime } from '../fanote/noteDate'
import { equalBytes } from './noteWork'
import { runNoteWork } from './noteWorkClient'
import { ENTRY_NOTE_FAMD, ENTRY_PREVIEW_PDF, extractZipEntry, openFanote } from '../fanote'
import { changedPath, isUnsafeWindowsName, originalPath, WindowsNames } from '../../../electron/windowsNames.mjs'
import { stateShowsSync, storedStateShowsSync } from '../../../electron/syncHistory.mjs'

/** True when the `.fanote` stores the original `document.pdf` (a PDF note). */
const fanoteHoldsPdf = (bytes: Uint8Array) => {
  try {
    return openFanote(bytes).has('document.pdf')
  } catch {
    return false
  }
}
/** CRC-32 of the archive's `preview.pdf`, null when it has none or does not open. */
const fanotePreviewCrc = (bytes: Uint8Array): number | null => {
  try {
    const entry = openFanote(bytes).directory.byName.get(ENTRY_PREVIEW_PDF)
    return entry && !entry.directory ? entry.crc32 : null
  } catch {
    return null
  }
}
/** What the state keeps about an archive besides its hashes: a PDF note, and which preview it carries. */
const fanoteFacts = (path: string, bytes: Uint8Array): { pdf?: true; previewCrc?: number } => {
  if (!isFanoteSyncPath(path)) return {}
  const crc = fanotePreviewCrc(bytes)
  return { ...(fanoteHoldsPdf(bytes) ? { pdf: true as const } : {}), ...(crc !== null ? { previewCrc: crc } : {}) }
}
/** The date of the note at `path`, "-" for none that can be kept. Undefined for loose files and the two lists: they have no such rule. */
const noteDate = (path: string, bytes: Uint8Array) => (isFanoteSyncPath(path) && managedKindOfPath(path) === null ? fanoteCreated(bytes) ?? '-' : undefined)
/**
 * What the state keeps of the dates of a note: `created` is that of the archive on this device, `dates` all it is known by when there is
 * more than one, that of the version it shares with the server first. `known`: the earlier ones of the same note.
 */
const noteDates = (path: string, here: Uint8Array, common?: string, known: readonly string[] = []): { created?: string; dates?: string[] } => {
  const created = noteDate(path, here)
  const [first = created, own] = [common, created]
  const dates = [...new Set([first, own, ...known])].filter((date, at): date is string => Boolean(date) && (at === 0 || date !== '-')).slice(0, MAX_NOTE_DATES)
  return { created, dates: dates.length > 1 ? dates : undefined }
}
/** The ids of the pictures an archive holds (`pictures/<id>.<ext>`), null when it does not open. */
const fanotePictureIds = (bytes: Uint8Array): ReadonlySet<string> | null => {
  try {
    return new Set([...openFanote(bytes).directory.byName.keys()].filter((name) => name.startsWith('pictures/')).map((name) => pictureIdOf(name)))
  } catch {
    return null
  }
}
/** `<id>` of `.fanotes/worksheets/<id>.<ext>` and of `pictures/<id>.<ext>`. */
const pictureIdOf = (path: string) => path.slice(path.lastIndexOf('/') + 1).split('.', 1)[0]
const WORKSHEET_PREFIX = '.fanotes/worksheets/'
const PDF_SIDE_PREFIX = '.fanotes/pdf-side/'
/** How long an archive that does not open counts as a possible owner of every picture. */
const UNREADABLE_OWNER_MS = 24 * 60 * 60 * 1000
const SERVER_FULL_MESSAGE = 'Der Server ist vorübergehend voll. Die Notiz ist auf diesem Gerät sicher und wird später hochgeladen.'

/** Sign-in, network, rate-limit and server errors concern every entry, so they end the cycle instead of skipping one file. */
const cycleWide = (error: unknown) => error instanceof SyncStopped || (error instanceof SyncApiError && (error.unauthorized || error.offline || error.formatRejected || error.status === 429 || error.status >= 500))

/** Thrown at the gates between files once a stop was requested (logout, sync switched off, vault switch, quit). Ends the cycle quietly. */
class SyncStopped extends Error {
  constructor() { super('Synchronisierung angehalten.') }
}
import { pathIsSyncExcluded, RECOGNITION_MODEL_SYNC_PATH } from './folderSync'
import { judgeStoryShrink, mergeStoryFile, storyRoleOf } from '../../writing/syncMerge'
import { canonicalMetaBytes, mergeMetaJson, metaLocalWins, metaSyncPolicy, type MetaMergeTie, type MetaSyncPolicy } from './metaMerge'
import { conflictFingerprint, groupConflicts, keptVersionPath, numberedVariant, parseConflictCopyPath, type ConflictGroup, type ConflictKeep } from './conflicts'
import { DEFAULT_UPLOAD_LIMITS, SyncApi, SyncApiError, type FanoteFormatView, type FanoteStep, type SyncAccountInfo, type SyncCredential, type SyncRemoteEntry, type SyncSession, type SyncUploadLimits } from './api'
import { SHARED_INBOX_FOLDER } from './sharedInbox'
import { archivesReplacing, replacedByArchive } from './archivePaths'
import { inkSyncDelay, inkUploadGap, isInkNote, isInkRecord } from './inkPace'
import {
  createUserKeyPair, decryptBytes, decryptMeta, deriveFromPassword, newDeviceKey, openUserPrivateKey, usernameProblem, deriveSyncKeys, encryptBytes, encryptMeta, fileIdFor, fromBase64, importVaultSecret,
  isKdfDowngrade, isValidKdf, KDF_DOWNGRADE_MESSAGE, KDF_ITERATIONS, newKdf, shouldUpgradeKdf, parseKdfMemory, rememberedKdf, rememberKdf, newVaultSecret, passwordProblems, sha256Hex, toBase64, toHex, unwrapVaultSecret, wrapVaultSecret, type SyncKeys,
} from './crypto'
import { openNames } from './arriving'

export type SyncStatus = 'unavailable' | 'signed-out' | 'idle' | 'syncing' | 'offline' | 'error' | 'paused' | 'stopping'

export type SyncConflict = { path: string; copyPath: string; at: string }
/** Why a conflict cannot be resolved right now (see `conflictBusy` in the options). */
export type ConflictBusyReason = 'unsaved' | 'hold' | 'story'
/** The refusal for a conflict path the app still holds. Translated by rules in uiTemplates.ts (en) and templates.fr/it.json. */
export const conflictBusyMessage = (path: string, reason: ConflictBusyReason) => (
  reason === 'hold'
    ? `„${path}“ wartet auf deine Entscheidung: die Notiz wurde ausserhalb von FaNotes geändert. Entscheide im Hinweis über der Notiz und versuche es dann erneut.`
    : reason === 'story'
      ? `„${path}“ ist gerade im Schreibmodus geöffnet. Schliesse den Schreibmodus und versuche es dann erneut.`
      : `„${path}“ ist gerade geöffnet und konnte nicht gespeichert werden. Beide Fassungen sind noch da; versuche es erneut, sobald die Notiz gespeichert ist.`
)
/** A file that is on this device but did not reach the server, with the reason shown in the sync status. */
export type SyncFailure = { path: string; reason: string }
export type SyncLogEntry = { at: string; level: 'info' | 'warn' | 'error'; text: string }

/** One file where this device and the server differ (`compareWithServer`). `here` and `there` are revisions. */
export type SyncDifference = {
  path: string | null
  state: 'missing-there' | 'missing-here' | 'newer-there' | 'older-there' | 'deleted-there' | 'delete-waiting' | 'held' | 'kept-away' | 'other-name' | 'name-unreadable'
  id?: string
  here?: number
  there?: number
  deviceId?: string | null
  bytes?: number
  /** The name the server has, where it is another one. */
  name?: string
}
export type SyncComparison =
  | { ok: false; why: 'signed-out' | 'sync-off' | 'offline' | 'server' | 'stopped' | 'changed'; status?: number }
  | { ok: true; complete: boolean; during: SyncStatus; cursor: number; newest: number; ownDevice: string; entries: number; deleted: number; tracked: number; same: number; /** Files the sync touched meanwhile: nothing is said about them. */ moved: number; /** Some of their names: one that stands here again and again hides a difference. */ movedPaths: string[]; rows: SyncDifference[] }

export type SyncPublicState = {
  status: SyncStatus
  /** `email` is empty for an account without one. `credential`: 'device-key' means no password, the account is bound to this device's key. */
  account: { email: string; accountId: string; deviceId: string; username: string | null; credential: SyncCredential } | null
  /** Cloud sync of the vault. Off by default for new accounts; the account stays signed in for sharing either way. */
  vaultSync: boolean
  vaultId: string | null
  lastSyncAt: string | null
  error: string | null
  progress: { phase: 'pull' | 'scan' | 'push'; done: number; total: number; /** A chunked upload under way: ciphertext bytes on the server of all of its bytes. */ bytes?: { done: number; total: number } } | null
  /** While `status` is 'paused' (the server throttles): when the sync goes on by itself, as epoch milliseconds. Otherwise null. */
  pausedUntil: number | null
  pendingLocal: number
  trackedFiles: number
  /** Changes from other devices that wait: the note is open with unsaved edits here, or the local file cannot be read. They are tried again every cycle. */
  heldRemote: number
  conflicts: SyncConflict[]
  /** Documents with a conflict copy in this vault, from any device. */
  openConflicts: number
  /** Files that were not uploaded in the last cycle. Empty when everything that should be on the server is. */
  failed: SyncFailure[]
  log: SyncLogEntry[]
  info: SyncAccountInfo | null
  /**
   * The notes on this device were last synced with another account (its name, or '' when unknown). Cloud sync stays
   * off for the account signed in now until the user turns it on, so one person's notes are never copied into
   * another person's account (shared or school computers).
   */
  foreignVault?: string | null
  /**
   * Local `.fanote` uploads and deletes of legacy notes that an archive replaced, held back because the account has
   * not moved to the new format on the server (docs/FANOTE_FORMAT.md 11.2). They go out once it has.
   */
  formatHeld?: number
}

type LocalBase = { id: string; revision: number; sha256: string; size: number; mtimeMs: number; contentSha256?: string; blank?: boolean; /** CRC-32 of the `preview.pdf` of a `.fanote` at the last sync: a changed preview alone is uploaded, a changed statistic is not. */ previewCrc?: number; /** The date in the manifest of the `.fanote` here at the last sync, "-" for none. Missing: a record of an older version. */ created?: string; /** All dates this note is known by when there is more than one, the common version's first: it was converted twice (see `noteDates`). */ dates?: string[]; /** A `.fanote` that held its original `document.pdf` at the last sync: dropping it is a severe shrink. */ pdf?: true }
/** How long another PDF of the same name is told from the one that handwriting lay beside. Later it is one that was saved again. */
const OLD_INK_MS = 7 * 24 * 60 * 60 * 1000
/** Whether `other` has all that somebody drew, set or typed in `ink` (electron/famdOwner.mjs). In doubt it does not. */
const holdsInk = (other: Uint8Array, ink: Uint8Array): boolean => famdHolds(new TextDecoder().decode(other), new TextDecoder().decode(ink), { parseFamd, stripFamdPayload })
/** A remote entry that is tried again on every pull. `held`: it was put off because the note is open or unreadable here (not because its folder stays on another device). */
type SkippedEntry = SyncRemoteEntry & { held?: true }
type UnsupportedRemote = { id: string; path: string }
type PersistedState = { version: 1; accountId: string; cursor: number; lastSyncAt: string | null; files: Record<string, LocalBase>; /** Status-change time of each tracked file at its last check: an external edit that restores the mtime still moves it. */ ctimes?: Record<string, number>; conflicts: SyncConflict[]; pendingDeletes: string[]; skipped: SkippedEntry[]; /** The skip list was full and dropped entries: the linked folders that were offline then. Everything is listed again once there is room or one of them is back. Older versions ignore the field. */ skipDropped?: string[]; /** The `X.famd` that stayed here for its `X.pdf` although another device deleted it, with the hash of its content then (`contentOf`); `due`: the delete of the PDF is here as well (see `dropHeldInk`). Older versions ignore the field. */ oldInk?: Record<string, { pdf: string; content: string; at: number; /** A document in the other spelling (`Plan.pdf` for `plan.pdf`) was here already. */ own?: true }>; /** `X.famd` that is certainly a note's, by its SHA-256: said while that note was here, for a delete that comes after the note's. */ noteInk?: Record<string, string>; /** `X.famd` that stayed although it was deleted elsewhere. */ heldInk?: Record<string, { content: string; due?: true }>; /** Set by the versions that keep `skipDropped`; without it, entries may have been dropped before and the list is read once from the start. */ skipsCounted?: true; /** Notes the user cut down in the open editor since their last upload (see `markEdited`). */ trimmed?: string[]; /** The `pendingDeletes` that the user's own rename, move or trash set (see `markGone`). */ gone?: string[]; /** What a rename, move or trash that is running takes away (see `beginLeaving`). Still here at the next start: the app ended in the middle of it. */ leaving?: string[]; /** Names on the server (`freedName`) whose note the user took away here, with the revision of the delete on the server: a new note there is another one, however short. */ freed?: Record<string, number>; /** Files that lay beside the synced file of the same name on the server (see `twinLosers`): what they hold did not come from it, or nobody knows. */ beside?: string[]; /** Paths where another note took the name of one that is gone, until it was uploaded (see `noteReplaced`). */ replaced?: string[]; /** External renames found by a push whose old name is not deleted on the server yet (a stop or crash between the upload of the new name and that delete). Older versions ignore the field. */ pendingRenames?: Array<{ from: string; to: string; /** The new name was uploaded since the rename was found: the old name is provably the same note, whatever was edited after. */ sent?: true }>; /** The folders kept on this device at the last pull, so a folder that syncs again is pulled in full. Older versions ignore the field. */ excluded?: string[]; /** Attachments did not sync at the last pull: turned on again, everything is listed from the start. False: checked. Older versions ignore the field. */ withoutAttachments?: boolean; /** See `SyncPublicState.foreignVault`. Older versions ignore the field. */ foreignVault?: string; /** The account `foreignVault` names. */ foreignAccountId?: string; /** Chunked uploads that may still be open on the server, by path, so a restart resumes them (FANOTE-CHUNKED-UPLOAD 3). Older versions ignore the field. */ uploads?: Record<string, PendingUpload>; /** Names the records of uploads whose answer is unknown (see `sentSlot`). Missing: nothing was sent. Older versions ignore the field and drop it. */ sentKey?: string; /** Notes of the account whose name Windows cannot hold, so they are not downloaded here. Saved because the pull lists each only once. Older versions ignore the field and drop it; the next start finds them again. */ unsupported?: UnsupportedRemote[]; windowsMapped?: true; /** Written on sign-out in place of the state: which account this vault synced with last. Older versions read it as an empty state. */ signedOutFrom?: { accountId: string; label: string }; /** The first sync of this vault began, or this state replaced one of a vault that had synced or one that could not be read (electron/syncHistory.mjs). */ syncedBefore?: true }
/** What `applyRemote` did with one entry. `unreadable`: it was put off because the local file exists but cannot be read. */
/**
 * A chunked upload in flight. `iv` is the nonce of its ciphertext: after a restart the same plaintext (checked by
 * `plainSha256`) is encrypted with it again, which gives exactly the bytes the server already holds.
 */
type PendingUpload = { path: string; fileId: string; uploadId: string; size: number; sha256: string; baseRevision: number; plainSha256: string; iv: string; createdAt: string }

/** The local file changed while its chunked upload ran: the upload is dropped and the next cycle sends the new version. */
/** The host refused a write because the file changed after the engine read it (a save inside the window). The path is tried again next cycle. */
class SyncStale extends Error {
  constructor(path: string) { super(`„${path}“ wurde während des Abgleichs geändert.`) }
}

class UploadSuperseded extends Error {
  constructor(path: string) { super(`„${path}“ wurde während des Hochladens geändert.`) }
}

/** The smallest chunk tried after a proxy refused a larger one. */
const MIN_CHUNK_BYTES = 1024 * 1024
/** How often a chunk or `complete` is sent again after its answer was lost (network error, timeout). */
const CHUNK_RETRIES = 3
const CHUNK_RETRY_DELAY_MS = 250

/**
 * An upload on its way: the server may have it although its answer never came. It is no part of the sync state's `files`, which
 * change only once the server's version is known. `record`: what `files` says once it is.
 */
type SentUpload = { /** SHA-256 of the encrypted bytes, as the server names a version. No two uploads share one. */ blob: string; /** The revision it was built on. */ from: number; record: Omit<LocalBase, 'revision'> }
type RemoteOutcome = { result: 'written' | 'removed' | 'conflict' | 'skipped' | 'deferred' | 'noop'; path: string | null; unreadable?: true; /** Both sides' edits were merged into the file here; the merge still has to be uploaded. */ merged?: true }
type Secrets = { v: 1; accountId: string; deviceId: string; token: string; expiresAt: string; email: string; vaultSecret: string; username?: string | null; credential?: SyncCredential }
/** Device keys stand in for the password of accounts without one. They live in a separate keychain-protected file that survives sign-out. */
type DeviceKeys = { v: 1; keys: Record<string, { username: string; key: string }> }
const DEVICE_KEYS_SLOT = 'device-keys'
/** Names the per-account KDF iteration memory (stored as a 64-hex state the housekeeping leaves alone). */
const KDF_MEMORY_ID = 'fanotes-sync-kdf-floor-v1'

export type SyncEngineOptions = {
  platform: string
  deviceName: () => string
  automatic: () => boolean
  /** Whether the vault itself syncs to the cloud. Missing means yes (older hosts). */
  vaultSync?: () => boolean
  /** Called when a new account is created so that cloud sync starts off. */
  setVaultSync?: (enabled: boolean) => void
  /** True while the app holds unsaved edits for the path; remote changes to it wait for the next cycle. */
  isPathBusy?: (path: string) => boolean
  /**
   * Before a conflict is resolved (and before its versions are read for the comparison): save whatever the app still
   * holds for these paths (pending typing, autosave timers, ink of an open drawing board) and pack open `.fanote`
   * working copies. `failed`: paths whose working copy could not be packed (refused as unsaved). With `lock` (the
   * resolution itself, not the comparison) the involved tabs are then locked until `releaseConflict`: read-only, the
   * drawing board closed, so nothing can be written between the checks and the reload.
   */
  prepareConflict?: (paths: string[], options: { lock: boolean }) => Promise<void | { failed?: string[] }>
  /** After a resolution (whatever its outcome) that ran with `lock`: the app unlocks the notes again. */
  releaseConflict?: (paths: string[]) => Promise<void> | void
  /**
   * Why a conflict path cannot be resolved right now, after `prepareConflict` ran: `unsaved` (edits that could not be
   * saved), `hold` (the user still has to decide about an outside change), `story` (open in the writing mode), or
   * null. Unlike `isPathBusy`, a note that is merely open (also in pen mode) with everything saved is not busy here.
   * Missing: `isPathBusy` decides, as `unsaved`.
   */
  conflictBusy?: (path: string) => ConflictBusyReason | null
  /**
   * After a resolution: the app reloads open notes whose files were replaced and moves tabs of removed conflict copies
   * to the note that holds their content now (`written`: files written, e.g. the renamed copy of `both`).
   */
  afterConflict?: (change: { keep: ConflictKeep; pairs: Array<{ path: string; copyPath: string }>; written: string[] }) => Promise<void>
  /** Folders that stay on this device. The rest of the vault still syncs. */
  excludedPrefixes?: () => readonly string[]
  /** The personal handwriting model is a separate encrypted blob. Off by default. */
  includeRecognitionModel?: () => boolean
  /** Local note history is skipped unless the user opts in. */
  includeHistory?: () => boolean
  /** Attachments (images, other files) take part. Off: notes only (md, famd, PDFs, side pages, `.fanotes/` metadata). Default on. */
  includeAttachments?: () => boolean
  /** Compare with the server's file table on start and after a reconnect. Default on; the Rust parity harness turns it off because the Rust mirror engine does not implement it. */
  reconcile?: boolean
  /**
   * Keep the version last synced of each note (encrypted, in the sync state store) so a later clash can be merged
   * three-way instead of becoming a conflict copy. Off: every clash keeps both files, as before.
   */
  mergeBases?: boolean
  /**
   * This build reads and writes `.fanote` archives: every request carries the capability header (`formats=fanote1`),
   * whatever the feature flag says (the flag only decides about converting and new archives). Default yes; the
   * header is only ever sent from the desktop platforms.
   */
  fanoteCapable?: () => boolean
  /** The app version for the capability header and the generator of merged archives. */
  appVersion?: () => string
  /** An outside move identified by matching the contents of a vanished file and a new one. */
  onExternalRenames?: (renames: ReadonlyMap<string, string>) => void
  /** Files the engine wrote or removed on behalf of another device – the app refreshes its tree and open tabs. */
  onApplied?: (change: { written: string[]; removed: string[]; /** Names of the other devices that wrote the files (when known). */ from?: string[] }) => void
  onConflict?: (conflict: SyncConflict) => void
  /** Something the user has to know that is no error (shown as a message in the app). */
  onNotice?: (text: string) => void
  /** Notes that have two versions since the last look, whichever device or part of the app made the copy. */
  onNewConflicts?: (groups: ConflictGroup[]) => void
  onSignedOut?: (reason: string) => void
  /**
   * For a host without an app around it (folder-sync/): tracked files that are gone here, without a delete mark and not
   * renamed. `delete`: the user removed them, they become tombstones. `restore`: the server's copy is put back. What is
   * in neither list stays tracked and is asked about again next cycle: not restored, not deleted. A rejection ends the
   * cycle. Missing (the apps): every one is put back, as before.
   */
  reviewMissing?: (missing: readonly string[], trackedFiles: number) => Promise<{ delete: readonly string[]; restore: readonly string[] }>
  /** The vault lies on a share with the rules of Windows (names, case) although this device is not Windows. Default off. */
  windowsVolume?: boolean
  /** For the opt-in diagnostics: what a cycle or a conflict came to. Never changes what the sync does. */
  onDiagnostic?: (event: SyncDiagnosticEvent) => void
  now?: () => number
}

const AUTO_INTERVAL_MS = 60_000
const LOCAL_DEBOUNCE_MS = 2_500
/** How often an otherwise unchanged sync state is written again, only to move `lastSyncAt` and `cursor`. */
const LAST_SYNC_WRITE_MS = 5 * 60_000
const OFFLINE_RETRY_MS = 30_000
/** After the server said another device changed the vault: this long for the rest of a burst, then the sync runs. */
const REMOTE_DEBOUNCE_MS = 250
/** A vault that takes long to look through is not looked through back to back while another device keeps writing. */
const REMOTE_DEBOUNCE_MAX_MS = 3_000
/** Up to this size a file counts as small: small ones go first, and are fetched beside a running big transfer. */
const SMALL_FILE_BYTES = 8 * 1024 * 1024
/** Files that arrived while a pull still runs are shown after this long, then in growing steps (a first sync brings thousands). */
const APPLIED_FIRST_MS = 300
const APPLIED_MAX_MS = 10_000
/**
 * A logout, vault switch or sign-in first lets the file in flight finish. A transfer that is still running after
 * this long (a hung server, a large file on a slow line) is aborted, so the user is not kept waiting. That is safe:
 * an aborted upload is sent again by the next cycle, an aborted download writes nothing.
 */
const STOP_ABORT_MS = 3_000
/** Without a hint from the server, a throttled cycle goes on after this long. */
const THROTTLE_RETRY_MS = 20_000
const THROTTLE_MAX_MS = 65_000
const MAX_LOG = 120
/** Pauses before a stored sign-in that could not be read is tried again; the last one repeats. */
const SESSION_RETRY_MS = [5_000, 15_000, 60_000]
const MAX_SKIPPED = 1000
/** How old the known .fanote migration state may be for the callers that poll it (GET /formats/fanote). */
export const FANOTE_VIEW_MAX_AGE_MS = 60_000

/** How often the same bytes from the same base are sent after the server refused them (409) without anything settling it. */
const MAX_UPLOAD_REFUSALS = 2
/** Uploads of one file whose answers were lost, one after the other, that are still recognised. */
const MAX_SENT_UPLOADS = 8
/** How many names the user freed are remembered (`freed` in the sync state), the latest ones. */
const MAX_FREED_NAMES = 500
/** How many dates one note is known by at most (converted again and again). */
const MAX_NOTE_DATES = 4
/** How much is read per cycle to add the dates an older version did not record. */
const DATES_PER_CYCLE_BYTES = 16 * 1024 * 1024
/** Larger archives are not read for it; their date is added when a change arrives while the file is unchanged. */
const MAX_DATE_FILE_BYTES = 48 * 1024 * 1024
const TOMBSTONE_REFUSED_MESSAGE = 'Auf den anderen Geräten gelöscht. Diese stark gekürzte Fassung bleibt nur auf diesem Gerät.'
const TOMBSTONE_CORRUPT_MESSAGE = 'Auf den anderen Geräten gelöscht. Diese Fassung ist hier beschädigt oder unvollständig und bleibt nur auf diesem Gerät.'
const UPLOAD_REFUSED_MESSAGE = 'Der Sync-Server lehnt diese Fassung wiederholt ab (Konflikt mit der Fassung auf dem Server). Sie bleibt auf diesem Gerät und wird erst nach der nächsten Änderung oder neuen Fassung vom Server erneut gesendet.'

/** The per-file limit when the server has not told another one (`usage.maxFileBytes` of GET /account). */
const DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024
/** The largest limit honoured, whatever the server says (the host reads at most this much). */
const MAX_FILE_BYTES_CEILING = 1024 * 1024 * 1024
/**
 * Whether this build sends large files as chunked uploads (FANOTE-CHUNKED-UPLOAD, 8.6). A server that advertises
 * `chunkedUpload` raises the per-file limit above one request only for a client that can use it.
 */
export const CHUNKED_UPLOAD_CLIENT = true
/** Encryption adds a nonce and a tag to every file; `maxFileBytes` of the server counts the ciphertext. */
const ENCRYPTION_OVERHEAD_BYTES = 28
/** After a 426 the engine waits this long before it asks again, instead of hammering a server that will refuse every file request. */
const FORMAT_RETRY_MS = 5 * 60_000
export const FORMAT_REJECTED_MESSAGE = 'Dieses Konto nutzt das neue Notizformat. Bitte FaNotes aktualisieren.'
/** A 413 that did not come from the sync server: the proxy in front of it (Cloudflare, ~100 MB per request) refused the body. */
export const UPLOAD_TOO_LARGE_MESSAGE = 'Zu groß für die Verbindung zum Sync-Server. Die Datei bleibt unverändert auf diesem Gerät, wird aber nicht synchronisiert.'
/** How long a 413 holds back files of that size or larger before one of them is tried again (a proxy limit can be raised). */
const TOO_LARGE_RETRY_MS = 6 * 60 * 60_000
/** Largest PDF text sidecar read to find the PDF it belongs to (the writer caps them at 4 MiB). */
const SIDECAR_READ_MAX = 32 * 1024 * 1024
/**
 * Requests in flight at once. The server allows 1200 requests per minute and account (20 per second), so six
 * uploads at a time stay well inside the budget even on a fast link; a 429 still pauses the cycle.
 */
const PULL_CONCURRENCY = 4
const PUSH_CONCURRENCY = 6
/** How many PDF text sidecars are read at once to find the PDF they belong to. */
export const SIDECAR_READ_CONCURRENCY = 8

/** `task` over all items with at most `limit` running at once; the results keep the order of `items`. `task` must not throw. */
export const mapLimited = async <T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> => {
  const results = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await task(items[index])
    }
  })
  await Promise.all(workers)
  return results
}
/** File bytes the uploads in flight may hold at once. Each one briefly holds the file, its canonical form and the encrypted copy. */
const PUSH_BYTE_BUDGET = 32 * 1024 * 1024
/** The account details (storage use, devices) are fetched again after this long even when nothing here changed. */
const ACCOUNT_MAX_AGE_MS = 10 * 60_000

/** Notes above this size are not kept as merge bases; their clashes keep both files. */
const MAX_MERGE_BASE_BYTES = 8 * 1024 * 1024
/** Bases waiting to be written at once (a first sync of a large vault hands over many). Beyond it, bases are dropped. */
const MAX_PENDING_BASE_BYTES = 64 * 1024 * 1024

const INTERNAL_DIRECTORY = '.fanotes'
/** Migration states in which the server refuses clients without `.fanote` support (FANOTE-SERVER-API 3). */
const FANOTE_GATE_STATES: ReadonlySet<string> = new Set(['leader-leased', 'converting', 'converted', 'reverting'])
const SIDECAR_PATH = /^\.fanotes\/(?:pdf-ocr|page-text)\/[^/]+\.json$/u
/** Local only: caches, and the `.fanote` conversion's journal and backup of the legacy files (docs/FANOTE_FORMAT.md 8.1). `fanote-aliases.json` is synced. */
const SKIPPED_INTERNAL = new Set(['history', 'onboarding.json', 'tree-cache', 'trash', 'legacy-backup', 'linked-leftovers', 'fanote-migration.json'])
const HISTORY_PREFIX = `${INTERNAL_DIRECTORY}/history/`
const SKIPPED_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini'])

export type SyncPathOptions = {
  excludedPrefixes?: readonly string[]
  includeRecognitionModel?: boolean
  includeHistory?: boolean
  includeAttachments?: boolean
  /** Check a physical Windows path, including the reserved spelling of mapped names. */
  windowsNames?: boolean
  localAliases?: boolean
  /** The disk folds case (Windows, macOS): a folder kept on this device is matched in any case. */
  foldCase?: boolean
}

export const isWindowsUnsafeSyncName = isUnsafeWindowsName

/** A note, PDF note or shared metadata file. Everything else is an attachment. */
export const isNoteSyncPath = (path: string) => (
  /\.(?:md|markdown|famd|pdf|fanote)$/iu.test(path) || path.startsWith('.fanotes/') || path.split('/').some((segment) => /\.story$/iu.test(segment))
)

/** Which vault paths take part in sync: notes, assets and the shared `.fanotes/` metadata, but no local caches or temp files. */
export const isSyncablePath = (path: string, options: SyncPathOptions = {}): boolean => {
  if (!path || path.length > 1024 || path.includes('\0') || path.startsWith('/') || path.includes('//')) return false
  const segments = path.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return false
  if (options.windowsNames && segments.some(isWindowsUnsafeSyncName)) return false
  if (options.windowsNames || options.localAliases) {
    const logical = originalPath(path)
    if (logical !== path) return !pathIsSyncExcluded(path, options.excludedPrefixes ?? [], options.foldCase)
      && isSyncablePath(logical, { ...options, windowsNames: false, localAliases: false })
  }
  const name = segments[segments.length - 1]
  if (SKIPPED_NAMES.has(name) || /\.tmp$/iu.test(name) || /^\.~lock\./u.test(name) || /^~\$/u.test(name)) return false
  if (path === RECOGNITION_MODEL_SYNC_PATH && !options.includeRecognitionModel) return false
  if (pathIsSyncExcluded(path, options.excludedPrefixes ?? [], options.foldCase)) return false
  if (options.includeAttachments === false && !isNoteSyncPath(path)) return false
  // Notes other people shared with this account live in their own, separately encrypted share. They must not be copied into this account's cloud.
  if (segments[0] === SHARED_INBOX_FOLDER) return false
  if (segments[0] === INTERNAL_DIRECTORY) {
    if (segments.length < 2) return false
    if (SKIPPED_INTERNAL.has(segments[1]) && !(options.includeHistory && segments[1] === 'history')) return false
    return !segments.slice(1).some((segment) => segment.startsWith('.'))
  }
  return !segments.some((segment) => segment.startsWith('.'))
}

export const conflictCopyPath = (path: string, deviceName: string, at: Date) => {
  const slash = path.lastIndexOf('/')
  const directory = slash >= 0 ? path.slice(0, slash + 1) : ''
  const name = slash >= 0 ? path.slice(slash + 1) : path
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const extension = dot > 0 ? name.slice(dot) : ''
  const stamp = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')} ${String(at.getHours()).padStart(2, '0')}-${String(at.getMinutes()).padStart(2, '0')}`
  const device = deviceName.replace(/[\\/:*?"<>|\0-\x1f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 40) || 'Gerät'
  const suffix = ` (Konflikt ${device} ${stamp})${extension}`
  // A long name plus the suffix can pass the 255-byte name limit: shorten the stem, keep the suffix.
  return `${directory}${takeUtf8Bytes(stem, MAX_NAME_BYTES - utf8Length(suffix))}${suffix}`
}

/** Linux and Android allow 255 bytes (UTF-8) per file or folder name. */
export const MAX_NAME_BYTES = 255
const utf8Length = (text: string) => new TextEncoder().encode(text).length

/** `text` cut to at most `maxBytes` UTF-8 bytes, never inside a character. */
export const takeUtf8Bytes = (text: string, maxBytes: number) => {
  if (utf8Length(text) <= maxBytes) return text
  let used = 0
  let result = ''
  for (const character of text) {
    const size = utf8Length(character)
    if (used + size > maxBytes) break
    used += size
    result += character
  }
  return result.trimEnd()
}

const defaultDeviceName = (platform: string) => {
  if (platform === 'web' || platform === 'browser-preview') return 'Browser'
  if (platform === 'win32') return 'Windows-Gerät'
  if (platform === 'darwin') return 'Mac'
  if (platform === 'linux') return 'Linux-Gerät'
  return 'Gerät'
}

const emptyState = (accountId: string): PersistedState => ({ version: 1, accountId, cursor: 0, lastSyncAt: null, files: {}, conflicts: [], pendingDeletes: [], skipped: [] })

const MAX_UNSUPPORTED = 500
const WINDOWS_NAME_REASON = 'Der Pfad ist für Windows zu lang. Kürze den Datei- oder Ordnernamen auf einem anderen Gerät.'

/** Bases for optional paths stay saved while that setting is off, and when a folder is excluded. Trash and caches still drop. */
const PERSISTED_SYNC_PATHS: SyncPathOptions = { localAliases: true, includeRecognitionModel: true, includeHistory: true, includeAttachments: true }

const SERVER_PATHS = { ...PERSISTED_SYNC_PATHS, localAliases: false }

/** One key for all spellings a name can have on this disk. Older versions kept the one on the disk. */
const freedName = (path: string) => originalPath(path).normalize('NFC')

export const loadPersistedSyncState = (raw: string | null, accountId: string): PersistedState => {
  if (raw === null || raw === undefined) return emptyState(accountId)
  // What is loaded is repaired or started again, and written back clean: that the stored one showed a sync stays known.
  let synced: { syncedBefore?: true } = { syncedBefore: true }
  const startAgain = () => ({ ...emptyState(accountId), ...synced })
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedState>
    // Signed out and in again with the same account: the sign-out mark alone is no sync.
    const { signedOutFrom, ...rest } = parsed
    if (!stateShowsSync(parsed.accountId === accountId && signedOutFrom?.accountId === accountId ? rest : parsed)) synced = {}
    if (parsed.version !== 1 || parsed.accountId !== accountId || typeof parsed.files !== 'object' || !parsed.files) return startAgain()
    const files: Record<string, LocalBase> = {}
    for (const [path, base] of Object.entries(parsed.files)) {
      if (!isSyncablePath(path, PERSISTED_SYNC_PATHS) || !base || typeof base !== 'object') continue
      const candidate = base as Partial<LocalBase>
      if (typeof candidate.id !== 'string' || typeof candidate.sha256 !== 'string') continue
      files[path] = {
        id: candidate.id,
        revision: Number(candidate.revision) || 0,
        sha256: candidate.sha256,
        size: Number(candidate.size) || 0,
        mtimeMs: Number(candidate.mtimeMs) || 0,
        ...(typeof candidate.contentSha256 === 'string' && candidate.contentSha256 ? { contentSha256: candidate.contentSha256 } : {}),
        ...(candidate.blank === true ? { blank: true } : {}),
        ...(typeof candidate.previewCrc === 'number' && Number.isFinite(candidate.previewCrc) ? { previewCrc: candidate.previewCrc } : {}),
        ...(candidate.pdf === true ? { pdf: true as const } : {}),
        ...(typeof candidate.created === 'string' && candidate.created && candidate.created.length <= 64 ? { created: candidate.created } : {}),
        ...(typeof candidate.created === 'string' && candidate.created && Array.isArray(candidate.dates) && candidate.dates.length > 1 && candidate.dates.every((date) => typeof date === 'string' && date && date.length <= 64) ? { dates: candidate.dates.slice(0, MAX_NOTE_DATES) } : {}),
      }
    }
    const ctimes: Record<string, number> = {}
    for (const [path, value] of Object.entries(parsed.ctimes ?? {})) if (files[path] && Number.isFinite(value) && value > 0) ctimes[path] = value
    return {
      version: 1,
      accountId,
      ctimes,
      cursor: Number.isInteger(parsed.cursor) && (parsed.cursor as number) >= 0 ? (parsed.cursor as number) : 0,
      lastSyncAt: typeof parsed.lastSyncAt === 'string' ? parsed.lastSyncAt : null,
      files,
      conflicts: Array.isArray(parsed.conflicts) ? parsed.conflicts.filter((item): item is SyncConflict => Boolean(item) && typeof item.path === 'string' && typeof item.copyPath === 'string').slice(-50) : [],
      pendingDeletes: Array.isArray(parsed.pendingDeletes) ? parsed.pendingDeletes.filter((item): item is string => typeof item === 'string' && item.length > 0 && item.length <= 1024) : [],
      skipped: Array.isArray(parsed.skipped) ? parsed.skipped.filter((item): item is SkippedEntry => Boolean(item) && typeof item.id === 'string' && typeof item.revision === 'number').slice(-MAX_SKIPPED) : [],
      pendingRenames: Array.isArray(parsed.pendingRenames) ? parsed.pendingRenames.filter((item): item is { from: string; to: string; sent?: true } => Boolean(item) && typeof item.from === 'string' && typeof item.to === 'string' && item.from !== item.to && isSyncablePath(item.from, PERSISTED_SYNC_PATHS) && isSyncablePath(item.to, PERSISTED_SYNC_PATHS)).map((item) => ({ from: item.from, to: item.to, ...(item.sent === true ? { sent: true as const } : {}) })) : [],
      ...(Array.isArray(parsed.skipDropped) ? { skipDropped: parsed.skipDropped.filter((item): item is string => typeof item === 'string') } : {}),
      ...(parsed.skipsCounted === true ? { skipsCounted: true as const } : {}),
      ...(parsed.oldInk && typeof parsed.oldInk === 'object' && !Array.isArray(parsed.oldInk) ? { oldInk: Object.fromEntries(Object.entries(parsed.oldInk).filter(([, old]) => typeof old?.pdf === 'string' && typeof old.content === 'string' && Number.isFinite(old.at)).map(([path, { pdf, content, at, own }]) => [path, { pdf, content, at, ...(own ? { own: true as const } : {}) }])) } : {}),
      ...(parsed.noteInk && typeof parsed.noteInk === 'object' && !Array.isArray(parsed.noteInk) ? { noteInk: Object.fromEntries(Object.entries(parsed.noteInk).filter(([, sha256]) => typeof sha256 === 'string')) } : {}),
      ...(parsed.heldInk && typeof parsed.heldInk === 'object' && !Array.isArray(parsed.heldInk) ? { heldInk: Object.fromEntries(Object.entries(parsed.heldInk).filter(([path, held]) => files[path] && typeof held?.content === 'string').map(([path, held]) => [path, { content: held.content, ...(held.due === true ? { due: true as const } : {}) }])) } : {}),
      ...(Array.isArray(parsed.gone) ? { gone: parsed.gone.filter((item): item is string => typeof item === 'string' && Boolean(parsed.pendingDeletes?.includes(item))) } : {}),
      ...(Array.isArray(parsed.leaving) && parsed.leaving.length ? { leaving: parsed.leaving.filter((item): item is string => typeof item === 'string' && item.length > 0 && item.length <= 1100) } : {}),
      ...(parsed.freed && typeof parsed.freed === 'object' && !Array.isArray(parsed.freed) ? { freed: Object.fromEntries(Object.entries(parsed.freed).filter(([, revision]) => typeof revision === 'number').slice(-MAX_FREED_NAMES).map(([path, revision]) => [freedName(path), revision])) } : {}),
      ...(Array.isArray(parsed.beside) ? { beside: parsed.beside.filter((item): item is string => typeof item === 'string') } : {}),
      ...(Array.isArray(parsed.replaced) ? { replaced: parsed.replaced.filter((item): item is string => typeof item === 'string' && Boolean(files[item])) } : {}),
      ...(Array.isArray(parsed.trimmed) ? { trimmed: parsed.trimmed.filter((item): item is string => typeof item === 'string' && Boolean(files[item])) } : {}),
      ...(typeof parsed.withoutAttachments === 'boolean' ? { withoutAttachments: parsed.withoutAttachments } : {}),
      ...(Array.isArray(parsed.excluded) ? { excluded: parsed.excluded.filter((item): item is string => typeof item === 'string' && item.length > 0 && item.length <= 1024).slice(0, 500) } : {}),
      ...(parsed.windowsMapped === true ? { windowsMapped: true as const } : {}),
      ...(Array.isArray(parsed.unsupported) ? { unsupported: parsed.unsupported.filter((item): item is UnsupportedRemote => Boolean(item) && typeof item.id === 'string' && typeof item.path === 'string' && item.path.length > 0 && item.path.length <= 1024).map(({ id, path }) => ({ id, path })).slice(-MAX_UNSUPPORTED) } : {}),
      ...(typeof parsed.foreignVault === 'string' ? { foreignVault: parsed.foreignVault.slice(0, 200) } : {}),
      ...(typeof parsed.foreignVault === 'string' && typeof parsed.foreignAccountId === 'string' ? { foreignAccountId: parsed.foreignAccountId.slice(0, 64) } : {}),
      ...parsePendingUploads(parsed.uploads),
      ...(typeof parsed.sentKey === 'string' && parsed.sentKey ? { sentKey: parsed.sentKey.slice(0, 64) } : {}),
      ...synced,
    }
  } catch {
    return startAgain()
  }
}

const parseState = loadPersistedSyncState

/** The open chunked uploads of a stored state; anything malformed is dropped (the server expires it). */
function parsePendingUploads(raw: unknown): { uploads?: Record<string, PendingUpload> } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const uploads: Record<string, PendingUpload> = {}
  for (const [path, value] of Object.entries(raw as Record<string, unknown>).slice(0, 64)) {
    const item = value as Partial<PendingUpload> | null
    if (!item || typeof item !== 'object' || item.path !== path || !isSyncablePath(path, PERSISTED_SYNC_PATHS)) continue
    if (typeof item.fileId !== 'string' || !/^[0-9a-f]{64}$/u.test(item.fileId) || typeof item.uploadId !== 'string' || !/^[0-9a-f]{32}$/u.test(item.uploadId)) continue
    if (!Number.isSafeInteger(item.size) || item.size! < 28 || typeof item.sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(item.sha256)) continue
    if (!Number.isSafeInteger(item.baseRevision) || item.baseRevision! < 0 || typeof item.plainSha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(item.plainSha256)) continue
    if (typeof item.iv !== 'string' || !/^[0-9a-f]{24}$/u.test(item.iv)) continue
    uploads[path] = { path, fileId: item.fileId, uploadId: item.uploadId, size: item.size!, sha256: item.sha256, baseRevision: item.baseRevision!, plainSha256: item.plainSha256, iv: item.iv, createdAt: typeof item.createdAt === 'string' ? item.createdAt.slice(0, 40) : '' }
  }
  return Object.keys(uploads).length ? { uploads } : {}
}

/** The account the stored state (or the sign-out marker in its place) belongs to, when it holds anything. */
const formerAccountOf = (raw: string | null): { accountId: string; label: string } | null => {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedState>
    const marker = parsed.signedOutFrom
    if (marker && typeof marker.accountId === 'string' && marker.accountId) return { accountId: marker.accountId, label: typeof marker.label === 'string' ? marker.label.slice(0, 200) : '' }
    if (typeof parsed.accountId === 'string' && parsed.accountId && parsed.files && typeof parsed.files === 'object' && Object.keys(parsed.files).length) return { accountId: parsed.accountId, label: '' }
  } catch { /* unreadable: nothing known */ }
  return null
}

/** Marks `normal` (and what Electron deletes with it) as deleted on this device, so the push sends the delete. */
const markPendingDelete = (state: Pick<PersistedState, 'files' | 'pendingDeletes' | 'gone'>, normal: string, user: { goneWith: readonly string[] | null } | null) => {
  const marks = [normal]
  // Electron moves or trashes a note's `.famd` / prose companion together with it. The companion is tracked
  // under its own path: without its own mark it would count as "vanished" and be downloaded again.
  // Main tells which files it really took along (`goneWith`); only where that is unknown (the web app) the names decide.
  marks.push(...(user?.goneWith ?? noteCompanionPaths(normal)))
  // A note stored as `.fanote` is shown and handled under its logical path (`A/X.md`) but tracked under its archive.
  // The app passes the archive path where it knows it; this covers callers that only know the logical one. A mark on
  // a file that is still there changes nothing (only missing files are deleted).
  const archive = archiveOfLogicalPath(normal)
  if (archive && !state.files[normal] && state.files[archive]) marks.push(archive)
  state.pendingDeletes = [...new Set([...state.pendingDeletes, ...marks])]
  if (user) state.gone = [...new Set([...(state.gone ?? []), ...marks])]
  return marks
}

/** Whether `raw` is a sync state of `accountId` that holds something worth resuming (a sign-out keeps it, see `forgetSession`). */
const keptSyncState = (raw: string | null, accountId: string): boolean => {
  if (!raw) return false
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedState>
    return parsed.version === 1 && parsed.accountId === accountId && Boolean(parsed.files) && typeof parsed.files === 'object' && parsed.foreignVault === undefined
  } catch {
    return false
  }
}

/** Paths that Electron moves or trashes together with this note (see electron/note-companions.cjs). */
const noteCompanionPaths = (path: string): string[] => {
  const match = /^(.*)\.(md|markdown|pdf|famd)$/iu.exec(path)
  if (!match) return []
  const stem = match[1]
  if (match[2].toLowerCase() === 'famd') return [`${stem}.md`, `${stem}.markdown`]
  return [`${stem}.famd`]
}

/** `A/X.fanote` for a logical note path (`A/X.md`, `A/X.markdown`, `A/X.famd`, `A/X.pdf`, `A/X.story`), else null. */
const archiveOfLogicalPath = (path: string): string | null => {
  const match = /^(.*)\.(?:md|markdown|famd|pdf|story)$/iu.exec(path)
  return match && match[1] && !match[1].endsWith('/') ? `${match[1]}.fanote` : null
}

const heldCount = (state: PersistedState) => state.skipped.reduce((count, item) => count + (item.held ? 1 : 0), 0)

const parseSecrets = (raw: string | null): Secrets | null => {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<Secrets>
    if (parsed.v !== 1 || typeof parsed.accountId !== 'string' || typeof parsed.deviceId !== 'string' || typeof parsed.token !== 'string' || typeof parsed.email !== 'string' || typeof parsed.vaultSecret !== 'string') return null
    const username = typeof parsed.username === 'string' ? parsed.username : null
    const credential: SyncCredential = parsed.credential === 'device-key' ? 'device-key' : 'password'
    return { v: 1, accountId: parsed.accountId, deviceId: parsed.deviceId, token: parsed.token, expiresAt: typeof parsed.expiresAt === 'string' ? parsed.expiresAt : '', email: parsed.email, vaultSecret: parsed.vaultSecret, username, credential }
  } catch {
    return null
  }
}

/**
 * Runs `task` for every item, `limit` at a time. After the first failure no worker takes another item, and the
 * call settles only once every worker has finished the one it holds, with that first error. A cycle that failed
 * must not leave workers behind that still write files and change the sync state: the state is saved and a new
 * cycle can start right after, and a crash in between would leave new disk content with an old base.
 */
const runLimited = async <T>(items: T[], limit: number, task: (item: T) => Promise<void>, weighting?: { weight: (item: T) => number; budget: number }) => {
  let index = 0
  let failed = false
  let failure: unknown
  let held = 0
  let running = 0
  let waiters: Array<() => void> = []
  const wake = () => { const list = waiters; waiters = []; for (const resolve of list) resolve() }
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed && index < items.length) {
      const item = items[index]
      const weight = weighting ? weighting.weight(item) : 0
      // A big file waits until the uploads in flight have released enough of the byte budget; it always runs alone at worst.
      if (weighting && running > 0 && held + weight > weighting.budget) {
        await new Promise<void>((resolve) => { waiters.push(resolve) })
        continue
      }
      index += 1
      held += weight
      running += 1
      try {
        await task(item)
      } catch (error) {
        if (!failed) failure = error
        failed = true
        return
      } finally {
        held -= weight
        running -= 1
        wake()
      }
    }
  })
  await Promise.all(workers)
  if (failed) throw failure
}

/** A deleted file of the account whose earlier versions are still stored. `path` is null when its name cannot be read. */
export type DeletedCloudFile = { id: string; revision: number; deletedAt: string; bytes: number; path: string | null }

export class SyncEngine {
  /** Something happened (an upload, a download, a delete) that can change the account's storage numbers. */
  private accountStale = true
  private accountFetchedAt = 0
  private host: SyncHostApi | null = null
  private options: SyncEngineOptions | null = null
  private api: SyncApi
  private session: SyncSession | null = null
  private keys: SyncKeys | null = null
  private vaultSecretBase64: string | null = null
  private vaultId: string | null = null
  private state: PersistedState | null = null
  private listeners = new Set<() => void>()
  private snapshot: SyncPublicState
  private inFlight: Promise<void> | null = null
  private queued = false
  /** Compare the local manifest with the server's in the next cycle: after sign-in or start, and after the connection came back. */
  private needsReconcile = true
  private failures = new Map<string, string>()
  /**
   * The smallest upload (ciphertext bytes) refused with 413, its reason and when. Files at least this large are not
   * sent again until TOO_LARGE_RETRY_MS has passed: an upload of 100+ MB on every cycle could never succeed.
   */
  private tooLarge: { bytes: number; reason: string; at: number } | null = null
  /** `GET /limits`, read at most once an hour (every 5 minutes while the fallbacks are in use). */
  private uploadLimitsCache: { limits: SyncUploadLimits; until: number } | null = null
  /** File ids with a chunked upload running here: at most one upload per file. */
  private uploadingFiles = new Set<string>()
  /** Remote names this Windows device cannot store: recorded once, shown in the failure list, never retried. */
  private unsupportedNames = new Map<string, string>()
  /** During a pull on a case-folding disk: the folded name of each tracked or just-pulled note and the path that holds it. */
  private foldIndex: Map<string, { path: string; id: string }> | null = null
  private timer: number | null = null
  /** While the server throttles, nothing starts a request: only the scheduled resume runs, at this time (epoch ms). A manual sync waits for it too. */
  private throttledUntil = 0
  private debounce: number | null = null
  /** Local files already reported as unreadable. A file that stays unreadable is reported once, not on every cycle. */
  private readonly unreadableLogged = new Set<string>()
  /** Id -> revision that came damaged from another device. It is neither written over a file here nor downloaded again. */
  private readonly damagedThere = new Map<string, number>()
  private readonly cleared = new Set<string>()
  /** Server copies of story scenes this session saw (revision and plain bytes), to check uploads against without a download. */
  private readonly storyBases = new Map<string, { revision: number; bytes: Uint8Array }>()
  private rememberStoryBase(path: string, revision: number, bytes: Uint8Array) {
    if (storyRoleOf(path) !== 'scene') return
    this.storyBases.delete(path)
    this.storyBases.set(path, { revision, bytes })
    if (this.storyBases.size > 400) this.storyBases.delete(this.storyBases.keys().next().value!)
  }
  /** True from account creation until the settings round trip has stored "cloud sync off". */
  private newAccountHold = false
  private disposed = false
  /** Set by a logout, a switch-off, a vault switch or a quit: a running cycle takes no further file after the one in flight. Cleared when the next cycle starts. */
  private stopRequested = false
  /** A logout (or account removal) is running: nothing new starts until the session is gone. */
  private leaving = false
  /** A vault switch or a sign-in is replacing the vault or the state: no cycle may start in between (it would pair the new vault with the old state). */
  private switching = 0
  private windowListeners: Array<() => void> = []
  private readonly localChangeListeners = new Set<() => void>()

  /** Other components (shares) learn about every local save. */
  // ── Merge bases ─────────────────────────────────────────────────────────
  // The version of a note this device last had in common with the server, kept so a later clash can be merged
  // three-way (see autoMerge.ts). It is stored encrypted with the vault's data key (the exact ciphertext the
  // server holds where there is one) in its own slot of the sync state store, one slot per file. Writing it is
  // best effort and runs behind the cycle: a missing or outdated base only means the clash keeps both files.
  // `plain` is a promise while the base of a `.fanote` is still being packed; null then means there is none to keep.
  private readonly pendingBases = new Map<string, { slot: Promise<string>; record: { revision: number; sha256: string; blob: Uint8Array | null; plain: Uint8Array | Promise<Uint8Array | null> | null; /** Counted in `pendingBaseBytes`. */ size: number } | null }>()
  private pendingBaseBytes = 0
  private baseWriter: Promise<void> | null = null

  private mergeBasesOn(path: string) {
    if (!this.options?.mergeBases) return false
    if (isFamdSyncPath(path) || isFanoteSyncPath(path)) return true
    // `.fanotes/` data files merge per key against the version both devices had (see metaMerge.ts).
    const policy = metaSyncPolicy(path)
    return policy === 'merge' || policy === 'three-way'
  }

  private baseSlot(id: string, accountId = this.state?.accountId ?? '') {
    return sha256Hex(new TextEncoder().encode(`fanotes-sync-merge-base\n${accountId}\n${this.vaultId ?? ''}\n${id}`))
  }

  /** Remembers the canonical bytes of revision `revision` (server ciphertext `blob`, or the plain bytes to encrypt). */
  private keepBase(path: string, id: string, revision: number, sha256: string, source: { blob?: Uint8Array; plain?: Uint8Array; /** The whole `.fanote` when `blob` is its ciphertext: a base keeps only its manifest facts and text entries. */ archive?: Uint8Array }) {
    if (!this.mergeBasesOn(path) || !sha256) return
    let { blob, plain }: { blob?: Uint8Array; plain?: Uint8Array | Promise<Uint8Array | null> } = source
    let size = source.blob?.byteLength ?? source.plain?.byteLength ?? 0
    if (isFanoteSyncPath(path)) {
      const archive = source.archive ?? source.plain
      const parts = archive ? fanoteBaseParts(archive, sha256) : null
      if (!parts) {
        // Too big or unreadable: no older base of this file is used for the next clash either.
        this.dropBase(id)
        return
      }
      blob = undefined
      plain = runNoteWork('fanoteBase', { parts }).catch(() => null)
      size = parts.size
    }
    const previous = this.pendingBases.get(id)
    const previousSize = previous?.record?.size ?? 0
    if (size > MAX_MERGE_BASE_BYTES || this.pendingBaseBytes - previousSize + size > MAX_PENDING_BASE_BYTES) {
      // Too big to keep: make sure no older base of this file is used for the next clash either.
      this.dropBase(id)
      return
    }
    this.pendingBaseBytes += size - previousSize
    this.pendingBases.set(id, { slot: previous?.slot ?? this.baseSlot(id), record: { revision, sha256, blob: blob ?? null, plain: blob ? null : plain ?? null, size } })
    this.startBaseWriter()
  }

  /** Every merge-base slot this session may have written in this vault: tracked files and bases still queued. */
  private sessionBaseSlots(): Promise<string[]> {
    if (!this.options?.mergeBases || !this.state) return Promise.resolve([])
    const ids = new Set(this.pendingBases.keys())
    for (const [path, base] of Object.entries(this.state.files)) if (this.mergeBasesOn(path)) ids.add(base.id)
    return Promise.all([...ids].map((id) => this.baseSlot(id)))
  }

  private async removeBaseSlots(slots: string[]) {
    const host = this.host
    if (!host || !slots.length) return
    await runLimited(slots, 8, async (slot) => {
      // Best effort: a slot that cannot be removed holds ciphertext whose key left with the session.
      await host.writeState(slot, null).catch(() => undefined)
    })
  }

  private dropBase(id: string) {
    if (!this.options?.mergeBases) return
    const previous = this.pendingBases.get(id)
    if (previous?.record) this.pendingBaseBytes -= previous.record.size
    this.pendingBases.set(id, { slot: previous?.slot ?? this.baseSlot(id), record: null })
    this.startBaseWriter()
  }

  private startBaseWriter() {
    if (this.baseWriter || !this.host) return
    const host = this.host
    const keys = this.keys
    this.baseWriter = (async () => {
      while (this.pendingBases.size) {
        // Signed out meanwhile: the bases belonged to that session and are not written any more.
        if (!this.session) {
          this.pendingBases.clear()
          this.pendingBaseBytes = 0
          break
        }
        const [id, item] = this.pendingBases.entries().next().value!
        // Still being packed: it stays in the list (where `loadBase` finds it) until it is ready. Everything is looked at
        // again then, as the session may be gone or a newer base may have taken its place.
        if (item.record?.plain instanceof Promise) {
          const { record } = item
          const plain = await record.plain
          record.plain = plain
          const size = plain?.byteLength ?? 0
          if (this.pendingBases.get(id) === item) this.pendingBaseBytes += size - record.size
          record.size = size
          if (!plain) item.record = null
          continue
        }
        this.pendingBases.delete(id)
        const { record } = item
        if (record) this.pendingBaseBytes -= record.size
        try {
          const slot = await item.slot
          if (!record) {
            await host.writeState(slot, null)
            continue
          }
          const plain = record.plain as Uint8Array | null
          const blob = record.blob ?? (keys && plain ? await encryptBytes(keys, id, plain) : null)
          if (!blob) continue
          await host.writeState(slot, await runNoteWork('packBase', { id, revision: record.revision, sha256: record.sha256, blob }))
        } catch {
          // Best effort: without this base the next clash of the file keeps both files.
        }
      }
    })().finally(() => { this.baseWriter = null; if (this.pendingBases.size) this.startBaseWriter() })
  }

  /** Waits until every base handed over so far is stored (end of a cycle, tests). */
  async flushMergeBases() {
    while (this.baseWriter) await this.baseWriter
  }

  /** The canonical bytes of the version `base` names, or null when this device does not have exactly that version. */
  private async loadBase(path: string, base: LocalBase | undefined): Promise<Uint8Array | null> {
    if (!base || !base.sha256 || !this.host || !this.keys || !this.mergeBasesOn(path)) return null
    try {
      const pending = this.pendingBases.get(base.id)
      let blob: Uint8Array | null = null
      let plain: Uint8Array | null = null
      if (pending) {
        if (!pending.record || pending.record.revision !== base.revision || pending.record.sha256 !== base.sha256) return null
        blob = pending.record.blob
        plain = await pending.record.plain
        if (!blob && !plain) return null
      } else {
        const raw = await this.host.readState(await this.baseSlot(base.id))
        if (!raw) return null
        blob = await runNoteWork('openBase', { raw, id: base.id, revision: base.revision, sha256: base.sha256 })
        if (!blob) return null
      }
      const bytes = plain ?? (blob ? await decryptBytes(this.keys, base.id, blob) : null)
      // A `.fanote` base is not the archive: it names the archive's hash inside (`parseFanoteBase` checks it).
      if (!bytes || (!isFanoteSyncPath(path) && await sha256Hex(bytes) !== base.sha256)) return null
      return bytes
    } catch {
      return null
    }
  }

  onLocalChange(listener: () => void) {
    this.localChangeListeners.add(listener)
    return () => { this.localChangeListeners.delete(listener) }
  }

  private readonly syncRequestListeners = new Set<() => void>()

  /** Other components (shares) learn when the user asks for a sync or the network came back. */
  onSyncRequest(listener: () => void) {
    this.syncRequestListeners.add(listener)
    return () => { this.syncRequestListeners.delete(listener) }
  }

  constructor(api?: SyncApi) {
    this.api = api ?? new SyncApi()
    this.snapshot = { status: 'unavailable', account: null, vaultId: null, lastSyncAt: null, error: null, progress: null, pausedUntil: null, pendingLocal: 0, trackedFiles: 0, heldRemote: 0, conflicts: [], openConflicts: 0, failed: [], log: [], info: null, vaultSync: true }
  }

  // ── External store API ──────────────────────────────────────────────────

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getState = () => this.snapshot

  private setState(patch: Partial<SyncPublicState>) {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of [...this.listeners]) {
      try { listener() } catch (error) { console.error('[sync] listener failed', error) }
    }
  }

  private pathOptions(): SyncPathOptions {
    return {
      excludedPrefixes: this.options?.excludedPrefixes?.() ?? [],
      includeRecognitionModel: this.options?.includeRecognitionModel?.() ?? false,
      includeHistory: this.options?.includeHistory?.() ?? false,
      includeAttachments: this.options?.includeAttachments?.() ?? true,
      windowsNames: this.usesWindowsNames(),
      foldCase: this.foldsCase(),
    }
  }

  /** Windows and macOS disks hold one file for names that differ only in case (macOS also in Unicode form). */
  private foldsCase() {
    return this.options?.platform === 'win32' || this.options?.platform === 'darwin' || this.options?.windowsVolume === true
  }

  // Everything inside the engine, including the persisted bases, uses the same names
  // as the editor and the write queue. Only encrypted paths and ids cross this boundary.
  private windows: WindowsNames | null = null

  usesWindowsNames() {
    return this.options?.platform === 'win32' || this.options?.windowsVolume === true
  }

  private serverPath(path: string) {
    return this.usesWindowsNames() ? originalPath(path) : path
  }

  localPath(path: string) {
    if (!this.usesWindowsNames()) return path
    this.windows ??= new WindowsNames(Object.keys(this.state?.files ?? {}))
    return this.windows.local(path)
  }

  private isServerPath(path: string) {
    return isSyncablePath(path, SERVER_PATHS) && !path.includes('\\')
  }

  /** Where a version from the server goes: into the file that is here under this name, also in another spelling of it. */
  private placeOf(known: string | null | undefined, remote: string) {
    return known && this.serverPath(known).normalize('NFC') === remote.normalize('NFC') ? known : this.localPath(remote)
  }

  /** `placeOf` for a name that this disk can hold, else null. */
  private pathHere(known: string | undefined, remote: string) {
    const windows = this.usesWindowsNames()
    if (windows && !this.isServerPath(remote)) return null
    const path = this.placeOf(known, remote)
    return windows && this.tooLong(path) ? null : path
  }

  private reserveWindowsNames(scanned: readonly SyncScanEntry[]) {
    const paths = [...Object.keys(this.state?.files ?? {}), ...scanned.map((file) => file.path)]
    this.windows = new WindowsNames(paths.filter((path) => !path.split('/').some(isWindowsUnsafeSyncName)))
  }

  private tooLong(path: string) {
    return path.length > 1024 || path.split('/').some((part) => part.length > 255
      || (this.options?.windowsVolume && new TextEncoder().encode(part).length > 255))
  }

  private foldedPath(path: string) {
    return path.normalize('NFC').toLowerCase()
  }

  private acceptsPath(path: string) {
    return isSyncablePath(path, this.pathOptions()) && !this.blockedSidecars.has(path)
  }

  /** Local-only PDF text sidecars (`.fanotes/pdf-ocr|page-text/<hash>.json`) whose recorded PDF is in a folder kept on this device. Rebuilt on every push. */
  private blockedSidecars = new Set<string>()
  private sidecarPaths = new Map<string, string | null>()
  /** Drawing records to write once the pull is through, by path. */
  private readonly mergedInkRecords = new Map<string, string>()
  /** Why a held-back sidecar could not be classified; listed as failed so it is never dropped silently. */
  private sidecarProblems = new Map<string, string>()

  /**
   * The sidecar name is a hash, so the folder check reads the record's own `path`. The text of a PDF in an excluded
   * folder must not reach the server through its sidecar. A sidecar that cannot be read is held back too.
   * Blocked sidecars are neither uploaded nor deleted remotely: another device may still sync that PDF.
   */
  private async refreshBlockedSidecars(scanned: readonly SyncScanEntry[]) {
    const prefixes = this.options?.excludedPrefixes?.() ?? []
    const blocked = new Set<string>()
    const problems = new Map<string, string>()
    if (!this.host || !prefixes.length) {
      this.blockedSidecars = blocked
      this.sidecarProblems = problems
      this.sidecarPaths.clear()
      return
    }
    const seen = new Map<string, string | null>()
    const host = this.host
    const keyOf = (entry: SyncScanEntry) => `${entry.path}\0${entry.size}\0${entry.mtimeMs}`
    const sidecars = scanned.filter((entry) => SIDECAR_PATH.test(entry.path))
    // Sidecars not yet classified are read a few at a time; the results are applied in scan order below.
    const unread = sidecars.filter((entry) => this.sidecarPaths.get(keyOf(entry)) === undefined)
    const readRecorded = new Map<SyncScanEntry, string | null>()
    const reads = await mapLimited(unread, SIDECAR_READ_CONCURRENCY, async (entry): Promise<string | null> => {
      // The writer allows 4 MiB; read up to SIDECAR_READ_MAX so a large page-text record is still classified.
      if ((entry.size ?? 0) > SIDECAR_READ_MAX) return null
      try {
        const parsed = JSON.parse(new TextDecoder().decode(await host.read(entry.path)))
        if (parsed && typeof parsed.path === 'string') return parsed.path
      } catch { /* unreadable: held back and listed below */ }
      return null
    })
    unread.forEach((entry, index) => readRecorded.set(entry, reads[index]))
    for (const entry of sidecars) {
      const key = keyOf(entry)
      const value: string | null = this.sidecarPaths.get(key) ?? readRecorded.get(entry) ?? null
      seen.set(key, value)
      if (value === null) {
        blocked.add(entry.path)
        problems.set(entry.path, 'Zurückgehalten: Der Textindex dieser PDF-Datei lässt sich nicht lesen, daher ist unklar, ob sie in einem lokalen Ordner liegt.')
      } else if (pathIsSyncExcluded(value, prefixes, this.foldsCase())
        || (this.usesWindowsNames() && pathIsSyncExcluded(originalPath(value), prefixes.map(originalPath), true))) blocked.add(entry.path)
    }
    this.sidecarPaths = seen
    this.blockedSidecars = blocked
    this.sidecarProblems = problems
  }

  private diagnose(event: SyncDiagnosticEvent) {
    try { this.options?.onDiagnostic?.(event) } catch { /* counting never disturbs the sync */ }
  }

  /** Tells the diagnostics about a conflict. `base`: the version both sides started from, as it was before the decision. */
  private diagnoseConflict(path: string, facts: ConflictFacts, from: { base?: LocalBase; bytes?: number; deviceId?: string | null; copyPath?: string; copyHolds?: 'local' | 'remote' }) {
    const device = from.deviceId ? this.snapshot.info?.devices?.find((item) => item.id === from.deviceId) : undefined
    this.diagnose({
      event: 'conflict',
      path,
      ...(from.copyPath ? { copyPath: from.copyPath, copyHolds: from.copyHolds ?? 'local' } : {}),
      kind: kindOfSyncPath(path, this.state?.files),
      size: sizeWord(from.bytes),
      baseAge: from.base?.mtimeMs ? ageWord((this.options?.now?.() ?? Date.now()) - from.base.mtimeMs) : 'unknown',
      localPlatform: platformWord(this.options?.platform),
      remotePlatform: platformWord(device?.platform),
      ...facts,
    })
  }

  private log(level: SyncLogEntry['level'], text: string) {
    const entry = { at: new Date(this.options?.now?.() ?? Date.now()).toISOString(), level, text }
    this.setState({ log: [...this.snapshot.log, entry].slice(-MAX_LOG) })
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────

  attach(host: SyncHostApi, options: SyncEngineOptions) {
    // Every file operation names the vault this engine is bound to; the desktop host refuses it after a vault switch
    // so a running cycle can never write vault A's data into vault B (or push B's files against A's state).
    const id = () => this.vaultId ?? undefined
    this.host = {
      ...host,
      scan: (_vault, complete) => (complete ? host.scan(id(), true) : host.scan(id())),
      read: (path) => host.read(path, id()),
      // The vault id is the engine's own: the fourth argument is ignored here.
      write: (path, bytes, mtimeMs, _vault, expect) => (expect ? host.write(path, bytes, mtimeMs, id(), expect) : host.write(path, bytes, mtimeMs, id())),
      remove: (path, _vault, expect) => (expect ? host.remove(path, id(), expect) : host.remove(path, id())),
      ...(host.unavailable ? { unavailable: () => host.unavailable!(id()) } : {}),
      ...(host.stat ? { stat: (path: string) => host.stat!(path, id()) } : {}),
    }
    this.options = options
    this.api.clientHeader = () => (options.fanoteCapable?.() === false ? null : this.capabilityHeader())
  }

  // ── .fanote migration state (docs/FANOTE_FORMAT.md 11.2) ──────────────────────────────────────────────

  private fanoteView: FanoteFormatView | null = null
  private fanoteViewAt = 0
  /** The GET /formats/fanote in flight, shared by every caller that asks meanwhile. */
  private fanoteViewRequest: { session: SyncSession; promise: Promise<FanoteFormatView> } | null = null

  private forgetFanoteView() {
    this.fanoteView = null
    this.fanoteViewAt = 0
    this.fanoteViewRequest = null
  }

  private noteFanoteView(view: FanoteFormatView | null | undefined) {
    if (!view || typeof view !== 'object' || typeof view.state !== 'string') return
    this.fanoteView = view
    this.fanoteViewAt = Date.now()
  }

  /**
   * The account's migration state. Goes through this engine's API, so it carries the capability header. Callers that
   * ask often (the new-note policy, the archive gate, the sweeps) pass `maxAgeMs` and get the last answer while it is
   * that young; everyone shares the request in flight, so one sync cycle asks the server once, not once per caller.
   * A 401 signs out (see `sessionRejected`). `fetchedSince` (a Date.now() value) accepts the last answer when it arrived
   * at or after that moment: a pass that began, fetched and moved on within one millisecond must not ask again.
   */
  async fanoteFormatState(options: { maxAgeMs?: number; fetchedSince?: number } = {}): Promise<FanoteFormatView> {
    const session = this.session
    if (!session) throw new Error('Nicht angemeldet.')
    const maxAgeMs = options.maxAgeMs ?? 0
    if (maxAgeMs > 0 && this.fanoteView && Date.now() - this.fanoteViewAt <= maxAgeMs) return this.fanoteView
    const since = options.fetchedSince ?? 0
    if (since > 0 && this.fanoteView && this.fanoteViewAt >= since) return this.fanoteView
    if (this.fanoteViewRequest?.session === session) return this.fanoteViewRequest.promise
    const request = { session, promise: null as unknown as Promise<FanoteFormatView> }
    request.promise = (async () => {
      try {
        const view = await this.api.fanoteFormatState(session)
        if (this.session === session) this.noteFanoteView(view)
        return view
      } catch (error) {
        if (error instanceof SyncApiError && error.unauthorized) await this.sessionRejected(session).catch(() => undefined)
        throw error
      } finally {
        if (this.fanoteViewRequest === request) this.fanoteViewRequest = null
      }
    })()
    this.fanoteViewRequest = request
    return request.promise
  }

  /** One migration step (claim, heartbeat, progress, release, done, abort, revert) with this engine's session and header. */
  async fanoteFormatStep(step: FanoteStep, body: { done?: number; total?: number } = {}): Promise<FanoteFormatView> {
    const session = this.session
    if (!session) throw new Error('Nicht angemeldet.')
    try {
      const view = await this.api.fanoteFormatStep(session, step, body)
      this.noteFanoteView(view)
      return view
    } catch (error) {
      if (error instanceof SyncApiError) this.noteFanoteView(error.body?.fanote as FanoteFormatView | undefined)
      if (error instanceof SyncApiError && error.unauthorized) await this.sessionRejected(session).catch(() => undefined)
      throw error
    }
  }

  /**
   * True once the server closed its gate for clients without `.fanote` support (a device converts, or the account
   * was converted or is converting back). Only then may archives and the deletes of the legacy notes they replace go
   * out: before, old clients would get files they cannot read and lose notes they can. Asked at most once a minute;
   * unknown (offline, an older server) counts as no.
   */
  private async archivesAllowed(): Promise<boolean> {
    if (!this.session) return false
    try { await this.fanoteFormatState({ maxAgeMs: FANOTE_VIEW_MAX_AGE_MS }) } catch { /* the last known state, else no */ }
    const view = this.fanoteView
    return Boolean(view && (view.gate || FANOTE_GATE_STATES.has(view.state)))
  }

  /** A legacy note path with a local archive of the same stem (`.fanotes/` data is never a note). */
  private shadowedByArchive(path: string, present: ReadonlySet<string>) {
    return !path.startsWith(`${INTERNAL_DIRECTORY}/`) && replacedByArchive(path, present)
  }

  /** `desktop/<version> (<platform>); formats=fanote1` (the server's FANOTE-SERVER-API 1). */
  private capabilityHeader() {
    const raw = this.options?.appVersion?.() ?? ''
    const version = /^\d+(?:\.\d+)*(?:-[0-9A-Za-z.]+)?(?:\+[0-9A-Za-z.]+)?$/u.test(raw) ? raw : '0.0.0'
    // The web build is read-only for archives and has its own product name; it sends no desktop header.
    const platform = this.options?.platform === 'win32' ? 'windows' : this.options?.platform === 'darwin' ? 'macos' : this.options?.platform === 'linux' ? 'linux' : null
    if (!platform) return null
    return `desktop/${version} (${platform}); formats=fanote1`
  }

  private fanoteGenerator() {
    return { app: 'FaNotes', version: this.options?.appVersion?.() || '0.0.0', platform: this.options?.platform === 'win32' ? 'windows' : this.options?.platform ?? 'linux' }
  }

  /** Busy for a conflict resolution (see `conflictBusy` in the options). */
  private conflictBusy(path: string): ConflictBusyReason | null {
    const check = this.options?.conflictBusy
    if (!check) return this.pathBusy(path) ? 'unsaved' : null
    return check(path)
  }

  /**
   * Lets the app save what it still holds for the files of a conflict (see `prepareConflict` in the options). The
   * conflicts page calls it before it reads the two versions, so the comparison shows what is really on disk.
   */
  async prepareConflictFiles(group: ConflictGroup, lock = false): Promise<ReadonlySet<string>> {
    const prepare = this.options?.prepareConflict
    const paths = group.pairs.flatMap((pair) => [pair.path, pair.copyPath])
    if (!prepare) return new Set()
    try {
      const result = await prepare(paths, { lock })
      // A file whose working copy could not be packed is not on disk as the app holds it: never decided on.
      return new Set((result?.failed ?? []).filter((path) => paths.includes(path)))
    } catch (error) {
      this.log('warn', `Konflikt „${group.title}“: offene Änderungen konnten nicht gespeichert werden (${error instanceof Error ? error.message : String(error)}).`)
      return new Set(paths)
    }
  }

  /** The renderer's busy check knows logical paths (`A/X.md`); a `.fanote` is busy when the note it holds is open under any of them. */
  private pathBusy(path: string) {
    const busy = this.options?.isPathBusy
    if (!busy) return false
    if (busy(path)) return true
    if (!isFanoteSyncPath(path)) return false
    const stem = path.slice(0, -'.fanote'.length)
    return ['.md', '.markdown', '.famd', '.pdf', '.story'].some((extension) => busy(`${stem}${extension}`))
  }

  /** The server's upload limits (`GET /limits`); the documented fallbacks when it cannot be read. */
  private async uploadLimits(): Promise<SyncUploadLimits> {
    const now = Date.now()
    if (this.uploadLimitsCache && now < this.uploadLimitsCache.until) return this.uploadLimitsCache.limits
    try {
      const limits = await this.api.uploadLimits()
      this.uploadLimitsCache = { limits, until: now + 60 * 60_000 }
      return limits
    } catch (error) {
      if (error instanceof SyncApiError && error.aborted) throw error
      this.uploadLimitsCache = { limits: DEFAULT_UPLOAD_LIMITS, until: now + 5 * 60_000 }
      return DEFAULT_UPLOAD_LIMITS
    }
  }

  /**
   * Encrypts a file for upload. When a chunked upload of exactly this plaintext against this base is still open, its
   * nonce is used again, so the ciphertext is the one the server already holds and the upload resumes. A different
   * plaintext always gets a fresh nonce (reusing it would break AES-GCM).
   */
  private async encryptForUpload(path: string, fileId: string, baseRevision: number, plain: Uint8Array, plainSha256: string) {
    if (!this.keys) throw new Error('Nicht angemeldet.')
    const pending = this.state?.uploads?.[path]
    if (pending && pending.fileId === fileId && pending.baseRevision === baseRevision && pending.plainSha256 === plainSha256 && /^[0-9a-f]{24}$/u.test(pending.iv)) {
      const iv = new Uint8Array(pending.iv.match(/../gu)!.map((pair) => parseInt(pair, 16)))
      return encryptBytes(this.keys, fileId, plain, iv)
    }
    return encryptBytes(this.keys, fileId, plain)
  }

  /** Uploads of this session that the saved state does not know yet, by file id, each with its slot and the state it belongs to. */
  private readonly sentOpen = new Map<string, { slot: string; from: number; state: PersistedState }>()
  private sentChain: Promise<unknown> = Promise.resolve()

  /** One slot per file, named after this sync state: another account or vault, or a state started again, never meets it. */
  private sentSlot(state: PersistedState, id: string) {
    return sha256Hex(new TextEncoder().encode(`fanotes-sync-sent\n${state.accountId}\n${this.vaultId ?? ''}\n${state.sentKey ?? ''}\n${id}`))
  }

  private async readSent(slot: string, id: string): Promise<SentUpload[]> {
    const raw = await this.host!.readState(slot)
    if (!raw) return []
    try {
      const parsed = JSON.parse(raw) as { v?: unknown; kind?: unknown; id?: unknown; uploads?: unknown }
      if (parsed.v !== 1 || parsed.kind !== 'sent' || parsed.id !== id || !Array.isArray(parsed.uploads)) return []
      return (parsed.uploads as SentUpload[]).filter((item) => typeof item?.blob === 'string' && typeof item.from === 'number' && item.record?.id === id && typeof item.record.sha256 === 'string' && typeof item.record.size === 'number')
    } catch {
      return []
    }
  }

  /**
   * Written down before the file is sent: an app that is killed, or a connection that breaks, between the server's write and
   * the saved state must know its own version again. Best effort: without it both versions are kept, as for a clash.
   */
  private async rememberSent(upload: SentUpload) {
    const { state, host } = this
    if (!state || !host) return
    const { id } = upload.record
    if (!state.sentKey) {
      state.sentKey = crypto.randomUUID()
      await this.persistState().catch((error) => this.reportStateFailure(error))
    }
    const slot = await this.sentSlot(state, id)
    this.sentOpen.set(id, { slot, from: upload.from, state })
    const write = this.sentChain.then(async () => {
      const earlier = (await this.readSent(slot, id)).filter((item) => item.from === upload.from && item.blob !== upload.blob)
      await host.writeState(slot, JSON.stringify({ v: 1, kind: 'sent', id, uploads: [...earlier, upload].slice(-MAX_SENT_UPLOADS) }))
    })
    this.sentChain = write.catch(() => undefined)
    await this.sentChain
  }

  /** The upload of this computer that the server's version `entry` is, byte for byte. A failed look throws: it decides nothing. */
  private async sentAs(entry: SyncRemoteEntry, plainSha256: string): Promise<SentUpload | null> {
    const { state } = this
    if (!state?.sentKey || !this.host || !entry.sha256) return null
    const slot = await this.sentSlot(state, entry.id)
    await this.sentChain
    const uploads = await this.readSent(slot, entry.id)
    if (!uploads.length) return null
    // Settled with this version, whoever wrote it (see `settledSent`).
    if (this.sentOpen.get(entry.id)?.state !== state) this.sentOpen.set(entry.id, { slot, from: uploads.at(-1)!.from, state })
    return uploads.find((item) => item.blob === entry.sha256 && item.record.sha256 === plainSha256) ?? null
  }

  /** The uploads whose file has another version in `state` than the one they were built on. Once it is saved nobody needs them. */
  private settledSent(state: PersistedState) {
    if (!this.sentOpen.size) return []
    const revisions = new Map(Object.values(state.files).map((base) => [base.id, base.revision]))
    return [...this.sentOpen].filter(([id, open]) => open.state === state && (revisions.get(id) ?? 0) !== open.from)
  }

  private forgetSent(settled: ReturnType<SyncEngine['settledSent']>) {
    const { host } = this
    if (!host) return
    for (const [id, open] of settled) this.sentChain = this.sentChain.then(async () => {
      // Sent again meanwhile, from the version that is known now.
      if (this.sentOpen.get(id) !== open) return
      this.sentOpen.delete(id)
      await host.writeState(open.slot, null)
    }).catch(() => undefined)
  }

  /**
   * The server's version of `path` is this computer's own upload whose answer was lost, and the file here is not that version any
   * more: changed, renamed or trashed since. From here on it is the common version, and what happened since is an edit of it.
   */
  private async adoptSent(path: string, entry: SyncRemoteEntry, sent: SentUpload) {
    if (this.mergeBasesOn(path) && Number(entry.size) <= MAX_MERGE_BASE_BYTES) {
      // For a merge with another device's later version. Its text is not here any more.
      try {
        const download = await this.api.download(this.session!, entry.id)
        if (!('deleted' in download) && download.sha256 === entry.sha256 && await sha256Hex(download.blob) === entry.sha256) {
          const plain = await decryptBytes(this.keys!, entry.id, download.blob)
          this.rememberStoryBase(path, entry.revision, plain)
          this.keepBase(path, entry.id, entry.revision, sent.record.sha256, { blob: download.blob, archive: plain })
        }
      } catch (error) {
        if (cycleWide(error)) throw error
      }
    }
    // No time: the push compares the file with it.
    this.state!.files[path] = { ...sent.record, revision: entry.revision, mtimeMs: 0 }
    this.uploadRefusals.delete(path)
  }

  /** Forgets a chunked upload and asks the server to drop it. A failed DELETE is harmless: the server expires it. */
  private async dropPendingUpload(path: string, abort = true) {
    const pending = this.state?.uploads?.[path]
    if (!pending || !this.state) return
    delete this.state.uploads![path]
    if (!Object.keys(this.state.uploads!).length) delete this.state.uploads
    if (abort && this.session) await this.api.abortUpload(this.session, pending.fileId, pending.uploadId).catch(() => undefined)
    await this.persistState().catch((error) => this.reportStateFailure(error))
  }

  /**
   * Sends one encrypted file: a plain PUT, or the chunked upload for bodies above `minBytes` (and whenever a proxy
   * refuses the PUT as too large) when the server advertises it (`limits.chunked`); without it a proxy's 413 means
   * "too large" like the server's. Resolves to the new revision; refusals are thrown as the same `SyncApiError`s a
   * PUT gives (409 stale / guard with the entry), so the callers settle both the same way.
   */
  private async sendBlob(path: string, fileId: string, baseRevision: number, meta: string, blobSha256: string, blob: Uint8Array, flags: { blank?: boolean; clear?: boolean }, plainSha256: string, watch?: { size: number; mtimeMs: number }): Promise<number> {
    if (!this.session) throw new Error('Nicht angemeldet.')
    const pending = this.state?.uploads?.[path]
    // An open upload of other bytes (the file changed, or the base moved): drop it before anything else is sent.
    if (pending && !(pending.fileId === fileId && pending.sha256 === blobSha256 && pending.size === blob.byteLength && pending.baseRevision === baseRevision)) await this.dropPendingUpload(path)
    const limits = await this.uploadLimits()
    // The server no longer offers chunked uploads (an older one is back): an open upload cannot be finished.
    if (!limits.chunked && this.state?.uploads?.[path]) await this.dropPendingUpload(path, false)
    if (limits.chunked && (blob.byteLength > limits.minChunkedBytes || this.state?.uploads?.[path])) return this.uploadChunked(path, fileId, baseRevision, meta, blobSha256, blob, flags, plainSha256, watch)
    try {
      return await this.api.upload(this.session, fileId, baseRevision, meta, blobSha256, blob, flags)
    } catch (error) {
      // A proxy in front of the server refused the body (HTML 413): too large for one request, not for the sync.
      if (limits.chunked && error instanceof SyncApiError && error.tooLarge && error.proxied) {
        this.log('info', `„${path}“ ist zu groß für eine einzelne Anfrage und wird in Teilen hochgeladen.`)
        return this.uploadChunked(path, fileId, baseRevision, meta, blobSha256, blob, flags, plainSha256, watch)
      }
      throw error
    }
  }

  private async uploadChunked(path: string, fileId: string, baseRevision: number, meta: string, blobSha256: string, blob: Uint8Array, flags: { blank?: boolean; clear?: boolean }, plainSha256: string, watch?: { size: number; mtimeMs: number }): Promise<number> {
    if (this.uploadingFiles.has(fileId)) throw new Error(`„${path}“ wird schon hochgeladen.`)
    this.uploadingFiles.add(fileId)
    try {
      return await this.runChunkedUpload(path, fileId, baseRevision, meta, blobSha256, blob, flags, plainSha256, watch)
    } finally {
      this.uploadingFiles.delete(fileId)
      const progress = this.snapshot.progress
      if (progress?.bytes) this.setState({ progress: { phase: progress.phase, done: progress.done, total: progress.total } })
    }
  }

  /** True while the local file still has the size and time it had when it was read (hosts without `stat`: always). */
  private async stillUnchanged(path: string, watch?: { size: number; mtimeMs: number }) {
    if (!watch || !this.host?.stat) return true
    const now = await this.host.stat(path).catch(() => undefined)
    if (now === undefined) return true
    return Boolean(now) && now!.size === watch.size && now!.mtimeMs === watch.mtimeMs
  }

  /** FANOTE-CHUNKED-UPLOAD: create (or resume), sequential chunks with their SHA-256, then complete. */
  private async runChunkedUpload(path: string, fileId: string, baseRevision: number, meta: string, blobSha256: string, blob: Uint8Array, flags: { blank?: boolean; clear?: boolean }, plainSha256: string, watch?: { size: number; mtimeMs: number }): Promise<number> {
    const session = this.session
    if (!session || !this.state) throw new Error('Nicht angemeldet.')
    const limits = await this.uploadLimits()
    const size = blob.byteLength
    let chunkBytes = Math.max(1, Math.min(limits.chunkBytes, limits.maxChunkBytes))
    let offset = 0
    let upload: PendingUpload | null = this.state.uploads?.[path] ?? null
    let restarts = 0
    let retries = 0
    const start = async () => {
      if (upload) await this.dropPendingUpload(path)
      const created = await this.api.createUpload(session, fileId, baseRevision, meta, blobSha256, size, flags)
      upload = { path, fileId, uploadId: created.uploadId, size, sha256: blobSha256, baseRevision, plainSha256, iv: toHex(blob.subarray(0, 12)), createdAt: new Date(this.options?.now?.() ?? Date.now()).toISOString() }
      ;(this.state!.uploads ??= {})[path] = upload
      // Saved before the first chunk: a stop or a crash from here on resumes this upload instead of starting over.
      await this.persistState()
      offset = Number.isInteger(created.offset) && created.offset >= 0 && created.offset <= size ? created.offset : 0
      if (typeof created.chunkBytes === 'number' && created.chunkBytes > 0) chunkBytes = Math.min(chunkBytes, created.chunkBytes, created.maxChunkBytes ?? created.chunkBytes)
    }
    if (upload) {
      try {
        const status = await this.api.uploadStatus(session, fileId, upload.uploadId)
        if (status.size !== size || !Number.isInteger(status.offset) || status.offset < 0 || status.offset > size) throw new SyncApiError(404, 'Der Upload passt nicht mehr zur Datei.')
        offset = status.offset
        this.log('info', `„${path}“: der unterbrochene Upload geht bei ${Math.round((offset / size) * 100)} % weiter.`)
      } catch (error) {
        if (!(error instanceof SyncApiError && error.notFound)) throw error
        await start()
      }
    } else {
      await start()
    }
    const pause = (attempt: number) => new Promise((resolve) => setTimeout(resolve, CHUNK_RETRY_DELAY_MS * attempt))
    const maxSteps = Math.ceil(size / MIN_CHUNK_BYTES) * 3 + 30
    for (let step = 0; step < maxSteps; step += 1) {
      this.checkStop()
      if (!(await this.stillUnchanged(path, watch))) {
        await this.dropPendingUpload(path)
        throw new UploadSuperseded(path)
      }
      const current = upload as PendingUpload | null
      if (!current) throw new Error('Der Upload ging verloren.')
      const progress = this.snapshot.progress
      this.setState({ progress: { phase: progress?.phase ?? 'push', done: progress?.done ?? 0, total: progress?.total ?? 1, bytes: { done: offset, total: size } } })
      if (offset >= size) {
        try {
          const revision = await this.api.completeUpload(session, fileId, current.uploadId, baseRevision, meta, blobSha256, flags)
          await this.dropPendingUpload(path, false)
          return revision
        } catch (error) {
          if (!(error instanceof SyncApiError) || error.aborted) throw error
          if (error.conflict && error.reason === 'incomplete' && error.offset !== null && error.offset < size) {
            offset = error.offset
            continue
          }
          // The answer to an earlier complete was lost and these bytes are the live note now: adopt its revision.
          if (error.conflict && error.entry && error.entry.id === fileId && !error.entry.deleted && error.entry.sha256 === blobSha256 && error.entry.size === size) {
            await this.dropPendingUpload(path, false)
            return error.entry.revision
          }
          if (error.offline && retries < CHUNK_RETRIES) {
            // No answer: complete is repeated (never the upload). The server answers 200, or 409 with this entry.
            retries += 1
            await pause(retries)
            continue
          }
          if ((error.status === 400 || error.notFound) && restarts < 1) {
            // The stored bytes do not match (400) or the upload is gone (404): start once more from the beginning.
            restarts += 1
            await start()
            continue
          }
          // stale / guard / quota: settled by the caller like a PUT. The upload is of no use any more (a guard
          // already removed it). Offline, 426, 429 and 5xx keep it, so the next cycle resumes.
          if (error.conflict || error.status === 507 || error.tooLarge) await this.dropPendingUpload(path)
          throw error
        }
      }
      const end = Math.min(size, offset + chunkBytes)
      const chunk = blob.subarray(offset, end)
      try {
        const next = await this.api.sendChunk(session, fileId, current.uploadId, offset, chunk, await sha256Hex(chunk))
        if (next < offset || next > size) throw new SyncApiError(409, 'Der Upload setzt an der falschen Stelle fort.', null, 'offset')
        offset = next
        retries = 0
      } catch (error) {
        if (!(error instanceof SyncApiError) || error.aborted) throw error
        if (error.conflict && error.reason === 'offset') {
          // The server holds another number of bytes (an answer or a chunk was lost): go on from its offset.
          const known = error.offset ?? (await this.api.uploadStatus(session, fileId, current.uploadId)).offset
          if (Number.isInteger(known) && known >= 0 && known <= size) {
            offset = known
            continue
          }
        }
        if (error.status === 400 && error.reason === 'chunk-hash' && retries < CHUNK_RETRIES) {
          // Damaged on the way: nothing was stored, the same chunk goes again.
          retries += 1
          continue
        }
        if (error.notFound && restarts < 2) {
          // Expired or removed on the server: a new upload.
          restarts += 1
          await start()
          continue
        }
        if (error.tooLarge && chunkBytes > MIN_CHUNK_BYTES) {
          chunkBytes = Math.max(MIN_CHUNK_BYTES, Math.floor(chunkBytes / 2))
          continue
        }
        if (error.offline && retries < CHUNK_RETRIES) {
          // The answer was lost (or never came): the same chunk again. Bytes already stored are answered with 200.
          retries += 1
          await pause(retries)
          continue
        }
        throw error
      }
    }
    throw new Error(`Der Upload von „${path}“ kam nicht voran.`)
  }

  /** Records a 413 for an upload of `bytes` (ciphertext) and returns the reason shown for the files it holds back. */
  private noteTooLarge(bytes: number, error: SyncApiError) {
    const reason = error.proxied ? UPLOAD_TOO_LARGE_MESSAGE : error.message
    const at = this.options?.now?.() ?? Date.now()
    const current = this.refusedUploadSize()
    if (!current || bytes <= current.bytes) this.tooLarge = { bytes, reason, at }
    return reason
  }

  /** The 413 that still holds back uploads of its size, or null once it is older than TOO_LARGE_RETRY_MS. */
  private refusedUploadSize() {
    if (!this.tooLarge) return null
    if ((this.options?.now?.() ?? Date.now()) - this.tooLarge.at >= TOO_LARGE_RETRY_MS) this.tooLarge = null
    return this.tooLarge
  }

  /**
   * The per-file limit for plain bytes: what the server said (GET /account) less the encryption overhead, else
   * 100 MiB. A file has to fit one request unless the server takes chunked uploads (`limits.chunked`, 8.6): the proxy
   * in front of it refuses bodies over ~100 MB, so trusting the server's limit alone sends files that can never arrive.
   */
  private maxFileBytes(limits: SyncUploadLimits | null = this.uploadLimitsCache?.limits ?? null) {
    const told = this.snapshot.info?.usage?.maxFileBytes
    const server = typeof told !== 'number' || !Number.isFinite(told) || told <= ENCRYPTION_OVERHEAD_BYTES ? DEFAULT_MAX_FILE_BYTES + ENCRYPTION_OVERHEAD_BYTES : Math.min(MAX_FILE_BYTES_CEILING, told)
    const request = CHUNKED_UPLOAD_CLIENT && (limits ?? DEFAULT_UPLOAD_LIMITS).chunked ? server : Math.min(server, (limits ?? DEFAULT_UPLOAD_LIMITS).maxSingleRequestBytes)
    return request - ENCRYPTION_OVERHEAD_BYTES
  }

  /** Until this time (epoch ms) a 426 holds every request back; only a manual sync or the scheduled retry asks again. */
  private formatBlockedUntil = 0

  /** Restores a signed-in session (if any) and starts the automatic cycle. */
  async start() {
    if (!this.host || !this.options) return
    this.disposed = false
    if (typeof window !== 'undefined') {
      const kick = () => { if (this.session && this.options?.automatic()) { this.needsReconcile = true; void this.syncNow('online') } }
      const focus = () => { if (this.session && this.options?.automatic()) void this.syncNow('focus') }
      window.addEventListener('online', kick)
      window.addEventListener('focus', focus)
      this.windowListeners.push(() => window.removeEventListener('online', kick), () => window.removeEventListener('focus', focus))
    }
    await this.restoreSession()
  }

  private restoring: Promise<void> | null = null
  private restoreTimer: number | null = null
  private restoreFailures = 0

  /**
   * Reads the stored sign-in and goes on with it. A failure (a keyring that is still locked after the login) is tried
   * again by itself after 5, 15 and then every 60 seconds, and at once with the button in the settings: without that the
   * sync stayed off until the app was restarted. Does nothing once someone signed in.
   */
  restoreSession(): Promise<void> {
    if (this.restoring) return this.restoring
    this.dropRestoreTimer()
    if (!this.host || !this.options || this.disposed || this.session || this.leaving) return Promise.resolve()
    if (this.switching) {
      this.restoreLater()
      return Promise.resolve()
    }
    const run = this.tryRestore(this.host).finally(() => { if (this.restoring === run) this.restoring = null })
    this.restoring = run
    return run
  }

  private dropRestoreTimer() {
    if (this.restoreTimer !== null) window.clearTimeout(this.restoreTimer)
    this.restoreTimer = null
  }

  private async tryRestore(host: SyncHostApi) {
    try {
      this.vaultId = await host.vaultId()
      const secrets = parseSecrets(await host.readSecrets())
      // Signed in by hand (or closed) while the keyring was asked: that sign-in stands.
      if (this.session || this.disposed) return
      if (this.switching) return this.restoreLater()
      if (!secrets) {
        this.restoreFailures = 0
        this.setState({ status: 'signed-out', vaultId: this.vaultId, error: null })
        return
      }
      await this.adoptSecrets(secrets)
      this.restoreFailures = 0
      this.setState({ error: null })
      this.log('info', `Angemeldet als ${secrets.username || secrets.email}.`)
      this.schedule(0)
    } catch (error) {
      if (this.disposed) return
      if (this.switching) return this.restoreLater()
      // Half a session (the state could not be read) is none: the next try starts from the beginning.
      this.session = null
      this.setState({ status: 'error', account: null, error: error instanceof Error ? error.message : 'Sync konnte nicht starten.' })
      this.restoreLater()
    }
  }

  private restoreLater() {
    this.dropRestoreTimer()
    const delay = SESSION_RETRY_MS[Math.min(this.restoreFailures, SESSION_RETRY_MS.length - 1)]
    this.restoreFailures += 1
    this.restoreTimer = window.setTimeout(() => { this.restoreTimer = null; void this.restoreSession() }, delay)
  }

  /** Throws once a stop was requested. Called before each file, never in the middle of one, so the file in flight finishes and is recorded. */
  private checkStop() {
    if (this.stopRequested) throw new SyncStopped()
  }

  /** Asks the running cycle (if any) to end after its files in flight, and drops everything that would start another one. */
  private requestStop() {
    this.stopRequested = true
    this.queued = false
    if (this.debounce !== null) window.clearTimeout(this.debounce)
    if (this.remoteTimer !== null) window.clearTimeout(this.remoteTimer)
    this.remoteTimer = null
    this.debounce = null
    this.dropInkTimer()
    if (this.inFlight && this.snapshot.status === 'syncing') this.setState({ status: 'stopping' })
  }

  /** Stops the running cycle and resolves when it has ended. Used before anything that replaces the session or the vault. */
  private async stopAndWait() {
    this.requestStop()
    if (!this.inFlight) return
    const abort = setTimeout(() => this.api.abortInFlight(), STOP_ABORT_MS)
    try {
      await this.waitIdle()
    } finally {
      clearTimeout(abort)
    }
  }

  /** Called when the app switches to another vault: state is per vault, the account stays. */
  async switchVault() {
    if (!this.host) return
    this.switching += 1
    try {
      await this.stopAndWait()
      // The old vault's state goes first: until the new one is read, nothing can pair it with the new vault.
      this.state = null
      this.vaultId = await this.host.vaultId()
      if (this.session) {
        this.windows = null
        this.state = parseState(await this.host.readState(this.vaultId), this.session.accountId)
        this.rememberPdfs()
        this.unreadableLogged.clear()
        this.publishCounts()
        this.publishFailures()
        this.setState({ vaultId: this.vaultId, lastSyncAt: this.state.lastSyncAt })
      } else {
        this.setState({ vaultId: this.vaultId })
      }
    } finally {
      this.switching -= 1
    }
    if (this.session) this.schedule(0)
  }

  isDisposed = () => this.disposed

  dispose() {
    this.disposed = true
    this.dropRestoreTimer()
    this.requestStop()
    if (this.timer !== null) window.clearTimeout(this.timer)
    if (this.debounce !== null) window.clearTimeout(this.debounce)
    if (this.remoteTimer !== null) window.clearTimeout(this.remoteTimer)
    this.remoteTimer = null
    for (const remove of this.windowListeners) remove()
    this.windowListeners = []
    // Listeners (the conflict queue) learn that this engine is gone.
    for (const listener of [...this.listeners]) {
      try { listener() } catch (error) { console.error('[sync] listener failed', error) }
    }
  }

  private async adoptSecrets(secrets: Secrets) {
    if (!this.host) throw new Error('Sync ist nicht angebunden.')
    this.keys = await deriveSyncKeys(await importVaultSecret(fromBase64(secrets.vaultSecret)))
    this.vaultSecretBase64 = secrets.vaultSecret
    this.session = { accountId: secrets.accountId, deviceId: secrets.deviceId, token: secrets.token, expiresAt: secrets.expiresAt, email: secrets.email, username: secrets.username ?? null, credential: secrets.credential ?? 'password' }
    this.forgetFanoteView()
    this.vaultId ??= await this.host.vaultId()
    this.windows = null
    this.state = parseState(await this.host.readState(this.vaultId), secrets.accountId)
    this.rememberPdfs()
    // A new session starts without the previous one's pause and without its unreadable-file reports.
    this.throttledUntil = 0
    this.remoteSeen = 0
    this.remoteUnknown = false
    this.needsReconcile = true
    this.failures.clear()
    this.unsupportedNames.clear()
    this.unreadableLogged.clear()
    this.setState({
      failed: [],
      status: 'idle',
      account: { email: secrets.email, accountId: secrets.accountId, deviceId: secrets.deviceId, username: secrets.username ?? null, credential: secrets.credential ?? 'password' },
      vaultSync: this.vaultSyncOn(),
      vaultId: this.vaultId,
      lastSyncAt: this.state.lastSyncAt,
      conflicts: this.state.conflicts,
      error: null,
      pausedUntil: null,
      trackedFiles: Object.keys(this.state.files).length,
      heldRemote: heldCount(this.state),
      foreignVault: this.state.foreignVault ?? null,
    })
    this.publishFailures()
  }

  private async persistSecrets(secrets: Secrets | null) {
    if (!this.host) return
    await this.host.writeSecrets(secrets ? JSON.stringify(secrets) : null)
  }

  /** What the state file holds now (see `persistState`). */
  private persisted: { state: PersistedState; vaultId: string; body: string; edited: string[]; at: number } | null = null
  private persistChain: Promise<void> = Promise.resolve()

  /**
   * Saves the sync state. A cycle calls this several times (after the push, after the pull, at its end), and every
   * local save starts a cycle, so the multi-hundred-KB file used to be rewritten many times a minute. Now:
   *  - a state that did not change is not written again. `lastSyncAt` (a display) and `cursor` (how far the change
   *    list was read; a pull from an older cursor finds the same changes again and applies none of them twice) alone
   *    do not count as a change: they are written when something else changed and at most every LAST_SYNC_WRITE_MS
   *    otherwise (a crash loses at most that, and the next pull repeats a few already-applied changes).;
   *  - the marks of edited notes (see `markEdited`) come and go with every save while someone types. A new one goes
   *    along with the next write and causes one only with `saveEdited`; one that ended never stays on the disk.
   *  - writes go through one chain, so an older state can never land after a newer one.
   */
  private async persistState(saveEdited = false) {
    if (!this.host || !this.state || !this.vaultId) return
    const host = this.host
    const state = this.state
    const vaultId = this.vaultId
    this.rememberPdfs()
    const { cursor: _cursor, lastSyncAt: _lastSyncAt, trimmed: edited = [], ...rest } = state
    const body = JSON.stringify(rest)
    const last = this.persisted
    const editedDue = last !== null && (last.edited.some((path) => !edited.includes(path)) || (saveEdited && edited.some((path) => !last.edited.includes(path))))
    const unchanged = last !== null && !editedDue && last.state === state && last.vaultId === vaultId && last.body === body && Date.now() - last.at < LAST_SYNC_WRITE_MS
    if (!unchanged) {
      const json = JSON.stringify(state)
      const settled = this.settledSent(state)
      const write = this.persistChain.catch(() => undefined).then(() => host.writeState(vaultId, json))
      this.persistChain = write
      await write
      // Only a state that reached the disk counts as written.
      this.persisted = { state, vaultId, body, edited, at: Date.now() }
      this.stateFailureLogged = false
      this.forgetSent(settled)
    }
    this.publishCounts()
  }

  /** A failed state write was reported already; cleared by the next one that reaches the disk. */
  private stateFailureLogged = false

  /**
   * A save that nobody awaits (a delete mark, a dismissed conflict) cannot throw into its caller. Its failure still
   * shows in the sync log, once until a save succeeds again: a state that never reaches the disk repeats the last
   * cycle's work after a restart.
   */
  private reportStateFailure(error: unknown) {
    if (this.stateFailureLogged) return
    this.stateFailureLogged = true
    this.log('error', `Der Sync-Zustand konnte nicht gespeichert werden (${error instanceof Error && error.message ? error.message : 'unbekannt'}).`)
  }

  private publishCounts() {
    if (!this.state) return
    this.setState({ trackedFiles: Object.keys(this.state.files).length, heldRemote: heldCount(this.state), conflicts: this.state.conflicts, lastSyncAt: this.state.lastSyncAt })
  }

  private deviceInfo() {
    const name = (this.options?.deviceName() ?? '').trim() || defaultDeviceName(this.options?.platform ?? '')
    return { name: name.slice(0, 80), platform: (this.options?.platform ?? 'unknown').replace(/[^a-z0-9-]/giu, '').toLowerCase().slice(0, 24) || 'unknown' }
  }

  // ── Account ─────────────────────────────────────────────────────────────

  /** Cloud sync of the vault: the user's setting, unless a brand-new account has not been through the settings round trip yet. */
  private vaultSyncOn() {
    // Notes of another account (see `foreignVault`) wait for the user even when the setting says on (an app that
    // was closed before the setting was saved, a host without the setting).
    return !this.newAccountHold && this.state?.foreignVault === undefined && (this.options?.vaultSync?.() ?? true)
  }

  /** The user switched cloud sync on or off in the settings. */
  vaultSyncChanged() {
    this.newAccountHold = false
    if ((this.options?.vaultSync?.() ?? true) && this.state?.foreignVault !== undefined) {
      // Turned on by the user: the notes here belong to this account now.
      this.state.syncedBefore = true
      delete this.state.foreignVault
      delete this.state.foreignAccountId
      void this.persistState().catch((error) => this.reportStateFailure(error))
    }
    this.setState({ vaultSync: this.vaultSyncOn(), foreignVault: null })
    if (this.vaultSyncOn()) void this.syncNow('manual')
    else this.requestStop()
  }

  /**
   * The account's own device keys. Only desktop hosts that can protect them offer this. Throws when they are there and
   * cannot be read (a locked keyring): only a missing file means "none", or the next write would drop the only key.
   */
  private async readDeviceKeys(): Promise<DeviceKeys> {
    const raw = await this.host?.readSecrets(DEVICE_KEYS_SLOT)
    if (!raw) return { v: 1, keys: {} }
    let parsed: Partial<DeviceKeys> | null = null
    try { parsed = JSON.parse(raw) as Partial<DeviceKeys> } catch { /* refused below */ }
    if (parsed?.v !== 1 || !parsed.keys || typeof parsed.keys !== 'object') throw new Error('Die Schlüssel der Konten ohne Passwort lassen sich nicht lesen. Sie bleiben unverändert.')
    return { v: 1, keys: parsed.keys }
  }

  private async writeDeviceKeys(keys: DeviceKeys) {
    await this.host?.writeSecrets(Object.keys(keys.keys).length ? JSON.stringify(keys) : null, DEVICE_KEYS_SLOT)
  }

  /** True when this host can keep a device key safe (desktop). The web build cannot, so accounts without a password are not offered there. */
  supportsDeviceKey() {
    return Boolean(this.host?.secretsProtected)
  }

  /** Accounts on this device that open with a device key instead of a password. */
  async deviceKeyAccounts(): Promise<Array<{ accountId: string; username: string }>> {
    if (!this.supportsDeviceKey()) return []
    const stored = await this.readDeviceKeys()
    return Object.entries(stored.keys).map(([accountId, entry]) => ({ accountId, username: entry.username }))
  }

  /**
   * Creates an account. Only a username is required. Without a password the account is bound to a random device
   * key held in the OS keychain: whoever loses the device loses the account and its cloud data. An e-mail address
   * is optional and only meant for a later password reset. Cloud sync starts off for every new account.
   */
  async createAccount(options: { username: string; email?: string; password?: string }) {
    this.requireHost()
    const usernameIssue = usernameProblem(options.username)
    if (usernameIssue) throw new Error(usernameIssue)
    const username = options.username.trim()
    const email = options.email?.trim().toLowerCase() || undefined
    const password = options.password || undefined
    if (password) {
      const problem = passwordProblems(password)
      if (problem) throw new Error(problem)
    } else if (!this.supportsDeviceKey()) {
      throw new Error('Ohne Passwort geht das nur in der Desktop-App, die den Gerätschlüssel sicher speichern kann.')
    }
    const credential: SyncCredential = password ? 'password' : 'device-key'
    const pendingId = `pending:${username.toLowerCase()}`
    // A device-key attempt that was cut off (timeout) may have created the account: retry with the same key.
    const earlierPending = credential === 'device-key' ? (await this.readDeviceKeys()).keys[pendingId] : undefined
    const secretText = password ?? earlierPending?.key ?? newDeviceKey()
    const kdf = newKdf()
    const { wrappingKey, authKey } = await deriveFromPassword(secretText, kdf)
    const secret = newVaultSecret()
    const vaultKeyWrap = await wrapVaultSecret(secret, wrappingKey)
    const userKey = await createUserKeyPair(await importVaultSecret(secret))
    // The device key is stored before the account exists on the server, so a crash in between cannot lock the user out of a half-made account.
    // It is keyed by username until the account id is known.
    let pendingKeys: DeviceKeys | null = null
    if (credential === 'device-key') {
      pendingKeys = await this.readDeviceKeys()
      pendingKeys.keys[`pending:${username.toLowerCase()}`] = { username, key: secretText }
      await this.writeDeviceKeys(pendingKeys)
    }
    let result: Awaited<ReturnType<SyncApi['register']>>
    try {
      result = await this.api.register({ username, ...(email ? { email } : {}), credential, publicKey: userKey.publicKey, userKeyWrap: userKey.wrap, authKey, kdf, vaultKeyWrap, device: this.deviceInfo() })
    } catch (error) {
      if (pendingKeys) {
        const unknownOutcome = !(error instanceof SyncApiError) || error.status === 0
        if (unknownOutcome) throw error // the server may have created the account: keep the key for a retry or sign-in
        if (error.status === 409 && earlierPending) {
          // Taken, and we hold a key from an earlier attempt: that attempt may be the one that made it.
          // Like a fresh account, it starts with cloud sync off until the user turns it on.
          const syncBefore = this.options?.vaultSync?.() ?? true
          this.newAccountHold = true
          this.options?.setVaultSync?.(false)
          try {
            await this.loginWithDeviceKey(pendingId)
            return
          } catch {
            // Not our account: the switch is back as the user had it.
            this.newAccountHold = false
            this.options?.setVaultSync?.(syncBefore)
          }
        }
        delete pendingKeys.keys[pendingId]
        await this.writeDeviceKeys(pendingKeys).catch(() => undefined)
      }
      throw error
    }
    if (pendingKeys) {
      delete pendingKeys.keys[`pending:${username.toLowerCase()}`]
      pendingKeys.keys[result.accountId] = { username: result.username ?? username, key: secretText }
      await this.writeDeviceKeys(pendingKeys)
    }
    // A new account does not upload the vault until the user turns cloud sync on.
    this.newAccountHold = true
    this.options?.setVaultSync?.(false)
    await this.signInWith({ v: 1, accountId: result.accountId, deviceId: result.deviceId, token: result.token, expiresAt: result.expiresAt, email: result.email ?? '', username: result.username ?? username, credential, vaultSecret: toBase64(secret) })
    secret.fill(0)
    this.log('info', credential === 'device-key'
      ? 'Konto erstellt. Es ist an den Schlüssel dieses Geräts gebunden. Cloud-Sync ist aus, bis du ihn einschaltest.'
      : 'Konto erstellt. Cloud-Sync ist aus, bis du ihn einschaltest.')
  }

  /** Account with an e-mail address and a password (the original way). */
  async register(email: string, password: string) {
    this.requireHost()
    const problem = passwordProblems(password)
    if (problem) throw new Error(problem)
    const kdf = newKdf()
    const { wrappingKey, authKey } = await deriveFromPassword(password, kdf)
    const secret = newVaultSecret()
    const vaultKeyWrap = await wrapVaultSecret(secret, wrappingKey)
    const result = await this.api.register({ email: email.trim().toLowerCase(), authKey, kdf, vaultKeyWrap, device: this.deviceInfo() })
    await this.signInWith({ v: 1, accountId: result.accountId, deviceId: result.deviceId, token: result.token, expiresAt: result.expiresAt, email: email.trim().toLowerCase(), username: null, credential: 'password', vaultSecret: toBase64(secret) })
    secret.fill(0)
    this.log('info', 'Konto erstellt. Der Vault-Schlüssel wurde auf diesem Gerät erzeugt und verschlüsselt hinterlegt.')
  }

  /** `who` is a username or an e-mail address (an `@` means e-mail). */
  async login(who: string, password: string) {
    this.requireHost()
    const normalized = who.trim()
    const identifier = normalized.includes('@') ? { email: normalized.toLowerCase() } : { username: normalized }
    const kdf = await this.preloginKdf(identifier)
    const { wrappingKey, authKey } = await deriveFromPassword(password, kdf)
    const result = await this.api.login({ ...identifier, authKey, device: this.deviceInfo() })
    const secret = await unwrapVaultSecret(result.vaultKeyWrap, wrappingKey)
    await this.rememberKdfOf([result.username, result.email])
    const label = result.username || result.email || normalized
    // Signing in to an existing account means "sync my notes here": cloud sync turns on even where it was off (an
    // account made on this device once, the switch turned off earlier). Another account's notes still wait (below).
    this.newAccountHold = false
    this.options?.setVaultSync?.(true)
    await this.signInWith({ v: 1, accountId: result.accountId, deviceId: result.deviceId, token: result.token, expiresAt: result.expiresAt, email: result.email ?? '', username: result.username ?? null, credential: result.credential, vaultSecret: toBase64(secret) })
    secret.fill(0)
    this.log('info', `Angemeldet als ${label}. Die Notizen des Kontos werden geholt.`)
    if (result.credential === 'password' && shouldUpgradeKdf(kdf.iterations)) this.startKdfUpgrade(password, result.accountId, [normalized.toLowerCase(), result.username, result.email])
  }

  private kdfUpgrade: Promise<void> | null = null

  /** Resolves when a running key-derivation upgrade (started by a password sign-in) has finished. */
  async kdfUpgradeSettled() { await this.kdfUpgrade?.catch(() => undefined) }

  /**
   * An account still on an older iteration count gets today's one right after a sign-in with its password, by the
   * change-password flow with the SAME password: a fresh salt and KDF_ITERATIONS, the same vault key re-wrapped
   * (no note is re-encrypted). The password is only held by this call. Any failure is silent and changes nothing;
   * the next sign-in tries again. Never runs twice at once.
   */
  private startKdfUpgrade(password: string, accountId: string, names: Array<string | null | undefined>) {
    if (this.kdfUpgrade) return
    const run = (async () => {
      try {
        if (this.session?.accountId !== accountId) return
        if (await this.rekeyPassword(password, password, names, true)) this.log('info', 'Die Passwort-Verschlüsselung des Kontos wurde auf den aktuellen Stand gebracht.')
      } catch (error) {
        if (error instanceof SyncApiError) this.log('warn', `Die Schlüsselableitung konnte nicht aktualisiert werden (Server ${error.status}); nächster Versuch bei der nächsten Anmeldung.`)
        else this.log('warn', 'Die Schlüsselableitung konnte nicht aktualisiert werden; nächster Versuch bei der nächsten Anmeldung.')
      }
    })()
    const tracked = run.finally(() => { if (this.kdfUpgrade === tracked) this.kdfUpgrade = null })
    this.kdfUpgrade = tracked
  }

  /**
   * Derives the keys for the current and the new secret, re-wraps the vault key for the new one and sends both to
   * the server. With `onlyIfOlder` it returns false, without sending anything, when the server already names a
   * count at today's default.
   */
  private async rekeyPassword(currentSecret: string, nextSecret: string, names: Array<string | null | undefined> = [], onlyIfOlder = false) {
    if (!this.session || !this.vaultSecretBase64) throw new Error('Nicht angemeldet.')
    const session = this.session
    const currentKdf = await this.preloginKdf(this.loginIdentifier())
    if (onlyIfOlder && !shouldUpgradeKdf(currentKdf.iterations)) return false
    const current = await deriveFromPassword(currentSecret, currentKdf)
    const kdf = newKdf()
    const next = await deriveFromPassword(nextSecret, kdf)
    const vaultKeyWrap = await wrapVaultSecret(fromBase64(this.vaultSecretBase64), next.wrappingKey)
    // The same password with today's derivation signs nobody out. A server before 2026.12.1 does not know the field and does.
    const otherDevices = onlyIfOlder ? await this.otherDevices(session) : 0
    await this.api.changePassword(session, { authKey: current.authKey, newAuthKey: next.authKey, kdf, vaultKeyWrap, ...(onlyIfOlder ? { keepSessions: true as const } : {}) })
    if (otherDevices > 0 && await this.otherDevices(session) === 0) {
      const text = 'Die Verschlüsselung deines Kontos wurde erneuert. Deine anderen Geräte müssen sich einmal neu anmelden, mit demselben Passwort.'
      this.log('warn', text)
      this.options?.onNotice?.(text)
    }
    // Accepted: this device now expects at least the new count for the account.
    this.pendingKdf = { name: (session.username ?? session.email ?? '').trim().toLowerCase(), iterations: KDF_ITERATIONS }
    await this.rememberKdfOf([session.username, session.email, ...names])
    return true
  }

  /** How many other devices the account has, or -1 when the server does not say. */
  private async otherDevices(session: SyncSession) {
    return this.api.account(session).then((info) => info.devices.filter((device) => device.id !== session.deviceId).length, () => -1)
  }

  /** Signs in again on a device that holds the account's device key. */
  async loginWithDeviceKey(accountId: string) {
    this.requireHost()
    const stored = (await this.readDeviceKeys()).keys[accountId]
    if (!stored) throw new Error('Auf diesem Gerät gibt es keinen Schlüssel für dieses Konto.')
    const kdf = await this.preloginKdf({ username: stored.username })
    const { wrappingKey, authKey } = await deriveFromPassword(stored.key, kdf)
    const result = await this.api.login({ username: stored.username, authKey, device: this.deviceInfo() })
    const secret = await unwrapVaultSecret(result.vaultKeyWrap, wrappingKey)
    await this.rememberKdfOf([result.username, result.email])
    await this.signInWith({ v: 1, accountId: result.accountId, deviceId: result.deviceId, token: result.token, expiresAt: result.expiresAt, email: result.email ?? '', username: result.username ?? stored.username, credential: result.credential, vaultSecret: toBase64(secret) })
    secret.fill(0)
    if (accountId.startsWith('pending:')) {
      // The account exists after all: file the key under its id.
      const keys = await this.readDeviceKeys()
      delete keys.keys[accountId]
      keys.keys[result.accountId] = { username: result.username ?? stored.username, key: stored.key }
      await this.writeDeviceKeys(keys)
    }
    this.log('info', `Angemeldet als ${result.username ?? stored.username}.`)
  }

  /** The secret that proves the account: the typed password, or the stored device key for a password-less account. */
  private async accountSecret(password?: string) {
    if (!this.session) throw new Error('Nicht angemeldet.')
    if (password) return password
    if (this.session.credential === 'device-key') {
      const stored = (await this.readDeviceKeys()).keys[this.session.accountId]
      if (stored) return stored.key
      throw new Error('Der Schlüssel dieses Kontos liegt nicht auf diesem Gerät.')
    }
    throw new Error('Bitte das Passwort angeben.')
  }

  /**
   * The signed-in account's session as HTTP headers, for APIs that prove the account's username (link shares, the
   * public profile). Null when signed out.
   */
  authHeaders(): Record<string, string> | null {
    if (!this.session?.token) return null
    return { Authorization: `Bearer ${this.session.token}`, 'X-FaNotes-Account': this.session.accountId }
  }

  private pendingKdf: { name: string; iterations: number } | null = null

  /**
   * The key derivation the server names for an account, checked before the password goes near it: a count below the
   * floor or below what this account has signed in with before is refused, never silently used.
   */
  private async preloginKdf(identifier: { email?: string; username?: string }) {
    const { kdf } = await this.api.prelogin(identifier)
    const name = (identifier.username ?? identifier.email ?? '').trim().toLowerCase()
    if (isKdfDowngrade(kdf, rememberedKdf(await this.readKdfMemory(), name))) {
      this.log('warn', KDF_DOWNGRADE_MESSAGE)
      throw new Error(KDF_DOWNGRADE_MESSAGE)
    }
    if (!isValidKdf(kdf)) throw new Error('Der Server hat unbrauchbare Schlüsselparameter geliefert.')
    this.pendingKdf = { name, iterations: kdf.iterations }
    return kdf
  }

  private async kdfMemoryId() {
    return sha256Hex(new TextEncoder().encode(KDF_MEMORY_ID))
  }

  private async readKdfMemory() {
    return parseKdfMemory(await this.host?.readState(await this.kdfMemoryId()).catch(() => null))
  }

  /** After a sign-in worked: the count it used becomes this account's floor on this device. */
  private async rememberKdfOf(names: Array<string | null | undefined>) {
    const pending = this.pendingKdf
    this.pendingKdf = null
    if (!pending || !this.host) return
    try {
      const memory = await this.readKdfMemory()
      if (rememberKdf(memory, [pending.name, ...names], pending.iterations)) await this.host.writeState(await this.kdfMemoryId(), JSON.stringify(memory))
    } catch { /* the sign-in is fine; the floor of this device still applies */ }
  }

  private loginIdentifier() {
    if (!this.session) throw new Error('Nicht angemeldet.')
    return this.session.username ? { username: this.session.username } : { email: this.session.email }
  }

  /** Adds a recovery e-mail to the account. The current password (or the stored device key) proves it is the owner. */
  async setEmail(email: string, password?: string) {
    if (!this.session) throw new Error('Nicht angemeldet.')
    const secret = await this.accountSecret(password)
    const kdf = await this.preloginKdf(this.loginIdentifier())
    const { authKey } = await deriveFromPassword(secret, kdf)
    const normalized = email.trim().toLowerCase()
    const result = await this.api.setEmail(this.session, { email: normalized, authKey })
    this.session = { ...this.session, email: result.email ?? normalized }
    await this.persistSecrets(this.currentSecrets())
    this.setState({ account: this.snapshot.account ? { ...this.snapshot.account, email: result.email ?? normalized } : null })
    await this.refreshAccount()
  }

  /** Gives an older account a username (and with it the sharing key pair). Cannot be changed afterwards. */
  async claimUsername(name: string) {
    if (!this.session || !this.vaultSecretBase64) throw new Error('Nicht angemeldet.')
    const problem = usernameProblem(name)
    if (problem) throw new Error(problem)
    const userKey = await createUserKeyPair(await importVaultSecret(fromBase64(this.vaultSecretBase64)))
    const result = await this.api.setUsername(this.session, { username: name.trim(), publicKey: userKey.publicKey, userKeyWrap: userKey.wrap })
    this.session = { ...this.session, username: result.username }
    await this.persistSecrets(this.currentSecrets())
    this.setState({ account: this.snapshot.account ? { ...this.snapshot.account, username: result.username } : null })
    this.log('info', `Benutzername ${result.username} gesetzt.`)
    await this.refreshAccount()
  }

  /**
   * The key pair other people share to. Accounts made before sharing existed get one here, once they have a
   * username. Returns null while the account has no username (nobody can share with it yet).
   */
  async sharingIdentity(): Promise<{ username: string; publicKey: string; privateKey: CryptoKey } | null> {
    if (!this.session || !this.vaultSecretBase64) return null
    const vaultSecret = await importVaultSecret(fromBase64(this.vaultSecretBase64))
    let info = this.snapshot.info
    if (!info || info.accountId !== this.session.accountId) info = await this.refreshAccount()
    if (!info?.username) return null
    if (!info.userKey) {
      const created = await createUserKeyPair(vaultSecret)
      try {
        await this.api.setUserKey(this.session, { publicKey: created.publicKey, userKeyWrap: created.wrap })
      } catch (error) {
        // Another device made the key first: use theirs.
        if (!(error instanceof SyncApiError && error.status === 409)) throw error
      }
      info = await this.refreshAccount()
      if (!info?.userKey) return null
    }
    return { username: info.username!, publicKey: info.userKey!.publicKey, privateKey: await openUserPrivateKey(info.userKey!.publicKey, info.userKey!.wrap, vaultSecret) }
  }

  private async signInWith(secrets: Secrets) {
    this.diagnose({ event: 'sign-in' })
    this.dropRestoreTimer()
    await this.restoring?.catch(() => undefined)
    this.dropRestoreTimer()
    this.switching += 1
    try {
      await this.stopAndWait()
      this.vaultId ??= this.host ? await this.host.vaultId() : null
      // '': a state that cannot be read (electron/syncHistory.mjs).
      const rawState = this.host && this.vaultId ? await this.host.readState(this.vaultId).catch(() => '') : null
      const former = formerAccountOf(rawState)
      // A sign-out keeps the sync state of its account (see `forgetSession`): the same account resumes from it, so
      // edits and deletes made while signed out go up as what they are. Another account starts clean.
      const resume = Boolean(former && former.accountId === secrets.accountId && keptSyncState(rawState, secrets.accountId))
      if (!resume && this.host && this.vaultId) {
        await this.removeBaseSlots(await this.baseSlotsOfStored(rawState, this.vaultId))
        await this.host.writeState(this.vaultId, storedStateShowsSync(rawState) ? JSON.stringify({ ...emptyState(secrets.accountId), syncedBefore: true }) : null)
      }
      await this.persistSecrets(secrets)
      await this.adoptSecrets(secrets)
      // Signed in again: the sign-out mark leaves the disk, or a vault that never synced would look like one that did.
      if (resume) await this.persistState().catch((error) => this.reportStateFailure(error))
      if (former && former.accountId !== secrets.accountId && await this.vaultHoldsFiles()) {
        // Notes that synced with another account: nothing goes up (and nothing comes down into them) until the user
        // says they belong to this account. Same hold as for a new account, plus the reason.
        this.newAccountHold = true
        this.options?.setVaultSync?.(false)
        if (this.state) {
          this.state.foreignVault = former.label
          this.state.foreignAccountId = former.accountId
          await this.persistState()
        }
        this.setState({ vaultSync: false, foreignVault: former.label })
        this.log('warn', former.label
          ? `Die Notizen auf diesem Gerät wurden zuletzt mit dem Konto „${former.label}“ synchronisiert. Cloud-Sync bleibt aus, bis du ihn für dieses Konto einschaltest.`
          : 'Die Notizen auf diesem Gerät wurden zuletzt mit einem anderen Konto synchronisiert. Cloud-Sync bleibt aus, bis du ihn für dieses Konto einschaltest.')
      }
    } finally {
      this.switching -= 1
    }
    this.schedule(0)
  }

  /** Whether the vault holds anything that would sync. A vault that cannot be listed counts as full. */
  private async vaultHoldsFiles() {
    if (!this.host) return false
    try {
      return (await this.host.scan()).some((entry) => this.acceptsPath(entry.path))
    } catch {
      return true
    }
  }

  async logout() {
    this.requireHost()
    // The running cycle ends after the file in flight; no new cycle (timer, queued follow-up, focus) starts meanwhile.
    this.leaving = true
    try {
      await this.stopAndWait()
      const session = this.session
      if (session) {
        // The server ends the session; a server that does not answer does not keep this device signed in.
        const abort = setTimeout(() => this.api.abortInFlight(), STOP_ABORT_MS)
        await this.api.logout(session).catch(() => undefined)
        clearTimeout(abort)
      }
      await this.forgetSession({ keepState: true })
    } finally {
      this.leaving = false
    }
    this.log('info', 'Abgemeldet. Die Notizen bleiben auf diesem Gerät.')
  }

  /**
   * The merge-base slots a stored state names, for a state that is dropped without a session (another account signs
   * in over a state a sign-out kept). Slots of the state's own account; best effort.
   */
  private async baseSlotsOfStored(raw: string | null, vaultId: string): Promise<string[]> {
    if (!raw || !this.options?.mergeBases || vaultId !== this.vaultId) return []
    try {
      const parsed = JSON.parse(raw) as Partial<PersistedState>
      if (parsed.version !== 1 || typeof parsed.accountId !== 'string' || !parsed.accountId || !parsed.files || typeof parsed.files !== 'object') return []
      const accountId = parsed.accountId
      const ids = new Set<string>()
      for (const base of Object.values(parsed.files)) if (base && typeof (base as LocalBase).id === 'string') ids.add((base as LocalBase).id)
      return await Promise.all([...ids].map((id) => this.baseSlot(id, accountId)))
    } catch {
      return []
    }
  }

  /**
   * Ends the session. With `keepState` (a sign-out, an ended session) the sync state of the account stays on disk
   * (files, bases, cursor, pending deletes and renames, open uploads) and only the session and its secrets go, so
   * signing in again to the same account carries on instead of treating every offline change as a clash.
   * Another account never resumes it (`signInWith`). A deleted account keeps nothing.
   */
  private async forgetSession(options: { keepState?: boolean } = {}) {
    // An account that never took these notes over (the hold below was not lifted) keeps nothing: its notes stay with their owner.
    const keepState = Boolean(options.keepState && this.state && this.session && this.state.foreignVault === undefined)
    let failure: unknown = null
    let kept: PersistedState | null = null
    if (keepState && this.state) {
      // The bases still queued are written while the session is there to encrypt them.
      await this.flushMergeBases().catch(() => undefined)
      kept = this.state
    }
    // The merge bases of this session are named from its account and vault, so their slots are worked out first.
    const baseSlots = this.sessionBaseSlots()
    const sentSlots = [...this.sentOpen.values()].map((open) => open.slot)
    this.sentOpen.clear()
    // An account that never took these notes over (the hold above was not lifted) leaves them with their owner.
    const former = this.state?.foreignVault !== undefined && this.state.foreignAccountId
      ? { accountId: this.state.foreignAccountId, label: this.state.foreignVault }
      : this.session ? { accountId: this.session.accountId, label: this.session.username || this.session.email || '' } : null
    this.session = null
    this.keys = null
    this.pendingBases.clear()
    this.pendingBaseBytes = 0
    this.vaultSecretBase64 = null
    this.state = null
    this.forgetFanoteView()
    // Nothing is on its way any more.
    this.comingPaths.clear()
    await this.tellArriving(false).catch(() => undefined)
    this.uploadRefusals.clear()
    this.datesLookedAt.clear()
    // The pause belonged to this session. Whoever signs in next starts with an open gate.
    this.throttledUntil = 0
    this.newAccountHold = false
    this.unreadableLogged.clear()
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = null
    if (this.debounce !== null) window.clearTimeout(this.debounce)
    if (this.remoteTimer !== null) window.clearTimeout(this.remoteTimer)
    this.remoteTimer = null
    this.debounce = null
    this.dropInkTimer()
    // The sign-in leaves the disk first: a restart (or a reload) while the cleanup below runs, or a step of it that
    // fails, must not bring back a session the server refuses, and with it a round of refused requests on every start.
    await this.persistSecrets(null).catch((error: unknown) => { failure = error })
    try {
      // The writer stops after the base in hand (it sees no session); only then are the slots deleted, so a write
      // that lands late cannot bring one back.
      while (this.baseWriter) await this.baseWriter.catch(() => undefined)
      if (kept && this.host && this.vaultId && former) {
        // The state stays with the account it belongs to; the marker names it for a sign-in with another account.
        await this.persistChain.catch(() => undefined)
        await this.host.writeState(this.vaultId, JSON.stringify({ ...kept, signedOutFrom: former }))
      } else {
        await this.sentChain
        await this.removeBaseSlots([...await baseSlots, ...sentSlots])
        // The state goes; what stays is which account these notes synced with, so the next sign-in with another account
        // does not upload them there without asking.
        if (this.host && this.vaultId && former) {
          const marker = { ...emptyState(''), signedOutFrom: former }
          await this.host.writeState(this.vaultId, JSON.stringify(marker))
        }
      }
    } catch (error) {
      failure ??= error
    }
    this.setState({ status: 'signed-out', account: null, info: null, progress: null, pausedUntil: null, pendingLocal: 0, trackedFiles: 0, heldRemote: 0, conflicts: [], openConflicts: 0, error: null, foreignVault: null })
    if (failure) throw failure
  }

  /**
   * Fetches the account details (storage use, devices). With `onlyIfChanged` the call is skipped while the details
   * we have are still current: nothing was uploaded, downloaded or changed since, and they are younger than ten minutes.
   * The server sends no ETag for this route, so the engine tracks the changes that can alter the answer itself.
   */
  async refreshAccount(options: { onlyIfChanged?: boolean } = {}) {
    if (!this.session) return null
    const current = this.snapshot.info
    if (options.onlyIfChanged && current && !this.accountStale && current.accountId === this.session.accountId && Date.now() - this.accountFetchedAt < ACCOUNT_MAX_AGE_MS) return current
    const session = this.session
    try {
      this.accountStale = false
      const info = await this.api.account(session)
      // Signed out (or into another account) meanwhile: these details belong to a session that is gone.
      if (this.session !== session) return null
      this.accountFetchedAt = Date.now()
      this.setState({ info })
      return info
    } catch (error) {
      if (error instanceof SyncApiError && error.unauthorized) await this.sessionRejected(session).catch(() => undefined)
      throw error
    }
  }

  /** Deleted files that still take space in the account, biggest first. Null: this server cannot say (an older one). */
  async deletedInCloud(): Promise<DeletedCloudFile[] | null> {
    const session = this.session
    const keys = this.keys
    if (!session || !keys) throw new Error('Nicht angemeldet.')
    const answer = await this.api.deletedFiles(session).catch((error: unknown) => { if (error instanceof SyncApiError && error.notFound) return null; throw error })
    if (!answer) return null
    const files = await Promise.all(answer.deleted.map(async ({ id, revision, deletedAt, bytes, meta }) => ({
      id, revision, deletedAt, bytes, path: meta ? await decryptMeta(keys, id, meta).then((read) => read.path, () => null) : null,
    })))
    return files.sort((left, right) => right.bytes - left.bytes)
  }

  /** "Delete permanently", for exactly the files the user was shown. One that was put back meanwhile stays. */
  async deleteFromCloudForGood(files: DeletedCloudFile[]): Promise<{ freedBytes: number; kept: number }> {
    const session = this.session
    if (!session) throw new Error('Nicht angemeldet.')
    let freedBytes = 0
    let kept = 0
    try {
      for (const file of files) {
        if (this.session !== session) break
        try {
          freedBytes += (await this.api.purgeDeleted(session, file.id, file.revision)).freedBytes
        } catch (error) {
          if (!(error instanceof SyncApiError && error.conflict)) throw error
          kept += 1
        }
      }
    } finally {
      await this.refreshAccount().catch(() => undefined)
    }
    return { freedBytes, kept }
  }

  async removeDevice(deviceId: string) {
    if (!this.session) throw new Error('Nicht angemeldet.')
    await this.api.removeDevice(this.session, deviceId)
    await this.refreshAccount()
  }

  async changePassword(currentPassword: string, nextPassword: string) {
    if (!this.session || !this.vaultSecretBase64) throw new Error('Nicht angemeldet.')
    const problem = passwordProblems(nextPassword)
    if (problem) throw new Error(problem)
    await this.rekeyPassword(await this.accountSecret(currentPassword || undefined), nextPassword)
    if (this.session.credential === 'device-key') {
      // The password replaces the device key: the account now opens anywhere with it.
      // The password is already set on the server: a key that cannot be removed now stays, it opens nothing any more.
      const accountId = this.session.accountId
      await this.readDeviceKeys().then((stored) => { delete stored.keys[accountId]; return this.writeDeviceKeys(stored) }).catch(() => undefined)
      this.session = { ...this.session, credential: 'password' }
      this.setState({ account: this.snapshot.account ? { ...this.snapshot.account, credential: 'password' } : null })
    }
    this.log('info', 'Passwort geändert; alle anderen Geräte müssen sich neu anmelden.')
  }

  async deleteAccount(password: string) {
    if (!this.session) throw new Error('Nicht angemeldet.')
    await this.stopAndWait()
    const kdf = await this.preloginKdf(this.loginIdentifier())
    const { authKey } = await deriveFromPassword(await this.accountSecret(password || undefined), kdf)
    const accountId = this.session.accountId
    await this.api.deleteAccount(this.session, authKey)
    // The account is gone: a key that cannot be read or removed now must not keep this device signed in.
    await this.readDeviceKeys().then((stored) => {
      if (!stored.keys[accountId]) return undefined
      delete stored.keys[accountId]
      return this.writeDeviceKeys(stored)
    }).catch(() => undefined)
    await this.forgetSession()
    this.log('info', 'Konto und alle Daten auf dem Server gelöscht.')
  }

  getSession() { return this.session }

  /**
   * Whether this vault ever synced with an account (a sync state, or the marker a sign-out leaves). Such a vault is
   * never converted to .fanote without the server (review 1, blocker 8): an expired session or sync turned off must
   * not make it look local. Unknown counts as yes.
   */
  async vaultHasSyncHistory(): Promise<boolean> {
    if (this.state && stateShowsSync(this.state)) return true
    if (!this.host) return true
    try {
      const id = this.vaultId ?? await this.host.vaultId()
      return storedStateShowsSync(await this.host.readState(id))
    } catch {
      return true
    }
  }

  /**
   * Runs `operation` while no sync cycle runs (a running one is waited for; a new one waits until it is done). The
   * .fanote conversion removes legacy files in a batch and marks them deleted right after: a cycle in between would
   * take them for vanished.
   */
  async whileQuiet<T>(operation: () => Promise<T>): Promise<T> {
    this.quiet += 1
    try {
      await this.waitIdle()
      return await operation()
    } finally {
      this.quiet -= 1
      if (!this.quiet && this.quietQueued) {
        this.quietQueued = false
        void this.syncNow('queued')
      }
    }
  }

  private quiet = 0
  private quietQueued = false

  /** Legacy notes the last cycle held back because they vanished next to their archive (no delete mark). */
  heldLegacyPaths(): string[] { return [...this.formatHeldVanished] }

  /** Legacy notes edited here that another device deleted (converted): kept back from the upload while their archive is here. */
  private readonly keptOverTombstone = new Set<string>()
  /** Uploads the server refused (409), by path: which bytes from which base, and how often. See `MAX_UPLOAD_REFUSALS`. */
  private readonly uploadRefusals = new Map<string, { key: string; count: number; reason?: string }>()
  private formatHeldVanished = new Set<string>()

  /**
   * The largest plain file this device can upload, the limit for one .fanote archive: the server's per-file limit
   * (GET /account), and one request (GET /limits `maxSingleRequestBytes`, ~90 MiB) unless the server advertises the
   * chunked upload (review 2: an archive above it would meet the proxy's 413 while its legacy files passed).
   */
  async uploadLimitBytes() {
    if (this.session && (!this.snapshot.info || Date.now() - this.accountFetchedAt > 60_000)) await this.refreshAccount().catch(() => undefined)
    return this.maxFileBytes(this.session ? await this.uploadLimits() : null)
  }

  private currentSecrets(): Secrets | null {
    if (!this.session || !this.vaultSecretBase64) return null
    return {
      v: 1,
      accountId: this.session.accountId,
      deviceId: this.session.deviceId,
      token: this.session.token,
      expiresAt: this.session.expiresAt,
      email: this.session.email,
      username: this.session.username ?? null,
      credential: this.session.credential ?? 'password',
      vaultSecret: this.vaultSecretBase64,
    }
  }

  private requireHost() {
    if (!this.host || !this.options) throw new Error('Sync steht in dieser Umgebung nicht zur Verfügung.')
  }

  /** The sign-out after a 401 while it runs; every other 401 that arrives meanwhile waits for it instead of starting another. */
  private signingOut: Promise<void> | null = null

  /**
   * The server refused `session` as signed out (401: expired, or ended on another device). The sign-in is dropped at
   * once and nothing polls the server (sync cycles, account details, the .fanote state, shares) until the user signs in
   * again; the signed-out state and its message are shown once, however many requests were refused. The server has no
   * token refresh, so there is nothing to try first. A 401 for a session that was replaced meanwhile is ignored.
   */
  sessionRejected(session: SyncSession | null = this.session): Promise<void> {
    if (this.signingOut) return this.signingOut
    if (!session || this.session !== session) return Promise.resolve()
    const run = this.handleUnauthorized().finally(() => { if (this.signingOut === run) this.signingOut = null })
    this.signingOut = run
    return run
  }

  private async handleUnauthorized() {
    const reason = 'Die Anmeldung ist abgelaufen oder wurde von einem anderen Gerät beendet. Bitte erneut anmelden.'
    // A running cycle takes no further file: the session and the state it works on are gone.
    this.requestStop()
    try {
      await this.forgetSession({ keepState: true })
    } finally {
      this.setState({ error: reason })
      this.log('warn', reason)
      this.options?.onSignedOut?.(reason)
    }
  }

  // ── Scheduling ──────────────────────────────────────────────────────────

  /** The app calls this after every local write; a short debounce batches bursts of autosaves. */
  notifyLocalChange() {
    this.localWrites += 1
    this.tellLocalChange()
    if (!this.session || !this.options?.automatic()) return
    if (this.debounce !== null) window.clearTimeout(this.debounce)
    this.debounce = window.setTimeout(() => { this.debounce = null; void this.syncNow('local-change') }, LOCAL_DEBOUNCE_MS)
  }

  /** How often the app has said that it wrote something: work that can wait stops when it grows. */
  private localWrites = 0

  private tellLocalChange() {
    for (const listener of [...this.localChangeListeners]) {
      try { listener() } catch (error) { console.error('[sync] local-change listener failed', error) }
    }
  }

  /** Ink saves no cycle was started for yet: the first and the last one. */
  private inkWaiting: { since: number; savedAt: number } | null = null
  private inkTimer: number | null = null
  /** When a cycle last uploaded notes, and how much (see inkPace.ts). */
  private inkUploaded: { at: number; bytes: number } | null = null
  private inkBytes = 0
  /** The same for each drawing record. */
  private readonly inkRecords = new Map<string, { at: number; bytes: number }>()
  private cycleReason = ''

  /** This drawing record went up a moment ago: it waits for a later cycle, at the latest the next regular round. */
  private inkRecordWaits(path: string) {
    const sent = this.cycleReason === 'manual' || !isInkRecord(path) ? undefined : this.inkRecords.get(path)
    const age = sent ? Date.now() - sent.at : 0
    return Boolean(sent) && age >= 0 && age < inkUploadGap(sent!.bytes)
  }

  /**
   * Handwriting or another layer of a note was saved (the app saves it after every word). The sync waits for the pen to
   * rest, not longer than a set time, and leaves a gap after the last upload that grows with its size (inkPace.ts).
   */
  notifyInkSaved() {
    const now = Date.now()
    this.localWrites += 1
    this.inkWaiting = { since: this.inkWaiting?.since ?? now, savedAt: now }
    this.armInk()
  }

  private inkDelay() {
    return this.inkWaiting ? inkSyncDelay({ now: Date.now(), waitingSince: this.inkWaiting.since, savedAt: this.inkWaiting.savedAt, uploaded: this.inkUploaded }) : 0
  }

  private armInk() {
    if (this.inkTimer !== null) window.clearTimeout(this.inkTimer)
    this.inkTimer = window.setTimeout(() => {
      this.inkTimer = null
      if (!this.inkWaiting || this.disposed) return
      // Counted from the end of a running upload: on a slow line a big note would otherwise go up back to back.
      if (this.inFlight) {
        void this.waitIdle().then(() => { if (this.inkWaiting && this.inkTimer === null && !this.disposed) this.armInk() })
        return
      }
      if (this.inkDelay() > 0) {
        this.armInk()
        return
      }
      this.inkWaiting = null
      this.tellLocalChange()
      if (this.session && this.options?.automatic()) void this.syncNow('ink')
    }, this.inkDelay())
  }

  private dropInkTimer() {
    if (this.inkTimer !== null) window.clearTimeout(this.inkTimer)
    this.inkTimer = null
    this.inkWaiting = null
  }

  /**
   * A `.fanote` archive was written from its working copy. A pack for a scan needs no cycle of its own while one runs:
   * that cycle looks at the vault next. The packs that follow from writing in the note keep the pace of ink saves.
   */
  notifyArchivePacked(reason?: string) {
    if (reason === 'sync' && this.inFlight) return
    if (reason === 'sync' || reason === 'idle' || reason === 'preview') this.notifyInkSaved()
    else this.notifyLocalChange()
  }

  /**
   * The user changed this note in the open editor, which had loaded the version on the disk in full. If the note became
   * much shorter, that is a real cut and no half-loaded file, and it goes up as it is. Kept until the note was uploaded,
   * also over a restart: a cut made offline is still the user's.
   */
  markEdited(path: string) {
    if (!this.state?.files[path] || this.state.trimmed?.includes(path)) return
    this.state.trimmed = [...(this.state.trimmed ?? []), path]
    // The cycle this edit starts uploads the note. Without one (offline, paused, sync by hand) that may take long.
    const uploadsSoon = (this.snapshot.status === 'idle' || this.snapshot.status === 'syncing') && this.options?.automatic() && this.vaultSyncOn()
    if (!uploadsSoon) void this.persistState(true).catch((error) => this.reportStateFailure(error))
  }

  /** Notes marked before the running cycle that it has not uploaded (yet). */
  private editedWaiting = new Set<string>()

  private forgetEdited(path: string) {
    this.editedWaiting.delete(path)
    if (!this.state?.trimmed) return
    const rest = this.state.trimmed.filter((item) => item !== path)
    if (rest.length) this.state.trimmed = rest
    else delete this.state.trimmed
  }

  private knownConflicts: { vaultId: string | null; ids: Set<string> } | null = null

  private publishConflicts(present: ReadonlySet<string>) {
    const groups = groupConflicts(present)
    this.setState({ openConflicts: groups.length })
    const known = this.knownConflicts?.vaultId === this.vaultId ? this.knownConflicts.ids : null
    this.knownConflicts = { vaultId: this.vaultId, ids: new Set(groups.map((group) => group.id)) }
    // The first look at a vault finds the old ones; the app's data files are merged by themselves.
    const fresh = known ? groups.filter((group) => !known.has(group.id) && !group.internal) : []
    if (fresh.length) this.options?.onNewConflicts?.(fresh)
  }

  /** The editor cleared this note on purpose. A blank file is not uploaded without it. */
  markCleared(path: string) {
    this.cleared.add(path)
  }

  /**
   * The user deleted or renamed this path. A missing file is not a delete:
   * only paths recorded here become tombstones.
   */
  markDeleted(path: string) {
    this.mark(path, null)
  }

  /**
   * The user renamed, moved or trashed this entry. `goneWith`: the other files that really went with it (null: not known).
   * Until that reached the server, a file at one of these paths is another note, not an edit of the old one.
   */
  markGone(path: string, goneWith: readonly string[] | null) {
    this.mark(path, { goneWith })
  }

  /** The renames, moves and trashes that are running, each with the sync state it began with and the names it takes away. */
  private readonly leavingNow = new Set<{ state: PersistedState | null; names: string[] }>()

  /**
   * Call it right before the user's rename, move or trash of `path`, and the returned function when that ended, failed or
   * not (after `markGone`). The files go one after the other, and main tells which only at the end. A sync in between sees
   * them missing without a mark. While one is running, no missing file is put back. The names are saved as well: if the app
   * ends in the middle, the next push finds them (`settleLeaving`). `refused`: no file was touched; then also a vault that was
   * closed meanwhile keeps no such names.
   */
  async beginLeaving(path: string): Promise<(refused?: boolean) => void> {
    const normal = path.replace(/^\/+|\/+$/gu, '')
    const archive = archiveOfLogicalPath(normal)
    const side = `${PDF_SIDE_PREFIX}${normal}`
    const change = { state: this.state, names: normal ? [normal, ...noteCompanionPaths(normal), ...(archive ? [archive] : []), side, `${side}.famd`] : [] }
    this.leavingNow.add(change)
    const { state } = change
    const [host, vaultId] = [this.host, this.vaultId]
    if (state) {
      change.names.push(...await this.pageTextOf(state, normal))
      state.leaving = [...new Set([...(state.leaving ?? []), ...change.names])]
      await this.persistState().catch((error) => this.reportStateFailure(error))
    }
    return (refused = false) => {
      if (!this.leavingNow.delete(change) || !state) return
      const others = new Set([...this.leavingNow].flatMap((item) => (item.state === state ? item.names : [])))
      const left = state.leaving?.filter((name) => others.has(name) || !change.names.includes(name))
      if (left?.length) state.leaving = left
      else delete state.leaving
      if (this.state === state) void this.persistState().catch((error) => this.reportStateFailure(error))
      else if (refused && host && vaultId && vaultId !== this.vaultId) {
        this.persistChain = this.persistChain.catch(() => undefined).then(async () => {
          const saved = JSON.parse(await host.readState(vaultId) ?? '{}') as Partial<PersistedState>
          if (!Array.isArray(saved.leaving)) return
          const { leaving, ...rest } = saved
          const kept = leaving.filter((name) => others.has(name) || !change.names.includes(name))
          await host.writeState(vaultId, JSON.stringify({ ...rest, ...(kept.length ? { leaving: kept } : {}) }))
        }).catch(() => undefined)
      }
    }
  }

  /** The page text the sync knows of the PDFs at or below `path`: its file names are hashes of theirs. */
  private async pageTextOf(state: PersistedState, path: string): Promise<string[]> {
    const tracked = Object.keys(state.files)
    if (!tracked.some((file) => SIDECAR_PATH.test(file))) return []
    const found: string[] = []
    for (const file of new Set([path, ...tracked.filter((file) => file.startsWith(`${path}/`))])) {
      const name = `${(await sha256Hex(new TextEncoder().encode(file))).slice(0, 32)}.json`
      found.push(...['page-text', 'pdf-ocr'].map((folder) => `.fanotes/${folder}/${name}`).filter((text) => state.files[text]))
    }
    return found
  }

  /**
   * The app ended in the middle of a rename, move or trash. What is gone was taken away by the user: it gets the mark it
   * would have got. What still lies there was not: nothing is deleted.
   */
  private settleLeaving(present: ReadonlySet<string>) {
    const { state } = this
    if (!state?.leaving || [...this.leavingNow].some((change) => change.state === state)) return
    const under = (name: string) => Object.keys(state.files).filter((file) => (file === name || file.startsWith(`${name}/`)) && !present.has(file))
    const waiting: string[] = []
    for (const name of state.leaving) {
      for (const file of under(name)) {
        // Out of reach is not gone.
        if (this.offlineFolderOf(file)) waiting.push(name)
        else markPendingDelete(state, file, { goneWith: [] })
      }
    }
    if (waiting.length) state.leaving = [...new Set(waiting)]
    else delete state.leaving
  }

  /**
   * Marks set since the push that runs now began to look at the folder. A name can be marked already and be marked again: the user
   * trashed a list, wrote a new one, and trashes that one while it is uploaded. The push did not see that; the next one settles it.
   */
  private readonly markedSinceScan = new Set<string>()

  private mark(path: string, user: { goneWith: readonly string[] | null } | null) {
    const normal = path.replace(/^\/+|\/+$/gu, '')
    if (!normal || normal.split('/').some((segment) => !segment || segment === '.' || segment === '..')) return
    if (!this.state) {
      this.markDeletedWhileSignedOut(normal, user)
      return
    }
    for (const mark of markPendingDelete(this.state, normal, user)) this.markedSinceScan.add(mark)
    void this.persistState().catch((error) => this.reportStateFailure(error))
    this.notifyLocalChange()
  }

  /**
   * A delete while signed out: the sync state a sign-out kept (see `forgetSession`) takes the mark, so signing in
   * again to the same account sends the delete instead of downloading the note back. Nothing is kept for a vault
   * without such a state.
   */
  private markDeletedWhileSignedOut(normal: string, user: { goneWith: readonly string[] | null } | null) {
    const host = this.host
    const vaultId = this.vaultId
    if (!host || !vaultId || this.session) return
    const write = this.persistChain.catch(() => undefined).then(async () => {
      const raw = await host.readState(vaultId)
      if (!raw) return
      const parsed = JSON.parse(raw) as Partial<PersistedState>
      if (parsed.version !== 1 || !parsed.signedOutFrom || !parsed.files || typeof parsed.files !== 'object' || !Array.isArray(parsed.pendingDeletes)) return
      markPendingDelete(parsed as PersistedState, normal, user)
      await host.writeState(vaultId, JSON.stringify(parsed))
    }).catch(() => undefined)
    this.persistChain = write
  }

  /** `resume`: go on with an interrupted cycle even when automatic sync is off (it was started on purpose). */
  private schedule(delay: number, resume = false) {
    if (this.disposed || !this.session || this.leaving || this.switching) return
    if (this.timer !== null) window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => {
      this.timer = null
      if (this.options?.automatic() || delay === 0 || resume) void this.syncNow(resume ? 'resume' : 'timer')
      else this.schedule(AUTO_INTERVAL_MS)
    }, delay)
  }

  /** Resolves once no cycle is running any more (queued follow-ups included). */
  private waitIdle(): Promise<void> {
    return this.inFlight ? this.inFlight.then(() => this.waitIdle()) : Promise.resolve()
  }

  /**
   * How long the server's pause still lasts, in milliseconds (0: no pause). A pause is never longer than the
   * server can ask for: a clock that jumped back since it began must not keep the gate shut for the size of the jump.
   */
  private pauseRemaining() {
    if (!this.throttledUntil) return 0
    const now = Date.now()
    if (this.throttledUntil - now > THROTTLE_MAX_MS) {
      this.throttledUntil = now + THROTTLE_MAX_MS
      if (this.snapshot.status === 'paused') this.setState({ pausedUntil: this.throttledUntil })
    }
    return Math.max(0, this.throttledUntil - now)
  }

  /** The status after work that runs outside a cycle: still 'paused' while the server's pause lasts. */
  private restingStatus(): SyncStatus {
    return this.pauseRemaining() > 0 ? 'paused' : 'idle'
  }

  /** Runs one full cycle; concurrent calls coalesce into at most one follow-up cycle. The promise settles when the engine is idle again. */
  syncNow(reason = 'manual'): Promise<void> {
    if (!this.session || !this.host || this.leaving || this.switching) return Promise.resolve()
    if (this.quiet > 0) {
      this.quietQueued = true
      return Promise.resolve()
    }
    if (reason === 'manual' || reason === 'online') for (const listener of [...this.syncRequestListeners]) { try { listener() } catch (error) { console.error('[sync] sync-request listener failed', error) } }
    // A 426 means every file request is refused until the server accepts this client again: no edit, focus or
    // timer may start another cycle before the retry (the user's own "sync now" always asks).
    if (this.formatBlockedUntil > Date.now() && reason !== 'manual' && reason !== 'resume') {
      if (this.timer === null) this.schedule(this.formatBlockedUntil - Date.now(), true)
      return Promise.resolve()
    }
    if (reason !== 'resume') {
      const wait = this.pauseRemaining()
      if (wait > 0) {
        // The server throttles: no request goes out before the pause is over, then the sync goes on. A manual sync
        // asks for exactly that. Any other trigger leaves a pending timer alone; when there is none, the pause
        // swallowed the timer that keeps the periodic sync alive (a vault switch or a sign-in replaced the resume
        // timer by an immediate one) and it is armed again, or nothing would ever sync by itself.
        if (reason === 'manual' || this.timer === null) this.schedule(wait, true)
        return Promise.resolve()
      }
    }
    if (this.inFlight) {
      this.queued = true
      return this.waitIdle()
    }
    this.inkBytes = 0
    this.cycleReason = reason
    this.inFlight = trackActivity('sync', this.runCycle(reason)).finally(() => {
      this.inFlight = null
      if (this.inkBytes) this.inkUploaded = { at: Date.now(), bytes: this.inkBytes }
      if (this.queued && !this.disposed) {
        this.queued = false
        void this.syncNow('queued')
      }
    })
    return this.waitIdle()
  }

  // ── Another device changed something ────────────────────────────────────

  private remoteTimer: number | null = null
  /** The highest revision the push channel named, and whether it only said "something may have changed". */
  private remoteSeen = 0
  private remoteUnknown = false
  /** How long the last listing of the vault took. */
  private scanMs = 0

  /**
   * The push channel says the vault has `revision` now (null: the channel was down, something may have changed): pull
   * at once instead of at the next poll. Same rules as every automatic sync (automatic sync off, cloud sync off, a
   * server pause); a note being typed or drawn in is put off by the pull itself.
   */
  remoteChanged(revision: number | null = null) {
    if (!this.session || !this.state || this.disposed || !this.options?.automatic() || !this.vaultSyncOn()) return
    if (revision === null) this.remoteUnknown = true
    else if (revision <= this.state.cursor) return
    else this.remoteSeen = Math.max(this.remoteSeen, revision)
    if (this.inFlight) void this.expressPull()
    if (this.remoteTimer !== null) return
    // A vault that takes long to list is not listed back to back while another device keeps writing.
    const delay = Math.min(REMOTE_DEBOUNCE_MAX_MS, Math.max(REMOTE_DEBOUNCE_MS, this.scanMs * 4))
    this.remoteTimer = window.setTimeout(() => {
      this.remoteTimer = null
      // A cycle that ran meanwhile may have brought it already.
      if (!this.remoteUnknown && this.state && this.remoteSeen <= this.state.cursor) return
      this.remoteUnknown = false
      if (this.options?.automatic()) void this.syncNow('remote')
    }, delay)
  }

  /**
   * The express lane: while a cycle moves big files (`besideTransfers`), small files other devices added meanwhile are
   * fetched beside it. Only a file this device has never seen is taken: no base, no file of that name here, nothing
   * the running cycle works on. Edits, deletes, notes that replace others and everything that needs a decision wait for
   * the next pull; the cursor stays where it is, so that pull looks at every entry again.
   */
  private expressOpen = false
  private expressWanted = false
  private expressRun: Promise<void> | null = null
  /** The change list is known up to here (the running pull's list, or what the express lane looked at). */
  private expressSince = 0

  private async besideTransfers(bytes: number, transfers: () => Promise<void>) {
    if (bytes <= SMALL_FILE_BYTES) return transfers()
    let poll: number | null = null
    // A server without the push event (or a channel that is down) is asked at the poll's pace.
    const arm = () => { poll = window.setTimeout(() => { void this.expressPull(); arm() }, AUTO_INTERVAL_MS) }
    this.expressOpen = true
    arm()
    if (this.expressWanted) void this.expressPull()
    try {
      await transfers()
    } finally {
      this.expressOpen = false
      if (poll !== null) window.clearTimeout(poll)
      await this.expressRun
      await this.settleArriving()
    }
  }

  private expressPull(): Promise<void> {
    this.expressWanted = true
    if (!this.expressOpen) return Promise.resolve()
    this.expressRun ??= (async () => {
      try {
        while (this.expressWanted && this.expressOpen && !this.stopRequested) {
          this.expressWanted = false
          await this.fetchNewSmallFiles()
        }
      } catch {
        // The next pull meets the same error and reports it.
      } finally {
        this.expressRun = null
      }
    })()
    return this.expressRun
  }

  private async fetchNewSmallFiles() {
    const { session, state, keys } = this
    if (!session || !state || !keys || !this.host) return
    let since = Math.max(state.cursor, this.expressSince)
    const listed: SyncRemoteEntry[] = []
    for (let page = 0; page < 20; page += 1) {
      const changes = await this.api.changes(session, since)
      listed.push(...changes.entries)
      since = changes.nextSince
      if (!changes.more) break
    }
    const idIndex = new Map(Object.entries(state.files).map(([path, base]) => [base.id, path]))
    const waiting = new Set(state.skipped.map((entry) => entry.id))
    const ownFold = this.foldsCase() && !this.foldIndex
    if (ownFold) this.foldIndex = new Map(Object.entries(state.files).map(([path, base]) => [this.foldedPath(path), { path, id: base.id }]))
    const written: string[] = []
    const writers = new Set<string>()
    try {
      // All that is new, also the big files that stay for the pull: a PDF among them can be the one the handwriting is for.
      await this.addArriving(listed.filter((entry) => !entry.deleted), idIndex)
      for (const entry of listed) {
        if (!this.expressOpen || this.stopRequested || this.state !== state) return
        if (entry.deleted || !entry.meta || !entry.sha256 || Number(entry.size) > SMALL_FILE_BYTES || idIndex.has(entry.id) || waiting.has(entry.id)) continue
        const path = await decryptMeta(keys, entry.id, entry.meta).then((meta) => this.localPath(meta.path), () => null)
        if (!path || !this.acceptsPath(path) || state.files[path] || path.startsWith(`${INTERNAL_DIRECTORY}/`) || /\.story\//iu.test(path)) continue
        // A note archive that takes over a legacy note arrives together with that note's delete.
        if (isFanoteSyncPath(path) && Object.keys(state.files).some((tracked) => replacedByArchive(tracked, new Set([path])))) continue
        if (await this.exists(path)) continue
        const { result } = await this.applyRemote(entry, idIndex)
        if (result !== 'written' && result !== 'conflict') continue
        if (this.comingPaths.delete(entry.id)) await this.tellArriving()
        written.push(path)
        this.accountStale = true
        if (entry.deviceId && entry.deviceId !== session.deviceId) writers.add(entry.deviceId)
      }
      this.expressSince = since
    } finally {
      if (ownFold) this.foldIndex = null
      this.tellApplied(written, [], writers)
    }
  }

  /** The app shows what arrived: the file tree, open tabs, the name of the device it came from. */
  private tellApplied(written: string[], removed: string[], writers: ReadonlySet<string>) {
    if (!written.length && !removed.length) return
    const devices = this.snapshot.info?.devices ?? []
    const from = [...writers].map((id) => devices.find((device) => device.id === id)?.name).filter((name): name is string => Boolean(name))
    this.options?.onApplied?.({ written, removed, ...(from.length ? { from } : {}) })
  }

  private async runCycle(reason: string) {
    if (!this.session || !this.host || !this.state || !this.keys) return
    // A cycle starts outside a pause, or as its end: the server's window is over. What this cycle meets decides
    // what comes next (a new 429 sets the pause again). The file listing of an earlier cycle is out of date too.
    this.throttledUntil = 0
    this.formatBlockedUntil = 0
    this.scanCache = null
    this.stopRequested = false
    if (!this.vaultSyncOn()) {
      this.comingPaths.clear()
      await this.tellArriving(false).catch(() => undefined)
      // Cloud sync is off: the account stays signed in (sharing needs it), but no vault file leaves or enters this device through it.
      this.setState({ status: 'idle', error: null, progress: null, pausedUntil: null, pendingLocal: 0, vaultSync: false })
      this.schedule(AUTO_INTERVAL_MS)
      return
    }
    this.setState({ status: 'syncing', error: null, progress: null, pausedUntil: null, vaultSync: true })
    this.editedWaiting = new Set(this.state.trimmed)
    // A sign-in that expires elsewhere (the account page, a share) drops the session and the state while this cycle
    // runs. What is left of the cycle ends like a stop instead of working on a state that is gone.
    const session = this.session
    const state = this.state
    const gate = () => {
      if (this.session !== session || this.state !== state) throw new SyncStopped()
      this.checkStop()
    }
    try {
      let conflicts = await this.pull()
      gate()
      if (this.needsReconcile && this.options?.reconcile !== false) {
        await this.reconcileWithServer()
        this.needsReconcile = false
      }
      gate()
      const pushed = await this.push()
      gate()
      // Conflicts the push settled itself (a refused upload kept beside the note) count like the pull's.
      conflicts += pushed.conflicts
      if (pushed.conflicts > 0 || pushed.refused > 0) conflicts += await this.pull()
      gate()
      state.lastSyncAt = new Date(this.options?.now?.() ?? Date.now()).toISOString()
      await this.persistState(this.editedWaiting.size > 0)
      this.setState({ status: 'idle', progress: null, pendingLocal: 0 })
      this.diagnose({ event: 'cycle', ...(this.failures.size ? { error: 'files-left' } : {}) })
      if ((reason !== 'timer' && reason !== 'remote') || pushed.uploads || pushed.deletes || conflicts) this.log('info', conflicts ? `Sync abgeschlossen (${pushed.uploads} hochgeladen, ${pushed.deletes} gelöscht, ${conflicts} Konflikt(e)).` : `Sync abgeschlossen (${pushed.uploads} hochgeladen, ${pushed.deletes} gelöscht).`)
      this.schedule(AUTO_INTERVAL_MS)
    } catch (error) {
      const replaced = this.session !== session || this.state !== state
      if (!replaced) await this.persistState(true).catch((error) => this.reportStateFailure(error))
      if (replaced) {
        // Signed out while the cycle ran (an expired sign-in noticed elsewhere): that set the status and the reason.
        this.setState({ progress: null, pendingLocal: 0 })
        return
      }
      // A request aborted because a stop was asked for (logout, vault switch) is part of that stop.
      if (error instanceof SyncStopped || (this.stopRequested && error instanceof SyncApiError && error.aborted)) {
        // What was done is saved; the rest is picked up by the next cycle from the cursor and the bases.
        this.setState({ status: this.session ? 'idle' : this.snapshot.status, error: null, progress: null, pendingLocal: 0, vaultSync: this.vaultSyncOn() })
        this.log('info', 'Synchronisierung angehalten.')
        if (!this.leaving) this.schedule(AUTO_INTERVAL_MS)
        return
      }
      this.diagnose({ event: 'cycle', error: syncErrorWord(error) })
      if (error instanceof SyncApiError && error.unauthorized) {
        await this.sessionRejected(session)
        return
      }
      if (error instanceof SyncApiError && error.formatRejected) {
        // The account moved to the .fanote format and this client does not carry the capability (or the setting is
        // off). Local files stay exactly as they are; the engine asks again after a while.
        this.formatBlockedUntil = Date.now() + FORMAT_RETRY_MS
        this.setState({ status: 'error', error: FORMAT_REJECTED_MESSAGE, progress: null })
        this.log('warn', FORMAT_REJECTED_MESSAGE)
        this.schedule(FORMAT_RETRY_MS, true)
        return
      }
      if (error instanceof SyncApiError && error.throttled) {
        // A large first sync uses up the server's request budget. What is done so far is saved,
        // so the next cycle goes on from there; this is a pause, not an error.
        const wait = Math.min(THROTTLE_MAX_MS, Math.max(1_000, error.retryAfterMs ?? THROTTLE_RETRY_MS))
        this.throttledUntil = Date.now() + wait
        this.setState({ status: 'paused', error: null, progress: null, pausedUntil: this.throttledUntil })
        this.log('info', `Der Server bremst kurz. Der Sync geht in ${Math.round(wait / 1000)} s weiter.`)
        this.schedule(wait, true)
        return
      }
      const offline = error instanceof SyncApiError && error.offline
      const message = error instanceof Error ? error.message : 'Sync fehlgeschlagen.'
      if (offline) this.needsReconcile = true
      this.setState({ status: offline ? 'offline' : 'error', error: message, progress: null })
      this.log(offline ? 'warn' : 'error', message)
      this.schedule(offline ? OFFLINE_RETRY_MS : AUTO_INTERVAL_MS)
    } finally {
      // A push that failed halfway leaves its listing of the vault behind; the next cycle must look at the vault as it is then.
      this.scanCache = null
    }
  }

  // ── Pull ────────────────────────────────────────────────────────────────

  private async localSnapshot(path: string): Promise<{ bytes: Uint8Array; sha256: string; rawSha256: string; identity: string; kind: NoteSyncKind; judged: JudgedNote; stat: SyncScanEntry } | null> {
    if (!this.host) return null
    try {
      const bytes = await this.host.read(path)
      const judged = await judgeNote(path, bytes)
      const stat = { path, size: bytes.byteLength, mtimeMs: 0 }
      if (isUnreadable(judged)) return { bytes, sha256: '', rawSha256: '', identity: '', kind: 'unreadable', judged, stat }
      return { bytes, identity: identityOf(judged), sha256: canonicalHashOf(judged), rawSha256: judged.rawSha256, kind: judged.kind, judged, stat }
    } catch {
      return null
    }
  }

  /** Entry id -> path of what the pull still has to bring or remove, for the names a PDF and a text note share (arriving.ts). */
  private readonly comingPaths = new Map<string, string>()
  /** PDFs on this disk that the sync does not know (attachments are not synced, or it was just put there): somebody can open them all the same. */
  private otherPdfs: readonly string[] = []
  private toldArriving = ''
  private arrivingTurn: Promise<void> = Promise.resolve()

  /** One after the other, each with the list of that moment: several files arrive at once, and an older list must not be the last one kept. */
  private tellArriving(all = true): Promise<void> {
    const turn = this.arrivingTurn.then(async () => {
      if (!this.host?.arriving || !this.vaultId) return
      const list = all && this.state ? openNames(this.comingPaths.values(), [...Object.keys(this.state.files), ...this.otherPdfs]) : []
      const told = JSON.stringify([this.vaultId, list])
      if (told === this.toldArriving) return
      // Without this list the app would decide whose handwriting it is on half of the files: a failure ends the pull.
      this.toldArriving = ''
      await this.host.arriving(list, this.vaultId)
      this.toldArriving = told
    })
    this.arrivingTurn = turn.catch(() => undefined)
    return turn
  }

  /** The records follow another spelling of a name on this disk (`followSpellings`): so does what is still on its way there. */
  private async respellArriving(moved: ReadonlyMap<string, string>) {
    let changed = false
    for (const [key, path] of this.comingPaths) {
      const now = moved.get(path)
      if (now === undefined) continue
      this.comingPaths.set(key, now)
      changed = true
    }
    if (changed) await this.tellArriving()
  }

  /** Before the first file is written: where the pull will bring files of a name that a PDF and a text note share, by their names on this disk. */
  private async announceArriving(pending: readonly SyncRemoteEntry[], idIndex: ReadonlyMap<string, string>) {
    if (!this.host?.arriving || !this.keys || !this.state) return
    this.comingPaths.clear()
    this.otherPdfs = []
    await this.addArriving(pending, idIndex)
  }

  private async addArriving(pending: readonly SyncRemoteEntry[], idIndex: ReadonlyMap<string, string>) {
    if (!this.host?.arriving || !this.keys || !this.state) return
    // What an earlier pull gave up on (tried again each time) holds nothing up: the files that are here decide.
    const givenUp = new Set(this.state.skipped.map((entry) => entry.id))
    for (const entry of pending) {
      if (givenUp.has(entry.id)) continue
      const known = idIndex.get(entry.id)
      if (known && (this.state.files[known]?.revision ?? -1) >= entry.revision) continue
      const remote = entry.deleted || !entry.meta ? null : await decryptMeta(this.keys, entry.id, entry.meta).then((meta) => meta.path, () => null)
      const path = remote === null ? known : this.pathHere(known, remote)
      if (path && this.acceptsPath(path)) this.comingPaths.set(entry.id, path)
      if (known && known !== path) this.comingPaths.set(`${entry.id}\0old`, known)
    }
    // A note and handwriting of one name, and no PDF of it that the sync knows: the disk is asked once whether there is one.
    const coming = [...this.comingPaths.values()], tracked = Object.keys(this.state.files)
    const pdfOf = (path: string) => `${path.slice(0, path.length - extensionOfName(path).length)}.pdf`
    const candidates = coming.filter((path) => extensionOfName(path) === '.famd').map(pdfOf)
    if (candidates.length && openNames(coming, [...tracked, ...candidates]).length > openNames(coming, tracked).length) {
      const names = this.scanCache?.keys() ?? (await this.host.scan().catch(() => [])).map((file) => file.path)
      this.otherPdfs = [...names].filter((path) => extensionOfName(path) === '.pdf' && !this.state?.files[path])
    }
    await this.tellArriving()
  }

  /**
   * The transfers are over. What a whole pull listed (`dealtWith`) holds nothing up any more, also not when it was put off or
   * cannot be read: what is here decides. Of the rest (offline, stopped, seen by the express lane only) just the PDFs that are
   * missing count.
   */
  private async settleArriving(dealtWith?: ReadonlySet<string>) {
    for (const [key, path] of [...this.comingPaths]) {
      if (dealtWith?.has(key.split('\0')[0]) || !/\.pdf$/iu.test(path) || this.state?.files[path]) this.comingPaths.delete(key)
    }
    await this.tellArriving().catch(() => undefined)
  }

  /** Deletes of a PDF's handwriting that arrived without the one of the PDF: entry -> when it was first seen. */
  private readonly inkDeletesSeen = new Map<string, number>()
  /** Files whose delete the running pull has listed, all of its pages and what earlier ones put off. */
  private listedDeletes: ReadonlySet<string> = new Set()
  /** How long the delete of the PDF itself may take after that of its handwriting. Tests shorten it. */
  inkDeleteWaitMs = 60_000

  /** The files here, and those that are on their way, that share the name of `path` in its folder. */
  private sameName(path: string): { here: string[]; coming: string[] } {
    const folderOf = (other: string) => folderKey(other.slice(0, other.lastIndexOf('/') + 1))
    const [name, folder] = [nameKey(path), folderOf(path)]
    const same = (other: string) => nameKey(other) === name && folderOf(other) === folder
    const here = [...new Set([...Object.keys(this.state?.files ?? {}), ...(this.scanCache?.keys() ?? [])])].filter(same)
    return { here, coming: [...this.comingPaths].filter(([key, other]) => !key.endsWith('\0old') && !this.listedDeletes.has(other) && !here.includes(other) && same(other)).map(([, other]) => other) }
  }

  /** The PDF that `X.famd` may belong to: on this disk, or listed and not written yet. */
  private async pdfBeside(path: string): Promise<string | null> {
    const { here, coming } = this.sameName(path)
    for (const other of here) if (extensionOfName(other) === '.pdf' && await this.presentHere(other)) return other
    return coming.find((other) => extensionOfName(other) === '.pdf') ?? null
  }

  /**
   * Whether the PDF of this name was converted with its handwriting: an archive of a PDF has some. 'no': the device that converted it had
   * lost the handwriting before (an older version trashed the note with it). 'coming': an archive cannot be looked at yet.
   */
  private async archiveHasInk(path: string): Promise<'none' | 'yes' | 'no' | 'coming'> {
    const files = this.state?.files ?? {}
    const coming = [...this.comingPaths].filter(([key]) => !key.endsWith('\0old')).map(([, other]) => other)
    let found: 'none' | 'no' | 'coming' = 'none'
    for (const archive of archivesReplacing(path, new Set([...Object.keys(files), ...coming]))) {
      if (files[archive] && !files[archive].pdf) continue
      try {
        if (!files[archive]) throw new Error('not here yet')
        const bytes = await this.host!.read(archive)
        const entry = openFanote(bytes).directory.byName.get(ENTRY_NOTE_FAMD)
        const facts = entry && readFamdFacts(new TextDecoder().decode(extractZipEntry(bytes, entry)), { parseFamd, stripFamdPayload })
        if (facts && (facts.marks || typedText(facts.text))) return 'yes'
        if (found === 'none') found = 'no'
      } catch { found = 'coming' }
    }
    return found
  }

  /** Whose `X.famd` is, by the rule of the app (electron/famdOwner.mjs) and the files that are here now. */
  private async ownerOfInk(path: string, bytes: Uint8Array, pdf: string | null): Promise<'note' | 'pdf' | 'unclear'> {
    const nameOf = (other: string) => other.slice(other.lastIndexOf('/') + 1)
    const decode = (data: Uint8Array) => new TextDecoder().decode(data)
    const notes: Array<{ file: string; text: string }> = []
    for (const other of this.sameName(path).here) {
      if (!['.md', '.markdown'].includes(extensionOfName(other)) || !await this.presentHere(other)) continue
      const text = await this.host!.read(other).then(decode, () => null)
      if (text === null) return 'unclear'
      notes.push({ file: nameOf(other), text })
    }
    if (!pdf && !notes.length) return 'unclear'
    const here = pdf !== null && await this.presentHere(pdf)
    const answer = famdOwner({ notes, famd: { file: nameOf(path), ...readFamdFacts(decode(bytes), { parseFamd, stripFamdPayload }) }, pdf: here ? nameOf(pdf) : null, pending: here || !pdf ? [] : [nameOf(pdf)] })
    return answer.noteSide === 'note' ? 'note' : answer.owner
  }

  /** What a file holds, without the page statistics: looking at a page is no change. */
  private async contentOf(local: { bytes: Uint8Array; identity: string }) { return local.identity || sha256Hex(local.bytes) }

  /** `X.famd` -> the PDF of its name at the last look, by its hash, and the handwriting that lay beside it. */
  private readonly inkPairs = new Map<string, { pdf: string; content: string | null }>()
  /** Deletes of handwriting that the running pull could not decide yet. They are asked again when all its files are here. */
  private inkAgain: SyncRemoteEntry[] = []
  /** What the running pull has listed, and the PDFs and handwriting among it once somebody asks (see `listedBeside`). */
  private listed: readonly SyncRemoteEntry[] = []
  private listedInk: Promise<Array<{ id: string; revision: number; path: string; sha256: string }>> | null = null
  /** That last question runs: what the pull brings is here, also a copy or the new name of the same handwriting. */
  private inkLast = false
  /** Conflict copies of handwriting made in this pull. */
  private inkCopies: string[] = []

  /** The state `inkPairs` were learned from. */
  private inkPairsOf: PersistedState | null = null
  /** Handwriting whose PDF was changed or went away, until `lookAtPdfs` has read it from the disk. */
  private readonly inkParted = new Set<string>()

  /**
   * Handwriting belongs to the content it was made on, not to the name: where the PDF of the name went away or another one took its
   * place, `oldInk` remembers which one the handwriting lay beside. Asked at each save of the state and without a wait before it, so that
   * no saved state knows the new PDF, or none, and not the old one: an app that ends at any moment decides the same at its next start.
   */
  private rememberPdfs() {
    const state = this.state
    if (!state) return
    const { files } = state
    const learning = this.inkPairsOf !== state
    // Handwriting that waits to be sent on top of its delete has no hash until the server has it (`sha256: ''`): then what was kept says it.
    const contentOf = (ink: string) => files[ink]?.contentSha256 || files[ink]?.sha256 || state.heldInk?.[ink]?.content || (files[ink] ? null : this.inkPairs.get(ink)?.content) || null
    if (learning) { this.inkPairs.clear(); this.inkParted.clear() }
    this.inkPairsOf = state
    const old = state.oldInk ?? {}, pdfs = new Map<string, string>()
    for (const [path, base] of Object.entries(files)) if (extensionOfName(path) === '.pdf' && base.sha256) pdfs.set(`${path.slice(0, -'.pdf'.length)}.famd`, base.sha256)
    // One whose PDF is gone waits for its own delete, however long that takes.
    for (const [ink, { at }] of Object.entries(old)) if (Date.now() - at > OLD_INK_MS && (!files[ink] || pdfs.has(ink))) delete old[ink]
    const parted = [...this.inkPairs].filter(([ink, { pdf }]) => pdfs.has(ink) ? pdfs.get(ink) !== pdf : files[ink])
    for (const [ink, before] of parted) {
      // Changed here and deleted elsewhere, and the app started again since: its content is read from the disk (`lookAtPdfs`). Until
      // then the entry has none, so the state still says which PDF it was.
      const was = contentOf(ink) ?? (files[ink] ? '' : null)
      // Of several PDFs one after the other, the first is the one it was made on. What is remembered with other content is of a time
      // before the handwriting was changed (its PDF was only saved again then) and says nothing about it now.
      if (was === null) continue
      // Strokes that are not sent yet are only on the disk, also where the entry is from before them.
      if (old[ink]?.content === was) { this.inkParted.add(ink); continue }
      const own = !pdfs.has(ink) && [...this.inkPairs.keys()].some((other) => other !== ink && pdfs.has(other) && nameKey(other) === nameKey(ink) && folderKey(other.slice(0, other.lastIndexOf('/') + 1)) === folderKey(ink.slice(0, ink.lastIndexOf('/') + 1)))
      old[ink] = { pdf: before.pdf, content: was, at: Date.now(), ...(own ? { own: true as const } : {}) }
      this.inkParted.add(ink)
    }
    for (const ink of this.inkPairs.keys()) if (!pdfs.has(ink) && !files[ink]) this.inkPairs.delete(ink)
    for (const [ink, pdf] of pdfs) this.inkPairs.set(ink, { pdf, content: contentOf(ink) })
    if (learning) for (const [ink, { content }] of Object.entries(old)) if (!content) this.inkParted.add(ink)
    if (Object.keys(old).length) state.oldInk = old
    else delete state.oldInk
    if (state.noteInk) {
      for (const ink of Object.keys(state.noteInk)) if (!files[ink]) delete state.noteInk[ink]
      if (!Object.keys(state.noteInk).length) delete state.noteInk
    }
  }

  /** The same, and strokes that are not sent yet were drawn on the PDF before this one as well. */
  private async lookAtPdfs() {
    this.rememberPdfs()
    for (const ink of [...this.inkParted]) {
      this.inkParted.delete(ink)
      const local = this.state?.files[ink] && this.state.oldInk?.[ink] ? await this.localSnapshot(ink) : null
      const old = this.state?.oldInk?.[ink]
      if (local && old && local.kind !== 'unreadable') old.content = await this.contentOf(local)
    }
  }

  /** Whether the PDF of the name is no longer the one this handwriting lay beside. */
  private async pdfReplaced(ink: string, content: string): Promise<boolean> {
    const old = this.state?.oldInk?.[ink]
    if (!old || old.content !== content) return false
    const pdfs = this.sameName(ink).here.filter((other) => extensionOfName(other) === '.pdf')
    const pdf = pdfs.find((other) => other.slice(0, -'.pdf'.length) === ink.slice(0, -'.famd'.length)) ?? pdfs[0]
    // A document of its own in the other spelling took nobody's place.
    if (!pdf || old.own && pdf.slice(0, -'.pdf'.length) !== ink.slice(0, -'.famd'.length) || !await this.presentHere(pdf)) return false
    const sha256 = this.state?.files[pdf]?.sha256 || (await this.localSnapshot(pdf))?.rawSha256
    return Boolean(sha256) && sha256 !== old.pdf
  }

  /**
   * Another version of the PDF is listed and not here yet, also one that earlier pulls could not write: whose the handwriting is
   * shows when it is.
   */
  private async pdfComes(ink: string): Promise<boolean> {
    return (await this.listedBeside(ink, '.pdf')).length > 0
  }

  /** What the pull lists under this name, by its path on the server. */
  private async listedOf(ink: string, kind: '.pdf' | '.famd') {
    const keys = this.keys
    if (!keys) return []
    this.listedInk ??= Promise.all(this.listed.map(async (entry) => {
      const meta = entry.deleted || !entry.meta ? null : await decryptMeta(keys, entry.id, entry.meta).catch(() => null)
      return meta && ['.pdf', '.famd'].includes(extensionOfName(meta.path)) ? [{ id: entry.id, revision: entry.revision, path: meta.path, sha256: meta.sha256 }] : []
    })).then((found) => found.flat())
    const folderOf = (path: string) => folderKey(path.slice(0, path.lastIndexOf('/') + 1))
    return (await this.listedInk).filter(({ path }) => extensionOfName(path) === kind && nameKey(path) === nameKey(ink) && folderOf(path) === folderOf(ink))
  }

  /** Of these, what is not here yet. */
  private async listedBeside(ink: string, kind: '.pdf' | '.famd') {
    const same = await this.listedOf(ink, kind)
    if (!same.length) return []
    const here = new Map(Object.values(this.state?.files ?? {}).map((base) => [base.id, base.revision]))
    return same.filter(({ id, revision }) => (here.get(id) ?? -1) < revision)
  }

  /**
   * The PDF of just this spelling is gone, and there is one in another spelling (`Plan` for `plan`, or the other Unicode form).
   * 'same': it was renamed only so. 'other': another PDF. 'own': a document of its own that was here before. Null: none of it.
   */
  private async pdfRespelled(ink: string): Promise<'same' | 'other' | 'own' | null> {
    const files = this.state?.files ?? {}, stem = ink.slice(0, -'.famd'.length)
    const pdfs = this.sameName(ink).here.filter((other) => extensionOfName(other) === '.pdf' && files[other] && !this.listedDeletes.has(other))
    if (pdfs.some((other) => other.slice(0, -'.pdf'.length) === stem)) return null
    const listed = (await this.listedOf(ink, '.pdf')).filter(({ path }) => path !== this.serverPath(`${stem}.pdf`))
    const hashes = [...pdfs.map((other) => files[other].sha256), ...listed.map(({ sha256 }) => sha256)]
    if (!hashes.length) return null
    // Not known any more, after a restart: the handwriting itself is compared then.
    const old = this.state?.oldInk?.[ink], was = this.inkPairs.get(ink)?.pdf ?? old?.pdf
    if (!was || hashes.includes(was)) return 'same'
    // Its own PDF is still to go: asked again when the pull is through.
    if (files[`${stem}.pdf`] && this.inkLast) return null
    return old?.own ? 'own' : 'other'
  }

  /** The same `X.famd` under the other spelling, where it went along with its PDF. `here` null: listed, and not on this disk yet. */
  private async otherSpelling(ink: string): Promise<{ here: string | null; id: string } | null> {
    if (await this.pdfRespelled(ink) !== 'same') return null
    for (const other of this.spellingsHere(ink)) if (await this.presentHere(other)) return { here: other, id: this.state!.files[other].id }
    const coming = (await this.listedBeside(ink, '.famd')).find(({ path }) => path !== this.serverPath(ink))
    return coming ? { here: null, id: coming.id } : null
  }

  private spellingsHere(ink: string) {
    return this.sameName(ink).here.filter((other) => other !== ink && extensionOfName(other) === '.famd' && this.state?.files[other])
  }

  /** Whether the file under the other spelling has all that this one has, here or on the server. Null: it cannot be read now. */
  private async spelledHolds(ink: string, other: { here: string | null; id: string }, local: { bytes: Uint8Array; identity: string }): Promise<boolean | null> {
    let there = other.here ? await this.host!.read(other.here).catch(() => null) : null
    if (!other.here) {
      const download = await this.api.download(this.session!, other.id)
      if (!('deleted' in download) && await sha256Hex(download.blob) === download.sha256) there = await decryptBytes(this.keys!, other.id, download.blob)
    }
    const judged = there && await judgeNote(ink, there)
    if (!there || !judged || isUnreadable(judged)) return null
    return identityOf(judged) === await this.contentOf(local) || holdsInk(there, local.bytes)
  }

  /** On a disk that ignores the spelling both names are one file: it is listed once. */
  private async isOneFile(ink: string): Promise<boolean> {
    const others = extensionOfName(ink) === '.famd' ? this.spellingsHere(ink) : []
    if (!others.length) return false
    const names = new Set((await this.host!.scan()).map((file) => file.path))
    return others.some((other) => !names.has(ink) || !names.has(other))
  }

  /** The same handwriting is certainly kept in another file here: under the new name of its PDF, in its archive, or as a copy. */
  private async inkElsewhere(ink: string, content: string): Promise<boolean> {
    const files = this.state?.files ?? {}
    for (const [path, base] of Object.entries(files)) {
      if (path === ink || extensionOfName(path) !== '.famd' || path.startsWith('.fanotes/') || (base.contentSha256 || base.sha256) !== content) continue
      if (this.isPendingDelete(path) || this.listedDeletes.has(path)) continue
      const local = await this.localSnapshot(path)
      if (local && await this.contentOf(local) === content) return true
    }
    for (const archive of archivesReplacing(ink, new Set(Object.keys(files)))) {
      if (!files[archive].pdf) continue
      try {
        const bytes = await this.host!.read(archive)
        const entry = openFanote(bytes).directory.byName.get(ENTRY_NOTE_FAMD)
        const identity = entry && identitySyncBytes('note.famd', extractZipEntry(bytes, entry))
        if (identity && await sha256Hex(identity) === content) return true
      } catch { /* not certain */ }
    }
    return false
  }

  /**
   * Handwriting that has to leave its name: one conflict copy, unless there is nothing in it or it is kept elsewhere. Without the page statistics
   * of this device and named by its hash, so that every device makes the same file.
   */
  private async setInkAside(ink: string, local: { bytes: Uint8Array; identity: string }) {
    const facts = readFamdFacts(new TextDecoder().decode(local.bytes), { parseFamd, stripFamdPayload })
    if (!facts.marks && !facts.damaged && !typedText(facts.text)) return
    if (await this.inkElsewhere(ink, await this.contentOf(local))) return
    const bytes = canonicalSyncBytes(ink, local.bytes)
    const hash = await sha256Hex(bytes)
    for (const whole of [false, true]) {
      const copy = changedPath(ink, (name) => conflictFamdName(name.slice(0, -'.famd'.length), hash, whole))
      if (!await this.presentHere(copy)) await this.host!.write(copy, bytes, Date.now(), undefined, { sha256: null }).catch((error: unknown) => { if (!(error instanceof Error && error.message.includes('SYNC_STALE'))) throw error })
      if (await sha256Hex(await this.host!.read(copy)) !== hash) continue
      this.inkCopies.push(copy)
      this.log('warn', `„${ink}“ gehört zu einem anderen PDF als dem, das jetzt so heisst. Die Handschrift liegt als „${copy}“ daneben.`)
      return
    }
    throw new Error('The conflict copy of the handwriting could not be kept.')
  }

  /**
   * Before the first file goes: what the list of the whole pull says about handwriting whose delete comes in another pull than
   * that of its note or PDF.
   */
  private async lookAtInk() {
    if (!this.state || !this.host) return
    let learned = false
    for (const gone of this.listedDeletes) {
      const kind = extensionOfName(gone)
      if (!['.md', '.markdown', '.pdf'].includes(kind)) continue
      for (const ink of this.sameName(gone).here.filter((other) => extensionOfName(other) === '.famd')) {
        const held = this.state.heldInk?.[ink]
        if (kind === '.pdf' && !held) continue
        const local = await this.localSnapshot(ink)
        const pdf = local && await this.pdfBeside(ink)
        if (!local || !pdf) continue
        const owner = await this.ownerOfInk(ink, local.bytes, pdf)
        if (kind !== '.pdf') {
          const sha256 = await sha256Hex(local.bytes)
          if (owner === 'note' && this.state.noteInk?.[ink] !== sha256) { (this.state.noteInk ??= {})[ink] = sha256; learned = true }
          continue
        }
        if (gone === pdf && owner === 'pdf' && !held!.due && held!.content === await this.contentOf(local)) held!.due = learned = true
      }
    }
    // With the note or the PDF gone nobody could say it again, should the app end during this pull.
    if (learned) await this.persistState()
  }

  /**
   * An `X.famd` that was kept because its PDF stayed (`inkStaysWithPdf`), and the delete of the PDF came after all: the other device
   * was interrupted between the two. It goes too, here and on the server, unless it was changed since.
   */
  private async dropHeldInk(removed: string[]) {
    for (const ink of Object.keys(this.state?.heldInk ?? {})) await this.dropHeld(ink, removed).catch((error: unknown) => this.inkPutOff(error))
    if (this.state?.heldInk && !Object.keys(this.state.heldInk).length) delete this.state.heldInk
  }

  /** One file of handwriting that cannot be removed, or whose copy cannot be written, does not hold up the sync of all others. */
  private inkPutOff(error: unknown): RemoteOutcome {
    if (cycleWide(error)) throw error
    if (!(error instanceof SyncStale)) this.log('warn', `Ein Eintrag konnte nicht übernommen werden und wird später erneut versucht (${error instanceof Error ? error.message : 'unbekannt'}).`)
    return { result: 'deferred', path: null }
  }

  private async dropHeld(ink: string, removed: string[]) {
    const held = this.state?.heldInk
    if (!this.state || !this.host || !held?.[ink]) return
    const { content, due } = held[ink]
    const local = this.state.files[ink] ? await this.localSnapshot(ink) : null
    if (!local) { if (!this.state.files[ink] || !await this.presentHere(ink)) delete held[ink]; return }
    if (await this.contentOf(local) !== content) { delete held[ink]; return }
    if (await this.pdfComes(ink)) return
    // The other spelling came after this one was sent back.
    const spelled = await this.otherSpelling(ink)
    const holds = spelled && (spelled.here || this.foldsCase()) ? await this.spelledHolds(ink, spelled, local) : null
    const respelled = holds !== null
    // Another PDF took the name after the handwriting was sent back: it does not stay on that one.
    const replaced = !respelled && (await this.pdfReplaced(ink, content) || await this.pdfRespelled(ink) === 'other')
    if (!due && !replaced && !respelled) return
    if (this.pathBusy(ink) || this.offlineFolderOf(ink)) return
    // The PDF was brought back: the handwriting stays with it.
    if (!replaced && !respelled && await this.pdfBeside(ink)) { delete held[ink].due; return }
    if (replaced || holds === false) await this.setInkAside(ink, local)
    const archive = replaced || respelled ? 'none' : await this.archiveHasInk(ink)
    if (archive === 'coming') return
    if (archive === 'no') { delete held[ink]; return }
    if (!await this.isOneFile(ink)) await this.removeGuarded(ink, local.bytes)
    delete held[ink]
    // This file alone: nobody deleted the note of its name.
    this.state.pendingDeletes = [...new Set([...this.state.pendingDeletes, ink])]
    removed.push(ink)
  }

  /**
   * Whether the `X.famd` of a delete stays because `X.pdf` stays (docs/FANOTE_FORMAT.md 11.6): up to 2026.12.2-beta.8 trashing, renaming or
   * moving `X.md` took the handwriting of the PDF along, on every device, also after it had written the text of the note into it.
   * Only what is certainly the note's goes with the note. 'wait': the PDF may be next, or its archive is here and only
   * its own delete is missing. 'aside': another PDF has the name now, so it becomes a conflict copy. Null: the delete applies, or the file was changed here and stays anyway.
   */
  private async inkStaysWithPdf(entry: SyncRemoteEntry, path: string, local: { bytes: Uint8Array; kind: NoteSyncKind; sha256: string; rawSha256: string; identity: string }): Promise<'wait' | 'keep' | 'aside' | null> {
    const files = this.state?.files
    if (!files || extensionOfName(path) !== '.famd' || local.kind === 'unreadable' || this.isPendingDelete(path)) return null
    const base = files[path]
    const changed = local.sha256 !== base.sha256 && local.rawSha256 !== base.sha256 && !(base.contentSha256 && local.identity === base.contentSha256)
    // Its PDF was renamed only in the spelling: this one goes where the other has all of it. Where the disk takes both names for one, the new one can only come once this one is gone.
    const respelled = changed ? null : await this.pdfRespelled(path)
    const spelled = respelled === 'same' ? await this.otherSpelling(path) : null
    if (spelled) {
      const holds = spelled.here || this.foldsCase() ? await this.spelledHolds(path, spelled, local) : null
      return holds ? null : holds === null || !this.inkLast ? 'wait' : 'aside'
    }
    if (await this.pdfComes(path)) return 'wait'
    const content = await this.contentOf(local)
    if (await this.pdfReplaced(path, content) || respelled === 'other') return !this.inkLast ? 'wait' : this.state?.noteInk?.[path] === await sha256Hex(local.bytes) ? null : 'aside'
    // Changed here, so it stays, unless the pull brings another PDF: that shows at its end.
    if (changed) return !this.inkLast && this.inkPairs.has(path) ? 'wait' : null
    // Sent back from here once, deleted again, and kept as a copy: another device knows that it was not made on this PDF.
    if (this.state?.heldInk?.[path]?.content === content && await this.inkElsewhere(path, content)) return null
    const pdf = await this.pdfBeside(path)
    if (pdf && this.isPendingDelete(pdf)) return null
    const archive = await this.archiveHasInk(path)
    // Renamed, trashed or converted elsewhere: both deletes are in the list, whichever comes first.
    const pdfGoes = !pdf || this.listedDeletes.has(pdf) || respelled === 'own'
    if (pdfGoes && (archive === 'none' || archive === 'yes')) return null
    if (this.state?.noteInk?.[path] === await sha256Hex(local.bytes) || await this.ownerOfInk(path, local.bytes, pdf) === 'note') return null
    if (archive === 'coming') return 'wait'
    // Converted without it: nothing else has the handwriting.
    if (pdfGoes) {
      const facts = readFamdFacts(new TextDecoder().decode(local.bytes), { parseFamd, stripFamdPayload })
      return facts.marks || typedText(facts.text) ? 'keep' : null
    }
    const seen = this.inkDeletesSeen.get(entry.id) ?? Date.now()
    this.inkDeletesSeen.set(entry.id, seen)
    // The archive of the PDF has the handwriting already: sent back, the old file would stand beside it everywhere.
    if (archive === 'yes' || Date.now() - seen < this.inkDeleteWaitMs) return 'wait'
    this.inkDeletesSeen.delete(entry.id)
    return 'keep'
  }

  private async pull(): Promise<number> {
    if (!this.session || !this.host || !this.state || !this.keys) return 0
    const windows = this.usesWindowsNames()
    // Old clients skipped these entries permanently, even when the bounded report was full.
    // They drop windowsMapped when writing the state, so upgrading again replays as well.
    if (windows && !this.state.windowsMapped) {
      this.state.cursor = 0
      delete this.state.unsupported
    }
    this.followExcludedFolders()
    await this.refreshOfflineFolders()
    // Before the first sync there is nothing to list again, and the state must not look like a synced one yet.
    if (stateShowsSync(this.state)) this.listDroppedAgain()
    let conflicts = 0
    const written: string[] = []
    const removed: string[] = []
    const writers = new Set<string>()
    const pending: SyncRemoteEntry[] = []
    let since = this.state.cursor
    for (let page = 0; page < 200; page += 1) {
      this.checkStop()
      const changes = await this.api.changes(this.session, since)
      pending.push(...changes.entries)
      since = changes.nextSince
      if (!changes.more) break
    }
    // The entries listed just now. The cursor moves past one only once it has been dealt with.
    const unfinished = new Set(pending)
    const seen = new Set(pending.map((entry) => entry.id))
    for (const entry of this.state.skipped) {
      if (!seen.has(entry.id)) pending.push(entry)
    }
    this.expressSince = since
    this.expressWanted = false
    this.inkAgain = []
    this.inkLast = false
    this.inkCopies = []
    this.listed = pending
    this.listedInk = null
    await this.lookAtPdfs()
    if (!stateShowsSync(this.state)) {
      // The first sync of this vault reached the server. Saved before a file comes or goes: a stop or crash from here on,
      // also between a finished upload and its entry in `files`, must not leave a vault that looks as if it never synced.
      const state = this.state
      state.syncedBefore = true
      state.skipsCounted = true
      try {
        await this.persistState()
      } catch (error) {
        // Not on disk: the next try has to save it before anything is sent.
        delete state.syncedBefore
        delete state.skipsCounted
        throw error
      }
    }
    if (windows) this.state.windowsMapped = true
    // A name can have changed on this disk only (another spelling for Windows, the other Unicode form anywhere): the record
    // follows before a version from elsewhere is written, or it would be written beside the file. Elsewhere than on Windows
    // that takes a newer version of a file that is here, and a vault that cannot be read still gets its changes.
    const revisions = windows ? null : new Map(Object.values(this.state.files).map((base) => [base.id, base.revision]))
    if (revisions ? pending.some((entry) => entry.revision > (revisions.get(entry.id) ?? Infinity)) : pending.length) {
      const scanned = windows ? await this.host.scan() : await this.host.scan().catch(() => null)
      if (scanned) {
        this.scanCache = new Map(scanned.map((file) => [file.path, file]))
        const respelled = await this.followSpellings(scanned)
        if (windows) this.reserveWindowsNames(scanned)
        this.twinLosers = this.findUnicodeTwins(scanned)
        if (respelled.size) this.options?.onExternalRenames?.(respelled)
      }
    }
    if (!pending.length) {
      this.comingPaths.clear()
      await this.tellArriving()
      this.listedDeletes = new Set()
      await this.dropHeldInk(removed)
      this.tellApplied(this.inkCopies, removed, writers)
      return 0
    }
    // Small files first: a note or a sheet does not wait behind a video. The order does not matter to the cursor (it
    // stops before the first entry that is still open) nor to renames (both halves ran side by side before, too).
    const big = (entry: SyncRemoteEntry) => !entry.deleted && Number(entry.size) > SMALL_FILE_BYTES
    const order = [...pending.filter((entry) => !big(entry)), ...pending.filter(big)]
    const bigBytes = pending.reduce((sum, entry) => sum + (big(entry) ? Number(entry.size) : 0), 0)
    this.setState({ progress: { phase: 'pull', done: 0, total: pending.length } })
    const idIndex = new Map(Object.entries(this.state.files).map(([path, base]) => [base.id, path]))
    this.listedDeletes = new Set(pending.flatMap((entry) => (entry.deleted ? idIndex.get(entry.id) ?? [] : [])))
    await this.announceArriving(pending, idIndex)
    await this.lookAtInk()
    // A `.fanote` that is open keeps its edits in a working copy; the host packs the settled ones into the archive when
    // it scans. Looked at before that, the archive reads as "unchanged here" and the server's version replaces it; the
    // pack that follows finds both sides changed and keeps a conflict copy for edits that merge. Scan first.
    if (!this.scanCache && pending.some((entry) => isFanoteSyncPath(idIndex.get(entry.id) ?? ''))) {
      const scanned = await this.host.scan().catch(() => null)
      if (scanned) this.scanCache = new Map(scanned.map((entry) => [entry.path, entry]))
    }
    let done = 0
    let completed = false
    this.foldIndex = null
    if (this.foldsCase()) {
      this.foldIndex = new Map()
      for (const [path, base] of Object.entries(this.state.files)) if (!this.foldIndex.has(this.foldedPath(path))) this.foldIndex.set(this.foldedPath(path), { path, id: base.id })
    }
    // What is on disk is shown while the rest still arrives. The steps grow: a first sync brings thousands of files.
    let showTimer: number | null = null
    let showAfter = APPLIED_FIRST_MS
    const show = () => {
      if (showTimer !== null) window.clearTimeout(showTimer)
      showTimer = null
      this.tellApplied(written.splice(0), removed.splice(0), writers)
    }
    const showSoon = () => {
      if (showTimer !== null) return
      showTimer = window.setTimeout(show, showAfter)
      showAfter = Math.min(APPLIED_MAX_MS, showAfter * 2)
    }
    try {
      await this.besideTransfers(bigBytes, () => runLimited(order, PULL_CONCURRENCY, async (entry) => {
        this.checkStop()
        const { result, path, unreadable } = await this.applyRemote(entry, idIndex).catch((error: unknown): RemoteOutcome => {
          // Sign-in and network errors end the cycle. One damaged or undecryptable
          // entry must not keep every local edit on this device from uploading:
          // it waits on the skip list and is tried again on the next pull.
          if (cycleWide(error)) throw error
          this.log('warn', `Ein Eintrag konnte nicht übernommen werden und wird später erneut versucht (${error instanceof Error ? error.message : 'unbekannt'}).`)
          return { result: 'skipped', path: null }
        })
        if (result === 'conflict') conflicts += 1
        if (result === 'written' || result === 'removed' || result === 'conflict') this.accountStale = true
        if ((result === 'written' || result === 'conflict') && path) {
          written.push(path)
          if (entry.deviceId && entry.deviceId !== this.session?.deviceId) writers.add(entry.deviceId)
        }
        if (result === 'removed' && path) removed.push(path)
        if (written.length || removed.length) showSoon()
        // A change to a note that is open with unsaved edits, or to a file that cannot be read here, is put
        // off: it waits on the skip list and is tried again on every pull, while the cursor moves on. Holding
        // the cursor back instead would list everything after it again on every cycle, for as long as the
        // note stays open or locked.
        if (result === 'deferred' && entry.deleted && path && extensionOfName(path) === '.famd') this.inkAgain.push(entry)
        if (result === 'deferred') this.rememberSkip(entry, true)
        else if (result === 'skipped') this.rememberSkip(entry)
        else this.forgetSkip(entry.id)
        if (path && !unreadable) this.unreadableLogged.delete(path)
        unfinished.delete(entry)
        if (result !== 'deferred' && result !== 'skipped' && this.comingPaths.delete(entry.id)) {
          this.comingPaths.delete(`${entry.id}\0old`)
          await this.tellArriving()
        }
        done += 1
        this.setState({ progress: { phase: 'pull', done, total: pending.length } })
      }))
      await this.lookAtPdfs()
      this.inkLast = true
      for (const entry of this.inkAgain.splice(0)) {
        const { result, path } = await this.applyRemote(entry, idIndex).catch((error: unknown) => this.inkPutOff(error))
        if (result === 'removed' && path) removed.push(path)
        if (result !== 'deferred') this.forgetSkip(entry.id)
      }
      await this.dropHeldInk(removed)
      written.push(...this.inkCopies)
      completed = true
    } finally {
      this.foldIndex = null
      await this.settleArriving(completed ? new Set(pending.map((entry) => entry.id)) : undefined)
      if (this.state) {
        // Everything before the first entry that is still open has been dealt with. After a failure that is where
        // the next pull goes on: it neither skips an entry nor lists the finished ones again.
        let reachable = since
        for (const entry of unfinished) reachable = Math.min(reachable, entry.revision - 1)
        this.state.cursor = Math.max(this.state.cursor, reachable)
      }
      // Files written before a failure are on disk. Their bookkeeping is saved and the app is told, so the file
      // tree and open tabs show them; otherwise the next cycle sees them as unchanged and nobody refreshes, and
      // an open editor would keep the old text and save it over the newer one. After a failure the error that
      // ended the pull is the one to report, so a state that cannot be saved is reported only after a good run.
      try {
        await this.persistState()
      } catch (error) {
        if (completed) throw error
      } finally {
        show()
      }
    }
    return conflicts
  }

  /**
   * A folder kept on this device ("Nur auf diesem Gerät") leaves the tracked table, so no server event (a delete, a
   * rename, an edit elsewhere) can act on its files through an old base. The files stay as they are. Once the folder
   * syncs again each one is uploaded without a base: the server answers with its copy, an equal file adopts it, a
   * different one keeps both (conflict copy), a tombstone is recreated. Nothing is lost on either side.
   */
  private followExcludedFolders() {
    if (!this.state) return
    const prefixes = [...(this.options?.excludedPrefixes?.() ?? [])]
    // A folder that syncs again gets the server's notes it missed meanwhile (also ones deleted here while it was
    // kept local): one pull from the start. Notes tracked elsewhere are at their revision already and stay as they are.
    if (this.state.excluded?.some((prefix) => !pathIsSyncExcluded(prefix, prefixes, this.foldsCase()))) this.state.cursor = 0
    // The same for pictures and other files: while the setting is off they wait on the skip list, and what did not fit
    // there (MAX_SKIPPED) never arrived once it was on again. A state from before this mark with a full list is listed once.
    const withoutAttachments = this.options?.includeAttachments?.() === false
    if (!withoutAttachments && (this.state.withoutAttachments || (this.state.withoutAttachments === undefined && this.state.skipped.length >= MAX_SKIPPED))) this.state.cursor = 0
    this.state.withoutAttachments = withoutAttachments
    if (prefixes.length) this.state.excluded = prefixes
    else delete this.state.excluded
    if (!prefixes.length) return
    for (const [path, base] of Object.entries(this.state.files)) {
      if (!pathIsSyncExcluded(path, prefixes, this.foldsCase())) continue
      delete this.state.files[path]
      if (this.state.ctimes) delete this.state.ctimes[path]
      this.dropBase(base.id)
    }
  }

  /**
   * Entries that did not fit the skip list (MAX_SKIPPED) are behind the cursor and on no list. Once there is room, or a
   * linked folder that was offline when they were dropped is back, the server's list is read from the start: what is here
   * at its revision stays as it is, the dropped ones arrive. A list that overflows again sets the mark again.
   */
  private listDroppedAgain() {
    const state = this.state
    if (!state) return
    if (!state.skipsCounted) {
      // Not part of an empty state: a vault that never synced must keep looking like one (electron/syncHistory.mjs).
      state.skipsCounted = true
      state.cursor = 0
      delete state.skipDropped
      return
    }
    if (!state.skipDropped) return
    if (state.skipped.length >= MAX_SKIPPED && !state.skipDropped.some((folder) => !this.offlineFolders.includes(folder))) return
    delete state.skipDropped
    state.cursor = 0
  }

  /** The host's compare-and-swap: `local` is the snapshot the decision was made on (null: the file was not there). */
  private async writeGuarded(path: string, bytes: Uint8Array, mtimeMs: number, local: { bytes: Uint8Array } | null): Promise<SyncScanEntry> {
    if (!this.host) throw new Error('No host.')
    try {
      return await this.host.write(path, bytes, mtimeMs, undefined, { sha256: local ? await sha256Hex(local.bytes) : null })
    } catch (error) {
      if (error instanceof Error && error.message.includes('SYNC_STALE')) throw new SyncStale(path)
      throw error
    }
  }

  /** The host's compare-and-swap for a removal: `bytes` is what the engine read and decided on. */
  private async removeGuarded(path: string, bytes: Uint8Array): Promise<void> {
    if (!this.host) throw new Error('No host.')
    try {
      await this.host.remove(path, undefined, { sha256: await sha256Hex(bytes) })
      this.scanCache?.delete(path)
    } catch (error) {
      if (error instanceof Error && error.message.includes('SYNC_STALE')) throw new SyncStale(path)
      throw error
    }
  }

  private async applyRemote(entry: SyncRemoteEntry, idIndex: Map<string, string>): Promise<RemoteOutcome> {
    try {
      return await this.applyRemoteChecked(entry, idIndex)
    } catch (error) {
      if (!(error instanceof SyncStale)) throw error
      // Edited here inside the window between the check and the write: nothing was replaced; the next pull meets the new file.
      return { result: 'deferred', path: this.host ? (idIndex.get(entry.id) ?? null) : null }
    }
  }

  private async applyRemoteChecked(entry: SyncRemoteEntry, idIndex: Map<string, string>): Promise<RemoteOutcome> {
    if (!this.session || !this.host || !this.state || !this.keys) return { result: 'skipped', path: null }
    const knownPath = idIndex.get(entry.id) ?? null
    // The file may be here under another spelling, and could not be read: neither a delete nor a new version is applied beside it.
    if (knownPath && this.unsettledSpellings.has(knownPath)) return { result: 'deferred', path: knownPath }

    if (entry.deleted) {
      // Deleted, or renamed (the new name is another entry): nothing is waiting under this one any more.
      this.forgetUnsupported(entry.id)
      if (!knownPath) return { result: 'noop', path: null }
      const base = this.state.files[knownPath]
      if (!base || entry.revision <= base.revision) return { result: 'noop', path: knownPath }
      if (!this.acceptsPath(knownPath)) {
        // Kept on this device only (an excluded folder, a setting that is off): a delete from elsewhere never
        // removes it. The base goes, so the file stays here untracked and is uploaded again once it syncs again.
        delete this.state.files[knownPath]
        this.dropBase(entry.id)
        idIndex.delete(entry.id)
        return { result: 'noop', path: knownPath }
      }
      // Handwriting that stays here whatever the delete says need not wait until its page is closed: what is drawn on it meanwhile
      // could not be sent so long, and would be on this device alone. Nothing below writes a file that stays.
      const busy = this.pathBusy(knownPath)
      if (busy && extensionOfName(knownPath) !== '.famd') return { result: 'deferred', path: knownPath }
      // On a drive that is not connected: the delete waits until the note can be looked at again.
      if (this.offlineFolderOf(knownPath)) return { result: 'deferred', path: knownPath }
      const local = await this.localSnapshot(knownPath)
      if (!local && (await this.presentHere(knownPath))) return this.unreadableHere(knownPath)
      if (!local) {
        if (busy) return { result: 'deferred', path: knownPath }
        delete this.state.files[knownPath]
        this.dropBase(entry.id)
        idIndex.delete(entry.id)
        return { result: 'noop', path: knownPath }
      }
      const inkOfPdf = await this.inkStaysWithPdf(entry, knownPath, local)
      if (inkOfPdf === 'wait') return { result: 'deferred', path: knownPath }
      if (inkOfPdf === 'aside') {
        if (busy) return { result: 'deferred', path: knownPath }
        await this.setInkAside(knownPath, local)
        if (!await this.isOneFile(knownPath)) await this.removeGuarded(knownPath, local.bytes)
        delete this.state.files[knownPath]
        if (this.state.heldInk) delete this.state.heldInk[knownPath]
        this.dropBase(entry.id)
        idIndex.delete(entry.id)
        return { result: 'removed', path: knownPath }
      }
      if (inkOfPdf === 'keep') {
        // Sent again on top of the tombstone, as an edit that came after a delete.
        const { contentSha256: _own, ...record } = base
        this.state.files[knownPath] = { ...record, revision: entry.revision, sha256: '' }
        ;(this.state.heldInk ??= {})[knownPath] = { content: await this.contentOf(local) }
        this.log('info', `„${knownPath}“ kann die Handschrift eines PDFs sein, das bleibt. Ein anderes Gerät hat sie mit der gleichnamigen Notiz gelöscht; sie bleibt hier und wird wieder gesendet.`)
        return { result: 'noop', path: knownPath }
      }
      // Unchanged here, apart from what never counts as an edit (page statistics, a new timestamp): the delete applies.
      // Not to another note that took the name, even one that still is the same template.
      if (this.state.gone) await this.noteReplacedNow(knownPath)
      // Nor to one the user took away and brought back (out of the trash, renamed back): the delete is then this computer's own,
      // whose answer was lost, and what came after it counts.
      if (local.kind !== 'unreadable' && !this.isPendingDelete(knownPath) && !this.isReplaced(knownPath) && !isAnotherNote(noteDate(knownPath, local.bytes) ?? null, await this.datesOf(knownPath, local)) && (local.sha256 === base.sha256 || local.rawSha256 === base.sha256 || Boolean(base.contentSha256 && local.identity === base.contentSha256))) {
        if (busy) return { result: 'deferred', path: knownPath }
        // A save that landed since the snapshot is not removed: the host refuses (SyncStale), the delete waits.
        if (!await this.isOneFile(knownPath)) await this.removeGuarded(knownPath, local.bytes)
        delete this.state.files[knownPath]
        this.dropBase(entry.id)
        idIndex.delete(entry.id)
        return { result: 'removed', path: knownPath }
      }
      // Edited here after another device deleted it: keep ours, it is re-uploaded on top of the tombstone. The stored
      // identity goes too, or the push would take the file for unchanged and it would stay on this device only.
      this.diagnoseConflict(knownPath, { type: 'edit-delete', reason: 'none', outcome: 'kept-local', base: 'present' }, { base, bytes: local.bytes.byteLength, deviceId: entry.deviceId })
      const { contentSha256: _identity, ...kept } = base
      this.state.files[knownPath] = { ...kept, revision: entry.revision, sha256: '' }
      this.log('info', `„${knownPath}“ wurde anderswo gelöscht, hier aber geändert – die lokale Fassung bleibt.`)
      // A legacy note another device converted: its edit is merged into the archive by the conversion here, not put
      // back on the server under its old name (see the push).
      if (!isFanoteSyncPath(knownPath)) this.keptOverTombstone.add(knownPath)
      return { result: 'noop', path: knownPath }
    }

    if (!entry.meta || !entry.sha256) return { result: 'skipped', path: null }
    let meta
    try {
      meta = await decryptMeta(this.keys, entry.id, entry.meta)
    } catch (error) {
      this.log('warn', `Metadaten eines Eintrags konnten nicht entschlüsselt werden (${error instanceof Error ? error.message : 'unbekannt'}).`)
      return { result: 'skipped', path: null }
    }
    const windows = this.usesWindowsNames()
    if (windows && !this.isServerPath(meta.path)) return { result: 'skipped', path: null }
    const path = this.placeOf(knownPath, meta.path)
    if (windows && this.tooLong(path)) {
      this.rememberUnsupported(entry.id, meta.path)
      return { result: 'noop', path: null }
    }
    if (!this.acceptsPath(path)) return { result: 'skipped', path: null }
    // A local file that shares its server id with another local file (Unicode-form twin) is never written to.
    if (this.twinLosers.has(path)) return { result: 'deferred', path: null }
    // Another note whose path differs only in case (or Unicode form) would share one file on this disk: writing it
    // would replace the other note, and the next push would upload that text to the other note's server copy. It
    // stays on the server and on the other devices until the name is free here (a rename elsewhere resolves it).
    if (this.foldIndex) {
      const key = this.foldedPath(path)
      const holder = this.foldIndex.get(key)
      if (holder && holder.path !== path && holder.id !== entry.id) {
        if (!this.unsupportedNames.has(path)) {
          this.unsupportedNames.set(path, 'Eine Notiz mit gleichem Namen (nur anders geschrieben) gibt es hier schon; Windows und macOS unterscheiden Gross- und Kleinschreibung nicht. Die Notiz bleibt auf den anderen Geräten und wird hier nicht synchronisiert.')
          this.log('warn', `„${path}“ unterscheidet sich von „${holder.path}“ nur durch Gross-/Kleinschreibung und wird auf diesem Gerät nicht synchronisiert.`)
          this.publishFailures()
        }
        return { result: 'deferred', path: null }
      }
      this.foldIndex.set(key, { path, id: entry.id })
      this.unsupportedNames.delete(path)
    }
    const base = this.state.files[path]
    // We already hold this or a newer revision (our own upload, or a re-fetch after a held cursor).
    if (base && base.id === entry.id && entry.revision <= base.revision) return { result: 'noop', path }
    const sent = await this.sentAs(entry, meta.sha256)
    if (sent) {
      const here = await this.localSnapshot(path)
      if (!here || (here.sha256 !== meta.sha256 && here.rawSha256 !== meta.sha256)) {
        await this.adoptSent(path, entry, sent)
        idIndex.set(entry.id, path)
        return { result: 'noop', path, merged: true }
      }
    }
    if (this.pathBusy(path)) return { result: 'deferred', path }
    // On a drive that is not connected: written beside it, the file would hide the real one, and that older copy
    // would be uploaded over this version once the drive is back. The change waits until the folder is reachable.
    if (this.offlineFolderOf(path)) return { result: 'deferred', path }
    const local = await this.localSnapshot(path)
    // Not here while a rename, move or trash is running: whether the user took it away is known at its end.
    if (!local && base && this.leavingNow.size) return { result: 'deferred', path }
    if (local && this.state.gone) await this.noteReplacedNow(path)
    // Another note of the old name can hold the same text (an untouched template): only the same archive is unchanged.
    const replacedArchive = isFanoteSyncPath(path) && this.isReplaced(path)
    const dates = local && local.kind !== 'unreadable' ? await this.datesOf(path, local) : []
    /** Its date is none of the common note's: it took the name without a mark (another program, an app that ended in between). */
    const localIsAnother = Boolean(local) && isAnotherNote(noteDate(path, local!.bytes) ?? null, dates)
    // A file that is here but cannot be read (permissions, locked, too large) is not
    // "missing": writing the server's version would replace it without a copy.
    if (!local && (await this.presentHere(path))) return this.unreadableHere(path)
    // Match the server hash only. The stored identity says the local file still
    // matches the previous revision, which is exactly when a newer remote edit must be applied.
    if (local && local.kind !== 'unreadable' && (local.sha256 === meta.sha256 || local.rawSha256 === meta.sha256)) {
      const stat = await this.statOf(path)
      // Remember the canonical hash once the file still matches the server, so a
      // later statistics write (new size, same note) is not uploaded.
      this.state.files[path] = {
        id: entry.id,
        revision: entry.revision,
        sha256: local.sha256 || meta.sha256,
        size: stat?.size ?? local.stat.size,
        mtimeMs: stat?.mtimeMs ?? local.stat.mtimeMs,
        contentSha256: local.identity,
        ...(local.kind === 'blank' ? { blank: true } : {}),
        ...fanoteFacts(path, local.bytes),
        ...noteDates(path, local.bytes, undefined, localIsAnother ? [] : dates),
      }
      // Sent already, before the app ended: from here on this is the common version.
      if (this.isNewList(path)) this.forgetReplaced(path)
      if (local.sha256 === meta.sha256 && this.mergeBasesOn(path)) this.keepBase(path, entry.id, entry.revision, meta.sha256, { plain: (await canonicalNote(path, local.bytes, local.judged)).bytes })
      idIndex.set(entry.id, path)
      return { result: 'noop', path }
    }
    let localChanged = Boolean(local) && (
      !base
      || local!.kind === 'unreadable'
      // The canonical bytes of the base itself are never a local change, whatever an older identity hash says.
      || (local!.sha256 !== base.sha256 && local!.rawSha256 !== base.sha256 && (base.contentSha256 && !replacedArchive && !localIsAnother
        ? local!.identity !== base.contentSha256
        : true))
    )
    // Only a newer version settles it.
    if (this.damagedThere.get(entry.id) === entry.revision) return { result: 'skipped', path: null }
    const download = await this.api.download(this.session, entry.id)
    if ('deleted' in download) {
      // Deleted again between the change list and the download; the tombstone arrives with the next pull.
      return { result: 'noop', path }
    }
    if (await sha256Hex(download.blob) !== download.sha256) throw new Error(`Die Datei „${path}“ kam beschädigt vom Server.`)
    const plain = await decryptBytes(this.keys, entry.id, download.blob)
    if (await sha256Hex(plain) !== meta.sha256) throw new Error(`Die Prüfsumme von „${path}“ stimmt nach dem Entschlüsseln nicht.`)
    const judged = await judgeNote(path, plain, { rawSha256: meta.sha256 })
    if (isZeroedFile(path, plain) || (judged.kind === 'unreadable' && local?.kind === 'present' && !noteIsNewer(path, plain))) {
      // Another device (an older version of the app) has sent what a power cut or a copy that broke off left. The file here is
      // the better one, and without one zeros are not worth writing. The entry waits for a newer version.
      this.damagedThere.set(entry.id, download.revision)
      this.log('warn', `Die Fassung von „${path}“ auf dem Server ist beschädigt und wird nicht übernommen.`)
      return { result: 'skipped', path: null }
    }
    const { bytes: plainCanonical, sha256: plainCanonicalSha } = await canonicalNote(path, plain, judged)
    const plainIdentity = isUnreadable(judged) ? '' : identityOf(judged)
    // Two archives with the same content are the same note whatever their preview says: the server's version is taken, no copy.
    if (isFanoteSyncPath(path) && local && local.kind !== 'unreadable' && plainIdentity && plainIdentity === local.identity) localChanged = false
    if (local && local.kind !== 'unreadable' && (plainCanonicalSha === local.sha256 || (plainIdentity && plainIdentity === local.identity && !isFanoteSyncPath(path)))) {
      // The note matches. Only page statistics or the timestamp differ, and those stay on this device.
      const stat = await this.statOf(path)
      this.state.files[path] = {
        id: entry.id,
        revision: download.revision,
        sha256: plainCanonicalSha,
        size: stat?.size ?? local.stat.size,
        mtimeMs: stat?.mtimeMs ?? 0,
        contentSha256: local.identity || plainIdentity,
        ...(local.kind === 'blank' ? { blank: true } : {}),
        ...fanoteFacts(path, local.bytes),
        ...noteDates(path, local.bytes, noteDate(path, plain), dates),
      }
      // A `.fanote` base is built from the whole archive: a base kept from the ciphertext alone is dropped, and the next clash of this note loses its merge.
      this.keepBase(path, entry.id, download.revision, plainCanonicalSha, plainCanonical === plain ? { blob: download.blob, ...(isFanoteSyncPath(path) ? { archive: plain } : {}) } : { plain: plainCanonical })
      idIndex.set(entry.id, path)
      return { result: 'noop', path }
    }
    const remoteKind = judged.kind
    let result: 'written' | 'conflict' = 'written'
    // For the diagnostics: what the clash is, and why the last merge tried gave up.
    const clash: ConflictFacts['type'] = !local ? 'delete-edit' : local.kind === 'unreadable' || remoteKind === 'unreadable' ? 'corrupt' : local.kind === 'blank' || remoteKind === 'blank' ? 'blank' : base ? 'edit-edit' : 'create-create'
    const why: MergeWhy & { base?: ConflictFacts['base'] } = {}
    const report = (outcome: ConflictFacts['outcome'], reason: string, copyPath?: string, copyHolds?: 'local' | 'remote') => this.diagnoseConflict(path, { type: clash, reason, outcome, base: why.base ?? baseWord(base, Boolean(base)) }, { base, bytes: Math.max(local?.bytes.byteLength ?? 0, plain.byteLength), deviceId: entry.deviceId, copyPath, copyHolds })
    const metaPolicy = metaSyncPolicy(path)
    const remoteDate = noteDate(path, plain)
    const remoteIsAnother = isAnotherNote(remoteDate ?? null, dates)
    if (!metaPolicy && managedKindOfPath(path) === null && base && local && local.kind !== 'unreadable' && localChanged && remoteKind === 'present' && (this.isReplaced(path) || (localIsAnother && !remoteIsAnother && local.kind === 'present' && !muchSmaller(local.bytes.byteLength, plain.byteLength)))) {
      // The other device edited the note that had this name; here another note has it now. The edit gets a file of its own.
      if (this.pathBusy(path) || await this.changedSince(path, local.bytes)) return { result: 'deferred', path }
      const at = new Date(this.options?.now?.() ?? Date.now())
      const copyPath = await this.writeConflictCopy(path, plain, at, meta.mtimeMs || at.getTime())
      this.state.files[path] = { id: entry.id, revision: download.revision, sha256: meta.sha256, size: plain.byteLength, mtimeMs: 0, ...(plainIdentity ? { contentSha256: plainIdentity } : {}), ...fanoteFacts(path, plain), ...noteDates(path, plain) }
      idIndex.set(entry.id, path)
      const conflict = { path, copyPath, at: at.toISOString() }
      this.state.conflicts = [...this.state.conflicts, conflict].slice(-50)
      this.log('warn', `Konflikt bei „${path}“: die neuere Fassung dieses Geräts bleibt, die andere liegt unter „${copyPath}“.`)
      report('copy', 'none', copyPath, 'remote')
      this.options?.onConflict?.(conflict)
      return { result: 'conflict', path: copyPath }
    }
    if (metaPolicy && local && localChanged && local.kind === 'present' && remoteKind === 'present') {
      const settled = await this.settleMetaClash(path, metaPolicy, { entry, meta, download, plain, plainIdentity }, local, base, idIndex, why)
      if (settled) {
        if (settled.result !== 'deferred') report(metaPolicy === 'whole' ? 'newest' : 'merged', 'none')
        return settled
      }
    }
    /** The task list and the calendar merge entry by entry, also when no common version is known (managedMerge.ts). */
    const managed = managedKindOfPath(path) !== null
    let storyAdopt = false
    if (storyRoleOf(path) && local && localChanged && local.kind === 'present') {
      // Story files merge instead of becoming whole-file conflict copies (see src/writing/syncMerge.ts).
      const localStat = await this.statOf(path)
      const outcome = mergeStoryFile(path, local.bytes, plain, { localMtimeMs: localStat?.mtimeMs ?? 0, remoteMtimeMs: meta.mtimeMs || 0 })
      // The base becomes the remote revision with the remote size and no mtime, so the push uploads what stays here.
      const remoteBase = (): LocalBase => ({ id: entry.id, revision: download.revision, sha256: meta.sha256, size: plain.byteLength, mtimeMs: 0, ...(plainIdentity ? { contentSha256: plainIdentity } : {}) })
      if (outcome?.kind === 'merged' && outcome.sameAsRemote) {
        // Everything this device had is in the remote version already.
        storyAdopt = true
      } else if (outcome?.kind === 'merged') {
        // The download took a while: an editor may have started on this file meanwhile (writing mode).
        if (this.pathBusy(path) || (local && await this.changedSince(path, local.bytes))) return { result: 'deferred', path }
        if (!outcome.sameAsLocal) await this.writeGuarded(path, outcome.bytes, Date.now(), local)
        this.state.files[path] = remoteBase()
        idIndex.set(entry.id, path)
        this.log('info', outcome.conflicts
          ? `„${path}“ wurde Absatz für Absatz zusammengeführt; ${outcome.conflicts} Absatz/Absätze waren auf beiden Geräten geändert und stehen jetzt doppelt da.`
          : `„${path}“ wurde Absatz für Absatz zusammengeführt.`)
        report('merged', outcome.conflicts ? 'story-doubled' : 'none')
        return { result: 'written', path }
      } else if (outcome?.kind === 'keep-local' || (outcome?.kind === 'pick' && outcome.keep === 'local')) {
        // The local version keeps the path; the remote one is kept beside it (when it holds anything).
        const reason = outcome.kind === 'pick' ? 'story-newest' : 'story-damaged'
        let result: 'written' | 'conflict' = 'written'
        if (remoteKind !== 'present') report('kept-local', reason)
        if (remoteKind === 'present') {
          const at = new Date(this.options?.now?.() ?? Date.now())
          const copyPath = await this.writeConflictCopy(path, plain, at, meta.mtimeMs || at.getTime())
          const conflict = { path, copyPath, at: at.toISOString() }
          this.state.conflicts = [...this.state.conflicts, conflict].slice(-50)
          this.log('warn', `Konflikt bei „${path}“: die neuere Fassung dieses Geräts bleibt, die andere liegt unter „${copyPath}“.`)
          report('copy', reason, copyPath, 'remote')
          this.options?.onConflict?.(conflict)
          result = 'conflict'
        }
        this.state.files[path] = remoteBase()
        idIndex.set(entry.id, path)
        return { result, path }
      }
    }
    if (local && localChanged && local.kind === 'present' && remoteKind === 'present' && isFanoteSyncPath(path)) {
      // A `.fanote` changed on both sides (docs/FANOTE_FORMAT.md 8.4).
      // Not when it is another note that took the name and still has the same text (an untouched template).
      const baseBytes = await this.loadBase(path, base)
      if (base?.contentSha256 && plainIdentity === base.contentSha256 && !(dates.length ? remoteIsAnother : madeAtAnotherTime(remoteDate, noteDate(path, local.bytes)))) {
        // The server's newer revision differs from the one this device synced only in its preview: that never
        // beats a real edit. The local archive stays, on top of the new revision, and is uploaded next.
        // Without a preview of its own it takes that one: the preview is most of a short note's bytes, and an archive
        // that suddenly is a tenth of the size looks like a wiped note to the size guards here and on the server.
        const previewed = await runNoteWork('keepPreview', { local: local.bytes, remote: plain, generator: this.fanoteGenerator(), maxBytes: this.maxFileBytes() })
        if (previewed) {
          if (this.pathBusy(path) || await this.changedSince(path, local.bytes)) return { result: 'deferred', path }
          await this.writeGuarded(path, previewed, Date.now(), local)
        }
        this.state.files[path] = { id: entry.id, revision: download.revision, sha256: meta.sha256, size: plain.byteLength, mtimeMs: 0, contentSha256: plainIdentity, ...fanoteFacts(path, plain), ...noteDates(path, local.bytes, remoteDate, dates) }
        this.keepBase(path, entry.id, download.revision, meta.sha256, { blob: download.blob, archive: plain })
        idIndex.set(entry.id, path)
        return { result: previewed ? 'written' : 'noop', path, merged: true }
      }
      const merging = (baseBytes && base) || managed ? await runNoteWork('mergeFanote', { base: baseBytes, baseSha256: base?.sha256 ?? '', managed, ...(dates.length ? { dates } : {}), local: local.bytes, remote: plain, generator: this.fanoteGenerator(), now: this.options?.now?.() ?? Date.now(), maxBytes: this.maxFileBytes() }) : null
      const outcome = merging?.result ?? null
      why.base = baseWord(base, Boolean(baseBytes))
      if (merging) why.reason = merging.reason
      if (outcome?.kind === 'merged') {
        if (this.pathBusy(path) || await this.changedSince(path, local.bytes)) return { result: 'deferred', path }
        await this.writeGuarded(path, outcome.bytes, Date.now(), local)
        if (outcome.inkRecord) this.mergedInkRecords.set(`.fanotes/assets/${outcome.inkRecord.id}.json`, outcome.inkRecord.json)
        // The base is the remote revision with the remote size and no mtime, so the push sends the merge.
        this.state.files[path] = { id: entry.id, revision: download.revision, sha256: meta.sha256, size: plain.byteLength, mtimeMs: 0, ...(plainIdentity ? { contentSha256: plainIdentity } : {}), ...fanoteFacts(path, plain), ...noteDates(path, outcome.bytes, remoteDate, dates) }
        this.keepBase(path, entry.id, download.revision, meta.sha256, { blob: download.blob, archive: plain })
        idIndex.set(entry.id, path)
        this.log('info', `„${path}“ wurde auf beiden Geräten geändert; die Änderungen wurden zusammengeführt.`)
        report('merged', 'none')
        return { result: 'written', path, merged: true }
      }
      // Everything this device had is in the server's archive already.
      if (outcome?.kind === 'remote') localChanged = false
      // The same note packed by another writer (other key order or line endings in its text entries), also when
      // this device keeps no common version of it: the server's archive is taken, no copy.
      else if (!outcome && await runNoteWork('sameFanote', { local: local.bytes, remote: plain })) localChanged = false
    }
    // Handwriting that another device deleted, and that delete still waits here (`inkStaysWithPdf`).
    const deleteWaits = extensionOfName(path) === '.famd' && this.state.skipped.some((skipped) => skipped.id === entry.id && skipped.deleted)
    if (local && !storyAdopt && localChanged && local.kind === 'present' && remoteKind === 'present' && isFamdSyncPath(path) && !storyRoleOf(path)) {
      const localCanonical = (await canonicalNote(path, local.bytes, local.judged)).bytes
      if (await runNoteWork('sameNote', { local: localCanonical, remote: plainCanonical })) {
        // The same note, only with other line endings (a Windows editor) or a byte-order mark, or as another writer stores
        // it (the desktop and Android order the payload's keys differently), also when this device keeps no common
        // version of it: not a conflict, the server's version is taken, no copy.
        localChanged = false
      } else if (deleteWaits && base && (meta.sha256 === base.sha256 || Boolean(base.contentSha256) && plainIdentity === base.contentSha256)) {
        // The other device brought back just what it had deleted: it is the version before the strokes that were drawn here meanwhile. They
        // stay on the page, and the push sends them on top of it.
        this.state.files[path] = { id: entry.id, revision: download.revision, sha256: meta.sha256, size: plain.byteLength, mtimeMs: 0, ...(plainIdentity ? { contentSha256: plainIdentity } : {}) }
        this.keepBase(path, entry.id, download.revision, meta.sha256, { blob: download.blob })
        idIndex.set(entry.id, path)
        return { result: 'noop', path, merged: true }
      } else if (deleteWaits) {
        // It was deleted there and drawn anew. Put together with the version before, what was here before the delete would go without a
        // trace: unless the new one has all of it, this one becomes a conflict copy.
        if (holdsInk(plain, local.bytes)) localChanged = false
      } else {
        const baseBytes = await this.loadBase(path, base)
        const merging = baseBytes || managed ? await runNoteWork('mergeNote', { base: baseBytes, local: localCanonical, remote: plainCanonical, raw: local.bytes }) : null
        const merged = merging?.result ?? null
        why.base = baseWord(base, Boolean(baseBytes))
        if (merging) why.reason = merging.reason
        if (merged?.kind === 'merged') {
          // Both sides changed different parts: the merge keeps every edit of both (see autoMerge.ts).
          if (this.pathBusy(path) || await this.changedSince(path, local.bytes)) return { result: 'deferred', path }
          const body = merged.bytes
          await this.writeGuarded(path, body, Date.now(), local)
          // The base is the remote revision with the remote size and no mtime, so the push sends the merge.
          this.state.files[path] = { id: entry.id, revision: download.revision, sha256: meta.sha256, size: plain.byteLength, mtimeMs: 0, ...(plainIdentity ? { contentSha256: plainIdentity } : {}) }
          this.keepBase(path, entry.id, download.revision, meta.sha256, { blob: download.blob })
          idIndex.set(entry.id, path)
          this.log('info', `„${path}“ wurde auf beiden Geräten geändert; die Änderungen wurden zusammengeführt.`)
          report('merged', 'none')
          return { result: 'written', path, merged: true }
        }
        // The merge is the remote version: everything this device had is in it already.
        if (merged) localChanged = false
      }
    }
    const cameBack = !local && Boolean(base) && this.isPendingDelete(path)
    if (cameBack) {
      // Deleted here, changed on another device in the meantime: the newer edit wins and the note comes back.
      this.log('warn', `„${path}“ wurde hier gelöscht, auf einem anderen Gerät aber inzwischen geändert. Die neuere Fassung ist wieder da.`)
    }
    // Drawn elsewhere on the emptied PDF while the handwriting deleted there still waits here: that one is kept beside it.
    if (local && !localChanged && deleteWaits && !holdsInk(plain, local.bytes)) await this.setInkAside(path, local)
    let newCopy: SyncConflict | null = null
    // A blank version over this device's unchanged note is the other device's deliberate clear (the server takes a blank
    // upload only with the clear flag): it applies, and the host keeps the replaced version in the note's history. A
    // note edited here as well keeps its copy.
    if (local && !storyAdopt && localChanged && !isOnlyZeros(local.bytes)) {
      // The download took a while: an editor may have started on this file meanwhile (writing mode). Ask before the
      // copy is written, not after: a deferral that leaves a copy and a conflict entry behind would write a second
      // copy and a second entry for the same remote version when it is tried again.
      if (this.pathBusy(path) || (local && await this.changedSince(path, local.bytes))) return { result: 'deferred', path }
      const at = new Date(this.options?.now?.() ?? Date.now())
      const copyPath = await this.writeConflictCopy(path, local.bytes, at, at.getTime())
      newCopy = { path, copyPath, at: at.toISOString() }
      result = 'conflict'
    }
    let body = plain
    if (local && isFamdSyncPath(path)) body = await runNoteWork('keepStats', { downloaded: plain, local: local.bytes }) ?? plain
    // Judged before the last look at the file, so nothing slow stands between that look, the write and its bookkeeping.
    const stored = body === plain ? judged : await judgeNote(path, body)
    // The download took a while: an editor may have started on this file meanwhile (writing mode).
    if (this.pathBusy(path) || (local && await this.changedSince(path, local.bytes))) {
      // The copy just written holds bytes that are already outdated, and the next cycle writes a fresh one: drop it,
      // so the same remote version does not leave two copies and two conflict entries.
      if (newCopy) await this.host.remove(newCopy.copyPath).catch(() => undefined)
      return { result: 'deferred', path }
    }
    let stat: SyncScanEntry
    try {
      stat = await this.writeGuarded(path, body, meta.mtimeMs || Date.now(), local)
    } catch (error) {
      // A save landed after the snapshot: the copy holds outdated bytes and the next cycle makes a fresh one.
      if (error instanceof SyncStale && newCopy) await this.host.remove(newCopy.copyPath).catch(() => undefined)
      throw error
    }
    // The server's list is here now, so what the user takes out of it from here on is a deletion.
    if (managed) this.forgetReplaced(path)
    if (newCopy) {
      this.state.conflicts = [...this.state.conflicts, newCopy].slice(-50)
      this.log('warn', `Konflikt bei „${path}“: die lokale Fassung liegt jetzt unter „${newCopy.copyPath}“.`)
      this.options?.onConflict?.(newCopy)
      const unmerged = why.reason ?? (why.base && why.base !== 'present' ? baseReason(why.base) : storyRoleOf(path) ? 'story-newest' : 'not-mergeable')
      report('copy', local!.kind === 'unreadable' ? 'local-unreadable' : remoteKind === 'unreadable' ? 'remote-unreadable' : local!.kind === 'blank' ? 'local-blank' : remoteKind === 'blank' ? 'remote-blank' : unmerged, newCopy.copyPath)
    } else if (cameBack) report('restored', 'none')
    this.rememberStoryBase(path, download.revision, plain)
    this.keepBase(path, entry.id, download.revision, meta.sha256, { blob: download.blob, archive: plain })
    const storedIdentity = isUnreadable(stored) ? '' : identityOf(stored)
    this.state.files[path] = {
      id: entry.id,
      revision: download.revision,
      sha256: meta.sha256,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ...(storedIdentity ? { contentSha256: storedIdentity } : {}),
      ...(stored.kind === 'blank' ? { blank: true } : {}),
      ...fanoteFacts(path, body),
      ...noteDates(path, body, remoteDate, remoteIsAnother ? [] : dates),
    }
    // This write is known: with the time of the version before it, the push that follows would read and compare the whole file again.
    // Not while the user's own cut or clearing is marked: that look also takes the mark away, which must not outlive its version.
    if (stat.ctimeMs && this.state.ctimes && !this.cleared.has(path) && !this.state.trimmed?.includes(path)) this.state.ctimes[path] = stat.ctimeMs
    idIndex.set(entry.id, path)
    return { result, path }
  }

  /**
   * A `.fanotes/` data file changed here and on another device. Shared data is merged per key, per-note records only
   * against the version both devices had, derived files keep the newer copy whole (see metaMerge.ts). Null when that
   * is not possible (not JSON, no base for a per-note record): the caller keeps the conflict copy as before.
   */
  private async settleMetaClash(
    path: string,
    policy: MetaSyncPolicy,
    remote: { entry: SyncRemoteEntry; meta: { mtimeMs: number; sha256: string }; download: { revision: number; blob: Uint8Array }; plain: Uint8Array; plainIdentity: string },
    local: { bytes: Uint8Array },
    base: LocalBase | undefined,
    idIndex: Map<string, string>,
    why: MergeWhy & { base?: ConflictFacts['base'] } = {},
  ): Promise<RemoteOutcome | null> {
    if (!this.host || !this.state) return null
    const { entry, meta, download, plain, plainIdentity } = remote
    const tie: MetaMergeTie = {
      localMtimeMs: (await this.statOf(path))?.mtimeMs ?? 0,
      remoteMtimeMs: meta.mtimeMs || 0,
      localDevice: this.session?.deviceId ?? '',
      remoteDevice: entry.deviceId ?? '',
    }
    let merged: Uint8Array
    /** Everything this device had is in the other version already. */
    let asRemote: boolean
    if (policy === 'whole') {
      merged = metaLocalWins(tie) ? local.bytes : plain
      asRemote = equalBytes(merged, plain)
    } else {
      const baseBytes = await this.loadBase(path, base)
      why.base = baseWord(base, Boolean(baseBytes))
      if (policy === 'three-way' && !baseBytes) return null
      why.reason = 'meta-unmergeable'
      const outcome = await runNoteWork('mergeMeta', { base: baseBytes, local: local.bytes, remote: plain, tie, path })
      if (!outcome) return null
      merged = outcome.bytes
      asRemote = outcome.asRemote
    }
    // The download took a while: an editor may have written the file meanwhile.
    if (this.options?.isPathBusy?.(path) || await this.changedSince(path, local.bytes)) return { result: 'deferred', path }
    if (asRemote) {
      // Take it as it is.
      const stat = await this.writeGuarded(path, plain, meta.mtimeMs || Date.now(), local)
      this.keepBase(path, entry.id, download.revision, meta.sha256, { blob: download.blob })
      this.state.files[path] = { id: entry.id, revision: download.revision, sha256: meta.sha256, size: stat.size, mtimeMs: stat.mtimeMs, ...(plainIdentity ? { contentSha256: plainIdentity } : {}) }
      idIndex.set(entry.id, path)
      this.log('info', policy === 'whole' ? `„${path}“ wurde auf zwei Geräten neu geschrieben; die neuere Fassung gilt.` : `„${path}“ wurde auf beiden Geräten geändert; die Änderungen wurden zusammengeführt.`)
      return { result: 'written', path }
    }
    if (!equalBytes(merged, local.bytes)) await this.writeGuarded(path, merged, Date.now(), local)
    // The base is the remote revision with the remote size and no mtime, so the push uploads what is here now.
    this.state.files[path] = { id: entry.id, revision: download.revision, sha256: meta.sha256, size: plain.byteLength, mtimeMs: 0, ...(plainIdentity ? { contentSha256: plainIdentity } : {}) }
    this.keepBase(path, entry.id, download.revision, meta.sha256, { blob: download.blob })
    idIndex.set(entry.id, path)
    this.log('info', policy === 'whole' ? `„${path}“ wurde auf zwei Geräten neu geschrieben; die neuere Fassung gilt.` : `„${path}“ wurde auf beiden Geräten geändert; die Änderungen wurden zusammengeführt.`)
    return { result: 'written', path, merged: true }
  }

  /**
   * Conflict copies of `.fanotes/` data files left by earlier versions: each one is merged into its file (the file's
   * own values win where both differ) and moved to the trash, so it is recoverable. A per-note record's copy goes
   * only when its file holds everything it had; a copy that cannot be merged stays and stays listed.
   * Returns what it wrote and removed.
   */
  private async mergeLeftoverMetaCopies(present: ReadonlySet<string>): Promise<{ written: string[]; removed: string[] }> {
    const done = { written: [] as string[], removed: [] as string[] }
    if (!this.host || !this.state) return done
    for (const copyPath of present) {
      const parsed = parseConflictCopyPath(copyPath)
      if (!parsed || !parsed.originalPath.startsWith('.fanotes/')) continue
      const policy = metaSyncPolicy(parsed.originalPath)
      if (!policy) continue
      const original = parsed.originalPath
      if (this.options?.isPathBusy?.(original) || this.options?.isPathBusy?.(copyPath)) continue
      this.checkStop()
      const copy = await this.host.read(copyPath).catch(() => null)
      if (!copy) continue
      // A copy whose file is gone (deleted on purpose, or never there) stays for the user to decide.
      const current = present.has(original) ? await this.host.read(original).catch(() => null) : null
      if (!current) continue
      // The file's own values win: it is the version every device has used since the copy was made.
      const tie: MetaMergeTie = { localMtimeMs: 1, remoteMtimeMs: 0, localDevice: '', remoteDevice: '' }
      let next: Uint8Array | null
      if (policy === 'whole') next = current
      else {
        // Without the common version a union could bring back what was erased, and a copy that holds less may be an
        // edit that erased something. Only a copy with nothing new goes: for an ink mirror (`assets/<id>.json`, the
        // note keeps the strokes) one the file covers, for any other per-note record (worksheets) the same data.
        const covered = policy !== 'three-way' || original.startsWith('.fanotes/assets/')
        next = mergeMetaJson(null, current, covered ? copy : current, tie, original)
        if (next && policy === 'three-way') {
          const before = canonicalMetaBytes(current)
          const after = canonicalMetaBytes(next)
          const copied = canonicalMetaBytes(copy)
          next = before && after && equalBytes(before, after) && (covered || (copied && equalBytes(before, copied))) ? current : null
        }
      }
      if (!next) continue
      try {
        if (!equalBytes(next, current)) {
          await this.writeGuarded(original, next, Date.now(), { bytes: current })
          done.written.push(original)
        }
        await this.removeGuarded(copyPath, copy)
      } catch (error) {
        // Saved here since it was read: nothing is replaced or trashed, the next cycle looks at both again.
        if (error instanceof SyncStale) continue
        throw error
      }
      done.removed.push(copyPath)
      if (this.state.files[copyPath]) this.markDeleted(copyPath)
      this.state.conflicts = this.state.conflicts.filter((conflict) => conflict.copyPath !== copyPath)
      this.log('info', `Die Konfliktkopie „${copyPath}“ wurde in „${original}“ übernommen und in den Papierkorb gelegt.`)
      this.diagnose({ event: 'resolved', pairs: [{ path: original, copyPath }], keep: 'merged' })
    }
    return done
  }

  private scanCache: Map<string, SyncScanEntry> | null = null
  /** Folders the host cannot reach now (see `SyncHostApi.unavailable`), refreshed by every pull and push. */
  private offlineFolders: string[] = []
  private offlineLogged = new Set<string>()

  private async refreshOfflineFolders() {
    let folders: string[] = []
    try {
      folders = (await this.host?.unavailable?.()) ?? []
    } catch {
      // The host could not tell: keep the last answer rather than treating every folder as reachable.
      return
    }
    this.offlineFolders = folders.filter((folder) => typeof folder === 'string' && folder.length > 0)
    for (const folder of this.offlineFolders) {
      if (this.offlineLogged.has(folder)) continue
      this.offlineLogged.add(folder)
      this.log('warn', `Der verknüpfte Ordner „${folder}“ ist nicht erreichbar. Seine Notizen werden erst wieder abgeglichen, wenn er zurück ist; nichts darin gilt als gelöscht.`)
    }
    for (const folder of [...this.offlineLogged]) if (!this.offlineFolders.includes(folder)) this.offlineLogged.delete(folder)
  }

  private offlineFolderOf(path: string) {
    return this.offlineFolders.find((folder) => path === folder || path.startsWith(`${folder}/`)) ?? null
  }

  /**
   * True when the file no longer holds the bytes this cycle based its decision on. A download can take seconds; a save
   * (or an external tool) in that time must not be overwritten: the path is deferred and meets the next cycle's fresh snapshot.
   */
  private async changedSince(path: string, snapshot: Uint8Array) {
    if (!this.host) return false
    const now = await this.host.read(path).catch(() => null)
    if (!now) return true
    return !equalBytes(now, snapshot)
  }

  /** The file is listed here (the scan needs no read access), even if reading it fails. */
  private async presentHere(path: string) {
    return (await this.statOf(path)) !== null || (await this.exists(path))
  }

  /**
   * Leaves a file this device cannot read alone (retried next cycle, like a busy file). It is reported once:
   * a file that stays locked for hours would otherwise push every real message out of the log.
   */
  private unreadableHere(path: string): RemoteOutcome {
    if (!this.unreadableLogged.has(path)) {
      this.unreadableLogged.add(path)
      this.log('warn', `„${path}“ ist auf diesem Gerät vorhanden, lässt sich aber nicht lesen. Die Fassung vom Server wird nicht darübergeschrieben; der Abgleich versucht es später erneut.`)
    }
    return { result: 'deferred', path, unreadable: true }
  }

  private async statOf(path: string) {
    if (!this.host) return null
    if (!this.scanCache) this.scanCache = new Map((await this.host.scan()).map((entry) => [entry.path, entry]))
    return this.scanCache.get(path) ?? null
  }

  // ── Scan + push ─────────────────────────────────────────────────────────

  /** Local files that share a server id with another present file (same NFC path) and are not tracked: loser -> winner. */
  private twinLosers = new Map<string, string>()

  private findUnicodeTwins(entries: readonly SyncScanEntry[]) {
    const groups = new Map<string, string[]>()
    for (const entry of entries) {
      const key = this.serverPath(entry.path).normalize('NFC')
      const group = groups.get(key)
      if (group) group.push(entry.path)
      else groups.set(key, [entry.path])
    }
    const losers = new Map<string, string>()
    for (const group of groups.values()) {
      if (group.length < 2) continue
      group.sort()
      const winner = group.find((path) => this.state?.files[path]) ?? group[0]
      for (const path of group) if (path !== winner && !this.state?.files[path]) losers.set(path, winner)
    }
    if (this.state) {
      if (losers.size) this.state.beside = [...losers.keys()]
      else delete this.state.beside
    }
    return losers
  }

  /** The paths of a listing by their name on the server. One server file can have several names on this disk: `Plan~2.md` and `.fnw-Plan～2.md`, or two Unicode forms. */
  private byServerName(entries: readonly SyncScanEntry[]) {
    const names = new Map<string, string[]>()
    for (const { path } of entries) {
      const name = this.serverPath(path).normalize('NFC')
      const paths = names.get(name)
      if (paths) paths.push(path)
      else names.set(name, [path])
    }
    return names
  }

  /** Tracked paths that are missing while a file of the same name on the server is here and could not be read. Nothing is decided about them. */
  private unsettledSpellings = new Set<string>()

  /**
   * A tracked file is gone, and another file here has the same name on the server: only the spelling on this disk changed
   * (renamed away and back, renamed in the Explorer). The server has one file for both, so the old spelling is no deleted
   * file: the record goes to the one that is here. Returns the ones the user did not rename in the app.
   */
  private async followSpellings(scanned: readonly SyncScanEntry[]): Promise<Map<string, string>> {
    const moved = new Map<string, string>()
    this.unsettledSpellings.clear()
    if (!this.state) return moved
    const present = new Set(scanned.map((entry) => entry.path))
    let names: Map<string, string[]> | null = null
    for (const path of Object.keys(this.state.files)) {
      if (present.has(path) || path.startsWith(HISTORY_PREFIX) || this.offlineFolderOf(path)) continue
      names ??= this.byServerName(scanned)
      const here = names.get(this.serverPath(path).normalize('NFC'))
      if (!here) continue
      const marked = this.isPendingDelete(path)
      const to = await this.moveRecord(path, here)
      if (!to) this.unsettledSpellings.add(path)
      else if (!marked && this.state.files[to]) moved.set(path, to)
    }
    return moved
  }

  /** Moves the record of `path` to the file of the same server name among `here`. Null: they cannot be read now, nothing changed. */
  private async moveRecord(path: string, here: readonly string[]): Promise<string | null> {
    const { state } = this
    const base = state?.files[path]
    if (!state || !base) return null
    const forget = () => {
      delete state.files[path]
      if (state.ctimes) delete state.ctimes[path]
      if (state.replaced) state.replaced = state.replaced.filter((item) => item !== path)
      if (state.trimmed) state.trimmed = state.trimmed.filter((item) => item !== path)
    }
    const tracked = here.find((other) => other !== path && state.files[other]?.id === base.id)
    if (tracked) {
      // Two records of one server file: the one of the file that is here stays.
      if (state.files[tracked].revision < base.revision) this.needsReconcile = true
      forget()
      return tracked
    }
    let same: string | null = null
    let other: string | null = null
    for (const candidate of [...here].sort()) {
      if (candidate === path || state.files[candidate]) continue
      const local = await this.localSnapshot(candidate)
      if (!local) return null
      other ??= candidate
      const equal = (Boolean(base.sha256) && (local.sha256 === base.sha256 || local.rawSha256 === base.sha256)) || Boolean(base.contentSha256 && local.identity === base.contentSha256)
      if (!equal || isAnotherNote(noteDate(candidate, local.bytes) ?? null, base.dates ?? (base.created ? [base.created] : []))) continue
      same = candidate
      break
    }
    const to = same ?? other
    if (!to || this.state !== state || state.files[path] !== base || state.files[to]) return null
    const wasReplaced = Boolean(state.replaced?.includes(path))
    const wasTrimmed = Boolean(state.trimmed?.includes(path))
    const taken = Boolean(state.gone?.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)))
    forget()
    // It lay beside the synced file before, or nobody knows where it is from: it can be older than what the server has. Without
    // a record it is compared like a new file, and both versions stay.
    if (!same && (state.beside?.includes(to) || managedKindOfPath(path) !== null || (this.isPendingDelete(path) && !taken))) {
      this.dropBase(base.id)
      this.log('info', `„${to}“ hat auf den anderen Geräten denselben Namen wie „${path}“, aber einen anderen Inhalt. Beide Fassungen bleiben.`)
      return to
    }
    // Other content: an edit made since, or, where the user took the old note away in the app, another note of the name.
    state.files[to] = same ? base : { ...base, mtimeMs: 0 }
    if (wasReplaced || (!same && taken)) state.replaced = [...(state.replaced ?? []), to]
    if (wasTrimmed) state.trimmed = [...(state.trimmed ?? []), to]
    if (this.cleared.delete(path)) this.cleared.add(to)
    return to
  }

  /** The last look at the disk before a delete: the files by server name, and what is listed but could not be examined (`placeKey`). `names` is null when it failed. */
  private diskLook: { at: number; took: number; names: Map<string, string[]> | null; closed: readonly string[] } | null = null

  private placeKey(path: string) {
    const name = this.serverPath(path)
    return this.foldsCase() ? this.foldedPath(name) : name.normalize('NFC')
  }

  /** The files here with the server name of `path`, looked up now. Null: the look failed, or it could not examine this very place, so nobody knows. */
  private async filesOfServerName(path: string): Promise<readonly string[] | null> {
    const last = this.diskLook
    const place = this.placeKey(path)
    const covers = (other: string) => place === other || place.startsWith(`${other}/`)
    if (!last || Date.now() - last.at > Math.max(250, last.took * 10)) {
      let entries: readonly SyncScanEntry[] | null = null
      const started = Date.now()
      // Something that goes while it is looked at is a rename that is running, and Windows refuses a look at a file that is just going.
      for (let attempt = 0; attempt < 3 && (!entries || entries.some((entry) => entry.unexamined === 'gone' || (entry.unexamined && covers(this.placeKey(entry.path))))); attempt += 1) {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 100))
        entries = await this.host!.scan(undefined, true).catch(() => null)
      }
      this.diskLook = {
        at: Date.now(),
        took: Date.now() - started,
        names: entries && this.byServerName(entries.filter((entry) => !entry.unexamined)),
        closed: (entries ?? []).filter((entry) => entry.unexamined).map((entry) => this.placeKey(entry.path)),
      }
    }
    const { names, closed } = this.diskLook!
    if (closed.some(covers)) return null
    return names && (names.get(this.serverPath(path).normalize('NFC')) ?? [])
  }

  /**
   * The only way a file is deleted on the server. It is the file of all devices, so it stays while anything here still has
   * its name, whatever the spelling on this disk: the record then moves to that file (`kept`). `unknown`: the disk could not
   * be looked at, or not at this place; nothing is deleted, and the mark waits for the next cycle. `discarded`: the file at `path` is
   * still there and is removed right after this.
   */
  private async deleteOnServer(path: string, base: LocalBase, discarded = false): Promise<number | 'kept' | 'unknown'> {
    const here = await this.filesOfServerName(path)
    if (!here) {
      this.log('warn', `„${path}“ wird noch nicht auf dem Server gelöscht: Der Ordner konnte hier nicht vollständig gelesen werden.`)
      return 'unknown'
    }
    if (!discarded && here.includes(path)) {
      // Written since this push looked at the folder. The mark stays: the next push finds out whether it is another note.
      for (const mark of this.state!.pendingDeletes) if (path === mark || path.startsWith(`${mark}/`)) this.markedSinceScan.add(mark)
      return 'kept'
    }
    // A disk that lists every name in the other Unicode form (HFS+): the file to discard is that one, not a second file.
    const itself = discarded && !here.includes(path) && here.length === 1 && here[0].normalize('NFC') === path.normalize('NFC') && await this.exists(path)
    if (!itself && here.some((other) => other !== path)) return await this.moveRecord(path, here) ? 'kept' : 'unknown'
    // Two records of one server file, and neither file is here: it goes only if the user took both away.
    const others = Object.entries(this.state!.files).filter(([other, record]) => other !== path && record.id === base.id)
    if (others.some(([other]) => !this.isPendingDelete(other))) {
      delete this.state!.files[path]
      return 'kept'
    }
    const revision = await this.api.remove(this.session!, base.id, base.revision)
    for (const [other] of others) delete this.state!.files[other]
    return revision
  }

  /**
   * The drawing record of ink that was merged from two devices (firstInk.ts): the note's link names the other device's
   * record, which holds that device's strokes only. The note itself has them all, so a record that is not here (yet) is
   * left to the next save of the page: written now, it would clash with the one on its way.
   */
  private async writeMergedInkRecords(): Promise<boolean> {
    let written = false
    for (const [path, json] of [...this.mergedInkRecords]) {
      this.mergedInkRecords.delete(path)
      if (!this.state?.files[path] || !this.host) continue
      const current = await this.host.read(path).catch(() => null)
      if (!current) continue
      try {
        await this.writeGuarded(path, new TextEncoder().encode(json), Date.now(), { bytes: current })
        written = true
      } catch (error) {
        // Saved here since: that is the newer record.
        if (!(error instanceof SyncStale)) throw error
      }
    }
    return written
  }

  private async push(): Promise<{ uploads: number; deletes: number; conflicts: number; refused: number }> {
    if (!this.session || !this.host || !this.state || !this.keys) return { uploads: 0, deletes: 0, conflicts: 0, refused: 0 }
    this.setState({ progress: { phase: 'scan', done: 0, total: 0 } })
    await this.refreshOfflineFolders()
    this.markedSinceScan.clear()
    const scanStarted = Date.now()
    let scanned = await this.host.scan()
    this.scanMs = Date.now() - scanStarted
    const leftovers = await this.mergeLeftoverMetaCopies(new Set(scanned.filter((entry) => this.acceptsPath(entry.path)).map((entry) => entry.path)))
    if (leftovers.written.length || leftovers.removed.length) {
      scanned = await this.host.scan()
      this.options?.onApplied?.(leftovers)
    }
    if (await this.writeMergedInkRecords()) scanned = await this.host.scan()
    await this.refreshBlockedSidecars(scanned)
    const entries = scanned.filter((entry) => this.acceptsPath(entry.path))
    this.scanCache = new Map(entries.map((entry) => [entry.path, entry]))
    const present = new Set(entries.map((entry) => entry.path))
    this.publishConflicts(present)
    // Deletes the user asked for before this scan. One marked while the push runs waits for the next cycle.
    this.settleLeaving(present)
    const consideredDeletes = new Set(this.state.pendingDeletes)
    const changed: SyncScanEntry[] = []
    this.failures.clear()
    for (const [path, reason] of this.sidecarProblems) this.failures.set(path, reason)
    const ctimes = (this.state.ctimes ??= {})
    // The server's limit comes with the account details. They are only fetched when a file is bigger than the old
    // 100 MiB (so nothing changes for vaults without such files), and then at most once a minute.
    if (entries.some((entry) => entry.size > DEFAULT_MAX_FILE_BYTES) && (!this.snapshot.info || Date.now() - this.accountFetchedAt > 60_000)) await this.refreshAccount().catch(() => undefined)
    // Files that may not fit one request: the server's upload limits decide (at most once an hour).
    const limits = entries.some((entry) => entry.size > DEFAULT_UPLOAD_LIMITS.minChunkedBytes) ? await this.uploadLimits() : null
    const maxFileBytes = this.maxFileBytes(limits)
    const refusedSize = this.refusedUploadSize()
    // The server id hashes the NFC form of the path, so two local files whose names differ only in Unicode form
    // (NFC/NFD, e.g. from a macOS zip) share one id: the second would be refused on every cycle. The tracked one (else
    // the first in sort order) is synced; the other stays here, is listed as failed and is never changed.
    const respelled = await this.followSpellings(scanned)
    if (this.usesWindowsNames()) this.reserveWindowsNames(scanned)
    this.twinLosers = this.findUnicodeTwins(entries)
    if (respelled.size) {
      await this.respellArriving(respelled)
      this.options?.onExternalRenames?.(respelled)
    }
    for (const [loser, winner] of this.twinLosers) this.failures.set(loser, this.serverPath(loser) !== loser || this.serverPath(winner) !== winner ? `„${winner}“ hat auf den anderen Geräten denselben Namen und wird schon synchronisiert. Benenne eine der Dateien um.` : `Ein Name, der sich nur in der Schreibweise von Umlauten/Akzenten von „${winner}“ unterscheidet, wird schon synchronisiert. Benenne eine der Dateien um.`)
    if (this.state.gone) for (const entry of entries) await this.noteReplaced(entry.path, entry)
    for (const path of this.state.replaced ?? []) if (this.acceptsPath(path) && !present.has(path) && !this.offlineFolderOf(path)) this.forgetReplaced(path)
    for (const entry of entries) {
      if (this.twinLosers.has(entry.path)) continue
      if (entry.size > maxFileBytes) {
        this.failures.set(entry.path, `Größer als ${Math.round(maxFileBytes / 1024 / 1024)} MB, das Limit des Syncs.`)
        continue
      }
      if (refusedSize && entry.size + ENCRYPTION_OVERHEAD_BYTES >= refusedSize.bytes) {
        // Not changed and not lost: the file stays as it is here and waits until a smaller version or a retry.
        this.failures.set(entry.path, refusedSize.reason)
        continue
      }
      const base = this.state.files[entry.path]
      // An external tool can restore the modification time after it changed a file (cp -p, restore tools).
      // The status-change time still moves; the file is then read and compared by content.
      const touched = Boolean(base && entry.ctimeMs && ctimes[entry.path] && ctimes[entry.path] !== entry.ctimeMs)
      if (!base || base.size !== entry.size || base.mtimeMs !== entry.mtimeMs || !entry.mtimeMs || !base.sha256 || touched || this.isReplaced(entry.path)) {
        if (!base || !this.inkRecordWaits(entry.path)) changed.push(entry)
      } else {
        if (entry.ctimeMs) ctimes[entry.path] ??= entry.ctimeMs
        // Marked before this cycle and not different from the server: that edit went up already. (An archive may still
        // get its edits from the working copy.)
        if (this.editedWaiting.has(entry.path) && !isFanoteSyncPath(entry.path)) this.forgetEdited(entry.path)
      }
    }
    for (const path of Object.keys(ctimes)) if (!present.has(path)) delete ctimes[path]
    // A chunked upload of a file that is gone here (deleted, renamed, no longer synced) is dropped on the server.
    for (const path of Object.keys(this.state.uploads ?? {})) if (!present.has(path) || !this.acceptsPath(path)) await this.dropPendingUpload(path)
    // A file in a linked folder that is offline is not missing: it is neither restored (that would write a second
    // copy beside the drive) nor deleted.
    // Nor is the version history: the desktop never lists it, and it was downloaded again in every cycle.
    const missing = Object.keys(this.state.files).filter((path) => this.acceptsPath(path) && !path.startsWith(HISTORY_PREFIX) && !present.has(path) && !this.pathBusy(path) && !this.offlineFolderOf(path) && !this.unsettledSpellings.has(path))
    for (const folder of this.offlineFolders) this.failures.set(folder, 'Der verknüpfte Ordner ist nicht erreichbar. Änderungen darin werden abgeglichen, sobald er wieder da ist.')
    let deleted = missing.filter((path) => this.isPendingDelete(path))
    // On a case-folding disk the other spelling of a name that is present is not vanished: restoring it would
    // write that note over the one file both names share.
    const presentFolded = this.foldsCase() ? new Set([...present].map((path) => this.foldedPath(path))) : null
    let vanished = missing.filter((path) => !this.isPendingDelete(path) && !presentFolded?.has(this.foldedPath(path)))
    // The .fanote gate (docs/FANOTE_FORMAT.md 11.2): a legacy note that vanished next to its archive is neither put
    // back (a duplicate of the converted note) nor deleted without an explicit delete; archives and the deletes of
    // the legacy notes they replace wait until the account moved to the new format.
    const formatHeld = new Set(vanished.filter((path) => this.shadowedByArchive(path, present)))
    this.formatHeldVanished = new Set(formatHeld)
    const archiveWork = changed.some((entry) => isFanoteSyncPath(entry.path)) || deleted.some((path) => this.shadowedByArchive(path, present))
    if (archiveWork && !await this.archivesAllowed()) {
      for (const entry of changed) if (isFanoteSyncPath(entry.path)) formatHeld.add(entry.path)
      for (const path of deleted) if (this.shadowedByArchive(path, present)) formatHeld.add(path)
    }
    if (formatHeld.size) {
      vanished = vanished.filter((path) => !formatHeld.has(path))
      deleted = deleted.filter((path) => !formatHeld.has(path))
      for (let index = changed.length - 1; index >= 0; index -= 1) if (formatHeld.has(changed[index].path)) changed.splice(index, 1)
      for (const path of formatHeld) consideredDeletes.delete(path)
      if (this.snapshot.formatHeld !== formatHeld.size) this.log('info', formatHeld.size === 1 ? '1 Änderung im neuen Notizformat wartet, bis das Konto umgewandelt ist.' : `${formatHeld.size} Änderungen im neuen Notizformat warten, bis das Konto umgewandelt ist.`)
    }
    this.setState({ formatHeld: formatHeld.size })
    // A legacy note edited here after another device converted it (its tombstone arrived, its archive is here): the
    // edit stays on this device until the conversion merged it into the archive. Uploaded as it is, the old name would
    // come back on the server and on every device (the owner's "old file types reappear").
    if (this.keptOverTombstone.size) {
      for (const kept of [...this.keptOverTombstone]) {
        if (!present.has(kept)) { this.keptOverTombstone.delete(kept); continue }
        if (!replacedByArchive(kept, present)) { this.keptOverTombstone.delete(kept); continue }
        const index = changed.findIndex((entry) => entry.path === kept)
        if (index >= 0) changed.splice(index, 1)
      }
    }
    // A rename made outside the app (file manager, shell) looks like a vanished file plus a new one. When the new
    // file holds exactly the vanished file's bytes, it is the same note under a new name: the old path is deleted
    // on the server after the new one is uploaded, instead of being downloaded again beside it.
    const renames = await this.matchExternalRenames(vanished, changed)
    // A rename found by an earlier push that stopped (or crashed) after the new name was uploaded and before the old
    // one was deleted: the new name is tracked now, so it no longer looks new. Without this the old name was put back.
    for (const { from, to } of this.state.pendingRenames ?? []) {
      if (!renames.has(from) && vanished.includes(from) && present.has(to) && ![...renames.values()].includes(to)) renames.set(from, to)
    }
    // Recorded before anything is uploaded, so the two halves of each rename survive a stop between them.
    const sentBefore = new Set((this.state.pendingRenames ?? []).filter((item) => item.sent).map((item) => `${item.from}\n${item.to}`))
    this.state.pendingRenames = [...renames].map(([from, to]) => ({ from, to, ...(sentBefore.has(`${from}\n${to}`) ? { sent: true as const } : {}) }))
    if (renames.size) {
      await this.persistState()
      this.options?.onExternalRenames?.(renames)
    }
    const renameTargets = new Set(renames.values())
    // A rename, move or trash is running: its marks come at its end, and the next cycle looks again.
    if (this.leavingNow.size) vanished = []
    const unexplained = vanished.filter((path) => !renames.has(path))
    const review = unexplained.length && this.options?.reviewMissing ? await this.options.reviewMissing(unexplained, Object.keys(this.state.files).length) : null
    if (review) {
      const gone = new Set(review.delete)
      const back = new Set(review.restore)
      deleted = [...deleted, ...unexplained.filter((path) => gone.has(path))]
      vanished = vanished.filter((path) => renames.has(path) || (back.has(path) && !gone.has(path)))
    }
    for (const path of vanished) {
      if (renames.has(path)) continue
      this.checkStop()
      await this.restoreVanished(path)
    }
    this.setState({ pendingLocal: changed.length + deleted.length, progress: { phase: 'push', done: 0, total: changed.length + deleted.length } })

    let uploads = 0
    let deletes = 0
    let conflicts = 0
    /** Uploads the server refused (409) that were settled without a conflict copy. */
    let refused = 0
    let done = 0
    const total = changed.length + deleted.length
    // Live numbers while the uploads run: files done of total, the shrinking upload queue and the tracked files.
    const tick = () => {
      done += 1
      this.setState({
        progress: { phase: 'push', done, total },
        pendingLocal: Math.max(0, total - done),
        ...(done % 5 === 0 || done === total ? { trackedFiles: Object.keys(this.state?.files ?? {}).length } : {}),
      })
    }

    // New small files first, the newest of them in front: what was just added does not wait behind a big upload.
    const rank = (entry: SyncScanEntry) => (entry.size > SMALL_FILE_BYTES ? 2 : this.state?.files[entry.path] ? 1 : 0)
    const ranks = new Map(changed.map((entry) => [entry, rank(entry)]))
    changed.sort((left, right) => ranks.get(left)! - ranks.get(right)! || (ranks.get(left) === 0 ? right.mtimeMs - left.mtimeMs : 0))
    const bigBytes = changed.reduce((sum, entry) => sum + (entry.size > SMALL_FILE_BYTES ? entry.size : 0), 0)
    const send = async (entry: SyncScanEntry) => {
      try {
        this.checkStop()
        const outcome = await this.uploadPath(entry)
        if (outcome === 'uploaded' && renameTargets.has(entry.path) && this.state) {
          // The renamed note is on the server under its new name now. Saved at once: a stop before the old
          // name is deleted must not lose that proof (see the rename loop below).
          this.state.pendingRenames = (this.state.pendingRenames ?? []).map((item) => (item.to === entry.path ? { ...item, sent: true as const } : item))
          await this.persistState()
        }
        if (outcome === 'uploaded') uploads += 1
        if (outcome === 'conflict') conflicts += 1
        if (outcome === 'resolved') refused += 1
        if ((outcome === 'uploaded' || outcome === 'unchanged') && entry.ctimeMs) ctimes[entry.path] = entry.ctimeMs
      } catch (error) {
        // Sign-in, network and server-wide errors end the cycle. A refusal of this one file must not keep the
        // files after it from uploading: it is reported with its reason and the rest goes on.
        if (cycleWide(error)) throw error
        const reason = error instanceof Error && error.message ? error.message : 'Der Server hat die Datei abgelehnt.'
        this.failures.set(entry.path, reason)
        this.log('error', `„${entry.path}“ wurde nicht hochgeladen: ${reason}`)
      } finally {
        tick()
      }
    }
    // The two lists last: one that got its name back from another note needs that note on the server first (judgeMovedAside).
    const isList = (entry: SyncScanEntry) => managedKindOfPath(entry.path) !== null
    await this.besideTransfers(bigBytes, () => runLimited(changed.filter((entry) => !isList(entry)), PUSH_CONCURRENCY, send, { weight: (entry) => entry.size, budget: PUSH_BYTE_BUDGET }))
    for (const entry of changed) if (isList(entry)) await send(entry)
    // Renamed outside the app: the old name goes once the new one is on the server. If the upload did not
    // happen the old file is put back (nothing is deleted while its content is not safe under the new name).
    this.diskLook = null
    for (const [oldPath, newPath] of renames) {
      try {
        this.checkStop()
        const moved = this.state.files[newPath]
        const old = this.state.files[oldPath]
        // The same note under its new name: the bytes still match, or the new name held exactly these bytes when
        // the rename was found and was uploaded since (edited after that, it is still the same note). The delete
        // names the revision this device holds, so an edit of the old name elsewhere is kept, and the server
        // archives what it deletes. A rename that never matched by bytes (edited before it was renamed) cannot
        // be told from a new note: the old name comes back instead, a duplicate rather than a loss.
        const sent = (this.state.pendingRenames ?? []).some((item) => item.from === oldPath && item.to === newPath && item.sent)
        if (moved && old && (moved.id === old.id || moved.sha256 === old.sha256 || sent)) {
          const outcome = await this.deletePath(oldPath, true)
          // Nobody could look whether the old name is still here: the rename waits, or the next push would put the old name back.
          if (outcome === 'unknown') continue
          if (outcome === 'deleted') deletes += 1
        } else if (moved || !this.state.files[oldPath] || !this.failures.has(newPath)) {
          // Not (or no longer) the same content under the new name: the old name comes back, nothing is deleted.
          await this.restoreVanished(oldPath)
        } else {
          // The new name did not upload this time (it is listed as failed): keep the rename for the next push.
          continue
        }
        this.state.pendingRenames = (this.state.pendingRenames ?? []).filter((item) => item.from !== oldPath)
      } catch (error) {
        if (cycleWide(error)) throw error
        this.log('error', `„${oldPath}“ konnte nicht auf dem Server gelöscht werden: ${error instanceof Error ? error.message : 'unbekannt'}`)
      }
    }
    // A legacy note that a local archive replaced is deleted on the server only once that archive is there with the
    // bytes this device holds now (review 1, B-new): an archive the server or a proxy refused (413, 507, any failure),
    // or one still being written, would otherwise leave the other devices with neither form of the note.
    const scannedEntries = new Map(entries.map((entry) => [entry.path, entry]))
    const unconfirmed = (archive: string) => {
      const base = this.state?.files[archive]
      const now = scannedEntries.get(archive)
      return !base || !now || this.failures.has(archive) || base.size !== now.size || base.mtimeMs !== now.mtimeMs
    }
    const unconfirmedArchive = (path: string) => archivesReplacing(path, present).some(unconfirmed)
    const waiting = deleted.filter((path) => this.shadowedByArchive(path, present) && unconfirmedArchive(path))
    if (waiting.length) {
      for (const path of waiting) consideredDeletes.delete(path)
      deleted = deleted.filter((path) => !waiting.includes(path))
      this.setState({ formatHeld: formatHeld.size + waiting.length })
      this.log('info', waiting.length === 1 ? `„${waiting[0]}“ wird erst gelöscht, wenn die umgewandelte Notiz auf dem Server ist.` : `${waiting.length} alte Notizen werden erst gelöscht, wenn die umgewandelten Notizen auf dem Server sind.`)
    }
    const partsWaiting = await this.partsOfUnconfirmedArchives(deleted, scanned.filter((entry) => isFanoteSyncPath(entry.path)), (archive) => unconfirmed(archive.path))
    if (partsWaiting.size) {
      for (const path of partsWaiting) consideredDeletes.delete(path)
      deleted = deleted.filter((path) => !partsWaiting.has(path))
      this.log('info', partsWaiting.size === 1 ? '1 Bild oder Zusatzseite wird erst gelöscht, wenn die umgewandelte Notiz auf dem Server ist.' : `${partsWaiting.size} Bilder und Zusatzseiten werden erst gelöscht, wenn die umgewandelten Notizen auf dem Server sind.`)
    }
    for (const path of deleted) {
      try {
        this.checkStop()
        const outcome = await this.deletePath(path)
        if (outcome === 'deleted') deletes += 1
        if (outcome === 'conflict') conflicts += 1
      } catch (error) {
        if (cycleWide(error)) throw error
        this.log('error', `„${path}“ konnte nicht auf dem Server gelöscht werden: ${error instanceof Error ? error.message : 'unbekannt'}`)
      } finally {
        tick()
      }
    }
    await this.settlePendingDeletes(consideredDeletes)
    if (uploads || deletes) this.accountStale = true
    const looked = new Set(changed)
    await this.addMissingDates(entries.filter((entry) => !this.twinLosers.has(entry.path) && !looked.has(entry)))
    this.scanCache = null
    this.publishFailures()
    await this.persistState()
    return { uploads, deletes, conflicts, refused }
  }

  /** The pictures in archives that are not on the server yet, read once per version of the archive. */
  private archivePictures = new Map<string, { size: number; mtimeMs: number; ids: ReadonlySet<string> | null }>()

  /**
   * Of `deleted`, the pictures (`.fanotes/worksheets/`) and PDF side pages (`.fanotes/pdf-side/`) that went into an
   * archive the server does not have yet. Until it has, the other devices show the note from its old files and need
   * these too. Who owns what:
   * - side pages: the PDF note their path names, so the archives that replace it, as for the PDF itself;
   * - a picture: every unconfirmed archive that holds an entry of its id. It waits for all of them, as two notes can
   *   show one picture. A picture no such archive holds has no owner to wait for and is deleted;
   * - an unconfirmed archive that does not open may hold any picture, but nobody can tell: pictures wait for it until
   *   the file is a day old, then no longer.
   * An archive in a folder kept off the sync on this device is never confirmed: the other devices keep their old note.
   */
  private async partsOfUnconfirmedArchives(deleted: readonly string[], archives: readonly SyncScanEntry[], unconfirmed: (archive: SyncScanEntry) => boolean): Promise<ReadonlySet<string>> {
    const waiting = new Set<string>()
    const pictures = deleted.filter((path) => path.startsWith(WORKSHEET_PREFIX))
    const sidePages = deleted.filter((path) => path.startsWith(PDF_SIDE_PREFIX) && path.endsWith('.famd'))
    const open = pictures.length || sidePages.length ? archives.filter(unconfirmed) : []
    if (!open.length) {
      this.archivePictures.clear()
      return waiting
    }
    const names = new Set(open.map((entry) => entry.path))
    for (const path of sidePages) if (replacedByArchive(path.slice(PDF_SIDE_PREFIX.length, -'.famd'.length), names)) waiting.add(path)
    for (const path of [...this.archivePictures.keys()]) if (!names.has(path)) this.archivePictures.delete(path)
    if (!pictures.length) return waiting
    const held = new Set<string>()
    let any = false
    for (const entry of open) {
      this.checkStop()
      let known = this.archivePictures.get(entry.path)
      if (!known || known.size !== entry.size || known.mtimeMs !== entry.mtimeMs || !known.ids) {
        const bytes = await this.host!.read(entry.path).catch(() => null)
        known = { size: entry.size, mtimeMs: entry.mtimeMs, ids: bytes ? fanotePictureIds(bytes) : null }
        this.archivePictures.set(entry.path, known)
      }
      if (known.ids) for (const id of known.ids) held.add(id)
      else if ((this.options?.now?.() ?? Date.now()) - entry.mtimeMs < UNREADABLE_OWNER_MS) any = true
    }
    for (const path of pictures) if (any || held.has(pictureIdOf(path))) waiting.add(path)
    return waiting
  }

  /**
   * Pairs tracked files that vanished with new files that hold the same bytes (an external rename). Only an exact
   * content match counts (the canonical hash the manifest stores, same size), each new file is used once, and
   * a vanished file is paired only when exactly one new file matches it.
   */
  private async matchExternalRenames(vanished: string[], changed: SyncScanEntry[]): Promise<Map<string, string>> {
    const result = new Map<string, string>()
    if (!this.host || !this.state || !vanished.length) return result
    const fresh = changed.filter((entry) => !this.state!.files[entry.path] && !this.state!.pendingDeletes.includes(entry.path))
    if (!fresh.length) return result
    const hashes = new Map<string, string>()
    const hashOf = async (entry: SyncScanEntry) => {
      const known = hashes.get(entry.path)
      if (known !== undefined) return known
      const raw = await this.host!.read(entry.path).catch(() => null)
      const hash = raw ? canonicalHashOf(await judgeNote(entry.path, raw)) : ''
      hashes.set(entry.path, hash)
      return hash
    }
    const taken = new Set<string>()
    for (const oldPath of vanished) {
      const base = this.state.files[oldPath]
      if (!base?.sha256 || base.blank) continue
      const matches: SyncScanEntry[] = []
      for (const entry of fresh) {
        if (taken.has(entry.path) || entry.size !== base.size) continue
        if (await hashOf(entry) === base.sha256) matches.push(entry)
      }
      if (matches.length !== 1) continue
      taken.add(matches[0].path)
      result.set(oldPath, matches[0].path)
    }
    return result
  }

  /**
   * A newer server revision of this file is known but waits on the retry list (the note is open with unsaved work, or
   * the server copy cannot be used here yet). An upload from the old base can only be refused again, so it waits too:
   * the pull applies that revision once it can (merged, or the local file kept beside it), and the next push sends
   * what is left. Without this, every cycle sent the same upload and got the same 409.
   */
  private newerRemoteWaiting(id: string, baseRevision: number): 'held' | 'unusable' | null {
    const waiting = this.state?.skipped.filter((item) => item.id === id && item.revision > baseRevision) ?? []
    if (!waiting.length) return null
    return waiting.some((item) => item.held) ? 'held' : 'unusable'
  }

  /**
   * Not sent because a newer server revision has to be applied here first. When that revision waits for the note to
   * be closed this is quiet; when it cannot be used on this device (damaged, cannot be decrypted), the file is listed
   * as not uploaded with the reason, instead of staying out of sync without a word.
   */
  private holdUpload(path: string, why: 'held' | 'unusable'): 'held' {
    if (why === 'unusable') this.failures.set(path, 'Eine neuere Fassung auf dem Server lässt sich auf diesem Gerät nicht übernehmen. Die lokale Fassung wird erst nach ihr hochgeladen.')
    return 'held'
  }

  /**
   * `held`: not sent because a newer server revision waits to be applied here first. `resolved`: the server refused
   * the base, and its newer revision was applied without a conflict copy (adopted, merged or written).
   */
  private async uploadPath(entry: SyncScanEntry, depth = 0): Promise<'uploaded' | 'unchanged' | 'conflict' | 'skipped' | 'held' | 'resolved'> {
    if (!this.session || !this.host || !this.state || !this.keys) return 'skipped'
    // Checked before the file is read: a note that stays open for hours is not hashed on every cycle for nothing.
    const tracked = this.state.files[entry.path]
    const waitingEarly = tracked ? this.newerRemoteWaiting(tracked.id, tracked.revision) : null
    if (waitingEarly) return this.holdUpload(entry.path, waitingEarly)
    let readError = ''
    const raw = await this.host.read(entry.path).catch((error: unknown) => {
      readError = error instanceof Error ? error.message : ''
      return null
    })
    if (!raw) {
      this.failures.set(entry.path, `Die Datei konnte nicht gelesen werden${readError ? ` (${readError})` : ''}.`)
      return 'skipped'
    }
    const judged = await judgeNote(entry.path, raw)
    const { kind, rawSha256 } = judged
    const baseEarly = this.state.files[entry.path]
    if (kind === 'unreadable') {
      this.log('warn', `„${entry.path}“ konnte nicht gelesen werden und wird nicht hochgeladen.`)
      this.failures.set(entry.path, 'Die Notiz ist beschädigt oder unvollständig und wird nicht hochgeladen.')
      // Another note of the old name that is not whole yet waits: the old text is not put in its place.
      if (this.isReplaced(entry.path)) return 'skipped'
      if (baseEarly && !baseEarly.blank) return this.restoreUnreadable(entry, baseEarly, raw)
      return 'skipped'
    }
    if (isUnreadable(judged)) {
      this.failures.set(entry.path, 'Die Notiz ist beschädigt oder unvollständig und wird nicht hochgeladen.')
      // Another note of the old name that is not whole yet waits: the old text is not put in its place.
      if (this.isReplaced(entry.path)) return 'skipped'
      if (baseEarly && !baseEarly.blank) return this.restoreUnreadable(entry, baseEarly, raw)
      return 'skipped'
    }
    const identity = identityOf(judged)
    const base = this.state.files[entry.path]
    const judgedSha256 = canonicalHashOf(judged)
    // An archive that differs only in its preview still goes up (doc 6.3): the refreshed preview must reach the other devices, and it loses silently when a revision arrived meanwhile.
    // A `.fanote` that only changed in its statistics or timestamps (every open and close writes them) is the same note
    // on every device: nothing to send. Another preview alone still goes up (doc 6.3).
    const previewCrc = isFanoteSyncPath(entry.path) ? fanotePreviewCrc(raw) : null
    const [dates, here] = [await this.datesOf(entry.path, { rawSha256, identity, bytes: raw }, entry), noteDate(entry.path, raw)]
    // The same text with a date of its own is another note, from the same template: it goes up, so the other devices learn of it.
    const another = isAnotherNote(here ?? null, dates)
    const fanoteSameNote = Boolean(base) && isFanoteSyncPath(entry.path) && !this.isReplaced(entry.path) && !another && base!.contentSha256 === identity && (previewCrc === null || base!.previewCrc === previewCrc)
    if (base && ((!isFanoteSyncPath(entry.path) && base.contentSha256 === identity) || fanoteSameNote || base.sha256 === judgedSha256 || base.sha256 === rawSha256)) {
      // Touched but the same note (a statistics write, a new timestamp, or the
      // editor saved the same text): nothing to send.
      this.state.files[entry.path] = {
        ...base,
        sha256: base.sha256 || judgedSha256,
        contentSha256: identity,
        size: entry.size,
        mtimeMs: entry.mtimeMs,
        ...(previewCrc !== null ? { previewCrc } : {}),
        ...(dates.length ? noteDates(entry.path, raw, dates[0], another ? [] : dates) : {}),
        ...(kind === 'blank' ? { blank: true } : { blank: undefined }),
      }
      this.cleared.delete(entry.path)
      this.forgetReplaced(entry.path)
      this.forgetEdited(entry.path)
      return 'unchanged'
    }
    // The note that had this name was renamed, moved or trashed: this is another one, however short it is.
    // Also while it is still empty: a new note is, for its first seconds.
    const replaced = this.isReplaced(entry.path)
    const clearing = replaced || this.cleared.has(entry.path)
    const lostPdf = Boolean(base?.pdf) && isFanoteSyncPath(entry.path) && !fanoteHoldsPdf(raw)
    // Cut down by the user in the open editor (see `markEdited`). A lost original PDF is never an edit of the text.
    const trimmed = replaced || (kind === 'present' && Boolean(this.state.trimmed?.includes(entry.path)) && !lostPdf)
    let severeShrink = Boolean(base) && !base?.blank && (muchSmaller(raw.byteLength, base!.size) || lostPdf)
    // An archive that lost its preview only (a placeholder in its place, or none) is as much of a note as before.
    const previewGone = severeShrink && !lostPdf && !clearing && !trimmed && kind === 'present' && isFanoteSyncPath(entry.path) ? await this.judgePreviewLoss(base!, raw) : 'guard'
    if (previewGone !== 'guard') severeShrink = false
    // `joinLists` has measured this one already, as the server does.
    if (severeShrink && this.isNewList(entry.path) && this.joinedLists.get(entry.path) === rawSha256) severeShrink = false
    // The list that got its name back from a PDF (or another note) which is kept under a name of its own.
    let movedAside = (severeShrink || kind === 'blank') && base && !base.blank && !clearing && !trimmed && managedKindOfPath(entry.path) !== null && isFanoteSyncPath(entry.path) ? await this.judgeMovedAside(entry.path, base, raw) : 'guard'
    // Until the other note is on the server, or while the new list is still empty, this one waits.
    if (movedAside === 'waits' || (movedAside === 'kept' && kind === 'blank')) return 'held'
    if (movedAside !== 'guard') severeShrink = false
    const baseHoldsContent = Boolean(base) && !base?.blank && (base!.size > raw.byteLength + 64 || kind === 'blank' || severeShrink)
    // A scene or manifest that shrank a lot is checked against the server's version:
    // a cut the writer made (every paragraph still there, deleted ones as tombstones)
    // is uploaded; one that lost paragraphs is merged with the server's version first.
    const storyRole = storyRoleOf(entry.path)
    const storyShrinkable = kind === 'present' && (storyRole === 'scene' || storyRole === 'manifest')
    let storyClear = false
    if (storyRole === 'scene' && kind === 'present' && base && !base.blank && !clearing && !(severeShrink && baseHoldsContent)) {
      // Every scene upload keeps every paragraph of the server's version (deleted ones as
      // tombstones). A file that lost paragraphs without a trace is merged back first.
      const verdict = await this.judgeStoryShrink(entry, base, raw)
      if (verdict.kind === 'merge') return this.rewriteStory(entry, verdict.bytes, depth, raw)
    }
    if (severeShrink && baseHoldsContent && !clearing && storyShrinkable && base) {
      const verdict = await this.judgeStoryShrink(entry, base, raw)
      if (verdict.kind === 'merge') return this.rewriteStory(entry, verdict.bytes, depth, raw)
      if (verdict.kind === 'guard') return this.restoreInstead(entry, base, raw)
      // 'cut' uploads with the clear flag; 'stale' (a newer version exists) is refused as stale and merged below.
      storyClear = verdict.kind === 'cut'
    } else if ((kind === 'blank' || severeShrink) && baseHoldsContent && !clearing && !trimmed) {
      this.log('warn', kind === 'blank'
        ? `„${entry.path}“ ist leer und wird nicht über die vorhandene Fassung hochgeladen.`
        : `„${entry.path}“ ist viel kürzer als die vorhandene Fassung und wird nicht darüber hochgeladen.`)
      return this.restoreInstead(entry, base!, raw, 'blank', false, depth)
    }
    const id = base?.id ?? await fileIdFor(this.keys, this.serverPath(entry.path))
    const waiting = this.newerRemoteWaiting(id, base?.revision ?? 0)
    if (waiting) return this.holdUpload(entry.path, waiting)
    // The same bytes from the same base were refused (409) before and nothing settled it: sending them again can only
    // be refused again. They wait until the file changes here or a pull moves the base, and the file is listed with
    // the reason instead of being sent on every cycle.
    const { bytes, sha256 } = await canonicalNote(entry.path, raw, judged)
    // Converted twice, this file has a date of its own (see `datesOf`). The server keeps the one the other devices know: with a
    // new date they would take the edit for another note. The file here stays as it is.
    let sent = { bytes, sha256 }
    if (!another && !this.isReplaced(entry.path) && madeAtAnotherTime(here, dates[0])) {
      const dated = await runNoteWork('withDate', { archive: raw, created: dates[0], maxBytes: this.maxFileBytes() })
      if (dated) sent = { bytes: dated, sha256: await sha256Hex(dated) }
    }
    const refusalKey = `${id}:${base?.revision ?? 0}:${sent.sha256}`
    const refusals = this.uploadRefusals.get(entry.path)
    if (refusals && refusals.key === refusalKey && refusals.count >= MAX_UPLOAD_REFUSALS) {
      this.failures.set(entry.path, refusals.reason ?? UPLOAD_REFUSED_MESSAGE)
      return 'held'
    }
    const meta = await encryptMeta(this.keys, id, { path: this.serverPath(entry.path), mtimeMs: entry.mtimeMs, size: sent.bytes.byteLength, sha256: sent.sha256 })
    let baseRevision = base?.revision ?? 0
    let freed = false
    const blob = await this.encryptForUpload(entry.path, id, baseRevision, sent.bytes, sent.sha256)
    const blobSha256 = await sha256Hex(blob)
    const synced: Omit<LocalBase, 'revision'> = {
      id,
      sha256: sent.sha256,
      size: entry.size,
      mtimeMs: entry.mtimeMs,
      contentSha256: identity,
      ...(kind === 'blank' ? { blank: true } : {}),
      ...fanoteFacts(entry.path, raw),
      ...noteDates(entry.path, raw, noteDate(entry.path, sent.bytes), another || replaced ? [] : dates),
    }
    await this.rememberSent({ blob: blobSha256, from: base?.revision ?? 0, record: synced })
    // A 409 is resolved here from the entry the server sends back. Waiting for
    // the next pull is not enough: that entry can be older than the pull cursor
    // (a tombstone from weeks ago, a change that was skipped), and then the same
    // upload would be refused on every cycle and the note would never sync.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const revision = await this.sendBlob(entry.path, id, baseRevision, meta, blobSha256, blob, { blank: kind === 'blank', clear: freed || (clearing && kind === 'blank') || storyClear || trimmed || previewGone === 'lost' || movedAside === 'kept' }, sent.sha256, { size: entry.size, mtimeMs: entry.mtimeMs })
        if (isInkNote(entry.path)) this.inkBytes += blob.byteLength
        if (isInkRecord(entry.path)) this.inkRecords.set(entry.path, { at: Date.now(), bytes: blob.byteLength })
        this.cleared.delete(entry.path)
        this.forgetReplaced(entry.path)
        this.forgetEdited(entry.path)
        this.uploadRefusals.delete(entry.path)
        this.rememberStoryBase(entry.path, revision, sent.bytes)
        this.keepBase(entry.path, id, revision, sent.sha256, { blob, archive: sent.bytes })
        this.state.files[entry.path] = { ...synced, revision }
        return 'uploaded'
      } catch (error) {
        if (error instanceof UploadSuperseded) {
          // Not lost: the new version is on disk and goes up in the next cycle.
          this.log('info', error.message)
          return 'skipped'
        }
        if (!(error instanceof SyncApiError && error.conflict)) {
          if (error instanceof SyncApiError && error.tooLarge) {
            // Too large for the server or for the proxy in front of it. The local file is kept as it is, and files
            // of this size wait (see refusedUploadSize) instead of being sent again on every cycle.
            const reason = this.noteTooLarge(blob.byteLength, error)
            this.log('error', `„${entry.path}“ wurde nicht hochgeladen: ${reason}`)
            this.failures.set(entry.path, reason)
            return 'skipped'
          }
          if (error instanceof SyncApiError && error.serverFull) {
            // The server's disk is short, not the account: the note is safe here and goes up in a later cycle.
            this.log('warn', `„${entry.path}“ wurde nicht hochgeladen, der Server ist voll: ${error.message}`)
            this.failures.set(entry.path, SERVER_FULL_MESSAGE)
            return 'skipped'
          }
          if (error instanceof SyncApiError && error.status === 507) {
            this.log('error', `„${entry.path}“ passt nicht mehr in den Speicher des Kontos: ${error.message}`)
            this.failures.set(entry.path, `Der Speicher des Kontos ist voll: ${error.message}`)
            return 'skipped'
          }
          throw error
        }
        // A chunked upload's own refusals (offset, incomplete, chunk hash) are resumed, not settled: they do not count.
        if (attempt === 0 && error.reason !== 'offset' && error.reason !== 'incomplete' && error.reason !== 'chunk-hash') {
          const earlier = this.uploadRefusals.get(entry.path)
          const count = earlier?.key === refusalKey ? earlier.count + 1 : 1
          this.uploadRefusals.set(entry.path, { key: refusalKey, count })
          if (count >= MAX_UPLOAD_REFUSALS) this.log('warn', `„${entry.path}“: ${UPLOAD_REFUSED_MESSAGE}`)
        }
        const current = error.entry && error.entry.id === id ? error.entry : null
        // Deleted by this device, because the user renamed, moved or trashed the note: this is a new one, however short.
        if (current?.deleted && attempt === 0 && !base && this.state.freed?.[freedName(entry.path)] === current.revision) {
          freed = true
          baseRevision = current.revision
          continue
        }
        // The server refused the body itself as empty or collapsed (it says so with reason 'guard'; older servers send
        // no reason and the base was current). Sending it again cannot help: keep this file beside the note and put
        // the server copy back. A 'stale' refusal with an unadvanced entry is not this: it takes the conflict path below.
        if (error.guarded || (error.reason === null && current && !current.deleted && current.revision === baseRevision)) {
          if (storyShrinkable && base && !storyClear && attempt === 0) {
            // The server's guard counts encrypted bytes; check the story file the same way as above.
            const verdict = await this.judgeStoryShrink(entry, { ...base, revision: current?.revision ?? base.revision }, raw)
            if (verdict.kind === 'merge') return this.rewriteStory(entry, verdict.bytes, depth, raw)
            if (verdict.kind === 'cut') {
              storyClear = true
              continue
            }
          }
          if (base) return this.restoreInstead(entry, { ...base, revision: current?.revision ?? base.revision }, raw, 'guard', false, depth)
          // A new file here under the name of a note deleted on the server: the server keeps refusing a much shorter
          // note in place of the deleted one. It is not recorded as synced (it exists only here: a note another device
          // puts under this name later must meet it as a local change and become a conflict copy, never replace it).
          // It stays listed as not synced, and the same bytes are not sent again until they change.
          // The other note's move was sent before the list was there: the name is a deleted one, and that note is on the server.
          if (current?.deleted && attempt === 0 && kind === 'present' && movedAside === 'guard' && await this.isListAfterMove(entry.path, raw)) {
            movedAside = 'kept'
            baseRevision = current.revision
            continue
          }
          if (current?.deleted) {
            this.uploadRefusals.set(entry.path, { key: refusalKey, count: MAX_UPLOAD_REFUSALS, reason: TOMBSTONE_REFUSED_MESSAGE })
            this.failures.set(entry.path, TOMBSTONE_REFUSED_MESSAGE)
            this.log('warn', `„${entry.path}“ wurde auf einem anderen Gerät gelöscht und ist hier stark gekürzt. Die Datei bleibt nur auf diesem Gerät.`)
            return 'skipped'
          }
          return 'skipped'
        }
        if (current?.deleted) {
          if (kind === 'blank') {
            // Nothing to put back over the tombstone. Track the blank file so it is not sent again.
            this.state.files[entry.path] = { id, revision: current.revision, sha256: sent.sha256, size: entry.size, mtimeMs: entry.mtimeMs, contentSha256: identity, blank: true }
            return 'skipped'
          }
          if (attempt === 0) {
            // Deleted elsewhere, or by an older build of this app, while the file is
            // still here. A tombstone holds no content, so this copy goes back on top.
            this.log('info', `„${entry.path}“ war im Sync gelöscht, liegt hier aber noch vor – die lokale Fassung wird wieder hochgeladen.`)
            baseRevision = current.revision
            continue
          }
          return 'conflict'
        }
        if (current) {
          // A newer revision exists. Apply it now: a change on both sides is merged when that is provably lossless,
          // otherwise the local file becomes a conflict copy. Either way this 409 is settled here, once.
          if (!current.deleted && base && current.revision < baseRevision) {
            // The server is behind what this device recorded (a server restored from a backup, a reset account). The
            // recorded base does not exist there, so the file is compared with the server copy as if it were new.
            delete this.state.files[entry.path]
            this.dropBase(id)
            this.needsReconcile = true
          }
          const idIndex = new Map(Object.entries(this.state.files).map(([filePath, known]) => [known.id, filePath]))
          try {
            const applied = await this.applyRemote(current, idIndex)
            if ((applied.result === 'written' || applied.result === 'conflict') && applied.path) this.options?.onApplied?.({ written: [applied.path], removed: [] })
            if (applied.result === 'deferred' || applied.result === 'skipped') {
              // Not settled now: the note is open with unsaved work here, or the server copy cannot be used yet. The
              // revision waits on the retry list for the pull, and this file is not sent again until it is applied.
              this.rememberSkip(current, applied.result === 'deferred')
              return this.holdUpload(entry.path, applied.result === 'deferred' ? 'held' : 'unusable')
            }
            this.forgetSkip(current.id)
            if ((applied.result === 'written' || (applied.result === 'noop' && applied.merged)) && applied.path === entry.path && (storyRole || applied.merged) && depth === 0) {
              // Merged with the newer version (a story file, or both sides' edits of a note): upload the merge in this cycle.
              const fresh = (await this.host.scan()).find((item) => item.path === entry.path)
              if (fresh) {
                const again = await this.uploadPath(fresh, depth + 1)
                return again === 'uploaded' ? 'uploaded' : again === 'held' || again === 'resolved' || again === 'unchanged' ? 'resolved' : 'conflict'
              }
            }
            return applied.result === 'conflict' ? 'conflict' : 'resolved'
          } catch (applyError) {
            if (cycleWide(applyError)) throw applyError
            this.log('warn', `„${entry.path}“ konnte nicht abgeglichen werden und wird später erneut versucht (${applyError instanceof Error ? applyError.message : 'unbekannt'}).`)
            // The entry stays on the retry list, and the upload waits for it; the file is listed as not uploaded.
            this.rememberSkip(current)
            return this.holdUpload(entry.path, 'unusable')
          }
        }
        if (kind === 'blank' && base) return this.restoreInstead(entry, base, raw, 'blank', false, depth)
        return 'conflict'
      }
    }
    return 'conflict'
  }

  /**
   * Whether a much smaller `.fanote` lost only its preview, by the server's version: 'lost' uploads with the clear flag,
   * 'stale' (a newer version exists) without it, is refused as stale and merged, 'guard' is the size guard as ever.
   */
  private async judgePreviewLoss(base: LocalBase, raw: Uint8Array): Promise<'lost' | 'stale' | 'guard'> {
    if (!this.session || !this.keys) return 'guard'
    const download = await this.api.download(this.session, base.id)
    if ('deleted' in download || download.revision !== base.revision) return 'stale'
    if (await sha256Hex(download.blob) !== download.sha256) return 'guard'
    return lostOnlyItsPreview(raw, await decryptBytes(this.keys, base.id, download.blob)) ? 'lost' : 'guard'
  }

  /**
   * `path` is the task list or the calendar here, and the server's version under this name is a note of another kind
   * (docs/MANAGED_NOTES_MERGE.md, "The two names"). 'kept': that very note is on the server under another name, so the list may
   * replace it here, with the clear flag. 'waits': it is here under its new name and not on the server yet. 'stale': as in
   * `judgePreviewLoss`. 'guard': any other case, the size guard as ever.
   */
  private async judgeMovedAside(path: string, base: LocalBase, raw: Uint8Array): Promise<'kept' | 'waits' | 'stale' | 'guard'> {
    if (!this.session || !this.keys || !this.host || !this.state || fanoteKindOf(raw) !== 'markdown') return 'guard'
    const download = await this.api.download(this.session, base.id)
    if ('deleted' in download || download.revision !== base.revision) return 'stale'
    if (await sha256Hex(download.blob) !== download.sha256) return 'guard'
    const before = await decryptBytes(this.keys, base.id, download.blob)
    const kind = fanoteKindOf(before)
    if (!kind || kind === 'markdown') return 'guard'
    const stem = path.slice(0, -'.fanote'.length)
    let waits = false
    for (const other of this.scanCache?.keys() ?? []) {
      if (other === path || !isFanoteSyncPath(other)) continue
      const synced = this.state.files[other]
      if (!other.startsWith(`${stem} (`) && !(synced?.contentSha256 && synced.contentSha256 === base.contentSha256)) continue
      const bytes = await this.host.read(other).catch(() => null)
      if (!bytes || !isNoteKept(bytes, before)) continue
      if (synced && !this.failures.has(other)) return 'kept'
      waits = true
    }
    return waits ? 'waits' : 'guard'
  }

  /** `path` is a list, and a note of another kind that can have made room for it (`Kalender (PDF).fanote`, older than the list) is on the server. */
  private async isListAfterMove(path: string, raw: Uint8Array): Promise<boolean> {
    if (managedKindOfPath(path) === null || !isFanoteSyncPath(path) || fanoteKindOf(raw) !== 'markdown') return false
    const prefix = `${path.slice(0, -'.fanote'.length)} (`
    for (const other of this.scanCache?.keys() ?? []) {
      if (!other.startsWith(prefix) || !isFanoteSyncPath(other) || !this.state?.files[other] || this.failures.has(other)) continue
      const bytes = await this.host?.read(other).catch(() => null)
      if (bytes && isOlderOtherKind(bytes, raw)) return true
    }
    return false
  }

  /** What the server's version says about a much smaller story file (see `judgeStoryShrink`). */
  private async judgeStoryShrink(entry: SyncScanEntry, base: LocalBase, raw: Uint8Array): Promise<{ kind: 'cut' } | { kind: 'merge'; bytes: Uint8Array } | { kind: 'guard' } | { kind: 'stale' }> {
    if (!this.session || !this.keys) return { kind: 'guard' }
    const cached = this.storyBases.get(entry.path)
    if (cached && cached.revision === base.revision) {
      const verdict = judgeStoryShrink(entry.path, raw, cached.bytes)
      if (verdict.kind === 'merge') this.log('warn', `„${entry.path}“ fehlten Absätze der Fassung auf dem Server; sie wurden wieder eingefügt.`)
      return verdict
    }
    const download = await this.api.download(this.session, base.id)
    if ('deleted' in download) return { kind: 'stale' }
    if (download.revision !== base.revision) return { kind: 'stale' }
    if (await sha256Hex(download.blob) !== download.sha256) return { kind: 'guard' }
    const plain = await decryptBytes(this.keys, base.id, download.blob)
    this.rememberStoryBase(entry.path, download.revision, plain)
    const verdict = judgeStoryShrink(entry.path, raw, plain)
    if (verdict.kind === 'cut') this.log('info', `„${entry.path}“ wurde stark gekürzt; alle Absätze sind als gelöscht vermerkt, die Kürzung wird hochgeladen.`)
    if (verdict.kind === 'merge') this.log('warn', `„${entry.path}“ fehlten Absätze der Fassung auf dem Server; sie wurden wieder eingefügt.`)
    return verdict
  }

  /** Writes a merged story file here and uploads it (once per push). The editor still holding the file waits for the next cycle. */
  private async rewriteStory(entry: SyncScanEntry, bytes: Uint8Array, depth: number, raw: Uint8Array): Promise<'uploaded' | 'conflict' | 'skipped' | 'unchanged' | 'held' | 'resolved'> {
    if (!this.host || this.pathBusy(entry.path)) return 'skipped'
    // The merge was made from `raw`. A save since then (the verdict may have waited on a download) must not be overwritten.
    if (await this.changedSince(entry.path, raw)) return 'skipped'
    const stat = await this.host.write(entry.path, bytes, Date.now())
    this.options?.onApplied?.({ written: [entry.path], removed: [] })
    if (depth > 0) return 'conflict'
    return this.uploadPath(stat, depth + 1)
  }

  /**
   * Deleted on the other devices: there is nothing to put back, and the server keeps refusing a much shorter note on
   * top of the deleted one (its content stays in the server's history). The file stays here as it is, but it is not
   * recorded as synced: it exists only on this device, so a note another device puts under this name later meets it as
   * a local change and leaves it as a conflict copy. Until then it is listed as not synced on every cycle, and the same
   * bytes are not sent again until they change (before, every cycle sent it or downloaded the tombstone again).
   */
  private async keepBesideTombstone(entry: SyncScanEntry, id: string, revision: number, localBytes: Uint8Array, corrupt = false): Promise<'skipped'> {
    if (!this.state) return 'skipped'
    const sha256 = await this.refusalHash(entry.path, localBytes)
    const message = corrupt ? TOMBSTONE_CORRUPT_MESSAGE : TOMBSTONE_REFUSED_MESSAGE
    // No hash of these bytes: the push and the pull take the file for changed here. The deleted note is no common
    // ancestor of anything that comes later under this name, so its merge base goes too.
    this.state.files[entry.path] = { id, revision, sha256: '', size: entry.size, mtimeMs: entry.mtimeMs }
    this.dropBase(id)
    this.uploadRefusals.set(entry.path, { key: `${id}:${revision}:${sha256}`, count: MAX_UPLOAD_REFUSALS, reason: message })
    this.failures.set(entry.path, message)
    this.log('warn', corrupt
      ? `„${entry.path}“ wurde auf einem anderen Gerät gelöscht und ist hier beschädigt oder unvollständig. Die Datei bleibt nur auf diesem Gerät.`
      : `„${entry.path}“ wurde auf einem anderen Gerät gelöscht und ist hier stark gekürzt. Die Datei bleibt nur auf diesem Gerät.`)
    return 'skipped'
  }

  /** The hash the refusal hold names a local file by; a file that cannot be made canonical (corrupt) is hashed as it is. */
  private async refusalHash(path: string, bytes: Uint8Array) {
    const judged = await judgeNote(path, bytes)
    return judged.canonicalError ? judged.rawSha256 : judged.sha256
  }

  /**
   * A tracked note that cannot be read here. The server copy is written back beside it, unless the note was deleted on
   * another device: that is reported once and the same bytes are not looked up again (no download per cycle).
   */
  private async restoreUnreadable(entry: SyncScanEntry, base: LocalBase, raw: Uint8Array): ReturnType<SyncEngine['restoreInstead']> {
    const sha256 = await this.refusalHash(entry.path, raw)
    const refusals = this.uploadRefusals.get(entry.path)
    if (refusals && refusals.key === `${base.id}:${base.revision}:${sha256}` && refusals.count >= MAX_UPLOAD_REFUSALS) {
      this.failures.set(entry.path, refusals.reason ?? TOMBSTONE_CORRUPT_MESSAGE)
      return 'held'
    }
    return this.restoreInstead(entry, base, raw, 'blank', true)
  }

  /** The blank (or, after a guard rejection, collapsed) local file is kept beside the note. The server copy is written back. */
  private async restoreInstead(entry: SyncScanEntry, base: LocalBase, localBytes: Uint8Array, why: 'blank' | 'guard' = 'blank', corrupt = false, depth = 0): Promise<'uploaded' | 'unchanged' | 'conflict' | 'skipped' | 'held' | 'resolved'> {
    if (!this.session || !this.host || !this.state || !this.keys) return 'skipped'
    // The editor still holds this note. Writing under it would be saved over again; try once it is quiet.
    if (this.pathBusy(entry.path)) return 'skipped'
    const download = await this.api.download(this.session, base.id)
    if ('deleted' in download) return this.keepBesideTombstone(entry, base.id, download.revision, localBytes, corrupt)
    if (await sha256Hex(download.blob) !== download.sha256) return 'skipped'
    const plain = await decryptBytes(this.keys, base.id, download.blob)
    const judgedPlain = await judgeNote(entry.path, plain)
    const judgedLocal = await judgeNote(entry.path, localBytes)
    if (judgedPlain.kind !== 'present') {
      // The server copy is blank too. A blank local file has nothing to lose and is tracked as it is, so it is not sent
      // again. A local file that still holds text must not be recorded as synced (the next cycle would call it
      // unchanged and a later remote change would overwrite it): the base becomes the server's blank revision, so
      // the next cycle sends this file over it (no content to protect there) instead of restoring again.
      if (judgedLocal.kind === 'present') {
        this.state.files[entry.path] = { id: base.id, revision: download.revision, sha256: judgedPlain.rawSha256, size: plain.byteLength, mtimeMs: 0, blank: true }
        return 'skipped'
      }
      const localIdentity = isUnreadable(judgedLocal) ? '' : identityOf(judgedLocal)
      this.state.files[entry.path] = {
        ...base,
        size: entry.size,
        mtimeMs: entry.mtimeMs,
        blank: true,
        ...(localIdentity ? { contentSha256: localIdentity } : {}),
      }
      return 'skipped'
    }
    // The download took a while: a save (or an editor) since `localBytes` was read is newer than the copy about to
    // be made. The note is left alone and meets the next cycle's fresh look.
    if (this.pathBusy(entry.path) || await this.changedSince(entry.path, localBytes)) return 'skipped'
    // Only a list written anew. Any other very short list may be the user's own large deletion: the copy is its only trace.
    // The server refused the joined list itself: joining again would only end the same way.
    const refused = why === 'guard' && this.joinedLists.get(entry.path) === await sha256Hex(localBytes)
    const joined = this.isNewList(entry.path) && !refused ? await this.joinLists(entry.path, localBytes, plain) : null
    if (joined) return this.restoreListWith(entry, base.id, download, localBytes, plain, joined, depth)
    const at = new Date(this.options?.now?.() ?? Date.now())
    // Of a file with nothing but zeros in it there is nothing to keep.
    const copyPath = isOnlyZeros(localBytes) ? null : await this.writeConflictCopy(entry.path, localBytes, at, at.getTime())
    let stat: SyncScanEntry
    try {
      stat = await this.writeGuarded(entry.path, plain, at.getTime(), { bytes: localBytes })
    } catch (error) {
      // A save landed between the check and the write: the copy holds outdated bytes and the next cycle makes a fresh one.
      if (error instanceof SyncStale) {
        if (copyPath) await this.host.remove(copyPath).catch(() => undefined)
        return 'skipped'
      }
      throw error
    }
    if (this.isNewList(entry.path)) this.forgetReplaced(entry.path)
    if (copyPath) {
      const conflict = { path: entry.path, copyPath, at: at.toISOString() }
      this.state.conflicts = [...this.state.conflicts, conflict].slice(-50)
      this.log('warn', why === 'guard'
        ? `Der Sync-Server hat die stark gekürzte Fassung von „${entry.path}“ nicht übernommen. Die lokale Kopie liegt unter „${copyPath}“.`
        : judgedLocal.kind === 'blank'
          ? `Leere Fassung von „${entry.path}“ wurde nicht hochgeladen. Die lokale Kopie liegt unter „${copyPath}“.`
          : isZeroedFile(entry.path, localBytes)
            ? `Beschädigte Fassung von „${entry.path}“ wurde nicht hochgeladen. Was davon übrig ist, liegt unter „${copyPath}“.`
            : `Stark gekürzte Fassung von „${entry.path}“ wurde nicht hochgeladen. Die lokale Kopie liegt unter „${copyPath}“.`)
      this.options?.onConflict?.(conflict)
    } else this.log('warn', `„${entry.path}“ bestand hier nur noch aus Nullen, wie nach einem Stromausfall. Die Fassung vom Server ist wieder da.`)
    const lost = corrupt ? 'corrupt' : why === 'blank' && judgedLocal.kind === 'blank' ? 'blank' : 'shrunk'
    this.diagnoseConflict(entry.path, { type: lost, reason: `upload-${lost}`, outcome: copyPath ? 'copy' : 'restored', base: 'present' }, { base, bytes: plain.byteLength, ...(copyPath ? { copyPath } : {}) })
    this.options?.onApplied?.({ written: copyPath ? [entry.path, copyPath] : [entry.path], removed: [] })
    const plainIdentity = isUnreadable(judgedPlain) ? '' : identityOf(judgedPlain)
    const { blank: _ignored, ...kept } = base
    this.state.files[entry.path] = {
      ...kept,
      sha256: base.sha256 || judgedPlain.rawSha256,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ...(plainIdentity ? { contentSha256: plainIdentity } : {}),
      ...noteDates(entry.path, plain),
    }
    return copyPath ? 'conflict' : 'resolved'
  }

  /**
   * The server's task list or calendar (`server`) with the entries of `local`, a much shorter one of the same name: the app
   * writes a new list after the old one was trashed or renamed. Without a common version, so an entry `local` lacks is not
   * deleted. `server` itself when it holds everything. Null when it is not certain (a damaged list,
   * another note, a task that differs with no later change, still much shorter): then `local` becomes a conflict copy as for any note.
   */
  private async joinLists(path: string, local: Uint8Array, server: Uint8Array): Promise<Uint8Array | null> {
    const { result } = await runNoteWork('joinNewList', { path, local, remote: server, generator: this.fanoteGenerator(), now: this.options?.now?.() ?? Date.now(), maxBytes: this.maxFileBytes() })
    if (result?.kind !== 'merged') return result ? server : null
    // As the server measures it: encrypted.
    return muchSmaller(result.bytes.byteLength + ENCRYPTION_OVERHEAD_BYTES, server.byteLength + ENCRYPTION_OVERHEAD_BYTES) || (await judgeNote(path, result.bytes)).kind !== 'present' ? null : result.bytes
  }

  /** SHA-256 of the lists `restoreListWith` joined and that are not on the server yet. */
  private readonly joinedLists = new Map<string, string>()

  /** Writes `joined` (see `joinLists`) over the short list here; entries the server lacks are uploaded in this cycle. */
  private async restoreListWith(entry: SyncScanEntry, id: string, { revision, blob }: { revision: number; blob: Uint8Array }, localBytes: Uint8Array, server: Uint8Array, joined: Uint8Array, depth: number) {
    const { path } = entry
    const judged = await judgeNote(path, server)
    if (this.pathBusy(path) || !this.state) return 'skipped' as const
    let stat: SyncScanEntry
    try {
      stat = await this.writeGuarded(path, joined, this.options?.now?.() ?? Date.now(), { bytes: localBytes })
    } catch (error) {
      // A save landed since: the next cycle takes a fresh look.
      if (error instanceof SyncStale) return 'skipped' as const
      throw error
    }
    const more = joined !== server
    if (more) this.joinedLists.set(path, await sha256Hex(joined))
    else this.forgetReplaced(path)
    const [sha256, identity] = [canonicalHashOf(judged), isUnreadable(judged) ? '' : identityOf(judged)]
    // With entries of its own: the server's size and no mtime, so the push sees the list as changed.
    this.state.files[path] = { id, revision, sha256, size: more ? server.byteLength : stat.size, mtimeMs: more ? 0 : stat.mtimeMs, ...(identity ? { contentSha256: identity } : {}), ...fanoteFacts(path, server) }
    this.keepBase(path, id, revision, sha256, { blob, ...(isFanoteSyncPath(path) ? { archive: server } : {}) })
    this.log('info', more
      ? `Die Einträge der neuen Liste „${path}“ wurden in die Liste vom Server aufgenommen.`
      : `Die Liste „${path}“ wurde vom Server zurückgeholt; die kurze hier enthielt nichts Neues.`)
    this.options?.onApplied?.({ written: [path], removed: [] })
    return more && depth === 0 ? this.uploadPath(stat, depth + 1) : 'resolved' as const
  }

  private async deletePath(path: string, renamed = false): Promise<'deleted' | 'conflict' | 'skipped' | 'unknown'> {
    if (!this.session || !this.state) return 'skipped'
    const base = this.state.files[path]
    if (!base) return 'skipped'
    try {
      const revision = await this.deleteOnServer(path, base)
      if (typeof revision !== 'number') return revision === 'unknown' ? 'unknown' : 'skipped'
      delete this.state.files[path]
      this.dropBase(base.id)
      this.noteFreed(path, revision, renamed)
      return 'deleted'
    } catch (error) {
      if (error instanceof SyncApiError && error.conflict) {
        // A newer remote edit wins the race. It is applied; the local delete is not a tombstone.
        if (error.entry && this.state) {
          const idIndex = new Map(Object.entries(this.state.files).map(([filePath, base]) => [base.id, filePath]))
          await this.applyRemote(error.entry, idIndex)
        }
        return 'conflict'
      }
      throw error
    }
  }

  /**
   * A delete mark lives only until it has been applied. It used to stay while
   * any tracked file was left under it: after a folder delete lost the race
   * against a newer edit from another device, the restored note kept the mark,
   * and the next time that note was missing for any other reason (a linked
   * folder offline, a scan that missed it) it was deleted on every device.
   * Now a mark set before this cycle's scan is dropped once nothing tracked
   * under it is missing any more: its files were deleted, or a newer version
   * came back and is present again.
   */
  /** Publishes the files that did not upload in this cycle (status line and Settings → Sync). */
  private publishFailures() {
    // Saved names count only where the rule that skipped them still holds.
    const saved = this.usesWindowsNames() && this.state?.windowsMapped ? (this.state?.unsupported ?? []).map(({ path }): [string, string] => [path, WINDOWS_NAME_REASON]) : []
    this.setState({ failed: [...this.failures, ...this.unsupportedNames, ...saved].map(([path, reason]) => ({ path, reason })).sort((a, b) => a.path.localeCompare(b.path, 'de')) })
  }

  private rememberUnsupported(id: string, path: string) {
    if (!this.state || this.state.unsupported?.some((item) => item.id === id && item.path === path)) return
    this.state.unsupported = [...(this.state.unsupported ?? []).filter((item) => item.id !== id), { id, path }].slice(-MAX_UNSUPPORTED)
    this.log('warn', `„${path}“ hat einen Namen, den Windows nicht speichern kann, und wird auf diesem Gerät nicht synchronisiert.`)
    this.publishFailures()
  }

  private forgetUnsupported(id: string) {
    if (!this.state?.unsupported?.some((item) => item.id === id)) return
    this.state.unsupported = this.state.unsupported.filter((item) => item.id !== id)
    this.publishFailures()
  }

  /**
   * Brings the saved list in line with the server's whole file table. It also finds names that were skipped before
   * the list was saved: the pull is past them and does not list them again.
   */
  private async reconcileUnsupported(server: ReadonlyMap<string, SyncRemoteEntry>) {
    const { state, keys } = this
    if (!state || !keys || !this.usesWindowsNames()) return
    for (const { id } of state.unsupported ?? []) if (server.get(id)?.deleted !== false) this.forgetUnsupported(id)
    const settled = new Set([...Object.values(state.files).map((base) => base.id), ...(state.unsupported ?? []).map((item) => item.id)])
    for (const entry of server.values()) {
      if (entry.deleted || !entry.meta || settled.has(entry.id)) continue
      const path = await decryptMeta(keys, entry.id, entry.meta).then((meta) => meta.path, () => null)
      this.checkStop()
      if (this.state !== state) return
      if (path && this.tooLong(this.localPath(path))) this.rememberUnsupported(entry.id, path)
    }
  }

  /** The user asks for another attempt at the files that did not upload (also runs a full cycle). */
  retryFailed(): Promise<void> {
    this.needsReconcile = true
    return this.syncNow('manual')
  }

  /**
   * Compares the local manifest with the server's file table and forgets what the server no longer has: a
   * server restored from a backup, an account that was cleaned, an upload that never landed. The files are then
   * "new" and the push sends them. Entries that wait on the skip list (a remote delete put off while the note is
   * open) are left alone.
   */
  private async reconcileWithServer() {
    if (!this.session || !this.state) return
    const server = new Map<string, SyncRemoteEntry>()
    let since = 0
    for (let page = 0; page < 500; page += 1) {
      this.checkStop()
      const changes = await this.api.changes(this.session, since)
      for (const entry of changes.entries) server.set(entry.id, entry)
      since = changes.nextSince
      if (!changes.more) break
    }
    const waiting = new Set(this.state.skipped.map((entry) => entry.id))
    let reset = 0
    for (const [path, base] of Object.entries(this.state.files)) {
      if (!this.acceptsPath(path) || waiting.has(base.id)) continue
      const remote = server.get(base.id)
      if (remote && !remote.deleted && remote.revision >= base.revision) continue
      // A tombstone the pull has not listed yet (another device deleted or renamed the note after this cycle's pull)
      // is not "missing on the server": the next pull applies it (an unchanged note goes, an edited one is kept and
      // uploaded again). Forgetting the base here made the push put the unchanged copy back on top of the tombstone,
      // and the deleted note came back on every device.
      if (remote?.deleted && remote.revision > base.revision && remote.revision > this.state.cursor) continue
      // Kept here although it was deleted there, and not sent on top of that delete yet: the record is all that says so.
      if (remote?.deleted && remote.revision === base.revision && !base.sha256) continue
      if (this.isPendingDelete(path)) continue
      delete this.state.files[path]
      reset += 1
    }
    if (reset) this.log('info', reset === 1 ? 'Abgleich mit dem Server: 1 Datei fehlt dort und wird erneut hochgeladen.' : `Abgleich mit dem Server: ${reset} Dateien fehlen dort und werden erneut hochgeladen.`)
    await this.reconcileUnsupported(server)
  }

  /**
   * For the audit access (lib/audit/answers.ts): how this device and the server differ. It only looks. The list is fetched
   * with an own cursor, and nothing is written: not the state, not the log, not a file, and an error is only an answer.
   * `full` also opens the encrypted name of every entry; otherwise only of those this device does not have.
   */
  async compareWithServer({ full = false, signal }: { full?: boolean; signal?: AbortSignal } = {}): Promise<SyncComparison> {
    const { session, state, keys } = this
    if (!session || !state || !keys) return { ok: false, why: 'signed-out' }
    if (!this.vaultSyncOn()) return { ok: false, why: 'sync-off' }
    // The sync goes on meanwhile. What it settles while the list is on its way is not in the list, and no difference.
    const revisions = () => new Map(Object.values(state.files).map((base) => [base.id, base.revision]))
    const [before, cursorBefore] = [revisions(), state.cursor]
    const remote = new Map<string, SyncRemoteEntry>()
    let since = 0
    let complete = false
    try {
      for (let page = 0; page < 500 && !complete; page += 1) {
        if (signal?.aborted) return { ok: false, why: 'stopped' }
        const changes = await this.api.changes(session, since)
        for (const entry of changes.entries) remote.set(entry.id, entry)
        since = changes.nextSince
        complete = !changes.more
      }
    } catch (error) {
      return error instanceof SyncApiError && error.status > 0 ? { ok: false, why: 'server', status: error.status } : { ok: false, why: 'offline' }
    }
    const found: { id: string; row: SyncDifference }[] = []
    let same = 0
    const known = new Set<string>()
    const nameOf = (entry: SyncRemoteEntry) => (entry.meta ? decryptMeta(keys, entry.id, entry.meta).then((meta) => meta.path, () => null) : Promise.resolve(null))
    let opened = 0
    /** Many names in a row leave the window room for typing. */
    const breathe = async () => { if ((opened += 1) % 100 === 0) await new Promise((resolve) => setTimeout(resolve, 0)) }
    for (const [path, base] of Object.entries({ ...state.files })) {
      known.add(base.id)
      const entry = remote.get(base.id)
      const add = (row: SyncDifference) => { found.push({ id: base.id, row }) }
      const row = { path, here: base.revision, ...(entry ? { there: entry.revision, deviceId: entry.deviceId ?? null } : {}) }
      if (!entry) { if (complete) add({ ...row, state: 'missing-there' }) } else if (this.isPendingDelete(path)) add({ ...row, state: 'delete-waiting' })
      else if (entry.revision < base.revision) add({ ...row, state: 'older-there' })
      else if (entry.deleted) add({ ...row, state: 'deleted-there' })
      else if (entry.revision > base.revision) add({ ...row, state: 'newer-there' })
      else if (!full) same += 1
      else {
        await breathe()
        if (signal?.aborted) return { ok: false, why: 'stopped' }
        const name = await nameOf(entry)
        if (name !== null && name.normalize('NFC') === this.serverPath(path).normalize('NFC')) same += 1
        else add({ ...row, state: name === null ? 'name-unreadable' : 'other-name', ...(name ? { name } : {}) })
      }
    }
    const held = new Map(state.skipped.map((entry) => [entry.id, entry.held === true]))
    for (const entry of remote.values()) {
      if (entry.deleted || known.has(entry.id)) continue
      await breathe()
      if (signal?.aborted) return { ok: false, why: 'stopped' }
      const path = await nameOf(entry)
      found.push({ id: entry.id, row: { path, id: entry.id.slice(0, 12), there: entry.revision, deviceId: entry.deviceId ?? null, bytes: Number(entry.size) || 0, state: path === null ? 'name-unreadable' : !this.acceptsPath(this.localPath(path)) ? 'kept-away' : held.get(entry.id) ? 'held' : 'missing-here' } })
    }
    const after = revisions()
    // Also a file that came and went again meanwhile: only the cursor of the sync has seen that one.
    const touched = (id: string) => before.get(id) !== after.get(id) || (!after.has(id) && !held.has(id) && (remote.get(id)?.revision ?? 0) > cursorBefore && (remote.get(id)?.revision ?? 0) <= state.cursor)
    const [moved, rows]: SyncDifference[][] = [[], []]
    for (const { id, row } of found) (touched(id) ? moved : rows).push(row)
    // Signed out, or another vault or account meanwhile: this says nothing about the one that is open now.
    if (this.session !== session || this.state !== state) return { ok: false, why: 'changed' }
    return { ok: true, complete, during: this.snapshot.status, cursor: state.cursor, newest: since, ownDevice: session.deviceId, entries: remote.size, deleted: [...remote.values()].filter((entry) => entry.deleted).length, tracked: known.size, same, moved: moved.length, movedPaths: moved.flatMap(({ path }) => path ?? []).slice(0, 50), rows }
  }

  /** For the audit access: what the app still holds of a file that is open here, null when nothing. */
  openWork(path: string) { return this.conflictBusy(path) }

  private async settlePendingDeletes(considered: ReadonlySet<string>) {
    if (!this.host || !this.state || !this.state.pendingDeletes.length) return
    const tracked = Object.keys(this.state.files)
    if (!this.state.pendingDeletes.some((entry) => considered.has(entry))) return
    const presentNow = new Set((await this.host.scan()).map((entry) => entry.path))
    const state = this.state
    state.pendingDeletes = state.pendingDeletes.filter((entry) => (
      !considered.has(entry)
      || this.markedSinceScan.has(entry)
      || [...this.unreadLists].some((list) => presentNow.has(list) && (list === entry || list.startsWith(`${entry}/`)))
      || tracked.some((candidate) => (candidate === entry || candidate.startsWith(`${entry}/`)) && !presentNow.has(candidate))
    ))
    const gone = state.gone?.filter((entry) => state.pendingDeletes.includes(entry))
    if (gone?.length) state.gone = gone
    else delete state.gone
  }

  /**
   * Writes `bytes` as the conflict copy of `path` and returns its name: `conflictCopyPath`, numbered when a file of
   * that name exists. The write names "must not exist" (compare-and-swap), so a file that appears at the name between
   * the look and the write (another device's sync, the user) is never replaced: the next number is tried.
   */
  private async writeConflictCopy(path: string, bytes: Uint8Array, at: Date, mtimeMs: number): Promise<string> {
    if (!this.host) throw new Error('No host.')
    const first = conflictCopyPath(this.serverPath(path), this.deviceInfo().name, at)
    const names = (function* () {
      for (let number = 1; number < 1000; number += 1) yield number === 1 ? first : numberedVariant(first, number)
      yield numberedVariant(first, Date.now())
    })()
    for (const name of names) {
      const candidate = this.localPath(name)
      if (await this.exists(candidate)) continue
      try {
        await this.host.write(candidate, bytes, mtimeMs, undefined, { sha256: null })
        return candidate
      } catch (error) {
        if (error instanceof Error && error.message.includes('SYNC_STALE')) continue
        throw error
      }
    }
    throw new Error(`Für „${path}“ ist keine freie Konfliktkopie möglich.`)
  }

  /** Whether a file is there. `stat` where the host has it: reading a large file just to test for it costs seconds. */
  private async exists(path: string) {
    if (!this.host) return false
    if (this.host.stat) {
      try {
        return (await this.host.stat(path)) !== null
      } catch {
        return false
      }
    }
    try {
      await this.host.read(path)
      return true
    } catch {
      return false
    }
  }

  private isPendingDelete(path: string) {
    if (!this.state) return false
    return this.state.pendingDeletes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
  }

  /**
   * The user renamed, moved or trashed the note the server still has under this path, and `now` is not the version that
   * was synced: another note took the name. Remembered beside the mark until that note was uploaded or is gone, because the
   * mark is used up after one cycle, while the note can still be open or its upload can fail. The two lists
   * keep their own rule (docs/MANAGED_NOTES_MERGE.md, "A new list in place of a long one").
   */
  private async noteReplaced(path: string, now: { size: number; mtimeMs: number; ctimeMs?: number }) {
    const base = this.state?.files[path]
    if (!this.state || !base || this.state.replaced?.includes(path)) return
    if (!this.state.gone?.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return
    if (base.size === now.size && base.mtimeMs === now.mtimeMs && !(await this.holdsAnotherNote(path, base, now))) return
    if (managedKindOfPath(path) !== null) {
      // The user may also have put the old list back and gone on in it: then it is no other list, and what it lacks was deleted.
      const { state } = this
      const local = await this.host?.read(path).catch(() => null)
      const anew = local && await runNoteWork('listWrittenAnew', { path, base: await this.loadBase(path, base), baseSha256: base.sha256, local })
      if (this.state !== state || state.files[path] !== base || state.replaced?.includes(path)) return
      // Not readable now: the mark stays for the next look (see `settlePendingDeletes`).
      if (typeof anew === 'boolean') this.unreadLists.delete(path)
      else this.unreadLists.add(path)
      if (!anew) return
      // A list written anew: the synced version is no common version of it. An entry it lacks was not deleted.
      this.dropBase(base.id)
    }
    if (managedKindOfPath(path) === null) this.unreadLists.delete(path)
    this.state.replaced = [...(this.state.replaced ?? []), path]
  }

  /**
   * Two notes can have the same size and time (from one template, on a drive that keeps times in steps of two seconds). Where the
   * drive has no change time that tells them apart, the file under the mark is read. Not readable now: the mark stays for the next look.
   */
  private async holdsAnotherNote(path: string, base: LocalBase, now: { ctimeMs?: number }) {
    const { state } = this
    const seen = state?.ctimes?.[path]
    // A change time that moved: the push compares the file anyway. The lists keep their own rule.
    if (managedKindOfPath(path) !== null || (seen && now.ctimeMs && seen !== now.ctimeMs)) return false
    const local = await this.localSnapshot(path)
    if (this.state !== state || state?.files[path] !== base || state.replaced?.includes(path)) return false
    if (!local) {
      this.unreadLists.add(path)
      return false
    }
    this.unreadLists.delete(path)
    if (local.kind === 'unreadable') return true
    if (local.rawSha256 === base.sha256 || local.sha256 === base.sha256) return false
    // The same note with other bytes: converted on two devices, or packed by another writer. An older record knows no date.
    const known = base.dates ?? (base.created ? [base.created] : null)
    return local.identity !== base.contentSha256 || Boolean(known && !known.includes(noteDate(path, local.bytes) ?? ''))
  }

  /** Files under an open mark that could not be read yet, so nobody knows whether they are the old one (see `noteReplaced`). */
  private readonly unreadLists = new Set<string>()

  private async noteReplacedNow(path: string) {
    const stat = await this.statOf(path)
    if (stat) await this.noteReplaced(path, stat)
  }

  private isReplaced(path: string) {
    return managedKindOfPath(path) === null && Boolean(this.state?.replaced?.includes(path))
  }

  /** The user's own rename, move or trash of the note at `path` is not settled yet: what lies there can be another note. */
  private isMarked(path: string) {
    return this.isReplaced(path) || this.isPendingDelete(path) || Boolean(this.state?.gone?.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)))
  }

  /**
   * The dates of the note both sides had at `path`, the common version's first. There are more when it was converted twice: a file
   * with equal content was left as it is, or the server's took its place. None for loose files, for the two lists, and
   * where the common version is not known. The record of an older version has only the first: the file here, unchanged since the
   * last sync, is then the same note whatever its date says, and its date is added. An open mark of the user's goes before that.
   */
  private async datesOf(path: string, here: { bytes: Uint8Array; rawSha256: string; identity: string }, seen?: { size: number; mtimeMs: number }): Promise<string[]> {
    const base = this.state?.files[path]
    if (!base || !isFanoteSyncPath(path) || managedKindOfPath(path) !== null) return []
    let known = base
    if (!known.created) {
      const stored = await this.loadBase(path, base)
      const common = stored && baseCreated(stored, base.sha256)
      if (!common) return []
      const stat = seen ?? await this.statOf(path)
      const same = here.rawSha256 === base.sha256 || (Boolean(base.contentSha256) && here.identity === base.contentSha256 && base.mtimeMs !== 0 && here.bytes.byteLength === base.size && stat?.size === base.size && stat.mtimeMs === base.mtimeMs)
      if (!same || this.isMarked(path)) return [common]
      known = { ...base, ...noteDates(path, here.bytes, common) }
      if (this.state!.files[path] === base) this.state!.files[path] = known
    }
    return known.dates ?? [known.created!]
  }

  /** The notes whose date an older version did not record and that were looked at in this session (see `addMissingDates`). */
  private readonly datesLookedAt = new Set<string>()

  /**
   * Records of an older version know no date of the file here. It is added while the file is unchanged, a part of them in every
   * cycle, because every archive has to be read for it once. After everything else, and only until the user writes: the rest is
   * for a later cycle.
   */
  private async addMissingDates(entries: readonly SyncScanEntry[]) {
    let left = DATES_PER_CYCLE_BYTES
    const writes = this.localWrites
    for (const entry of entries) {
      const base = this.state?.files[entry.path]
      if (!base || base.created || !base.sha256 || !entry.mtimeMs || base.size !== entry.size || base.mtimeMs !== entry.mtimeMs) continue
      if (!isFanoteSyncPath(entry.path) || managedKindOfPath(entry.path) !== null || entry.size > MAX_DATE_FILE_BYTES || this.datesLookedAt.has(entry.path) || this.isMarked(entry.path) || this.pathBusy(entry.path)) continue
      // One large file has a cycle for itself.
      if (left < entry.size && left < DATES_PER_CYCLE_BYTES) return
      // Room for the window between two files, however small they are.
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (this.stopRequested || this.queued || this.localWrites !== writes) return
      left -= entry.size
      const raw = await this.host?.read(entry.path).catch(() => null)
      if (!raw || raw.byteLength !== entry.size) continue
      this.datesLookedAt.add(entry.path)
      await this.datesOf(entry.path, { bytes: raw, rawSha256: await sha256Hex(raw), identity: base.contentSha256 ?? '' }, entry)
    }
  }

  /** A task list or calendar written anew after the user trashed or renamed the old one (see `noteReplaced`), not uploaded yet. */
  private isNewList(path: string) {
    return managedKindOfPath(path) !== null && Boolean(this.state?.replaced?.includes(path))
  }

  /**
   * The user took the note of this name away here, or it lies under its new name (`renamed`), and the server knows it:
   * whatever comes under the name now is another one.
   */
  private noteFreed(path: string, revision: number, renamed: boolean) {
    if (!this.state || managedKindOfPath(path) !== null) return
    if (!renamed && !this.state.gone?.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return
    const name = freedName(path)
    const { [name]: _earlier, ...rest } = this.state.freed ?? {}
    this.state.freed = Object.fromEntries([...Object.entries(rest).filter(([file]) => !this.state!.files[file]), [name, revision] as const].slice(-MAX_FREED_NAMES))
  }

  private forgetReplaced(path: string) {
    this.joinedLists.delete(path)
    if (!this.state?.replaced) return
    const rest = this.state.replaced.filter((item) => item !== path)
    if (rest.length) this.state.replaced = rest
    else delete this.state.replaced
  }

  /** `held`: a change from another device that waits because the note is open or unreadable here (it counts in `heldRemote`). */
  private rememberSkip(entry: SyncRemoteEntry, held = false) {
    if (!this.state || !entry.id) return
    const rest = this.state.skipped.filter((item) => item.id !== entry.id)
    const next: SkippedEntry[] = [...rest, {
      id: entry.id,
      revision: entry.revision,
      deleted: Boolean(entry.deleted),
      size: Number(entry.size) || 0,
      sha256: entry.sha256,
      meta: entry.meta,
      updatedAt: entry.updatedAt,
      deviceId: entry.deviceId,
      ...(held ? { held: true as const } : {}),
    }]
    // The list is capped. A held entry carries a change that must still arrive, so the oldest entries of
    // folders that stay on another device on purpose go first.
    let excess = next.length - MAX_SKIPPED
    const kept: SkippedEntry[] = []
    for (const item of next) {
      if (excess > 0 && !item.held) excess -= 1
      else kept.push(item)
    }
    this.state.skipped = excess > 0 ? kept.slice(excess) : kept
    if (next.length > MAX_SKIPPED) this.state.skipDropped = [...this.offlineFolders]
  }

  private forgetSkip(id: string) {
    if (!this.state) return
    if (!this.state.skipped.some((item) => item.id === id)) return
    this.state.skipped = this.state.skipped.filter((item) => item.id !== id)
  }

  /** A tracked file disappeared without an explicit delete. Put the server copy back. */
  private async restoreVanished(path: string): Promise<void> {
    if (!this.session || !this.host || !this.state || !this.keys) return
    const base = this.state.files[path]
    // The scan may have been in the middle of a rename, move or trash: the mark is looked at again, also after the download.
    const taken = () => this.leavingNow.size > 0 || this.isPendingDelete(path)
    if (!base || taken()) return
    try {
      const download = await this.api.download(this.session, base.id)
      if ('deleted' in download) {
        delete this.state.files[path]
        return
      }
      if (await sha256Hex(download.blob) !== download.sha256) return
      const plain = await decryptBytes(this.keys, base.id, download.blob)
      const judged = await judgeNote(path, plain)
      if (taken()) return
      // The file was missing at the scan; one that appeared during the download is the user's and stays (SyncStale).
      const stat = await this.writeGuarded(path, plain, Date.now(), null)
      const identity = isUnreadable(judged) ? '' : identityOf(judged)
      const plainSha = judged.rawSha256
      this.keepBase(path, base.id, download.revision, plainSha, { blob: download.blob, archive: plain })
      this.state.files[path] = {
        ...base,
        revision: download.revision,
        sha256: plainSha,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        ...(identity ? { contentSha256: identity } : {}),
        ...noteDates(path, plain),
      }
    } catch {
      // Leave the tracking entry. Do not upload and do not tombstone.
    }
  }

  clearConflicts() {
    if (!this.state) return
    this.state.conflicts = []
    void this.persistState().catch((error) => this.reportStateFailure(error))
  }

  dismissConflict(copyPath: string) {
    if (!this.state) return
    this.state.conflicts = this.state.conflicts.filter((conflict) => conflict.copyPath !== copyPath)
    void this.persistState().catch((error) => this.reportStateFailure(error))
    this.setState({ conflicts: this.state.conflicts })
  }

  // ── Conflict resolution ─────────────────────────────────────────────────

  /** Runs `task` while no sync cycle runs; cycles asked for meanwhile follow afterwards. */
  private async exclusive<T>(task: () => Promise<T>): Promise<T> {
    while (this.inFlight) await this.waitIdle()
    let release!: () => void
    this.inFlight = new Promise<void>((resolve) => { release = resolve })
    this.scanCache = null
    try {
      return await task()
    } finally {
      this.scanCache = null
      this.inFlight = null
      release()
      if (this.queued && !this.disposed) {
        this.queued = false
        void this.syncNow('queued')
      }
    }
  }

  /** Every document with a conflict copy in this vault, whichever device made the copy. */
  async listConflicts(): Promise<ConflictGroup[]> {
    if (!this.host) return []
    const scanned = (await this.host.scan()).filter((entry) => this.acceptsPath(entry.path))
    const present = new Set(scanned.map((entry) => entry.path))
    const stats = new Map(scanned.map((entry) => [entry.path, { size: entry.size, mtimeMs: entry.mtimeMs }]))
    const groups = groupConflicts(present, this.state?.conflicts ?? []).map((group) => ({
      ...group,
      files: Object.fromEntries(group.pairs.flatMap((pair) => [pair.path, pair.copyPath]).flatMap((path) => (stats.has(path) ? [[path, stats.get(path)!]] : []))),
    }))
    if (this.state) {
      const kept = this.state.conflicts.filter((conflict) => present.has(conflict.copyPath))
      if (kept.length !== this.state.conflicts.length) {
        this.state.conflicts = kept
        await this.persistState()
      }
    }
    this.setState({ openConflicts: groups.length })
    return groups
  }

  /** The bytes of one side of a conflict, for the preview. Null when the file is gone. */
  async readConflictFile(path: string): Promise<Uint8Array | null> {
    if (!this.host || !this.acceptsPath(path)) return null
    try {
      return await this.host.read(path)
    } catch {
      return null
    }
  }

  /**
   * Keeps one version of a conflicted document (or both) and makes every
   * device agree. `expected` holds the SHA-256 of each file as the user saw it
   * in the preview; if any of them changed in the meantime nothing is touched
   * and the result is `changed`.
   *
   * - `original`: the conflict copy is removed (desktop: system trash). The
   *   server keeps the removed copy in its archive.
   * - `copy`: the copy's exact bytes (text, handwriting, page data) become the
   *   document. They are uploaded first, with the revision this device holds
   *   as the base, so a newer edit from another device is never replaced; only
   *   then is the local file replaced (the old one goes to the system trash on
   *   desktop, and the server archives its previous revision) and the copy removed.
   * - `both`: the copy is renamed to `Name (Fassung …).ext` and stays an ordinary file.
   *
   * `expected` maps each path to `conflictFingerprint` of the bytes shown.
   */
  async resolveConflict(group: ConflictGroup, keep: ConflictKeep, expected: Record<string, string | null>): Promise<{ status: 'resolved' | 'changed'; message: string }> {
    if (!this.session || !this.host || !this.state || !this.keys) throw new Error('Melde dich beim Sync an, um einen Konflikt zu lösen.')
    for (const pair of group.pairs) {
      for (const path of [pair.path, pair.copyPath]) {
        if (!this.acceptsPath(path)) throw new Error(`„${path}“ wird nicht synchronisiert.`)
      }
    }
    // An open note is no reason to refuse: what the app still holds for it is saved first, and its tabs stay locked
    // (read-only, drawing board closed) until the resolution is over and they show the result. Only what could not be
    // saved, or an outside change the user has not decided about yet, stops the resolution.
    const paths = group.pairs.flatMap((pair) => [pair.path, pair.copyPath])
    const failed = await this.prepareConflictFiles(group, true)
    try {
      return await this.resolvePrepared(group, keep, expected, failed)
    } finally {
      await Promise.resolve(this.options?.releaseConflict?.(paths)).catch((error) => {
        this.log('warn', `Konflikt „${group.title}“: die gesperrten Notizen konnten nicht freigegeben werden (${error instanceof Error ? error.message : String(error)}).`)
      })
    }
  }

  private async resolvePrepared(group: ConflictGroup, keep: ConflictKeep, expected: Record<string, string | null>, failed: ReadonlySet<string>): Promise<{ status: 'resolved' | 'changed'; message: string }> {
    for (const pair of group.pairs) {
      for (const path of [pair.path, pair.copyPath]) {
        const reason = failed.has(path) ? 'unsaved' : this.conflictBusy(path)
        if (reason) throw new Error(conflictBusyMessage(path, reason))
      }
    }
    if (keep === 'original' && group.pairs.some((pair) => expected[pair.path] === null)) {
      throw new Error('Die Originaldatei fehlt. Behalte die Kopie oder beide Fassungen.')
    }
    const changed = { status: 'changed' as const, message: 'Eine der beiden Fassungen hat sich inzwischen geändert. Vergleiche sie bitte noch einmal.' }
    let appliedWritten: string[] = []
    const outcome = await this.exclusive(async () => {
      const session = this.session
      const host = this.host
      const keys = this.keys
      if (!session || !host || !this.state || !keys || this.leaving || this.switching) throw new Error('Melde dich beim Sync an, um einen Konflikt zu lösen.')
      // Cloud sync switched off: nothing leaves this device. The choice is made here only, as ordinary local edits
      // and deletes, and the next cycle once sync is on sends them (against the revisions this device holds, so a
      // newer edit elsewhere is merged or kept beside, never replaced).
      // Without a connection it is the same: the choice is made here, and the next push sends it.
      const online = this.vaultSyncOn() && this.snapshot.status !== 'offline'
      // A stop asked for before this resolution (sync switched off and on again) belongs to a cycle that has ended.
      if (online && !this.disposed) this.stopRequested = false
      let offline = false
      try {
        // Converge first: edits made here go up, edits from other devices come down.
        // Nothing is decided on an outdated view.
        if (online) {
          this.setState({ status: 'syncing', error: null })
          await this.pull()
          await this.push()
        }
        const fingerprint = async (path: string) => conflictFingerprint(path, await this.readConflictFile(path))
        /** Every copy is still the version shown, and the app holds nothing unsaved for it. */
        const copiesAsShown = async () => {
          for (const pair of group.pairs) {
            if (this.conflictBusy(pair.copyPath) || await fingerprint(pair.copyPath) !== expected[pair.copyPath]) return false
          }
          return true
        }
        for (const pair of group.pairs) {
          if (await fingerprint(pair.copyPath) !== expected[pair.copyPath]) return changed
          if (await fingerprint(pair.path) !== expected[pair.path]) return changed
          if (!expected[pair.copyPath]) return changed
        }
        // A file that is replaced or removed must be on the server exactly as it is
        // here (its archive is the way back). Edits the sync could not upload, a file
        // that is too large or one the server refused, stop the resolution instead.
        for (const pair of group.pairs) {
          const leaving = keep === 'copy' ? pair.path : keep === 'original' ? pair.copyPath : null
          if (leaving && !(await this.uploadedAsIs(leaving))) {
            throw new Error(`„${leaving}“ hat Änderungen, die noch nicht im Sync sind. Beide Fassungen bleiben erhalten; versuche es nach dem nächsten erfolgreichen Abgleich erneut.`)
          }
        }
        const now = this.options?.now?.() ?? Date.now()
        const written: string[] = []
        const removed: string[] = []
        /** Copies of files that were saved again in the last moment: still a conflict. */
        const stays = new Set<string>()
        appliedWritten = written

        if (keep === 'copy') {
          const chosen = new Map<string, Uint8Array>()
          for (const pair of group.pairs) {
            const bytes = await host.read(pair.copyPath)
            if ((await judgeNote(pair.path, bytes)).kind === 'unreadable') throw new Error(`„${pair.copyPath}“ ist beschädigt und kann nicht übernommen werden.`)
            chosen.set(pair.path, bytes)
          }
          // Upload every file of the document before anything local changes.
          const uploaded: Array<{ path: string; previous: LocalBase | undefined }> = []
          try {
            // With cloud sync off nothing is sent now; the next push sends the chosen bytes.
            for (const pair of online ? group.pairs : []) {
              const previous = this.state.files[pair.path] ? { ...this.state.files[pair.path] } : undefined
              await this.uploadChosen(pair.path, chosen.get(pair.path)!, now)
              uploaded.push({ path: pair.path, previous })
            }
          } catch (error) {
            if (error instanceof SyncApiError && error.conflict) {
              this.log('warn', `Konflikt bei „${group.title}“ nicht gelöst: die Datei wurde auf einem anderen Gerät erneut geändert.`)
              await this.revertChosen(uploaded, now)
              return changed
            }
            await this.revertChosen(uploaded, now)
            throw error
          }
          // The upload took a while. An edit that landed on an original in that time (autosave, external tool) is newer
          // than the bytes shown in the preview: nothing local is replaced then (the uploaded revisions are rolled back).
          const seenNow = new Map<string, string | null>()
          for (const pair of group.pairs) {
            const seen = await host.read(pair.path).catch(() => null)
            seenNow.set(pair.path, seen && await sha256Hex(seen))
            if (this.conflictBusy(pair.path) || this.conflictBusy(pair.copyPath) || await conflictFingerprint(pair.path, seen) !== expected[pair.path]) {
              await this.revertChosen(uploaded, now)
              return changed
            }
          }
          for (const pair of group.pairs) {
            const bytes = chosen.get(pair.path)!
            // The server archived the replaced version on upload. On desktop it also goes to the
            // system trash; the browser vault deletes for good, so there the file is overwritten in place.
            const browser = this.options?.platform === 'web' || this.options?.platform === 'browser-preview'
            // A save that is through since that look (a pack of the open note is one) is not replaced: the copy stays then.
            const seen = seenNow.get(pair.path) ?? null
            let stat: SyncScanEntry
            try {
              if (!browser && seen !== null) await host.remove(pair.path, undefined, { sha256: seen })
              stat = await host.write(pair.path, bytes, now, undefined, { sha256: browser ? seen : null })
            } catch (error) {
              if (!(error instanceof Error && error.message.includes('SYNC_STALE'))) throw error
              if (!written.length) {
                await this.revertChosen(uploaded, now)
                return changed
              }
              stays.add(pair.copyPath)
              continue
            }
            // Offline the recorded base stays: the next push sees the new bytes and sends them on top of it.
            if (online) this.state.files[pair.path] = { ...this.state.files[pair.path], size: stat.size, mtimeMs: stat.mtimeMs }
            written.push(pair.path)
          }
          for (const pair of group.pairs) {
            if (!stays.has(pair.copyPath) && await this.discardCopy(pair.copyPath, online)) removed.push(pair.copyPath)
          }
        } else if (keep === 'original') {
          for (const pair of group.pairs) {
            if (!this.state.files[pair.path]) throw new Error(`„${pair.path}“ ist noch nicht im Sync. Versuche es nach dem nächsten Abgleich erneut.`)
          }
          // The pull and push took a while: an edit of the copy made meanwhile (an open tab of it) is never removed.
          if (!await copiesAsShown()) return changed
          for (const pair of group.pairs) {
            if (await this.discardCopy(pair.copyPath, online)) removed.push(pair.copyPath)
          }
        } else {
          if (!await copiesAsShown()) return changed
          for (const pair of group.pairs) {
            const target = await this.freeName(changedPath(pair.copyPath, keptVersionPath))
            const bytes = await host.read(pair.copyPath)
            if (online) await this.uploadChosen(target, bytes, now)
            await host.write(target, bytes, now).then((stat) => {
              if (online) this.state!.files[target] = { ...this.state!.files[target], size: stat.size, mtimeMs: stat.mtimeMs }
            })
            written.push(target)
            // Saved into the copy while its bytes were uploaded: the copy stays (still a conflict), nothing is lost.
            if (this.conflictBusy(pair.copyPath) || await fingerprint(pair.copyPath) !== expected[pair.copyPath]) continue
            if (await this.discardCopy(pair.copyPath, online)) removed.push(pair.copyPath)
          }
        }

        const copies = new Set(group.pairs.map((pair) => pair.copyPath).filter((path) => !stays.has(path)))
        this.state.conflicts = this.state.conflicts.filter((conflict) => !copies.has(conflict.copyPath))
        await this.persistState()
        if (written.length || removed.length) this.options?.onApplied?.({ written, removed })
        const message = keep === 'copy'
          ? `„${group.title}“: die Fassung von ${group.device ?? 'dem anderen Gerät'} gilt jetzt auf allen Geräten.`
          : keep === 'original'
            ? `„${group.title}“: die bisherige Fassung bleibt, die Konfliktkopie wurde entfernt.`
            : `„${group.title}“: beide Fassungen bleiben als eigene Dateien.`
        this.log('info', message)
        this.diagnose({ event: 'resolved', pairs: group.pairs.map(({ path, copyPath }) => ({ path, copyPath })), keep })
        return { status: 'resolved' as const, message }
      } catch (error) {
        if (error instanceof SyncApiError && error.unauthorized) {
          await this.sessionRejected()
          throw new Error('Die Sync-Anmeldung ist abgelaufen. Melde dich erneut an; der Konflikt bleibt bis dahin bestehen.')
        }
        // A request cancelled here (vault switch, sign-out) is not a lost connection.
        if (error instanceof SyncApiError && error.aborted) throw new Error('Das Lösen des Konflikts wurde abgebrochen (Konto oder Vault gewechselt). Der Konflikt bleibt bestehen; versuche es erneut.')
        offline = error instanceof SyncApiError && error.offline
        if (offline) throw new Error('Keine Verbindung zum Sync-Server. Der Konflikt bleibt bestehen; versuche es noch einmal, sobald die Verbindung wieder steht.')
        throw error
      } finally {
        await this.persistState().catch((error) => this.reportStateFailure(error))
        const resting: SyncStatus = !this.session ? this.snapshot.status : offline ? 'offline' : this.restingStatus()
        this.setState({ status: resting, progress: null, pausedUntil: resting === 'paused' ? this.throttledUntil : null })
        void this.listConflicts().catch(() => undefined)
      }
    })
    // The chosen version replaced the note here: an open tab and drawing board take it from disk now, so the board's
    // session (the replaced ink) can never be saved back over it. A tab of the removed copy moves to the note that
    // holds its content now; its board would otherwise save new ink into a file the resolution removed.
    if (outcome.status === 'resolved' && this.options?.afterConflict) {
      await this.options.afterConflict({ keep, pairs: group.pairs.map(({ path, copyPath }) => ({ path, copyPath })), written: [...appliedWritten] }).catch((error) => {
        this.log('warn', `Konflikt „${group.title}“: die geöffnete Notiz konnte nicht neu geladen werden (${error instanceof Error ? error.message : String(error)}).`)
      })
    }
    return outcome
  }

  /**
   * Uploads exactly these bytes as `path`, on top of the revision this device
   * holds. A 409 means another device changed the file since; it is thrown,
   * never retried. The deliberate choice may replace a much larger version, so
   * the server's shrink guard is lifted; it archives the previous blob anyway.
   */
  private async uploadChosen(path: string, raw: Uint8Array, mtimeMs: number) {
    if (!this.session || !this.state || !this.keys) throw new Error('Nicht angemeldet.')
    const judged = await judgeNote(path, raw)
    const { kind } = judged
    if (kind === 'unreadable') throw new Error(`„${path}“ ist beschädigt.`)
    const { bytes, sha256 } = await canonicalNote(path, raw, judged)
    const identity = isUnreadable(judged) ? '' : identityOf(judged)
    const base = this.state.files[path]
    const id = base?.id ?? await fileIdFor(this.keys, this.serverPath(path))
    const meta = await encryptMeta(this.keys, id, { path: this.serverPath(path), mtimeMs, size: bytes.byteLength, sha256 })
    const blob = await this.encryptForUpload(path, id, base?.revision ?? 0, bytes, sha256)
    const blobSha256 = await sha256Hex(blob)
    const synced: Omit<LocalBase, 'revision'> = {
      id,
      sha256,
      size: raw.byteLength,
      mtimeMs,
      ...(identity ? { contentSha256: identity } : {}),
      ...(kind === 'blank' ? { blank: true } : {}),
      ...noteDates(path, raw),
    }
    await this.rememberSent({ blob: blobSha256, from: base?.revision ?? 0, record: synced })
    const revision = await this.sendBlob(path, id, base?.revision ?? 0, meta, blobSha256, blob, { blank: kind === 'blank', clear: true }, sha256)
    this.state.files[path] = { ...synced, revision }
  }

  /** True when the file is missing here, or the server holds exactly this content as its tracked revision. */
  private async uploadedAsIs(path: string) {
    if (!this.state) return false
    const local = await this.localSnapshot(path)
    if (!local) return !(await this.exists(path))
    const base = this.state.files[path]
    if (!base || local.kind === 'unreadable') return false
    return base.contentSha256 === local.identity || base.sha256 === local.sha256 || base.sha256 === local.rawSha256
  }

  /** Puts back what an aborted "keep the copy" already uploaded, so a note is never left half replaced. */
  private async revertChosen(uploaded: Array<{ path: string; previous: LocalBase | undefined }>, mtimeMs: number) {
    for (const { path, previous } of uploaded.reverse()) {
      try {
        const local = await this.host?.read(path)
        if (local) await this.uploadChosen(path, local, mtimeMs)
        else if (previous) this.state!.files[path] = previous
      } catch (error) {
        this.log('error', `„${path}“ konnte nach dem Abbruch nicht zurückgesetzt werden (${error instanceof Error ? error.message : 'unbekannt'}). Die Konfliktkopie bleibt erhalten.`)
      }
    }
  }

  /**
   * Removes a conflict copy everywhere. The server delete names the revision
   * this device holds, so a copy edited elsewhere in the meantime is kept.
   * The server archives the deleted blob; on desktop the local file goes to the system trash.
   */
  private async discardCopy(copyPath: string, online = true): Promise<boolean> {
    if (!this.session || !this.host || !this.state) return false
    const base = this.state.files[copyPath]
    if (base && !online) {
      // Recorded as a delete: the next push removes it on the server from the revision this device holds.
      this.markDeleted(copyPath)
    } else if (base) {
      try {
        this.diskLook = null
        if (await this.deleteOnServer(copyPath, base, true) === 'unknown') return false
      } catch (error) {
        if (!(error instanceof SyncApiError && error.conflict && error.entry?.deleted)) {
          if (error instanceof SyncApiError && error.conflict) {
            this.log('warn', `„${copyPath}“ wurde auf einem anderen Gerät geändert und bleibt erhalten.`)
            return false
          }
          throw error
        }
      }
      delete this.state.files[copyPath]
    }
    await this.host.remove(copyPath)
    return true
  }

  private async freeName(path: string) {
    for (let number = 1; number < 1000; number += 1) {
      const candidate = number === 1 ? path : changedPath(path, (name) => numberedVariant(name, number))
      if (!this.state?.files[candidate] && !(await this.exists(candidate))) return candidate
    }
    return changedPath(path, (name) => numberedVariant(name, Date.now()))
  }
}

export const syncEngine = new SyncEngine()
