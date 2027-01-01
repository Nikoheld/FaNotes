import { APP_VERSION } from './appVersion'
import { DEFAULT_SETTINGS } from '../defaults'
import { getUiLanguage } from '../i18n'
import type { AppSettings, BootstrapData, DrawingLibraryDocument, FaNotesApi, PaperStyle, ServerBackupState, UpdateState, VaultEntry, WorksheetDocument } from '../types'
import { createWebTrash, snapshotBytes, trashTokenPattern, WEB_TRASH_MAX_BYTES, type TrashSnapshot } from './browserTrash'
import { blockGoes, textBesideBlock } from '../../electron/famdBlock.mjs'
import { laterStats, movedNoteStatsKey, noteStatsKey, NOTE_STATS_PREFIX, textSaveOf } from './webNoteSave'
import type { PageStats } from './pageStats'
import { companionFamdPath, hiddenCompanionFamds, renamedFileName } from './webNoteNames'
import { companionNotePath, noteStem, emptyFamdPayload, famdEncodingForSave, headerLooksStored, isPdfNotePath, parseFamd, serializeFamd, stripFamdPayload } from './famd'
import { famdWithText } from './webNoteRecord'
import { createWebFamdOwners } from './famdOwnerWeb'
import { famdIsDamaged } from '../../electron/famdDamage.mjs'
import { newerFamd } from '../../electron/famdOwner.mjs'
import { archivedNoteInk, noteContentLinkedToInk, noteInkMarkerId } from './noteInkLink'
import {
  PDF_OCR_FORMAT,
  sanitizePdfOcrCache,
  sanitizePdfOcrPages,
  type PdfOcrCache,
  type PdfOcrWrite,
} from './pdfOcr'
import { nextSnapshotTier, retainSnapshots, snapshotExtension } from '../../electron/noteHistoryPolicy.mjs'
import { germanCount, germanIndexOf } from './germanSearch'
import { sanitizePageTextRecord, type PageTextRecord } from './docSearch/pageText'
import { inkAnchorForQuery, noteSearchExcerpt, readableTranscript } from './searchInkAnchor'
import { parseNoteBackups, type NoteBackupSnapshot } from './noteBackup'
import { parseNoteLinks, type NoteLinkRecord } from './noteLink'
import { parseNoteTextFields, parseNoteTextFieldTombstones } from './noteTextField'
import { applyNoteTextFieldOps } from '../../electron/noteTextFieldMerge.mjs'
import { mergeAnnotations, parseAnnotations } from '../../electron/noteAnnotation.mjs'
import { parseSubjectBooks, type SubjectBookRecord } from './subjectBook'
import { isPaperStyle } from './paperStyles'
import { settingsAfterRestore, settingsForServerBackup } from './serverBackupSettings'
import { browserInitialFiles, browserStarterFolders, browserStarterSubjects } from './browserPreview'
import { listBrowserLmStudioModels, transformWithBrowserLmStudio } from './lmStudioBrowser'
import { askBrowserAi, chatWithBrowserAi, listBrowserAiModels, transformWithBrowserAi } from './aiProviderBrowser'
import { entriesBelowFolder, uniqueVaultPath } from './webVaultPaths'
import { createBrowserAddonsApi } from './addons/browserAddonsApi'
import { createBrowserSyncHost } from './sync/browserSyncHost'
import { noteTextFingerprint } from '../../electron/noteTextMark.mjs'
import { LINK_PLACE_FIELDS, mergeListById } from '../../electron/listMerge.mjs'
import { WEB_ARCHIVE_READ_ONLY_MESSAGE, WebArchiveStore, dropRestoredShadows, type WebArchiveInfo } from './fanote/webArchives'
import { loadBrowserSpellingResources, loadBrowserSpellingWordCandidates } from './spellingResources'
import { loadBrowserHandwritingRecognitionResources } from './handwritingRecognitionResources'
import {
  applyFolderLocations,
  contentDirectory,
  contentRoots,
  forgetFolderLocations,
  isPlaceholderDescendant,
  logicalPathForStored,
  planFolderContentMove,
  resolveWebStoredPath,
  retargetFolderLocations,
  sanitizeFolderLocationMap,
  validateWebFolderPaths,
  type FolderLocationMap,
} from './webFolderLocations'

/** A `.famd` read to put a box, mark, link or version into it. One nobody here can read (damaged, of a later version) stays as it is. */
const readToRewrite = (stored: string) => {
  const parsed = parseFamd(stored)
  if (!parsed.payload && headerLooksStored(stored)) throw new Error('Die Notiz konnte nicht gelesen werden und wurde nicht überschrieben.')
  return parsed
}

const DATABASE_NAME = 'fanotes-web-vault'
const DATABASE_VERSION = 1
const WEB_VERSION = APP_VERSION
const MAX_NOTE_BYTES = 16 * 1024 * 1024
const MAX_DRAWING_BYTES = 24 * 1024 * 1024
const MAX_IMAGE_BYTES = 32 * 1024 * 1024
const MAX_PDF_BYTES = 96 * 1024 * 1024
const STORES = ['meta', 'files', 'folders', 'assets', 'drawings', 'worksheets'] as const
type StoreName = typeof STORES[number]

type FileRecord = { path: string; content: string; modifiedAt: string }
type FolderRecord = { path: string; color?: string }
type AssetRecord = { path: string; value: Blob }
type MetaRecord = { key: string; value: unknown }
type StoredServerBackup = {
  schemaVersion: 1
  id: string
  secret: string
  recoveryCode: string
  automatic: boolean
  lastBackupAt: string | null
  sizeBytes: number
  error: string | null
}

type ServerAssetReference = { path: string; digest: string; mimeType: string; size: number }

const RECOVERY_CODE_PATTERN = /^fanotes1_([a-f0-9]{32})_([A-Za-z0-9_-]{43})$/u
const SERVER_ASSET_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'])

export const repairBrowserWelcomeMarkdown = (path: string, content: string) => {
  if (path === 'Willkommen.md') {
    return content.replace(
      /Mit `Strg\+Z`? holst du eine versehentliche Löschung sofort zurück\./gu,
      'Mit **Strg+Z** holst du eine versehentliche Löschung sofort zurück.',
    )
  }
  if (path === 'Welcome.md') {
    return content.replace(
      /Press `Ctrl\+Z`? to restore something you erased by accident\./gu,
      'Press **Ctrl+Z** to restore something you erased by accident.',
    )
  }
  return content
}

// UTF-8 length without building the bytes: encoding a 43 MB drawing just to
// read its length took 0.1–0.2 s per save. Drawing JSON is nearly all ASCII,
// so the native regex scan only stops at the few characters that need more
// than one byte. A lone surrogate counts as the three bytes of U+FFFD, as
// TextEncoder writes it.
const MULTI_BYTE = /[\ud800-\udbff][\udc00-\udfff]|[\u0080-\u07ff]|[\u0800-\uffff]/g
export const textBytes = (value: string) => {
  let bytes = value.length
  MULTI_BYTE.lastIndex = 0
  for (let match = MULTI_BYTE.exec(value); match; match = MULTI_BYTE.exec(value)) {
    const code = match[0].charCodeAt(0)
    // A pair is 2 units and 4 bytes; U+0080–U+07FF is 2 bytes; the rest of the BMP is 3.
    bytes += match[0].length === 2 ? 2 : code < 0x800 ? 1 : 2
  }
  return bytes
}

const clone = <T>(value: T): T => structuredClone(value)

const requestResult = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error ?? new Error('Der lokale Web-Vault antwortet nicht.'))
})

// Set while the page is hidden or closing: its last text box save has to issue the IndexedDB write synchronously.
let pageClosing = false
// Closing for good: nothing that has to be read first gets written any more.
let pageGone = false
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => { pageClosing = true; pageGone = true })
  window.addEventListener('pageshow', () => { pageClosing = false; pageGone = false })
  // A hidden tab may be frozen or discarded without another event, so its saves take the same path.
  document.addEventListener('visibilitychange', () => { pageClosing = document.visibilityState === 'hidden' })
}

const transactionDone = (transaction: IDBTransaction) => new Promise<void>((resolve, reject) => {
  transaction.oncomplete = () => resolve()
  transaction.onabort = () => reject(transaction.error ?? new Error('Der lokale Speichervorgang wurde abgebrochen.'))
  transaction.onerror = () => reject(transaction.error ?? new Error('Der lokale Speichervorgang ist fehlgeschlagen.'))
})

const openDatabase = () => new Promise<IDBDatabase>((resolve, reject) => {
  if (!('indexedDB' in globalThis)) {
    reject(new Error('Dieser Browser stellt keinen dauerhaften lokalen Speicher bereit. Aktiviere IndexedDB oder verwende einen aktuellen Chromium-/Firefox-Browser.'))
    return
  }
  const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION)
  request.onupgradeneeded = () => {
    const database = request.result
    if (!database.objectStoreNames.contains('meta')) database.createObjectStore('meta', { keyPath: 'key' })
    if (!database.objectStoreNames.contains('files')) database.createObjectStore('files', { keyPath: 'path' })
    if (!database.objectStoreNames.contains('folders')) database.createObjectStore('folders', { keyPath: 'path' })
    if (!database.objectStoreNames.contains('assets')) database.createObjectStore('assets', { keyPath: 'path' })
    if (!database.objectStoreNames.contains('drawings')) database.createObjectStore('drawings', { keyPath: 'id' })
    if (!database.objectStoreNames.contains('worksheets')) database.createObjectStore('worksheets', { keyPath: 'id' })
  }
  request.onsuccess = () => {
    // A newer FaNotes tab upgrades the database: release this connection so the upgrade is not blocked.
    request.result.onversionchange = () => request.result.close()
    resolve(request.result)
  }
  request.onerror = () => reject(request.error ?? new Error('Der lokale Web-Vault konnte nicht geöffnet werden.'))
  request.onblocked = () => reject(new Error('Eine ältere FaNotes-Webseite blockiert den lokalen Speicher. Schließe andere FaNotes-Tabs und lade neu.'))
})

const safeSegment = (raw: string, fallback: string) => {
  const value = raw.trim().replace(/[\0-\x1f\x7f]/gu, '').slice(0, 180)
  if (!value || value === '.' || value === '..' || /[\\/]/u.test(value)) return fallback
  return value
}

const normalizePath = (raw: string) => {
  if (typeof raw !== 'string' || raw.length > 4096 || raw.includes('\0')) throw new Error('Der Vault-Pfad ist ungültig.')
  const normalized = raw.replaceAll('\\', '/').replace(/^\/+|\/+$/gu, '').replace(/\/{2,}/gu, '/')
  if (normalized.split('/').some((part) => !part || part === '.' || part === '..')) throw new Error('Der Vault-Pfad ist ungültig.')
  return normalized
}

const parentPath = (path: string) => path.split('/').slice(0, -1).join('/')
const fileName = (path: string) => path.split('/').pop() ?? path
const stem = (name: string) => name.replace(/\.[^.]+$/u, '')

const worksheetFormats = new Map([
  ['pdf', { kind: 'pdf' as const, mimeType: 'application/pdf', maxBytes: MAX_PDF_BYTES }],
  ['png', { kind: 'image' as const, mimeType: 'image/png', maxBytes: MAX_IMAGE_BYTES }],
  ['jpg', { kind: 'image' as const, mimeType: 'image/jpeg', maxBytes: MAX_IMAGE_BYTES }],
  ['jpeg', { kind: 'image' as const, mimeType: 'image/jpeg', maxBytes: MAX_IMAGE_BYTES }],
  ['webp', { kind: 'image' as const, mimeType: 'image/webp', maxBytes: MAX_IMAGE_BYTES }],
  ['gif', { kind: 'image' as const, mimeType: 'image/gif', maxBytes: MAX_IMAGE_BYTES }],
])

const validWorksheetSignature = async (file: Blob, extension: string) => {
  const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer())
  const ascii = new TextDecoder('ascii').decode(bytes)
  const begins = (...values: number[]) => values.every((value, index) => bytes[index] === value)
  return extension === 'pdf' ? ascii.startsWith('%PDF-')
    : extension === 'png' ? begins(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
      : extension === 'jpg' || extension === 'jpeg' ? begins(0xff, 0xd8, 0xff)
        : extension === 'webp' ? ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP'
          : extension === 'gif' ? ascii.startsWith('GIF87a') || ascii.startsWith('GIF89a')
            : false
}

const extensionForMime = (mimeType: string) => mimeType === 'application/pdf' ? 'pdf'
  : mimeType === 'image/png' ? 'png'
    : mimeType === 'image/jpeg' ? 'jpg'
      : mimeType === 'image/webp' ? 'webp'
        : mimeType === 'image/gif' ? 'gif'
          : ''

const sha256Blob = async (blob: Blob) => {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

const storedServerBackup = (value: unknown): StoredServerBackup | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Partial<StoredServerBackup>
  if (raw.schemaVersion !== 1 || typeof raw.recoveryCode !== 'string') return null
  const match = RECOVERY_CODE_PATTERN.exec(raw.recoveryCode)
  if (!match || raw.id !== match[1] || raw.secret !== match[2]) return null
  return {
    schemaVersion: 1,
    id: match[1],
    secret: match[2],
    recoveryCode: raw.recoveryCode,
    automatic: raw.automatic === true,
    lastBackupAt: typeof raw.lastBackupAt === 'string' ? raw.lastBackupAt : null,
    sizeBytes: Number.isFinite(raw.sizeBytes) && Number(raw.sizeBytes) >= 0 ? Number(raw.sizeBytes) : 0,
    error: typeof raw.error === 'string' ? raw.error : null,
  }
}

const pickFile = (accept: string) => new Promise<File | null>((resolve) => {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = accept
  input.style.display = 'none'
  document.body.append(input)
  let settled = false
  const finish = (file: File | null) => {
    if (settled) return
    settled = true
    window.removeEventListener('focus', afterFocus)
    input.remove()
    resolve(file)
  }
  const afterFocus = () => window.setTimeout(() => finish(input.files?.[0] ?? null), 350)
  input.addEventListener('change', () => finish(input.files?.[0] ?? null), { once: true })
  window.addEventListener('focus', afterFocus, { once: true })
  input.click()
})

const pickWorksheet = () => pickFile('.pdf,.png,.jpg,.jpeg,.webp,.gif,application/pdf,image/png,image/jpeg,image/webp,image/gif')
const pickPdf = () => pickFile('.pdf,application/pdf')

const blobFromDataUrl = async (dataUrl: string) => {
  const response = await fetch(dataUrl)
  if (!response.ok) throw new Error('Die Bilddaten konnten nicht gelesen werden.')
  return response.blob()
}

const downloadBlob = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.rel = 'noopener'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

