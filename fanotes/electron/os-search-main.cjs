'use strict'

// Main-process side of the system search: keeps the sidecars of the current vault in step with what the
// renderer's document index holds, owns the on/off switch (sidecars, launcher files, registry entries), and
// turns fanotes://open links and sidecar files into "open this note". No Electron import; the caller passes
// what it knows, so this is testable in plain Node.

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const core = require('./os-search-core.cjs')
const store = require('./os-search-store.cjs')
const linux = require('./os-search-linux.cjs')
const windows = require('./os-search-windows.cjs')
const cloud = require('./cloud-folders.cjs')

/** Files the plain-Node entry needs (copied to `<userData>/os-search/runtime`). */
const RUNTIME_FILES = [
  'os-search-entry.cjs', 'os-search-cli.cjs', 'os-search-core.cjs', 'os-search-store.cjs', 'os-search-service.cjs', 'dbus-lite.cjs', 'exclusion-list.cjs',
]
const UNIT_KINDS = new Set(['note', 'ink', 'pdf-page', 'worksheet', 'annotations', 'scene', 'bible'])
const MAX_UPSERTS = 100
const MAX_UNITS = 4000
const MAX_UNIT_CHARS = 400_000
const MAX_PAYLOAD_CHARS = 8_000_000
const MAX_PATHS = 100_000
const HEAD_BYTES = 8192

/** The validated form of a renderer payload, or null. Nothing here trusts the renderer. */
function sanitizePayload(payload) {
  if (!payload || typeof payload !== 'object') return null
  const upserts = []
  // Documents that did not fit the payload cap: not written (an empty one would delete the sidecar), reported back so the renderer sends them again.
  const deferred = []
  let chars = 0
  for (const doc of Array.isArray(payload.upserts) ? payload.upserts.slice(0, MAX_UPSERTS) : []) {
    if (!doc || typeof doc.path !== 'string' || !core.validNotePath(doc.path)) continue
    const units = []
    const before = chars
    let overflow = false
    for (const unit of Array.isArray(doc.units) ? doc.units.slice(0, MAX_UNITS) : []) {
      if (!unit || typeof unit.text !== 'string' || !UNIT_KINDS.has(unit.kind)) continue
      const text = unit.text.slice(0, MAX_UNIT_CHARS)
      chars += text.length
      if (chars > MAX_PAYLOAD_CHARS) { overflow = true; break }
      units.push({ kind: unit.kind, source: typeof unit.source === 'string' ? unit.source.slice(0, 20) : 'text', ...(Number.isSafeInteger(unit.page) && unit.page > 0 ? { page: unit.page } : {}), text })
    }
    if (overflow && upserts.length) { chars = before; deferred.push(doc.path); continue }
    upserts.push({ path: doc.path, title: typeof doc.title === 'string' ? doc.title.slice(0, 300) : doc.path, units })
  }
  const paths = (list) => (Array.isArray(list) ? list.slice(0, MAX_PATHS).filter((value) => typeof value === 'string' && value.length <= 1024) : null)
  const removes = paths(payload.removes) ?? []
  const keep = payload.keep === undefined ? null : paths(payload.keep)
  return { upserts, removes, keep, deferred }
}

