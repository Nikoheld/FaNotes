'use strict'

// Sync host for the desktop app: raw file access to the whole vault for the
// renderer-side sync engine (electron/../src/lib/sync/engine.ts), the engine's
// per-vault state under userData, and the account secrets protected with the
// OS keychain via safeStorage. Without a keychain they are AES-256-GCM
// encrypted with a random key that stays in the user-data directory at mode
// 0600. The account JSON is never written in the clear.
//
// Everything the renderer hands in is treated as untrusted: paths are
// normalised, confined to the vault root and rejected when any component is a
// symbolic link, so a synced file can never land outside the vault.

const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { openWithRetry, renameWithRetry } = require('./fs-retry.cjs')
const { isWindowsUnsafePath } = require('./entry-names.cjs')
const { storedStateShowsSync } = require('./syncHistory.mjs')
const { scanVault } = require('./sync-scan.cjs')
const { sameFileIdentity } = require('./note-save-guard.cjs')

// The engine enforces the limit the server states (GET /account usage.maxFileBytes, 100 MiB when it says nothing, at
// most 1 GiB); the host only has to be able to carry a file of that size (Node's readFile stops at 2 GiB).
const MAX_FILE_BYTES = 1024 * 1024 * 1024
const FANOTE_PATH = /[^/]\.fanote$/iu
const MAX_STATE_BYTES = 64 * 1024 * 1024
const SECRETS_PREFIX_ENCRYPTED = 'safe1:'
const SECRETS_PREFIX_LOCAL = 'local1:'
const SECRETS_PREFIX_PLAIN = 'plain1:'
const DEVICE_KEYS_UNREADABLE = 'Die Schlüssel der Konten ohne Passwort lassen sich gerade nicht lesen. Sie bleiben unverändert. Entsperre den Schlüsselbund und versuche es erneut; hilft das nicht, starte FaNotes neu.'
const LOCAL_KEY_BYTES = 32

const normalizeRelative = (raw) => {
  if (typeof raw !== 'string' || !raw || raw.length > 1024 || raw.includes('\0')) throw new Error('Ungültiger Sync-Pfad.')
  const normalized = raw.replaceAll('\\', '/').replace(/^\/+|\/+$/gu, '')
  const segments = normalized.split('/')
  if (!normalized || segments.some((segment) => !segment || segment === '.' || segment === '..')) throw new Error('Ungültiger Sync-Pfad.')
  return segments
}

const isInsideRoot = (root, candidate) => {
  const relative = path.relative(root, candidate)
  return relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)
}

/** Resolves a vault-relative path and refuses symlinks anywhere along the way. */
const resolveInside = async (root, raw, { allowMissing = false } = {}) => {
  const segments = normalizeRelative(raw)
  const target = path.resolve(root, ...segments)
  if (!isInsideRoot(root, target)) throw new Error('Der Pfad liegt außerhalb des Vaults.')
  let cursor = root
  for (let index = 0; index < segments.length; index += 1) {
    cursor = path.join(cursor, segments[index])
    let info
    try {
      info = await fsp.lstat(cursor)
    } catch (error) {
      if (error?.code === 'ENOENT' && allowMissing) return { target, relativePath: segments.join('/'), exists: false }
      throw error
    }
    if (info.isSymbolicLink()) throw new Error('Symbolische Links sind im Vault nicht erlaubt.')
    if (index < segments.length - 1 && !info.isDirectory()) throw new Error('Ein Pfadbestandteil ist kein Ordner.')
  }
  return { target, relativePath: segments.join('/'), exists: true }
}

const toPosix = (root, absolute) => path.relative(root, absolute).split(path.sep).join('/')