export function createBrowserApi(): FaNotesApi {
  let database: IDBDatabase
  const english = getUiLanguage() === 'en'
  const initialFiles = browserInitialFiles()
  const starterSubjects = browserStarterSubjects()
  const starterFolders = browserStarterFolders()
  const localizedDefaults: AppSettings = {
    ...DEFAULT_SETTINGS,
    ...(english ? { recognitionLanguage: 'en' as const, defaultFolder: 'Inbox' } : {}),
  }
  let settings: AppSettings = { ...localizedDefaults }
  let onboardingComplete = false
  const files = new Map<string, FileRecord>()
  // Other tabs of this vault announce their text box saves, which keeps this page's copy of the record
  // current for the saves that cannot wait for a read (closing or hidden page).
  const textFieldChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('fanotes-web-vault-text-fields') : null
  textFieldChannel?.addEventListener('message', (event: MessageEvent) => {
    const record = event.data as FileRecord | null
    if (record && typeof record.path === 'string' && typeof record.content === 'string') {
      files.set(record.path, record)
      cachedTree = null
    }
  })
  const folders = new Map<string, FolderRecord>()
  const assets = new Map<string, Blob>()
  const assetUrls = new Map<string, string>()
  const drawings = new Map<string, DrawingLibraryDocument>()
  const worksheets = new Map<string, WorksheetDocument>()
  /**
   * `.fanote` notes (synced as opaque blobs in `assets`), shown under their logical paths and READ-ONLY: this build never
   * writes an archive and never creates the legacy file of an archive note. A real file at a logical path always wins it.
   */
  const archives = new WebArchiveStore({
    readBytes: async (archivePath) => {
      const blob = assets.get(archivePath)
      return blob ? new Uint8Array(await blob.arrayBuffer()) : null
    },
    isTaken: (path) => files.has(path) || folders.has(path) || (assets.has(path) && !path.startsWith('.fanotes/')) || (/\.story$/iu.test(path) && [...assets.keys()].some((stored) => stored.startsWith(`${path}/`))),
  })
  const pdfOcr = new Map<string, PdfOcrCache>()
  /** `fanotes-page-text-v1` records of browser-vault PDFs (document search). */
  const pageText = new Map<string, PageTextRecord>()
  const notePaper = new Map<string, PaperStyle>()
  const STORY_FILE = /^(.+\.story)\/((?:[A-Za-z0-9_-]{1,64}\/){0,3}[A-Za-z0-9_.-]{1,96}\.(?:json|md))$/iu
  /** Note and PDF colours in the tree, by path (synced as `.fanotes/file-colors.json`). */
  const fileColors = new Map<string, string>()
  /** When the writing mode last saved each story file. Assets carry no time of their own, and sync must see an edit of the same length. */
  const storyTimes = new Map<string, number>()
  let subjectBooks: SubjectBookRecord[] = []
  let folderLocations: FolderLocationMap = {}
  type NoteVersion = { id: string; createdAt: string; content: string; bytes: number; tier?: 'week' | 'short'; ext?: string; companion?: string; kept?: boolean }
  /** The versions of this session, and those that are `kept` in the vault (`note-version:<id>`) because handwriting inside a `.md` went. */
  const noteHistory = new Map<string, NoteVersion[]>()
  const NOTE_VERSION_PREFIX = 'note-version:'
  let cachedTree: VaultEntry[] | null = null
  let updateState: UpdateState = {
    status: 'up-to-date', supported: false, currentVersion: WEB_VERSION, latestVersion: WEB_VERSION,
    publishedAt: null, releaseNotes: [], downloadedBytes: 0, totalBytes: 0, progress: 0, error: null, block: null,
    checkedAt: null, installationKind: 'managed-appimage', autoCheckUpdates: false, autoDownloadUpdates: false, installUpdatesOnQuit: false, updateChannel: 'stable',
  }
  let serverBackup: StoredServerBackup | null = null
  let serverBackupRuntimeStatus: ServerBackupState['status'] = 'disabled'
  let serverBackupTimer: number | null = null
  let serverBackupSuppressed = false
  let serverBackupRun: Promise<ServerBackupState> | null = null
  let syncServerBackupInternal: () => Promise<ServerBackupState> = async () => serverBackupState()

  const serverBackupState = (): ServerBackupState => ({
    supported: true,
    enabled: Boolean(serverBackup),
    status: serverBackup ? serverBackupRuntimeStatus : 'disabled',
    lastBackupAt: serverBackup?.lastBackupAt ?? null,
    sizeBytes: serverBackup?.sizeBytes ?? 0,
    recoveryCode: serverBackup?.recoveryCode ?? null,
    automatic: serverBackup?.automatic === true,
    error: serverBackup?.error ?? null,
  })

  const scheduleServerBackup = () => {
    if (serverBackupSuppressed || !serverBackup?.automatic) return
    if (serverBackupTimer !== null) window.clearTimeout(serverBackupTimer)
    serverBackupTimer = window.setTimeout(() => {
      serverBackupTimer = null
      void syncServerBackupInternal().catch(() => undefined)
    }, 20_000)
  }

  const write = async (storeName: StoreName, operation: (store: IDBObjectStore) => void, queueBackup = true) => {
    const transaction = database.transaction(storeName, 'readwrite')
    const done = transactionDone(transaction)
    operation(transaction.objectStore(storeName))
    await done
    if (queueBackup) scheduleServerBackup()
  }

  // Saves of one note's record that still read it: a save that starts meanwhile must not build on this page's older copy.
  const rewrites = new Map<string, Promise<unknown>>()

  /**
   * Changes one note record. It is read and written back inside one transaction, so two saves of the same note that
   * overlap (a text box and the page statistics, or another tab) both stay. `change` gives the new text, null leaves it.
   * `expect`: the versions of the note's text the record may hold (`writeFile`); another one refuses the save with NOTE_STALE,
   * and the next read of the note gives that one. Such a save reads the record also in a tab that is only hidden: going to
   * another tab is what hides it, and that one may have saved the note since.
   */
  const rewriteRecord = async (path: string, change: (stored: string | undefined) => string | null, expect?: readonly string[]): Promise<FileRecord | undefined> => {
    const transaction = database.transaction('files', 'readwrite')
    const done = transactionDone(transaction)
    // Awaited below; a read that fails first reports its own error.
    done.catch(() => undefined)
    const store = transaction.objectStore('files')
    // While the page is closing a read round trip would outlive it, and the write must be queued at once.
    const stored = (expect ? pageGone : pageClosing) && !rewrites.has(path) ? undefined : await (() => {
      const read = new Promise<FileRecord | undefined>((resolve, reject) => {
        const request = store.get(path)
        request.onsuccess = () => resolve(request.result as FileRecord | undefined)
        request.onerror = () => reject(request.error ?? new Error('Die Notiz konnte nicht gelesen werden.'))
      })
      rewrites.set(path, read)
      const forget = () => { if (rewrites.get(path) === read) rewrites.delete(path) }
      // After the write below, which follows the read without a pause.
      void read.then(() => queueMicrotask(forget), forget)
      return read
    })()
    if (expect && stored && !expect.includes(noteTextFingerprint(stripFamdPayload(stored.content)))) {
      files.set(path, stored)
      cachedTree = null
      await done
      throw new Error(`NOTE_STALE: ${fileName(path)} holds a version this tab has not seen.`)
    }
    const existing = stored ?? files.get(path)
    const content = change(existing?.content)
    if (content === null) {
      if (stored) files.set(path, stored)
      await done
      return existing
    }
    const record: FileRecord = { path, content, modifiedAt: new Date().toISOString() }
    store.put(record)
    files.set(path, record)
    cachedTree = null
    try {
      await done
    } catch (error) {
      if (files.get(path) === record) {
        if (existing) files.set(path, existing)
        else files.delete(path)
        cachedTree = null
      }
      throw error
    }
    scheduleServerBackup()
    return record
  }

  const writeMany = async (storeNames: StoreName[], operation: (stores: Map<StoreName, IDBObjectStore>) => void, queueBackup = true) => {
    const transaction = database.transaction(storeNames, 'readwrite')
    const done = transactionDone(transaction)
    operation(new Map(storeNames.map((name) => [name, transaction.objectStore(name)])))
    await done
    if (queueBackup) scheduleServerBackup()
  }

  const setMeta = (key: string, value: unknown, queueBackup = true) => write('meta', (store) => { store.put({ key, value } satisfies MetaRecord) }, queueBackup)

  // The page statistics of a note that was only looked at stay in this browser: they are no change of the note (webNoteSave.ts).
  // A PDF and a note of one name share the key: only the one that `X.famd` stands for has them.
  const holdsStats = (notePath: string) => famdOwners.shows(resolveStored(notePath, true)).catch(() => false)
  const keepNoteStats = async (notePath: string, stats: unknown) => {
    if (await holdsStats(notePath)) await write('meta', (store) => { store.put({ key: noteStatsKey(notePath), value: stats } satisfies MetaRecord) }, false)
  }
  const readNoteStats = async (notePath: string, inNote: PageStats | null | undefined) => {
    if (!await holdsStats(notePath)) return inNote ?? null
    const row = await requestResult(database.transaction('meta', 'readonly').objectStore('meta').get(noteStatsKey(notePath)) as IDBRequest<MetaRecord | undefined>)
    return laterStats(inNote, row?.value)
  }
  /** What there is to say of a note without a `.famd`: its statistics, as on the desktop. */
  const statisticsAlone = async (notePath: string) => {
    let inNote: PageStats | undefined
    try { inNote = parseFamd(files.get(resolveStored(notePath, true))?.content ?? '').payload?.pageStats } catch { /* the ones of this browser */ }
    const pageStats = await readNoteStats(notePath, inNote)
    return pageStats ? { ink: null, pageStats, paperStyle: null, noteLinks: [], noteBackups: [], textFields: [], annotations: [] } : null
  }
  const moveNoteStats = async (from: string, to: string) => {
    const rows = await requestResult(database.transaction('meta', 'readonly').objectStore('meta')
      .getAll(IDBKeyRange.bound(NOTE_STATS_PREFIX, `${NOTE_STATS_PREFIX}\uffff`)) as IDBRequest<MetaRecord[]>)
    const moves = rows.flatMap((row) => { const key = movedNoteStatsKey(row.key, from, to); return key === null || key === row.key ? [] : [{ row, key }] })
    if (moves.length) await write('meta', (store) => { for (const { row, key } of moves) { store.delete(row.key); store.put({ ...row, key }) } }, false)
  }

  /** Keeps `content` among the versions of a note for good, unless it is there already. Rejects when it could not be written. */
  const keepForGood = async (logical: string, content: string) => {
    if (noteHistory.get(logical)?.some((version) => version.kept && version.content === content)) return
    const createdAt = new Date().toISOString()
    const version: NoteVersion = { id: `${createdAt}-${Math.random().toString(36).slice(2, 8)}`, createdAt, content, bytes: textBytes(content), tier: 'week', ext: '.md', kept: true }
    await setMeta(`${NOTE_VERSION_PREFIX}${version.id}`, { path: logical, ...version }, false)
    noteHistory.set(logical, [...noteHistory.get(logical) ?? [], version])
  }
  const moveKeptVersions = async (from: string, to: string) => {
    for (const [path, list] of [...noteHistory]) {
      const kept = path === from || path.startsWith(`${from}/`) ? list.filter((version) => version.kept) : []
      if (!kept.length) continue
      const next = `${to}${path.slice(from.length)}`
      await write('meta', (store) => { for (const version of kept) store.put({ key: `${NOTE_VERSION_PREFIX}${version.id}`, value: { path: next, ...version } } satisfies MetaRecord) }, false)
      noteHistory.set(path, list.filter((version) => !version.kept))
      noteHistory.set(next, [...noteHistory.get(next) ?? [], ...kept])
    }
  }

  const retargetPdfOcr = async (from: string, to: string | null) => {
    const moves: Array<{ from: string; doc: PdfOcrCache | null }> = []
    for (const [stored, doc] of pdfOcr) {
      const exact = stored === from
      const nested = stored.startsWith(`${from}/`)
      if (!exact && !nested) continue
      moves.push({
        from: stored,
        doc: to === null ? null : { ...doc, path: exact ? to : `${to}${stored.slice(from.length)}` },
      })
    }
    if (!moves.length) { await retargetPageText(from, to); return }
    await write('meta', (store) => {
      for (const move of moves) {
        store.delete(`pdf-ocr:${move.from}`)
        if (move.doc) store.put({ key: `pdf-ocr:${move.doc.path}`, value: move.doc } satisfies MetaRecord)
      }
    })
    for (const move of moves) {
      pdfOcr.delete(move.from)
      if (move.doc) pdfOcr.set(move.doc.path, move.doc)
    }
    await retargetPageText(from, to)
  }

  const retargetPageText = async (from: string, to: string | null) => {
    const moves: Array<{ from: string; record: PageTextRecord | null }> = []
    for (const [stored, record] of pageText) {
      const exact = stored === from
      if (!exact && !stored.startsWith(`${from}/`)) continue
      moves.push({ from: stored, record: to === null ? null : { ...record, path: exact ? to : `${to}${stored.slice(from.length)}` } })
    }
    if (!moves.length) return
    await write('meta', (store) => {
      for (const move of moves) {
        store.delete(`page-text:${move.from}`)
        if (move.record) store.put({ key: `page-text:${move.record.path}`, value: move.record } satisfies MetaRecord)
      }
    })
    for (const move of moves) {
      pageText.delete(move.from)
      if (move.record) pageText.set(move.record.path, move.record)
    }
  }

  const initialize = async () => {
    database = await openDatabase()
    const metaTransaction = database.transaction('meta', 'readonly')
    const initialized = await requestResult(metaTransaction.objectStore('meta').get('initialized') as IDBRequest<MetaRecord | undefined>)
    if (!initialized) {
      const now = new Date().toISOString()
      await writeMany(['meta', 'files', 'folders'], (stores) => {
        stores.get('meta')!.put({ key: 'initialized', value: true } satisfies MetaRecord)
        stores.get('meta')!.put({ key: 'settings', value: { ...localizedDefaults } } satisfies MetaRecord)
        stores.get('meta')!.put({ key: 'onboardingComplete', value: false } satisfies MetaRecord)
        const inbox = english ? 'Inbox' : 'Eingang'
        const welcome = english ? 'Welcome.md' : 'Willkommen.md'
        stores.get('folders')!.put({ path: inbox, color: '#6b7280' } satisfies FolderRecord)
        stores.get('files')!.put({ path: welcome, content: initialFiles[welcome], modifiedAt: now } satisfies FileRecord)
      })
    }

    const transaction = database.transaction(STORES, 'readonly')
    const [metaRows, storedFileRows, folderRows, assetRows, drawingRows, worksheetRows] = await Promise.all([
      requestResult(transaction.objectStore('meta').getAll() as IDBRequest<MetaRecord[]>),
      requestResult(transaction.objectStore('files').getAll() as IDBRequest<FileRecord[]>),
      requestResult(transaction.objectStore('folders').getAll() as IDBRequest<FolderRecord[]>),
      requestResult(transaction.objectStore('assets').getAll() as IDBRequest<AssetRecord[]>),
      requestResult(transaction.objectStore('drawings').getAll() as IDBRequest<DrawingLibraryDocument[]>),
      requestResult(transaction.objectStore('worksheets').getAll() as IDBRequest<WorksheetDocument[]>),
    ])
    const repairTimestamp = new Date().toISOString()
    const fileRows = storedFileRows.map((row) => {
      const content = repairBrowserWelcomeMarkdown(row.path, row.content)
      return content === row.content ? row : { ...row, content, modifiedAt: repairTimestamp }
    })
    const repairedWelcomeRows = fileRows.filter((row, index) => row.content !== storedFileRows[index].content)
    if (repairedWelcomeRows.length) {
      const repairTransaction = database.transaction('files', 'readwrite')
      const repairStore = repairTransaction.objectStore('files')
      repairedWelcomeRows.forEach((row) => repairStore.put(row satisfies FileRecord))
      await transactionDone(repairTransaction)
    }
    const meta = new Map(metaRows.map((row) => [row.key, row.value]))
    const savedSettings = meta.get('settings')
    settings = { ...localizedDefaults, ...(isRecord(savedSettings) ? savedSettings : {}) }
    if (settings.experimentalHandwritingToTextSeenVersion !== WEB_VERSION) {
      settings = {
        ...settings,
        experimentalHandwritingToText: false,
        experimentalHandwritingToTextSeenVersion: WEB_VERSION,
      }
      await setMeta('settings', settings)
    }
    serverBackup = storedServerBackup(meta.get('serverBackup'))
    serverBackupRuntimeStatus = serverBackup ? serverBackup.error ? 'error' : 'ready' : 'disabled'
    onboardingComplete = meta.get('onboardingComplete') === true
    const storedPaper = meta.get('notePaper')
    if (isRecord(storedPaper)) {
      Object.entries(storedPaper).forEach(([path, style]) => {
        if (isPaperStyle(style)) notePaper.set(path, style)
      })
    }
    const storedFileColors = meta.get('fileColors')
    if (isRecord(storedFileColors)) {
      Object.entries(storedFileColors).forEach(([path, color]) => {
        if (typeof color === 'string' && /^#[a-f0-9]{6}$/iu.test(color)) fileColors.set(path, color.toLowerCase())
      })
    }
    subjectBooks = parseSubjectBooks(meta.get('subjectBooks'))
    const storedStoryTimes = meta.get('storyAssetTimes')
    if (isRecord(storedStoryTimes)) {
      Object.entries(storedStoryTimes).forEach(([path, time]) => {
        if (typeof time === 'number' && Number.isFinite(time) && time > 0) storyTimes.set(path, time)
      })
    }
    folderLocations = sanitizeFolderLocationMap(meta.get('folderLocations'))
    const storedArriving = meta.get('syncArriving')
    // After a restart only the PDFs that are missing count, as on the desktop (electron/sync-arriving.cjs).
    if (Array.isArray(storedArriving)) famdOwners.setArriving(storedArriving.filter((path): path is string => typeof path === 'string' && /\.pdf$/iu.test(path)))
    fileRows.forEach((row) => files.set(row.path, row))
    folderRows.forEach((row) => folders.set(row.path, row))
    assetRows.forEach((row) => assets.set(row.path, row.value))
    drawingRows.forEach((row) => drawings.set(row.id, row))
    worksheetRows.forEach((row) => worksheets.set(row.id, row))
    // Read each archive's directory and manifest once (one at a time: a PDF note can be large). Nothing is written.
    for (const archivePath of [...assets.keys()]) if (WebArchiveStore.isArchivePath(archivePath)) await archives.index(archivePath)
    for (const [key, value] of meta) {
      if (key.startsWith('page-text:')) {
        const record = sanitizePageTextRecord(value)
        if (record && record.path === key.slice('page-text:'.length)) pageText.set(record.path, record)
        continue
      }
      if (key.startsWith(NOTE_VERSION_PREFIX) && isRecord(value)) {
        const { path, ...version } = value as unknown as NoteVersion & { path: string }
        noteHistory.set(path, [...noteHistory.get(path) ?? [], version])
        continue
      }
      if (!key.startsWith('pdf-ocr:')) continue
      const parsed = sanitizePdfOcrCache(value)
      const storedPath = key.slice('pdf-ocr:'.length)
      if (!parsed || parsed.path !== storedPath) continue
      pdfOcr.set(storedPath, parsed)
    }
    if (serverBackup?.automatic) window.setTimeout(scheduleServerBackup, 5_000)
  }

  const ready = initialize()

  const bootstrapData = (): BootstrapData => ({
    vaultPath: english ? 'Browser · this device' : 'Browser · dieses Gerät',
    vaultName: english ? 'My Web Vault' : 'Mein Web-Vault',
    settings: clone(settings),
    onboardingRequired: !onboardingComplete,
    starterSubjects: clone(starterSubjects),
    linuxRuntime: null,
  })

  const webTrash = createWebTrash()
  if (typeof window !== 'undefined') window.setTimeout(() => { void webTrash.purge().catch(() => undefined) }, 15_000)
  const storedExists = (candidate: string) => files.has(candidate) || folders.has(candidate) || (assets.has(candidate) && !candidate.startsWith('.fanotes/')) || archives.claims(candidate)
  /** Taken by an entry, or by the `.famd` this name would share with another note or PDF (desktop: companionNameTaken). */
  const nameTaken = (candidate: string) => {
    if (storedExists(candidate)) return true
    const companion = companionFamdPath(candidate)
    return Boolean(companion) && files.has(companion)
  }
  const resolveStored = (logical: string, allowMissing = false) => resolveWebStoredPath(folderLocations, logical, storedExists, allowMissing)
  const persistFolderLocations = () => setMeta('folderLocations', folderLocations)
  // Whose `X.famd` is while a PDF and a text note share a name (famdOwnerWeb.ts).
  const readableArchive = (archivePath: string) => {
    const info = archives.list().find((item) => item.archivePath === archivePath)
    if (!info || info.previewOnly) throw new Error('Das Archiv ist nicht lesbar.')
    return info
  }
  const famdOwners = createWebFamdOwners({
    files,
    assets,
    archiveText: async (archivePath) => {
      const info = readableArchive(archivePath)
      return info.kind === 'markdown' ? await archives.readText(info.logicalPath) ?? '' : null
    },
    pdfArchive: async (archivePath) => readableArchive(archivePath).kind === 'pdf',
    createFile: async (path, content) => {
      if (storedExists(path)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' })
      await rewriteRecord(path, (stored) => {
        if (stored !== undefined) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' })
        return content
      })
    },
  })
  /** The note's or PDF's own `X.famd`: none while it belongs to the other file of the name. */
  const localBackups = async (notePath: string): Promise<NoteBackupSnapshot[]> => {
    const row = await requestResult(database.transaction('meta', 'readonly').objectStore('meta').get(`note-backups:${notePath}`) as IDBRequest<MetaRecord | undefined>)
    return parseNoteBackups(row?.value)
  }
  const ownFamd = async (notePath: string) => (await famdOwners.shows(resolveStored(notePath, true)) ? files.get(companionNotePath(notePath, '.famd')) : undefined)
  /** Archive notes are read-only in the browser: every write to one of their paths (or to the legacy file beside it) is refused. */
  const refuseArchiveWrite = (path: string) => {
    if (archives.claims(path)) throw new Error(WEB_ARCHIVE_READ_ONLY_MESSAGE)
  }
  /** Renaming, moving or trashing a folder moves or deletes what is in it; the browser never does that to an archive. */
  const refuseArchiveStructure = (path: string) => {
    if (archives.claims(path) || archives.containsArchive(path)) throw new Error(WEB_ARCHIVE_READ_ONLY_MESSAGE)
  }
  const archiveAssetUrls = new Map<string, string>()
  /** Object URLs of an archive's PDF and pictures are dropped when the archive changes (sync delivered a new version). */
  const dropArchiveUrls = () => {
    archiveAssetUrls.forEach((url) => URL.revokeObjectURL(url))
    archiveAssetUrls.clear()
  }
  const reindexArchive = async (archivePath: string) => {
    dropArchiveUrls()
    await archives.index(archivePath)
    cachedTree = null
  }
  const forgetArchive = (archivePath: string) => {
    dropArchiveUrls()
    archives.remove(archivePath)
    cachedTree = null
  }
  /** The bytes of a path that only an archive holds: a PDF note, or a picture or drawing record a note's markers point at. */
  const archiveBytes = async (path: string): Promise<Uint8Array | null> => {
    if (path.startsWith('.fanotes/')) return archives.readSharedFile(path)
    const found = archives.find(path)
    if (!found) return null
    if (found.role === 'story-file') return archives.readStoryFile(path)
    return archives.readPdf(path)
  }
  const archiveMime = (path: string) => (/\.pdf$/iu.test(path) ? 'application/pdf' : /\.png$/iu.test(path) ? 'image/png' : /\.jpe?g$/iu.test(path) ? 'image/jpeg' : /\.webp$/iu.test(path) ? 'image/webp' : /\.gif$/iu.test(path) ? 'image/gif' : 'application/octet-stream')
  const archiveEntryOf = (info: WebArchiveInfo): VaultEntry => ({
    name: fileName(info.logicalPath), relativePath: info.logicalPath, kind: 'file', extension: info.extension,
    modifiedAt: info.modifiedAt, size: info.size, archivePath: info.archivePath, ...colorOf(info.logicalPath),
  })

  const ARCHIVE_ID = /^[a-z0-9][a-z0-9_-]{2,80}$/iu
  /** A drawing-library record that only an archive holds (`assets/<id>.json`), shaped like the browser's own. */
  const archivedDrawing = async (id: string): Promise<DrawingLibraryDocument | null> => {
    if (!ARCHIVE_ID.test(id)) return null
    const dataRelativePath = `.fanotes/assets/${id}.json`
    const bytes = await archives.readSharedFile(dataRelativePath)
    if (!bytes) return null
    const drawingJson = new TextDecoder().decode(bytes)
    let title = id
    let updatedAt = new Date(0).toISOString()
    try {
      const parsed = JSON.parse(drawingJson) as { title?: unknown; updatedAt?: unknown }
      if (typeof parsed.title === 'string' && parsed.title.trim()) title = parsed.title.trim().slice(0, 120)
      if (typeof parsed.updatedAt === 'string' && Number.isFinite(Date.parse(parsed.updatedAt))) updatedAt = parsed.updatedAt
    } catch { /* shown verbatim */ }
    return { id, title, updatedAt, imageRelativePath: `.fanotes/assets/${id}.png`, dataRelativePath, drawingJson }
  }
  /** A worksheet record that only an archive holds (`pictures/<id>.json`; its picture is `pictures/<id>.<ext>`). */
  const archivedWorksheet = async (id: string): Promise<WorksheetDocument | null> => {
    if (!ARCHIVE_ID.test(id)) return null
    const bytes = await archives.readSharedFile(`.fanotes/worksheets/${id}.json`)
    if (!bytes) return null
    try {
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) as WorksheetDocument
      return parsed && parsed.id === id && parsed.schemaVersion === 1 && Array.isArray(parsed.textBoxes) ? parsed : null
    } catch {
      return null
    }
  }

  const logicalResult = (logical: string, storedResult: string) => [parentPath(logical), fileName(storedResult)].filter(Boolean).join('/')

  const colorOf = (path: string) => {
    const color = fileColors.get(path)
    return color ? { color } : {}
  }

  const buildTree = () => {
    if (cachedTree) return clone(cachedTree)
    const root: VaultEntry[] = []
    const directories = new Map<string, VaultEntry[]>([['', root]])
    const insideStory = (path: string) => /\.story(?:\/|$)/iu.test(path)
    ;[...folders.values()].sort((a, b) => a.path.localeCompare(b.path, getUiLanguage())).forEach((folder) => {
      if (isPlaceholderDescendant(folder.path, folderLocations)) return
      if (insideStory(folder.path)) return
      const children: VaultEntry[] = []
      directories.set(folder.path, children)
      const entry: VaultEntry = { name: fileName(folder.path), relativePath: folder.path, kind: 'folder', color: folder.color, children }
      ;(directories.get(parentPath(folder.path)) ?? root).push(entry)
    })
    const hiddenFamd = new Set<string>()
    // A .famd is only a companion of a note or PDF in its own folder.
    const owners: string[] = []
    const famdPaths: string[] = []
    files.forEach((record) => {
      if (/\.(md|markdown)$/iu.test(record.path)) owners.push(record.path)
      else if (/\.famd$/iu.test(record.path)) famdPaths.push(record.path)
    })
    assets.forEach((_blob, path) => {
      if (!path.startsWith('.') && /\.pdf$/iu.test(path)) owners.push(path)
    })
    hiddenCompanionFamds(famdPaths, owners).forEach((path) => hiddenFamd.add(path))
    files.forEach((record) => {
      if (record.path === '.fanotes/recognition-model.json') return
      if (hiddenFamd.has(record.path)) return
      if (isPlaceholderDescendant(record.path, folderLocations)) return
      const extension = fileName(record.path).split('.').pop()?.toLocaleLowerCase('en-US') || 'md'
      const entry: VaultEntry = { name: fileName(record.path), relativePath: record.path, kind: 'file', extension, modifiedAt: record.modifiedAt, size: textBytes(record.content), ...colorOf(record.path) }
      ;(directories.get(parentPath(record.path)) ?? root).push(entry)
    })
    // Writing-mode projects: a `.story` folder (record or synced files) is one document.
    const stories = new Set<string>()
    folders.forEach((folder) => { if (/\.story$/iu.test(folder.path)) stories.add(folder.path) })
    assets.forEach((_blob, path) => { const match = /^(.+?\.story)\/story\.json$/iu.exec(path); if (match) stories.add(match[1]) })
    stories.forEach((path) => {
      if (isPlaceholderDescendant(path, folderLocations)) return
      ;(directories.get(parentPath(path)) ?? root).push({ name: fileName(path), relativePath: path, kind: 'file', extension: 'story', ...colorOf(path) })
    })
    assets.forEach((blob, path) => {
      if (path.startsWith('.') || !/\.pdf$/iu.test(path)) return
      if (isPlaceholderDescendant(path, folderLocations)) return
      if (/\.story\//iu.test(path)) return
      const entry: VaultEntry = { name: fileName(path), relativePath: path, kind: 'file', extension: 'pdf', size: blob.size, ...colorOf(path) }
      ;(directories.get(parentPath(path)) ?? root).push(entry)
    })
    // `.fanote` notes appear under their logical names (A/X.fanote -> A/X.md, .famd, .pdf or .story), read-only.
    const archiveInfos = archives.list()
    archiveInfos.forEach((info) => {
      if (isPlaceholderDescendant(info.logicalPath, folderLocations)) return
      ;(directories.get(parentPath(info.logicalPath)) ?? root).push(archiveEntryOf(info))
    })
    const listStored = (parent: string): VaultEntry[] => {
      const items: VaultEntry[] = []
      folders.forEach((folder) => {
        if (parentPath(folder.path) !== parent) return
        items.push({ name: fileName(folder.path), relativePath: folder.path, kind: 'folder', color: folder.color, children: [] })
      })
      files.forEach((record) => {
        if (record.path === '.fanotes/recognition-model.json' || hiddenFamd.has(record.path) || parentPath(record.path) !== parent) return
        const extension = fileName(record.path).split('.').pop()?.toLocaleLowerCase('en-US') || 'md'
        items.push({ name: fileName(record.path), relativePath: record.path, kind: 'file', extension, modifiedAt: record.modifiedAt, size: textBytes(record.content), ...colorOf(record.path) })
      })
      assets.forEach((blob, path) => {
        if (path.startsWith('.') || !/\.pdf$/iu.test(path) || parentPath(path) !== parent) return
        items.push({ name: fileName(path), relativePath: path, kind: 'file', extension: 'pdf', size: blob.size, ...colorOf(path) })
      })
      archiveInfos.forEach((info) => { if (parentPath(info.logicalPath) === parent) items.push(archiveEntryOf(info)) })
      return items
    }
    applyFolderLocations(root, folderLocations, listStored)
    const sort = (entries: VaultEntry[]) => entries.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name, getUiLanguage()) : a.kind === 'folder' ? -1 : 1).forEach((entry) => { if (entry.children) sort(entry.children) })
    sort(root)
    cachedTree = root
    return clone(root)
  }

  const persistNotePaper = () => setMeta('notePaper', Object.fromEntries(notePaper))

  const remapFileColors = async (from: string, to: string | null) => {
    let changed = false
    for (const [path, color] of [...fileColors.entries()]) {
      if (path !== from && !path.startsWith(`${from}/`)) continue
      fileColors.delete(path)
      if (to !== null) fileColors.set(path === from ? to : `${to}${path.slice(from.length)}`, color)
      changed = true
    }
    if (changed) await setMeta('fileColors', Object.fromEntries(fileColors))
  }

  // Per-note settings follow the note: paper style and tree colour.
  /** Entry -> its companions that were there when its rename, move or trash began. */
  const leavingWith = new Map<string, string[]>()
  const rememberCompanions = (logical: string) => {
    const own = /^(.*)\.(md|markdown|pdf|famd)$/iu.exec(logical)
    const names = !own ? [] : own[2].toLowerCase() === 'famd' ? [`${own[1]}.md`, `${own[1]}.markdown`] : [`${own[1]}.famd`]
    if (leavingWith.size > 200) leavingWith.clear()
    leavingWith.set(logical, names.filter((candidate) => files.has(resolveStored(candidate, true))))
  }
  const remapNotePaper = async (from: string, to: string | null, withStats = true) => {
    await remapFileColors(from, to)
    if (to !== null && to !== from) await moveKeptVersions(from, to)
    const kept = to === null || to === from ? [] : await localBackups(from)
    if (to !== null && kept.length) {
      await setMeta(`note-backups:${to}`, [...await localBackups(to), ...kept].map((item) => ({ ...item, notePath: to })), false)
      await setMeta(`note-backups:${from}`, [], false)
    }
    // Not when it goes to the trash: it may come back. Nor when `X.famd` stays with the other file of the name.
    if (to !== null && withStats) await moveNoteStats(from, to)
    const next = new Map<string, PaperStyle>()
    let changed = false
    notePaper.forEach((style, path) => {
      if (path === from || path.startsWith(`${from}/`)) {
        changed = true
        if (to !== null) next.set(path === from ? to : `${to}${path.slice(from.length)}`, style)
        return
      }
      next.set(path, style)
    })
    if (!changed) return
    notePaper.clear()
    next.forEach((style, path) => notePaper.set(path, style))
    await persistNotePaper()
  }

  // A free name also leaves the `.famd` of a same-stem note or PDF alone (nameTaken), like desktop.
  const uniquePath = (preferred: string, kind: 'file' | 'folder' | 'pdf') => uniqueVaultPath(preferred, kind, nameTaken)

  const refreshUpdate = async () => {
    updateState = { ...updateState, status: 'checking', checkedAt: new Date().toISOString(), error: null, block: null }
    try {
      const response = await fetch('/api/release', { headers: { Accept: 'application/json' }, cache: 'no-store' })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const release = await response.json() as { version?: unknown; releasedAt?: unknown; changes?: unknown }
      const latest = typeof release.version === 'string' ? release.version : WEB_VERSION
      updateState = {
        ...updateState,
        status: latest === WEB_VERSION ? 'up-to-date' : 'available',
        latestVersion: latest,
        publishedAt: typeof release.releasedAt === 'string' ? release.releasedAt : null,
        releaseNotes: Array.isArray(release.changes) ? release.changes.filter((item): item is string => typeof item === 'string').slice(0, 10) : [],
        checkedAt: new Date().toISOString(),
      }
    } catch (error) {
      updateState = { ...updateState, status: 'error', error: `Die Web-Version konnte nicht geprüft werden: ${error instanceof Error ? error.message : 'Netzwerkfehler'}` }
    }
    return clone(updateState)
  }

  const backupAuthorization = (credential = serverBackup) => {
    if (!credential) throw new Error('Das Server-Backup ist auf diesem Gerät nicht eingerichtet.')
    return `FaNotes ${credential.id}.${credential.secret}`
  }

  const backupFetch = async (path: string, init: RequestInit = {}, credential = serverBackup) => {
    const headers = new Headers(init.headers)
    headers.set('Accept', 'application/json')
    if (credential) headers.set('Authorization', backupAuthorization(credential))
    const response = await fetch(path, { ...init, headers, cache: 'no-store', credentials: 'omit', referrerPolicy: 'same-origin' })
    if (!response.ok) {
      let message = `Server-Backup fehlgeschlagen (HTTP ${response.status}).`
      try {
        const body = await response.json() as { error?: unknown }
        if (typeof body.error === 'string' && body.error.length <= 500) message = body.error
      } catch { /* The generic status message is intentionally used. */ }
      throw new Error(message)
    }
    return response
  }

  const persistServerBackup = async () => {
    if (serverBackup) await setMeta('serverBackup', serverBackup, false)
    else await write('meta', (store) => { store.delete('serverBackup') }, false)
  }

  const performServerBackup = async (): Promise<ServerBackupState> => {
    await ready
    if (!serverBackup) throw new Error('Das Server-Backup ist nicht eingerichtet.')
    serverBackupRuntimeStatus = 'syncing'
    serverBackup.error = null
    await persistServerBackup()
    try {
      const assetReferences: ServerAssetReference[] = []
      for (const [path, blob] of assets) {
        // `.fanote` archives travel through sync (they are not an image or PDF the backup format knows).
        if (WebArchiveStore.isArchivePath(path)) continue
        if (!SERVER_ASSET_MIME.has(blob.type)) throw new Error(`Die lokale Datei „${path}“ besitzt einen nicht unterstützten Typ.`)
        const sourceDigest = await sha256Blob(blob)
        const response = await backupFetch(`/api/v1/backups/assets/${sourceDigest}`, {
          method: 'PUT',
          headers: { 'Content-Type': blob.type },
          body: blob,
        })
        const uploaded = await response.json() as { digest?: unknown; size?: unknown; mimeType?: unknown }
        if (
          typeof uploaded.digest !== 'string' || !/^[a-f0-9]{64}$/u.test(uploaded.digest) ||
          !Number.isSafeInteger(uploaded.size) || Number(uploaded.size) <= 0 || uploaded.mimeType !== blob.type
        ) throw new Error('Der Backup-Server hat eine ungültige Datei-Bestätigung gesendet.')
        assetReferences.push({ path, digest: uploaded.digest, size: Number(uploaded.size), mimeType: blob.type })
      }

      const handwriting = await import('./handwritingDb')
      const [samples, labels, layouts] = await Promise.all([
        handwriting.getHandwritingSamples(),
        handwriting.getImportedLabels(),
        handwriting.getMathLayoutExamples(),
      ])
      const safeSettings = settingsForServerBackup(settings)
      const response = await backupFetch('/api/v1/backups/snapshot', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          schemaVersion: 1,
          files: [...files.values()],
          folders: [...folders.values()],
          assets: assetReferences,
          drawings: [...drawings.values()],
          worksheets: [...worksheets.values()],
          settings: safeSettings,
          onboardingComplete,
          training: { samples, labels, layouts },
        }),
      })
      const saved = await response.json() as { savedAt?: unknown; sizeBytes?: unknown }
      if (typeof saved.savedAt !== 'string' || !Number.isFinite(Date.parse(saved.savedAt)) || !Number.isSafeInteger(saved.sizeBytes)) {
        throw new Error('Der Backup-Server hat den Abschluss nicht eindeutig bestätigt.')
      }
      serverBackup.lastBackupAt = new Date(saved.savedAt).toISOString()
      serverBackup.sizeBytes = Math.max(0, Number(saved.sizeBytes))
      serverBackup.error = null
      serverBackupRuntimeStatus = 'ready'
      await persistServerBackup()
      return serverBackupState()
    } catch (error) {
      serverBackupRuntimeStatus = 'error'
      if (serverBackup) {
        serverBackup.error = error instanceof Error ? error.message : 'Das Server-Backup ist fehlgeschlagen.'
        await persistServerBackup().catch(() => undefined)
      }
      throw error
    }
  }

  syncServerBackupInternal = () => {
    if (!serverBackupRun) serverBackupRun = performServerBackup().finally(() => { serverBackupRun = null })
    return serverBackupRun
  }

  const connectServerBackup = async (recoveryCode: string) => {
    await ready
    const normalized = recoveryCode.trim()
    const match = RECOVERY_CODE_PATTERN.exec(normalized)
    if (!match) throw new Error('Der Wiederherstellungscode besitzt kein gültiges FaNotes-Format.')
    const candidate: StoredServerBackup = {
      schemaVersion: 1,
      id: match[1],
      secret: match[2],
      recoveryCode: normalized,
      automatic: false,
      lastBackupAt: null,
      sizeBytes: 0,
      error: null,
    }
    const response = await backupFetch('/api/v1/backups/status', { method: 'GET' }, candidate)
    const remote = await response.json() as { lastBackupAt?: unknown; sizeBytes?: unknown }
    candidate.lastBackupAt = typeof remote.lastBackupAt === 'string' && Number.isFinite(Date.parse(remote.lastBackupAt)) ? new Date(remote.lastBackupAt).toISOString() : null
    candidate.sizeBytes = Number.isSafeInteger(remote.sizeBytes) ? Math.max(0, Number(remote.sizeBytes)) : 0
    serverBackup = candidate
    serverBackupRuntimeStatus = 'ready'
    await persistServerBackup()
    return serverBackupState()
  }

  const restoreServerBackup = async (): Promise<ServerBackupState> => {
    await ready
    if (!serverBackup) throw new Error('Gib zuerst den Wiederherstellungscode ein.')
    serverBackupRuntimeStatus = 'syncing'
    try {
      const response = await backupFetch('/api/v1/backups/snapshot', { method: 'GET', headers: { Accept: 'application/vnd.fanotes.backup+json' } })
      const contentLength = Number(response.headers.get('content-length') || 0)
      if (contentLength > 128 * 1024 * 1024) throw new Error('Das Server-Backup überschreitet das sichere Wiederherstellungslimit.')
      const raw: unknown = await response.json()
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Das Server-Backup enthält keine gültigen FaNotes-Daten.')
      const snapshot = raw as {
        schemaVersion?: unknown
        files?: unknown
        folders?: unknown
        assets?: unknown
        drawings?: unknown
        worksheets?: unknown
        settings?: unknown
        onboardingComplete?: unknown
        training?: unknown
      }
      if (
        snapshot.schemaVersion !== 1 || !Array.isArray(snapshot.files) || snapshot.files.length > 10_000 ||
        !Array.isArray(snapshot.folders) || snapshot.folders.length > 10_000 || !Array.isArray(snapshot.assets) || snapshot.assets.length > 1_000 ||
        !Array.isArray(snapshot.drawings) || snapshot.drawings.length > 10_000 || !Array.isArray(snapshot.worksheets) || snapshot.worksheets.length > 10_000
      ) throw new Error('Das Server-Backup überschreitet die lokalen Sicherheitslimits.')

      const restoredFiles = snapshot.files.map((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Eine Notiz im Backup ist ungültig.')
        const row = entry as Partial<FileRecord>
        const path = normalizePath(row.path ?? '')
        if (!path.toLocaleLowerCase('en-US').endsWith('.md') || typeof row.content !== 'string' || textBytes(row.content) > MAX_NOTE_BYTES || typeof row.modifiedAt !== 'string' || !Number.isFinite(Date.parse(row.modifiedAt))) throw new Error('Eine Notiz im Backup ist ungültig.')
        return { path, content: row.content, modifiedAt: new Date(row.modifiedAt).toISOString() } satisfies FileRecord
      })
      const restoredFolders = snapshot.folders.map((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Ein Ordner im Backup ist ungültig.')
        const row = entry as Partial<FolderRecord>
        const path = normalizePath(row.path ?? '')
        if (row.color !== undefined && !/^#[a-f0-9]{6}$/iu.test(row.color)) throw new Error('Eine Ordnerfarbe im Backup ist ungültig.')
        return { path, ...(row.color ? { color: row.color } : {}) } satisfies FolderRecord
      })
      const restoredDrawings = snapshot.drawings as DrawingLibraryDocument[]
      const restoredWorksheets = snapshot.worksheets as WorksheetDocument[]
      const assetRows: AssetRecord[] = []
      for (const entry of snapshot.assets) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Eine Datei im Backup ist ungültig.')
        const reference = entry as Partial<ServerAssetReference>
        if (typeof reference.digest !== 'string' || !/^[a-f0-9]{64}$/u.test(reference.digest) || typeof reference.mimeType !== 'string' || !SERVER_ASSET_MIME.has(reference.mimeType) || !Number.isSafeInteger(reference.size) || Number(reference.size) <= 0) throw new Error('Eine Datei-Referenz im Backup ist ungültig.')
        const path = normalizePath(reference.path ?? '')
        const assetResponse = await backupFetch(`/api/v1/backups/snapshot/assets/${reference.digest}`, { method: 'GET', headers: { Accept: reference.mimeType } })
        const blob = await assetResponse.blob()
        if (blob.size !== reference.size || blob.type !== reference.mimeType || await sha256Blob(blob) !== reference.digest) throw new Error('Eine wiederhergestellte Datei hat die Integritätsprüfung nicht bestanden.')
        const extension = extensionForMime(blob.type)
        if (!extension || !await validWorksheetSignature(blob, extension)) throw new Error('Eine wiederhergestellte Datei stimmt nicht mit ihrem Format überein.')
        assetRows.push({ path, value: blob })
      }

      if (!snapshot.training || typeof snapshot.training !== 'object' || Array.isArray(snapshot.training)) throw new Error('Die Trainingsdaten im Backup sind ungültig.')
      const training = snapshot.training as { samples?: unknown; labels?: unknown; layouts?: unknown }
      if (!Array.isArray(training.samples) || !Array.isArray(training.labels) || !Array.isArray(training.layouts)) throw new Error('Die Trainingsdaten im Backup sind unvollständig.')
      const handwriting = await import('./handwritingDb')
      await handwriting.putHandwritingLabels(training.labels as Parameters<typeof handwriting.putHandwritingLabels>[0])
      await handwriting.putHandwritingSamples(training.samples as Parameters<typeof handwriting.putHandwritingSamples>[0])
      await handwriting.putMathLayoutExamples(training.layouts as Parameters<typeof handwriting.putMathLayoutExamples>[0])

      if (!snapshot.settings || typeof snapshot.settings !== 'object' || Array.isArray(snapshot.settings)) throw new Error('Die Einstellungen im Backup sind ungültig.')
      const restoredSettings = settingsAfterRestore(localizedDefaults, snapshot.settings as Partial<AppSettings>, settings)
      serverBackup.automatic = true
      serverBackup.error = null
      serverBackupSuppressed = true
      // The backup never holds `.fanote` archives (they travel through sync); a restore must not wipe them either.
      const keptArchives = [...assets].filter(([path]) => WebArchiveStore.isArchivePath(path) && !assetRows.some((row) => row.path === path)).map(([path, value]) => ({ path, value }))
      // ... and the backup's pre-conversion X.md/X.famd/X.pdf of a kept archive note must not come back beside it.
      const filesToRestore = dropRestoredShadows(archives, restoredFiles)
      const assetsToRestore = [...dropRestoredShadows(archives, assetRows), ...keptArchives]
      await writeMany([...STORES], (stores) => {
        stores.get('files')!.clear(); filesToRestore.forEach((row) => stores.get('files')!.put(row))
        stores.get('folders')!.clear(); restoredFolders.forEach((row) => stores.get('folders')!.put(row))
        stores.get('assets')!.clear(); assetsToRestore.forEach((row) => stores.get('assets')!.put(row))
        stores.get('drawings')!.clear(); restoredDrawings.forEach((row) => stores.get('drawings')!.put(row))
        stores.get('worksheets')!.clear(); restoredWorksheets.forEach((row) => stores.get('worksheets')!.put(row))
        stores.get('meta')!.put({ key: 'initialized', value: true } satisfies MetaRecord)
        stores.get('meta')!.put({ key: 'settings', value: restoredSettings } satisfies MetaRecord)
        stores.get('meta')!.put({ key: 'onboardingComplete', value: snapshot.onboardingComplete === true } satisfies MetaRecord)
        stores.get('meta')!.put({ key: 'serverBackup', value: serverBackup } satisfies MetaRecord)
      }, false)
      serverBackupRuntimeStatus = 'ready'
      window.setTimeout(() => location.reload(), 100)
      return serverBackupState()
    } catch (error) {
      serverBackupRuntimeStatus = 'error'
      serverBackup.error = error instanceof Error ? error.message : 'Das Server-Backup konnte nicht wiederhergestellt werden.'
      await persistServerBackup().catch(() => undefined)
      throw error
    } finally {
      serverBackupSuppressed = false
    }
  }

  return {
    platform: 'web',
    bootstrap: async () => { await ready; return bootstrapData() },
    reportRendererReady: () => undefined,
    completeOnboarding: async (subjects) => {
      await ready
      const selected = new Set(subjects)
      await writeMany(['meta', 'folders'], (stores) => {
        for (const subject of starterFolders) {
          if (selected.has(subject.name)) stores.get('folders')!.put({ path: subject.name, color: subject.color } satisfies FolderRecord)
        }
        stores.get('meta')!.put({ key: 'onboardingComplete', value: true } satisfies MetaRecord)
      })
      starterFolders.forEach((subject) => { if (selected.has(subject.name)) folders.set(subject.name, { path: subject.name, color: subject.color }) })
      onboardingComplete = true
      cachedTree = null
      void navigator.storage?.persist?.().catch(() => false)
      return bootstrapData()
    },
    selectVault: async () => { await ready; return bootstrapData() },
    getCachedTree: async () => { await ready; return buildTree() },
    getFastTree: async () => { await ready; return buildTree() },
    getTree: async () => { await ready; return buildTree() },
    entryMissing: async () => false,
    // Exactly what went along, as on the desktop: the handwriting that stays with the PDF is not marked as deleted for the sync.
    filesGoneWith: async (rawPath) => {
      const logical = normalizePath(rawPath)
      const had = leavingWith.get(logical)
      leavingWith.delete(logical)
      return had ? had.filter((candidate) => !files.has(resolveStored(candidate, true))) : null
    },
    famdOwner: async (rawPath, operation, copyTo) => {
      await ready
      const path = resolveStored(normalizePath(rawPath), true)
      if (operation) {
        const { follow } = await famdOwners.goesAlong(operation, path)
        const info = await famdOwners.info(path)
        const damaged = files.get(companionNotePath(path, '.famd'))?.content
        if (operation === 'duplicate' && copyTo && follow && info?.outcome === 'damaged' && damaged !== undefined) {
          const target = companionNotePath(resolveStored(normalizePath(copyTo), true), '.famd')
          await rewriteRecord(target, (stored) => (stored === undefined ? damaged : null))
        }
      }
      return famdOwners.info(path)
    },
    pdfOwnName: async (rawPath) => { await ready; return famdOwners.pdfNameFor(resolveStored(normalizePath(rawPath), true)) },
    readFile: async (rawPath) => {
      await ready
      const stored = resolveStored(normalizePath(rawPath), false)
      const record = files.get(stored)
      // The text of `X.famd` beside `X.pdf` is asked for as the PDF's: empty while it is the note's.
      if (record && /\.famd$/iu.test(stored) && !await famdOwners.shows(stored)) return ''
      if (!record) {
        const archived = await archives.readText(stored)
        if (archived !== null) return parseFamd(archived).markdown
        throw new Error('Die Notiz wurde im Browser-Vault nicht gefunden.')
      }
      return parseFamd(record.content).markdown
    },
    readNotePageStats: async (rawPath) => {
      await ready
      const logical = resolveStored(normalizePath(rawPath), false)
      const source = (await ownFamd(logical))?.content ?? files.get(logical)?.content
        ?? await archives.readText(companionNotePath(logical, '.famd')) ?? await archives.readText(logical) ?? ''
      let inNote: PageStats | undefined
      try { inNote = parseFamd(source).payload?.pageStats } catch { /* the ones of this browser */ }
      return readNoteStats(normalizePath(rawPath), inNote)
    },
    readAssetDataUrl: async (rawPath) => {
      await ready
      const path = resolveStored(normalizePath(rawPath), false)
      const blob = assets.get(path)
      if (!blob) {
        const shown = archiveAssetUrls.get(path)
        if (shown) return shown
        const bytes = await archiveBytes(path)
        if (!bytes) throw new Error('Die lokale Bild- oder PDF-Datei wurde nicht gefunden.')
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: archiveMime(path) }))
        archiveAssetUrls.set(path, url)
        return url
      }
      const previous = assetUrls.get(path)
      if (previous) return previous
      const url = URL.createObjectURL(blob)
      assetUrls.set(path, url)
      return url
    },
    readAssetBytes: async (rawPath) => {
      await ready
      const path = resolveStored(normalizePath(rawPath), false)
      const blob = assets.get(path)
      if (!blob) {
        const bytes = await archiveBytes(path)
        if (!bytes) throw new Error('Die lokale Bild- oder PDF-Datei wurde nicht gefunden.')
        return bytes
      }
      return new Uint8Array(await blob.arrayBuffer())
    },
    readRecognitionModel: async () => {
      await ready
      return files.get('.fanotes/recognition-model.json')?.content ?? null
    },
    writeRecognitionModel: async (content) => {
      await ready
      if (typeof content !== 'string' || textBytes(content) > 20_000_000) throw new Error('Das Handschriftmodell ist ungültig oder zu groß.')
      const path = '.fanotes/recognition-model.json'
      const record = { path, content, modifiedAt: new Date().toISOString() }
      await write('files', (store) => { store.put(record) })
      files.set(path, record)
      cachedTree = null
      return { modifiedAt: record.modifiedAt }
    },
    readPdfOcr: async (rawPath) => {
      await ready
      const path = resolveStored(normalizePath(rawPath), false)
      const doc = pdfOcr.get(path) ?? null
      const blob = assets.get(path)
      if (!doc || !blob || doc.size !== blob.size) return null
      return doc
    },
    writePdfOcr: async (payload: PdfOcrWrite) => {
      await ready
      const path = resolveStored(normalizePath(payload.path), false)
      const blob = assets.get(path)
      if (!blob || !/\.pdf$/iu.test(path)) throw new Error('Die PDF-Notiz wurde nicht gefunden.')
      if (payload.size !== blob.size) return null
      const pages = sanitizePdfOcrPages(payload.pages)
      if (!pages || !/^[a-f0-9]{8}$/u.test(payload.stamp)) throw new Error('Die lokale PDF-Texterkennung ist ungültig.')
      const doc: PdfOcrCache = {
        format: PDF_OCR_FORMAT,
        path,
        size: blob.size,
        mtimeMs: 0,
        stamp: payload.stamp,
        pages,
      }
      await setMeta(`pdf-ocr:${path}`, doc)
      pdfOcr.set(path, doc)
      return doc
    },
    readPageText: async (rawPath) => {
      await ready
      const path = resolveStored(normalizePath(rawPath), false)
      const blob = assets.get(path)
      if (!blob) return null
      const record = pageText.get(path) ?? null
      return record && record.size === blob.size ? record : null
    },
    writePageText: async (payload) => {
      await ready
      const path = resolveStored(normalizePath(payload?.path ?? ''), false)
      const blob = assets.get(path)
      if (!blob || !/\.pdf$/iu.test(path)) throw new Error('Die PDF-Notiz wurde nicht gefunden.')
      const record = sanitizePageTextRecord(payload)
      if (!record || record.path !== path || record.size !== blob.size) return null
      await setMeta(`page-text:${path}`, record)
      pageText.set(path, record)
      return record
    },
    writeFile: async (rawPath, content, guard) => {
      await ready
      const logical = normalizePath(rawPath)
      const path = resolveStored(logical, true)
      refuseArchiveWrite(path)
      const previous = files.get(path)
      if (!previous && !/\.famd$/iu.test(path)) throw new Error('Die Notiz wurde im Browser-Vault nicht gefunden.')
      if (typeof content !== 'string' || textBytes(content) > MAX_NOTE_BYTES) throw new Error('Die Notiz ist zu groß.')
      if (/\.famd$/iu.test(path)) {
        try { await famdOwners.beforeChange(path) } catch (error) {
          // The PDF of this name has no file of its own. Its page statistics are nobody's loss, anything else is refused.
          const sent = parseFamd(content)
          if (sent.markdown.trim() || sent.payload?.ink || (error as { famdOwner?: unknown }).famdOwner === undefined) throw error
          return { modifiedAt: previous?.modifiedAt ?? new Date().toISOString() }
        }
      }
      if (previous) {
        const nowMs = Date.now()
        const isFamd = snapshotExtension(logical) === '.famd'
        // Before the list is read: the sync can add a version meanwhile.
        const companion = isFamd || previous.content === content ? '' : ((await ownFamd(logical))?.content ?? '')
        const kept = retainSnapshots(noteHistory.get(logical) ?? [], nowMs)
        let next = kept
        if (previous.content !== content) {
          const last = kept.at(-1)
          const same = Boolean(last && last.content === previous.content && (last.companion ?? '') === companion)
          const tier = same ? null : nextSnapshotTier(kept, nowMs)
          if (!same && tier) {
            const createdAt = new Date(nowMs).toISOString()
            next = [...kept, {
              id: `${createdAt}-${Math.random().toString(36).slice(2, 8)}`,
              createdAt,
              content: previous.content,
              bytes: textBytes(previous.content),
              tier,
              ext: isFamd ? '.famd' : '.md',
              ...(companion ? { companion } : {}),
            }]
          }
        }
        noteHistory.set(logical, next)
      }
      const parser = { parseFamd, stripFamdPayload }
      // A version from the history brings a page that takes the place of the one inside the `.md`.
      if (previous?.content.includes('fanotes-famd') && !/\.famd$/iu.test(path) && textSaveOf(path, previous.content, content) === 'into' && blockGoes(previous.content, content, parser, 0)) await keepForGood(logical, previous.content)
      // A `.famd`, and an older `.md` with its handwriting inside, hold more than the text that is saved here.
      const saving = rewriteRecord(path, (stored) => {
        const how = textSaveOf(path, stored, content)
        if (how === 'beside') return textBesideBlock(stored ?? '', stripFamdPayload(content), parser)
        return how === 'nothing' ? null : how === 'into' ? famdWithText(stored ?? '', content) : content
      }, guard?.expect)
      // Begun beside it, not after: a page that is closing has no time for a second step. A failure costs statistics only.
      const stats = parseFamd(content).payload?.pageStats
      const [saved] = await Promise.all([saving, stats ? keepNoteStats(logical, stats).catch(() => undefined) : undefined])
      // A PDF that was only looked at has no record of its own.
      return { modifiedAt: saved?.modifiedAt ?? '' }
    },
    listNoteHistory: async (rawPath) => {
      await ready
      const key = normalizePath(rawPath)
      if (/\.famd$/iu.test(key) && !await famdOwners.shows(resolveStored(key, true))) return []
      const kept = retainSnapshots(noteHistory.get(key) ?? [], Date.now())
      noteHistory.set(key, kept)
      return [...kept].reverse().map(({ id, createdAt, bytes }) => ({ id, createdAt, bytes }))
    },
    readNoteHistory: async (rawPath, snapshotId) => {
      await ready
      const entry = (noteHistory.get(normalizePath(rawPath)) ?? []).find((item) => item.id === snapshotId)
      if (!entry) throw new Error('Dieser Verlaufseintrag existiert nicht mehr.')
      return { id: entry.id, createdAt: entry.createdAt, content: entry.content, ...(entry.companion ? { companion: entry.companion } : {}) }
    },
    exportNotePdf: async () => {
      document.documentElement.classList.add('is-printing')
      try {
        window.print()
      } finally {
        window.setTimeout(() => document.documentElement.classList.remove('is-printing'), 800)
      }
      return { filePath: 'print' }
    },
    createNote: async (rawParent, rawPreferredName, options) => {
      await ready
      const parent = typeof rawParent === 'string' && rawParent.trim() ? normalizePath(rawParent) : ''
      if (parent && !folders.has(parent) && !folders.has(resolveStored(parent, false))) throw new Error('Der Zielordner wurde nicht gefunden.')
      const physicalParent = contentDirectory(folderLocations, parent, (candidate) => folders.has(candidate))
      if (physicalParent && !folders.has(physicalParent)) throw new Error('Der verknüpfte Ordner wurde nicht gefunden.')
      const preferredName = typeof rawPreferredName === 'string' && rawPreferredName.trim()
        ? rawPreferredName
        : english ? 'Untitled Note' : 'Unbenannte Notiz'
      const name = safeSegment(preferredName.replace(/\.md$/iu, ''), english ? 'Untitled Note' : 'Unbenannte Notiz')
      const roots = contentRoots(folderLocations, parent)
      const taken = (candidateName: string) => roots.some((root) => nameTaken([root, candidateName].filter(Boolean).join('/')))
      let chosen = `${name}.md`
      if (taken(chosen)) {
        if (options?.exact) throw new Error(`EEXIST: ${chosen}`)
        let index = 2
        while (taken(`${name} ${index}.md`)) index += 1
        chosen = `${name} ${index}.md`
      }
      const path = [physicalParent, chosen].filter(Boolean).join('/')
      const logicalPath = [parent, chosen].filter(Boolean).join('/')
      const record = { path, content: `# ${name}\n\n`, modifiedAt: new Date().toISOString() }
      await write('files', (store) => { store.put(record) })
      // A new note does not go on with the statistics of a deleted one of its name.
      await write('meta', (store) => { store.delete(noteStatsKey(logicalPath)) }, false).catch(() => undefined)
      files.set(path, record)
      cachedTree = null
      return { relativePath: logicalPath, entry: { name: chosen, relativePath: logicalPath, kind: 'file', extension: 'md', modifiedAt: record.modifiedAt, size: textBytes(record.content) } }
    },
    createFolder: async (rawParent = '', preferredName = english ? 'New Folder' : 'Neuer Ordner') => {
      await ready
      const parent = rawParent ? normalizePath(rawParent) : ''
      if (parent && !folders.has(parent) && !folders.has(resolveStored(parent, false))) throw new Error('Der Zielordner wurde nicht gefunden.')
      const physicalParent = contentDirectory(folderLocations, parent, (candidate) => folders.has(candidate))
      if (physicalParent && !folders.has(physicalParent)) throw new Error('Der verknüpfte Ordner wurde nicht gefunden.')
      const name = safeSegment(preferredName, english ? 'New Folder' : 'Neuer Ordner')
      const roots = contentRoots(folderLocations, parent)
      const taken = (candidateName: string) => roots.some((root) => storedExists([root, candidateName].filter(Boolean).join('/')))
      let chosen = name
      if (taken(chosen)) {
        let index = 2
        while (taken(`${name} ${index}`)) index += 1
        chosen = `${name} ${index}`
      }
      const path = [physicalParent, chosen].filter(Boolean).join('/')
      const logicalPath = [parent, chosen].filter(Boolean).join('/')
      const record = { path }
      await write('folders', (store) => { store.put(record) })
      folders.set(path, record)
      cachedTree = null
      return { relativePath: logicalPath, entry: { name: chosen, relativePath: logicalPath, kind: 'folder', children: [] } }
    },
    setFolderColor: async (rawPath, color) => {
      await ready
      const logical = normalizePath(rawPath)
      const path = folders.has(logical) ? logical : resolveStored(logical, false)
      const current = folders.get(path)
      if (!current) throw new Error('Der Ordner wurde nicht gefunden.')
      if (color !== null && !/^#[a-f0-9]{6}$/iu.test(color)) throw new Error('Die Ordnerfarbe ist ungültig.')
      const record = { path, ...(color ? { color } : {}) }
      await write('folders', (store) => { store.put(record) })
      folders.set(path, record)
      cachedTree = null
      return { color }
    },
    storyRead: async (rawPath) => {
      await ready
      const path = normalizePath(rawPath)
      if (!STORY_FILE.test(path)) throw new Error('Nur Dateien in einem .story-Ordner.')
      const blob = assets.get(path)
      if (blob) return blob.text()
      const archived = await archives.readStoryFile(path)
      return archived ? new TextDecoder().decode(archived) : null
    },
    storyWrite: async (rawPath, content) => {
      await ready
      const path = normalizePath(rawPath)
      const match = STORY_FILE.exec(path)
      if (!match) throw new Error('Nur Dateien in einem .story-Ordner.')
      refuseArchiveWrite(match[1])
      if (typeof content !== 'string' || content.length > 16 * 1024 * 1024) throw new Error('Der Inhalt ist ungültig oder zu gross.')
      if (path.toLowerCase().endsWith('.json')) JSON.parse(content)
      const blob = new Blob([content], { type: path.endsWith('.md') ? 'text/markdown' : 'application/json' })
      await write('assets', (store) => { store.put({ path, value: blob } satisfies AssetRecord) })
      const previous = assetUrls.get(path)
      if (previous) { URL.revokeObjectURL(previous); assetUrls.delete(path) }
      assets.set(path, blob)
      storyTimes.set(path, Math.max(Date.now(), (storyTimes.get(path) ?? 0) + 1))
      await setMeta('storyAssetTimes', Object.fromEntries(storyTimes), false)
      cachedTree = null
    },
    storyList: async (rawPath) => {
      await ready
      const story = normalizePath(rawPath)
      if (!/\.story$/iu.test(story)) throw new Error('Kein .story-Ordner.')
      const archivedFiles = archives.storyFiles(story)
      if (archivedFiles) return archivedFiles
      return [...assets.keys()].filter((path) => path.startsWith(`${story}/`)).map((path) => path.slice(story.length + 1))
    },
    storyCreate: async (rawParent, name) => {
      await ready
      const parent = rawParent ? normalizePath(rawParent) : ''
      const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, ' ').trim() || 'Geschichte.story'
      if (!/\.story$/iu.test(clean)) throw new Error('Ein Geschichten-Ordner endet auf .story.')
      const taken = (candidate: string) => folders.has(candidate) || files.has(candidate) || archives.claims(candidate) || [...assets.keys()].some((path) => path === candidate || path.startsWith(`${candidate}/`))
      const base = clean.replace(/\.story$/iu, '')
      let chosen = [parent, clean].filter(Boolean).join('/')
      for (let index = 2; taken(chosen); index += 1) chosen = [parent, `${base} ${index}.story`].filter(Boolean).join('/')
      const record = { path: chosen }
      await write('folders', (store) => { store.put(record) })
      folders.set(chosen, record)
      cachedTree = null
      return chosen
    },
    setFileColor: async (rawPath, color) => {
      await ready
      const path = normalizePath(rawPath)
      if (!files.has(path) && !archives.find(path) && !(assets.has(path) && /\.pdf$/iu.test(path) && !path.startsWith('.'))) throw new Error('Das Dokument wurde nicht gefunden.')
      if (color !== null && !/^#[a-f0-9]{6}$/iu.test(color)) throw new Error('Die Dokumentfarbe ist ungültig.')
      if (color) fileColors.set(path, color.toLowerCase())
      else fileColors.delete(path)
      await setMeta('fileColors', Object.fromEntries(fileColors))
      cachedTree = null
      return { color: color?.toLowerCase() ?? null }
    },
    getFolderLocations: async (rawPath) => {
      await ready
      const logical = normalizePath(rawPath)
      const path = folders.has(logical) ? logical : resolveStored(logical, false)
      if (!folders.has(path)) throw new Error('Der Ordner wurde nicht gefunden.')
      return { paths: [...(folderLocations[logical] ?? [])] }
    },
    pickFolderLocation: async () => null,
    setFolderLocations: async (rawPath, rawPaths, moveContents) => {
      await ready
      const logical = normalizePath(rawPath)
      if (!folders.has(logical)) throw new Error('Der Ordner wurde nicht gefunden.')
      const validated = validateWebFolderPaths(logical, rawPaths, folderLocations, (candidate) => folders.has(candidate), normalizePath)
      const nextCount = Object.keys(folderLocations).filter((key) => key !== logical).length + (validated.length ? 1 : 0)
      if (nextCount > 200) throw new Error('Zu viele Ordnerpfade.')
      const previous = folderLocations[logical] ?? []
      const oldPrimary = previous[0] ?? logical
      const newPrimary = validated[0] ?? logical
      let moved = 0
      let conflicts: string[] = []
      if (moveContents === true && oldPrimary !== newPrimary) {
        const plan = planFolderContentMove(oldPrimary, newPrimary, [...files.keys(), ...assets.keys()], [...folders.keys()])
        conflicts = plan.conflicts
        const nextFiles = new Map(files)
        const nextFolders = new Map(folders)
        const nextAssets = new Map(assets)
        for (const move of plan.folderMoves) {
          const row = nextFolders.get(move.from)
          if (!row) continue
          nextFolders.delete(move.from)
          nextFolders.set(move.to, { ...row, path: move.to })
        }
        for (const move of plan.fileMoves) {
          if (nextAssets.has(move.from)) {
            const blob = nextAssets.get(move.from)!
            nextAssets.delete(move.from)
            nextAssets.set(move.to, blob)
            moved += 1
            continue
          }
          const row = nextFiles.get(move.from)
          if (!row) continue
          nextFiles.delete(move.from)
          nextFiles.set(move.to, { ...row, path: move.to })
          moved += 1
        }
        await writeMany(['files', 'folders', 'assets'], (stores) => {
          for (const move of [...plan.folderMoves, ...plan.fileMoves]) {
            stores.get('files')!.delete(move.from)
            stores.get('folders')!.delete(move.from)
            stores.get('assets')!.delete(move.from)
          }
          nextFolders.forEach((row) => { if (plan.folderMoves.some((move) => move.to === row.path)) stores.get('folders')!.put(row) })
          nextFiles.forEach((row) => { if (plan.fileMoves.some((move) => move.to === row.path)) stores.get('files')!.put(row) })
          nextAssets.forEach((blob, path) => { if (plan.fileMoves.some((move) => move.to === path)) stores.get('assets')!.put({ path, value: blob }) })
        })
        files.clear(); nextFiles.forEach((row, key) => files.set(key, row))
        folders.clear(); nextFolders.forEach((row, key) => folders.set(key, row))
        plan.fileMoves.forEach((move) => {
          const previousUrl = assetUrls.get(move.from)
          if (previousUrl) {
            URL.revokeObjectURL(previousUrl)
            assetUrls.delete(move.from)
          }
        })
        assets.clear(); nextAssets.forEach((blob, key) => assets.set(key, blob))
        for (const move of [...plan.fileMoves, ...plan.folderMoves]) await remapNotePaper(move.from, move.to)
      }
      if (validated.length) folderLocations = { ...folderLocations, [logical]: validated }
      else {
        const next = { ...folderLocations }
        delete next[logical]
        folderLocations = next
      }
      await persistFolderLocations()
      cachedTree = null
      return { paths: validated, moved, conflicts }
    },
    renameEntry: async (rawPath, nextName) => {
      await ready
      const logical = normalizePath(rawPath)
      const path = resolveStored(logical, false)
      refuseArchiveStructure(path)
      rememberCompanions(logical)
      const wasFolder = folders.has(path) && !files.has(path) && !(assets.has(path) && /\.pdf$/iu.test(path))
      const present = async (next: string) => {
        const shown = logicalResult(logical, next)
        if (wasFolder) {
          const updated = retargetFolderLocations(folderLocations, logical, shown)
          if (updated !== folderLocations) {
            folderLocations = updated
            await persistFolderLocations()
          }
        }
        if (shown !== next) await remapNotePaper(logical, shown)
        if (next !== path) await retargetPdfOcr(path, next)
        return shown
      }
      const displayTaken = (candidate: string) => contentRoots(folderLocations, parentPath(logical)).some((root) => {
        const other = [root, fileName(candidate)].filter(Boolean).join('/')
        return other !== path && other !== candidate && storedExists(other)
      })
      const parent = parentPath(path)
      if (assets.has(path) && /\.pdf$/iu.test(path)) {
        const name = `${safeSegment(nextName.replace(/\.pdf$/iu, ''), stem(fileName(path)))}.pdf`
        const next = [parent, name].filter(Boolean).join('/')
        if (next !== path && (files.has(next) || folders.has(next) || assets.has(next) || displayTaken(next))) throw new Error('An diesem Ort existiert bereits ein Eintrag mit diesem Namen.')
        const blob = assets.get(path)!
        const { follow } = await famdOwners.goesAlong('rename', path)
        const oldCompanion = `${stem(path)}.famd`
        const nextCompanion = `${stem(next)}.famd`
        if (nextCompanion !== oldCompanion && files.has(nextCompanion)) throw new Error('An diesem Ort existiert bereits ein Eintrag mit diesem Namen.')
        const companion = follow ? files.get(oldCompanion) : undefined
        await writeMany(['assets', 'files'], (stores) => {
          stores.get('assets')!.delete(path)
          stores.get('assets')!.put({ path: next, value: blob })
          if (companion) {
            stores.get('files')!.delete(oldCompanion)
            stores.get('files')!.put({ ...companion, path: nextCompanion, modifiedAt: new Date().toISOString() })
          }
        })
        assets.delete(path)
        assets.set(next, blob)
        const previousUrl = assetUrls.get(path)
        if (previousUrl) {
          URL.revokeObjectURL(previousUrl)
          assetUrls.delete(path)
        }
        if (companion) {
          files.delete(oldCompanion)
          files.set(nextCompanion, { ...companion, path: nextCompanion, modifiedAt: new Date().toISOString() })
        }
        cachedTree = null
        await remapNotePaper(path, next, follow)
        return present(next)
      }
      if (files.has(path)) {
        const name = renamedFileName(fileName(path), nextName, stem(fileName(path)), safeSegment)
        const next = [parent, name].filter(Boolean).join('/')
        if (next !== path && (files.has(next) || folders.has(next) || displayTaken(next))) throw new Error('An diesem Ort existiert bereits ein Eintrag mit diesem Namen.')
        // The note's .famd (ink, text boxes) moves with it; a name whose .famd belongs to another note or PDF is taken.
        const oldCompanion = companionFamdPath(path)
        const nextCompanion = companionFamdPath(next)
        if (nextCompanion && nextCompanion !== oldCompanion && files.has(nextCompanion)) throw new Error('An diesem Ort existiert bereits ein Eintrag mit diesem Namen.')
        const { follow } = await famdOwners.goesAlong('rename', path)
        const companion = follow && oldCompanion && oldCompanion !== nextCompanion ? files.get(oldCompanion) : undefined
        const now = new Date().toISOString()
        const record = { ...files.get(path)!, path: next, modifiedAt: now }
        const movedCompanion = companion ? { ...companion, path: nextCompanion, modifiedAt: now } : null
        await write('files', (store) => {
          store.delete(path); store.put(record)
          if (companion && movedCompanion) { store.delete(oldCompanion); store.put(movedCompanion) }
        })
        files.delete(path); files.set(next, record)
        if (companion && movedCompanion) { files.delete(oldCompanion); files.set(nextCompanion, movedCompanion) }
        cachedTree = null
        await remapNotePaper(path, next, follow)
        return present(next)
      }
      if (!folders.has(path)) throw new Error('Der Eintrag wurde nicht gefunden.')
      const next = [parent, safeSegment(nextName, fileName(path))].filter(Boolean).join('/')
      if (next !== path && (files.has(next) || folders.has(next) || displayTaken(next))) throw new Error('An diesem Ort existiert bereits ein Eintrag mit diesem Namen.')
      const movedFolders = [...folders.values()].filter((row) => row.path === path || row.path.startsWith(`${path}/`)).map((row) => ({ ...row, path: `${next}${row.path.slice(path.length)}` }))
      const movedFiles = [...files.values()].filter((row) => row.path.startsWith(`${path}/`)).map((row) => ({ ...row, path: `${next}${row.path.slice(path.length)}` }))
      // PDFs (and story files) live in the assets store: they move with the folder, like their `.famd` companions.
      const movedAssets = entriesBelowFolder(assets.entries(), path, next)
      await writeMany(['folders', 'files', 'assets'], (stores) => {
        ;[...folders.keys()].filter((candidate) => candidate === path || candidate.startsWith(`${path}/`)).forEach((candidate) => stores.get('folders')!.delete(candidate))
        ;[...files.keys()].filter((candidate) => candidate.startsWith(`${path}/`)).forEach((candidate) => stores.get('files')!.delete(candidate))
        movedAssets.forEach((asset) => stores.get('assets')!.delete(asset.from))
        movedFolders.forEach((row) => stores.get('folders')!.put(row))
        movedFiles.forEach((row) => stores.get('files')!.put(row))
        movedAssets.forEach((asset) => stores.get('assets')!.put({ path: asset.to, value: asset.value } satisfies AssetRecord))
      })
      movedAssets.forEach((asset) => {
        assets.delete(asset.from)
        const url = assetUrls.get(asset.from)
        if (url) { URL.revokeObjectURL(url); assetUrls.delete(asset.from) }
      })
      movedAssets.forEach((asset) => assets.set(asset.to, asset.value))
      ;[...folders.keys()].filter((candidate) => candidate === path || candidate.startsWith(`${path}/`)).forEach((candidate) => folders.delete(candidate))
      ;[...files.keys()].filter((candidate) => candidate.startsWith(`${path}/`)).forEach((candidate) => files.delete(candidate))
      movedFolders.forEach((row) => folders.set(row.path, row)); movedFiles.forEach((row) => files.set(row.path, row)); cachedTree = null
      await remapNotePaper(path, next)
      return present(next)
    },
    moveEntry: async (rawPath, rawDestFolder) => {
      await ready
      const logical = normalizePath(rawPath)
      const path = resolveStored(logical, false)
      refuseArchiveStructure(path)
      rememberCompanions(logical)
      const logicalDest = typeof rawDestFolder === 'string' && rawDestFolder.trim() ? normalizePath(rawDestFolder) : ''
      const movingFolder = folders.has(path) && !files.has(path) && !(assets.has(path) && /\.pdf$/iu.test(path))
      const dest = movingFolder ? logicalDest : contentDirectory(folderLocations, logicalDest, (candidate) => folders.has(candidate))
      if (dest && !folders.has(dest)) throw new Error('Der Zielordner wurde nicht gefunden.')
      if (dest === path || dest.startsWith(`${path}/`)) throw new Error('Ein Ordner kann nicht in sich selbst verschoben werden.')
      const currentParent = parentPath(path)
      const shownDest = async (next: string) => {
        const shown = [logicalDest, fileName(next)].filter(Boolean).join('/')
        if (movingFolder) {
          const updated = retargetFolderLocations(folderLocations, logical, shown)
          if (updated !== folderLocations) {
            folderLocations = updated
            await persistFolderLocations()
          }
        }
        if (shown !== next) await remapNotePaper(logical, shown)
        if (next !== path) await retargetPdfOcr(path, next)
        return shown
      }
      if (currentParent === dest) return logicalResult(logical, path)
      const name = fileName(path)
      const extensionMatch = /\.[^.]+$/u.exec(name)
      const extension = extensionMatch ? extensionMatch[0] : ''
      const base = extension ? name.slice(0, -extension.length) : name
      const proseSibling = /\.famd$/iu.test(path)
        ? (files.has(path.replace(/\.famd$/iu, '.markdown')) ? '.markdown' : '.md')
        : ''
      const companionExt = /\.(md|markdown|pdf)$/iu.test(name) ? '.famd' : proseSibling
      const occupied = (candidate: string) => files.has(candidate) || folders.has(candidate) || (assets.has(candidate) && !candidate.startsWith('.fanotes/')) || archives.claims(candidate)
      const companionExtForPdf = /\.pdf$/iu.test(name) ? '.famd' : companionExt
      const companionOf = (candidate: string) => companionExtForPdf ? `${candidate.replace(/\.[^.]+$/u, '')}${companionExtForPdf}` : ''
      let nextName = name
      for (let index = 1; index <= 10000; index += 1) {
        const candidateName = index === 1 ? name : `${base} ${index}${extension}`
        const candidate = [dest, candidateName].filter(Boolean).join('/')
        const companion = companionOf(candidate)
        if (!occupied(candidate) && (!companion || !occupied(companion))) {
          nextName = candidateName
          break
        }
        if (index === 10000) throw new Error('Es konnte kein eindeutiger Name erzeugt werden.')
      }
      const next = [dest, nextName].filter(Boolean).join('/')
      if (assets.has(path) && /\.pdf$/iu.test(path)) {
        const blob = assets.get(path)!
        const { follow } = await famdOwners.goesAlong('move', path)
        const oldCompanion = companionOf(path)
        const nextCompanion = companionOf(next)
        const companionRecord = follow && oldCompanion && files.has(oldCompanion)
          ? { ...files.get(oldCompanion)!, path: nextCompanion, modifiedAt: new Date().toISOString() }
          : null
        await writeMany(['assets', 'files'], (stores) => {
          stores.get('assets')!.delete(path)
          stores.get('assets')!.put({ path: next, value: blob })
          if (companionRecord && oldCompanion !== path) {
            stores.get('files')!.delete(oldCompanion)
            stores.get('files')!.put(companionRecord)
          }
        })
        assets.delete(path)
        assets.set(next, blob)
        const previousUrl = assetUrls.get(path)
        if (previousUrl) {
          URL.revokeObjectURL(previousUrl)
          assetUrls.delete(path)
        }
        if (companionRecord && oldCompanion !== path) {
          files.delete(oldCompanion)
          files.set(companionRecord.path, companionRecord)
        }
        cachedTree = null
        await remapNotePaper(path, next, follow)
        return shownDest(next)
      }
      if (files.has(path)) {
        const { follow } = await famdOwners.goesAlong('move', path)
        const record = { ...files.get(path)!, path: next, modifiedAt: new Date().toISOString() }
        const oldCompanion = companionOf(path)
        const nextCompanion = companionOf(next)
        const companionRecord = follow && oldCompanion && files.has(oldCompanion)
          ? { ...files.get(oldCompanion)!, path: nextCompanion, modifiedAt: new Date().toISOString() }
          : null
        await write('files', (store) => {
          store.delete(path)
          store.put(record)
          if (companionRecord && oldCompanion !== path) {
            store.delete(oldCompanion)
            store.put(companionRecord)
          }
        })
        files.delete(path)
        files.set(next, record)
        if (companionRecord && oldCompanion !== path) {
          files.delete(oldCompanion)
          files.set(companionRecord.path, companionRecord)
        }
        cachedTree = null
        await remapNotePaper(path, next, follow)
        return shownDest(next)
      }
      if (!folders.has(path)) throw new Error('Der Eintrag wurde nicht gefunden.')
      const movedFolders = [...folders.values()]
        .filter((row) => row.path === path || row.path.startsWith(`${path}/`))
        .map((row) => ({ ...row, path: `${next}${row.path.slice(path.length)}` }))
      const movedFiles = [...files.values()]
        .filter((row) => row.path.startsWith(`${path}/`))
        .map((row) => ({ ...row, path: `${next}${row.path.slice(path.length)}` }))
      // PDFs (and story files) live in the assets store: they move with the folder, like their `.famd` companions.
      const movedAssets = entriesBelowFolder(assets.entries(), path, next)
      await writeMany(['folders', 'files', 'assets'], (stores) => {
        ;[...folders.keys()].filter((candidate) => candidate === path || candidate.startsWith(`${path}/`)).forEach((candidate) => stores.get('folders')!.delete(candidate))
        ;[...files.keys()].filter((candidate) => candidate.startsWith(`${path}/`)).forEach((candidate) => stores.get('files')!.delete(candidate))
        movedAssets.forEach((asset) => stores.get('assets')!.delete(asset.from))
        movedFolders.forEach((row) => stores.get('folders')!.put(row))
        movedFiles.forEach((row) => stores.get('files')!.put(row))
        movedAssets.forEach((asset) => stores.get('assets')!.put({ path: asset.to, value: asset.value } satisfies AssetRecord))
      })
      movedAssets.forEach((asset) => {
        assets.delete(asset.from)
        const url = assetUrls.get(asset.from)
        if (url) { URL.revokeObjectURL(url); assetUrls.delete(asset.from) }
      })
      movedAssets.forEach((asset) => assets.set(asset.to, asset.value))
      ;[...folders.keys()].filter((candidate) => candidate === path || candidate.startsWith(`${path}/`)).forEach((candidate) => folders.delete(candidate))
      ;[...files.keys()].filter((candidate) => candidate.startsWith(`${path}/`)).forEach((candidate) => files.delete(candidate))
      movedFolders.forEach((row) => folders.set(row.path, row))
      movedFiles.forEach((row) => files.set(row.path, row))
      cachedTree = null
      await remapNotePaper(path, next)
      return shownDest(next)
    },
    restoreTrashed: async (token) => {
      await ready
      if (typeof token !== 'string' || !trashTokenPattern.test(token)) throw new Error('Dieser Papierkorb-Eintrag existiert nicht mehr.')
      const snapshot = await webTrash.get(token)
      if (!snapshot) throw new Error('Dieser Papierkorb-Eintrag existiert nicht mehr.')
      // All or nothing, and never over something that exists now.
      const occupied = [
        ...snapshot.files.map((row) => row.path), ...snapshot.folders.map((row) => row.path), ...snapshot.assets.map((row) => row.path),
      ].find((candidate) => storedExists(candidate))
      // A restored note or PDF must not land on a .famd that now belongs to another note or PDF with the same stem.
      const snapshotPaths = new Set([...snapshot.files.map((row) => row.path), ...snapshot.assets.map((row) => row.path)])
      const sharesFamd = [...snapshotPaths].some((candidate) => {
        const own = /\.(md|markdown|pdf)$/iu.exec(candidate)?.[0].toLowerCase()
        if (!own) return false
        const base = noteStem(candidate)
        return ['.md', '.markdown', '.pdf'].some((extension) => {
          if (extension === own) return false
          const other = `${base}${extension}`
          return !snapshotPaths.has(other) && (files.has(other) || assets.has(other))
        })
      })
      // Deleted from beside the other file of the name, it goes back to exactly that.
      if (occupied || (sharesFamd && !snapshot.sharedName)) throw new Error('Am ursprünglichen Ort existiert bereits ein Eintrag mit diesem Namen.')
      await writeMany(['files', 'folders', 'assets'], (stores) => {
        snapshot.files.forEach((row) => stores.get('files')!.put(row))
        snapshot.folders.forEach((row) => stores.get('folders')!.put(row))
        snapshot.assets.forEach((row) => stores.get('assets')!.put(row satisfies AssetRecord))
      })
      snapshot.files.forEach((row) => files.set(row.path, row))
      snapshot.folders.forEach((row) => folders.set(row.path, row))
      snapshot.assets.forEach((row) => assets.set(row.path, row.value))
      cachedTree = null
      if (snapshot.paper.length) {
        snapshot.paper.forEach((row) => { if (isPaperStyle(row.style)) notePaper.set(row.path, row.style) })
        await persistNotePaper()
      }
      if (snapshot.locations) {
        // The linked-folder mapping comes back unless the folder was linked again in the meantime.
        const back = Object.entries(snapshot.locations).filter(([key]) => !(key in folderLocations))
        if (back.length) {
          folderLocations = { ...folderLocations, ...Object.fromEntries(back) }
          await persistFolderLocations()
        }
      }
      await webTrash.remove(token).catch(() => undefined)
      return [...snapshot.files.map((row) => row.path), ...snapshot.assets.map((row) => row.path), ...snapshot.folders.map((row) => row.path)]
    },
    trashEntry: async (rawPath) => {
      await ready
      const logical = normalizePath(rawPath)
      const path = resolveStored(logical, false)
      refuseArchiveStructure(path)
      rememberCompanions(logical)
      const single = files.has(path) || assets.has(path)
      const { follow, asked: sharedName } = single ? await famdOwners.goesAlong('trash', path) : { follow: true, asked: false }
      const forgotten = forgetFolderLocations(folderLocations, logical)
      const forgottenLocations = forgotten !== folderLocations
        ? Object.fromEntries(Object.entries(folderLocations).filter(([key]) => key === logical || key.startsWith(`${logical}/`)))
        : undefined
      if (forgotten !== folderLocations) {
        folderLocations = forgotten
        await persistFolderLocations()
      }
      const deletedFiles = [...files.keys()].filter((candidate) => candidate === path || candidate.startsWith(`${path}/`))
      const deletedFolders = [...folders.keys()].filter((candidate) => candidate === path || candidate.startsWith(`${path}/`))
      const deletedAssets = [...assets.keys()].filter((candidate) => candidate === path || candidate.startsWith(`${path}/`))
      // A note's or PDF's .famd goes with it (desktop trashes the companions too); otherwise it stays as an orphan.
      // Not when it is the handwriting of the other file of this name (famdOwnerWeb.ts).
      const companion = single && follow ? companionFamdPath(path) : ''
      if (companion && files.has(companion) && !deletedFiles.includes(companion)) deletedFiles.push(companion)
      // Keep a copy for 30 days so the toast can offer "Rückgängig"; too large entries are deleted without one.
      // '' = too large to keep, null = the copy could not be written (storage failure), string = undo token.
      let undoToken: string | null = ''
      const snapshot: TrashSnapshot = {
        token: [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join(''),
        deletedAt: Date.now(),
        files: deletedFiles.map((candidate) => ({ ...files.get(candidate)! })),
        folders: deletedFolders.map((candidate) => ({ ...folders.get(candidate)! })),
        assets: deletedAssets.map((candidate) => ({ path: candidate, value: assets.get(candidate)! })),
        paper: [...notePaper].filter(([candidate]) => candidate === path || candidate.startsWith(`${path}/`)).map(([candidate, style]) => ({ path: candidate, style })),
        ...(forgottenLocations ? { locations: forgottenLocations } : {}),
        ...(sharedName ? { sharedName } : {}),
      }
      if (snapshotBytes(snapshot) <= WEB_TRASH_MAX_BYTES) {
        try {
          await webTrash.put(snapshot)
          undoToken = snapshot.token
          void webTrash.purge().catch(() => undefined)
        } catch { undoToken = null }  // distinct from '': the entry was small enough, the write failed
      }
      await writeMany(['files', 'folders', 'assets'], (stores) => {
        deletedFiles.forEach((candidate) => stores.get('files')!.delete(candidate))
        deletedFolders.forEach((candidate) => stores.get('folders')!.delete(candidate))
        deletedAssets.forEach((candidate) => stores.get('assets')!.delete(candidate))
      })
      deletedFiles.forEach((candidate) => files.delete(candidate)); deletedFolders.forEach((candidate) => folders.delete(candidate))
      deletedAssets.forEach((candidate) => {
        assets.delete(candidate)
        const previous = assetUrls.get(candidate)
        if (previous) {
          URL.revokeObjectURL(previous)
          assetUrls.delete(candidate)
        }
      })
      cachedTree = null
      await remapNotePaper(path, null)
      if (logical !== path) await remapNotePaper(logical, null)
      await retargetPdfOcr(path, null)
      return undoToken
    },
    search: async (query) => {
      await ready
      const needle = query.trim().toLocaleLowerCase('de')
      if (!needle) return []
      // Handwriting of a PDF is no hit of the text note of its name.
      const foreign = new Set<string>()
      for (const path of files.keys()) if (/\.(?:md|markdown)$/iu.test(path) && files.has(companionNotePath(path, '.famd')) && !await famdOwners.shows(path)) foreign.add(path)
      const noteHits = [...files.values()].flatMap((record) => {
        const visiblePath = logicalPathForStored(folderLocations, record.path)
        if (visiblePath !== record.path && resolveStored(visiblePath, false) !== record.path) return []
        if (isPlaceholderDescendant(record.path, folderLocations) && visiblePath === record.path) return []
        if (/\.famd$/iu.test(record.path)) {
          const sibling = companionNotePath(record.path, '.md')
          const markdown = sibling.replace(/\.md$/iu, '.markdown')
          const pdf = record.path.replace(/\.famd$/iu, '.pdf')
          if (files.has(sibling) || files.has(markdown) || files.has(pdf)) return []
        }
        const parsed = parseFamd(record.content)
        const content = /\.famd$/iu.test(record.path) ? parsed.markdown : record.content
        const ownTranscript = parsed.payload?.ink && typeof parsed.payload.ink.searchTranscript === 'string'
          ? parsed.payload.ink.searchTranscript
          : ''
        const companion = /\.famd$/iu.test(record.path) || foreign.has(record.path) ? null : files.get(companionNotePath(record.path, '.famd'))
        const companionInk = companion ? parseFamd(companion.content).payload?.ink : null
        const companionTranscript = companionInk && typeof companionInk.searchTranscript === 'string' ? companionInk.searchTranscript : ''
        const transcript = (ownTranscript || companionTranscript).slice(0, 500_000)
        const words = readableTranscript(transcript)
        // Lowercase each part exactly once per keystroke (a note body can be large); the hit path reuses them.
        const lowerRecordPath = record.path.toLocaleLowerCase('de')
        const lowerContent = content.toLocaleLowerCase('de')
        const lowerWords = words ? words.toLocaleLowerCase('de') : ''
        const pathMatch = germanIndexOf(visiblePath.toLocaleLowerCase('de'), needle) >= 0 || germanIndexOf(lowerRecordPath, needle) >= 0
        const contentMatch = germanIndexOf(lowerContent, needle) >= 0
        const transcriptMatch = lowerWords !== '' && germanIndexOf(lowerWords, needle) >= 0
        if (!contentMatch && !pathMatch && !transcriptMatch) return []
        const excerpt = noteSearchExcerpt({
          relativePath: visiblePath,
          content,
          transcript,
          needle,
          queryLength: needle.length,
          excerpt: (text, index, length) => text.slice(Math.max(0, index - 60), Math.min(text.length, index + length + 120)).replace(/[#*_`]/gu, ''),
        })
        const lower = `${lowerRecordPath}\n${lowerContent}\n${lowerWords}`
        const inkAnchor = inkAnchorForQuery(transcript || content, query)
        return [{ relativePath: visiblePath, title: stem(fileName(record.path)), excerpt, matches: germanCount(lower, needle), kind: 'note' as const, ...(inkAnchor ? { inkAnchor } : {}) }]
      })
      const drawingHits = [...drawings.values()].flatMap((drawing) => {
        try {
          const parsed = JSON.parse(drawing.drawingJson) as { searchTranscript?: unknown }
          const transcript = typeof parsed.searchTranscript === 'string' ? parsed.searchTranscript : ''
          const source = `${drawing.title}\n${readableTranscript(transcript)}`
          const haystack = source.toLocaleLowerCase('de')
          if (germanIndexOf(haystack, needle) < 0) return []
          const at = germanIndexOf(haystack, needle)
          const inkAnchor = inkAnchorForQuery(transcript, query)
          return [{ relativePath: drawing.dataRelativePath, title: drawing.title, excerpt: source.slice(Math.max(0, at - 40), at + needle.length + 80), matches: 1, kind: 'drawing' as const, drawingId: drawing.id, ...(inkAnchor ? { inkAnchor } : {}) }]
        } catch { return [] }
      })
      const pdfHits = [...assets.keys()].flatMap((path) => {
        if (path.startsWith('.') || !/\.pdf$/iu.test(path)) return []
        const visiblePath = logicalPathForStored(folderLocations, path)
        if (visiblePath !== path && resolveStored(visiblePath, false) !== path) return []
        if (isPlaceholderDescendant(path, folderLocations) && visiblePath === path) return []
        const storedOcr = pdfOcr.get(path)
        const blob = assets.get(path)
        const ocrText = storedOcr && blob && storedOcr.size === blob.size
          ? storedOcr.pages.map((page) => page.text).join('\n')
          : ''
        const haystack = `${visiblePath}\n${path}\n${ocrText}`.toLocaleLowerCase('de')
        if (germanIndexOf(haystack, needle) < 0) return []
        const source = `${visiblePath}\n${ocrText}`
        const at = germanIndexOf(source.toLocaleLowerCase('de'), needle)
        const excerpt = at >= 0
          ? source.slice(Math.max(0, at - 40), at + needle.length + 80).replace(/\s+/gu, ' ').trim()
          : `PDF · ${visiblePath}`
        return [{ relativePath: visiblePath, title: stem(fileName(path)), excerpt, matches: germanCount(haystack, needle), kind: 'note' as const }]
      })
      return [...noteHits, ...pdfHits, ...drawingHits].slice(0, 250)
    },
    saveDrawing: async ({ id = crypto.randomUUID(), title, imageData, drawingJson, noteRelativePath }) => {
      await ready
      if (textBytes(drawingJson) > MAX_DRAWING_BYTES) throw new Error('Die Handschriftseite ist zu groß.')
      let parsed: { updatedAt?: unknown }
      try { parsed = JSON.parse(drawingJson) as { updatedAt?: unknown } } catch { throw new Error('Die Handschriftseite enthält ungültige Daten.') }
      const now = typeof parsed.updatedAt === 'string' && Number.isFinite(Date.parse(parsed.updatedAt)) ? new Date(parsed.updatedAt).toISOString() : new Date().toISOString()
      const imageRelativePath = `.fanotes/assets/${id}.png`
      const dataRelativePath = `.fanotes/assets/${id}.json`
      const document: DrawingLibraryDocument = { id, title: safeSegment(title, 'Handschrift'), updatedAt: now, imageRelativePath, dataRelativePath, drawingJson }
      let image: Blob | null = null
      if (imageData) {
        image = await blobFromDataUrl(imageData)
        if (image.type !== 'image/png' || image.size > MAX_IMAGE_BYTES) throw new Error('Die Handschriftvorschau ist ungültig oder zu groß.')
      }
      // The note's link to this record goes into the same transaction (noteInkLink.ts): written later by the
      // note's own autosave, a reload in between left the record unnamed and the note's ink lost.
      let link: { path: string; content: string; modifiedAt: string } | null = null
      if (typeof noteRelativePath === 'string' && noteRelativePath.trim()) {
        const logical = normalizePath(noteRelativePath)
        const target = isPdfNotePath(logical) ? companionNotePath(logical, '.famd') : logical
        const stored = resolveStored(target, true)
        // The ink link goes into the note's own file (or a PDF note's new X.famd): never beside an archive note.
        refuseArchiveWrite(logical)
        refuseArchiveWrite(stored)
        await famdOwners.beforeChange(resolveStored(logical, true), isPdfNotePath(logical))
        // A save of the same record that is still running goes first, or the link would be put into the text before it.
        while (rewrites.has(stored)) await rewrites.get(stored)!.catch(() => undefined)
        const previous = files.get(stored)
        // A text note that is gone is not made again; a PDF note's companion is made like the app's text save makes it.
        const linked = previous || isPdfNotePath(logical) ? noteContentLinkedToInk(previous?.content ?? '', id) : null
        if (linked !== null) link = { path: stored, content: linked, modifiedAt: new Date().toISOString() }
      }
      const storeNames: StoreName[] = ['drawings']
      if (image) storeNames.push('assets')
      if (link) storeNames.push('files')
      await writeMany(storeNames, (stores) => {
        stores.get('drawings')!.put(document)
        if (image) stores.get('assets')!.put({ path: imageRelativePath, value: image } satisfies AssetRecord)
        if (link) stores.get('files')!.put(link)
      })
      drawings.set(id, document)
      if (link) {
        files.set(link.path, link)
        cachedTree = null
      }
      if (image) {
        const previous = assetUrls.get(imageRelativePath); if (previous) URL.revokeObjectURL(previous)
        assetUrls.delete(imageRelativePath); assets.set(imageRelativePath, image)
      }
      return { id, title: document.title, updatedAt: now, imageRelativePath, dataRelativePath }
    },
    listDrawings: async () => {
      await ready
      return [...drawings.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(({ drawingJson: _json, ...row }) => clone(row))
    },
    readDrawing: async (id) => {
      await ready
      const document = drawings.get(id) ?? await archivedDrawing(id)
      if (!document) throw new Error('Die gespeicherte Handschriftseite wurde nicht gefunden.')
      return clone(document)
    },
    // The note's handwriting record: the browser vault keeps it in the drawing store and the note names it with its
    // `fanotes-ink:` marker (noteInkLink.ts). A note without a marker has no ink yet (null); a marker whose record is
    // gone rejects, so an add-on's append never starts an empty drawing beside the lost one (add-on ink.write).
    readFamdInk: async (rawPath) => {
      await ready
      const logical = normalizePath(rawPath)
      const stored = resolveStored(logical, true)
      const target = isPdfNotePath(logical) ? companionNotePath(logical, '.famd') : stored
      if (target !== stored && files.has(target) && !await famdOwners.shows(stored)) return null
      const content = files.get(target)?.content ?? await archives.readText(target)
      if (content === null || content === undefined) return null
      const id = noteInkMarkerId(parseFamd(content).markdown)
      const famd = files.has(target) ? null : /\.famd$/iu.test(target) ? content : await archives.readText(companionNotePath(logical, '.famd'))
      if (!id && !famd) return null
      const record = archivedNoteInk(famd, id ? drawings.get(id) ?? await archivedDrawing(id) : null, id, stem(fileName(logical)))
      if (!id && !record) return null
      if (!record) throw new Error('Die Handschriftseite der Notiz wurde nicht gefunden.')
      return clone(record)
    },
    readNoteCompanion: async (rawPath, whole) => {
      await ready
      const path = normalizePath(rawPath)
      const famdPath = companionNotePath(path, '.famd')
      const record = await ownFamd(path)
      const archivedFamd = record ? null : await archives.readText(famdPath)
      const alone = !record && archivedFamd === null ? await statisticsAlone(path) : null
      if (alone) return alone
      if (!record && archivedFamd === null) return null
      const source = record?.content ?? archivedFamd ?? ''
      const parsed = parseFamd(source)
      // As on the desktop (shares): what is there but cannot be read is an error, not "none".
      if (whole === true && !parsed.payload && (newerFamd(source) || famdIsDamaged(source, { parseFamd, companion: famdPath !== path }))) throw new Error('The handwriting of the note is damaged.')
      const payload = parsed.payload
      const inkStyle = payload?.ink && isPaperStyle(payload.ink.paperStyle) ? payload.ink.paperStyle : null
      return {
        ink: null,
        pageStats: await readNoteStats(path, payload?.pageStats ?? null),
        paperStyle: payload?.paperStyle || inkStyle,
        noteLinks: payload?.noteLinks ?? [],
        noteBackups: payload?.noteBackups ?? [],
        textFields: payload?.textFields ?? [],
        annotations: payload?.annotations ?? [],
      }
    },
    readNotePaperStyle: async (rawPath) => {
      await ready
      return notePaper.get(normalizePath(rawPath)) ?? null
    },
    setNotePaperStyle: async (rawPath, paperStyle) => {
      await ready
      if (!isPaperStyle(paperStyle)) throw new Error('Diese Papierart wird nicht unterstützt.')
      const path = normalizePath(rawPath)
      notePaper.set(path, paperStyle)
      await setMeta('notePaper', Object.fromEntries(notePaper))
      return paperStyle
    },
    readNoteLinks: async (rawPath) => {
      await ready
      const path = normalizePath(rawPath)
      const famdPath = companionNotePath(path, '.famd')
      const record = await ownFamd(path)
      const archivedFamd = record ? null : await archives.readText(famdPath)
      if (!record && archivedFamd === null) return []
      return parseNoteLinks(parseFamd(record?.content ?? archivedFamd ?? '').payload?.noteLinks)
    },
    writeNoteLinks: async (rawPath, rawLinks, rawBase) => {
      await ready
      const path = normalizePath(rawPath)
      refuseArchiveWrite(path)
      const own = (list: unknown) => parseNoteLinks(list).map((link: NoteLinkRecord) => ({ ...link, sourcePath: path }))
      let links = own(rawLinks)
      const famdPath = companionNotePath(path, '.famd')
      const written = await famdOwners.beforeChange(resolveStored(path, true))
      await rewriteRecord(famdPath, (stored = '') => {
        const { markdown, payload } = readToRewrite(stored)
        links = own(mergeListById(own(rawBase), links, own(payload?.noteLinks), { moves: LINK_PLACE_FIELDS }))
        return serializeFamd(markdown, { ...(payload || emptyFamdPayload()), updatedAt: new Date().toISOString(), noteLinks: links }, famdEncodingForSave(stored))
      })
      await written()
      return links
    },
    // The backups of a note whose `X.famd` is not certainly its own stay in this browser until it has one (as electron/note-backups-local.cjs).
    readNoteBackups: async (rawPath) => {
      await ready
      const path = normalizePath(rawPath)
      const kept = await localBackups(path)
      if (kept.length) return parseNoteBackups([...parseNoteBackups(parseFamd((await ownFamd(path))?.content ?? '').payload?.noteBackups), ...kept])
      const famdPath = companionNotePath(path, '.famd')
      const record = await ownFamd(path)
      const archivedFamd = record ? null : await archives.readText(famdPath)
      if (!record && archivedFamd === null) return []
      return parseNoteBackups(parseFamd(record?.content ?? archivedFamd ?? '').payload?.noteBackups)
    },
    readNoteBackupSummary: async (rawPath) => {
      await ready
      const path = normalizePath(rawPath)
      const record = await ownFamd(path)
      const kept = await localBackups(path).catch(() => [])
      if (!kept.length && (!record || !record.content.includes('noteBackups'))) return null
      const entries = parseNoteBackups([...parseNoteBackups(record ? parseFamd(record.content).payload?.noteBackups : []), ...kept]).map((snapshot: NoteBackupSnapshot) => ({
        id: snapshot.id,
        createdAt: snapshot.createdAt,
        ...(snapshot.label ? { label: snapshot.label } : {}),
        chars: snapshot.content.length,
      }))
      return entries.length ? { notePath: path, entries } : null
    },
    writeNoteBackups: async (rawPath, rawBackups, rawBase) => {
      await ready
      const path = normalizePath(rawPath)
      refuseArchiveWrite(path)
      const own = (list: unknown) => parseNoteBackups(list).map((snapshot: NoteBackupSnapshot) => ({ ...snapshot, notePath: path }))
      let backups = own(rawBackups)
      const famdPath = companionNotePath(path, '.famd')
      const kept = await localBackups(path)
      // A backup is text: it needs no place in a file that is, or may be, the handwriting of a PDF.
      if (await famdOwners.keepsBackupsApart(resolveStored(path, true))) {
        const shown = parseNoteBackups(parseFamd((await ownFamd(path))?.content ?? '').payload?.noteBackups)
        backups = own(mergeListById(own(rawBase), backups, own([...shown, ...kept])))
        await setMeta(`note-backups:${path}`, backups, false)
        return backups
      }
      const written = await famdOwners.beforeChange(resolveStored(path, true))
      await rewriteRecord(famdPath, (stored = '') => {
        const { markdown, payload } = readToRewrite(stored)
        backups = own(mergeListById(own(rawBase), backups, own([...parseNoteBackups(payload?.noteBackups), ...kept])))
        return serializeFamd(markdown, { ...(payload || emptyFamdPayload()), updatedAt: new Date().toISOString(), noteBackups: backups }, famdEncodingForSave(stored))
      })
      await written()
      if (kept.length) await setMeta(`note-backups:${path}`, [], false)
      return backups
    },
    writeNoteAnnotations: async (rawPath, rawList, rawBase) => {
      await ready
      const path = normalizePath(rawPath)
      refuseArchiveWrite(path)
      let list = parseAnnotations(rawList)
      const famdPath = companionNotePath(path, '.famd')
      const written = await famdOwners.beforeChange(resolveStored(path, true))
      await rewriteRecord(famdPath, (stored = '') => {
        const { markdown, payload } = readToRewrite(stored)
        list = parseAnnotations(mergeAnnotations(parseAnnotations(rawBase), list, parseAnnotations(payload?.annotations)))
        return serializeFamd(markdown, { ...(payload || emptyFamdPayload()), updatedAt: new Date().toISOString(), annotations: list }, famdEncodingForSave(stored))
      })
      await written()
      return list
    },
    writeNoteTextFields: async (rawPath, rawFields) => {
      await ready
      const path = normalizePath(rawPath)
      refuseArchiveWrite(path)
      const fields = parseNoteTextFields(rawFields)
      const famdPath = companionNotePath(path, '.famd')
      const written = await famdOwners.beforeChange(resolveStored(path, true))
      await rewriteRecord(famdPath, (stored = '') => {
        const { markdown, payload } = readToRewrite(stored)
        return serializeFamd(markdown, { ...(payload || emptyFamdPayload()), updatedAt: new Date().toISOString(), textFields: fields }, famdEncodingForSave(stored))
      })
      await written()
      return fields
    },
    mergeNoteTextFields: async (rawPath, rawOps) => {
      await ready
      const path = normalizePath(rawPath)
      refuseArchiveWrite(path)
      const famdPath = companionNotePath(path, '.famd')
      const source = rawOps && typeof rawOps === 'object' ? rawOps as { upserts?: unknown; deletes?: unknown; bases?: unknown } : {}
      const upserts = parseNoteTextFields(source.upserts)
      const deletes = parseNoteTextFieldTombstones(source.deletes)
      const sent = new Set([...upserts.map((field) => field.id), ...deletes.map((entry) => entry.id)])
      const bases = parseNoteTextFields(source.bases).filter((field) => sent.has(field.id))
      const ops = { upserts, deletes, bases }
      let fields: ReturnType<typeof parseNoteTextFields> | null = null
      const changes = ops.upserts.length > 0 || ops.deletes.length > 0
      if (!changes && !await famdOwners.shows(resolveStored(path, true))) return null
      const written = changes ? await famdOwners.beforeChange(resolveStored(path, true)) : null
      const record = await rewriteRecord(famdPath, (stored) => {
        const parsed = changes ? readToRewrite(stored ?? '') : parseFamd(stored ?? '')
        if (!ops.upserts.length && !ops.deletes.length) {
          fields = stored === undefined ? null : parsed.payload?.textFields ?? []
          return null
        }
        const merged = applyNoteTextFieldOps(parsed.payload?.textFields, parsed.payload?.textFieldTombstones, ops, Date.now())
        fields = merged.fields
        return serializeFamd(parsed.markdown, {
          ...(parsed.payload || emptyFamdPayload()),
          updatedAt: new Date().toISOString(),
          textFields: merged.fields,
          textFieldTombstones: merged.tombstones,
        }, famdEncodingForSave(stored ?? ''))
      })
      await written?.()
      if (record && (ops.upserts.length || ops.deletes.length)) {
        try { textFieldChannel?.postMessage(record) } catch { /* the other tabs re-read on focus */ }
      }
      return fields
    },
    readSubjectBooks: async () => {
      await ready
      return parseSubjectBooks(subjectBooks)
    },
    writeSubjectBooks: async (rawBooks) => {
      await ready
      subjectBooks = parseSubjectBooks(rawBooks)
      await setMeta('subjectBooks', subjectBooks)
      return subjectBooks
    },
    importSubjectBook: async (rawSubject) => {
      const file = await pickPdf()
      if (!file) return null
      await ready
      if (!/\.pdf$/iu.test(file.name) && file.type !== 'application/pdf') throw new Error('Es können nur PDF-Dateien als Buch hinzugefügt werden.')
      if (!file.size || file.size > MAX_PDF_BYTES) throw new Error(`Das PDF ist leer oder größer als ${Math.round(MAX_PDF_BYTES / 1024 / 1024)} MB.`)
      if (!await validWorksheetSignature(file, 'pdf')) throw new Error('Die ausgewählte Datei ist kein gültiges PDF.')
      const parent = normalizePath(rawSubject)
      if (!folders.has(parent)) throw new Error('Das Fach wurde nicht gefunden.')
      const title = safeSegment(stem(file.name), english ? 'Book' : 'Buch')
      const path = uniquePath([parent, `${title}.pdf`].filter(Boolean).join('/'), 'pdf')
      const source = file.slice(0, file.size, 'application/pdf')
      const famdPath = `${stem(path)}.famd`
      const famdRecord = { path: famdPath, content: '', modifiedAt: new Date().toISOString() }
      await writeMany(['assets', 'files'], (stores) => {
        stores.get('assets')!.put({ path, value: source } satisfies AssetRecord)
        stores.get('files')!.put(famdRecord)
      })
      assets.set(path, source)
      files.set(famdPath, famdRecord)
      cachedTree = null
      return { relativePath: path, entry: { name: fileName(path), relativePath: path, kind: 'file', extension: 'pdf', size: file.size } }
    },
    openSubjectBookPopout: async (rawPath) => {
      const bookPath = normalizePath(rawPath)
      const url = `${window.location.pathname}${window.location.search}#subject-book=${encodeURIComponent(bookPath)}`
      window.open(url, 'fanotes-subject-book', 'width=980,height=1080,noopener')
      return { open: true, bookPath }
    },
    closeSubjectBookPopout: async () => ({ open: false }),
    onSubjectBookPopoutClosed: () => () => {},
    importPdfNote: async (rawParent) => {
      const file = await pickPdf()
      if (!file) return null
      await ready
      if (!/\.pdf$/iu.test(file.name) && file.type !== 'application/pdf') throw new Error('Es können nur PDF-Dateien als PDF-Notiz importiert werden.')
      if (!file.size || file.size > MAX_PDF_BYTES) throw new Error(`Das PDF ist leer oder größer als ${Math.round(MAX_PDF_BYTES / 1024 / 1024)} MB.`)
      if (!await validWorksheetSignature(file, 'pdf')) throw new Error('Die ausgewählte Datei ist kein gültiges PDF.')
      const parent = typeof rawParent === 'string' && rawParent.trim() ? normalizePath(rawParent) : ''
      if (parent && !folders.has(parent) && !folders.has(resolveStored(parent, false))) throw new Error('Der Zielordner wurde nicht gefunden.')
      const physicalParent = contentDirectory(folderLocations, parent, (candidate) => folders.has(candidate))
      if (physicalParent && !folders.has(physicalParent)) throw new Error('Der verknüpfte Ordner wurde nicht gefunden.')
      const title = safeSegment(stem(file.name), english ? 'PDF note' : 'PDF-Notiz')
      const roots = contentRoots(folderLocations, parent)
      const taken = (candidateName: string) => roots.some((root) => nameTaken([root, candidateName].filter(Boolean).join('/')))
      let chosen = `${title}.pdf`
      if (taken(chosen)) {
        let index = 2
        while (taken(`${title} ${index}.pdf`)) index += 1
        chosen = `${title} ${index}.pdf`
      }
      const path = [physicalParent, chosen].filter(Boolean).join('/')
      const logicalPath = [parent, chosen].filter(Boolean).join('/')
      const source = file.slice(0, file.size, 'application/pdf')
      const famdPath = `${stem(path)}.famd`
      const famdRecord = { path: famdPath, content: '', modifiedAt: new Date().toISOString() }
      await writeMany(['assets', 'files'], (stores) => {
        stores.get('assets')!.put({ path, value: source } satisfies AssetRecord)
        stores.get('files')!.put(famdRecord)
      })
      assets.set(path, source)
      files.set(famdPath, famdRecord)
      cachedTree = null
      return { relativePath: logicalPath, entry: { name: chosen, relativePath: logicalPath, kind: 'file', extension: 'pdf', size: file.size } }
    },
    importWorksheet: async () => {
      const file = await pickWorksheet()
      if (!file) return null
      await ready
      const extension = file.name.split('.').pop()?.toLocaleLowerCase('en-US') ?? ''
      const format = worksheetFormats.get(extension)
      if (!format) throw new Error('Es werden PDF-, PNG-, JPEG-, WebP- und GIF-Arbeitsblätter unterstützt.')
      if (!file.size || file.size > format.maxBytes) throw new Error(`Das Arbeitsblatt ist leer oder größer als ${Math.round(format.maxBytes / 1024 / 1024)} MB.`)
      if (!await validWorksheetSignature(file, extension)) throw new Error('Die ausgewählte Datei stimmt nicht mit ihrem Dateiformat überein.')
      const id = crypto.randomUUID()
      const now = new Date().toISOString()
      const sourceRelativePath = `.fanotes/worksheets/${id}.${extension}`
      const document: WorksheetDocument = { schemaVersion: 1, id, title: safeSegment(stem(file.name), 'Arbeitsblatt'), kind: format.kind, mimeType: format.mimeType, sourceRelativePath, dataRelativePath: `.fanotes/worksheets/${id}.json`, createdAt: now, updatedAt: now, textBoxes: [] }
      const source = file.slice(0, file.size, format.mimeType)
      await writeMany(['worksheets', 'assets'], (stores) => {
        stores.get('worksheets')!.put(document)
        stores.get('assets')!.put({ path: sourceRelativePath, value: source } satisfies AssetRecord)
      })
      worksheets.set(id, document); assets.set(sourceRelativePath, source)
      return clone(document)
    },
    importWorksheetFromData: async (payload) => {
      await ready
      const name = payload?.name || 'Bild.png'
      const extension = (name.split('.').pop()?.toLocaleLowerCase('en-US') ?? 'png').replace(/^\./u, '')
      const format = worksheetFormats.get(extension === 'jpeg' ? 'jpg' : extension)
      if (!format) throw new Error('Dieses Bildformat kann nicht auf das Blatt gelegt werden.')
      const bytes = payload?.bytes
      if (!bytes?.byteLength || bytes.byteLength > format.maxBytes) throw new Error('Das Bild ist leer oder zu groß.')
      const id = crypto.randomUUID()
      const now = new Date().toISOString()
      const sourceRelativePath = `.fanotes/worksheets/${id}.${extension === 'jpeg' ? 'jpg' : extension}`
      const document: WorksheetDocument = {
        schemaVersion: 1,
        id,
        title: safeSegment(stem(name), 'Bild'),
        kind: format.kind,
        mimeType: format.mimeType,
        sourceRelativePath,
        dataRelativePath: `.fanotes/worksheets/${id}.json`,
        createdAt: now,
        updatedAt: now,
        textBoxes: [],
        highlights: [],
      }
      const source = new Blob([bytes.slice()], { type: format.mimeType })
      await writeMany(['worksheets', 'assets'], (stores) => {
        stores.get('worksheets')!.put(document)
        stores.get('assets')!.put({ path: sourceRelativePath, value: source } satisfies AssetRecord)
      })
      worksheets.set(id, document)
      assets.set(sourceRelativePath, source)
      return clone(document)
    },
    importOneNote: async () => {
      throw new Error('Binäre OneNote-Notizbücher werden sicher in der Linux- oder Windows-App importiert.')
    },
    importOneNotePages: async () => {
      throw new Error('Binäre OneNote-Notizbücher werden sicher in der Linux- oder Windows-App importiert.')
    },
    cancelOneNoteImport: async () => ({ cancelled: false }),
    closeOneNote: async () => ({ closed: true }),
    onOneNoteProgress: () => () => {},
    readWorksheetHtml: async () => {
      throw new Error('Importierte OneNote-Seiten gibt es nur in der Desktop-App.')
    },
    readWorksheet: async (id) => {
      await ready
      const document = worksheets.get(id) ?? await archivedWorksheet(id)
      if (!document) throw new Error('Das Arbeitsblatt wurde nicht gefunden.')
      return clone(document)
    },
    loadSpellingResources: loadBrowserSpellingResources,
    loadSpellingWordCandidates: loadBrowserSpellingWordCandidates,
    loadHandwritingRecognitionResources: loadBrowserHandwritingRecognitionResources,
    saveWorksheet: async (document) => {
      await ready
      if (!worksheets.has(document.id) || document.textBoxes.length > 2000) throw new Error('Die Arbeitsblattdaten sind ungültig.')
      const saved = { ...clone(document), updatedAt: new Date().toISOString() }
      await write('worksheets', (store) => { store.put(saved) })
      worksheets.set(saved.id, saved)
      return clone(saved)
    },
    deleteWorksheet: async (id) => {
      await ready
      const document = worksheets.get(id)
      if (document) {
        worksheets.delete(id)
        assets.delete(document.sourceRelativePath)
        const previous = assetUrls.get(document.sourceRelativePath)
        if (previous) {
          URL.revokeObjectURL(previous)
          assetUrls.delete(document.sourceRelativePath)
        }
        await writeMany(['worksheets', 'assets'], (stores) => {
          stores.get('worksheets')!.delete(id)
          stores.get('assets')!.delete(document.sourceRelativePath)
        })
      }
      return { id }
    },
    lmStudioListModels: listBrowserLmStudioModels,
    lmStudioTransform: transformWithBrowserLmStudio,
    aiListModels: listBrowserAiModels,
    aiTransform: transformWithBrowserAi,
    aiAsk: askBrowserAi,
    aiChat: chatWithBrowserAi,
    aiCancel: async () => undefined,
    onAiStream: () => () => undefined,
    grokBuild: async () => { throw new Error('Grok Build verbindest du in der Desktop-App. Im Browser bleibt der API-Schlüssel.') },
    saveSettings: async (next) => {
      await ready
      settings = { ...localizedDefaults, ...clone(next) }
      await setMeta('settings', settings)
      return clone(settings)
    },
    getServerBackupState: async () => {
      await ready
      return clone(serverBackupState())
    },
    enableServerBackup: async (enrollmentCode) => {
      await ready
      if (serverBackup) return clone(serverBackupState())
      const normalizedEnrollment = enrollmentCode.trim()
      if (!/^[A-Za-z0-9_-]{32,128}$/u.test(normalizedEnrollment)) throw new Error('Der private Einrichtungs-Code besitzt kein gültiges Format.')
      const response = await backupFetch('/api/v1/backups/register', { method: 'POST', headers: { 'X-FaNotes-Enrollment': normalizedEnrollment } }, null)
      const registered = await response.json() as { recoveryCode?: unknown; createdAt?: unknown }
      if (typeof registered.recoveryCode !== 'string') throw new Error('Der Backup-Server hat keinen gültigen Wiederherstellungscode gesendet.')
      const match = RECOVERY_CODE_PATTERN.exec(registered.recoveryCode)
      if (!match) throw new Error('Der Backup-Server hat einen ungültigen Wiederherstellungscode gesendet.')
      serverBackup = {
        schemaVersion: 1,
        id: match[1],
        secret: match[2],
        recoveryCode: registered.recoveryCode,
        automatic: true,
        lastBackupAt: null,
        sizeBytes: 0,
        error: null,
      }
      serverBackupRuntimeStatus = 'ready'
      await persistServerBackup()
      return clone(await syncServerBackupInternal())
    },
    connectServerBackup: async (recoveryCode) => clone(await connectServerBackup(recoveryCode)),
    syncServerBackup: async () => clone(await syncServerBackupInternal()),
    restoreServerBackup: async () => clone(await restoreServerBackup()),
    deleteServerBackup: async () => {
      await ready
      if (serverBackup) await backupFetch('/api/v1/backups', { method: 'DELETE' })
      if (serverBackupTimer !== null) window.clearTimeout(serverBackupTimer)
      serverBackupTimer = null
      serverBackup = null
      serverBackupRuntimeStatus = 'disabled'
      await persistServerBackup()
      return clone(serverBackupState())
    },
    resetAppData: async () => {
      await ready
      settings = { ...localizedDefaults }
      await setMeta('settings', settings)
      if (serverBackupTimer !== null) window.clearTimeout(serverBackupTimer)
      serverBackupTimer = null
      serverBackup = null
      serverBackupRuntimeStatus = 'disabled'
      await persistServerBackup()
      for (const key of Object.keys(localStorage)) if (key.startsWith('fanotes-') || key.startsWith('lernwerk-')) localStorage.removeItem(key)
      await Promise.all(['fanotes-handwriting', 'lernwerk-notes-handwriting'].map((databaseName) => new Promise<void>((resolve) => {
        const request = indexedDB.deleteDatabase(databaseName)
        request.onsuccess = () => resolve(); request.onerror = () => resolve(); request.onblocked = () => resolve()
      })))
      if ('caches' in window) await Promise.all((await caches.keys()).filter((key) => key.startsWith('fanotes-web-')).map((key) => caches.delete(key)))
      window.setTimeout(() => location.reload(), 80)
      return { restarting: true }
    },
    getUpdateState: async () => { await ready; return clone(updateState) },
    checkForUpdates: refreshUpdate,
    downloadUpdate: async () => {
      await navigator.serviceWorker?.getRegistration()?.then((registration) => registration?.update())
      updateState = { ...updateState, status: 'downloaded', downloadedBytes: 1, totalBytes: 1, progress: 1 }
      return clone(updateState)
    },
    installUpdate: async () => {
      if ('caches' in window) await Promise.all((await caches.keys()).filter((key) => key.startsWith('fanotes-web-')).map((key) => caches.delete(key)))
      window.setTimeout(() => location.reload(), 50)
      return { ...clone(updateState), status: 'installing' }
    },
    onUpdateState: () => () => undefined,
    revealInFolder: async (rawPath) => {
      await ready
      const path = normalizePath(rawPath)
      const pdf = assets.get(path)
      if (pdf && /\.pdf$/iu.test(path)) {
        downloadBlob(pdf, fileName(path))
        return
      }
      const record = files.get(path)
      if (!record) throw new Error('Nur Textnotizen und PDF-Notizen können direkt heruntergeladen werden.')
      downloadBlob(new Blob([record.content], { type: 'text/markdown;charset=utf-8' }), fileName(path))
    },
    openExternal: async (rawUrl) => {
      const url = new URL(rawUrl, location.href)
      if (!['http:', 'https:', 'mailto:'].includes(url.protocol) || url.username || url.password) throw new Error('Dieser externe Link ist nicht erlaubt.')
      if (url.protocol === 'mailto:') { location.href = url.href; return }
      window.open(url.href, '_blank', 'noopener,noreferrer')
    },
    onBeforeClose: () => () => undefined,
    confirmClose: () => undefined,
    cancelClose: () => undefined,
    requestClose: () => { location.href = '../' },
    onSheetZoom: () => () => {},
    addons: createBrowserAddonsApi(),
    sync: createBrowserSyncHost({
      files, folders, assets, drawings, worksheets,
      storyTimes,
      getSubjectBooks: () => subjectBooks,
      setSubjectBooks: async (books) => { subjectBooks = books; await setMeta('subjectBooks', books) },
      putFile: async (record) => { await write('files', (store) => { store.put(record) }); files.set(record.path, record) },
      deleteFile: async (path) => { await write('files', (store) => { store.delete(path) }); files.delete(path); noteHistory.set(path, (noteHistory.get(path) ?? []).filter((version) => version.kept)) },
      keepVersion: async (path) => { const record = files.get(path); if (record) await keepForGood(logicalPathForStored(folderLocations, path), record.content) },
      putAsset: async (path, blob) => {
        await write('assets', (store) => { store.put({ path, value: blob } satisfies AssetRecord) })
        const previous = assetUrls.get(path)
        if (previous) { URL.revokeObjectURL(previous); assetUrls.delete(path) }
        assets.set(path, blob)
        // Sync delivers an archive as the exact bytes of the other device; the web reads it, it never rewrites it.
        if (WebArchiveStore.isArchivePath(path)) await reindexArchive(path)
      },
      deleteAsset: async (path) => {
        await write('assets', (store) => { store.delete(path) })
        const previous = assetUrls.get(path)
        if (previous) { URL.revokeObjectURL(previous); assetUrls.delete(path) }
        assets.delete(path)
        if (archives.isArchiveStored(path)) forgetArchive(path)
      },
      putDrawing: async (document) => { await write('drawings', (store) => { store.put(document) }); drawings.set(document.id, document) },
      deleteDrawing: async (id) => { await write('drawings', (store) => { store.delete(id) }); drawings.delete(id) },
      putWorksheet: async (document) => { await write('worksheets', (store) => { store.put(document) }); worksheets.set(document.id, document) },
      deleteWorksheet: async (id) => { await write('worksheets', (store) => { store.delete(id) }); worksheets.delete(id) },
      fileColors,
      putFileColors: async (next) => {
        fileColors.clear()
        next.forEach((color, path) => fileColors.set(path, color))
        await setMeta('fileColors', Object.fromEntries(fileColors), false)
        cachedTree = null
      },
      putFolders: async (list) => {
        await write('folders', (store) => { store.clear(); list.forEach((folder) => store.put(folder satisfies FolderRecord)) })
        folders.clear()
        list.forEach((folder) => folders.set(folder.path, folder))
      },
      readMeta: async (key) => {
        await ready
        const row = await requestResult(database.transaction('meta', 'readonly').objectStore('meta').get(key) as IDBRequest<MetaRecord | undefined>)
        return row?.value
      },
      writeMeta: async (key, value) => { await ready; await setMeta(key, value, false) },
      setArriving: (paths) => famdOwners.setArriving(paths),
      invalidateTree: () => { cachedTree = null },
    }),
  }
}

const isRecord = (value: unknown): value is Partial<AppSettings> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