/** `{ vaultId, path }` from a sidecar file, or null. Only a regular `.fnsearch` file; only its header is read. */
async function readSidecarLink(file) {
  try {
    if (typeof file !== 'string' || !path.isAbsolute(file) || !file.toLowerCase().endsWith(core.SIDECAR_EXTENSION)) return null
    const handle = await fsp.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
    try {
      const info = await handle.stat()
      if (!info.isFile()) return null
      const buffer = Buffer.alloc(Math.min(HEAD_BYTES, info.size))
      await handle.read(buffer, 0, buffer.length, 0)
      const header = core.parseSidecarHeader(buffer.toString('utf8'))
      return header ? { vaultId: header.vaultId, path: header.path } : null
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

/** The note a launch asks for: an open link, or `--open-sidecar <file>`. */
async function noteLinkFromArgv(argv) {
  const direct = core.openLinkFromArgv(argv)
  if (direct) return direct
  if (!Array.isArray(argv)) return null
  const at = argv.indexOf('--open-sidecar')
  if (at >= 0) return readSidecarLink(argv[at + 1])
  // A file manager or the desktop file of a package passes the sidecar as a plain path.
  const plain = argv.find((arg) => typeof arg === 'string' && path.isAbsolute(arg) && arg.toLowerCase().endsWith(core.SIDECAR_EXTENSION))
  return plain ? readSidecarLink(plain) : null
}

/**
 * @param {{
 *   userData: string, documentsDir: string, home?: string, dataHome?: string, platform?: string,
 *   command: string, windowsExe?: string, runCommand?: Function, registry?: object, sourceDir?: string,
 *   cloud?: { env?: object, syncRoots?: string[], exists?: Function, readdir?: Function, realpath?: Function },
 * }} options
 */
function createOsSearch(options) {
  const platform = options.platform ?? process.platform
  const sourceDir = options.sourceDir ?? __dirname
  const stores = new Map()
  let applied = ''

  const vaultId = (vaultPath) => require('./vault-exclusions.cjs').vaultKey(vaultPath, platform)
  const excludedOf = (settings) => core.parseExcluded([settings?.syncExcludedFolders, settings?.mcpExcludedFolders].filter(Boolean).join('\n'))
  const homeDir = () => options.home || require('node:os').homedir()

  // The sidecars are plain text: never inside a cloud-synced folder. Documents in a cloud folder (OneDrive Known Folder
  // Move, Dropbox, Nextcloud, ...) moves the files to a local folder the indexers still cover; with no safe place the
  // feature stays off and the settings say why.
  let syncRootsCache = null
  const cloudOf = (dir) => {
    if (platform === 'win32' && !syncRootsCache) syncRootsCache = options.cloud?.syncRoots ?? cloud.readWindowsSyncRoots()
    return cloud.detectCloudFolder(dir, { platform, home: homeDir(), syncRoots: syncRootsCache ?? options.cloud?.syncRoots ?? [], env: options.cloud?.env, exists: options.cloud?.exists, readdir: options.cloud?.readdir, realpath: options.cloud?.realpath })
  }
  /** { root, provider, relocated, blocked }: where `FaNotes Search/` goes. `provider` names the cloud service of Documents. */
  let place = null
  const locate = () => {
    const provider = cloudOf(options.documentsDir)
    if (!provider) return (place = { root: options.documentsDir, provider: '', relocated: false, blocked: false })
    for (const candidate of [homeDir(), path.join(options.userData, 'os-search', 'files')]) {
      if (!cloudOf(candidate)) return (place = { root: candidate, provider, relocated: true, blocked: false })
    }
    return (place = { root: '', provider, relocated: false, blocked: true })
  }
  const where = () => place ?? locate()
  const folderOf = (vaultPath) => (where().blocked ? '' : store.vaultFolder(where().root, path.basename(vaultPath) || 'Vault', vaultId(vaultPath)))
  const sameDir = (a, b) => (platform === 'win32' ? String(a).replace(/\\/gu, '/').toLowerCase() === String(b).replace(/\\/gu, '/').toLowerCase() : a === b)
  const underRoot = (dir, root) => {
    const norm = (value) => { const text = String(value).replace(/\\/gu, '/').replace(/\/+$/u, ''); return platform === 'win32' ? text.toLowerCase() : text }
    return norm(dir).startsWith(`${norm(path.join(root, store.FOLDER_NAME)).replace(/\\/gu, '/')}/`)
  }
  /** State entries whose sidecars are not where the current place puts them (an earlier root, or an older id of this vault). */
  const staleVaultIds = (vaultPath) => {
    const current = vaultId(vaultPath)
    const own = new Set(require('./vault-exclusions.cjs').vaultKeys(vaultPath, platform))
    const root = where().root
    return Object.entries(store.readState(options.userData).vaults).filter(([id, vault]) => ((root && !underRoot(vault.dir, root)) || (own.has(id) && !sameDir(vault.dir, folderOf(vaultPath)))) && !(id === current && sameDir(vault.dir, folderOf(vaultPath)))).map(([id]) => id)
  }
  const clearFolder = (dir) => store.createSidecarStore({ dir, vaultId: '0'.repeat(32), vaultName: '' }).clear().catch(() => undefined)
  /** Sidecars an earlier version (or an earlier place) left in a cloud-synced folder go; nothing else is touched. */
  const purgeCloudCopies = async (vaultPath) => {
    const current = vaultPath ? folderOf(vaultPath) : ''
    const dirs = new Set()
    if (vaultPath && options.documentsDir && cloudOf(options.documentsDir)) dirs.add(store.vaultFolder(options.documentsDir, path.basename(vaultPath) || 'Vault', vaultId(vaultPath)))
    for (const vault of Object.values(store.readState(options.userData).vaults)) if (vault.dir !== current && cloudOf(vault.dir)) dirs.add(vault.dir)
    for (const dir of dirs) if (dir !== current) await clearFolder(dir)
  }
  /** The place changed (or the vault id did): the sidecar folders at the old place are removed, nothing else. */
  const purgeRelocated = async (vaultPath) => {
    const vaults = store.readState(options.userData).vaults
    for (const id of staleVaultIds(vaultPath)) {
      if (!sameDir(vaults[id].dir, folderOf(vaultPath))) await clearFolder(vaults[id].dir)
    }
  }

  const storeFor = (vaultPath, settings) => {
    const id = vaultId(vaultPath)
    let entry = stores.get(id)
    if (!entry) {
      entry = store.createSidecarStore({ dir: folderOf(vaultPath), vaultId: id, vaultName: path.basename(vaultPath) || 'Vault', excluded: excludedOf(settings) })
      stores.set(id, entry)
    }
    return entry
  }

  /** Copies the plain-Node entry; returns its path or ''. */
  const syncRuntime = () => {
    const target = path.join(options.userData, 'os-search', 'runtime')
    try {
      fs.mkdirSync(target, { recursive: true })
      for (const name of RUNTIME_FILES) {
        const data = fs.readFileSync(path.join(sourceDir, name))
        let same = false
        try { same = data.equals(fs.readFileSync(path.join(target, name))) } catch { same = false }
        if (!same) fs.writeFileSync(path.join(target, name), data)
      }
      return path.join(target, 'os-search-entry.cjs')
    } catch {
      return ''
    }
  }

  const supported = platform === 'linux' || platform === 'win32'
  const exeForWindows = () => options.windowsExe || process.env.PORTABLE_EXECUTABLE_FILE || options.command

  const writeVaultState = async (vaultPath) => {
    const previous = store.readState(options.userData)
    const id = vaultId(vaultPath)
    const vaults = { ...previous.vaults }
    for (const stale of staleVaultIds(vaultPath)) delete vaults[stale]
    vaults[id] = { name: path.basename(vaultPath) || 'Vault', dir: folderOf(vaultPath), path: vaultPath }
    await store.writeState(options.userData, { enabled: true, current: id, vaults })
  }

  /** Everything off: sidecars of every known vault, the state, launcher files, registry entries. */
  const disable = async () => {
    const state = store.readState(options.userData)
    for (const vault of Object.values(state.vaults)) {
      await store.createSidecarStore({ dir: vault.dir, vaultId: '0'.repeat(32), vaultName: '' }).clear().catch(() => undefined)
    }
    for (const entry of stores.values()) await entry.clear().catch(() => undefined)
    stores.clear()
    await fsp.rm(path.join(options.userData, 'os-search'), { recursive: true, force: true }).catch(() => undefined)
    if (platform === 'linux') await linux.uninstall({ home: options.home, dataHome: options.dataHome, runCommand: options.runCommand }).catch(() => undefined)
    if (platform === 'win32') await windows.unregister(options.registry ?? {}).catch(() => undefined)
  }

  /** Call after the settings or the vault changed (and once at start). Serialised by the caller's queue. */
  const apply = async (settings, vaultPath) => {
    if (!supported) return
    const enabled = settings?.osSearchEnabled !== false
    if (!enabled) {
      const wasOn = store.readState(options.userData).enabled || fs.existsSync(path.join(options.userData, 'os-search'))
      applied = 'off'
      if (wasOn) await disable()
      return
    }
    if (!vaultPath) return
    const previousRoot = place?.root
    locate()
    if (previousRoot !== undefined && previousRoot !== place.root) stores.clear()
    if (place.blocked) {
      const key = `blocked|${vaultPath}`
      if (applied !== key) {
        applied = key
        await purgeCloudCopies(vaultPath)
        if (Object.keys(store.readState(options.userData).vaults).length) await store.writeState(options.userData, { enabled: false, current: '', vaults: {} })
      }
      return
    }
    const key = `on|${vaultPath}|${place.root}`
    const entry = storeFor(vaultPath, settings)
    await entry.setExcluded(excludedOf(settings))
    if (applied !== key) {
      applied = key
      await purgeCloudCopies(vaultPath)
      await purgeRelocated(vaultPath)
      await writeVaultState(vaultPath)
      // Keep the copy of the plain-Node entry current for launcher files from an earlier version.
      if (platform === 'linux' && linux.isInstalled({ home: options.home, dataHome: options.dataHome })) syncRuntime()
    }
  }

  /** One batch from the renderer's index. Ignored while the feature is off. */
  const sync = async (payload, settings, vaultPath) => {
    if (!supported || !vaultPath) return { changed: 0, total: 0 }
    // Off in the main process (the renderer's switch may be ahead of the saved setting): the caller retries later.
    if (settings?.osSearchEnabled === false) return { changed: 0, total: 0, off: true }
    if (where().blocked) return { changed: 0, total: 0, off: true }
    const clean = sanitizePayload(payload)
    if (!clean) return { changed: 0, total: 0 }
    const result = await storeFor(vaultPath, settings).apply({ upserts: clean.upserts, removes: clean.removes, ...(clean.keep ? { keep: clean.keep } : {}) })
    return clean.deferred.length ? { ...result, deferred: clean.deferred } : result
  }

  const setup = async () => {
    if (platform === 'linux') {
      const entry = syncRuntime()
      if (!entry) throw new Error('The search helper could not be copied.')
      const done = await linux.install({ command: options.command, opener: options.opener, entry, userData: options.userData, home: options.home, dataHome: options.dataHome, runCommand: options.runCommand })
      return { platform, files: done.files, scriptsPath: done.scriptsPath, hint: linux.hyprlandHint(done.scriptsPath) }
    }
    if (platform === 'win32') {
      const ok = await windows.register(exeForWindows(), options.registry ?? {})
      if (!ok) throw new Error('The Windows registration failed.')
      return { platform, files: [], scriptsPath: '', hint: '' }
    }
    throw new Error('System search is not available on this platform.')
  }

  const status = async (settings, vaultPath) => {
    const base = { supported, platform, enabled: supported && settings?.osSearchEnabled !== false, folder: '', count: 0, integrated: false, scriptsPath: '', hint: '', warning: '', cloud: '' }
    if (!base.supported || !vaultPath) return base
    locate()
    base.cloud = place.provider
    if (place.blocked) {
      base.warning = 'cloud-off'
      return base
    }
    const folder = folderOf(vaultPath)
    let count = 0
    try { count = (await fsp.readdir(folder)).filter((name) => name.endsWith(core.SIDECAR_EXTENSION)).length } catch { count = 0 }
    base.folder = folder
    base.count = count
    if (place.relocated) base.warning = 'cloud-moved'
    if (platform === 'linux') {
      base.integrated = linux.isInstalled({ home: options.home, dataHome: options.dataHome })
      if (base.integrated) {
        const dataHome = options.dataHome || path.join(options.home || require('node:os').homedir(), '.local', 'share')
        base.scriptsPath = path.join(dataHome, 'fanotes', 'os-search')
        base.hint = linux.hyprlandHint(base.scriptsPath)
      }
    } else {
      base.integrated = await windows.isRegistered(exeForWindows(), options.registry ?? {})
      if (!windows.isUnderDefaultIndex(place.root)) base.warning = base.warning || 'not-indexed'
    }
    return base
  }

  /** The note path for a link, when the link names the open vault and the note is really inside it. */
  const resolveLink = async (link, vaultPath) => {
    if (!link || !vaultPath) return { error: 'no-vault' }
    if (!require('./vault-exclusions.cjs').vaultKeys(vaultPath, platform).includes(link.vaultId)) return { error: 'other-vault' }
    const real = await core.resolveInsideVault(vaultPath, link.path, fsp, options.locate ? (logical) => options.locate(vaultPath, logical) : null)
    return real ? { path: link.path } : { error: 'missing' }
  }

  return { apply, disable, resolveLink, setup, status, sync, syncRuntime }
}

module.exports = { RUNTIME_FILES, createOsSearch, noteLinkFromArgv, readSidecarLink, sanitizePayload }