/** Accept binary IPC payloads. A bare number must not become `new Uint8Array(length)`. */
const coerceSyncBytes = (bytes) => {
  if (bytes instanceof ArrayBuffer) {
    if (bytes.byteLength > MAX_FILE_BYTES) throw new Error('Die Datei ist zu groß für den Sync.')
    return new Uint8Array(bytes)
  }
  if (ArrayBuffer.isView(bytes)) {
    if (bytes.byteLength > MAX_FILE_BYTES) throw new Error('Die Datei ist zu groß für den Sync.')
    return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  if (Array.isArray(bytes)) {
    if (bytes.length > MAX_FILE_BYTES) throw new Error('Die Datei ist zu groß für den Sync.')
    return Uint8Array.from(bytes)
  }
  throw new Error('Der Sync-Inhalt muss binär sein.')
}

/**
 * Linked folders of this vault. `map` is `{ 'Logical/Folder': [reachable real directories] }`. `offline` lists the
 * linked folders with at least one location that is not reachable now (an unplugged drive, a network share that is
 * down, a folder that was moved away). Their notes are not missing: nothing is restored into the vault folder in
 * their place, and nothing from the server is written or removed there until every location is back. A file that
 * was written beside an offline location would hide the real one, and once the drive returned the older copy on it
 * would be uploaded over the newer version.
 */
async function linkedFolderState(raw) {
  const map = {}
  const offline = []
  for (const [folder, locations] of Object.entries(raw || {})) {
    if (!Array.isArray(locations) || !locations.length) continue
    const good = []
    let unreachable = 0
    for (const location of locations) {
      try {
        const info = await fsp.lstat(location)
        if (info.isDirectory() && !info.isSymbolicLink()) good.push(location)
        else unreachable += 1
      } catch {
        unreachable += 1
      }
    }
    // Kept with an empty list when every location is offline: the hidden vault folder must not stand in for it.
    map[folder] = good
    if (unreachable) offline.push(folder)
  }
  return { map, offline }
}

async function linkedFolderMap(raw) {
  return (await linkedFolderState(raw)).map
}

const underFolder = (folders, relativePath) => folders.find((folder) => relativePath === folder || relativePath.startsWith(`${folder}/`)) ?? null

const unavailableError = (folder) => {
  const error = new Error('Der verknüpfte Ordner dieser Datei ist gerade nicht erreichbar.')
  error.code = 'EUNAVAILABLE'
  error.folder = folder
  return error
}

/**
 * Resolves a logical path inside a linked folder to the real file: the first location that has it, or the
 * first location for a file that does not exist yet. Returns null when the path is not in a linked folder.
 */
async function resolveLinked(linkedFolders, raw, { allowMissing = false } = {}) {
  const segments = normalizeRelative(raw)
  let best = null
  for (const folder of Object.keys(linkedFolders)) {
    const parts = folder.split('/')
    if (parts.length < segments.length && parts.every((part, index) => part === segments[index]) && (!best || parts.length > best.length)) best = parts
  }
  if (!best) return null
  const remainder = segments.slice(best.length)
  const bases = linkedFolders[best.join('/')]
  if (!bases.length) {
    // Every location offline: the file is not there now (writes are refused before this by `forChange`).
    if (allowMissing) return { target: null, relativePath: segments.join('/'), exists: false }
    const error = new Error('ENOENT: the linked folder is not reachable')
    error.code = 'ENOENT'
    throw error
  }
  for (const [index, base] of bases.entries()) {
    let cursor = base
    let ok = true
    for (const [position, segment] of remainder.entries()) {
      cursor = path.join(cursor, segment)
      let info
      try {
        info = await fsp.lstat(cursor)
      } catch (error) {
        if (error?.code === 'ENOENT') { ok = false; break }
        throw error
      }
      if (info.isSymbolicLink()) throw new Error('Symbolische Links sind im Vault nicht erlaubt.')
      if (position < remainder.length - 1 && !info.isDirectory()) throw new Error('Ein Pfadbestandteil ist kein Ordner.')
    }
    if (ok) return { target: cursor, relativePath: segments.join('/'), exists: true, base }
    if (index === bases.length - 1 && allowMissing) return { target: path.join(bases[0], ...remainder), relativePath: segments.join('/'), exists: false, base: bases[0] }
  }
  if (!allowMissing) {
    const error = new Error('ENOENT: no such file in the linked folder')
    error.code = 'ENOENT'
    throw error
  }
  return null
}

/**
 * Creates the missing folders between `base` and `directory`, never `base` itself: when the vault folder is gone (an
 * unplugged drive), a write has to fail. `mkdir -p` would put a new, almost empty vault in its place, which hides the
 * real one and looks to the sync as if every other note had been deleted.
 */
async function makeFoldersInside(base, directory) {
  const segments = path.relative(base, directory).split(path.sep).filter(Boolean)
  if (segments.includes('..')) throw new Error('Der Pfad liegt außerhalb des Vaults.')
  let cursor = base
  for (const segment of segments) {
    cursor = path.join(cursor, segment)
    await fsp.mkdir(cursor, { mode: 0o700 }).catch((error) => { if (error?.code !== 'EEXIST') throw error })
  }
}

/**
 * `base`: the vault or linked folder the file belongs to, which has to exist. Without it (FaNotes' own data) every folder is created.
 * `publish(temporary, target)`: puts the finished file in place.
 */
async function atomicWriteBytes(target, bytes, mtimeMs, base = null, beforeRename = null, publish = renameWithRetry) {
  const directory = path.dirname(target)
  if (base) await makeFoldersInside(base, directory)
  else await fsp.mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = path.join(directory, `.fanotes-${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`)
  let handle
  try {
    handle = await fsp.open(temporary, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0), 0o600)
    await handle.writeFile(bytes)
    await handle.sync()
    await handle.close()
    handle = null
    if (Number.isFinite(mtimeMs) && mtimeMs > 0) {
      const when = new Date(mtimeMs)
      await fsp.utimes(temporary, when, when).catch(() => undefined)
    }
    if (beforeRename) await beforeRename()
    await publish(temporary, target)
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined)
    await fsp.rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

/** The id a vault has in the sync state, the share list and the live bindings. */
const vaultIdOf = (root) => crypto.createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 32)

/**
 * @param {object} deps
 * @param {() => Promise<string>} deps.vaultRoot  resolves the active vault root
 * @param {string} deps.userDataDirectory
 * @param {import('electron').SafeStorage} deps.safeStorage
 * @param {() => Promise<boolean>} [deps.keyringReady] false: the keyring does not answer and must not be asked (the call would block)
 * @param {(absolutePath: string) => Promise<void>} [deps.trashItem]
 * @param {() => Record<string, string[]>} [deps.folderLocations]  linked folders of the active vault (logical folder -> real folders)
 * @param {(root: string, relativePath: string, operation: () => Promise<any>) => Promise<any>} [deps.serialize]
 *   runs a sync write or removal in the app's per-note write queue, so it never interleaves with the user's own save
 * @param {(root: string, relativePath: string, next?: Uint8Array) => Promise<void>} [deps.beforeReplace]
 *   called before sync overwrites or removes an existing file (the app keeps a version-history snapshot of notes)
 * @param {(root: string, relativePath: string) => Promise<void>} [deps.beforeRename]
 *   awaited when the new bytes are complete in the temporary file, right before it takes the name of the vault file. A
 *   rejection leaves the vault file as it is (folder-sync/: the share may be gone, or the file was saved meanwhile)
 * @param {(root: string) => Promise<void>} [deps.beforeScan]
 *   awaited before every scan: the .fanote session layer packs dirty working copies into their archives here, so the
 *   scan (and the upload) sees the notes as the user left them. A rejection does not stop the scan.
 * @param {(root: string, relativePath: string, write: () => Promise<object>) => Promise<object>} [deps.aroundArchiveWrite]
 *   runs a guarded write of a `.fanote` (`write`, outside the write queue): the session layer packs that note's
 *   working copy, even an unsettled one, so the compare-and-swap sees the archive with the user's edits and refuses the
 *   write when they changed it (the engine then merges instead of replacing the archive); and it writes and reloads the
 *   copy under the session's lock, so no editor save lands between the two (FanoteSessions.replaceArchive).
 * @param {(relativePath: string) => void | Promise<void>} [deps.afterWrite]
 *   called after sync wrote a `.fanote` (a download, a merge): the session layer reloads clean working copies
 * @param {(relativePath: string) => void | Promise<void>} [deps.afterRemove]
 *   called after sync removed a `.fanote` that existed
 * @param {(temporary: string, target: string, look: () => Promise<import('node:fs').Stats | null>) => Promise<void>} [deps.replaceFile]
 *   the app: replace-read.cjs, whose thread may stand still on a drive that hangs. The folder sync has no such thread, so it looks
 *   and renames without blocking its other work
 * @param {(relativePath: string) => Promise<void>} [deps.holdWrite]
 *   app checks only: awaited in the write queue before the compare-and-swap, so a check can type at that very moment
 */

/**
 * The vault paths this device's sync state knows (tracked files and pending deletes), or null when this vault never
 * synced on this device (no sync state). A state that cannot be read counts as synced (an empty set). The .fanote
 * repair moves a leftover into a linked folder only in a vault that never synced (a finished delete leaves no trace).
 */
async function knownSyncPaths(userDataDirectory, vaultRoot) {
  const vaultId = vaultIdOf(vaultRoot)
  let parsed
  try {
    parsed = JSON.parse(await fsp.readFile(path.join(userDataDirectory, 'sync', `state-${vaultId}.json`), 'utf8'))
  } catch (error) {
    return error?.code === 'ENOENT' ? null : new Set()
  }
  const files = parsed && typeof parsed.files === 'object' && parsed.files ? Object.keys(parsed.files) : []
  return new Set([...files, ...(Array.isArray(parsed?.pendingDeletes) ? parsed.pendingDeletes.filter((item) => typeof item === 'string') : [])])
}

/** The dates the sync knows the note at `relativePath` by (docs/SYNC.md, "A new note under a freed name"); none without a record. */
async function syncedNoteDates(userDataDirectory, vaultRoot, relativePath) {
  try {
    const { files } = JSON.parse(await fsp.readFile(path.join(userDataDirectory, 'sync', `state-${vaultIdOf(vaultRoot)}.json`), 'utf8'))
    const record = files && Object.hasOwn(files, relativePath) ? files[relativePath] : null
    return [record?.created, ...(Array.isArray(record?.dates) ? record.dates : [])].filter((date) => typeof date === 'string')
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
}

/** Whether this vault ever synced on this device (syncHistory.mjs). A state that cannot be read counts as synced. */
async function vaultHasSyncHistory(userDataDirectory, vaultRoot) {
  try {
    return storedStateShowsSync(await fsp.readFile(path.join(userDataDirectory, 'sync', `state-${vaultIdOf(vaultRoot)}.json`), 'utf8'))
  } catch (error) {
    return error?.code !== 'ENOENT'
  }
}

/** Linux: FAT, exFAT and FUSE (USB sticks, cards, some network folders) give a folder another number after a remount. */
const RENUMBERING_FILE_SYSTEMS = new Set([0x4d44, 0x2011bab0, 0x65735546])

const lookAndRename = async (temporary, target, look) => { await look(); await renameWithRetry(temporary, target) }

function createSyncHost({ vaultRoot, userDataDirectory, safeStorage, keyringReady = async () => true, trashItem, folderLocations = () => ({}), serialize = (_root, _relativePath, operation) => operation(), beforeReplace = async () => undefined, beforeRename = null, beforeScan = async () => undefined, aroundArchiveWrite = (_root, _relativePath, write) => write(), afterWrite = () => undefined, afterRemove = () => undefined, replaceFile = lookAndRename, holdWrite = async () => undefined, platform = process.platform }) {
  const stateDirectory = path.join(userDataDirectory, 'sync')
  const statePath = (vaultId) => {
    if (typeof vaultId !== 'string' || !/^[a-f0-9]{16,64}$/u.test(vaultId)) throw new Error('Ungültige Vault-ID.')
    return path.join(stateDirectory, `state-${vaultId}.json`)
  }
  const accountSecretsPath = path.join(stateDirectory, 'account.secret')
  // 'device-keys' holds the keys of accounts without a password. It survives sign-out on purpose.
  const secretsPathFor = (slot) => {
    if (slot === undefined || slot === null) return accountSecretsPath
    if (slot === 'device-keys') return path.join(stateDirectory, 'device-keys.secret')
    throw new Error('Unbekannter Geheimnis-Speicher.')
  }
  const localKeyPath = path.join(stateDirectory, 'account.key')

  const readLocalKey = async () => {
    try {
      const existing = await fsp.readFile(localKeyPath)
      if (existing.length !== LOCAL_KEY_BYTES) throw new Error('Die lokale Sync-Anmeldung konnte nicht entschlüsselt werden.')
      return existing
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      throw error
    }
  }

  const localKey = async () => {
    const existing = await readLocalKey()
    if (existing) return existing
    const created = crypto.randomBytes(LOCAL_KEY_BYTES)
    await atomicWriteBytes(localKeyPath, created, 0)
    return created
  }

  const sealLocal = (json, key) => {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
    const body = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    return `${SECRETS_PREFIX_LOCAL}${Buffer.concat([iv, tag, body]).toString('base64')}`
  }

  const openLocal = (payload, key) => {
    const raw = Buffer.from(payload, 'base64')
    if (raw.length < 12 + 16 + 1) throw new Error('Die lokale Sync-Anmeldung konnte nicht entschlüsselt werden.')
    const iv = raw.subarray(0, 12)
    const tag = raw.subarray(12, 28)
    const body = raw.subarray(28)
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
    } catch {
      throw new Error('Die lokale Sync-Anmeldung konnte nicht entschlüsselt werden.')
    }
  }

  const isSealed = (raw) => raw.startsWith(SECRETS_PREFIX_ENCRYPTED) || raw.startsWith(SECRETS_PREFIX_LOCAL)

  /** Opens a sealed file. Throws while the keyring is locked or when the key does not fit. */
  const openSealed = async (raw) => {
    if (raw.startsWith(SECRETS_PREFIX_ENCRYPTED)) {
      if (!await keyringReady() || !encryptionAvailable()) throw new Error('Die Sync-Anmeldung ist mit dem Schlüsselbund dieses Systems geschützt, der gerade nicht verfügbar ist.')
      return safeStorage.decryptString(Buffer.from(raw.slice(SECRETS_PREFIX_ENCRYPTED.length), 'base64'))
    }
    const key = await readLocalKey()
    if (!key) throw new Error('Die lokale Sync-Anmeldung konnte nicht entschlüsselt werden.')
    return openLocal(raw.slice(SECRETS_PREFIX_LOCAL.length), key)
  }

  /**
   * A sealed file that cannot be opened now (a locked keyring) may hold the only key of an account, so it is never replaced
   * unseen. The device keys stay as they are: the write is refused. The sign-in is moved aside as a copy, so signing in
   * again keeps working; signing out (`removing`) removes the sign-in, as asked.
   */
  const keepUnreadableSecrets = async (secretsPath, slot, removing) => {
    const raw = await fsp.readFile(secretsPath, 'utf8').catch((error) => {
      if (error?.code === 'ENOENT') return null
      throw error
    })
    if (raw === null || !raw.trim() || raw.startsWith(SECRETS_PREFIX_PLAIN)) return
    if (isSealed(raw) && await openSealed(raw).then(() => true, () => false)) return
    if (slot === 'device-keys') throw new Error(DEVICE_KEYS_UNREADABLE)
    if (removing) return
    const copy = `${secretsPath}.unreadable-${crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16)}`
    await atomicWriteBytes(copy, Buffer.from(raw, 'utf8'), 0)
  }

  /** Vault path or linked-folder path to the real file. `forChange`: refused inside a linked folder that is offline. */
  const locate = async (root, relativePath, options = {}) => {
    const { map, offline } = await linkedFolderState(folderLocations(root))
    if (options.forChange) {
      const folder = underFolder(offline, normalizeRelative(relativePath).join('/'))
      if (folder) throw unavailableError(folder)
    }
    const linked = await resolveLinked(map, relativePath, options)
    return linked ?? resolveInside(root, relativePath, options)
  }

  /**
   * Last resort for a removal when the desktop has no trash (network shares, some Linux setups): the file is moved
   * under the user-data directory instead of being deleted, so a delete from another device can always be undone.
   */
  const keepRemoved = async (root, relativePath, target) => {
    const stamp = new Date().toISOString().replace(/[:.]/gu, '-')
    const destination = path.join(stateDirectory, 'removed', vaultIdOf(root), stamp, ...normalizeRelative(relativePath))
    await fsp.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 })
    try {
      await renameWithRetry(target, destination)
    } catch (error) {
      if (error?.code !== 'EXDEV') throw error
      await fsp.copyFile(target, destination, fs.constants.COPYFILE_EXCL)
      await fsp.unlink(target)
    }
    return destination
  }

  const encryptionAvailable = () => {
    try { return safeStorage.isEncryptionAvailable() } catch { return false }
  }

  /** A sync cycle is bound to the vault it started in: once the root changed, nothing may be read or written. */
  const currentRoot = async (expectedVaultId) => {
    const root = await vaultRoot()
    if (typeof expectedVaultId === 'string' && expectedVaultId && vaultIdOf(root) !== expectedVaultId) {
      throw new Error('Der Vault wurde gewechselt. Der Sync-Durchlauf wurde abgebrochen.')
    }
    return root
  }

  return {
    async vaultId() {
      return vaultIdOf(await vaultRoot())
    },
    /**
     * Tells the vault folder itself from another one, wherever it lies: its file number and creation time stay when it is renamed
     * or moved on its drive; a copy or a new folder at the same path has its own. Empty when the file system knows no
     * creation time (Node then reports the last change, which every new file moves) or numbers its folders anew at every mount.
     */
    async vaultMark(expectedVaultId) {
      const root = await currentRoot(expectedVaultId)
      if (RENUMBERING_FILE_SYSTEMS.has((await fsp.statfs(root).catch(() => null))?.type)) return ''
      const info = await fsp.stat(root, { bigint: true })
      return info.ino > 0n && info.birthtimeNs > 0n && info.birthtimeNs !== info.ctimeNs ? `${info.ino}:${info.birthtimeNs}` : ''
    },
    /** True when a kept state other than `exceptId` has `name` as a key (shares are kept per vault: was this one in another vault?). */
    async otherStateNames(name, exceptId) {
      if (typeof name !== 'string' || !/^[\w-]{1,128}$/u.test(name)) return false
      for (const file of await fsp.readdir(stateDirectory).catch(() => [])) {
        const id = /^state-([a-f0-9]{64})\.json$/u.exec(file)?.[1]
        if (!id || id === exceptId) continue
        const target = statePath(id)
        const info = await fsp.lstat(target).catch(() => null)
        if (!info?.isFile() || info.size > MAX_STATE_BYTES) continue
        if ((await fsp.readFile(target, 'utf8').catch(() => '')).includes(`"${name}":{`)) return true
      }
      return false
    },
    async scan(expectedVaultId, complete = false) {
      const root = await currentRoot(expectedVaultId)
      // A session layer that cannot pack must not stop the sync: the working copy keeps the edits, and the archive
      // on disk is simply as of the last pack.
      await Promise.resolve().then(() => beforeScan(root)).catch(() => undefined)
      return scanVault(root, await linkedFolderMap(folderLocations(root)), complete)
    },
    /** Linked folders that are offline now: what is missing under them is not gone, and nothing may be written there. */
    async unavailable(expectedVaultId) {
      const root = await currentRoot(expectedVaultId)
      return (await linkedFolderState(folderLocations(root))).offline
    },
    /** Size and modification time as `scan` reports them, or null when the file is gone (chunked uploads check it). */
    async stat(relativePath, expectedVaultId) {
      const root = await currentRoot(expectedVaultId)
      const { target, exists } = await locate(root, relativePath, { allowMissing: true })
      if (!exists) return null
      const info = await fsp.lstat(target).catch((error) => (error?.code === 'ENOENT' ? null : Promise.reject(error)))
      if (!info || !info.isFile()) return null
      return { size: info.size, mtimeMs: Math.round(info.mtimeMs) }
    },
    async read(relativePath, expectedVaultId) {
      const root = await currentRoot(expectedVaultId)
      const { target } = await locate(root, relativePath)
      const info = await fsp.lstat(target)
      if (!info.isFile()) throw new Error('Die Datei ist keine reguläre Datei.')
      if (info.size > MAX_FILE_BYTES) throw new Error('Die Datei ist zu groß für den Sync.')
      const handle = await openWithRetry(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
      try {
        return new Uint8Array(await handle.readFile())
      } finally {
        await handle.close()
      }
    },
    async write(relativePath, bytes, mtimeMs, expectedVaultId, expect) {
      if (platform === 'win32' && isWindowsUnsafePath(normalizeRelative(relativePath).join('/'))) throw new Error('Dieser Dateiname ist unter Windows nicht erlaubt.')
      if (!(bytes instanceof Uint8Array)) throw new Error('Der Sync-Inhalt muss binär sein.')
      if (bytes.byteLength > MAX_FILE_BYTES) throw new Error('Die Datei ist zu groß für den Sync.')
      const root = await currentRoot(expectedVaultId)
      const normalizedPath = normalizeRelative(relativePath).join('/')
      const replace = () => serialize(root, normalizedPath, async () => {
        await holdWrite(normalizedPath)
        const { target, relativePath: normalized, exists, base = root } = await locate(root, relativePath, { allowMissing: true, forChange: true })
        // Compare-and-swap: the engine decided on the bytes it read earlier; a save that landed since (the write
        // queue serialises it with this write) must not be replaced. Checked here, inside the queue, so nothing can
        // slip in between the check and the rename.
        const stale = () => new Error(`SYNC_STALE: ${normalized} changed since it was read.`)
        const holdsExpected = async () => crypto.createHash('sha256').update(await fsp.readFile(target)).digest('hex') === expect.sha256
        const guarded = Boolean(expect && typeof expect === 'object' && 'sha256' in expect)
        // Taken before the bytes are read: the very file that was compared.
        const read = guarded && exists ? await fsp.lstat(target) : null
        if (guarded && (expect.sha256 === null ? exists : !exists || !await holdsExpected())) throw stale()
        if (exists) await beforeReplace(root, normalized, bytes)
        // Another program is in no queue of ours: the file that was compared is looked at again right before it is replaced.
        const look = async () => {
          const now = await fsp.lstat(target).catch((error) => { if (error?.code === 'ENOENT') return null; throw error })
          if (Boolean(now) !== exists || (now && !sameFileIdentity(now, read) && !(now.isFile() && await holdsExpected()))) throw stale()
          return now
        }
        const publish = guarded ? (temporary) => replaceFile(temporary, target, look).catch((error) => { throw error?.code === 'EEXIST' ? stale() : error }) : undefined
        await atomicWriteBytes(target, bytes, Number(mtimeMs), base, beforeRename && (() => beforeRename(root, normalized)), publish)
        const info = await fsp.lstat(target)
        return { path: normalized, size: info.size, mtimeMs: Math.round(info.mtimeMs), ctimeMs: Math.round(info.ctimeMs) }
      })
      const written = expect && FANOTE_PATH.test(normalizedPath) ? await aroundArchiveWrite(root, normalizedPath, replace) : await replace()
      // Outside the write queue: the hook may take its own locks (a working copy being reloaded).
      if (FANOTE_PATH.test(written.path)) await Promise.resolve().then(() => afterWrite(written.path)).catch(() => undefined)
      return written
    },
    async remove(relativePath, expectedVaultId, expect) {
      const root = await currentRoot(expectedVaultId)
      const normalizedPath = normalizeRelative(relativePath).join('/')
      const removed = await serialize(root, normalizedPath, async () => {
        const { target, exists } = await locate(root, relativePath, { allowMissing: true, forChange: true })
        if (!exists) return false
        const info = await fsp.lstat(target)
        if (!info.isFile()) throw new Error('Nur Dateien können über den Sync entfernt werden.')
        // Compare-and-swap like `write`: the engine decided to delete the bytes it read earlier; a save that landed
        // since (serialised with this removal by the write queue) must not go to the trash.
        if (expect && typeof expect === 'object' && typeof expect.sha256 === 'string' && crypto.createHash('sha256').update(await fsp.readFile(target)).digest('hex') !== expect.sha256) {
          throw new Error(`SYNC_STALE: ${normalizedPath} changed since it was read.`)
        }
        await beforeReplace(root, normalizedPath)
        if (trashItem) {
          try {
            await trashItem(target)
            return true
          } catch {
            // No trash on this desktop: the file is kept under the user-data directory instead.
          }
        }
        await keepRemoved(root, normalizedPath, target)
        return true
      })
      if (removed && FANOTE_PATH.test(normalizedPath)) await Promise.resolve().then(() => afterRemove(normalizedPath)).catch(() => undefined)
    },
    async readState(vaultId) {
      try {
        const info = await fsp.lstat(statePath(vaultId))
        // Something is there that is no state: '' (unreadable), not null (none). See syncHistory.mjs.
        if (!info.isFile() || info.size > MAX_STATE_BYTES) return ''
        return await fsp.readFile(statePath(vaultId), 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') return null
        throw error
      }
    },
    async writeState(vaultId, json) {
      const target = statePath(vaultId)
      if (json === null) {
        await fsp.rm(target, { force: true })
        return
      }
      if (typeof json !== 'string' || Buffer.byteLength(json) > MAX_STATE_BYTES) throw new Error('Der Sync-Zustand ist ungültig.')
      await atomicWriteBytes(target, Buffer.from(json, 'utf8'), 0)
    },
    async readSecrets(slot) {
      const secretsPath = secretsPathFor(slot)
      let raw
      try {
        raw = await fsp.readFile(secretsPath, 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') return null
        throw error
      }
      if (raw.startsWith(SECRETS_PREFIX_PLAIN)) {
        await fsp.rm(secretsPath, { force: true })
        return null
      }
      // Keys in a form this version does not know are there, not missing: only a missing file means "no keys".
      if (slot === 'device-keys' && raw.trim() && !isSealed(raw)) throw new Error(DEVICE_KEYS_UNREADABLE)
      return isSealed(raw) ? openSealed(raw) : null
    },
    async writeSecrets(json, slot) {
      const secretsPath = secretsPathFor(slot)
      if (json !== null && (typeof json !== 'string' || json.length > 64 * 1024)) throw new Error('Die Sync-Anmeldedaten sind ungültig.')
      await keepUnreadableSecrets(secretsPath, slot, json === null)
      if (json === null) {
        await fsp.rm(secretsPath, { force: true })
        return
      }
      let encoded = null
      if (await keyringReady() && encryptionAvailable()) {
        try {
          encoded = `${SECRETS_PREFIX_ENCRYPTED}${safeStorage.encryptString(json).toString('base64')}`
        } catch {
          encoded = null
        }
      }
      if (!encoded) encoded = sealLocal(json, await localKey())
      await atomicWriteBytes(secretsPath, Buffer.from(encoded, 'utf8'), 0)
    },
  }
}

const SYNC_CHANNELS = Object.freeze({
  vaultId: 'fanotes:sync-vault-id',
  scan: 'fanotes:sync-scan',
  read: 'fanotes:sync-read',
  write: 'fanotes:sync-write',
  remove: 'fanotes:sync-remove',
  unavailable: 'fanotes:sync-unavailable',
  stat: 'fanotes:sync-stat',
  vaultMark: 'fanotes:sync-vault-mark',
  otherStateNames: 'fanotes:sync-other-state-names',
  arriving: 'fanotes:sync-arriving',
  readState: 'fanotes:sync-read-state',
  writeState: 'fanotes:sync-write-state',
  readSecrets: 'fanotes:sync-read-secrets',
  writeSecrets: 'fanotes:sync-write-secrets',
})

function registerSyncIpc(handle, host, { arriving = () => undefined } = {}) {
  handle(SYNC_CHANNELS.vaultId, () => host.vaultId())
  handle(SYNC_CHANNELS.scan, (_event, expectedVaultId, complete) => host.scan(expectedVaultId, complete === true))
  handle(SYNC_CHANNELS.read, (_event, relativePath, expectedVaultId) => host.read(relativePath, expectedVaultId))
  handle(SYNC_CHANNELS.write, (_event, relativePath, bytes, mtimeMs, expectedVaultId, expect) => host.write(relativePath, coerceSyncBytes(bytes), mtimeMs, expectedVaultId, expect))
  handle(SYNC_CHANNELS.remove, (_event, relativePath, expectedVaultId, expect) => host.remove(relativePath, expectedVaultId, expect))
  handle(SYNC_CHANNELS.unavailable, (_event, expectedVaultId) => host.unavailable(expectedVaultId))
  handle(SYNC_CHANNELS.stat, (_event, relativePath, expectedVaultId) => host.stat(relativePath, expectedVaultId))
  handle(SYNC_CHANNELS.vaultMark, (_event, expectedVaultId) => host.vaultMark(expectedVaultId))
  handle(SYNC_CHANNELS.otherStateNames, (_event, name, exceptId) => host.otherStateNames(name, exceptId))
  handle(SYNC_CHANNELS.arriving, (_event, paths, vaultId) => arriving(vaultId, paths))
  handle(SYNC_CHANNELS.readState, (_event, vaultId) => host.readState(vaultId))
  handle(SYNC_CHANNELS.writeState, (_event, vaultId, json) => host.writeState(vaultId, json))
  handle(SYNC_CHANNELS.readSecrets, (_event, slot) => host.readSecrets(slot))
  handle(SYNC_CHANNELS.writeSecrets, (_event, json, slot) => host.writeSecrets(json, slot))
}

module.exports = { coerceSyncBytes, createSyncHost, knownSyncPaths, makeFoldersInside, registerSyncIpc, SYNC_CHANNELS, resolveInside, normalizeRelative, syncedNoteDates, vaultHasSyncHistory, vaultIdOf }
