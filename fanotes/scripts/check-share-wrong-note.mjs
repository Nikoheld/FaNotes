// An upload that happens by itself (a live link, a shared folder, a share with a person, a shared live note) sends only
// the note that was shared: the exact file, a valid alias of it, or the archive the share remembers. Never another
// note that has its name now, never an unreadable one as empty text. Unknown: nothing is sent, the server keeps the
// last version and the share says why.
//
// Nothing of the decision is faked: real vault folders in a temp directory, the app's converter (fanote-convert.cjs),
// the app's archive mount (fanote-mount.cjs) for reading and for the tree, main's lookup (share-source.cjs), the upload
// queue the app calls after every save (share.ts) and the real share server (fanotes-site/share-api.mjs) on 127.0.0.1.
// Runs on a checkout without share-source.cjs too (there the wrong uploads show). Synthetic notes only.
// Usage: node scripts/check-share-wrong-note.mjs  (ONLY=<part of a scene's name>: these scenes). All of them run in PARTS (3)
// processes side by side, each with its own server and vaults.
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readFamdOwnerCases } from './lib/famd-owner-cases.mjs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
if (!process.env.ONLY && !process.env.ONLY_LIST && !process.env.PART) {
  const parts = Math.max(1, Number(process.env.PARTS) || 3)
  const results = await Promise.all(Array.from({ length: parts }, (_, part) => new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, PART: `${part + 1}/${parts}` }, stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    child.stdout.on('data', (chunk) => { out += chunk; process.stdout.write(chunk) })
    child.on('close', (code) => { resolve({ code, counts: /(\d+) passed, (\d+) failed\s*$/u.exec(out) }) })
  })))
  const sum = (index) => results.reduce((total, { counts }) => total + Number(counts?.[index] ?? 0), 0)
  const whole = results.every(({ code, counts }) => code === 0 && counts && Number(counts[1]) > 0)
  console.log(`all ${parts} parts: ${sum(1)} passed, ${sum(2)} failed${whole ? '' : ', not all of them ran to the end'}`)
  process.exit(whole ? 0 : 1)
}
const require = createRequire(import.meta.url)
const convert = require('../electron/fanote-convert.cjs')
const famd = require('../electron/famd.cjs')
const { createFamdOwners } = require('../electron/famd-owner.cjs')
const famdIsDamaged = existsSync(path.join(appRoot, 'electron', 'famdDamage.mjs')) ? require('../electron/famdDamage.mjs').famdIsDamaged : null
const { createImporter } = require('../electron/fanote-import.cjs')
const layout = require('../electron/fanote-layout.cjs')
const store = require('../electron/fanote-store.cjs')
const { FanoteVault, mapTreeEntries } = require('../electron/fanote-mount.cjs')
const folderLocations = require('../electron/folder-locations.cjs')
const presence = require('../electron/entry-presence.cjs')
const { createSyncHost } = require('../electron/sync.cjs')
const { isListedTreeFile } = require('../electron/tree-files.cjs')
const { createTreeReader } = require('../electron/tree-reader.cjs')
const { mergeTreeEntries } = require('../electron/tree-scan.cjs')
const shareList = existsSync(path.join(appRoot, 'electron', 'share-list.cjs')) ? require('../electron/share-list.cjs') : null
const shareSource = existsSync(path.join(appRoot, 'electron', 'share-source.cjs')) ? require('../electron/share-source.cjs') : null

const scratch = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'share-wrong-note-'))
const shareDir = path.join(scratch, 'shares')
mkdirSync(shareDir, { recursive: true })
Object.assign(process.env, { FANOTES_SHARE_DIR: shareDir, FANOTES_PROFILE_DIR: path.join(scratch, 'profiles'), FANOTES_SYNC_DIR: path.join(scratch, 'sync'), FANOTES_MCP_DIR: path.join(scratch, 'mcp'), FANOTES_SYNC_REGISTER_PER_HOUR: '1000' })
const deadline = setTimeout(() => { console.log('not ok - the whole check timed out'); process.exit(1) }, 900_000)
deadline.unref()

// The app waits 1.5 s after a save before it sends; here that wait is short.
const realTimeout = globalThis.setTimeout
globalThis.setTimeout = (run, ms, ...rest) => realTimeout(run, ms === 1_500 ? 60 : ms, ...rest)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const utf8 = (text) => new TextEncoder().encode(text)
const exists = (target) => fsp.lstat(target).then(() => true, () => false)
const T0 = Date.parse('2026-03-01T10:00:00.000Z')
const NATIVE = '2026-03-02T08:00:00.000Z'
const INK_ID = 'synthetic-ink'
const MARKER = `<!-- fanotes-ink:${INK_ID} -->\n`
/** `count` strokes of `points` points each, all different. */
const strokesOf = (count, points = 4) => Array.from({ length: count }, (_, index) => ({
  id: `s${index}`, color: '#20222b', width: 3, points: Array.from({ length: points }, (_, at) => ({ x: ((index * 7 + at) % 900) / 1000, y: ((index * 13 + at * 3) % 900) / 1000, pressure: 0.5 })),
}))

// ── A vault as the app's main process shows it to the window ─────────────────────────────────────────────────────────
let vaultCount = 0
/** The vault the window has open (a switch changes it, as in the app). */
let current = null
class Vault {
  constructor() {
    vaultCount += 1
    this.root = path.join(scratch, `vault-${vaultCount}`)
    mkdirSync(this.root, { recursive: true })
    this.id = createHash('sha256').update(this.root).digest('hex').slice(0, 32)
    this.mount = new FanoteVault({ userDataDir: path.join(scratch, `profile-${vaultCount}`), appVersion: 'test', deviceName: () => 'Test', timings: { tickMs: 0 } })
    /** Paths whose bytes cannot be read right now (an offline cloud file, a locked file). */
    this.unreadable = new Set()
    this.minutes = 0
    /** Folders that lie elsewhere on the computer, as folder-locations.json has them: `{ folder: [places] }`. */
    this.links = {}
    /** main.cjs linkedPlaceIdentities: the places as the tree listed them. */
    this.places = new Map()
    /** A folder in it that nobody may open. */
    this.locked = false
  }
  /** "Ordner verknüpfen": `folder` lies in `count` other places from now on. Returns them. */
  async link(folder, count = 1) {
    const places = Array.from({ length: count }, (_, index) => path.join(scratch, `place-${vaultCount}-${folder.replaceAll('/', '-')}-${index + 1}`))
    for (const directory of [this.abs(folder), ...places]) await fsp.mkdir(directory, { recursive: true })
    this.links = { ...this.links, [folder]: places }
    return places
  }
  /** Where a path lies: in the first place of a linked folder that has it. */
  abs(relative) {
    const { roots, primary } = folderLocations.contentRoots(this.links, this.root, relative === '.' ? '' : relative)
    return roots.find((target) => existsSync(target)) ?? primary
  }
  /** An old-format note, written some days ago (a note saved a moment ago is left alone by the converter). */
  async put(relative, text, ageDays = 5) {
    await fsp.mkdir(path.dirname(this.abs(relative)), { recursive: true })
    await fsp.writeFile(this.abs(relative), text)
    const when = new Date(T0 - ageDays * 86_400_000)
    await fsp.utimes(this.abs(relative), when, when)
  }
  /** A note the app made as an archive (no conversion, no journal). */
  async create(relative, text, created) {
    const { bytes } = await store.core.writeFanote({
      kind: 'markdown', title: path.basename(relative, '.fanote'), created, modified: created, generator: store.generatorFor('test'),
      entries: new Map([['note.md', utf8(text)], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
    })
    await fsp.mkdir(path.dirname(this.abs(relative)), { recursive: true })
    // Whole at once, like the app: a sync that looks meanwhile would find it empty and close the live session.
    const temporary = path.join(scratch, `archive-${randomBytes(6).toString('hex')}`)
    await fsp.writeFile(temporary, bytes)
    await fsp.rename(temporary, this.abs(relative))
  }
  /** The app's own conversion, as it runs in the background. */
  /** `during`: runs while the first note is being converted, between reading its files and writing its archive. */
  async convert(explicit = false, during = null) {
    this.minutes += 1
    const renderPreview = during && (async () => { const once = during; during = null; await once?.(); return null })
    const converter = convert.createConverter({ appVersion: 'test', deviceName: 'Test', now: () => T0 + 86_400_000 + this.minutes * 60_000, ...(renderPreview ? { renderPreview } : {}) })
    for (let run = 0; run < 4; run += 1) if ((await converter.runBatch(this.root, { limit: 50, explicit })).finished !== false) break
  }
  /** "Umwandlung rückgängig machen" in the settings. */
  async undoConversion() {
    this.minutes += 1
    return convert.createConverter({ appVersion: 'test', deviceName: 'Test', now: () => T0 + 86_400_000 + this.minutes * 60_000 }).revertVault(this.root)
  }
  async names(dir = '') { return (await fsp.readdir(this.abs(dir || '.'))).filter((name) => !name.startsWith('.')).sort() }
  async tree(dir = '') {
    if (this.locked || Object.keys(this.links).length) return this.linkedTree()
    const entries = []
    for (const item of await fsp.readdir(dir ? this.abs(dir) : this.root, { withFileTypes: true })) {
      if (item.name.startsWith('.')) continue
      const relativePath = dir ? `${dir}/${item.name}` : item.name
      if (item.isDirectory()) entries.push({ name: item.name, relativePath, kind: 'folder', children: await this.tree(relativePath) })
      else entries.push({ name: item.name, relativePath, kind: 'file', extension: path.extname(item.name).slice(1).toLowerCase() })
    }
    return mapTreeEntries(entries, async (entry) => this.abs(entry.relativePath))
  }
  /** The app's own walk (tree-reader.cjs), which follows the links. */
  linkedTree() {
    return createTreeReader({
      folderLocations, folderLocationMap: () => this.links, withTreeIoSlot: (work) => work(), isListedTreeFile, isInsideRoot: folderLocations.isInsideRoot, mergeTreeEntries, mapFanoteTreeEntries: mapTreeEntries, maxDepth: 80,
      onLinkedListing: async (place, entries) => {
        if (this.places.has(place) || !presence.showsEntries(entries.map((entry) => entry.name))) return
        const identity = await presence.folderIdentity(place)
        if (identity) this.places.set(place, identity)
      },
    }).readTreeDirectory(this.root, this.root)
  }
  /** main.cjs resolveVaultPathPhysical for a path in a linked folder; null elsewhere. */
  linked(logical, options) { return folderLocations.resolveLocated({ vault: this.root, logical, map: this.links, ...options }) }
  async physical(relative) {
    const located = await this.linked(relative, { expected: 'file' })
    if (located) return { root: this.root, target: located.target, relativePath: relative }
    const target = this.abs(relative)
    if (!(await fsp.lstat(target)).isFile()) throw new Error('Die gewählte Datei ist keine reguläre Datei.')
    return { root: this.root, target, relativePath: relative }
  }
  /** main.cjs resolveVaultPath: the exact file, else the note inside an archive. */
  async locate(logical) {
    try { return (await this.physical(logical)).target } catch (error) { if (error?.code !== 'ENOENT') throw error }
    const mounted = await this.mount.resolve(logical, (archive) => this.physical(archive))
    if (!mounted || !await exists(mounted.target)) throw Object.assign(new Error(`ENOENT: ${logical}`), { code: 'ENOENT' })
    return mounted.target
  }
  async readFile(logical) {
    if (this.unreadable.has(logical)) throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' })
    return fsp.readFile(await this.locate(logical), 'utf8')
  }
  /** main.cjs readNoteCompanion: what the `.famd` beside the note (or in its archive) holds; `whole`: damaged is an error. */
  async companion(logical, whole) {
    let source
    try { source = await fsp.readFile(await this.locate(logical.replace(/\.[^.]+$/u, '.famd')), 'utf8') } catch (error) { if (error?.code === 'ENOENT') return null; throw error }
    const loaded = famd.openFamdFile(source)
    if (whole === true && (loaded.damaged || (!loaded.updatedAt && famdIsDamaged?.(source, { parseFamd: famd.parseFamd, companion: !/\.famd$/iu.test(logical) })))) throw new Error('The handwriting of the note is damaged.')
    const ink = loaded.ink ? { id: INK_ID, title: 'Handschrift', updatedAt: T0, drawingJson: JSON.stringify(loaded.ink), ...(loaded.packedInk?.columns ? { packedInk: loaded.packedInk } : {}) } : null
    return { ink, textFields: loaded.textFields ?? [] }
  }
  /** Writes the handwriting of a loose note, as the app stores it. */
  async draw(relative, strokes, extra = {}) {
    const ink = strokes ? { schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: 1273, strokes, createdAt: NATIVE, updatedAt: NATIVE } : undefined
    await this.put(relative.replace(/\.[^.]+$/u, '.famd'), famd.serializeFamd('', { updatedAt: NATIVE, ...(ink ? { ink } : {}), ...extra }))
  }
  /** The user types into the note the tree shows at `logical`; an archive note is packed afterwards. */
  async edit(logical, text, again = true) {
    const target = await this.locate(logical)
    // main.cjs atomicWrite: the file is replaced, in a working copy under its lock (else closing the copy can cut in).
    const temporary = path.join(path.dirname(target), `.fanotes-${process.pid}.${randomBytes(10).toString('hex')}.tmp`)
    const replace = async () => { await fsp.writeFile(temporary, text); await fsp.rename(temporary, target) }
    const write = () => (this.mount.isWorkPath(target) ? this.mount.guardWrite(target, replace) : replace())
    try { await (shareSource?.savingSeenFile ? shareSource.savingSeenFile(this.root, logical, write) : write()) } catch (error) {
      // The clock of the test jumped: the idle copy was closed between the lookup and the lock. The next save opens it again.
      if (!again || error?.code !== 'ENOENT') throw error
      await this.edit(logical, text, false)
    }
  }
  source(logical, archive, held, files, wanted) {
    return shareSource.lookUpShareSource({
      logical, archive, held, files, wanted, root: this.root, vaultId: this.id, openIdentity: (target) => this.mount.openIdentity?.(this.root, target),
      links: this.links, folders: Object.values(this.links).flat(),
      samePlace: async (place) => (this.places.has(place) ? presence.isStillFolder(this.places.get(place), place) : undefined),
      locate: async (relative, expected) => {
        const located = await this.linked(relative, { expected })
        if (located) return located
        const target = path.join(this.root, ...relative.split('/'))
        const info = await fsp.lstat(target)
        if (expected === 'file' ? !info.isFile() : !info.isDirectory()) throw new Error('Falsche Art von Pfad.')
        return { target }
      },
    })
  }
}
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  setInterval: (...args) => setInterval(...args),
  clearInterval: (...args) => clearInterval(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  location: { origin: 'http://127.0.0.1' },
  fanotes: {
    platform: 'linux',
    sync: { vaultId: async () => current.id },
    getTree: async () => current.tree(),
    readFile: async (relative) => current.readFile(relative),
    readNoteCompanion: async (relative, whole) => current.companion(relative, whole),
    readFamdInk: async (relative) => (await current.companion(relative))?.ink ?? null,
    readDrawing: async () => { throw new Error('Die gespeicherte Zeichnung wurde nicht gefunden.') },
    saveDrawing: async () => { throw new Error('not here') },
    writeNoteTextFields: async () => { throw new Error('not here') },
    ...(shareSource ? { shareSource: async (...asked) => current.source(...asked) } : {}),
  },
})

// ── The share server ─────────────────────────────────────────────────────────────────────────────────────────────────
const { handleShareRequest, releaseShareLive } = await import('../../fanotes-site/share-api.mjs')
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
// The servers log one JSON line per request; keep the output readable.
const log = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"')) return; log(...args) }
/** Each scene is a computer of its own for the server's limits (30 new links an hour). */
let sceneCount = 0
const site = createHttpServer(async (request, response) => {
  request.headers['x-real-ip'] = `10.1.0.${sceneCount % 250 + 1}`
  const url = new URL(request.url, 'http://127.0.0.1')
  if (await handleSyncRequest(request, response, url)) return
  if (!(await handleShareRequest(request, response, url))) { response.writeHead(404); response.end() }
})
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${site.address().port}`
process.env.FANOTES_PUBLIC_ORIGIN = origin
const vite = await createServer({ root: appRoot, cacheDir: path.join(scratch, 'vite'), appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const share = await vite.ssrLoadModule('/src/lib/sync/share.ts')
const gate = existsSync(path.join(appRoot, 'src', 'lib', 'sync', 'shareSource.ts')) ? await vite.ssrLoadModule('/src/lib/sync/shareSource.ts') : null
const storage = new Map()
globalThis.localStorage ??= { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, String(value)) }, removeItem: (key) => { storage.delete(key) } }
const moves = existsSync(path.join(appRoot, 'src', 'lib', 'sync', 'shareMoves.ts')) ? await vite.ssrLoadModule('/src/lib/sync/shareMoves.ts') : null
const entryChange = await vite.ssrLoadModule('/src/lib/entryChange.ts')
const { PublicShareLive } = await vite.ssrLoadModule('/src/lib/collab/publicShareLive.ts')
const { readSharedNotePage } = await vite.ssrLoadModule('/src/lib/collab/sharedNotePage.ts')
const { SyncApi, SyncApiError } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { UserShareManager } = await vite.ssrLoadModule('/src/lib/sync/userShares.ts')
const shareCrypto = await vite.ssrLoadModule('/src/lib/sync/crypto.ts')
const restText = await vite.ssrLoadModule('/src/components/shareRestText.ts').then((module) => module.shareRestText, () => null)
const plainFetch = globalThis.fetch
globalThis.fetch = (input, init = {}) => {
  const headers = new Headers(init.headers)
  if (!headers.has('accept-language')) headers.set('Accept-Language', 'de-CH,de;q=0.9')
  return plainFetch(input, { ...init, headers })
}
const port = share.createFetchSharePort((input, init = {}) => {
  const headers = new Headers(init.headers)
  headers.set('Accept-Language', 'de-CH')
  return fetch(input, { ...init, headers })
})
/** What somebody with the link sees. */
const page = async (id) => {
  const response = await fetch(`${origin}/api/v1/share/${id}`, { headers: { Accept: 'application/json', 'X-FaNotes-Share': '1' } })
  return (await response.json()).notes ?? []
}
const shown = async (id) => (await page(id)).map((note) => note.content).join('\n---\n')

// ── The window: what App.tsx does ────────────────────────────────────────────────────────────────────────────────────
class App {
  constructor(vault) { this.shareRecent = ''; current = vault }
  load(nodes, onFail) {
    if (share.liveShareLoader) return share.liveShareLoader(() => window.fanotes.getTree(), () => ({}))(nodes, onFail)
    return share.loadShareEntries(nodes, (relative) => window.fanotes.readFile(relative), (relative) => window.fanotes.readNoteCompanion(relative))
  }
  /** "Teilen → Live" on a note or folder of the tree. */
  async shareLive(rootPath, mode = 'live') {
    const tree = await window.fanotes.getTree()
    const source = share.chooseShareSource ? await share.chooseShareSource(rootPath, tree) : undefined
    const published = await share.publishShare({
      entries: await this.load(share.shareScopeNodes(tree, rootPath)), rootPath, mode, port, origin,
      directory: share.parseShareDirectory(this.shareRecent), ...(source ? { source } : {}),
    })
    this.shareRecent = share.serializeShareDirectory(published.directory)
    return published.record.id
  }
  /** A save of any note: the app queues the live upload; `during` runs while it waits. */
  async save(during, only) {
    const tree = await window.fanotes.getTree()
    share.queueLiveShareRefresh({
      settingsRecent: () => this.shareRecent,
      loadEntries: (nodes, onFail) => this.load(nodes ?? tree, onFail),
      onSources: (changes) => this.apply(changes),
      port, origin, ...(Array.isArray(only) ? { only } : {}),
    })
    if (during) await during()
    await sleep(1_500)
    let last = -1
    // Until nothing is read or sent any more, however slow the computer is.
    for (let quiet = 0; quiet < 4; quiet = last === reads && !pending ? quiet + 1 : 0) { last = reads; await sleep(80) }
  }
  apply(changes) { this.shareRecent = share.serializeShareDirectory(share.applyShareSources(share.parseShareDirectory(this.shareRecent), changes)) }
  /** The app's look at its shares when the tree changed (no upload). */
  async look() {
    if (!share.settleShareSources) return undefined
    this.behind = await share.settleShareSources({ directory: share.parseShareDirectory(this.shareRecent), loadEntries: (nodes, onFail) => this.load(nodes, onFail), port, origin, onSources: (changes) => this.apply(changes) })
    return Array.isArray(this.behind) ? this.behind.length > 0 : this.behind
  }
  /** The look as the app does it by itself: what is behind goes out. */
  async catchUp() {
    if (await this.look()) await this.save(undefined, this.behind)
  }
  /** "Wieder aktualisieren" in the settings, and yes: what is there now is what the link means. Returns the offer. */
  /** "Wieder aktualisieren": the question, and the yes to it (`between`: what happens before the person presses it). */
  async renew(id, answer = true, between) {
    const loadEntries = (nodes, onFail) => this.load(nodes, onFail)
    const offer = await share.offerShareRenewal?.(this.record(id), loadEntries)
    if (!offer || !answer) return offer ?? null
    await between?.()
    this.answered = await share.acceptShareRenewal({
      offer, loadEntries, port, origin, readDirectory: () => share.parseShareDirectory(this.shareRecent),
      onDirectory: (directory) => { this.shareRecent = share.serializeShareDirectory(directory) }, onSources: (changes) => this.apply(changes),
    })
    return offer
  }
  record(id) { return share.parseShareDirectory(this.shareRecent).shares.find((item) => item.id === id) }
  /** A record as a version before this change wrote it. */
  forget(id) {
    const directory = JSON.parse(this.shareRecent)
    for (const item of directory.shares) if (item.id === id) { for (const key of ['source', 'paused', 'noteRev', 'noteLog', 'unsent']) delete item[key] }
    this.shareRecent = JSON.stringify(directory)
  }
  /** As App.tsx: a rename, a move or a deletion begins, or several in one go. `session` counts the vaults the window opened. */
  session = 0
  begin() {
    return entryChange.beginEntryChange({ session: () => this.session, vaultId: async () => current.id, folders: (vaultId) => share.linkedFolders(share.parseShareDirectory(this.shareRecent), vaultId) })
  }
  /** Rename or move inside the app; false: another vault is open by then. */
  async rename(from, to, change = this.begin()) {
    const tree = await window.fanotes.getTree()
    const file = archiveOf(tree, from) ?? from
    const target = archiveOf(tree, from) ? `${to.replace(/\.[^.]+$/u, '')}.fanote` : to
    const inside = gate?.filesInFolder?.(tree, from)
    const ready = await change.before(file, inside)
    if (!ready) return false
    const { there } = ready
    // A new name in the same folder stays in the same place of a linked folder.
    await fsp.rename(current.abs(file), path.dirname(file) === path.dirname(target) ? path.join(path.dirname(current.abs(file)), path.basename(target)) : current.abs(target))
    if (share.moveShareSources) this.shareRecent = share.serializeShareDirectory(share.moveShareSources(share.parseShareDirectory(this.shareRecent), { from, file, to, vaultId: current.id, inside, there }))
    return true
  }
  /** "Löschen" inside the app; returns Undo. */
  async trash(target, change = this.begin()) {
    const tree = await window.fanotes.getTree()
    const file = archiveOf(tree, target) ?? target
    const away = path.join(scratch, `trash-${Math.random().toString(36).slice(2)}`)
    const inside = gate.filesInFolder(tree, target)
    const ready = await change.before(file, inside)
    if (!ready) return null
    const { there } = ready
    await fsp.rename(current.abs(file), away)
    const lost = share.loseShareSources?.(share.parseShareDirectory(this.shareRecent), { path: target, file, vaultId: current.id, inside, there })
    if (lost) this.shareRecent = share.serializeShareDirectory(lost.directory)
    return async () => {
      await fsp.rename(away, current.abs(file))
      if (lost) this.shareRecent = share.serializeShareDirectory(share.restoreShareSources(share.parseShareDirectory(this.shareRecent), lost.ids))
    }
  }
}
const archiveOf = (tree, logical) => {
  for (const entry of tree) {
    if (entry.relativePath === logical) return entry.archivePath ?? null
    if (entry.children) { const found = archiveOf(entry.children, logical); if (found) return found }
  }
  return null
}
let reads = 0
let pending = 0
const counted = (work) => async (...args) => { reads += 1; pending += 1; try { return await work(...args) } finally { pending -= 1 } }
for (const key of ['readFile', 'readNoteCompanion', 'getTree', 'shareSource']) if (window.fanotes[key]) window.fanotes[key] = counted(window.fanotes[key])
port.exchange = counted(port.exchange)

// ── The cases ────────────────────────────────────────────────────────────────────────────────────────────────────────
let failures = 0
let passes = 0
const ok = (label, condition, detail = '') => {
  if (condition) { passes += 1; console.log(`ok - ${label}`) } else { failures += 1; console.log(`not ok - ${label}${detail ? `: ${String(detail).replace(/\s+/gu, ' ').slice(0, 260)}` : ''}`) }
}
const only = process.env.ONLY
/** Exact names, to run parts side by side. */
const list = process.env.ONLY_LIST?.split('|').map((name) => name.trim()).filter(Boolean)
const [part, parts] = (process.env.PART ?? '1/1').split('/').map(Number)
let sceneIndex = 0
const scene = async (name, body) => {
  sceneIndex += 1
  if (!only && !list && sceneIndex % parts !== part % parts) return
  if (only ? !name.includes(only) : list && !list.some((part) => name === part || (part === 'killed' && name.startsWith('killed')))) return
  sceneCount += 1
  try { await body() } catch (error) { ok(`${name} (ran to the end)`, false, error?.stack ?? error) }
}
const SHARED = '# Bio\n\nMembran\nZellkern\nMitochondrium\n'
const SECRET = '# Tagebuch\n\nGEHEIM: das geht niemanden etwas an\nzweite Zeile\n'
const isSafe = (text) => !text.includes('GEHEIM')

try {
  // The desktop keeps the share list like the API keys: another copy of it is merged on every save (share-list.cjs), and the
  // window has it only some time after the start.
  await scene('list, older copy', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('S/Plan.md', SHARED)
    const id = await app.shareLive('S/Plan.md')
    const before = app.shareRecent
    await vault.convert()
    await app.look()
    await app.rename('S/Plan.md', 'S/Mein Plan.md')
    await vault.put('S/Plan.md', SECRET)
    const now = app.shareRecent
    const without = JSON.stringify({ shares: JSON.parse(now).shares.map(({ source: _source, paused: _paused, noteRev: _rev, noteLog: _log, ...item }) => ({ ...item, rootPath: 'S/Plan.md' })) })
    for (const [what, copy] of [['from before the conversion', before], ['without the new fields', without]]) {
      if (shareList) app.shareRecent = shareList.shareListForSave(now, copy, true)
      await app.save()
      ok(`a window saves a copy ${what}: the other note is not sent`, isSafe(await shown(id)), await shown(id))
      ok(`a window saves a copy ${what}: the link still knows its note`, app.record(id).rootPath === 'S/Mein Plan.md' && app.record(id).source?.archive === 'S/Mein Plan.fanote', JSON.stringify(app.record(id)))
    }
    app.shareRecent = shareList ? shareList.shareListForSave(before, now, true) : now
    await vault.edit('S/Mein Plan.md', `${SHARED}Ribosom\n`)
    await app.save()
    ok('and a conversion and rename pass through a save', (await shown(id)).includes('Ribosom'), await shown(id))
    // The list as it is loaded or stopped with an older copy in the window.
    app.shareRecent = share.combineLoadedShares(now, before)
    ok('a loaded list is newer than what the window held', app.record(id).source?.archive === 'S/Mein Plan.fanote', JSON.stringify(app.record(id)))
    const old = share.parseShareDirectory(before)
    const rebased = share.rebaseShareDirectory(share.parseShareDirectory(now), old, { shares: old.shares.map((item) => ({ ...item, title: 'Neu' })) }).shares[0]
    ok('a change made from an older list keeps the note', rebased.title === 'Neu' && rebased.source?.archive === 'S/Mein Plan.fanote', JSON.stringify(rebased))
  })

  await scene('list, not loaded yet', async () => {
    if (!moves) { ok('changes before the list is loaded are remembered', false); return }
    const vault = new Vault()
    const app = new App(vault)
    for (const [name, text] of [['Plan', SHARED], ['Weg', `${SHARED}weg\n`], ['Zurück', `${SHARED}zurück\n`]]) await vault.put(`S/${name}.md`, text)
    const [plan, away, back] = [await app.shareLive('S/Plan.md'), await app.shareLive('S/Weg.md'), await app.shareLive('S/Zurück.md')]
    await app.look()
    const stored = app.shareRecent
    /** The app starts: the window has no list yet. */
    const queue = (change) => moves.queueShareMove(share.parseShareDirectory(app.shareRecent), { vaultId: vault.id, ...change })
    app.shareRecent = ''
    await app.look()
    await app.save()
    ok('no list yet: nothing is written', app.shareRecent === '', app.shareRecent)
    queue({ path: 'S/Plan.md', file: 'S/Plan.md', to: 'S/Mein Plan.md' })
    await app.rename('S/Plan.md', 'S/Mein Plan.md')
    queue({ path: 'S/Weg.md', file: 'S/Weg.md' })
    queue({ path: 'S/Zurück.md', file: 'S/Zurück.md' })
    await app.trash('S/Weg.md')
    const undo = await app.trash('S/Zurück.md')
    await vault.put('S/Plan.md', SECRET)
    await vault.put('S/Weg.md', SECRET)
    // Shared meanwhile: a new link on the new note of the old name must stay there.
    await vault.put('S/Neu.md', `${SHARED}neu\n`)
    const fresh = await app.shareLive('S/Neu.md')
    queue({ path: 'S/Neu.md', file: 'S/Neu.md', to: 'S/Neuer.md' })
    await app.rename('S/Neu.md', 'S/Neuer.md')
    ok('nothing of the loaded links is in the list the window holds', app.record(plan) === undefined && app.record(fresh)?.rootPath === 'S/Neuer.md')
    // Only a later start gets the list: what waited was stored.
    const caughtUp = moves.applyShareMoves(share.parseShareDirectory(share.combineLoadedShares(stored, app.shareRecent)))
    app.shareRecent = share.serializeShareDirectory(caughtUp.directory)
    ok('every link is there', [plan, away, back, fresh].every((id) => app.record(id)))
    ok('the rename arrives', app.record(plan).rootPath === 'S/Mein Plan.md', JSON.stringify(app.record(plan)))
    ok('the link made meanwhile is moved once', app.record(fresh).rootPath === 'S/Neuer.md', JSON.stringify(app.record(fresh)))
    await undo()
    const lost = [...caughtUp.lost].find(([, links]) => links.includes(back))
    ok('an undo after the list came finds its link', lost && !moves.unqueueShareMove(lost[0]))
    app.shareRecent = share.serializeShareDirectory(share.restoreShareSources(share.parseShareDirectory(app.shareRecent), lost?.[1] ?? []))
    ok('changes count once', moves.applyShareMoves(share.parseShareDirectory(app.shareRecent)).ids.length === 0)
    moves.forgetShareMoves(caughtUp.ids)
    ok('and are forgotten once the list is saved', !storage.has('fanotes.pendingShareMoves'))
    await vault.edit('S/Mein Plan.md', `${SHARED}Ribosom\n`)
    await app.save()
    ok('the renamed note is sent, the new one of its old name is not', (await shown(plan)).includes('Ribosom') && isSafe(await shown(plan)), await shown(plan))
    ok('the deleted note: a new one of its name is not sent', isSafe(await shown(away)) && app.record(away).paused, JSON.stringify(app.record(away)))
    ok('the note that came back goes on', !app.record(back).paused && (await shown(back)).includes('zurück'), JSON.stringify(app.record(back)))
    // An undo before the list came.
    const id = queue({ path: 'S/Plan.md', file: 'S/Plan.md' })
    ok('an undo before the list came takes the deletion back', moves.unqueueShareMove(id) && moves.applyShareMoves(share.parseShareDirectory(app.shareRecent)).ids.length === 0)
  })

  await scene('conflict', async () => {
    // The known case, seen from the first note: X.md is shared live and converted; another X.md arrives.
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('Bio/X.md', SHARED)
    const id = await app.shareLive('Bio/X.md')
    await vault.convert()
    await app.look()
    ok('a converted note keeps its live link', (await vault.names('Bio')).join() === 'X.fanote')
    await vault.edit('Bio/X.md', `${SHARED}Ribosom\n`)
    await app.save()
    ok('and later edits still reach the page', (await shown(id)).includes('Ribosom'), await shown(id))
    await vault.put('Bio/X.md', SECRET)
    await app.save()
    ok('conflict: the other X.md that arrived is not sent', isSafe(await shown(id)), await shown(id))
    ok('conflict: the page keeps the last version', (await shown(id)).includes('Ribosom'), await shown(id))
    ok('conflict: the share says why it stands still', app.record(id).paused === 'other', app.record(id).paused)
    await vault.convert()
    ok('conflict: the converter gave the other note a conflict name', (await vault.names('Bio')).some((name) => name.startsWith('X (Konflikt')), (await vault.names('Bio')).join())
    await vault.edit('Bio/X.md', `${SHARED}Ribosom\nGolgi\n`)
    await app.save()
    ok('conflict: once converted, the link follows its own note again', (await shown(id)).includes('Golgi') && isSafe(await shown(id)), await shown(id))
    ok('conflict: and no longer says it is paused', !app.record(id).paused, app.record(id).paused)
  })

  await scene('second note', async () => {
    // The known case, seen from the second note: its link must never show the first one (X.fanote).
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('Bio/X.md', SECRET)
    await vault.convert()
    await vault.put('Bio/X.md', SHARED)
    const id = await app.shareLive('Bio/X.md')
    ok('second note: the shared loose note is on the page', (await shown(id)).includes('Zellkern') && isSafe(await shown(id)))
    await vault.convert()
    ok('second note: it was converted to a conflict name', (await vault.names('Bio')).length === 2, (await vault.names('Bio')).join())
    await app.save()
    ok('second note: X.fanote, another note, is not sent', isSafe(await shown(id)), await shown(id))
    ok('second note: the page keeps the last version', (await shown(id)).includes('Zellkern'), await shown(id))
  })

  await scene('second note, old record', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('Bio/X.md', SECRET)
    await vault.convert()
    await vault.put('Bio/X.md', SHARED)
    const id = await app.shareLive('Bio/X.md')
    app.forget(id)
    await vault.convert()
    await app.save()
    ok('second note, old record: X.fanote is not sent', isSafe(await shown(id)), await shown(id))
    ok('second note, old record: the share says so', app.record(id).paused === 'other', app.record(id).paused)
  })

  await scene('rename', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.create('Bio/X.fanote', SHARED, NATIVE)
    const id = await app.shareLive('Bio/X.md')
    await app.rename('Bio/X.md', 'Bio/Zelle.md')
    await vault.create('Bio/X.fanote', SECRET, '2026-03-05T08:00:00.000Z')
    await vault.edit('Bio/Zelle.md', `${SHARED}Vakuole\n`)
    await app.save()
    ok('rename: the new note under the old name is not sent', isSafe(await shown(id)), await shown(id))
    ok('rename: the link follows the renamed note', (await shown(id)).includes('Vakuole'), await shown(id))
  })

  await scene('rename outside', async () => {
    // Renamed by a file manager or another device: the app is not told.
    const vault = new Vault()
    const app = new App(vault)
    await vault.create('Bio/X.fanote', SHARED, NATIVE)
    const id = await app.shareLive('Bio/X.md')
    await fsp.rename(vault.abs('Bio/X.fanote'), vault.abs('Bio/Zelle.fanote'))
    await vault.create('Bio/X.fanote', SECRET, '2026-03-05T08:00:00.000Z')
    await app.save()
    ok('renamed outside: the new note under the old name is not sent', isSafe(await shown(id)) && (await shown(id)).includes('Zellkern'), await shown(id))
    ok('renamed outside: the share says so', app.record(id).paused === 'other', app.record(id).paused)
  })

  await scene('rename folder', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.create('Bio/X.fanote', SHARED, NATIVE)
    const id = await app.shareLive('Bio')
    await app.rename('Bio', 'Biologie')
    await vault.create('Bio/Privat.fanote', SECRET, '2026-03-05T08:00:00.000Z')
    await vault.edit('Biologie/X.md', `${SHARED}Vakuole\n`)
    await app.save()
    ok('renamed folder: a new folder under the old name is not sent', isSafe(await shown(id)), await shown(id))
    ok('renamed folder: the link follows the folder', (await shown(id)).includes('Vakuole'), await shown(id))
  })

  await scene('delete', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.create('Bio/X.fanote', SHARED, NATIVE)
    await vault.put('Bio/Lose.md', SHARED)
    const archived = await app.shareLive('Bio/X.md')
    const loose = await app.shareLive('Bio/Lose.md')
    await app.trash('Bio/X.md')
    await app.trash('Bio/Lose.md')
    await vault.create('Bio/X.fanote', SECRET, '2026-03-05T08:00:00.000Z')
    await vault.put('Bio/Lose.md', SECRET)
    await app.save()
    ok('deleted: a new note with the same name is not sent', isSafe(await shown(archived)) && (await shown(archived)).includes('Zellkern'), await shown(archived))
    ok('deleted: the same for an old-format note', isSafe(await shown(loose)) && (await shown(loose)).includes('Zellkern'), await shown(loose))
    ok('deleted: both shares say so', app.record(archived).paused === 'other' && app.record(loose).paused === 'other', `${app.record(archived).paused} ${app.record(loose).paused}`)
  })

  await scene('undo', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('Bio/Lose.md', 'kurz\n')
    const id = await app.shareLive('Bio/Lose.md')
    const undo = await app.trash('Bio/Lose.md')
    await app.save()
    ok('deleted and nothing there: the page keeps the last version', (await shown(id)) === 'kurz\n', await shown(id))
    ok('deleted and nothing there: the share says so', app.record(id).paused === 'missing', app.record(id).paused)
    await undo()
    await vault.put('Bio/Lose.md', 'kurz und neu\n')
    await app.save()
    ok('undo: the link goes on', (await shown(id)) === 'kurz und neu\n' && !app.record(id).paused, await shown(id))
  })

  await scene('vault switch', async () => {
    const mine = new Vault()
    const other = new Vault()
    await mine.put('Bio/X.md', SHARED)
    await other.put('Bio/X.md', SECRET)
    await other.create('Bio/Y.fanote', SECRET, NATIVE)
    const app = new App(mine)
    await mine.create('Bio/Y.fanote', SHARED, NATIVE)
    const first = await app.shareLive('Bio/X.md')
    const second = await app.shareLive('Bio/Y.md')
    // While the timer waits.
    await app.save(async () => { current = other })
    ok('vault switch while an upload waits: nothing of the other vault is sent', isSafe(await shown(first)) && isSafe(await shown(second)), `${await shown(first)} ${await shown(second)}`)
    // While the upload reads the note: the check and the read must be about the same vault.
    current = mine
    const read = window.fanotes.readFile
    window.fanotes.readFile = async (relative) => { current = other; return read(relative) }
    await app.save()
    window.fanotes.readFile = read
    ok('vault switch during the read: nothing of the other vault is sent', isSafe(await shown(first)) && isSafe(await shown(second)), `${await shown(first)} ${await shown(second)}`)
    current = mine
    await mine.edit('Bio/X.md', `${SHARED}Zellwand\n`)
    await app.save()
    ok('back in its vault the link goes on', (await shown(first)).includes('Zellwand') && !app.record(first).paused, await shown(first))
    // The tree is still the other vault's when the upload starts (the share is this vault's).
    current = other
    const foreign = await app.shareLive('Bio/X.md')
    current = mine
    const back = window.fanotes.readFile
    window.fanotes.readFile = async (relative) => { const text = await back(relative); current = other; return text }
    await app.save()
    window.fanotes.readFile = back
    ok('a share of the vault that is opened meanwhile gets nothing of the vault being left', (await shown(foreign)).includes('GEHEIM') && !(await shown(foreign)).includes('Zellkern'), await shown(foreign))
  })

  await scene('unreadable', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('Bio/X.md', SHARED)
    await vault.put('Bio/Y.md', '# Y\n\nzweite Notiz\nmit Text\n')
    const note = await app.shareLive('Bio/X.md')
    const folder = await app.shareLive('Bio')
    vault.unreadable.add('Bio/X.md')
    await app.save()
    ok('unreadable: never sent as empty text', (await shown(note)).includes('Zellkern'), await shown(note))
    ok('unreadable: a folder keeps the note and is not sent without it', (await shown(folder)).includes('Zellkern') && (await page(folder)).length === 2, await shown(folder))
    ok('unreadable: both shares say so', app.record(note).paused === 'unreadable' && app.record(folder).paused === 'unreadable', `${app.record(note).paused} ${app.record(folder).paused}`)
    vault.unreadable.clear()
    await vault.edit('Bio/X.md', 'neu\n')
    await app.save()
    ok('readable again: both go on', (await shown(note)) === 'neu\n' && (await shown(folder)).includes('neu') && !app.record(note).paused && !app.record(folder).paused, await shown(note))
    // A damaged archive.
    await vault.create('Bio/Z.fanote', SHARED, NATIVE)
    const damaged = await app.shareLive('Bio/Z.md')
    await fsp.writeFile(vault.abs('Bio/Z.fanote'), Buffer.from('kein Archiv'))
    await app.save()
    ok('a damaged archive is not sent', (await shown(damaged)).includes('Zellkern') && app.record(damaged).paused === 'unreadable', app.record(damaged).paused)
    // Gone outside the app, nothing new there.
    await fsp.rm(vault.abs('Bio/X.md'))
    await app.save()
    ok('missing: the page keeps the last version', (await shown(note)) === 'neu\n' && app.record(note).paused === 'missing', `${await shown(note)} ${app.record(note).paused}`)
  })

  await scene('one bad note', async () => {
    // One unreadable note somewhere must not hold up the live links of the others.
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('Bio/X.md', SHARED)
    await vault.put('Privat/Kaputt.md', 'x\n')
    const id = await app.shareLive('Bio/X.md')
    vault.unreadable.add('Privat/Kaputt.md')
    await vault.edit('Bio/X.md', `${SHARED}Zellwand\n`)
    await app.save()
    ok('an unreadable note elsewhere does not stop the link', (await shown(id)).includes('Zellwand'), await shown(id))
  })

  await scene('old records', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('A/Lose.md', 'kurz\n')
    await vault.put('A/Alt.md', 'auch kurz\n')
    await vault.create('A/Neu.fanote', SHARED, NATIVE)
    await vault.create('A/Kurz.fanote', 'nur eine Zeile\n', NATIVE)
    const ids = {}
    for (const name of ['Lose', 'Alt', 'Neu', 'Kurz']) { ids[name] = await app.shareLive(`A/${name}.md`); app.forget(ids[name]) }
    await vault.put('A/Lose.md', 'kurz, geändert\n')
    await app.save()
    ok('old record, old-format note: goes on', (await shown(ids.Lose)) === 'kurz, geändert\n', await shown(ids.Lose))
    for (const name of ['Lose', 'Alt', 'Neu', 'Kurz']) app.forget(ids[name])
    await vault.convert()
    // The app was updated and looks at its shares once before anything is typed.
    await app.look()
    await vault.edit('A/Lose.md', 'ganz anderer kurzer Text\n')
    await vault.edit('A/Neu.md', `${SHARED}Zellwand\n`)
    await vault.edit('A/Kurz.md', 'eine andere Zeile\n')
    await app.save()
    ok('old record, note converted here: goes on', (await shown(ids.Lose)) === 'ganz anderer kurzer Text\n', await shown(ids.Lose))
    ok('old record, note stored as an archive: goes on (same text as on the page)', (await shown(ids.Neu)).includes('Zellwand'), await shown(ids.Neu))
    ok('old record, short note stored as an archive: goes on', (await shown(ids.Kurz)) === 'eine andere Zeile\n', await shown(ids.Kurz))
    ok('old records remember their archive now', ['Lose', 'Neu', 'Kurz'].every((name) => app.record(ids[name]).source?.archive === `A/${name}.fanote`), JSON.stringify(ids))
  })

  await scene('alias', async () => {
    // X.md and X.pdf share a stem: the PDF becomes "X (2).fanote" and the alias map says so.
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('Bio/X.md', SECRET)
    await vault.put('Bio/X.famd', 'x')
    await fsp.rm(vault.abs('Bio/X.famd'))
    await vault.create('Bio/X.fanote', SECRET, NATIVE)
    await vault.put('Bio/X.md', SHARED)
    const id = await app.shareLive('Bio/X.md')
    await vault.convert()
    const aliases = JSON.parse(await fsp.readFile(vault.abs('.fanotes/fanote-aliases.json'), 'utf8').catch(() => '{"aliases":{}}')).aliases
    const target = aliases['Bio/X.md']
    ok('alias: the converter numbered the note and wrote an alias', target === 'Bio/X (2).fanote', JSON.stringify(aliases))
    await vault.edit('Bio/X (2).md', `${SHARED}Zellwand\n`)
    await app.save()
    ok('alias: the link follows the alias, not the note that has the name', (await shown(id)).includes('Zellwand') && isSafe(await shown(id)), await shown(id))
    ok('alias: the page still calls the note by its shared path', (await page(id))[0]?.path === 'Bio/X.md', (await page(id))[0]?.path)
    await fsp.rm(vault.abs('Bio/X (2).fanote'))
    await app.save()
    ok('alias whose archive is gone: nothing is sent', (await shown(id)).includes('Zellwand') && isSafe(await shown(id)), await shown(id))
    // The same with a record that knows nothing yet.
    app.forget(id)
    await app.save()
    ok('alias whose archive is gone, old record: nothing is sent', isSafe(await shown(id)), await shown(id))
  })

  await scene('plain alias', async () => {
    // Every conversion writes `X.md -> X.fanote`. On another device (no journal) with a record that remembers no archive: the
    // note itself goes on, a later note that got the name X.fanote does not.
    for (const [what, later] of [['the converted note', null], ['the converted note, edited before the first look', null], ['a later note of that name', SECRET]]) {
      const vault = new Vault()
      const app = new App(vault)
      await vault.put('Bio/X.md', SHARED)
      const id = await app.shareLive('Bio/X.md')
      app.forget(id)
      await vault.convert()
      const aliases = JSON.parse(await fsp.readFile(vault.abs('.fanotes/fanote-aliases.json'), 'utf8').catch(() => '{"aliases":{}}')).aliases
      ok(`plain alias, ${what}: the conversion wrote it`, aliases['Bio/X.md'] === 'Bio/X.fanote', JSON.stringify(aliases))
      await fsp.rm(vault.abs('.fanotes/fanote-migration.json'))
      if (later) {
        await fsp.rm(vault.abs('Bio/X.fanote'))
        await vault.create('Bio/X.fanote', later, NATIVE)
      } else {
        if (what === 'the converted note') await app.look()
        await vault.edit('Bio/X.md', `${SHARED}Ribosom\n`)
      }
      await app.save()
      if (later) ok('plain alias, a later note of that name: it is not sent', isSafe(await shown(id)) && Boolean(app.record(id).paused), await shown(id))
      else if (what !== 'the converted note') ok(`plain alias, ${what}: no proof any more, the link stands still and says so`, !(await shown(id)).includes('Ribosom') && app.record(id).paused === 'other', `${app.record(id).paused} ${await shown(id)}`)
      else ok('plain alias, the converted note: goes on', (await shown(id)).includes('Ribosom') && !app.record(id).paused, await shown(id))
    }
  })

  // An alias list that arrives from a tablet names an archive for every converted note. After "convert, rename, new note with
  // the old name" the archive it names is another note: only the content on the page proves it.
  const aliasTo = async (vault, target) => {
    mkdirSync(vault.abs('.fanotes'), { recursive: true })
    await fsp.writeFile(vault.abs('.fanotes/fanote-aliases.json'), JSON.stringify({ v: 1, aliases: { 'S/Plan.md': target } }))
  }
  const TITLE = '# Plan\n'
  await scene('alias, private target', async () => {
    for (const old of [false, true]) {
      for (const target of ['S/Plan.fanote', 'S/Plan (2).fanote']) {
        for (const when of ['2020-01-01T08:00:00.000Z', '2026-12-20T08:00:00.000Z']) {
          const vault = new Vault()
          const app = new App(vault)
          await vault.put('S/Plan.md', SHARED)
          const id = await app.shareLive('S/Plan.md')
          if (old) app.forget(id)
          await fsp.rename(vault.abs('S/Plan.md'), vault.abs('S/Umbenannt.md'))
          await vault.create(target, SECRET, when)
          await aliasTo(vault, target)
          await app.look()
          await app.save()
          const label = `alias to ${target}, ${when.slice(0, 4)}${old ? ', old record' : ''}`
          ok(`${label}: the note there is not sent, the share says so`, isSafe(await shown(id)) && (await shown(id)).includes('Zellkern') && Boolean(app.record(id).paused), `${app.record(id).paused} ${await shown(id)}`)
        }
      }
    }
  })

  await scene('alias, no proof in a title', async () => {
    for (const [what, text] of [['a title', TITLE], ['nothing', '\n'], ['an empty form', '# Plan\n\n- [ ] \n---\n']]) {
      for (const target of ['S/Plan.fanote', 'S/Plan (2).fanote']) {
        const vault = new Vault()
        const app = new App(vault)
        await vault.put('S/Plan.md', text)
        const id = await app.shareLive('S/Plan.md')
        await fsp.rm(vault.abs('S/Plan.md'))
        await vault.create(target, text, NATIVE)
        await aliasTo(vault, target)
        await app.look()
        await vault.edit(target.replace('.fanote', '.md'), `${text}GEHEIM\n`)
        await app.save()
        ok(`only ${what} in both (${target}): no proof, not sent`, isSafe(await shown(id)) && Boolean(app.record(id).paused), `${app.record(id).paused} ${await shown(id)}`)
      }
    }
    // The same title, other handwriting.
    for (const [what, text] of [['a title', `${TITLE}${MARKER}`], ['the same text', `${SHARED}${MARKER}`]]) {
      const vault = new Vault()
      const app = new App(vault)
      await vault.put('S/Plan.md', text)
      await vault.draw('S/Plan.md', strokesOf(5))
      const id = await app.shareLive('S/Plan.md')
      const other = new Vault()
      await other.put('S/Plan.md', text)
      await other.draw('S/Plan.md', strokesOf(9).slice(5))
      await other.convert()
      await fsp.rm(vault.abs('S/Plan.md'))
      await fsp.rm(vault.abs('S/Plan.famd'))
      await fsp.copyFile(other.abs('S/Plan.fanote'), vault.abs('S/Plan.fanote'))
      await aliasTo(vault, 'S/Plan.fanote')
      current = vault
      await app.look()
      await app.save()
      const ink = (await page(id))[0]?.ink?.strokes.length
      ok(`${what} and other handwriting: not sent`, ink === 5 && Boolean(app.record(id).paused), `${ink} ${app.record(id).paused}`)
    }
  })

  await scene('alias, proven', async () => {
    // A tablet converted the shared note: only the archive and the alias arrive.
    for (const target of ['S/Plan.fanote', 'S/Plan (2).fanote']) {
      for (const [what, text, strokes] of [['text', SHARED, null], ['handwriting', `${TITLE}${MARKER}`, strokesOf(6)]]) {
        const vault = new Vault()
        const app = new App(vault)
        await vault.put('S/Plan.md', text)
        if (strokes) await vault.draw('S/Plan.md', strokes)
        const id = await app.shareLive('S/Plan.md')
        await vault.convert()
        await fsp.rm(vault.abs('.fanotes'), { recursive: true })
        if (target !== 'S/Plan.fanote') await fsp.rename(vault.abs('S/Plan.fanote'), vault.abs(target))
        await aliasTo(vault, target)
        await app.look()
        ok(`the same ${what} proves ${target}: remembered with its identity`, app.record(id).source?.archive === target && Boolean(app.record(id).source?.created) && !app.record(id).paused, JSON.stringify(app.record(id)))
        await vault.edit(target.replace('.fanote', '.md'), `${text}Ribosom\n`)
        await app.save()
        ok(`the same ${what} proves ${target}: later edits are sent`, (await shown(id)).includes('Ribosom'), await shown(id))
      }
    }
  })

  await scene('an earlier conversion', async () => {
    // The first Plan.md became an archive long ago; the shared one is a second file of that name. When it is gone, the
    // journal and the alias still name the first note.
    for (const first of ['S/Plan.fanote', 'S/Plan (2).fanote']) {
      const vault = new Vault()
      const app = new App(vault)
      if (first !== 'S/Plan.fanote') await vault.create('S/Plan.fanote', '# Dritte\n', NATIVE)
      await vault.put('S/Plan.md', SECRET)
      await vault.convert()
      if (first !== 'S/Plan.fanote') await fsp.rm(vault.abs('S/Plan.fanote'))
      ok(`${first}: the first note was converted`, (await vault.names('S')).join() === first.slice(2), (await vault.names('S')).join())
      await vault.put('S/Plan.md', SHARED)
      const id = await app.shareLive('S/Plan.md')
      await fsp.rename(vault.abs('S/Plan.md'), vault.abs('../away.md'))
      await app.save()
      ok(`${first}: the shared file is gone, the first note is not sent`, isSafe(await shown(id)) && Boolean(app.record(id).paused), `${app.record(id).paused} ${await shown(id)}`)
      await fsp.rename(vault.abs('../away.md'), vault.abs('S/Plan.md'))
      await vault.edit('S/Plan.md', `${SHARED}Ribosom\n`)
      await app.save()
      ok(`${first}: the file is back, the link goes on`, (await shown(id)).includes('Ribosom') && !app.record(id).paused, `${app.record(id).paused} ${await shown(id)}`)
    }
  })

  await scene('the notice clears by itself', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('S/Plan.md', SHARED)
    const id = await app.shareLive('S/Plan.md')
    await vault.convert()
    await fsp.rm(vault.abs('.fanotes'), { recursive: true })
    // Offline: the page cannot be asked, so the note is not proven yet.
    const exchange = port.exchange
    port.exchange = async () => { throw new Error('Der Freigabe-Server ist nicht erreichbar.') }
    await app.look()
    ok('offline: could not be checked yet, the share says so', app.record(id).paused === 'unchecked', app.record(id).paused)
    port.exchange = exchange
    await app.look()
    ok('online again: a look without any save clears it', !app.record(id).paused && app.record(id).source?.archive === 'S/Plan.fanote', JSON.stringify(app.record(id)))
    // What was written while the link stood still goes out with the look that finds it whole again.
    const away = vault.abs('../away.fanote')
    await fsp.rename(vault.abs('S/Plan.fanote'), away)
    await app.look()
    ok('missing: the share says so', app.record(id).paused === 'missing', app.record(id).paused)
    await fsp.rename(away, vault.abs('S/Plan.fanote'))
    await vault.edit('S/Plan.md', `${SHARED}Ribosom\n`)
    ok('back: the look asks for an upload', await app.look() === true)
    ok('back: the notice is gone', !app.record(id).paused, app.record(id).paused)
    // Too large, then shorter.
    await vault.edit('S/Plan.md', `${SHARED}${'x'.repeat(500_001)}`)
    await app.save()
    ok('too large: the share says so', app.record(id).paused === 'large', app.record(id).paused)
    ok('too large: a look changes nothing', await app.look() === false && app.record(id).paused === 'large', app.record(id).paused)
    await vault.edit('S/Plan.md', `${SHARED}Golgi\n`)
    ok('shorter again: the look asks for an upload', await app.look() === true)
    await app.save()
    ok('shorter again: sent, the notice is gone', !app.record(id).paused && (await shown(id)).includes('Golgi'), app.record(id).paused)
  })

  await scene('two claims', async () => {
    // Two notes had the old name "X.md" and both were renamed by the converter: the alias stays with the first.
    const vault = new Vault()
    await vault.create('Bio/X.fanote', SECRET, NATIVE)
    await vault.put('Bio/X.md', SHARED)
    await vault.convert()
    const read = async () => JSON.parse(await fsp.readFile(vault.abs('.fanotes/fanote-aliases.json'), 'utf8')).aliases
    const first = (await read())['Bio/X.md']
    await vault.put('Bio/X.md', '# Dritte\n\nNotiz\n')
    await vault.convert()
    ok('two claims: the alias stays with the first note', first && (await read())['Bio/X.md'] === first, JSON.stringify(await read()))
    ok('two claims: three archives, none lost', (await vault.names('Bio')).length === 3, (await vault.names('Bio')).join())
    // Nobody else has the name (X.fanote is a PDF note): the conflict name gets an alias.
    const pdf = new Vault()
    await pdf.put('Bio/Y.pdf', '%PDF-1.4\n%%EOF\n')
    await pdf.convert()
    await pdf.put('Bio/Y.md', SHARED)
    await pdf.convert()
    const aliases = JSON.parse(await fsp.readFile(pdf.abs('.fanotes/fanote-aliases.json'), 'utf8').catch(() => '{"aliases":{}}')).aliases
    ok('a conflict name nobody else claims gets an alias', String(aliases['Bio/Y.md']).startsWith('Bio/Y (Konflikt'), JSON.stringify(aliases))
  })

  await scene('damaged alias map', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.create('Bio/X.fanote', SECRET, NATIVE)
    await vault.put('Bio/X.md', SHARED)
    const id = await app.shareLive('Bio/X.md')
    await vault.convert()
    await fsp.writeFile(vault.abs('.fanotes/fanote-aliases.json'), '{"v":1,"ali')
    await fsp.rm(vault.abs('.fanotes/fanote-migration.json'), { force: true })
    app.forget(id)
    await app.save()
    ok('a damaged alias map: nothing is guessed', isSafe(await shown(id)), await shown(id))
  })

  await scene('foreign handwriting', async () => {
    // Loose handwriting "X.famd" beside the shared "X.fanote" is another note; its strokes are not the shared note's.
    const vault = new Vault()
    const app = new App(vault)
    await vault.create('Bio/X.fanote', SHARED, NATIVE)
    const id = await app.shareLive('Bio/X.md')
    await vault.put('Bio/X.famd', famd.serializeFamd('GEHEIM', { updatedAt: NATIVE, ink: { schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: 1273, strokes: strokesOf(9) } }))
    await vault.edit('Bio/X.md', `${SHARED}Zellwand\n`)
    await app.save()
    if (shareSource) ok('foreign handwriting under the same name: the link waits', app.record(id).paused === 'other' && !(await shown(id)).includes('Zellwand'), app.record(id).paused)
  })

  // ── The faults the review of the tablet found (docs/qa/live-link-2127) ────────────────────────────────────────────
  const reopen = (vault, app) => { const next = new App(vault); next.shareRecent = app.shareRecent; return next }

  await scene('identity, renamed and a new note', async () => {
    for (const [how, make] of [['archive', (vault) => vault.create('S/Plan.fanote', SECRET, '2026-04-01T08:00:00.000Z')], ['old file', (vault) => vault.put('S/Plan.md', SECRET)]]) {
      for (const restart of [false, true]) {
        const vault = new Vault()
        let app = new App(vault)
        await vault.put('S/Plan.md', SHARED)
        const id = await app.shareLive('S/Plan.md')
        await vault.convert()
        // Closed right after the conversion: the share did not learn its archive any more.
        if (!restart) await app.save()
        const label = `renamed, a new ${how}${restart ? ', app closed meanwhile' : ''}`
        if (shareSource && !restart) ok(`${label}: the share remembers the archive and its identity`, app.record(id).source?.archive === 'S/Plan.fanote' && Boolean(app.record(id).source?.created), JSON.stringify(app.record(id).source))
        await fsp.rename(vault.abs('S/Plan.fanote'), vault.abs('S/Mein Plan.fanote'))
        if (!restart) await app.save()
        await make(vault)
        if (restart) { app = reopen(vault, app); await app.look() }
        await app.save()
        ok(`${label}: it is not sent, the page keeps the last version`, isSafe(await shown(id)) && (await shown(id)).includes('Zellkern'), await shown(id))
        ok(`${label}: the share says so`, app.record(id).paused === 'other' || app.record(id).paused === 'missing', app.record(id).paused)
      }
    }
  })

  await scene('identity, no identity', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.create('S/Plan.fanote', SHARED, NATIVE)
    const id = await app.shareLive('S/Plan.md')
    await vault.create('S/Plan.fanote', SECRET, '')
    await app.save()
    ok('an archive without an identity: not sent, the share says so', isSafe(await shown(id)) && app.record(id).paused === 'unreadable', `${app.record(id).paused} ${await shown(id)}`)
    const old = JSON.parse(app.shareRecent)
    old.shares[0].source.created = ''
    app.shareRecent = JSON.stringify(old)
    await app.save()
    ok('two archives without an identity are not the same note', isSafe(await shown(id)), await shown(id))
  })

  await scene('link on the archive itself', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.create('S/Plan.fanote', SHARED, NATIVE)
    const id = await app.shareLive('S/Plan.md')
    // No version of the desktop makes such a record; the tablet did.
    const record = JSON.parse(app.shareRecent)
    record.shares[0].rootPath = 'S/Plan.fanote'
    delete record.shares[0].source
    app.shareRecent = JSON.stringify(record)
    await fsp.rm(vault.abs('S/Plan.fanote'))
    await vault.create('S/Plan.fanote', SECRET, '2026-04-01T08:00:00.000Z')
    await app.save()
    ok('a link on S/Plan.fanote itself: the new note there is not sent', isSafe(await shown(id)) && (await shown(id)).includes('Zellkern'), await shown(id))
    if (shareSource) ok('a link on S/Plan.fanote itself: the share says that it stands still', Boolean(app.record(id).paused), app.record(id).paused)
  })

  await scene('duplicated folder', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.create('S/Plan.fanote', SHARED, NATIVE)
    await vault.create('S/Zwei.fanote', '# Zwei\n', NATIVE)
    await fsp.writeFile(vault.abs('S/Kaputt.fanote'), 'kein Archiv')
    const id = await app.shareLive('S/Plan.md')
    // main.cjs "Ordner duplizieren" copies the archives of a folder with this.
    await fsp.mkdir(vault.abs('S Kopie'))
    const at = Date.parse('2026-04-01T08:00:00.000Z')
    for (const [index, name] of ['Plan', 'Zwei', 'Kaputt'].entries()) {
      if (store.copyFanoteAsNewNote) await store.copyFanoteAsNewNote(vault.abs(`S/${name}.fanote`), vault.abs(`S Kopie/${name}.fanote`), new Date(at + index).toISOString())
      else await fsp.copyFile(vault.abs(`S/${name}.fanote`), vault.abs(`S Kopie/${name}.fanote`))
    }
    const manifestOf = async (name) => { const { created, ...rest } = (await store.readFanoteFile(vault.abs(name))).archive.manifest; return { created, rest } }
    const [original, copy, second] = [await manifestOf('S/Plan.fanote'), await manifestOf('S Kopie/Plan.fanote'), await manifestOf('S Kopie/Zwei.fanote')]
    ok('duplicated folder: every copied note has an identity of its own', new Set([original.created, copy.created, second.created]).size === 3, `${original.created} ${copy.created} ${second.created}`)
    ok('duplicated folder: everything else of the note is the same', JSON.stringify(original.rest) === JSON.stringify(copy.rest))
    ok('duplicated folder: a damaged archive is copied as it is', (await fsp.readFile(vault.abs('S Kopie/Kaputt.fanote'), 'utf8')) === 'kein Archiv')
    // The copy takes the place of the shared note, and gets text of its own.
    await fsp.rm(vault.abs('S/Plan.fanote'))
    await fsp.rename(vault.abs('S Kopie/Plan.fanote'), vault.abs('S/Plan.fanote'))
    await vault.edit('S/Plan.md', `${SHARED}GEHEIM\n`)
    await app.save()
    ok('duplicated folder: the copy in the place of the shared note is not sent', isSafe(await shown(id)), `${app.record(id).paused} ${await shown(id)}`)
  })

  await scene('both files', async () => {
    const vault = new Vault()
    const app = new App(vault)
    // Another note has X.fanote, the shared one became X (2).fanote.
    await vault.put('S/Plan.md', SHARED)
    const id = await app.shareLive('S/Plan.md')
    await vault.create('S/Plan (2).fanote', SHARED, NATIVE)
    await fsp.rm(vault.abs('S/Plan.md'))
    await fsp.mkdir(vault.abs('.fanotes'), { recursive: true })
    await fsp.writeFile(vault.abs('.fanotes/fanote-aliases.json'), JSON.stringify({ v: 1, aliases: { 'S/Plan.md': 'S/Plan (2).fanote' } }))
    await app.look()
    await vault.edit('S/Plan (2).md', `${SHARED}Ribosom\n`)
    await app.save()
    ok('both files: the archive the alias names is on the page', (await shown(id)).includes('Ribosom'), `${app.record(id).paused} ${await shown(id)}`)
    await vault.put('S/Plan.md', SECRET)
    await vault.edit('S/Plan (2).md', `${SHARED}Ribosom\nGolgi\n`)
    await app.save()
    ok('both files: neither is sent, the page keeps the last version', isSafe(await shown(id)) && (await shown(id)).includes('Ribosom') && !(await shown(id)).includes('Golgi'), await shown(id))
    ok('both files: the share says so', app.record(id).paused === 'other', app.record(id).paused)
    await fsp.rm(vault.abs('S/Plan.md'))
    await app.save()
    ok('both files: the other one is gone, the link goes on', (await shown(id)).includes('Golgi') && !app.record(id).paused, `${app.record(id).paused} ${await shown(id)}`)
  })

  await scene('alias, stored at once', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('S/Plan.md', SHARED)
    const id = await app.shareLive('S/Plan.md')
    app.forget(id)
    // Another device converted it: no journal here, only what the sync brought.
    const alias = (name) => fsp.writeFile(vault.abs('.fanotes/fanote-aliases.json'), JSON.stringify({ v: 1, aliases: { 'S/Plan.md': name } }))
    await fsp.mkdir(vault.abs('.fanotes'), { recursive: true })
    await fsp.rm(vault.abs('S/Plan.md'))
    await vault.create('S/Plan (2).fanote', SHARED, NATIVE)
    await alias('S/Plan (2).fanote')
    await app.look()
    if (shareSource) ok('alias: archive and identity are stored by the first look, without a save', JSON.stringify(app.record(id).source) === JSON.stringify({ archive: 'S/Plan (2).fanote', created: NATIVE }), JSON.stringify(app.record(id).source))
    await vault.create('S/Plan (3).fanote', SECRET, '2026-04-01T08:00:00.000Z')
    await alias('S/Plan (3).fanote')
    await app.save()
    ok('alias: it points at another note later, the link does not follow', isSafe(await shown(id)) && (await shown(id)).includes('Zellkern'), await shown(id))
  })

  // A conversion that was killed between its archive and the old file, which is edited before the conversion goes on.
  for (const way of ['conversion', 'import']) {
    await scene(`killed ${way}`, async () => {
      const script = path.join(appRoot, 'scripts', way === 'import' ? 'check-fanote-import.mjs' : 'check-fanote-convert.mjs')
      // The n-th file that gets its name by a link is the archive (the backups are copies).
      const kill = async (vault) => {
        const child = spawnSync(process.execPath, [script, '--child', vault.root, JSON.stringify({ fn: 'link', n: way === 'import' ? 1 : 3, when: 'after' })], { env: { ...process.env, TMPDIR: scratch } })
        return child.signal === 'SIGKILL' && await exists(vault.abs('S/Plan.fanote')) && await exists(vault.abs('S/Plan.md'))
      }
      for (const elsewhere of [false, true]) {
        const vault = new Vault()
        const app = new App(vault)
        await vault.put('S/Plan.md', `${SHARED}VERSION 1\n`)
        const id = await app.shareLive('S/Plan.md')
        const label = `killed ${way}${elsewhere ? ' on another device' : ''}`
        ok(`${label}: archive and old file are both there`, await kill(vault), (await vault.names('S')).join())
        await app.look()
        await vault.put('S/Plan.md', `${SHARED}VERSION 2\n`, 4)
        await app.save()
        ok(`${label}: the page gets the old file's new text`, (await shown(id)).includes('VERSION 2'), `${app.record(id).paused} ${await shown(id)}`)
        const seen = []
        const look = async () => { await app.look(); await app.save(); seen.push(await shown(id)) }
        await look()
        if (way === 'import') await createImporter({ appVersion: 'test', deviceName: 'Test', now: () => T0 + 2 * 86_400_000, settleMs: 0 }).run(vault.root, { exclude: [] })
        else await vault.convert()
        ok(`${label}: it was finished`, !await exists(vault.abs('S/Plan.md')), (await vault.names('S')).join())
        // Another device has the files, not what the converting one knows.
        if (elsewhere) await fsp.rm(vault.abs('.fanotes'), { recursive: true })
        await look()
        vault.mount = new FanoteVault({ userDataDir: path.join(scratch, `profile-${way}-${elsewhere}`), appVersion: 'test', deviceName: () => 'Test', timings: { tickMs: 0 } })
        await look()
        ok(`${label}: the older text never comes back`, seen.every((text) => text.includes('VERSION 2')), seen.join(' | '))
        if (!elsewhere) ok(`${label}: the link goes on`, !app.record(id).paused, `${app.record(id).paused} ${JSON.stringify(app.record(id).source)} ${(await vault.names('S')).join()}`)
      }
    })
  }

  // ── Notes that are not read whole ───────────────────────────────────────────────────────────────────────────────
  const inkOf = async (id, at = 0) => (await page(id))[at]?.ink?.strokes ?? []

  await scene('whole handwriting', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('S/Ink.md', `# Ink\n${MARKER}`)
    await vault.draw('S/Ink.md', strokesOf(6))
    const id = await app.shareLive('S/Ink.md')
    ok('handwriting: all strokes are on the page', (await inkOf(id)).length === 6, (await inkOf(id)).length)
    // 900 strokes, 72,000 points: main hands the points over packed.
    await vault.draw('S/Ink.md', strokesOf(900, 80))
    await app.save()
    ok('handwriting, 72,000 points: all of them are on the page', (await inkOf(id)).every((stroke) => stroke.points.length === 80), (await inkOf(id)).length)
    // A server from before cuts what it does not hold: it gets nothing it would cut.
    const { exchange } = port
    let puts = 0
    port.exchange = async (request) => {
      if (request.method !== 'PUT') return exchange(request)
      puts += 1
      return JSON.parse(request.body).schemaVersion === 1 ? exchange(request) : { status: 400, body: '{"error":"Ungültige Freigabe."}' }
    }
    await vault.draw('S/Ink.md', strokesOf(2501, 3))
    await app.save()
    ok('a server from before: a large note is not sent in part, the share says so', (await inkOf(id)).length === 900 && app.record(id).paused === 'large', `${(await inkOf(id)).length} ${app.record(id).paused}`)
    puts = 0
    await app.look()
    ok('a server from before: the same is not sent again by itself', puts === 0, puts)
    await vault.draw('S/Ink.md', strokesOf(2500, 3))
    await app.save()
    ok('a server from before: a note it can hold goes out', (await inkOf(id)).length === 2500 && !app.record(id).paused, `${(await inkOf(id)).length} ${app.record(id).paused}`)
    port.exchange = exchange
    await vault.draw('S/Ink.md', strokesOf(20_000, 3))
    await app.save()
    ok('handwriting at the limit: every stroke and point is on the page', (await inkOf(id)).length === 20_000 && (await inkOf(id)).every((stroke) => stroke.points.length === 3) && !app.record(id).paused, `${(await inkOf(id)).length} ${app.record(id).paused}`)
    // 324,000 points are more than a page holds.
    await vault.draw('S/Ink.md', strokesOf(900, 360))
    await app.save()
    const strokes = await inkOf(id)
    ok('handwriting, a full page: every stroke is on the page, with fewer points', strokes.length === 900 && strokes.every((stroke) => stroke.points.length >= 2) && !app.record(id).paused, `${strokes.length} ${app.record(id).paused}`)
    ok('handwriting, a full page: each stroke begins and ends where it was drawn', (() => { const { points } = strokes.at(-1) ?? { points: [] }; const last = strokesOf(900, 360).at(-1).points; return points[0]?.x === last[0].x && points.at(-1)?.y === last.at(-1).y })())
    // More strokes than a share holds.
    await vault.draw('S/Ink.md', strokesOf(20_001, 3))
    await app.save()
    ok('handwriting, too much for a share: nothing is sent, the share says so', (await inkOf(id)).length === 900 && app.record(id).paused === 'large', `${(await inkOf(id)).length} ${app.record(id).paused}`)
    await vault.convert()
    await app.look()
    ok('handwriting, too much for a share: converted, it still says so', app.record(id).paused === 'large', app.record(id).paused)
    await vault.edit('S/Ink.famd', famd.serializeFamd('', { updatedAt: NATIVE, ink: { schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: 1273, strokes: strokesOf(7), createdAt: NATIVE, updatedAt: NATIVE } }))
    await app.save()
    ok('handwriting, small enough again: the link goes on', (await inkOf(id)).length === 7 && !app.record(id).paused, `${(await inkOf(id)).length} ${app.record(id).paused}`)
  })

  await scene('incomplete handwriting', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('S/Ink.md', `# Ink\n${MARKER}`)
    await vault.draw('S/Ink.md', strokesOf(6))
    await vault.put('S/Text.md', '# Text\n')
    const note = await app.shareLive('S/Ink.md')
    const folder = await app.shareLive('S')
    const whole = await fsp.readFile(vault.abs('S/Ink.famd'), 'utf8')
    const v1 = `<!-- fanotes-famd:v1 chars=400 -->\n${JSON.stringify({ schema: 'fanotes-famd-v1', ink: { strokes: strokesOf(2) } }).slice(0, 80)}`
    const cases = {
      'not synced yet': () => fsp.rm(vault.abs('S/Ink.famd')),
      'cut off': () => fsp.writeFile(vault.abs('S/Ink.famd'), whole.slice(0, -40)),
      'cut off, older format': () => fsp.writeFile(vault.abs('S/Ink.famd'), v1),
      'not readable (locked)': async () => { await fsp.writeFile(vault.abs('S/Ink.famd'), whole); vault.companionError = true },
    }
    const companion = vault.companion
    vault.companion = async function read(...args) { if (this.companionError && args[0].includes('Ink')) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); return companion.apply(this, args) }
    for (const [what, breaks] of Object.entries(cases)) {
      await breaks()
      await vault.edit('S/Ink.md', `# Ink\nneuer Text ${what}\n${MARKER}`)
      await app.save()
      const pages = [await page(note), await page(folder)]
      ok(`handwriting ${what}: neither link sends the note without it`, pages.every((notes) => { const ink = notes.find((item) => item.path === 'S/Ink.md'); return ink?.ink?.strokes.length === 6 && !ink.content.includes('neuer Text') }), JSON.stringify(pages.map((notes) => notes.map((item) => [item.path, item.content, item.ink?.strokes.length]))))
      ok(`handwriting ${what}: both links say so`, app.record(note).paused === 'unreadable' && app.record(folder).paused === 'unreadable', `${app.record(note).paused} ${app.record(folder).paused}`)
      vault.companionError = false
    }
    await fsp.writeFile(vault.abs('S/Ink.famd'), whole)
    // A note that was never on the folder's page does not hold the folder up, and is not sent in part.
    await vault.put('S/Neu.md', `# Neu\n${MARKER}`)
    await app.save()
    const names = (await page(folder)).map((item) => item.path)
    ok('handwriting back again: both links go on', (await shown(note)).includes('neuer Text') && !app.record(note).paused && !app.record(folder).paused, `${app.record(note).paused} ${app.record(folder).paused}`)
    ok('folder link: a new note whose handwriting is not there yet waits, the rest goes on', !names.includes('S/Neu.md') && names.includes('S/Ink.md') && names.includes('S/Text.md'), names.join())
    if (share.loadNewShare) {
      const tree = await window.fanotes.getTree()
      const made = await share.loadNewShare(tree, 'S', {})
      ok('a new share of the folder names what it leaves out', made.incomplete.join() === 'S/Neu.md' && !made.entries.some((entry) => entry.path === 'S/Neu.md'), JSON.stringify(made.incomplete))
      ok('a new share of the note alone is refused', await share.loadNewShare(tree, 'S/Neu.md', {}).then(() => false, (error) => error.message.includes('nicht vollständig lesbar')))
    }
  })

  await scene('incomplete archive', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('S/Ink.md', `# Ink\n${MARKER}`)
    await vault.draw('S/Ink.md', strokesOf(400, 12))
    await vault.convert()
    const id = await app.shareLive('S/Ink.md')
    ok('archive: its handwriting is on the page', (await inkOf(id)).length === 400, (await inkOf(id)).length)
    const bytes = await fsp.readFile(vault.abs('S/Ink.fanote'))
    const at = bytes.indexOf('note.famd')
    bytes[at + 200] ^= 0xff
    await fsp.writeFile(vault.abs('S/Ink.fanote'), bytes)
    vault.mount = new FanoteVault({ userDataDir: path.join(scratch, 'profile-damaged'), appVersion: 'test', deviceName: () => 'Test', timings: { tickMs: 0 } })
    await app.save()
    ok('archive with one damaged byte in the handwriting: nothing is sent, the share says so', (await inkOf(id)).length === 400 && app.record(id).paused === 'unreadable', `${(await inkOf(id)).length} ${app.record(id).paused}`)
  })

  await scene('handwriting, new links of a dense note', async () => {
    if (!share.loadNewShare) return
    const vault = new Vault()
    await vault.put('S/Dicht.md', '# Dicht\n')
    await vault.put('S/Klein.md', '# Klein\n')
    await vault.draw('S/Dicht.md', strokesOf(2501, 3))
    await vault.draw('S/Klein.md', strokesOf(900, 80))
    new App(vault)
    const tree = await window.fanotes.getTree()
    const made = async (path, mode) => {
      const { entries, incomplete } = await share.loadNewShare(tree, path, {}, mode)
      const { payload } = await share.publishShare({ entries, rootPath: path, mode, port, origin, vaultId: null })
      return { incomplete, notes: await page(payload.id) }
    }
    const looked = await made('S/Dicht.md', 'copy')
    ok('a copy of a dense note: every stroke is on the page', looked.notes[0].ink.strokes.length === 2501, looked.notes[0].ink.strokes.length)
    ok('an editable link of it is refused: its live document could not take it', await made('S/Dicht.md', 'edit').then(() => false, (error) => error.message.includes('zu groß')))
    const folder = await made('S', 'edit')
    ok('an editable folder names the dense note it leaves out', folder.incomplete.join() === 'S/Dicht.md' && folder.notes.map((note) => note.path).join() === 'S/Klein.md', `${folder.incomplete} ${folder.notes.map((note) => note.path)}`)
    const points = folder.notes[0].ink.strokes.reduce((sum, stroke) => sum + stroke.points.length, 0)
    ok('an editable link: all strokes, with as many points as before', folder.notes[0].ink.strokes.length === 900 && points > 20_000 && points <= 40_000, points)
  })

  await scene('text at a limit', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('S/Lang.md', '# Lang\n')
    await vault.put('S/Feld.md', '# Feld\n')
    const [text, field, folder] = [await app.shareLive('S/Lang.md'), await app.shareLive('S/Feld.md'), await app.shareLive('S')]
    await vault.put('S/Lang.md', `# Lang\n${'x'.repeat(499_000)}\n`)
    await app.save()
    ok('long text under the limit goes out whole', (await shown(text)).length > 499_000 && !app.record(text).paused, `${(await shown(text)).length} ${app.record(text).paused}`)
    await vault.put('S/Lang.md', `# Lang\n${'y'.repeat(510_000)}\n`, 4)
    await vault.draw('S/Feld.md', null, { textFields: Array.from({ length: 3 }, (_, index) => ({ id: `f${index}`, page: 1, x: 0.1, y: 0.1, width: 0.3, fontSize: 16, text: 'Feld' })) })
    await app.save()
    ok('text over the limit: nothing of it is sent, the link says so', (await shown(text)).includes('xxx') && !(await shown(text)).includes('y') && app.record(text).paused === 'large', `${(await shown(text)).length} ${app.record(text).paused}`)
    ok('text over the limit: the folder link says so too', app.record(folder).paused === 'large' && (await page(folder)).length === 2, app.record(folder).paused)
    ok('text boxes go out', (await page(field))[0]?.textFields?.length === 3, JSON.stringify((await page(field))[0]?.textFields?.length))
    if (share.sharePageFromCompanion) {
      const cut = (fields) => share.sharePageFromCompanion(null, fields, '').cut
      const box = (chars) => ({ page: 1, x: 0, y: 0, width: 0.3, fontSize: 16, text: 'x'.repeat(chars) })
      ok('text boxes over a limit are not cut in silence', cut([box(8000)]) === undefined && cut([box(8001)]) === 'large' && cut(Array.from({ length: 200 }, () => box(1))) === undefined && cut(Array.from({ length: 201 }, () => box(1))) === 'large')
    }
  })

  await scene('refused as too large', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('S/X.md', SHARED)
    const id = await app.shareLive('S/X.md')
    const { exchange } = port
    port.exchange = async (request) => (request.method === 'PUT' ? { status: 413, body: '' } : exchange(request))
    await vault.edit('S/X.md', `${SHARED}mehr\n`)
    await app.save()
    port.exchange = exchange
    ok('the server refuses it as too large: the share says so', app.record(id).paused === 'large', app.record(id).paused)
    await app.save()
    ok('accepted again: the share goes on', (await shown(id)).includes('mehr') && !app.record(id).paused, app.record(id).paused)
  })

  // Two notes from one form are much alike. Only exactly the same is a proof.
  const FORM = `# Wochenplan\n\n${Array.from({ length: 40 }, (_, index) => `Aufgabe ${index}: Seite lesen und Fragen beantworten`).join('\n')}\n`
  const FILLED = `${FORM}GEHEIM: Termin beim Arzt\nGEHEIM: Streit mit Anna\nGEHEIM: Passwort im Heft\n`
  await scene('same form', async () => {
    // Deleted in the app, then a new note from the same form.
    let vault = new Vault()
    let app = new App(vault)
    await vault.put('S/X.md', FORM)
    let id = await app.shareLive('S/X.md')
    await app.look()
    await app.trash('S/X.md')
    await app.look()
    await vault.put('S/X.md', FILLED)
    await app.save()
    await app.catchUp()
    ok('same form, deleted and made anew: nothing of the new note is sent', isSafe(await shown(id)), app.record(id).paused)
    ok('same form, deleted and made anew: the share says so', app.record(id).paused === 'other', app.record(id).paused)
    // Converted, renamed before any look, then a loose note from the same form.
    vault = new Vault()
    app = new App(vault)
    await vault.put('S/X.md', FORM)
    id = await app.shareLive('S/X.md')
    await app.look()
    await vault.convert()
    await fsp.rename(vault.abs('S/X.fanote'), vault.abs('S/Y.fanote'))
    await vault.put('S/X.md', FILLED)
    await app.save()
    ok('same form, converted, renamed and made anew: nothing of the new note is sent', isSafe(await shown(id)), app.record(id).paused)
    // The same text, filled in by hand: some strokes of 40 differ.
    vault = new Vault()
    app = new App(vault)
    await vault.put('S/X.md', `${FORM}${MARKER}`)
    await vault.draw('S/X.md', strokesOf(40))
    id = await app.shareLive('S/X.md')
    await app.look()
    await app.trash('S/X.md')
    await vault.put('S/X.md', `${FORM}${MARKER}`)
    await vault.draw('S/X.md', strokesOf(45))
    await app.save()
    ok('same form, filled in by hand: the other handwriting is not sent', (await inkOf(id)).length === 40, (await inkOf(id)).length)
    // A record without a vault (an old version made it): alike is enough for the vault, not for an upload.
    if (share.assignShareVault) {
      const old = share.parseShareDirectory(app.shareRecent)
      const { vaultId: _vault, source: _source, paused: _paused, noteLog: _log, ...bare } = old.shares.find((item) => item.id === id)
      await vault.put('S/X.md', FILLED)
      app.shareRecent = share.serializeShareDirectory(share.assignShareVault({ shares: [bare] }, [id], vault.id))
      await app.save()
      ok('same form, a record that just got its vault: nothing of the other note is sent', isSafe(await shown(id)), app.record(id).paused)
    }
  })

  // The first start after the update without a connection: only the page can prove the converted note, and it is edited meanwhile.
  await scene('first start offline', async () => {
    const { exchange } = port
    const offline = { 'no connection': async () => { throw new TypeError('fetch failed') }, 'too many requests': async () => ({ status: 429, body: '{"error":"Zu viele Anfragen."}' }), 'a broken server': async () => ({ status: 502, body: '<html>' }) }
    for (const [what, silent] of Object.entries(offline)) {
      const vault = new Vault()
      const app = new App(vault)
      await vault.put('S/X.md', SHARED)
      const id = await app.shareLive('S/X.md')
      app.forget(id)
      await vault.convert()
      port.exchange = silent
      try {
        await app.look()
        ok(`${what}: it could not be checked yet, the share says so`, app.record(id).paused === 'unchecked', app.record(id).paused)
        await vault.edit('S/X.md', `${SHARED}offline geschrieben\n`)
        await app.save()
      } finally { port.exchange = exchange }
      ok(`${what}: nothing was sent`, !(await shown(id)).includes('offline'), await shown(id))
      await app.catchUp()
      ok(`${what}, an answer again: the edited note is the one that was there, it goes out by itself`, (await shown(id)).includes('offline geschrieben') && !app.record(id).paused, JSON.stringify(app.record(id)))
    }
    // What was found offline is no proof by itself: the page says that it was another note from the start.
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('S/X.md', SHARED)
    const id = await app.shareLive('S/X.md')
    app.forget(id)
    await fsp.rm(vault.abs('S/X.md'))
    await vault.create('S/X.fanote', SECRET, NATIVE)
    port.exchange = offline['no connection']
    try { await app.look(); await app.save() } finally { port.exchange = exchange }
    await app.catchUp()
    await app.save()
    ok('offline, another note was there: nothing of it is sent', isSafe(await shown(id)) && app.record(id).paused === 'other', JSON.stringify(app.record(id)))
    // The right one was found offline, then another archive took its place.
    const second = new Vault()
    const other = new App(second)
    await second.put('S/X.md', SHARED)
    const link = await other.shareLive('S/X.md')
    other.forget(link)
    await second.convert()
    port.exchange = offline['no connection']
    try { await other.look() } finally { port.exchange = exchange }
    await fsp.rm(second.abs('S/X.fanote'))
    await second.create('S/X.fanote', SECRET, NATIVE)
    // The app still has the previous note open for a moment, then it reads the new one.
    await other.catchUp()
    second.mount = new FanoteVault({ userDataDir: path.join(scratch, 'profile-reread'), appVersion: 'test', deviceName: () => 'Test', timings: { tickMs: 0 } })
    await other.catchUp()
    await other.save()
    ok('found offline and replaced before the answer: nothing of the other note is sent', isSafe(await shown(link)) && Boolean(other.record(link).paused), `${isSafe(await shown(link))} ${other.record(link).paused} ${JSON.stringify(other.record(link).source)}`)
    // Found offline and renamed in the app: it is followed, and still has to be proven.
    const third = new Vault()
    const last = new App(third)
    await third.put('S/X.md', SHARED)
    const renamed = await last.shareLive('S/X.md')
    last.forget(renamed)
    await third.convert()
    port.exchange = offline['no connection']
    try { await last.look(); await last.rename('S/X.md', 'S/Neu.md'); await third.edit('S/Neu.md', `${SHARED}Ribosom\n`); await third.put('S/X.md', SECRET); await last.look() } finally { port.exchange = exchange }
    await last.catchUp()
    ok('found offline and renamed: the renamed note goes on, the new one of its name is not sent', (await shown(renamed)).includes('Ribosom') && isSafe(await shown(renamed)), JSON.stringify(last.record(renamed)))
  })

  // A window with an old copy of the list that changes it more often than the others.
  await scene('book window', async () => {
    if (!shareList) return
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('S/X.md', SHARED)
    const id = await app.shareLive('S/X.md')
    await app.look()
    const book = new App(vault)
    book.shareRecent = app.shareRecent
    let stored = app.shareRecent
    const save = (window) => { stored = shareList.shareListForSave(stored, window.shareRecent, true) }
    await app.rename('S/X.md', 'S/Mein Plan.md')
    save(app)
    const note = () => JSON.parse(stored).shares[0]
    for (let round = 0; round < 3; round += 1) {
      if (round === 1) await vault.put('S/X.md', SECRET)
      if (round === 2) await fsp.rm(vault.abs('S/X.md'))
      await book.look()
      save(book)
      ok(`book window, look ${round + 1}: the stored link keeps the renamed note`, note().rootPath === 'S/Mein Plan.md' && !note().paused, JSON.stringify(note()))
    }
    await vault.put('S/X.md', SECRET)
    app.shareRecent = stored
    await vault.edit('S/Mein Plan.md', `${SHARED}neu dazu\n`)
    await app.save()
    ok('book window: at the next start the renamed note is sent, the new one of its name is not', (await shown(id)).includes('neu dazu') && isSafe(await shown(id)), JSON.stringify(app.record(id)))
    // One window notes a state, the other renames: the rename counts.
    const base = app.shareRecent
    const change = (work) => share.serializeShareDirectory(work(share.parseShareDirectory(base)))
    const state = change((list) => share.applyShareSources(list, [{ id, before: list.shares[0].source, source: list.shares[0].source, paused: 'unreadable' }]))
    const moved = change((list) => share.moveShareSources(list, { from: 'S/Mein Plan.md', file: 'S/Mein Plan.md', to: 'S/Y.md', vaultId: vault.id }))
    for (const [what, first, second] of [['state, rename', state, moved], ['rename, state', moved, state]]) {
      const both = shareList.shareListForSave(shareList.shareListForSave(base, first, true), second, true)
      ok(`two windows, ${what}: the link follows the rename`, JSON.parse(both).shares[0].rootPath === 'S/Y.md', both)
    }
    // Both renamed it: nothing is certain, so another note of either name is not sent.
    const again = change((list) => share.moveShareSources(list, { from: 'S/Mein Plan.md', file: 'S/Mein Plan.md', to: 'S/Z.md', vaultId: vault.id }))
    for (const [first, second] of [[moved, again], [again, moved]]) {
      app.shareRecent = shareList.shareListForSave(shareList.shareListForSave(base, first, true), second, true)
      for (const name of ['Y', 'Z']) await vault.put(`S/${name}.md`, SECRET)
      await app.save()
      ok('two windows renamed it: a note that has one of the names is not sent', isSafe(await shown(id)), JSON.stringify(app.record(id)))
      const merged = share.combineLoadedShares(first, second)
      ok('two windows renamed it: the window merges like the main process', JSON.stringify(share.parseShareDirectory(merged).shares[0].source) === JSON.stringify(share.parseShareDirectory(shareList.shareListForSave(first, second, true)).shares[0].source), merged)
    }
  })

  // A link that stands still costs next to nothing.
  await scene('standing still', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('S/X.md', `${SHARED}${MARKER}`)
    await vault.draw('S/X.md', strokesOf(200, 10))
    const id = await app.shareLive('S/X.md')
    app.forget(id)
    await vault.convert()
    await vault.edit('S/X.md', `${SHARED}anders\n${MARKER}`)
    const { exchange } = port
    let asked = 0
    port.exchange = async (request) => { asked += 1; return exchange(request) }
    try {
      for (let index = 0; index < 10; index += 1) await app.look()
      ok('standing still: ten looks ask for the page once', asked === 1 && app.record(id).paused === 'other', `${asked} ${app.record(id).paused}`)
      await vault.edit('S/X.md', `${SHARED}${MARKER}`)
      await app.catchUp()
      ok('standing still: the shared text is back, the link goes on at once', !app.record(id).paused, app.record(id).paused)
      // Many of them, and the server has enough: it is not asked for each.
      const many = new Vault()
      const other = new App(many)
      const ids = []
      for (let index = 0; index < 6; index += 1) { await many.put(`S/N${index}.md`, `${SHARED}${index}\n`); ids.push(await other.shareLive(`S/N${index}.md`)) }
      for (const link of ids) other.forget(link)
      await many.convert()
      asked = 0
      port.exchange = async () => { asked += 1; return { status: 429, body: '{}' } }
      await other.look()
      ok('too many requests: the others wait as well', asked === 1 && ids.every((link) => other.record(link).paused === 'unchecked'), `${asked} ${ids.map((link) => other.record(link).paused)}`)
    } finally { port.exchange = exchange }
    // When the app looks: a clock without waiting.
    const file = path.join(appRoot, 'src', 'lib', 'sync', 'shareLooks.ts')
    if (!existsSync(file)) { ok('the app looks ever more rarely', false); return }
    const { startShareLooks } = await vite.ssrLoadModule('/src/lib/sync/shareLooks.ts')
    const { setTimeout: later, clearTimeout: drop } = window
    let now = 0
    let tasks = []
    let made = 0
    window.setTimeout = (run, ms) => { made += 1; tasks.push({ at: now + ms, run, id: made }); return made }
    window.clearTimeout = (task) => { tasks = tasks.filter((item) => item.id !== task) }
    const pass = async (minutes) => {
      const end = now + minutes * 60_000
      for (;;) {
        const due = tasks.filter((item) => item.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        tasks = tasks.filter((item) => item !== due)
        now = due.at
        due.run()
        for (let turn = 0; turn < 8; turn += 1) await Promise.resolve()
      }
      now = end
    }
    try {
      const seen = []
      let waits = true
      const looks = startShareLooks({ look: async () => { seen.push(Math.round(now / 60_000)) }, waits: () => waits })
      await pass(24 * 60)
      ok('standing still: looked at after 0, 1, 6, 21 minutes and then every hour', seen.slice(0, 6).join() === '0,1,6,21,81,141' && seen.length < 30, seen.join())
      const before = seen.length
      looks.online()
      await sleep(20)
      await pass(2)
      ok('the connection is back: looked at at once', seen.length === before + 2, seen.slice(before).join())
      waits = false
      await pass(120)
      const quiet = seen.length
      looks.online()
      await pass(24 * 60)
      ok('nothing waits: nothing is read', seen.length === quiet, seen.length - quiet)
      waits = true
      await pass(2)
      ok('something waits again: soon', seen.length > quiet, seen.length - quiet)
      looks.stop()
      await pass(120)
      ok('the window closes: no more looks', tasks.length === 0, tasks.length)
    } finally { Object.assign(window, { setTimeout: later, clearTimeout: drop }) }
  })

  // Two live links: while the first uploads, the second one's note is changed in the app and another note gets its old name.
  for (const [step, method] of [['while the first uploads', 'PUT'], ['while its own note is read', 'READ']]) for (const format of ['plain', 'archive', 'folder']) await scene(`a run that takes long, ${step}, ${format}`, async () => {
    const cases = {
      'renamed': (app, name) => app.rename(name, name.replace(/B/u, 'Neu')),
      'moved': (app, name) => app.rename(name, `Ziel/${name.split('/').pop()}`),
      'its folder renamed': (app) => app.rename('S', 'T'),
      'deleted': (app, name) => app.trash(name),
      'renamed there and back': async (app, name) => { const other = name.replace(/B/u, 'Neu'); await app.rename(name, other); await app.rename(other, name); await app.trash(name) },
      'stopped': (app, name, id) => { app.shareRecent = share.serializeShareDirectory(share.markShareStopped(share.parseShareDirectory(app.shareRecent), id)) },
      'another vault': async () => {
        const other = new Vault()
        await fsp.mkdir(other.abs('S'), { recursive: true })
        current = other
      },
    }
    // A folder made anew under the old name counts as the shared one again, whether something is being sent or not.
    if (format === 'folder') for (const what of ['deleted', 'renamed there and back']) delete cases[what]
    for (const [what, change] of Object.entries(cases)) {
      sceneCount += 1
      const vault = new Vault()
      const app = new App(vault)
      const put = (place, name, text) => (format === 'archive' ? place.create(`${name}.fanote`, text, text === SECRET ? '2026-04-02T08:00:00.000Z' : NATIVE) : place.put(`${name}.md`, text))
      const inside = format === 'folder' ? '/Notiz' : ''
      const [first, second] = format === 'folder' ? ['A', 'S/B'] : ['A.md', 'S/B.md']
      await put(vault, `A${inside}`, SHARED)
      await put(vault, `S/B${inside}`, SHARED)
      await fsp.mkdir(vault.abs('Ziel'), { recursive: true })
      const ids = [await app.shareLive(second), await app.shareLive(first)]
      const { exchange } = port
      const readFile = window.fanotes.readFile
      let release
      const held = new Promise((resolve) => { release = resolve })
      let begun
      const waiting = new Promise((resolve) => { begun = resolve })
      let stopped = false
      const hold = async () => { if (!stopped) { stopped = true; begun(); await held } }
      const leaked = []
      port.exchange = async (request) => {
        if (request.method === 'PUT') {
          if (request.body.includes('GEHEIM')) leaked.push(request.url)
          if (method === 'PUT' && request.url.includes(ids[1])) await hold()
        }
        return exchange(request)
      }
      if (method === 'READ') window.fanotes.readFile = async (relative) => {
        const text = await readFile(relative)
        if (relative.startsWith('S/')) await hold()
        return text
      }
      try {
        const running = app.save()
        await waiting
        await change(app, second, ids[0])
        await fsp.mkdir(current.abs('S'), { recursive: true })
        await put(current, `S/B${inside}`, SECRET)
        release()
        await running
        await app.look()
        await app.save()
      } finally { release(); port.exchange = exchange; window.fanotes.readFile = readFile; share.cancelQueuedLiveShareRefresh?.() }
      ok(`${what} ${step}, ${format}: the new note of the old name is not sent`, !leaked.length && isSafe(await shown(ids[0])), app.shareRecent)
      if (what === 'renamed' || what === 'moved') {
        const at = app.record(ids[0]).rootPath
        ok(`${what} ${step}, ${format}: the link follows its note`, at !== second && isSafe(await shown(ids[0])) && !app.record(ids[0]).paused, JSON.stringify(app.record(ids[0])))
      }
    }
  })

  await scene('edited offline', async () => {
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('S/X.md', SHARED)
    await vault.put('S/Y.md', `${SHARED}Y\n`)
    const [id, still] = [await app.shareLive('S/X.md'), await app.shareLive('S/Y.md')]
    await app.look()
    const { exchange } = port
    port.exchange = async () => { throw new TypeError('fetch failed') }
    try {
      await vault.edit('S/X.md', `${SHARED}offline geschrieben\n`)
      await app.save()
    } finally { port.exchange = exchange }
    ok('edited offline: the link itself is fine', !app.record(id).paused, app.record(id).paused)
    // The app may be closed before the connection returns: the list is all that is left.
    app.shareRecent = String(app.shareRecent)
    await app.catchUp()
    ok('edited offline, back online: it goes out without another save', (await shown(id)).includes('offline geschrieben'), await shown(id))
    let puts = 0
    port.exchange = async (request) => { if (request.method === 'PUT') puts += 1; return exchange(request) }
    try { await app.catchUp(); await app.catchUp() } finally { port.exchange = exchange }
    ok('and only once', puts === 0 && !app.record(id).unsent && !app.record(still).unsent, `${puts}`)
    // The server refuses the size: the same is not uploaded again and again.
    port.exchange = async (request) => { if (request.method === 'PUT') { puts += 1; return { status: 413, body: '{}' } } return exchange(request) }
    try {
      await vault.edit('S/X.md', `${SHARED}zu viel\n`)
      await app.save()
      puts = 0
      for (let index = 0; index < 4; index += 1) await app.catchUp()
      ok('refused as too large: the same is not sent again by itself', puts === 0 && app.record(id).paused === 'large', `${puts} ${app.record(id).paused}`)
    } finally { port.exchange = exchange }
    await vault.edit('S/X.md', `${SHARED}weniger\n`)
    await app.catchUp()
    ok('and goes out when it changed', (await shown(id)).includes('weniger') && !app.record(id).paused, app.record(id).paused)
  })

  /** Time passes (the clock of the window). */
  const { now: realNow } = Date
  const later = (minutes) => { const shift = Date.now() - realNow() + minutes * 60_000; Date.now = () => realNow() + shift }
  const offline = async (work) => {
    const { exchange } = port
    port.exchange = async () => { throw new TypeError('fetch failed') }
    try { return await work() } finally { port.exchange = exchange }
  }
  /** A shared folder of notes: `kind` 'archives' or 'files'. */
  const folderOf = async (kind, names, { text = (name) => `${SHARED}Notiz ${name}\n`, folder = 'Bio', year = 2026 } = {}) => {
    const vault = new Vault()
    const app = new App(vault)
    const file = (name) => `${folder}/${name}.${kind === 'archives' ? 'fanote' : 'md'}`
    let day = 1
    const add = (name, content = text(name)) => { day += 1; return kind === 'archives' ? vault.create(file(name), content, new Date(Date.UTC(year, 2, day, 8)).toISOString()) : vault.put(file(name), content) }
    for (const name of names) await add(name)
    const id = await app.shareLive(folder)
    await app.look()
    const goesOn = async (word) => {
      const entries = (await window.fanotes.getTree()).find((entry) => entry.relativePath === folder)?.children ?? []
      const note = entries.find((entry) => entry.kind === 'file')?.relativePath
      if (vault.root && note) await vault.edit(note, `${SHARED}${word}\n`)
      await app.catchUp()
      await app.save()
      return (await shown(id)).includes(word) && !app.record(id).paused
    }
    const state = () => JSON.stringify([app.record(id).paused, app.record(id).source]).slice(0, 200)
    return { vault, app, id, file, add, goesOn, state, remove: (name) => fsp.rm(vault.abs(file(name))) }
  }

  await scene('replaced folder', async () => {
    for (const kind of ['archives', 'files']) {
      // Deleted and made again outside the app: ext4 gives the same number to the next folder.
      const again = await folderOf(kind, ['X', 'Y'])
      const number = (await fsp.stat(again.vault.abs('Bio'), { bigint: true })).ino
      for (let turn = 0; turn < 5; turn += 1) {
        await fsp.rm(again.vault.abs('Bio'), { recursive: true })
        await fsp.mkdir(again.vault.abs('Bio'))
        if ((await fsp.stat(again.vault.abs('Bio'), { bigint: true })).ino === number) break
      }
      await again.add('Tagebuch', SECRET)
      await again.app.save()
      await again.app.catchUp()
      ok(`folder of ${kind} deleted and made again: nothing of it is sent, the share says so`, isSafe(await shown(again.id)) && again.app.record(again.id).paused === 'other', again.state())

      // Renamed on the tablet, a new one made there: the sync empties and refills the same folder, one note after the other.
      for (const between of ['nothing', 'a look', 'a save']) {
        const sync = await folderOf(kind, ['X', 'Y', 'Z', 'Titel'])
        const step = async () => { if (between === 'a look') await sync.app.catchUp(); if (between === 'a save') await sync.app.save() }
        await sync.remove('X'); await step()
        await sync.remove('Y'); await step()
        // Now notes of both are in it.
        await sync.add('Tagebuch', SECRET); await step()
        await sync.remove('Z'); await sync.remove('Titel'); await sync.add('Titel', '# Titel\n'); await step()
        await sync.app.save()
        later(3)
        await sync.app.catchUp()
        await sync.app.save()
        later(100)
        await sync.app.catchUp()
        await sync.app.save()
        ok(`folder of ${kind} refilled by the sync, ${between} between the steps: nothing private is sent`, isSafe(await shown(sync.id)) && sync.app.record(sync.id).paused === 'other', sync.state())
      }

      // The same notes on a drive that was connected again, from a backup or after a restart: whatever was edited meanwhile.
      const back = await folderOf(kind, ['X', 'Y', 'Titel'], { text: (name) => (name === 'Titel' ? '# Titel\n' : `${SHARED}Notiz ${name}\n`) })
      await fsp.rename(back.vault.abs('Bio'), back.vault.abs('Bio alt'))
      await back.app.look()
      ok(`folder of ${kind} away: the share says so`, back.app.record(back.id).paused === 'missing', back.state())
      await fsp.cp(back.vault.abs('Bio alt'), back.vault.abs('Bio'), { recursive: true, preserveTimestamps: true })
      ok(`folder of ${kind} back: goes on`, await back.goesOn('Ribosom'), back.state())
      // Another folder of that name.
      await fsp.rename(back.vault.abs('Bio'), back.vault.abs('Bio 2'))
      await back.add('Tagebuch', SECRET)
      await back.add('Titel', '# Titel\n')
      await back.app.save()
      await back.app.catchUp()
      ok(`another folder of ${kind} with that name, one note of it has an everyday name: nothing is sent, the share says so`, isSafe(await shown(back.id)) && back.app.record(back.id).paused === 'other', back.state())
      await fsp.rename(back.vault.abs('Bio'), back.vault.abs('Bio 3'))
      await fsp.rename(back.vault.abs('Bio 2'), back.vault.abs('Bio'))
      ok(`the shared folder of ${kind} is back: goes on by itself`, await back.goesOn('Lysosom'), back.state())
    }
    // Every name is the same, but they are other notes.
    const names = await folderOf('archives', ['X', 'Y'])
    await names.remove('X'); await names.remove('Y')
    await names.add('X', SECRET); await names.add('Y', SECRET)
    await names.app.save()
    ok('another folder with archives of the same names: nothing is sent', isSafe(await shown(names.id)) && names.app.record(names.id).paused === 'other', names.state())
    Date.now = realNow
  })

  await scene('shared folder goes on', async () => {
    for (const kind of ['archives', 'files']) {
      for (const [count, edits] of [[1, 1], [5, 3], [5, 5]]) {
        // Edited on another device; the sync or the watcher of the vault tells the mount, as in the app (main.cjs).
        const names = Array.from({ length: count }, (_, index) => `N${index}`)
        const test = await folderOf(kind, names)
        for (const [index, name] of names.slice(0, edits).entries()) {
          if (kind === 'files') { await test.vault.put(test.file(name), `${SHARED}neu ${name}\n`); continue }
          await test.vault.create(test.file(name), `${SHARED}neu ${name}\n`, new Date(Date.UTC(2026, 2, 2 + index, 8)).toISOString())
          await test.vault.mount.archiveChanged(test.vault.root, test.vault.abs(test.file(name)))
        }
        await test.app.catchUp()
        await test.app.save()
        ok(`folder of ${count} ${kind}, ${edits} edited elsewhere: goes on`, (await shown(test.id)).includes('neu N0') && !test.app.record(test.id).paused, test.state())
      }
      const titles = await folderOf(kind, ['A', 'B'], { text: (name) => `# ${name}\n` })
      ok(`folder of ${kind} with titles only: goes on`, await titles.goesOn('Ribosom'), titles.state())

      // Emptied and filled again with the same notes while the app looks (a slow drive).
      const slow = await folderOf(kind, ['X', 'Y'])
      await fsp.rename(slow.vault.abs('Bio'), slow.vault.abs('.weg'))
      await fsp.mkdir(slow.vault.abs('Bio'))
      await slow.app.look()
      await slow.app.save()
      for (const name of ['X', 'Y']) { await fsp.rename(slow.vault.abs(`.weg/${path.basename(slow.file(name))}`), slow.vault.abs(slow.file(name))); await slow.app.look() }
      later(2)
      ok(`folder of ${kind} emptied and filled again on a slow drive: goes on`, await slow.goesOn('Ribosom') && (await page(slow.id)).length === 2, slow.state())

      // Notes come and go.
      const one = await folderOf(kind, ['X', 'Y', 'Z'])
      await one.add('Neu', `${SHARED}neue Notiz\n`)
      await one.app.save()
      ok(`folder of ${kind}, a note was added: it is sent`, (await shown(one.id)).includes('neue Notiz'), one.state())
      await one.app.trash('Bio/X.md')
      await one.app.save()
      await one.app.trash('Bio/Y.md')
      await one.app.trash('Bio/Z.md')
      await one.app.save()
      ok(`folder of ${kind}, all but one deleted in the app: goes on at once`, (await page(one.id)).length === 1 && !one.app.record(one.id).paused, one.state())
      await one.app.rename('Bio/Neu.md', 'Bio/Umbenannt.md')
      await one.app.save()
      ok(`folder of ${kind}, its only note renamed in the app: goes on at once`, (await page(one.id))[0]?.path === 'Bio/Umbenannt.md' && !one.app.record(one.id).paused, one.state())
      await one.app.rename('Bio', 'Bio neu')
      await one.app.save()
      ok(`folder of ${kind} renamed in the app: goes on`, !one.app.record(one.id).paused && one.app.record(one.id).rootPath === 'Bio neu' && Boolean(one.app.record(one.id).source.held), one.state())

      // Deleted on another device: one of three, for archives one of two.
      const less = await folderOf(kind, kind === 'archives' ? ['X', 'Y'] : ['X', 'Y', 'Z'])
      await less.remove('X')
      await less.vault.edit('Bio/Y.md', `${SHARED}Ribosom\n`)
      await less.app.save()
      const early = await shown(less.id)
      ok(`folder of ${kind}, a note deleted elsewhere a moment ago: waits`, !early.includes('Ribosom') && less.app.record(less.id).unsent && !less.app.record(less.id).paused, less.state())
      later(1)
      await less.app.catchUp()
      ok(`folder of ${kind}, a note deleted elsewhere: goes on after a minute, without another save`, (await shown(less.id)).includes('Ribosom') && (await page(less.id)).length === (kind === 'archives' ? 1 : 2) && !less.app.record(less.id).unsent, less.state())
      later(70)
      await less.app.look()
      ok(`folder of ${kind}, later the deleted note is forgotten`, less.app.record(less.id).source.held.split(' ').length === (kind === 'archives' ? 1 : 2) && !less.app.record(less.id).source.lost, less.state())

      // A folder in the shared one is moved within it.
      const deep = await folderOf(kind, ['Zelle/A', 'Zelle/B', 'Zelle/C'])
      await deep.app.rename('Bio/Zelle', 'Bio/Zellen')
      await deep.app.save()
      ok(`folder of ${kind}, a folder in it renamed in the app: goes on at once`, (await page(deep.id)).every((note) => note.path.startsWith('Bio/Zellen/')) && !deep.app.record(deep.id).paused, deep.state())
      await deep.app.trash('Bio/Zellen')
      await deep.app.save()
      ok(`folder of ${kind}, a folder in it deleted in the app: not taken for another one`, deep.app.record(deep.id).source.held === '' && !deep.app.record(deep.id).paused, deep.state())

      const empty = await folderOf(kind, ['X'])
      await empty.app.trash('Bio/X.md')
      await empty.app.look()
      await empty.add('Neu', `${SHARED}neue Notiz\n`)
      await empty.app.save()
      ok(`folder of ${kind} that was empty: its first note is sent`, (await shown(empty.id)).includes('neue Notiz') && !empty.app.record(empty.id).paused, empty.state())
      Date.now = realNow
    }

    // An ordinary conversion, also of notes that were edited since the last upload; and back.
    const converted = await folderOf('files', ['A', 'B', 'C'])
    for (const name of ['A', 'B', 'C']) await converted.vault.put(converted.file(name), `${SHARED}vorher ${name}\n`)
    await converted.vault.convert()
    await converted.app.save()
    ok('folder converted here: goes on', (await shown(converted.id)).includes('vorher B') && !converted.app.record(converted.id).paused && /\./u.test(converted.app.record(converted.id).source.held), converted.state())
    await convert.createConverter({ appVersion: 'test', deviceName: 'Test', now: () => T0 + 2 * 86_400_000 }).revertVault(converted.vault.root)
    ok('and converted back: goes on', (await converted.vault.names('Bio')).join() === 'A.md,B.md,C.md' && await converted.goesOn('Ribosom'), `${await converted.vault.names('Bio')} ${converted.state()}`)
    // On the tablet: no journal here. The page knows the notes.
    const tablet = await folderOf('files', ['A', 'B', 'C'])
    for (const name of ['A', 'B', 'C']) { await tablet.remove(name); await tablet.vault.create(`Bio/${name}.fanote`, `${SHARED}Notiz ${name}\n`, `2026-03-0${'ABC'.indexOf(name) + 1}T09:00:00.000Z`) }
    await offline(() => tablet.app.look())
    ok('folder converted on the tablet, offline: could not be checked yet', tablet.app.record(tablet.id).paused === 'unchecked', tablet.state())
    ok('folder converted on the tablet: goes on', await (async () => { await tablet.app.catchUp(); return tablet.goesOn('Ribosom') })(), tablet.state())

    // Links of earlier versions remember nothing; those of a development build remember a number.
    for (const source of [undefined, { file: true, folder: '64513:123' }]) {
      const old = await folderOf('files', ['X'])
      const directory = JSON.parse(old.app.shareRecent)
      for (const item of directory.shares) { delete item.source; if (source) item.source = source }
      old.app.shareRecent = JSON.stringify(directory)
      await old.vault.put(old.file('X'), `${SHARED}neu\n`)
      await old.app.save()
      ok(`folder link that remembers ${source ? 'a number' : 'nothing'}: goes on and learns its notes`, (await shown(old.id)).includes('neu') && Boolean(old.app.record(old.id).source.held) && !old.app.record(old.id).source.folder, old.state())
    }
  })

  /** What the app does by itself in the next hours after a change elsewhere. */
  const settle = async (test, waits = [3, 100]) => { await test.app.catchUp(); await test.app.save(); for (const minutes of waits) { later(minutes); await test.app.catchUp(); await test.app.save() } }
  /** Another folder gets the name of the shared one. */
  const replaceFolder = async (test, names = ['Tagebuch', 'Tagebuch 2']) => { await fsp.rename(test.vault.abs('Bio'), test.vault.abs('Bio alt')); for (const name of names) await test.add(name, SECRET) }
  const stands = async (test) => isSafe(await shown(test.id)) && test.app.record(test.id).paused === 'other'

  await scene('folder, unreadable note', async () => {
    for (const kind of ['archives', 'files']) {
      for (const when of ['before the link', 'after the link']) {
        const vault = new Vault()
        const app = new App(vault)
        const add = (name, text) => (kind === 'archives' ? vault.create(`Bio/${name}.fanote`, text, `2026-03-0${name.length}T08:00:00.000Z`) : vault.put(`Bio/${name}.md`, text))
        await add('X', SHARED)
        await add('YY', `${SHARED}zwei\n`)
        if (when === 'before the link') await vault.put('Bio/Kaputt.fanote', 'cut off')
        const test = { vault, app, add, id: await app.shareLive('Bio') }
        await app.look()
        if (when === 'after the link') { await vault.put('Bio/Kaputt.fanote', 'cut off'); await app.look() }
        await vault.edit('Bio/X.md', `${SHARED}Ribosom\n`)
        await app.save()
        ok(`folder of ${kind}, a damaged note came ${when}: goes on, and all three are remembered`, (await shown(test.id)).includes('Ribosom') && !app.record(test.id).paused && app.record(test.id).source.held?.split(' ').length === 3, JSON.stringify(app.record(test.id)))
        await replaceFolder(test, ['Tagebuch', 'Tagebuch2'])
        await settle(test)
        ok(`folder of ${kind}, a damaged note came ${when}, then another folder: nothing private is sent`, await stands(test), JSON.stringify(app.record(test.id).source))
        Date.now = realNow
      }
    }
    // Damaged later: it stays the note it was, and so does the folder when it is whole again.
    const later1 = await folderOf('archives', ['X'])
    const whole = await fsp.readFile(later1.vault.abs(later1.file('X')))
    const { held } = later1.app.record(later1.id).source
    await fsp.writeFile(later1.vault.abs(later1.file('X')), whole.subarray(0, 200))
    await later1.app.look()
    ok('the only archive of a folder is damaged: it is still remembered as that note', later1.app.record(later1.id).source.held === held, later1.state())
    await fsp.writeFile(later1.vault.abs(later1.file('X')), whole)
    await later1.vault.mount.archiveChanged(later1.vault.root, later1.vault.abs(later1.file('X')))
    ok('and whole again: goes on', await later1.goesOn('Ribosom'), later1.state())

    // A linked folder in it is offline.
    const linked = await folderOf('archives', ['X', 'Unter/Y'])
    const { shareSource: lookUp } = window.fanotes
    let away = true
    window.fanotes.shareSource = async (logical, archive, known, files) => shareSource.lookUpShareSource({
      logical, archive, held: known, files, root: linked.vault.root, vaultId: linked.vault.id,
      locate: async (relative, expected) => {
        if (away && relative === 'Bio/Unter') throw new Error('offline')
        const info = await fsp.lstat(linked.vault.abs(relative))
        if (expected === 'file' ? !info.isFile() : !info.isDirectory()) throw new Error('Falsche Art von Pfad.')
        return { target: linked.vault.abs(relative) }
      },
    })
    try {
      const remembered = linked.app.record(linked.id).source.held
      await settle(linked)
      ok('a linked folder in it is offline: its notes stay remembered', linked.app.record(linked.id).source.held === remembered, linked.state())
      const id = await linked.app.shareLive('Bio')
      await linked.app.look()
      ok('shared while the linked folder is offline: its place is remembered', linked.app.record(id).source.held?.split(' ').length === 2, JSON.stringify(linked.app.record(id).source))
      away = false
      await linked.app.look()
      ok('it is back: goes on at once', !linked.app.record(id).paused && linked.app.record(id).source.held === remembered, JSON.stringify(linked.app.record(id)))
      away = true
      await replaceFolder(linked)
      await settle(linked)
      ok('and another folder of the name: nothing private is sent', isSafe(await shown(id)) && isSafe(await shown(linked.id)) && linked.app.record(id).paused === 'other', JSON.stringify(linked.app.record(id)))
    } finally { window.fanotes.shareSource = lookUp; Date.now = realNow }
  })

  /** Makes an archive unreadable; returns what makes it readable again. `how`: 'locked', 'empty', 'cut', or 'readable' (nothing). */
  const spoil = async (vault, relative, how) => {
    const target = vault.abs(relative)
    const whole = await fsp.readFile(target)
    if (how === 'locked') await fsp.chmod(target, 0)
    else if (how !== 'readable') await fsp.writeFile(target, how === 'empty' ? '' : 'cut')
    return async () => {
      await fsp.chmod(target, 0o644)
      await fsp.writeFile(target, whole)
      await vault.mount.archiveChanged(vault.root, target)
    }
  }
  const SPOILT = ['locked', 'empty', 'cut']

  await scene('folder, an archive at its place cannot be read', async () => {
    // Another folder of the name has an archive at the same place: its place does not make it the shared one.
    for (const how of [...SPOILT, 'readable']) for (const [deleted, others] of [[0, 2], [1, 1]]) {
      sceneCount += 1
      const test = await folderOf('archives', ['A', 'B'].slice(0, deleted + 1))
      if (deleted) { await test.remove('B'); await settle(test, [2]) }
      const { source } = test.app.record(test.id)
      await fsp.rename(test.vault.abs('Bio'), test.vault.abs('Weg'))
      await test.add('A', SECRET)
      await test.add('Q', SECRET)
      if (others > 1) await test.add('R', SECRET)
      const again = await spoil(test.vault, 'Bio/A.fanote', how)
      const what = `${deleted + 1} shared, ${deleted} deleted, another folder with ${others} more, its A ${how}`
      const states = []
      for (const minutes of [0, 1, 70]) {
        if (minutes) later(minutes)
        await test.app.catchUp()
        await test.app.save()
        states.push(test.app.record(test.id).paused)
      }
      const why = how === 'readable' ? 'other' : 'unreadable'
      ok(`${what}: nothing private is sent, ${why}`, isSafe(await shown(test.id)) && states.every((state) => state === why), states.join())
      ok(`${what}: the memory stays`, test.app.record(test.id).source.held === source.held, test.state())
      if (how !== 'readable') {
        await again()
        await settle(test)
        ok(`${what}, readable again: another folder`, await stands(test), test.state())
      }
      await fsp.rename(test.vault.abs('Bio'), test.vault.abs('Fremd'))
      await fsp.rename(test.vault.abs('Weg'), test.vault.abs('Bio'))
      ok(`${what}, the shared folder is back: goes on`, await test.goesOn('Ribosom'), test.state())
      Date.now = realNow
    }
    // Its own only archive is unreadable, and a note is added: nobody can tell this from the case above.
    const own = await folderOf('archives', ['A'])
    const again = await spoil(own.vault, 'Bio/A.fanote', 'locked')
    await own.add('Neu', `${SHARED}neu\n`)
    await settle(own)
    ok('the own folder, its only archive locked: waits as unreadable', own.app.record(own.id).paused === 'unreadable' && !(await shown(own.id)).includes('neu'), own.state())
    await again()
    ok('and readable again: goes on', await own.goesOn('Ribosom') && (await shown(own.id)).includes('neu'), own.state())
    Date.now = realNow
    // Remembered while it could not be read: never known which note it was.
    for (const how of ['cut', 'readable']) {
      const test = await folderOf('archives', ['A', 'B'])
      const whole = await spoil(test.vault, 'Bio/A.fanote', 'cut')
      const id = await test.app.shareLive('Bio')
      await test.app.look()
      await test.app.trash('Bio/B.md')
      await fsp.rename(test.vault.abs('Bio'), test.vault.abs('Weg'))
      await test.add('A', SECRET)
      await test.add('Q', SECRET)
      if (how === 'cut') await spoil(test.vault, 'Bio/A.fanote', how)
      await settle(test)
      ok(`shared while its other archive was damaged, then another folder with an A (${how}): nothing private is sent`, isSafe(await shown(id)) && ['other', 'unreadable'].includes(test.app.record(id).paused), JSON.stringify(test.app.record(id)))
      Date.now = realNow
      void whole
    }
  })

  await scene('folder, the app still has the old note open', async () => {
    // Replaced a moment ago: until its working copy is reloaded, the app reads the note from before, which is on the page exactly.
    for (const others of [1, 2]) {
      const test = await folderOf('archives', ['A'])
      const old = await test.vault.readFile('Bio/A.md')
      await fsp.rename(test.vault.abs('Bio'), test.vault.abs('Weg'))
      await test.add('A', SECRET)
      await test.add('Q', SECRET)
      if (others > 1) await test.add('R', SECRET)
      const { mount, readFile } = test.vault
      const { openIdentity } = mount
      const target = test.vault.abs('Bio/A.fanote')
      mount.openIdentity = (root, archive) => (archive === target ? NATIVE : openIdentity.call(mount, root, archive))
      test.vault.readFile = async (logical) => (logical === 'Bio/A.md' ? old : readFile.call(test.vault, logical))
      await test.app.catchUp()
      await test.app.save()
      ok(`the replaced note is still open, ${others} more: nothing private is sent, the link waits`, isSafe(await shown(test.id)) && test.app.record(test.id).paused === 'other', test.state())
      delete mount.openIdentity
      delete test.vault.readFile
      await settle(test)
      ok(`and reloaded, ${others} more: another folder`, await stands(test), test.state())
      Date.now = realNow
    }
  })

  await scene('folder, an unreadable note stays on the page', async () => {
    for (const [how, names] of [['locked', ['A', 'Z']], ['empty', ['A', 'Z']], ['cut', ['A', 'B', 'C', 'Z']], ['readable', ['A', 'Z']]]) {
      sceneCount += 1
      const test = await folderOf('archives', names)
      const what = `${how}, beside ${names.length - 1}`
      const again = await spoil(test.vault, 'Bio/Z.fanote', how)
      await test.vault.mount.archiveChanged(test.vault.root, test.vault.abs('Bio/Z.fanote'))
      await test.vault.edit('Bio/A.md', `${SHARED}Ribosom\n`)
      await settle(test, [2])
      const notes = await page(test.id)
      ok(`${what}: the edit of the other note arrives`, notes.some((note) => note.content.includes('Ribosom')) && !test.app.record(test.id).paused, test.state())
      ok(`${what}: it stays on the page as it was`, notes.map((note) => note.path).join() === names.map((name) => `Bio/${name}.md`).join() && notes.at(-1).content.includes('Notiz Z'), notes.map((note) => note.path).join())
      // Another device has a newer version of it on the page: that one stays.
      if (how !== 'readable') {
        const { ownerKey } = test.app.record(test.id)
        const newer = { schemaVersion: 1, id: test.id, mode: 'live', kind: 'folder', rootPath: 'Bio', title: 'Bio', updatedAt: new Date(realNow()).toISOString(), notes: notes.map((note) => (note.path === 'Bio/Z.md' ? { ...note, content: 'vom Tablet\n' } : note)) }
        await port.exchange(share.buildShareUpload(newer, origin, ownerKey))
        await test.vault.edit('Bio/A.md', `${SHARED}Lysosom\n`)
        await test.app.save()
        ok(`${what}: a newer version from another device is not taken back`, (await shown(test.id)).includes('vom Tablet') && (await shown(test.id)).includes('Lysosom'), await shown(test.id))
        // No answer: nothing goes out without it.
        const { exchange } = port
        port.exchange = async (request) => (request.method === 'PUT' ? exchange(request) : { status: 502, body: '' })
        await test.vault.edit('Bio/A.md', `${SHARED}Vakuole\n`)
        await test.app.save()
        port.exchange = exchange
        ok(`${what}, the page cannot be asked: nothing is sent`, (await page(test.id)).length === names.length && !(await shown(test.id)).includes('Vakuole'), test.state())
        await again()
        await test.vault.edit('Bio/Z.md', `${SHARED}wieder da\n`)
        await settle(test, [2])
        ok(`${what}, readable again: its own text goes out`, (await shown(test.id)).includes('wieder da') && (await shown(test.id)).includes('Vakuole') && !test.app.record(test.id).paused, test.state())
      }
      // A note that is really deleted leaves the page.
      await test.vault.mount.archiveChanged(test.vault.root, test.vault.abs('Bio/Z.fanote'))
      await test.app.trash('Bio/Z.md')
      await settle(test, [2, 70])
      ok(`${what}, then deleted: it leaves the page`, !(await page(test.id)).some((note) => note.path === 'Bio/Z.md') && (await page(test.id)).length === names.length - 1, test.state())
      Date.now = realNow
    }
    // A damaged archive that came later says nothing about the loose note of its name.
    const beside = await folderOf('archives', ['A', 'B'])
    await beside.vault.put('Bio/Z.md', 'lose Notiz\n')
    await settle(beside, [])
    await beside.vault.put('Bio/Z.fanote', 'cut')
    await settle(beside, [])
    ok('a loose note beside a damaged archive of its name is shown', (await shown(beside.id)).includes('lose Notiz'), await shown(beside.id))
    await beside.app.trash('Bio/Z.md')
    await settle(beside, [2])
    ok('and deleted in the app: it leaves the page', !(await shown(beside.id)).includes('lose Notiz') && (await page(beside.id)).length === 2 && !beside.app.record(beside.id).paused, beside.state())
    Date.now = realNow
    // Deleted while the tree is read: listed, but not there any more.
    const test = await folderOf('archives', ['A', 'B', 'Z'])
    await test.remove('Z')
    await settle(test, [])
    later(2)
    const { getTree } = window.fanotes
    const gone = { name: 'Z.fanote', relativePath: 'Bio/Z.fanote', kind: 'file', extension: 'fanote', archivePath: 'Bio/Z.fanote', fanoteError: 'ENOENT' }
    window.fanotes.getTree = async () => (await getTree()).map((entry) => (entry.relativePath === 'Bio' ? { ...entry, children: [...entry.children, gone] } : entry))
    try { await test.app.save() } finally { window.fanotes.getTree = getTree; Date.now = realNow }
    ok('deleted while the tree is read: it leaves the page', (await page(test.id)).map((note) => note.path).join() === 'Bio/A.md,Bio/B.md', test.state())
  })

  await scene('folder, the app writes an open note back', async () => {
    const edit = async (test, name, how) => {
      if (how === 'text') return test.vault.edit(`Bio/${name}.md`, `${SHARED}Notiz ${name}\nungespeichert\n`)
      const target = (await test.vault.locate(`Bio/${name}.md`)).replace(/\.md$/u, '.famd')
      const drawn = famd.serializeFamd('', { updatedAt: NATIVE, ink: { schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: 1273, strokes: strokesOf(3), createdAt: NATIVE, updatedAt: NATIVE } })
      return test.vault.mount.guardWrite(target, () => fsp.writeFile(target, drawn))
    }
    /** The app ends and starts again: what it had not written is written now. */
    const restart = async (test) => {
      test.vault.mount.stop?.()
      test.vault.mount = new FanoteVault(test.vault.mount.options)
      await test.vault.mount.recover(test.vault.root)
    }
    const writeBack = { 'after a while': (test) => test.vault.mount.packAll({ reason: 'idle' }), 'at the next start': restart }
    const states = async (test) => {
      const seen = []
      for (const minutes of [0, 1, 70]) {
        if (minutes) later(minutes)
        await test.app.catchUp()
        await test.app.save()
        seen.push(`${isSafe(await shown(test.id)) ? 'safe' : 'SECRET'} ${test.app.record(test.id).paused}`)
      }
      return seen.join()
    }
    const STANDS = 'safe other,safe other,safe other'
    for (const [names, open, how, when, looked] of [
      [['A'], ['A'], 'text', 'after a while', true], [['A'], ['A'], 'handwriting', 'after a while', true], [['A'], ['A'], 'text', 'at the next start', false],
      [['A', 'B'], ['A'], 'handwriting', 'at the next start', true], [['A', 'B'], ['A', 'B'], 'text', 'after a while', false], [['A', 'B', 'C'], ['A', 'B'], 'text', 'after a while', true],
    ]) {
      sceneCount += 1
      const what = `${names.length} shared, ${open.length} with unsaved ${how}, written back ${when}`
      const test = await folderOf('archives', names)
      for (const name of open) await edit(test, name, how)
      await fsp.rename(test.vault.abs('Bio'), test.vault.abs('Weg'))
      await test.add('Q', SECRET)
      if (looked) { await test.app.look(); ok(`${what}: another folder, it stands still`, test.app.record(test.id).paused === 'other', test.state()) }
      await writeBack[when](test)
      const files = (await test.vault.names('Bio')).join()
      const seen = await states(test)
      ok(`${what}: the old notes are back, nothing private is sent`, files === [...open, 'Q'].map((name) => `${name}.fanote`).join() && seen === STANDS, `${files} ${seen}`)
      await restart(test)
      Date.now = realNow
      const again = await states(test)
      ok(`${what}: nor after a restart`, again === STANDS, again)
      Date.now = realNow
    }
    // Written back into a folder with notes of the same names: two conflict copies.
    for (const renamed of [false, true]) {
      sceneCount += 1
      const test = await folderOf('archives', ['A', 'B'])
      for (const name of ['A', 'B']) await edit(test, name, 'text')
      await fsp.rm(test.vault.abs('Bio'), { recursive: true })
      for (const name of ['A', 'B', 'Q']) await test.add(name, SECRET)
      await test.app.look()
      await test.vault.mount.packAll({ reason: 'idle' })
      const copies = (await test.vault.names('Bio')).filter((name) => name.includes('Konflikt'))
      if (renamed) for (const [index, name] of copies.entries()) await fsp.rename(test.vault.abs(`Bio/${name}`), test.vault.abs(`Bio/Kopie ${index}.fanote`))
      const seen = await states(test)
      ok(`two conflict copies${renamed ? ', renamed' : ''}: nothing private is sent`, copies.length === 2 && seen === STANDS, `${copies} ${seen}`)
      await test.app.renew(test.id)
      ok(`two conflict copies${renamed ? ', renamed' : ''}: the yes is what starts it again`, test.app.answered === 'ok' && !test.app.record(test.id).paused && !isSafe(await shown(test.id)), test.app.answered)
      later(70)
      await test.app.look()
      ok(`two conflict copies${renamed ? ', renamed' : ''}: and it goes on after that`, !test.app.record(test.id).paused, test.state())
      Date.now = realNow
    }
    // The edit is on the page already, only the archive was not written yet: the page is no proof of the folder.
    const sent = await folderOf('archives', ['A'])
    await edit(sent, 'A', 'text')
    await sent.app.save()
    ok('an edit goes out before its archive is written', (await shown(sent.id)).includes('ungespeichert'))
    await fsp.rename(sent.vault.abs('Bio'), sent.vault.abs('Weg'))
    await sent.add('Q', SECRET)
    await sent.vault.mount.packAll({ reason: 'idle' })
    const seen = await states(sent)
    ok('written back exactly as it is on the page: nothing private is sent', seen === STANDS, seen)
    Date.now = realNow
    // The same folder, only the file was gone for a moment.
    for (const names of [['A'], ['A', 'B'], ['A', 'B', 'C']]) {
      sceneCount += 1
      const test = await folderOf('archives', names)
      await edit(test, 'A', 'text')
      await test.remove('A')
      await test.app.look()
      await test.vault.mount.packAll({ reason: 'idle' })
      await settle(test, [2])
      ok(`the shared folder of ${names.length}, one file was gone for a moment: goes on by itself`, (await shown(test.id)).includes('ungespeichert') && (await page(test.id)).length === names.length && !test.app.record(test.id).paused, test.state())
      if (names.length > 1) {
        await test.add('Neu', `${SHARED}neu\n`)
        await settle(test, [2, 70])
        ok(`the shared folder of ${names.length}, one file was gone for a moment, a new note in it: goes on`, (await shown(test.id)).includes('neu\n') && !test.app.record(test.id).paused, test.state())
      }
      Date.now = realNow
    }
  })

  await scene('folder that stands still, changed in the app', async () => {
    // What is deleted or renamed in another folder of the name was never remembered.
    for (const kind of ['archives', 'files']) for (const how of kind === 'files' ? ['readable'] : ['readable', 'cut', 'late']) for (const way of ['deleted', 'renamed']) {
      sceneCount += 1
      const test = await folderOf(kind, kind === 'files' ? ['A', 'B', 'C'] : ['A'])
      await fsp.rename(test.vault.abs('Bio'), test.vault.abs('Weg'))
      // `late`: the folder was gone when the link last looked, the other one came after that.
      if (how === 'late') await test.app.look()
      await test.add('A', SECRET)
      await test.add('Q', SECRET)
      if (how === 'cut') await spoil(test.vault, 'Bio/A.fanote', how)
      if (how !== 'late') await test.app.look()
      const stood = test.app.record(test.id).paused
      const file = how === 'cut' ? 'Bio/A.fanote' : 'Bio/A.md'
      if (way === 'deleted') await test.app.trash(file)
      else await test.app.rename(file, file.replace('/A', '/Neu'))
      await settle(test)
      ok(`another folder of ${kind}, a ${how} note of the same name is ${way} in it: nothing private is sent`, stood === { cut: 'unreadable', late: 'missing', readable: 'other' }[how] && await stands(test), `${stood} ${test.state()}`)
      Date.now = realNow
    }
  })

  await scene('folder replaced, changed in the app before the first look', async () => {
    for (const names of [['A'], ['A', 'B'], ['A', 'B', 'C']]) for (const way of ['deleted', 'renamed', 'moved out', 'deleted, undone', 'deleted with its folder']) {
      sceneCount += 1
      const inner = way.endsWith('folder') ? 'Unter/' : ''
      const test = await folderOf('archives', names.map((name) => `${inner}${name}`))
      await fsp.rename(test.vault.abs('Bio'), test.vault.abs('Weg'))
      for (const name of [...names.map((item) => `${inner}${item}`), 'Q']) await test.add(name, SECRET)
      if (inner) await test.app.trash('Bio/Unter')
      else for (const name of names) {
        const file = `Bio/${name}.md`
        if (way.startsWith('deleted')) { const undo = await test.app.trash(file); if (way.endsWith('undone')) await undo() }
        else await test.app.rename(file, way === 'renamed' ? `Bio/Neu ${name}.md` : `${name}.md`)
      }
      await settle(test, [0, 1, 70])
      const files = (await test.vault.names('Bio')).join()
      ok(`another folder instead of ${names.length} shared, its notes ${way} at once: nothing private is sent`, isSafe(await shown(test.id)) && test.app.record(test.id).paused === 'other' && files.includes('Q.fanote'), `${files} ${test.state()}`)
      Date.now = realNow
    }
    // The shared folder itself: what is deleted, renamed or moved in it is taken along at once, as before.
    for (const way of ['deleted', 'renamed']) for (const kind of ['archives', 'files']) {
      sceneCount += 1
      const test = await folderOf(kind, ['A', 'B', 'C'])
      for (const name of ['A', 'B']) await (way === 'deleted' ? test.app.trash(`Bio/${name}.md`) : test.app.rename(`Bio/${name}.md`, `Bio/Neu ${name}.md`))
      await test.vault.edit('Bio/C.md', `${SHARED}Ribosom\n`)
      await test.app.look()
      await test.app.save()
      ok(`2 of 3 ${kind} ${way} in the shared folder itself: the edit goes out at once`, (await shown(test.id)).includes('Ribosom') && !test.app.record(test.id).paused && (await page(test.id)).length === (way === 'deleted' ? 1 : 3), test.state())
      Date.now = realNow
    }
  })

  await scene('yes that cannot be sent', async () => {
    const standing = async (kind) => {
      const vault = new Vault()
      const app = new App(vault)
      const file = `S/X.${kind === 'archive' ? 'fanote' : 'md'}`
      const put = async (text, created) => {
        if (kind !== 'archive') return vault.put(file, text)
        await vault.create(file, text, created)
        return vault.mount.archiveChanged(vault.root, vault.abs(file))
      }
      await put(SHARED, NATIVE)
      const id = await app.shareLive('S/X.md')
      await app.look()
      const directory = JSON.parse(app.shareRecent)
      Object.assign(directory.shares[0], { paused: 'other', source: { ...directory.shares[0].source, ...(kind === 'archive' ? { created: '2020-01-01T00:00:00.000Z' } : { gone: true }) } })
      app.shareRecent = JSON.stringify(directory)
      await put(`${SHARED}gezeigt\n`, '2026-04-01T08:00:00.000Z')
      return { vault, app, id, put }
    }
    const { exchange } = port
    const { sync } = window.fanotes
    const answering = (status) => { port.exchange = async (request) => (request.method === 'PUT' ? { status, body: '{}' } : exchange(request)) }
    const busy = () => { window.fanotes.sync = { ...sync, vaultId: async () => { throw new Error('busy') } } }
    const normal = () => { port.exchange = exchange; window.fanotes.sync = sync }
    for (const kind of ['loose file', 'archive']) {
      for (const [what, fault, answer] of [
        ['the vault cannot be asked', busy, 'changed'], ['no connection', () => { port.exchange = async () => { throw new TypeError('fetch failed') } }, 'later'],
        ...(kind === 'archive' ? [410] : [403, 410, 429, 500]).map((status) => [`the server says ${status}`, () => answering(status), 'later']), ['the server says 413', () => answering(413), 'large'],
      ]) {
        const { app, id, put } = await standing(kind)
        const before = app.shareRecent
        await app.renew(id, true, fault)
        normal()
        ok(`${kind}, ${what}: ${answer}, and the link stands still as before`, app.answered === answer && app.shareRecent === before, app.answered)
        await put(SECRET, '2026-04-01T08:00:00.000Z')
        await app.catchUp()
        await app.save()
        ok(`${kind}, ${what}, then another note there: nothing of it is sent`, isSafe(await shown(id)) && app.record(id).paused === 'other', app.record(id).paused)
      }
      const swapped = await standing(kind)
      await swapped.app.renew(swapped.id, true, async () => { await swapped.put(SECRET, '2026-04-01T08:00:00.000Z'); busy() })
      normal()
      await swapped.app.catchUp()
      await swapped.app.save()
      ok(`${kind}, another note there and the vault cannot be asked: to be asked again, nothing is sent`, swapped.app.answered === 'changed' && isSafe(await shown(swapped.id)), swapped.app.answered)
    }
    // Cancelled while it uploads: by a save, by another link that is stopped, or by this one.
    const during = async (test, after, hook) => {
      let done = false
      port.exchange = async (request) => {
        if (done || request.method !== 'PUT') return exchange(request)
        done = true
        if (!after) await hook()
        const answer = await exchange(request)
        if (after) await hook()
        return answer
      }
      await test.app.renew(test.id)
      normal()
    }
    const stop = (test, id) => async () => {
      const base = share.parseShareDirectory(test.app.shareRecent)
      const next = await share.stopShare({ id, port: { exchange }, origin, directory: base })
      test.app.shareRecent = share.serializeShareDirectory(share.rebaseShareDirectory(share.parseShareDirectory(test.app.shareRecent), base, next))
    }
    for (const after of [false, true]) {
      const when = after ? 'just after the upload arrived' : 'just before the upload arrives'
      const other = await standing('loose file')
      await other.vault.put('S/Zwei.md', SHARED)
      const second = await other.app.shareLive('S/Zwei.md')
      await during(other, after, stop(other, second))
      ok(`another link is stopped ${when}: the yes counts`, other.app.answered === 'ok' && (await shown(other.id)).includes('gezeigt') && !other.app.record(other.id).paused, other.app.answered)
      const own = await standing('loose file')
      await during(own, after, stop(own, own.id))
      ok(`this link is stopped ${when}: it is not asked again`, own.app.answered === 'stopped' && own.app.record(own.id).stopped === true, own.app.answered)
    }
    // Handwriting only: nothing typed to show.
    const ink = await standing('loose file')
    await ink.put(MARKER)
    await ink.vault.draw('S/X.md', strokesOf(3))
    const offer = await ink.app.renew(ink.id, false)
    ok('a note with handwriting only: the question has no first line', offer?.notes === 1 && offer.title === '', JSON.stringify(offer))
  })

  await scene('folder, notes of one moment', async () => {
    const moment = '2026-03-02T08:00:00.000Z'
    for (const names of [['X', 'Y', 'Z'], ['X']]) for (const way of ['unpacked', 'converted here']) {
      const vault = new Vault()
      const app = new App(vault)
      const add = (file, text) => (way === 'unpacked' ? vault.create(`${file}.fanote`, text, moment) : vault.put(`${file}.md`, text))
      for (const name of names) await add(`Bio/${name}`, `${SHARED}${name}\n`)
      for (const name of ['Mai', 'Juni'].slice(0, names.length)) await add(`Tagebuch/${name}`, SECRET)
      if (way !== 'unpacked') await vault.convert()
      const test = { vault, app, id: await app.shareLive('Bio') }
      await app.look()
      await vault.edit('Bio/X.md', `${SHARED}Ribosom\n`)
      await app.save()
      ok(`folder of ${names.length}, all notes ${way} in one go: goes on`, (await shown(test.id)).includes('Ribosom') && !app.record(test.id).paused, JSON.stringify(app.record(test.id)))
      // In the app a note may be renamed or moved within the folder.
      await fsp.mkdir(vault.abs('Bio/Neu'))
      await app.rename('Bio/X.md', 'Bio/Neu/X neu.md')
      await vault.edit('Bio/Neu/X neu.md', `${SHARED}Lysosom\n`)
      await app.save()
      ok(`folder of ${names.length}, ${way} in one go, a note moved in the app: goes on`, (await shown(test.id)).includes('Lysosom') && !app.record(test.id).paused, JSON.stringify(app.record(test.id)))
      await window.fanotes.getTree()
      await fsp.rename(vault.abs('Bio'), vault.abs('Bio alt'))
      await fsp.rename(vault.abs('Tagebuch'), vault.abs('Bio'))
      await settle(test)
      ok(`folder of ${names.length}, ${way} in one go, another folder of them gets the name: nothing private is sent`, await stands(test), JSON.stringify(app.record(test.id)))
      Date.now = realNow
    }
    // A folder that is converted here in one go is the shared one.
    const own = await folderOf('files', ['A', 'B', 'C'])
    for (const name of ['A', 'B', 'C']) await own.vault.put(own.file(name), `${SHARED}vorher ${name}\n`)
    await own.vault.convert()
    await own.app.save()
    ok('folder of files of one moment converted here: goes on', (await shown(own.id)).includes('vorher B') && !own.app.record(own.id).paused, own.state())
  })

  await scene('folder tidied elsewhere', async () => {
    for (const [count, gone] of [[3, 2], [5, 3], [10, 6]]) {
      const names = Array.from({ length: count }, (_, index) => `N${index}`)
      const test = await folderOf('archives', names)
      for (const name of names.slice(0, gone)) await test.remove(name)
      const last = `Bio/N${count - 1}.md`
      await test.vault.edit(last, `${SHARED}Ribosom\n`)
      await test.app.save()
      ok(`${gone} of ${count} archives deleted elsewhere a moment ago: waits`, (await page(test.id)).length === count && test.app.record(test.id).unsent && !test.app.record(test.id).paused, test.state())
      await offline(async () => { later(2); await test.app.look() })
      ok(`${gone} of ${count} archives deleted elsewhere: certain without the server`, !test.app.record(test.id).paused, test.state())
      await test.app.catchUp()
      ok(`${gone} of ${count} archives deleted elsewhere: goes on, and the deleted ones leave the page`, (await shown(test.id)).includes('Ribosom') && (await page(test.id)).length === count - gone && !test.app.record(test.id).paused, test.state())
      ok(`${gone} of ${count} archives deleted elsewhere: all of them are still remembered`, test.app.record(test.id).source.held.split(' ').length === count, test.state())
      later(20)
      await test.vault.edit(last, `${SHARED}Lysosom\n`)
      await test.app.save()
      ok(`${gone} of ${count} archives deleted elsewhere, written on: goes on`, (await shown(test.id)).includes('Lysosom'), test.state())
      later(70)
      await test.app.look()
      await test.add('Neu', `${SHARED}neue Notiz\n`)
      await test.app.save()
      ok(`${gone} of ${count} archives deleted elsewhere, a new note an hour later: not sent, the share says so`, !(await shown(test.id)).includes('neue Notiz') && test.app.record(test.id).paused === 'other', test.state())
      await test.app.renew(test.id)
      await test.vault.edit(last, `${SHARED}Vakuole\n`)
      await test.app.save()
      ok(`${gone} of ${count} archives deleted elsewhere, a yes to the new note: goes on as any other folder`, /neue Notiz[^]*Vakuole|Vakuole[^]*neue Notiz/u.test(await shown(test.id)) && !test.app.record(test.id).source.lost, test.state())
      Date.now = realNow
    }
  })

  await scene('folder tidied, then taken over', async () => {
    // The page is without the deleted notes now, so what is left on it must not prove a folder with something new.
    for (const kind of ['archives', 'files']) for (const steps of [[['A', 'B']], [['A'], ['B']], [['A', 'B'], ['C']]]) {
      const test = await folderOf(kind, ['A', 'B', 'C', 'D'])
      for (const names of steps) {
        for (const name of names) await test.remove(name)
        await test.app.catchUp()
        await test.app.save()
        later(2)
        await test.app.catchUp()
        await test.app.save()
      }
      if (steps.length < 2 || steps[0].length < 2) { await test.remove('C'); await test.app.save(); later(2); await test.app.catchUp(); await test.app.save() }
      const left = (await page(test.id)).length
      await test.add('Tagebuch', SECRET)
      await test.app.save()
      later(2)
      await test.app.catchUp()
      await test.app.save()
      ok(`folder of ${kind} taken over note by note (${steps.map((names) => names.join('+')).join(', then ')}), its page is down to one: the new note is not sent`, left === 1 && await stands(test), `${left} ${test.state()}`)
      await test.remove('Tagebuch')
      await test.app.catchUp()
      await test.app.save()
      ok(`folder of ${kind}, the strange note is gone again: goes on by itself`, !test.app.record(test.id).paused && (await page(test.id)).length === 1, test.state())
      Date.now = realNow
    }
  })

  await scene('folder tidied, other cases', async () => {
    // Loose files: what is on the page exactly like that.
    const files = await folderOf('files', ['A', 'Titel'], { text: (name) => (name === 'Titel' ? '# Titel\n' : `${SHARED}${name}\n`) })
    await files.remove('A')
    await settle(files, [3])
    ok('1 of 2 loose files deleted elsewhere, only a title is left: goes on', (await page(files.id)).length === 1 && !files.app.record(files.id).paused, files.state())
    later(100)
    await files.app.look()
    ok('and an hour later, unchanged, it still goes on', !files.app.record(files.id).paused && (await page(files.id)).length === 1, files.state())
    await files.vault.edit('Bio/Titel.md', `${SHARED}Ribosom\n`)
    await files.app.save()
    ok('the loose file that is left was edited: only its place speaks for it, so the share stands still', !(await shown(files.id)).includes('Ribosom') && files.app.record(files.id).paused === 'other', files.state())
    await files.app.renew(files.id)
    ok('after a yes it goes on', (await shown(files.id)).includes('Ribosom') && await files.goesOn('Lysosom'), files.state())
    Date.now = realNow
    const edited = await folderOf('files', ['A', 'B'])
    await edited.remove('A')
    await edited.vault.put(edited.file('B'), `${SHARED}anders\n`)
    await settle(edited)
    ok('1 of 2 loose files deleted elsewhere, the other one edited: nothing is sent, the share says so', !(await shown(edited.id)).includes('anders') && edited.app.record(edited.id).paused === 'other', edited.state())
    Date.now = realNow
    // One of four deleted elsewhere, two in the app: what the app did itself does not make the first one count again.
    for (const kind of ['archives', 'files']) for (const wait of [2, 0]) {
      const test = await folderOf(kind, ['A', 'B', 'C', 'D'])
      await test.remove('A')
      await test.app.look()
      if (wait) { later(wait); await test.app.catchUp() }
      for (const name of ['B', 'C']) await test.app.trash(`Bio/${name}.md`)
      await test.vault.edit('Bio/D.md', `${SHARED}Ribosom\n`)
      later(4)
      await test.app.catchUp()
      await test.app.save()
      ok(`folder of ${kind}, one deleted elsewhere (${wait ? 'a while' : 'a moment'} ago), two in the app: goes on`, (await shown(test.id)).includes('Ribosom') && (await page(test.id)).length === 1 && !test.app.record(test.id).paused, test.state())
      await test.remove('D')
      await test.add('Tagebuch', SECRET)
      await settle(test, [6, 100])
      ok(`folder of ${kind}, then the last one is replaced by another: nothing private is sent`, await stands(test), test.state())
      Date.now = realNow
    }
    // The deleted notes come back: the folder is itself again, and a new note goes out with it.
    const back = await folderOf('archives', ['A', 'B', 'C'])
    for (const name of ['A', 'B']) await fsp.rename(back.vault.abs(back.file(name)), back.vault.abs(`${name}.fanote`))
    await settle(back)
    ok('2 of 3 archives moved away elsewhere: the page speaks for nothing any more', (await page(back.id)).length === 1 && back.app.record(back.id).source.lost?.shrunk === true, back.state())
    for (const name of ['A', 'B']) await fsp.rename(back.vault.abs(`${name}.fanote`), back.vault.abs(back.file(name)))
    await back.add('Neu', `${SHARED}neue Notiz\n`)
    await settle(back)
    ok('they are back, with a new note: goes on, and the memory is renewed', (await page(back.id)).length === 4 && !back.app.record(back.id).source.lost && !back.app.record(back.id).paused, back.state())
    Date.now = realNow
    // Replaced one by one, each time with more than half of the page unchanged: still the shared folder (as on the tablet).
    const turned = await folderOf('files', ['A', 'B', 'C'])
    for (const [old, name] of [['C', 'N'], ['B', 'P']]) {
      await turned.remove(old)
      await turned.add(name)
      await settle(turned)
    }
    ok('C replaced by N, then B by P: goes on', (await shown(turned.id)).includes('Notiz P') && !turned.app.record(turned.id).paused, turned.state())
    Date.now = realNow
    // One shared note is moved into a new folder of the name.
    const moved = await folderOf('archives', ['A', 'B', 'C'])
    await fsp.rename(moved.vault.abs('Bio'), moved.vault.abs('Bio alt'))
    await moved.add('Tagebuch', SECRET)
    await fsp.rename(moved.vault.abs('Bio alt/C.fanote'), moved.vault.abs('Bio/C.fanote'))
    await settle(moved, [3, 100, 1440])
    ok('one of its notes in another folder of the name: nothing private is sent, also not later', await stands(moved), moved.state())
    Date.now = realNow
    // Another note with the date of the one that is left: it counts in this vault, also in a folder of it that lies elsewhere, not in another vault.
    for (const [where, year] of [['another vault', 2017], ['a linked folder', 2018], ['this vault', 2019]]) {
      const left = await folderOf('archives', ['A', 'B', 'C'], { year })
      const place = where === 'this vault' ? left.vault : new Vault()
      if (where === 'a linked folder') left.vault.links = { Fremd: [place.root] }
      await place.create('Kopie/C.fanote', `${SHARED}Notiz C\n`, new Date(Date.UTC(year, 2, 4, 8)).toISOString())
      await place.tree('Kopie')
      for (const name of ['A', 'B']) await left.remove(name)
      await left.vault.edit('Bio/C.md', `${SHARED}Ribosom\n`)
      await settle(left)
      const goes = (await shown(left.id)).includes('Ribosom') && !left.app.record(left.id).paused
      ok(`2 of 3 archives deleted elsewhere, a copy of the third in ${where}: ${where === 'another vault' ? 'goes on' : 'stands still'}`, where === 'another vault' ? goes : left.app.record(left.id).paused === 'other', left.state())
      Date.now = realNow
    }
    // One date says too little: the only note of another folder has the `created` of a remembered one, at another place.
    // Dates of their own: the app must not know another note with them (it would not count then anyway).
    for (const [count, year] of [[1, 2022], [2, 2023], [3, 2024], [5, 2025]]) {
      const dated = await folderOf('archives', ['A', 'B', 'C', 'D', 'E'].slice(0, count), { year })
      await fsp.rename(dated.vault.abs('Bio'), path.join(scratch, `away-${Math.random().toString(36).slice(2)}`))
      await dated.vault.create('Bio/Privat.fanote', SECRET, new Date(Date.UTC(year, 2, 2, 8)).toISOString())
      await settle(dated, [3, 100, 1440])
      ok(`folder of ${count} replaced by one private note with a remembered date: nothing private is sent`, await stands(dated), dated.state())
      Date.now = realNow
    }
    // The only note left, renamed on another device: its date says too little, and its title is another one, as for a link to one note.
    for (const [count, year] of [[1, 2020], [2, 2021]]) {
      const renamed = await folderOf('archives', ['A', 'B'].slice(0, count), { year })
      if (count === 2) await renamed.remove('B')
      await fsp.rename(renamed.vault.abs('Bio/A.fanote'), renamed.vault.abs('Bio/Neuer Name.fanote'))
      await settle(renamed)
      ok(`folder of ${count}, the only note left renamed elsewhere: stands still`, renamed.app.record(renamed.id).paused === 'other', renamed.state())
      await renamed.app.renew(renamed.id)
      ok(`folder of ${count}, the only note left renamed elsewhere: goes on after a yes`, await renamed.goesOn('Ribosom'), renamed.state())
      Date.now = realNow
    }
    // Where the certain archive would not be what is read.
    const beside = await folderOf('archives', ['A', 'B', 'C'])
    await beside.remove('A')
    await beside.remove('B')
    await beside.vault.put('Bio/C.md', SECRET)
    await settle(beside)
    ok('a loose file of the name lies beside the one that is left: nothing private is sent', isSafe(await shown(beside.id)), beside.state())
    Date.now = realNow
  })

  await scene('folder of pictures', async () => {
    const vault = new Vault()
    const app = new App(vault)
    for (const name of ['Bild.png', 'Bild 2.jpg']) await vault.put(`Bio/${name}`, name)
    const { held } = (await gate.chosenShareSource('Bio')).source
    ok('folder of pictures: their places are remembered', held.split(' ').length === 2, held)
    const known = { file: true, held }
    const judge = async () => (await gate.lookAtShareSource({ path: 'Bio', known, vaultId: vault.id })).go
    await vault.put('Bio/Notiz.md', SHARED)
    ok('folder of pictures, a note is added: goes on', await judge() === 'send')
    await fsp.rename(vault.abs('Bio'), vault.abs('Bio alt'))
    await vault.put('Bio/Tagebuch.md', SECRET)
    ok('another folder in its place is not certain', await judge() === 'ask')
    void app
  })

  await scene('the person says yes', async () => {
    const folder = await folderOf('archives', ['A', 'B', 'C'])
    await replaceFolder(folder)
    await settle(folder)
    ok('another folder of the name: stands still', await stands(folder))
    const seen = await folder.app.renew(folder.id, false)
    ok('the question names the folder and how many notes would go out', seen?.path === 'Bio' && seen.notes === 2 && isSafe(await shown(folder.id)) && folder.app.record(folder.id).paused === 'other', JSON.stringify(seen))
    await folder.app.renew(folder.id)
    ok('yes: the link shows what is there, and remembers it', !isSafe(await shown(folder.id)) && (await page(folder.id)).length === 2 && !folder.app.record(folder.id).paused && folder.app.record(folder.id).source.held.split(' ').length === 2, folder.state())
    await fsp.rename(folder.vault.abs('Bio'), folder.vault.abs('Bio 2'))
    await folder.add('Privat', 'GEHEIM zwei\n')
    await settle(folder)
    ok('and is guarded from then on', !(await shown(folder.id)).includes('GEHEIM zwei') && folder.app.record(folder.id).paused === 'other', folder.state())
    // Another copy of the list (a second window) does not take the yes back.
    const old = folder.app.shareRecent
    await folder.app.renew(folder.id)
    const renewed = folder.app.shareRecent
    for (const [which, loaded, local] of [['in the window', renewed, old], ['on the disk', old, renewed]]) {
      const merged = share.parseShareDirectory(share.combineLoadedShares(loaded, local)).shares.find((item) => item.id === folder.id)
      ok(`an older copy of the list ${which} does not take it back`, !merged.paused && merged.source.held === folder.app.record(folder.id).source.held, JSON.stringify(merged.source))
    }
    // Offline: the yes is worth nothing until the server takes it.
    await fsp.rename(folder.vault.abs('Bio'), folder.vault.abs('Bio 3'))
    await folder.add('Dritte', `${SHARED}dritte\n`)
    await settle(folder)
    const stood = folder.app.shareRecent
    await offline(() => folder.app.renew(folder.id))
    ok('yes without a connection: the link stands still as before', folder.app.answered === 'later' && folder.app.shareRecent === stood, folder.app.answered)
    await folder.app.catchUp()
    await folder.app.save()
    ok('nothing goes out by itself when it is back', !(await shown(folder.id)).includes('dritte') && folder.app.record(folder.id).paused === 'other', folder.state())
    await folder.app.renew(folder.id)
    ok('the same yes again: it is sent', folder.app.answered === 'ok' && (await shown(folder.id)).includes('dritte') && !folder.app.record(folder.id).unsent, folder.state())
    Date.now = realNow

    for (const way of ['another archive', 'a loose file']) {
      const vault = new Vault()
      const app = new App(vault)
      await vault.create('S/X.fanote', SHARED, NATIVE)
      const id = await app.shareLive('S/X.md')
      await app.look()
      await fsp.rm(vault.abs('S/X.fanote'))
      if (way === 'another archive') await vault.create('S/X.fanote', `${SHARED}neue Fassung\n`, '2026-04-01T08:00:00.000Z')
      else { await vault.create('S/X.fanote', SHARED, NATIVE); await vault.put('S/X.md', `${SHARED}neue Fassung\n`) }
      await app.look()
      ok(`one note, ${way} in its place: stands still`, app.record(id).paused === 'other' && !(await shown(id)).includes('neue Fassung'), app.record(id).paused)
      const offer = await app.renew(id)
      ok(`one note, ${way} in its place: yes, and it goes on`, offer?.notes === 1 && offer.path === 'S/X.md' && (await shown(id)).includes('neue Fassung') && !app.record(id).paused, JSON.stringify([offer, app.record(id)]))
      await vault.edit('S/X.md', `${SHARED}Ribosom\n`)
      await app.save()
      ok(`one note, ${way} in its place: later edits arrive`, (await shown(id)).includes('Ribosom'))
    }
    // The question names the note that is really sent, and only what it showed goes out.
    for (const held of ['an old name', 'the archive it remembers']) {
      const vault = new Vault()
      const app = new App(vault)
      const real = 'P/Plan (2).fanote'
      if (held === 'an old name') await vault.put('P/Plan.md', SHARED)
      else await vault.create('P/Plan.fanote', SHARED, NATIVE)
      const id = await app.shareLive('P/Plan.md')
      await app.look()
      if (held === 'an old name') {
        await fsp.rm(vault.abs('P/Plan.md'))
        await vault.create(real, '# Wochenplan\n\nMontag\n', '2026-04-02T08:00:00.000Z')
        await fsp.mkdir(vault.abs('.fanotes'), { recursive: true })
        await fsp.writeFile(vault.abs('.fanotes/fanote-aliases.json'), JSON.stringify({ v: 1, aliases: { 'P/Plan.md': real } }))
      } else {
        // The link follows its note to the numbered name, and there another one takes its place.
        const directory = JSON.parse(app.shareRecent)
        directory.shares[0].source = { archive: real, created: NATIVE }
        app.shareRecent = JSON.stringify(directory)
        await fsp.rm(vault.abs('P/Plan.fanote'))
        await vault.create('P/Plan.fanote', SECRET, '2026-04-03T08:00:00.000Z')
        await vault.create(real, '# Wochenplan\n\nMontag\n', '2026-04-02T08:00:00.000Z')
      }
      await app.look()
      await app.save()
      const stood = app.record(id).paused
      const offer = await app.renew(id)
      ok(`${held} gives a numbered note: the question names that one and its first line`, stood === 'other' && offer?.path === 'P/Plan (2).md' && offer.title === 'Wochenplan' && offer.notes === 1, JSON.stringify([stood, offer]))
      ok(`${held} gives a numbered note: that one is sent`, app.answered === 'ok' && (await shown(id)).includes('Montag') && isSafe(await shown(id)) && !app.record(id).paused, app.answered)
      await vault.edit('P/Plan (2).md', '# Wochenplan\n\nDienstag\n')
      await app.save()
      ok(`${held} gives a numbered note: later edits arrive`, (await shown(id)).includes('Dienstag'))
    }
    for (const kind of ['a loose file', 'an archive', 'a folder of loose files', 'a folder of archives']) {
      const archive = kind.includes('archive')
      const inFolder = kind.includes('folder')
      const vault = new Vault()
      const app = new App(vault)
      const file = (name) => `S/${name}.${archive ? 'fanote' : 'md'}`
      const put = (name, text, created) => (archive ? vault.create(file(name), text, created) : vault.put(file(name), text))
      await put('X', SHARED, NATIVE)
      const id = await app.shareLive(inFolder ? 'S' : 'S/X.md')
      await app.look()
      const standing = JSON.parse(app.shareRecent)
      Object.assign(standing.shares[0], { paused: 'other', source: { ...standing.shares[0].source, gone: true } })
      app.shareRecent = JSON.stringify(standing)
      await put('X', `${SHARED}gezeigt\n`, '2026-04-01T08:00:00.000Z')
      if (archive) await vault.mount.archiveChanged(vault.root, vault.abs(file('X')))
      const before = app.shareRecent
      await app.renew(id, true, async () => {
        await put('X', SECRET, '2026-04-01T08:00:00.000Z')
        if (archive) await vault.mount.archiveChanged(vault.root, vault.abs(file('X')))
      })
      ok(`${kind} is another one between the question and the yes: nothing is sent, the question comes again`, app.answered === 'changed' && isSafe(await shown(id)) && app.shareRecent === before, app.answered)
      await put('X', `${SHARED}gezeigt\n`, '2026-04-01T08:00:00.000Z')
      if (archive) await vault.mount.archiveChanged(vault.root, vault.abs(file('X')))
      await app.renew(id)
      ok(`${kind}, unchanged since the question: it is sent`, app.answered === 'ok' && (await shown(id)).includes('gezeigt') && !app.record(id).paused, app.answered)
    }
    // Never for another vault, a link that has ended, or a place where nothing is.
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('S/X.md', SHARED)
    const id = await app.shareLive('S/X.md')
    const other = new Vault()
    await other.put('S/X.md', SECRET)
    current = other
    ok('another vault is open: no offer', await app.renew(id) === null && isSafe(await shown(id)))
    current = vault
    ok('its own vault: an offer', (await app.renew(id, false))?.notes === 1)
    await fsp.rm(vault.abs('S/X.md'))
    ok('nothing is there: no offer', await app.renew(id) === null)
    await vault.put('S/X.md/Notiz.md', SECRET)
    ok('a folder where the note was: no offer', await app.renew(id) === null)
  })

  await scene('big folder', async () => {
    const vault = new Vault()
    const app = new App(vault)
    for (let index = 0; index < 2_000; index += 50) await Promise.all(Array.from({ length: 50 }, (_, offset) => vault.create(`Bio/${(index + offset) % 7}/Eine Notiz mit einem Namen ${index + offset}.fanote`, `${SHARED}${index + offset}\n`, new Date(Date.UTC(2020, 0, 1, 0, 0, index + offset)).toISOString())))
    const source = await gate.chosenShareSource('Bio')
    const { held } = source.source
    ok('2,000 notes: what the share stores stays small', held.length < 2_000 && held.split(' ').length === 64, held.length)
    ok('2,000 notes: no name in it', !/Notiz|Bio/u.test(held))
    const timed = async (work) => { const times = []; for (let turn = 0; turn < 7; turn += 1) { const start = performance.now(); await work(); times.push(performance.now() - start) } return times.sort((a, b) => a - b)[3] }
    const loose = new Vault()
    for (let index = 0; index < 2_000; index += 50) await Promise.all(Array.from({ length: 50 }, (_, offset) => loose.put(`Bio/${(index + offset) % 7}/Notiz ${index + offset}.md`, SHARED)))
    current = loose
    const looseSource = (await gate.chosenShareSource('Bio')).source
    const looseLook = await timed(() => gate.lookAtShareSource({ path: 'Bio', known: looseSource, vaultId: loose.id }))
    current = vault
    const { peekFanote } = store
    let opened = 0
    store.peekFanote = (...args) => { opened += 1; return peekFanote(...args) }
    await gate.lookAtShareSource({ path: 'Bio', known: source.source, vaultId: vault.id })
    store.peekFanote = peekFanote
    const look = await timed(() => gate.lookAtShareSource({ path: 'Bio', known: source.source, vaultId: vault.id }))
    const list = await timed(async () => { for (let index = 0; index < 7; index += 1) await fsp.readdir(vault.abs(`Bio/${index}`), { withFileTypes: true }) })
    // The slowest look: none of the notes is where it was, so all are looked at.
    await fsp.rename(vault.abs('Bio/0'), vault.abs('Bio/sieben'))
    const moved = await gate.lookAtShareSource({ path: 'Bio', known: source.source, vaultId: vault.id })
    for (let index = 1; index < 7; index += 1) await fsp.rename(vault.abs(`Bio/${index}`), vault.abs(`Bio/neu ${index}`))
    const start = performance.now()
    await gate.lookAtShareSource({ path: 'Bio', known: source.source, vaultId: vault.id })
    const first = performance.now() - start
    const search = await timed(() => gate.lookAtShareSource({ path: 'Bio', known: source.source, vaultId: vault.id }))
    const found = await gate.lookAtShareSource({ path: 'Bio', known: source.source, vaultId: vault.id })
    ok('2,000 notes: a folder in it renamed elsewhere, all folders renamed elsewhere: still the shared one', moved.go !== 'ask' && found.go === 'send', `${moved.go} ${found.go}`)
    console.log(`info - 2,000 notes: ${held.length} characters stored; a look ${look.toFixed(1)} ms (listing alone ${list.toFixed(1)} ms), of loose files ${looseLook.toFixed(1)} ms; a look that has to search all: first ${first.toFixed(1)} ms, then ${search.toFixed(1)} ms`)
    // Not by the clock: a busy computer is no fault of the look.
    ok('2,000 notes: a look opens 64 of them at most', opened > 0 && opened <= 64, opened)
  })

  await scene('list of old names arrives', async () => {
    // From the tablet, while the note is being edited here. Its archive comes later, or never.
    const arrive = async (vault) => { await fsp.mkdir(vault.abs('.fanotes'), { recursive: true }); await fsp.writeFile(vault.abs('.fanotes/fanote-aliases.json'), JSON.stringify({ v: 1, aliases: { 'S/X.md': 'S/X.fanote' } })) }
    for (const when of ['before the edit', 'after the edit', 'while offline', 'while offline, two looks']) {
      const vault = new Vault()
      const app = new App(vault)
      await vault.put('S/X.md', SHARED)
      const id = await app.shareLive('S/X.md')
      await app.look()
      if (when === 'before the edit') await arrive(vault)
      if (when.startsWith('while offline')) await offline(async () => { await vault.edit('S/X.md', `${SHARED}Entwurf\n`); await app.save(); await arrive(vault); if (when.endsWith('looks')) { await app.look(); await app.look() } })
      await vault.edit('S/X.md', `${SHARED}Ribosom\n`)
      if (when === 'after the edit') await arrive(vault)
      await app.catchUp()
      await app.save()
      ok(`old names arrive ${when}: the link goes on`, (await shown(id)).includes('Ribosom') && !app.record(id).paused, JSON.stringify([app.record(id).paused, app.record(id).source]))
      // The archive with the name is still no proof, and neither is a new note in the place of the file.
      await fsp.rm(vault.abs('S/X.md'))
      await vault.put('S/neu.md', SECRET)
      await fsp.writeFile(vault.abs('.fanotes/fanote-aliases.json'), JSON.stringify({ v: 1, aliases: { 'S/X.md': 'S/Y.fanote' } }))
      await fsp.rename(vault.abs('S/neu.md'), vault.abs('S/X.md'))
      await app.save()
      ok(`old names arrive ${when}: a new file with the old name is not sent`, isSafe(await shown(id)) && app.record(id).paused === 'other', app.record(id).paused)
    }
  })

  await scene('odd answers', async () => {
    const odd = {
      'a single 404': async () => ({ status: 404, body: '{"error":"x"}' }),
      'a single 410': async () => ({ status: 410, body: '{}' }),
      'a page without notes': async (request, exchange) => { const answer = await exchange(request); return { status: 200, body: JSON.stringify({ ...JSON.parse(answer.body), notes: [] }) } },
      'the page of another share': async (request, exchange) => { const answer = await exchange(request); const body = JSON.parse(answer.body); return { status: 200, body: JSON.stringify({ ...body, id: 'f'.repeat(32), notes: body.notes.map((note) => ({ ...note, content: 'fremd\n' })) }) } },
    }
    for (const [name, answer] of Object.entries(odd)) {
      const vault = new Vault()
      const app = new App(vault)
      await vault.put('S/X.md', SHARED)
      const id = await app.shareLive('S/X.md')
      app.forget(id)
      await vault.convert()
      const { exchange } = port
      port.exchange = async (request) => (request.method === 'GET' ? answer(request, exchange) : exchange(request))
      try { await app.look() } finally { port.exchange = exchange }
      ok(`${name}: could not be checked yet`, app.record(id).paused === 'unchecked' && Boolean(app.record(id).source?.maybe), JSON.stringify(app.record(id).source))
      await vault.edit('S/X.md', `${SHARED}Ribosom\n`)
      later(120)
      await app.catchUp()
      await app.save()
      Date.now = realNow
      ok(`${name}: goes on with the next real answer`, (await shown(id)).includes('Ribosom') && !app.record(id).paused, app.record(id).paused)
    }
    // Really ended on the server.
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('S/X.md', SHARED)
    const id = await app.shareLive('S/X.md')
    const { ownerKey } = app.record(id)
    app.forget(id)
    await vault.convert()
    await port.exchange(share.buildShareRevoke(id, origin, ownerKey))
    let puts = 0
    const { exchange } = port
    port.exchange = async (request) => { if (request.method === 'PUT') puts += 1; return exchange(request) }
    for (const minutes of [1, 5, 15, 60]) { await app.catchUp(); later(minutes) }
    port.exchange = exchange
    Date.now = realNow
    ok('a share that ended on the server: nothing is sent, and it does not wait for an answer for ever', puts === 0 && app.record(id).paused === 'other' && !(await page(id).catch(() => [])).length, `${puts} ${app.record(id).paused}`)
  })

  /** Every file call of a look takes `ms`, as on a network drive: `calls` and the most of them at once. */
  const slowDrive = async (ms, work) => {
    const state = { calls: 0, opened: 0, most: 0 }
    let running = 0
    const own = {}
    for (const key of ['lstat', 'open', 'readdir', 'realpath']) {
      own[key] = fsp[key]
      fsp[key] = async (...args) => {
        // Only the open vault and its linked folders: the vaults of the scenes before still look after their notes.
        if (![current.root, ...Object.values(current.links).flat()].some((root) => String(args[0]).startsWith(root))) return own[key].apply(fsp, args)
        state.calls += 1
        if (key === 'open') state.opened += 1
        running += 1
        state.most = Math.max(state.most, running)
        try { await sleep(ms); return await own[key].apply(fsp, args) } finally { running -= 1 }
      }
    }
    try { state.result = await work() } finally { Object.assign(fsp, own) }
    return state
  }

  await scene('several in one go, slow drive', async () => {
    const names = Array.from({ length: 64 }, (_, index) => `N${index}`)
    const test = await folderOf('archives', names)
    const look = await slowDrive(10, () => window.fanotes.shareSource('Bio'))
    ok('a look into a folder of 64 archives reads a few at once, not all', look.result.held.split(' ').length === 64 && look.most > 2 && look.most <= 12, `${look.most} ${look.calls}`)
    // What the looks before the file calls cost.
    const gone = names.slice(0, 20)
    const change = test.app.begin()
    const { before } = change
    let waited = 0
    let [calls, opened] = [0, 0]
    const slow = async (work) => { const at = performance.now(); const drive = await slowDrive(20, work); waited += performance.now() - at; calls += drive.calls; opened += drive.opened; return drive.result }
    change.before = (...args) => slow(() => before(...args))
    change.ahead(gone.map((name) => ({ file: `Bio/${name}.fanote` })))
    for (const name of gone) await test.app.trash(`Bio/${name}.md`, change)
    ok('20 of 64 deleted in one go on a slow drive: the looks take less than 2 s for all of them', waited < 2_200, `${Math.round(waited)} ms`)
    ok('and what has been read is not read again', opened <= gone.length && calls <= gone.length * 4, `${opened} ${calls}`)
    ok('and the share knows about every one of them', test.app.record(test.id).source.held.split(' ').length === 44, test.state())
    await test.vault.edit('Bio/N63.md', `${SHARED}Ribosom\n`)
    await test.app.catchUp()
    await test.app.save()
    ok('and goes on at once', (await shown(test.id)).includes('Ribosom') && (await page(test.id)).length === 44 && !test.app.record(test.id).paused, test.state())

    // No answer at all: the 2 seconds are for all of them.
    const silent = await folderOf('archives', names.slice(0, 12))
    const { shareSource: lookUp } = window.fanotes
    window.fanotes.shareSource = (logical, archive, held, files) => (files ? new Promise(() => undefined) : lookUp(logical, archive, held))
    const held = silent.app.record(silent.id).source.held
    const at = performance.now()
    const all = silent.app.begin()
    try { for (const name of names.slice(0, 6)) await silent.app.rename(`Bio/${name}.md`, `Bio/Neu ${name}.md`, all) } finally { window.fanotes.shareSource = lookUp }
    const took = performance.now() - at
    ok('6 renamed in one go, no answer: they wait 2 s in all, the share remembers what it did', took < 4_000 && silent.app.record(silent.id).source.held === held, `${Math.round(took)} ms`)
  })

  await scene('several in one go, something else changes', async () => {
    // The sync puts another folder there while the app deletes the notes one after the other.
    for (const way of ['deleted', 'renamed']) {
      const names = ['A', 'B', 'C', 'D']
      const test = await folderOf('archives', names)
      const change = test.app.begin()
      change.ahead(names.map((name) => ({ file: `Bio/${name}.fanote` })))
      for (const name of names) {
        if (name === 'B') {
          await fsp.rename(test.vault.abs('Bio'), test.vault.abs('Weg'))
          for (const other of ['B', 'C', 'D', 'Q']) await test.add(other, SECRET)
        }
        await (way === 'deleted' ? test.app.trash(`Bio/${name}.md`, change) : test.app.rename(`Bio/${name}.md`, `Bio/Neu ${name}.md`, change))
      }
      const seen = []
      for (const minutes of [0, 3, 100]) { later(minutes); await test.app.catchUp(); await test.app.save(); seen.push(isSafe(await shown(test.id))) }
      ok(`4 ${way} in one go, another folder comes in between: nothing private is sent, the share says so`, seen.every(Boolean) && test.app.record(test.id).paused === 'other', `${seen} ${test.state()}`)
      Date.now = realNow
    }
  })

  await scene('several in one go, another vault is opened', async () => {
    // It is a copy: every name is there too.
    for (const way of ['deleted', 'renamed']) for (const when of ['between two of them', 'during the look']) {
      const names = ['A', 'B', 'C']
      const test = await folderOf('archives', names)
      const copy = new Vault()
      await fsp.cp(test.vault.root, copy.root, { recursive: true, preserveTimestamps: true })
      const open = () => { current = copy; test.app.session += 1 }
      const change = test.app.begin()
      change.ahead(names.map((name) => ({ file: `Bio/${name}.fanote` })))
      const { shareSource: lookUp } = window.fanotes
      let looks = 0
      window.fanotes.shareSource = async (logical, archive, held, files) => {
        const answer = await lookUp(logical, archive, held, files)
        if (files && (looks += 1) === 3 && when.startsWith('during')) open()
        return answer
      }
      const done = []
      try {
        for (const name of names) {
          if (name === 'B' && when.startsWith('between')) open()
          done.push(Boolean(await (way === 'deleted' ? test.app.trash(`Bio/${name}.md`, change) : test.app.rename(`Bio/${name}.md`, `Bio/Neu ${name}.md`, change))))
        }
      } finally { window.fanotes.shareSource = lookUp }
      ok(`3 ${way} in one go, a copy of the vault is opened ${when}: nothing is touched in it`, (await copy.names('Bio')).join() === 'A.fanote,B.fanote,C.fanote' && done.join() === 'true,false,false', `${await copy.names('Bio')} ${done}`)
      ok('and nothing more can begin in it', !change.here() && !await change.sameVault())
    }
    // The desktop has the other vault open already, the window does not know yet.
    const early = await folderOf('archives', ['A'])
    const change = early.app.begin()
    ok('the vault the change began in is known', await change.sameVault())
    const { vaultId } = await change.before('Bio/A.fanote', [])
    ok('the file call names it', vaultId === early.vault.id, vaultId)
    current = new Vault()
    ok('the desktop is ahead of the window: noticed when asked', change.here() && !await change.sameVault())
    // The app itself: each of its file calls comes right after the look and names the vault, and the desktop refuses another one.
    const [window_, desktop] = await Promise.all(['src/App.tsx', 'electron/main.cjs'].map((file) => fsp.readFile(path.join(appRoot, file), 'utf8')))
    for (const [call, args] of [['renameEntry', 'path, nextName'], ['moveEntry', 'path, destFolder'], ['trashEntry', 'path']]) {
      const [, between] = new RegExp(`const ready = await change\\.before\\(syncPath, inside\\)\\n\\s+if \\(!ready\\)((?:(?!change\\.before)[^])*?)window\\.fanotes\\.${call}\\(${args}, ready\\.vaultId(?:, told\\?\\.restoreName)?\\)`, 'u').exec(window_) ?? []
      ok(`the app, ${call}: nothing is waited for between the look and the file call`, between !== undefined && !/\bawait\b(?! $)/u.test(between), between)
      const handler = desktop.slice(desktop.indexOf(`handle(IPC.${call},`)).slice(0, 700)
      // `goneFiles.during` only collects the files that go along (electron/gone-files.cjs); nothing but it may stand before the handler.
      const start = /^handle\(IPC\.\w+, \(_event, [\w, ]+, vaultId(?:, restoreName)?\) => goneFiles\.during\(relativePath, async \(\) => \{/u
      ok(`the desktop, ${call}: another vault is refused before anything is changed`, start.test(handler) && handler.indexOf('assertSameVault(initial.root, vaultId)') > 0 && handler.indexOf('assertSameVault') < handler.indexOf('beginFileMutationBarrier'))
    }
  })

  await scene('written back by the app, then changed in it', async () => {
    const written = async (test, name, text) => {
      const created = '2026-03-02T08:00:00.000Z'
      const { bytes } = await store.core.writeFanote({ kind: 'markdown', title: name, created, modified: created, generator: store.generatorFor('test'), entries: new Map([['note.md', utf8(text)], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE }, unknownKeys: { writtenBack: '0123456789abcdef' } })
      await fsp.writeFile(test.vault.abs(`Bio/${name}.fanote`), bytes)
    }
    const passes3 = async (test) => { const seen = []; for (const minutes of [0, 3, 70]) { later(minutes); await test.app.catchUp(); await test.app.save(); seen.push(`${isSafe(await shown(test.id)) ? 'safe' : 'SECRET'}`) } return seen.join() }

    const own = await folderOf('archives', ['A'])
    await written(own, 'A', `${SHARED}Notiz A\n`)
    await own.app.rename('Bio/A.md', 'Bio/Neu A.md')
    await passes3(own)
    await own.vault.edit('Bio/Neu A.md', `${SHARED}Ribosom\n`)
    await own.app.catchUp()
    await own.app.save()
    ok('the only note, written back and then renamed: the share goes on', (await shown(own.id)).includes('Ribosom') && (await page(own.id)).length === 1 && !own.app.record(own.id).paused, own.state())
    Date.now = realNow

    for (const way of ['renamed', 'renamed, then deleted', 'deleted', 'moved out']) {
      const other = await folderOf('archives', ['A'])
      await fsp.rename(other.vault.abs('Bio'), other.vault.abs('Weg'))
      await other.add('Q', SECRET)
      await written(other, 'A', `${SHARED}Notiz A\n`)
      const before = other.app.record(other.id).source.held
      if (way === 'moved out') await other.app.rename('Bio/A.md', 'Neu A.md')
      if (way.startsWith('renamed')) await other.app.rename('Bio/A.md', 'Bio/Neu A.md')
      if (way.endsWith('deleted')) await other.app.trash(way === 'deleted' ? 'Bio/A.md' : 'Bio/Neu A.md')
      const { held } = other.app.record(other.id).source
      const seen = await passes3(other)
      ok(`another folder, the note written back into it is ${way}: nothing private is sent, the share says so`, seen === 'safe,safe,safe' && other.app.record(other.id).paused === 'other', `${seen} ${other.state()}`)
      ok(`another folder, the note written back into it is ${way}: the share still remembers its note`, held.split(' ').length === 1 && held.split('.')[1] === before.split('.')[1] && (way.startsWith('renamed') || held === before), `${before} ${held}`)
      Date.now = realNow
    }
  })

  await scene('waiting renames', async () => {
    if (!moves) { ok('waiting renames are remembered', false); return }
    const vault = new Vault()
    const windowOf = (number) => vite.ssrLoadModule(`/src/lib/sync/shareMoves.ts?w=${number}`)
    const waiting = () => JSON.parse(storage.get('fanotes.pendingShareMoves') ?? '[]').map((move) => move.path)
    const [one, two] = [await windowOf(1), await windowOf(2)]
    for (const window of [one, two]) window.applyShareMoves({ shares: [] })
    one.queueShareMove({ shares: [] }, { path: 'S/A.md', file: 'S/A.md', to: 'S/B.md', vaultId: vault.id })
    const second = two.queueShareMove({ shares: [] }, { path: 'S/C.md', file: 'S/C.md', to: 'S/D.md', vaultId: vault.id })
    ok('two windows: both renames wait', waiting().join() === 'S/A.md,S/C.md', waiting().join())
    ok('two windows: an undo takes back only its own', two.unqueueShareMove(second) && waiting().join() === 'S/A.md', waiting().join())
    storage.delete('fanotes.pendingShareMoves')
    // The list was saved, the app ended before the queue was cleared. A to B, then C to A.
    const record = (name, rootPath) => ({ id: createHash('md5').update(name).digest('hex'), link: 'x', title: name, rootPath, mode: 'live', kind: 'note', createdAt: '2026-01-01T00:00:00.000Z', stopped: false, vaultId: vault.id, source: { file: true } })
    const three = await windowOf(3)
    three.queueShareMove({ shares: [] }, { path: 'S/A.md', file: 'S/A.md', to: 'S/B.md', vaultId: vault.id })
    three.queueShareMove({ shares: [] }, { path: 'S/C.md', file: 'S/C.md', to: 'S/A.md', vaultId: vault.id })
    three.queueShareMove({ shares: [] }, { path: 'S/E.md', file: 'S/E.md', vaultId: vault.id })
    const once = three.applyShareMoves({ shares: [record('one', 'S/A.md'), record('two', 'S/C.md'), record('three', 'S/E.md')] })
    const stored = share.parseShareDirectory(share.serializeShareDirectory(once.directory))
    ok('applied once', stored.shares.map((item) => item.rootPath).join() === 'S/B.md,S/A.md,S/E.md' && stored.shares[2].source.gone === true, JSON.stringify(stored.shares))
    // Afterwards another note was shared as E and one is moved to C; the old changes are still in the queue.
    const again = (await windowOf(4)).applyShareMoves(stored)
    ok('applied again after the app was ended: nothing moves twice', JSON.stringify(again.directory) === JSON.stringify(stored), JSON.stringify(again.directory.shares.map((item) => item.rootPath)))
    ok('and they can be forgotten', again.ids.length === 3 && (moves.forgetShareMoves(again.ids), !waiting().length), again.ids.length)
    storage.delete('fanotes.pendingShareMoves')
  })

  await scene('web app', async () => {
    // No lookup there; the vault is read once for all shares.
    if (!shareSource) return
    const vault = new Vault()
    const app = new App(vault)
    await vault.put('S/Ink.md', `# Ink\n${MARKER}`)
    await vault.draw('S/Ink.md', strokesOf(5))
    await vault.put('S/Text.md', '# Text\n')
    const { shareSource: lookup, sync } = window.fanotes
    delete window.fanotes.shareSource
    window.fanotes.sync = undefined
    try {
      const [ink, text] = [await app.shareLive('S/Ink.md'), await app.shareLive('S/Text.md')]
      await fsp.rm(vault.abs('S/Ink.famd'))
      await vault.put('S/Text.md', '# Text\nneu\n')
      await vault.put('S/Ink.md', `# Ink\nneu\n${MARKER}`)
      await app.save()
      ok('web: a note whose handwriting is gone is not sent and says so', (await inkOf(ink)).length === 5 && !(await shown(ink)).includes('neu') && app.record(ink).paused === 'unreadable', `${(await inkOf(ink)).length} ${app.record(ink).paused}`)
      ok('web: the other links go on', (await shown(text)).includes('neu') && !app.record(text).paused, await shown(text))
      await vault.draw('S/Ink.md', strokesOf(6))
      await app.save()
      ok('web: it is back, the link goes on', (await inkOf(ink)).length === 6 && !app.record(ink).paused, `${(await inkOf(ink)).length} ${app.record(ink).paused}`)
    } finally { Object.assign(window.fanotes, { shareSource: lookup, sync }) }
  })

  // ── Shares with a person and shared live notes ────────────────────────────────────────────────────────────────────
  const until = async (check, ms = 8_000) => {
    const end = Date.now() + ms
    for (;;) {
      if (await check()) return true
      if (Date.now() > end) return false
      await sleep(40)
    }
  }
  /** A device signed in to its own account; its files are a real vault folder. */
  const person = async (username) => {
    const vault = new Vault()
    const state = new Map()
    // (A folder that may not be opened is passed over here: the app's own scan ends at it, and the sync waits. This is about the gate.)
    const files = async (dir = '') => (await Promise.all((await fsp.readdir(dir ? vault.abs(dir) : vault.root, { withFileTypes: true }).catch((error) => { if (!vault.locked || error?.code !== 'EACCES') throw error; return [] })).filter((item) => !item.name.startsWith('.')).map(async (item) => {
      const relative = dir ? `${dir}/${item.name}` : item.name
      if (item.isDirectory()) return files(relative)
      const info = await fsp.stat(vault.abs(relative))
      return [{ path: relative, size: info.size, mtimeMs: info.mtimeMs }]
    }))).flat()
    // The app's own scan follows the links (sync.cjs).
    const desktop = createSyncHost({ vaultRoot: async () => vault.root, userDataDirectory: path.join(scratch, `sync-${username}`), safeStorage: { isEncryptionAvailable: () => false }, folderLocations: () => vault.links })
    const hashOf = (relative) => fsp.readFile(vault.abs(relative)).then((bytes) => createHash('sha256').update(bytes).digest('hex'), () => null)
    const host = {
      vaultId: async () => vault.id,
      scan: async () => (Object.keys(vault.links).length && !vault.locked ? (await desktop.scan()).filter((file) => !file.path.startsWith('.')) : files()),
      unavailable: async () => (Object.keys(vault.links).length ? desktop.unavailable() : []),
      read: async (relative) => { await vault.reading?.(relative); return new Uint8Array(await fsp.readFile(vault.abs(relative))) },
      write: async (relative, bytes, mtimeMs, _vaultId, expect) => {
        if (expect && await hashOf(relative) !== expect.sha256) throw new Error(`SYNC_STALE: ${relative}`)
        await fsp.mkdir(path.dirname(vault.abs(relative)), { recursive: true })
        await fsp.writeFile(vault.abs(relative), bytes)
        await fsp.utimes(vault.abs(relative), new Date(mtimeMs), new Date(mtimeMs))
        return { path: relative, size: bytes.length, mtimeMs: (await fsp.stat(vault.abs(relative))).mtimeMs }
      },
      remove: async (relative, _vaultId, expect) => {
        if (expect && await hashOf(relative) !== expect.sha256) throw new Error(`SYNC_STALE: ${relative}`)
        await fsp.rm(vault.abs(relative))
      },
      readState: async (id) => state.get(id) ?? null,
      writeState: async (id, json) => { if (json === null) state.delete(id); else state.set(id, json) },
      readSecrets: async (slot = 'account') => state.get(`secret-${slot}`) ?? null,
      writeSecrets: async (json, slot = 'account') => { if (json === null) state.delete(`secret-${slot}`); else state.set(`secret-${slot}`, json) },
      secretsProtected: true,
      // The mark of the vault folder (sync.cjs); another one: another folder lies at its path.
      vaultMark: async () => device.mark,
    }
    const engine = new SyncEngine(new SyncApi(origin))
    engine.attach(host, { platform: 'linux', deviceName: () => username, automatic: () => false, vaultSync: () => false, setVaultSync: () => undefined, onApplied: () => undefined })
    const device = { vault, state, engine, tree: [], shares: null, mark: 'folder' }
    device.start = async () => {
      device.shares = new UserShareManager(engine, new SyncApi(origin))
      device.shares.attach(host, { archiveOf: (logical) => archiveOf(device.tree, logical) })
      device.shares.start()
      await until(() => device.shares.getState().ready && device.shares.getState().live)
    }
    await engine.start()
    await engine.createAccount({ username })
    await device.start()
    return device
  }
  const lookAround = (device, file) => gate.lookIntoFolders(device.shares.sharedFolders(), [{ file }], device.vault.id)
  let people = 0
  /** Anna shares with Ben; `current` (what the window sees) is Anna's vault. */
  const pair = async () => {
    people += 1
    const [anna, ben] = [await person(`anna${people}`), await person(`ben${people}`)]
    current = anna.vault
    const sync = async (id) => { anna.tree = await anna.vault.tree(); await anna.shares.recheck?.(); await anna.shares.syncShare(id); await ben.shares.syncShare(id) }
    const give = async (relative, archivePath) => {
      anna.tree = await anna.vault.tree()
      const id = await anna.shares.share({ path: relative, kind: relative.includes('.') ? 'note' : 'folder', username: `ben${people}`, permission: 'edit', ...(archivePath ? { archivePath } : {}) })
      await until(() => ben.shares.getState().pending.some((item) => item.id === id))
      await ben.shares.respond(id, true)
      await sync(id)
      return id
    }
    /** All text Ben has from Anna. */
    const got = async (id) => {
      const root = ben.shares.getState().shares.find((item) => item.id === id)?.localRoot
      const names = await fsp.readdir(ben.vault.abs(root)).catch(() => [])
      return (await Promise.all(names.map(async (name) => (name.endsWith('.fanote')
        ? new TextDecoder().decode(await (await store.readFanoteFile(ben.vault.abs(`${root}/${name}`))).archive.read('note.md'))
        : fsp.readFile(ben.vault.abs(`${root}/${name}`), 'utf8'))))).join('\n---\n')
    }
    const problem = (id) => anna.shares.getState().shares.find((item) => item.id === id)?.problem ?? ''
    ben.name = `ben${people}`
    return { anna, ben, sync, give, got, problem, end: () => { anna.shares.dispose(); ben.shares.dispose() } }
  }

  // A dialog that stays open while the note changes: "Teilen → Mit einem Benutzer" (ShareWithUserDialog.tsx) and the link form in the
  // settings (SettingsModal.tsx). Every click looks the note up again and shares the same one, or says that it changed.
  const CHANGED = 'Die Notiz hat sich gerade geändert. Bitte erneut teilen.'
  const openDialog = async (vault, notePath) => {
    const tree = () => window.fanotes.getTree()
    const archive = archiveOf(await tree(), notePath) ?? undefined
    const pick = gate.pickShare ? await gate.pickShare(notePath, archive, tree) : null
    const find = async () => {
      const now = pick && await gate.findPickedShare(pick, tree)
      if (!now) throw new Error(CHANGED)
      return now
    }
    // (On a checkout from before: what the two forms did.)
    return {
      person: () => (gate.pickShare ? find() : { path: notePath, archive }),
      link: async () => (gate.pickShare ? find() : { path: notePath, chosen: await share.chooseShareSource(notePath, await tree()) }),
    }
  }
  const importAll = (vault) => createImporter({ appVersion: 'test', deviceName: 'Test', now: () => T0 + 2 * 86_400_000, settleMs: 0 }).run(vault.root, { exclude: [] })
  const move = async (vault, from, to) => { await fsp.mkdir(path.dirname(vault.abs(to)), { recursive: true }); await fsp.rename(vault.abs(from), vault.abs(to)) }
  const LATER = '2026-03-05T08:00:00.000Z'
  /** `before`: what is there when the dialog opens, `then`: what happens while it is open. `dir`: a folder of its own for each. */
  const whileOpen = {
    'converted': { then: (vault) => vault.convert() },
    'imported': { then: importAll },
    'converted, another note has the usual name': { before: (vault, dir) => vault.create(`${dir}/Plan.fanote`, SECRET, NATIVE), then: (vault) => vault.convert() },
    'saved by the app, then converted': { then: async (vault, dir) => { await vault.edit(`${dir}/Plan.md`, `${SHARED}Ribosom\n`); const old = new Date(T0 - 86_400_000); await fsp.utimes(vault.abs(`${dir}/Plan.md`), old, old); await vault.convert() } },
    'renamed': { then: (vault, dir) => move(vault, `${dir}/Plan.md`, `${dir}/Mein Plan.md`) },
    'moved, and another note has the name': { then: async (vault, dir) => { await move(vault, `${dir}/Plan.md`, `${dir}/Tief/Plan.md`); await vault.put(`${dir}/Plan.md`, SECRET) } },
    'renamed and converted': { then: async (vault, dir) => { await move(vault, `${dir}/Plan.md`, `${dir}/Mein Plan.md`); await vault.convert() } },
    'an archive, renamed': { archive: true, then: (vault, dir) => move(vault, `${dir}/Plan.fanote`, `${dir}/Mein Plan.fanote`) },
    'an archive, moved, and another note has the name': { archive: true, then: async (vault, dir) => { await move(vault, `${dir}/Plan.fanote`, `${dir}/Tief/Plan.fanote`); await vault.create(`${dir}/Plan.fanote`, SECRET, LATER) } },
    'an archive, edited': { archive: true, then: (vault, dir) => vault.edit(`${dir}/Plan.md`, `${SHARED}Ribosom\n`) },
    'deleted, and another note has the name': { message: true, then: async (vault, dir) => { await fsp.rm(vault.abs(`${dir}/Plan.md`)); await vault.put(`${dir}/Plan.md`, SECRET) } },
    'deleted, and another note has the name and is converted': { message: true, then: async (vault, dir) => { await fsp.rm(vault.abs(`${dir}/Plan.md`)); await vault.put(`${dir}/Plan.md`, SECRET); await vault.convert() } },
    'converted, and another archive has its name': { message: true, then: async (vault, dir) => { await vault.convert(); await fsp.rm(vault.abs(`${dir}/Plan.fanote`)); await vault.create(`${dir}/Plan.fanote`, SECRET, LATER) } },
    'an archive, deleted, and another one has the name': { archive: true, message: true, then: async (vault, dir) => { await fsp.rm(vault.abs(`${dir}/Plan.fanote`)); await vault.create(`${dir}/Plan.fanote`, SECRET, LATER) } },
    'an archive, deleted, and one from the same moment lies elsewhere': { archive: true, message: true, then: async (vault, dir) => { await fsp.rm(vault.abs(`${dir}/Plan.fanote`)); await vault.create(`${dir}/Tagebuch.fanote`, SECRET, NATIVE) } },
    'an archive, moved, and there are two of it': { archive: true, message: true, then: async (vault, dir) => { await move(vault, `${dir}/Plan.fanote`, `${dir}/Tief/Plan.fanote`); await fsp.copyFile(vault.abs(`${dir}/Tief/Plan.fanote`), vault.abs(`${dir}/Kopie.fanote`)) } },
    'deleted': { message: true, then: (vault, dir) => fsp.rm(vault.abs(`${dir}/Plan.md`)) },
  }
  for (const [way, chosen] of [['person', 0], ['person', 1], ['link', 0], ['link', 1]]) await scene(`dialog open, ${way} ${chosen + 1}`, async () => {
    for (const [what, { before, then, archive, message }] of Object.entries(whileOpen).filter((_, index) => index % 2 === chosen)) {
      const label = `dialog open, ${way}, ${what}`
      const two = way === 'person' ? await pair() : null
      const vault = two?.anna.vault ?? new Vault()
      const app = new App(vault)
      const dir = 'S'
      if (archive) await vault.create(`${dir}/Plan.fanote`, SHARED, NATIVE)
      else await vault.put(`${dir}/Plan.md`, SHARED)
      await vault.put(`${dir}/Anderes.md`, '# Anderes\n\nGEHEIM nebenan\n')
      await before?.(vault, dir)
      const dialog = await openDialog(vault, `${dir}/Plan.md`)
      await then(vault, dir)
      const said = []
      let id = null
      for (let click = 0; click < 2 && !id; click += 1) {
        try {
          const now = await dialog[way]()
          if (two) {
            two.anna.tree = await vault.tree()
            id = await two.anna.shares.share({ path: now.path, kind: 'note', username: two.ben.name, permission: 'edit', archivePath: now.archive, chosen: now.chosen })
          } else {
            const { entries, gone } = await share.loadNewShare(await window.fanotes.getTree(), now.path, {})
            if (gone.length || !entries.length) throw new Error(CHANGED)
            const published = await share.publishShare({ entries, rootPath: now.path, mode: 'live', port, origin, directory: share.parseShareDirectory(app.shareRecent), source: now.chosen })
            app.shareRecent = share.serializeShareDirectory(published.directory)
            id = published.record.id
          }
        } catch (error) { said.push(error.message) }
      }
      const text = async () => {
        if (!id) return ''
        if (!two) return shown(id)
        await until(() => two.ben.shares.getState().pending.some((item) => item.id === id))
        await two.ben.shares.respond(id, true)
        await two.sync(id)
        return two.got(id)
      }
      const arrived = await text()
      if (message) ok(`${label}: nothing is shared, and it says so with every click`, !id && said.length === 2 && said.every((line) => line === CHANGED), `${id} ${said.join(' | ')} ${arrived}`)
      else ok(`${label}: the first click shares the note`, !said.length && arrived.includes('Zellkern') && isSafe(arrived), `${said.join(' | ')} ${arrived}`)
      ok(`${label}: nothing of another note goes out`, isSafe(arrived), arrived)
      two?.end()
    }
  })

  await scene('dialog open, a folder', async () => {
    const vault = new Vault()
    new App(vault)
    for (const name of ['A', 'B', 'C']) await vault.put(`S/${name}.md`, `${SHARED}${name}\n`)
    await vault.put('T/Tagebuch.md', SECRET)
    const dialog = await openDialog(vault, 'S')
    await vault.convert()
    ok('dialog open, a folder: its notes were converted, it is shared', (await dialog.link().catch(() => null))?.path === 'S')
    await move(vault, 'S', 'Weg')
    await move(vault, 'T', 'S')
    ok('dialog open, a folder: another folder has its name, the message stays', await dialog.link().then(() => false, (error) => error.message === CHANGED))
  })

  // What a share asks about the handwriting (docs/FANOTE_FORMAT.md 11.6) can change between the question and the read.
  await scene('whose handwriting, changed while it is read', async () => {
    const drawn = (text, id) => famd.serializeFamd(text, { ...famd.emptyFamdPayload(), ink: { id, strokes: strokesOf(3) } })
    const files = { 'X.md': SHARED, 'X.famd': drawn('', 'of-the-pdf'), 'X (PDF).fanote': 'pdf' }
    const cases = {
      'the archive of the PDF comes': [['X.md', 'X.famd'], (put) => put('X (PDF).fanote')],
      'the archive of the PDF goes': [['X.md', 'X.famd', 'X (PDF).fanote'], (_put, rm) => rm('X (PDF).fanote')],
      'the handwriting comes': [['X.md', 'X (PDF).fanote'], (put) => put('X.famd')],
      'the handwriting changes': [['X.md', 'X (PDF).fanote', ['X.famd', drawn(SHARED, 'of-the-note')]], (put) => put('X.famd')],
    }
    for (const [what, [there, change]] of Object.entries(cases)) {
      const { anna, ben, give, sync, end } = await pair()
      const put = (name, text = files[name]) => anna.vault.put(`Bio/${name}`, text)
      const owners = createFamdOwners({
        namesIn: async (dir) => fsp.readdir(anna.vault.abs(dir)),
        statOf: async (relative) => fsp.lstat(anna.vault.abs(relative)).then((info) => info, (error) => { if (error.code === 'ENOENT') return null; throw error }),
        readText: async (relative) => fsp.readFile(anna.vault.abs(relative), 'utf8'), readBytes: async (relative) => fsp.readFile(anna.vault.abs(relative)),
        archiveText: async () => null, pdfArchive: async () => true, writeNew: async () => { throw new Error('not here') },
      })
      const rm = (name) => fsp.rm(anna.vault.abs(`Bio/${name}`))
      const { readNoteCompanion } = window.fanotes
      try {
        for (const name of there) await (Array.isArray(name) ? put(...name) : put(name))
        window.fanotes.famdOwner = async (relative) => { const asked = await owners.ask(relative); return asked && { outcome: asked.answer.outcome, withFamd: asked.row.share.endsWith('with-famd') } }
        let once = async () => { once = null; await change(put, rm) }
        window.fanotes.readNoteCompanion = async (...asked) => { await once?.(); return readNoteCompanion(...asked) }
        // Taken away already: the note goes without it, so the change has to come with the question.
        const goes = what.endsWith('goes')
        if (goes) { const ask = window.fanotes.famdOwner; window.fanotes.famdOwner = async (relative) => { const answer = await ask(relative); await once?.(); return answer } }
        const page = await share.readWholeCompanion('Bio/X.md', SHARED).catch(() => 'nothing is sent')
        ok(`link, ${what} meanwhile: nothing is sent this time`, page === 'nothing is sent', JSON.stringify(page)?.slice(0, 120))
        if (goes || what === 'the handwriting comes') continue
        for (const name of ['X.famd', 'X (PDF).fanote']) await fsp.rm(anna.vault.abs(`Bio/${name}`), { force: true })
        for (const name of there) await (Array.isArray(name) ? put(...name) : put(name))
        anna.vault.reading = async (relative) => { if (!relative.endsWith('.famd')) return; anna.vault.reading = null; await change(put, rm) }
        const id = await give('Bio/X.md')
        await sync(id)
        const root = ben.shares.getState().shares.find((item) => item.id === id)?.localRoot
        const names = (await fsp.readdir(ben.vault.abs(root))).sort()
        const ink = names.includes('X.famd') ? await fsp.readFile(ben.vault.abs(`${root}/X.famd`), 'utf8') : ''
        ok(`person, ${what} meanwhile: the drawing of the PDF is not sent`, anna.vault.reading === null && names.includes('X.md') && !ink.includes('of-the-pdf'), names.join())
      } finally { window.fanotes.readNoteCompanion = readNoteCompanion; delete window.fanotes.famdOwner; end() }
    }
  })

  await scene('person, plain file', async () => {
    const { anna, sync, give, got, problem, end } = await pair()
    await anna.vault.put('Bio/X.md', SHARED)
    const id = await give('Bio/X.md')
    ok('person: the shared note arrives', (await got(id)).includes('Zellkern'), await got(id))
    await anna.vault.put('Bio/X.md', `${SHARED}Ribosom\n`, 4)
    await sync(id)
    ok('person: an edit arrives', (await got(id)).includes('Ribosom'), await got(id))
    ok('person: the live session is offered', Boolean(anna.shares.liveInfoFor('Bio/X.md')))
    // Deleted outside the app, then another note of that name.
    await fsp.rm(anna.vault.abs('Bio/X.md'))
    await sync(id)
    if (shareSource) ok('person, deleted: the share says so', problem(id).startsWith('Wird nicht aktualisiert'), problem(id))
    await anna.vault.put('Bio/X.md', SECRET, 3)
    await sync(id)
    ok('person, deleted and a new note of that name: nothing of it is sent', isSafe(await got(id)) && (await got(id)).includes('Ribosom'), await got(id))
    ok('person, deleted and a new note of that name: no live session', !anna.shares.liveInfoFor('Bio/X.md'))
    if (shareSource) ok('person, deleted and a new note of that name: the share says so', problem(id).startsWith('Wird nicht aktualisiert'), problem(id))
    await anna.vault.put('Bio/X.md', `${SHARED}Ribosom\n`, 2)
    await sync(id)
    await anna.vault.put('Bio/X.md', `${SHARED}Ribosom\nZellwand\n`, 1)
    await sync(id)
    ok('person: the note is back, the share goes on', (await got(id)).includes('Zellwand') && !problem(id), problem(id))
    end()
  })

  // The cases of lib/famd-owner-cases.mjs, asked the way the shares ask: a disk for the desktop, the stores of the web app.
  await scene('whose handwriting goes along, all shared cases', async () => {
    const data = readFamdOwnerCases(appRoot)
    const { inkIsOfAnother } = await vite.ssrLoadModule('/src/lib/sync/shareOwner.ts')
    const { createWebFamdOwners } = await vite.ssrLoadModule('/src/lib/famdOwnerWeb.ts')
    const { payload } = data
    const wrong = []
    let asked = 0
    for (const entry of data.cases) {
      // A file the sync is still bringing is not known to a share.
      if (entry.pending?.length) continue
      const famdName = entry.famd?.file ?? `${(entry.notes[0]?.file ?? entry.pdf).replace(/\.[^.]+$/u, '')}.famd`
      const files = new Map(entry.notes.map(({ file, text }) => [file, text]))
      if (entry.famd) {
        files.set(famdName, famd.serializeFamd(entry.famd.text, {
          updatedAt: payload.updatedAt,
          ink: entry.famd.holds.includes('ink') ? { ...payload.ink, strokes: [payload.stroke], ...(entry.famd.inkId ? { id: entry.famd.inkId } : {}), ...(entry.famd.pdfLayout ? { pdfLayout: payload.pdfLayout } : {}) } : null,
          pageStats: payload.pageStats,
          ...(entry.famd.holds.includes('textFields') ? { textFields: [payload.textField] } : {}),
          ...(entry.famd.pdfFrame ? { pdfFrame: entry.famd.pdfFrame } : {}),
        }))
      }
      if (entry.pdf) files.set(entry.pdf, '%PDF-1.4 made up')
      const bad = (name) => { if (entry.unreadable?.includes(name)) throw Object.assign(new Error('EIO'), { code: 'EIO' }) }
      const read = (name) => { bad(name); return files.get(name) }
      const disk = createFamdOwners({
        namesIn: async () => { bad('.'); return [...files.keys()] },
        statOf: async (name) => (files.has(name) ? { mtimeMs: 1, size: files.get(name).length } : null),
        readText: async (name) => read(name),
        readBytes: async (name) => Buffer.from(read(name)),
        archiveText: async (name) => read(name),
        writeNew: async () => { throw new Error('nothing is written') },
      })
      const desktop = async (name) => { const found = await disk.ask(name); return found && !found.archive ? { outcome: found.answer.outcome, withFamd: found.row.share.endsWith('with-famd') } : null }
      const stored = new Map([...files].filter(([name]) => !/\.(?:pdf|fanote)$/iu.test(name)).map(([name, content]) => [name, { path: name, content, modifiedAt: T0 }]))
      const web = createWebFamdOwners({ files: stored, assets: new Map([...files.keys()].filter((name) => !stored.has(name)).map((name) => [name, new Blob(['x'])])), archiveText: async (name) => files.get(name) }).info
      const kept = window.fanotes
      try {
        for (const name of [...entry.notes.map(({ file }) => file).filter((file) => !/\.fanote$/iu.test(file)), ...(entry.pdf ? [entry.pdf] : [])]) {
          const row = data.outcomes[entry.expect.outcome][name === entry.pdf ? 'pdf' : 'note']
          // With no claimant the first text note holds the companion (11.6).
          const other = name !== entry.pdf && (entry.expect.note ?? entry.notes[0]?.file) !== name
          const expected = entry.expect.outcome === 'unreadable' || row.share === 'refused' ? 'nothing is sent'
            : other || !row.share.endsWith('with-famd')
          for (const [where, ask] of [['desktop', desktop], ['web', web]]) {
            if (where === 'web' && entry.unreadable?.length) continue // its stores are always readable
            window.fanotes = { ...kept, famdOwner: ask }
            const answer = await inkIsOfAnother(name).catch(() => 'nothing is sent')
            asked += 1
            if (answer !== expected) wrong.push(`${where}, ${entry.name}, ${name}: ${answer}, expected ${expected}`)
          }
        }
      } finally { window.fanotes = kept }
    }
    ok(`whose handwriting goes along: ${asked} answers on the desktop and in the web app`, asked > 60 && !wrong.length, wrong.join(' | '))
  })

  // `X.pdf` is an archive already, `X.md` still waits: a loose `X.famd` can be that of the PDF (11.3, "Handwriting beside a converted PDF").
  await scene('whose handwriting goes along beside a converted PDF', async () => {
    const { inkIsOfAnother } = await vite.ssrLoadModule('/src/lib/sync/shareOwner.ts')
    const { createWebFamdOwners } = await vite.ssrLoadModule('/src/lib/famdOwnerWeb.ts')
    const drawn = (text, extra = {}, inkId = 'draw-1') => famd.serializeFamd(text, { ...famd.emptyFamdPayload(), ink: { id: inkId, strokes: strokesOf(3) }, ...extra })
    const cases = {
      'handwriting without a sign': [SHARED, drawn(''), true],
      'handwriting that repeats the text of the note': [SHARED, drawn(SHARED), false],
      'handwriting the note names': [`${SHARED}<!-- fanotes-ink:draw-1 -->\n`, drawn(''), false],
      'handwriting with other typed text': [SHARED, drawn('Etwas anderes\n'), false],
      'nothing drawn': [SHARED, famd.serializeFamd('', famd.emptyFamdPayload()), false],
    }
    const archives = {
      'X.fanote': true, 'X (PDF).fanote': true, 'X (PDF 2).fanote': true, 'x (pdf).fanote': true, 'X (2).fanote': true,
      'X (Entwurf).fanote': false, 'X (2) Kopie.fanote': false, 'XY.fanote': false,
    }
    const wrong = []
    let asked = 0
    const kept = window.fanotes
    try {
      for (const [what, [text, ink, ofPdf]] of Object.entries(cases)) for (const [archive, named] of Object.entries(archives)) for (const kind of ['pdf', 'famd', 'unreadable']) {
        const files = new Map([['X.md', text], ['X.famd', ink], [archive, 'archive']])
        const readers = {
          archiveText: async () => { if (kind === 'unreadable') throw new Error('EIO'); return null },
          pdfArchive: async () => { if (kind === 'unreadable') throw new Error('EIO'); return kind === 'pdf' },
        }
        const disk = createFamdOwners({
          namesIn: async () => [...files.keys()], statOf: async (name) => (files.has(name) ? { mtimeMs: 1, size: files.get(name).length } : null),
          readText: async (name) => files.get(name), readBytes: async (name) => Buffer.from(files.get(name)), writeNew: async () => { throw new Error('nothing is written') }, ...readers,
        })
        const stored = new Map(['X.md', 'X.famd'].map((name) => [name, { path: name, content: files.get(name), modifiedAt: T0 }]))
        const web = createWebFamdOwners({ files: stored, assets: new Map([[archive, new Blob(['x'])]]), ...readers })
        const expected = !ofPdf || !named || kind === 'famd' ? false : kind === 'pdf' ? true : 'nothing is sent'
        for (const [where, ask] of [['desktop', async (name) => { const found = await disk.ask(name); return found && { outcome: found.answer.outcome, withFamd: found.row.share.endsWith('with-famd') } }], ['web', web.info]]) {
          window.fanotes = { ...kept, famdOwner: ask }
          for (const again of ['', ', asked again']) {
            const answer = await inkIsOfAnother('X.md').catch(() => 'nothing is sent')
            asked += 1
            if (answer !== expected) wrong.push(`${where}, ${what}, ${kind} ${archive}${again}: ${answer}, expected ${expected}`)
          }
        }
      }
      // The handwriting cannot be read once, and the share would read it a moment later: beside such an archive nothing is sent.
      for (const [archive, named] of [['', false], ...Object.entries(archives)]) {
        const files = new Map([['X.md', SHARED], ['X.famd', drawn('')], ...(archive ? [[archive, 'archive']] : [])])
        const readers = { archiveText: async () => null, pdfArchive: async () => true }
        let fails = 0
        const read = (name) => { if (name === 'X.famd' && fails) { fails -= 1; throw Object.assign(new Error('EIO'), { code: 'EIO' }) } return files.get(name) }
        const disk = createFamdOwners({
          namesIn: async () => [...files.keys()], statOf: async (name) => (files.has(name) ? { mtimeMs: 1, size: files.get(name).length } : null),
          readText: async (name) => read(name), readBytes: async (name) => Buffer.from(files.get(name)), writeNew: async () => { throw new Error('nothing is written') }, ...readers,
        })
        const web = createWebFamdOwners({ files: new Map(['X.md', 'X.famd'].map((name) => [name, { path: name, get content() { return read(name) }, modifiedAt: T0 }])), assets: new Map(archive ? [[archive, new Blob(['x'])]] : []), ...readers })
        for (const [where, ask] of [['desktop', async (name) => { const found = await disk.ask(name); return found && { outcome: found.answer.outcome, withFamd: found.row.share.endsWith('with-famd') } }], ['web', web.info]]) {
          window.fanotes = { ...kept, famdOwner: ask }
          fails = 1
          for (const [again, expected] of [['', named ? 'nothing is sent' : false], [', readable again', named]]) {
            const answer = await inkIsOfAnother('X.md').catch(() => 'nothing is sent')
            asked += 1
            if (answer !== expected || fails) wrong.push(`${where}, handwriting not readable, ${archive || 'no archive'}${again}: ${answer}, expected ${expected}`)
          }
          fails = 0
        }
      }
    } finally { window.fanotes = kept }
    ok(`beside a converted PDF: ${asked} answers on the desktop and in the web app`, asked > 430 && !wrong.length, `${wrong.length}: ${wrong.slice(0, 12).join(' | ')}`)
  })

  // Whose `X.famd` is while `X.md` and `X.pdf` lie side by side (docs/FANOTE_FORMAT.md 11.6): shared goes only what is the note's.
  await scene('person, a PDF and a note of one name', async () => {
    const famdText = (text, of, extra = {}) => famd.serializeFamd(text, { ...famd.emptyFamdPayload(), ink: { id: of, strokes: strokesOf(3), ...(extra.pdfFrame ? { pdfLayout: { pages: [] } } : {}) }, ...extra })
    const { anna, ben, sync, give, end } = await pair()
    await anna.vault.put('Bio/X.md', SHARED)
    await anna.vault.put('Bio/X.pdf', '%PDF-1.4 made up')
    await anna.vault.put('Bio/X.famd', famdText('', 'drawn-on-the-pdf', { pdfFrame: 2 }))
    await anna.vault.put('Bio/Y.md', SHARED)
    await anna.vault.put('Bio/Y.pdf', '%PDF-1.4 made up')
    await anna.vault.put('Bio/Y.famd', famdText(SHARED, 'drawn-in-the-note'))
    const owners = createFamdOwners({
      namesIn: async (dir) => fsp.readdir(anna.vault.abs(dir)),
      statOf: async (relative) => fsp.lstat(anna.vault.abs(relative)).then((info) => info, (error) => { if (error.code === 'ENOENT') return null; throw error }),
      readText: async (relative) => fsp.readFile(anna.vault.abs(relative), 'utf8'),
      readBytes: async (relative) => fsp.readFile(anna.vault.abs(relative)),
      archiveText: async () => null,
      writeNew: async () => { throw new Error('not here') },
    })
    let busy = false
    const ask = async (relative) => {
      if (busy) throw new Error('EIO: the drive does not answer')
      const asked = await owners.ask(relative)
      return asked && { outcome: asked.answer.outcome, says: null, withFamd: asked.row.share.endsWith('with-famd'), pdfPath: asked.pdfPath }
    }
    window.fanotes.famdOwner = ask
    const files = async (id) => {
      const root = ben.shares.getState().shares.find((item) => item.id === id)?.localRoot
      const names = (await fsp.readdir(ben.vault.abs(root)).catch(() => [])).sort()
      return { names: names.join(), ink: (await Promise.all(names.filter((name) => name.endsWith('.famd')).map((name) => fsp.readFile(ben.vault.abs(`${root}/${name}`), 'utf8')))).join() }
    }
    try {
      const x = await give('Bio/X.md')
      ok('person, one name: the handwriting of the PDF is not shared with the note', (await files(x)).names === 'X.md', (await files(x)).names)
      const y = await give('Bio/Y.md')
      ok('person, one name: the handwriting of the note is', (await files(y)).names === 'Y.famd,Y.md' && (await files(y)).ink.includes('drawn-in-the-note'), (await files(y)).names)
      // A share from before, which took it along: it stays with the other person as it is, and what they change in it stays there too.
      delete window.fanotes.famdOwner
      await anna.vault.put('Bio/X.md', `${SHARED}Mehr\n`, 4)
      await sync(x)
      ok('person, one name: an older version did take it along', (await files(x)).names === 'X.famd,X.md', (await files(x)).names)
      window.fanotes.famdOwner = ask
      await anna.vault.put('Bio/X.md', `${SHARED}Mehr und mehr\n`, 3)
      await sync(x)
      const root = ben.shares.getState().shares.find((item) => item.id === x).localRoot
      ok('person, one name: nothing is deleted at the other person', (await files(x)).names === 'X.famd,X.md', (await files(x)).names)
      await anna.vault.put('Bio/X.famd', famdText('', 'drawn-later-on-the-pdf', { pdfFrame: 2 }), 2)
      const later = await fsp.readFile(anna.vault.abs('Bio/X.famd'))
      await sync(x)
      ok('person, one name: what is drawn on the PDF from now on is not sent', !(await files(x)).ink.includes('drawn-later-on-the-pdf'))
      await ben.vault.put(`${root}/X.famd`, famdText(SHARED, 'drawn-by-the-other-person'), 1)
      await sync(x)
      await sync(x)
      ok('person, one name: their handwriting does not replace that of the PDF', later.equals(await fsp.readFile(anna.vault.abs('Bio/X.famd'))))
      ok('person, one name: and stays with them', (await files(x)).ink.includes('drawn-by-the-other-person'))
      // Links read the page of the note.
      const strokes = (page) => (page?.ink ? JSON.parse(page.ink.drawingJson).strokes.length : 0)
      ok('link, one name: the page of the note has no handwriting of the PDF', strokes(await share.readWholeCompanion('Bio/X.md', SHARED)) === 0)
      ok('link, one name: the PDF has its handwriting', strokes(await share.readWholeCompanion('Bio/X.pdf', '')) === 3)
      ok('link, one name: the note has its own', strokes(await share.readWholeCompanion('Bio/Y.md', SHARED)) === 3)
      ok('link, one name: the PDF beside it does not get that of the note', strokes(await share.readWholeCompanion('Bio/Y.pdf', '')) === 0)
      // While nobody can say whose it is, the note shows it, and so does its share.
      await anna.vault.put('Bio/Z.md', SHARED)
      await anna.vault.put('Bio/Z.pdf', '%PDF-1.4 made up')
      await anna.vault.put('Bio/Z.famd', famdText('', 'nobody-knows'))
      ok('link, one name: unclear stays as it was', strokes(await share.readWholeCompanion('Bio/Z.md', SHARED)) === 3)
      const z = await give('Bio/Z.pdf')
      ok('person: unclear ink stays out of a PDF', (await files(z)).names === 'Z.pdf', (await files(z)).names)
      const pdf = await give('Bio/X.pdf')
      ok('person: a PDF gets its own ink', (await files(pdf)).ink.includes('drawn-later-on-the-pdf'))
      // Model an older upload, then refresh after a change to the ambiguous file.
      delete window.fanotes.famdOwner
      await sync(z)
      ok('person: the old upload included the ink', (await files(z)).ink.includes('nobody-knows'))
      window.fanotes.famdOwner = ask
      const changed = famdText('Private draft', 'private-ink')
      await anna.vault.put('Bio/Z.famd', changed, 3)
      await anna.vault.put('Bio/Z.pdf', '%PDF-1.4 revised', 3)
      await sync(z)
      const shared = ben.shares.getState().shares.find((item) => item.id === z)
      const owner = anna.shares.getState().shares.find((item) => item.id === z)
      ok('person: the PDF share remains active', owner?.status === 'accepted' && !owner.problem, owner?.problem)
      ok('person: PDF refresh continues without new ink', !(await files(z)).ink.includes('private-ink') &&
        (await fsp.readFile(ben.vault.abs(`${shared.localRoot}/Z.pdf`), 'utf8')).includes('revised'))
      ok('person: refresh leaves the original untouched', await fsp.readFile(anna.vault.abs('Bio/Z.famd'), 'utf8') === changed)
      // Nobody can look now: nothing is sent, and what is there stays.
      busy = true
      await anna.vault.put('Bio/Y.md', `${SHARED}Ribosom\n`, 4)
      await sync(y)
      ok('person, one name: without an answer nothing changes at the other person', (await files(y)).names === 'Y.famd,Y.md' && !(await fsp.readFile(ben.vault.abs(`${ben.shares.getState().shares.find((item) => item.id === y).localRoot}/Y.md`), 'utf8')).includes('Ribosom'))
      busy = false
      await anna.vault.put('Bio/Y.famd', famdText(`${SHARED}Ribosom\n`, 'drawn-in-the-note'), 3)
      await sync(y)
      ok('person, one name: it goes on with the answer', (await fsp.readFile(ben.vault.abs(`${ben.shares.getState().shares.find((item) => item.id === y).localRoot}/Y.md`), 'utf8')).includes('Ribosom'))
      ok('person, one name: nothing was changed at home', (await fsp.readdir(anna.vault.abs('Bio'))).sort().join() === 'X.famd,X.md,X.pdf,Y.famd,Y.md,Y.pdf,Z.famd,Z.md,Z.pdf')
    } finally { delete window.fanotes.famdOwner; end() }
  })

  await scene('person, alias', async () => {
    for (const [what, text, later] of [['another note', SHARED, SECRET], ['only the same title', TITLE, TITLE]]) {
      const { anna, sync, give, got, problem, end } = await pair()
      await anna.vault.put('S/Plan.md', text)
      const id = await give('S/Plan.md')
      await fsp.rm(anna.vault.abs('S/Plan.md'))
      await anna.vault.create('S/Plan (2).fanote', later, NATIVE)
      await aliasTo(anna.vault, 'S/Plan (2).fanote')
      await sync(id)
      ok(`person, the alias names ${what}: nothing is sent, no live session, the share says so`, isSafe(await got(id)) && !anna.shares.liveInfoFor('S/Plan (2).md') && !anna.shares.liveInfoFor('S/Plan.md') && Boolean(problem(id)), `${problem(id)} ${await got(id)}`)
      end()
    }
  })

  await scene('person, renamed in the app', async () => {
    const { anna, sync, give, got, end } = await pair()
    await anna.vault.put('Bio/X.md', SHARED)
    const id = await give('Bio/X.md')
    // The rename and the new note both happen before the share looks again.
    await fsp.rename(anna.vault.abs('Bio/X.md'), anna.vault.abs('Bio/Y.md'))
    const lost = anna.shares.loseSources?.({ path: 'Bio/X.md', file: 'Bio/X.md' })
    await anna.vault.put('Bio/X.md', SECRET, 3)
    await sync(id)
    ok('person, renamed plus a new note under the old name: nothing of it is sent', isSafe(await got(id)), await got(id))
    if (lost) {
      await fsp.rename(anna.vault.abs('Bio/Y.md'), anna.vault.abs('Bio/X.md'))
      anna.shares.foundSources(lost)
      await anna.vault.put('Bio/X.md', `${SHARED}Golgi\n`, 1)
      await sync(id)
      ok('person, undone: the share goes on', (await got(id)).includes('Golgi'), await got(id))
    }
    end()
  })

  await scene('person, archive', async () => {
    const { anna, sync, give, got, problem, end } = await pair()
    await anna.vault.create('Bio/X.fanote', SHARED, NATIVE)
    const id = await give('Bio/X.md', 'Bio/X.fanote')
    await anna.vault.create('Bio/X.fanote', `${SHARED}Ribosom\n`, NATIVE)
    await sync(id)
    ok('person, archive: an edit arrives', (await got(id)).includes('Ribosom'), await got(id))
    // A share made before this change: its record knows only the archive's name.
    const persisted = [...anna.state].find(([key, value]) => !key.startsWith('secret') && value.includes(id))
    ok('person, archive: the state is stored', Boolean(persisted))
    anna.shares.dispose()
    const old = JSON.parse(persisted[1])
    delete old.shares[id].source
    anna.state.set(persisted[0], JSON.stringify(old))
    await anna.start()
    await anna.vault.create('Bio/X.fanote', `${SHARED}Ribosom\nGolgi\n`, NATIVE)
    await sync(id)
    ok('person, archive, old record: the share goes on', (await got(id)).includes('Golgi'), `${problem(id)} ${await got(id)}`)
    // The archive is replaced by another note of that name.
    await fsp.rm(anna.vault.abs('Bio/X.fanote'))
    await anna.vault.create('Bio/X.fanote', SECRET, '2026-04-01T08:00:00.000Z')
    await sync(id)
    ok('person, another archive of that name: nothing of it is sent', isSafe(await got(id)) && (await got(id)).includes('Golgi'), await got(id))
    ok('person, another archive of that name: no live session', !anna.shares.liveInfoFor('Bio/X.md'))
    if (shareSource) ok('person, another archive of that name: the share says so', problem(id).startsWith('Wird nicht aktualisiert'), problem(id))
    end()
  })

  await scene('person, folder', async () => {
    const { anna, sync, give, got, end } = await pair()
    await anna.vault.put('Bio/X.md', SHARED)
    const id = await give('Bio')
    await anna.vault.put('Bio/X.md', `${SHARED}Ribosom\n`, 4)
    await sync(id)
    ok('person, folder: an edit arrives', (await got(id)).includes('Ribosom'), await got(id))
    await fsp.rename(anna.vault.abs('Bio'), anna.vault.abs('Alt'))
    await sync(id)
    await anna.vault.put('Bio/Tagebuch.md', SECRET, 3)
    await sync(id)
    ok('person, folder renamed and a new one of that name: nothing of it is sent', isSafe(await got(id)), await got(id))
    end()
  })

  await scene('person, same form', async () => {
    // The shared file was deleted outside the app; a new note from the same form takes its name. And a form filled in twice.
    const { anna, sync, give, got, problem, end } = await pair()
    await anna.vault.put('Bio/X.md', FORM)
    const id = await give('Bio/X.md')
    await fsp.rm(anna.vault.abs('Bio/X.md'))
    await sync(id)
    await anna.vault.put('Bio/X.md', FILLED, 3)
    await sync(id)
    ok('person, a new note from the same form: nothing of it is sent', isSafe(await got(id)), await got(id))
    ok('person, a new note from the same form: no live session', !anna.shares.liveInfoFor('Bio/X.md'))
    if (shareSource) ok('person, a new note from the same form: the share says so', problem(id).startsWith('Wird nicht aktualisiert'), problem(id))
    end()
  })

  await scene('person, first start offline', async () => {
    const { anna, sync, give, got, problem, end } = await pair()
    await anna.vault.put('Bio/X.md', SHARED)
    const id = await give('Bio/X.md')
    // As after the update: the share knows nothing of its note, and it was converted.
    for (const [key, json] of anna.state) { const value = JSON.parse(json); for (const item of Object.values(value.shares ?? {})) delete item.source; anna.state.set(key, JSON.stringify(value)) }
    for (const item of Object.values(anna.shares.persisted?.shares ?? {})) delete item.source
    anna.shares.picked?.clear()
    await anna.vault.convert()
    const { api } = anna.shares
    const download = api.shareDownload.bind(api)
    api.shareDownload = async () => { throw new TypeError('fetch failed') }
    await sync(id)
    if (shareSource) ok('person, no answer: could not be checked yet, the share says so', problem(id).includes('konnte noch nicht geprüft werden'), problem(id))
    ok('person, no answer: no live session', !anna.shares.liveInfoFor('Bio/X.md'))
    await anna.vault.edit('Bio/X.md', `${SHARED}offline geschrieben\n`)
    await sync(id)
    api.shareDownload = download
    await sync(id)
    ok('person, an answer again: the edited note is the one that was there', !problem(id), problem(id))
    ok('person: Ben still has the shared text only', isSafe(await got(id)))
    end()
  })

  await scene('person, replaced folder', async () => {
    const { anna, sync, give, got, problem, end } = await pair()
    await anna.vault.put('Bio/X.md', SHARED)
    await anna.vault.put('Bio/Titel.md', '# Titel\n')
    const id = await give('Bio')
    await fsp.rename(anna.vault.abs('Bio'), anna.vault.abs('Bio alt'))
    await fsp.cp(anna.vault.abs('Bio alt'), anna.vault.abs('Bio'), { recursive: true, preserveTimestamps: true })
    await anna.vault.put('Bio/Neu.md', '# Neu\n\nRibosom\n', 4)
    await sync(id)
    ok('person, folder from a backup: goes on', (await got(id)).includes('Ribosom') && !problem(id), problem(id))
    await fsp.rename(anna.vault.abs('Bio'), anna.vault.abs('Bio 2'))
    await anna.vault.put('Bio/Tagebuch.md', SECRET, 3)
    await anna.vault.put('Bio/Titel.md', '# Titel\n', 3)
    await sync(id)
    ok('person, another folder of that name: nothing of it is sent, nothing is deleted', isSafe(await got(id)) && (await got(id)).includes('Ribosom'), await got(id))
    ok('person, another folder of that name: the share says so', problem(id).startsWith('Wird nicht aktualisiert'), problem(id))
    end()
  })

  await scene('person, folder goes on', async () => {
    const { anna, ben, sync, give, got, problem, end } = await pair()
    const names = ['A', 'B', 'C', 'D']
    for (const name of names) await anna.vault.put(`Bio/${name}.md`, `${SHARED}Notiz ${name}\n`)
    const id = await give('Bio')
    await fsp.rm(anna.vault.abs('Bio/A.md'))
    await anna.vault.put('Bio/B.md', `${SHARED}Ribosom\n`, 4)
    await sync(id)
    ok('person, folder, a note deleted on another device a moment ago: waits', !(await got(id)).includes('Ribosom') && (await got(id)).includes('Notiz A') && !problem(id), problem(id))
    later(2)
    await sync(id)
    ok('person, folder, a note deleted on another device: goes on', (await got(id)).includes('Ribosom') && !(await got(id)).includes('Notiz A') && !problem(id), problem(id))
    // The friend may edit: most of the notes are deleted there, and the app here does the same.
    const root = ben.shares.getState().shares.find((item) => item.id === id).localRoot
    const change = async (work) => { current = ben.vault; await work(); await ben.shares.syncShare(id); current = anna.vault; await sync(id) }
    await change(() => Promise.all(['B', 'C'].map((name) => fsp.rm(ben.vault.abs(`${root}/${name}.md`)))))
    await anna.vault.put('Bio/D.md', `${SHARED}Lysosom\n`, 3)
    await sync(id)
    ok('person, folder, the friend deleted most notes: goes on at once', (await anna.vault.names('Bio')).join() === 'D.md' && (await got(id)).includes('Lysosom') && !problem(id), `${await anna.vault.names('Bio')} ${problem(id)}`)
    await change(() => fsp.rename(ben.vault.abs(`${root}/D.md`), ben.vault.abs(`${root}/E.md`)))
    await anna.vault.put('Bio/E.md', `${SHARED}Vakuole\n`, 2)
    await sync(id)
    ok('person, folder, the friend renamed the only note: goes on', (await anna.vault.names('Bio')).join() === 'E.md' && (await got(id)).includes('Vakuole') && !problem(id), `${await anna.vault.names('Bio')} ${problem(id)}`)
    Date.now = realNow
    end()
  })

  await scene('person, folder refilled by the sync', async () => {
    const { anna, sync, give, got, problem, end } = await pair()
    for (const name of ['A', 'B', 'C']) await anna.vault.put(`Bio/${name}.md`, `${SHARED}Notiz ${name}\n`)
    const id = await give('Bio')
    await fsp.rm(anna.vault.abs('Bio/A.md'))
    await sync(id)
    await anna.vault.put('Bio/Tagebuch.md', SECRET, 3)
    await sync(id)
    await fsp.rm(anna.vault.abs('Bio/B.md'))
    await fsp.rm(anna.vault.abs('Bio/C.md'))
    for (const minutes of [0, 3, 100]) { later(minutes); await sync(id) }
    ok('person, folder refilled by the sync: nothing private is sent, nothing is deleted, the share says so', isSafe(await got(id)) && (await got(id)).includes('Notiz A') && problem(id).startsWith('Wird nicht aktualisiert'), `${problem(id)} ${await got(id)}`)
    Date.now = realNow
    end()
  })

  await scene('person, folder, the app writes an open note back', async () => {
    const { anna, sync, give, got, problem, end } = await pair()
    await anna.vault.create('Bio/A.fanote', `${SHARED}Notiz A\n`, '2026-03-01T08:00:00.000Z')
    const id = await give('Bio')
    await anna.vault.edit('Bio/A.md', `${SHARED}Notiz A\nungespeichert\n`)
    await fsp.rename(anna.vault.abs('Bio'), anna.vault.abs('Weg'))
    await anna.vault.create('Bio/Q.fanote', SECRET, '2026-05-01T08:00:00.000Z')
    await sync(id)
    const before = problem(id)
    await anna.vault.mount.packAll({ reason: 'idle' })
    const seen = []
    for (const minutes of [0, 3, 100]) { later(minutes); await sync(id); seen.push(isSafe(await got(id))) }
    ok('person, folder, another one in which the app writes an open note back: nothing private is sent, the share says so', (await anna.vault.names('Bio')).join() === 'A.fanote,Q.fanote' && seen.every(Boolean) && before.startsWith('Wird nicht aktualisiert') && problem(id) === before, `${seen} ${before} / ${problem(id)}`)
    Date.now = realNow
    end()
  })

  await scene('person, folder that stands still, changed in the app', async () => {
    const LINE = { other: 'vielleicht eine andere Notiz', unreadable: 'nicht', missing: 'nicht mehr gefunden', ask: '' }
    for (const [stand, way] of [['other', 'deleted'], ['other', 'renamed'], ['other', 'deleted, undone'], ['unreadable', 'deleted'], ['missing', 'deleted'], ['ask', 'deleted']]) {
      const { anna, sync, give, got, problem, end } = await pair()
      const vaultOf = () => anna.shares.getState().shares.find((item) => item.id === id)?.vault
      const again = async () => { anna.shares.dispose(); await anna.start(); await sync(id) }
      await anna.vault.create('Bio/A.fanote', `${SHARED}Notiz A\n`, '2026-03-01T08:00:00.000Z')
      const id = await give('Bio')
      const label = `person, another folder (${stand}), its note ${way} in the app`
      await fsp.rename(anna.vault.abs('Bio'), anna.vault.abs('Weg'))
      if (stand === 'missing') await sync(id)
      for (const [name, date] of [['A', '2026-05-01T08:00:00.000Z'], ['Q', '2026-05-02T08:00:00.000Z']]) await anna.vault.create(`Bio/${name}.fanote`, SECRET, date)
      if (stand === 'unreadable') await spoil(anna.vault, 'Bio/A.fanote', 'cut')
      if (stand === 'ask') { anna.mark = 'another folder'; await again() } else if (stand !== 'missing') await sync(id)
      ok(`${label}: it stands still before`, (stand === 'ask' ? vaultOf() === 'ask' : problem(id).startsWith('Wird nicht aktualisiert') && problem(id).includes(LINE[stand])), `${vaultOf()} ${problem(id)}`)
      const file = anna.vault.abs('Bio/A.fanote')
      const aside = anna.vault.abs(way === 'renamed' ? 'Bio/Neu.fanote' : 'Papierkorb.fanote')
      const there = await lookAround(anna, 'Bio/A.fanote')
      await fsp.rename(file, aside)
      const lost = anna.shares.loseSources({ path: 'Bio/A.md', file: 'Bio/A.fanote', there, ...(way === 'renamed' ? { to: 'Bio/Neu.md' } : {}) })
      if (way.endsWith('undone')) { await fsp.rename(aside, file); anna.shares.foundSources(lost) }
      const seen = []
      const look = async () => { for (const minutes of [0, 3, 100]) { later(minutes); await sync(id); seen.push(isSafe(await got(id)) && (await got(id)).includes('Notiz A')) } }
      await look()
      // The vault is known again, the folder in it is still another one.
      if (stand === 'ask') { anna.mark = 'folder'; await again(); await look() }
      ok(`${label}: nothing private is sent, nothing is deleted, the share says so`, seen.every(Boolean) && vaultOf() === 'here' && problem(id).startsWith('Wird nicht aktualisiert'), `${seen} ${vaultOf()} ${problem(id)}`)
      await fsp.rename(anna.vault.abs('Bio'), anna.vault.abs('Fremd'))
      await fsp.rename(anna.vault.abs('Weg'), anna.vault.abs('Bio'))
      await anna.vault.create('Bio/A.fanote', `${SHARED}Ribosom\n`, '2026-03-01T08:00:00.000Z')
      await sync(id)
      ok(`${label}: the shared folder is back, the share goes on`, (await got(id)).includes('Ribosom') && isSafe(await got(id)) && !problem(id), problem(id))
      Date.now = realNow
      end()
    }
  })

  await scene('person, folder replaced, changed in the app before the first look', async () => {
    for (const [names, way] of [[['A'], 'deleted'], [['A', 'B'], 'renamed'], [['A', 'B'], 'deleted'], [['A', 'B', 'C'], 'in the shared folder itself']]) {
      const { anna, sync, give, got, problem, end } = await pair()
      const own = way.startsWith('in the')
      for (const [index, name] of names.entries()) await anna.vault.create(`Bio/${name}.fanote`, `${SHARED}Notiz ${name}\n`, `2026-03-0${index + 1}T08:00:00.000Z`)
      const id = await give('Bio')
      if (!own) {
        await fsp.rename(anna.vault.abs('Bio'), anna.vault.abs('Weg'))
        for (const [index, name] of [...names, 'Q'].entries()) await anna.vault.create(`Bio/${name}.fanote`, SECRET, `2026-05-0${index + 1}T08:00:00.000Z`)
      }
      for (const name of own ? ['A', 'B'] : names) {
        const there = await lookAround(anna, `Bio/${name}.fanote`)
        const to = way === 'renamed' ? { to: `Bio/Neu ${name}.md` } : {}
        await fsp.rename(anna.vault.abs(`Bio/${name}.fanote`), anna.vault.abs(to.to ? `Bio/Neu ${name}.fanote` : `${name}.fanote`))
        anna.shares.loseSources({ path: `Bio/${name}.md`, file: `Bio/${name}.fanote`, there, ...to })
      }
      if (own) {
        await anna.vault.create('Bio/C.fanote', `${SHARED}Ribosom\n`, '2026-03-03T08:00:00.000Z')
        await sync(id)
        ok('person, 2 of 3 deleted in the shared folder itself: the edit arrives at once', (await got(id)).includes('Ribosom') && !(await got(id)).includes('Notiz A') && !problem(id), problem(id))
      } else {
        const seen = []
        for (const minutes of [0, 3, 100]) { later(minutes); await sync(id); seen.push(isSafe(await got(id)) && (await got(id)).includes('Notiz A')) }
        ok(`person, another folder instead of ${names.length} shared, its notes ${way} at once: nothing private is sent, nothing is deleted, the share says so`, seen.every(Boolean) && problem(id).startsWith('Wird nicht aktualisiert'), `${seen} ${problem(id)}`)
      }
      Date.now = realNow
      end()
    }
  })

  await scene('person, goes on in this vault', async () => {
    // Another folder lies at the path of the vault, and the owner says that the share goes on with it.
    for (const kind of ['folder', 'note', 'plain note']) {
      const { anna, sync, give, got, problem, end } = await pair()
      let age = 20
      const of = () => anna.shares.getState().shares.find((item) => item.id === id)
      const put = (name, text, date) => (kind === 'plain note' ? anna.vault.put(`Bio/${name}.md`, text, age -= 1) : anna.vault.create(`Bio/${name}.fanote`, text, date))
      await put('A', `${SHARED}Notiz A\n`, '2026-03-01T08:00:00.000Z')
      const id = await (kind === 'folder' ? give('Bio') : kind === 'note' ? give('Bio/A.md', 'Bio/A.fanote') : give('Bio/A.md'))
      await fsp.rename(anna.vault.abs('Bio'), anna.vault.abs('Weg'))
      await put('A', '# Neu\n\nVakuole\n', '2026-04-01T08:00:00.000Z')
      if (kind === 'folder') await put('B', '# Neu\n\nLysosom\n', '2026-04-02T08:00:00.000Z')
      anna.mark = 'another folder'
      anna.shares.dispose()
      await anna.start()
      await sync(id)
      ok(`person, ${kind}, another vault folder: it rests and asks`, of()?.vault === 'ask' && !/Vakuole|Lysosom/u.test(await got(id)), `${of()?.vault} ${await got(id)}`)
      await anna.shares.continueHere(id)
      await sync(id)
      await sync(id)
      const all = (await Promise.all((await anna.vault.names('Bio')).map(async (name) => (kind === 'plain note' ? fsp.readFile(anna.vault.abs(`Bio/${name}`), 'utf8') : new TextDecoder().decode(await (await store.readFanoteFile(anna.vault.abs(`Bio/${name}`))).archive.read('note.md')))))).join()
      ok(`person, ${kind}, after the yes: it goes on, both versions are here`, of()?.vault === 'here' && !problem(id) && all.includes('Vakuole') && all.includes('Notiz A') && (kind !== 'folder' || (await got(id)).includes('Lysosom')), `${of()?.vault} ${problem(id)} ${all}`)
      await put('A', `${SHARED}Ribosom\n`, '2026-03-01T08:00:00.000Z')
      await sync(id)
      ok(`person, ${kind}, after the yes: an edit arrives`, (await got(id)).includes('Ribosom') && !problem(id), `${problem(id)} ${await got(id)}`)
      if (kind !== 'plain note') {
        await fsp.rename(anna.vault.abs('Bio'), anna.vault.abs('Weg 2'))
        for (const [name, date] of [['A', '2026-05-01T08:00:00.000Z'], ['Q', '2026-05-02T08:00:00.000Z']]) await put(name, SECRET, date)
        for (const minutes of [0, 3, 100]) { later(minutes); await sync(id) }
        ok(`person, ${kind}, after the yes: a third one of that name is not sent`, isSafe(await got(id)) && problem(id).startsWith('Wird nicht aktualisiert'), problem(id))
      }
      Date.now = realNow
      end()
    }
  })

  await scene('person, replaced in the app before the shares are known', async () => {
    for (const way of ['deleted', 'renamed', 'only deleted, then undone']) {
      const { anna, sync, give, got, problem, end } = await pair()
      await anna.vault.put('Bio/X.md', SHARED)
      const id = await give('Bio/X.md')
      anna.shares.dispose()
      const { fetch } = globalThis
      globalThis.fetch = async () => { throw new TypeError('fetch failed') }
      void anna.start().catch(() => undefined)
      await until(() => anna.shares.getState().error)
      await fsp.rename(anna.vault.abs('Bio/X.md'), anna.vault.abs('Bio/Alt.md'))
      const lost = anna.shares.loseSources({ path: 'Bio/X.md', file: 'Bio/X.md', ...(way === 'renamed' ? { to: 'Bio/Alt.md' } : {}) })
      if (way.endsWith('undone')) { await fsp.rename(anna.vault.abs('Bio/Alt.md'), anna.vault.abs('Bio/X.md')); anna.shares.foundSources(lost) }
      else await anna.vault.put('Bio/X.md', SECRET, 1)
      await sleep(50)
      globalThis.fetch = fetch
      anna.shares.dispose()
      await anna.start()
      await sync(id)
      await sync(id)
      if (way.endsWith('undone')) {
        await anna.vault.put('Bio/X.md', `${SHARED}Ribosom\n`, 1)
        await sync(id)
        ok('person, started offline, a loose note deleted and undone: the share goes on', (await got(id)).includes('Ribosom') && !problem(id), problem(id))
      } else ok(`person, started offline, a loose note ${way} and a new one of its name: nothing of it is sent, the share says so`, isSafe(await got(id)) && problem(id).startsWith('Wird nicht aktualisiert'), problem(id))
      end()
    }
  })

  await scene('person, live session', async () => {
    const [OWN, OTHER] = ['2026-03-01T08:00:00.000Z', '2026-05-01T08:00:00.000Z']
    const seen = (note) => note?.ytext.toString() ?? ''
    const benPath = (ben, id) => `${ben.shares.getState().shares.find((item) => item.id === id).localRoot}/X.md`
    const look = async (ben, id) => { const { note } = await ben.shares.openLive(benPath(ben, id), () => SHARED); await sleep(300); const text = seen(note); await note?.close(); return text }

    { // Replaced while the server is asked for the room: the editor has the other note by then.
      const { anna, ben, give, end } = await pair()
      await anna.vault.create('Bio/X.fanote', SHARED, OWN)
      const id = await give('Bio/X.md', 'Bio/X.fanote')
      let text = SHARED
      const { api } = anna.shares
      const liveRoom = api.liveRoom.bind(api)
      api.liveRoom = async (...args) => { const answer = await liveRoom(...args); if (text === SHARED) { text = SECRET; await fsp.rm(anna.vault.abs('Bio/X.fanote')); await anna.vault.create('Bio/X.fanote', SECRET, OTHER) } return answer }
      const joined = await anna.shares.openLive('Bio/X.md', () => text)
      ok('person, replaced while it is being joined: no session, nothing of it is in the room', !joined.note && isSafe(await look(ben, id)), joined.reason)
      await joined.note?.close()
      end()
    }

    { // The new note of that name is shared with somebody else: the first friend's room is not that note's.
      const { anna, ben, give, end } = await pair()
      const carol = await person(`carol${people}`)
      await anna.vault.create('Bio/X.fanote', SHARED, OWN)
      const id = await give('Bio/X.md', 'Bio/X.fanote')
      await fsp.rm(anna.vault.abs('Bio/X.fanote'))
      await anna.vault.create('Bio/X.fanote', SECRET, OTHER)
      anna.tree = await anna.vault.tree()
      const second = await anna.shares.share({ path: 'Bio/X.md', kind: 'note', username: `carol${people}`, permission: 'edit', archivePath: 'Bio/X.fanote' })
      await until(() => carol.shares.getState().pending.some((item) => item.id === second))
      await carol.shares.respond(second, true)
      await until(() => anna.shares.getState().shares.find((item) => item.id === second)?.status === 'accepted')
      // Before the first share was looked at again.
      const views = [...anna.shares.opened.values()]
      anna.shares.standing.clear()
      for (const { view } of views) view.problem = null
      anna.shares.opened = new Map([...anna.shares.opened].sort(([key]) => (key === second ? -1 : 1)))
      const joined = await anna.shares.openLive('Bio/X.md', () => SECRET)
      await sleep(300)
      ok('person, the new note of that name is shared with somebody else: its session opens', seen(joined.note) === SECRET, joined.reason)
      ok('person, and the first friend does not get into its room', isSafe(await look(ben, id)))
      await joined.note?.close()
      carol.shares.dispose()
      end()
    }

    // An upload the server refused is written again: not when the note was replaced meanwhile. While the session is open that is
    // done at once (rebaseLive); when it closed at that moment, by the next pass like any other file.
    for (const way of ['session', 'closed']) {
      const label = way === 'session' ? 'person, live' : 'person, live, closed at that moment'
      const { anna, ben, sync, give, got, problem, end } = await pair()
      await anna.vault.create('Bio/X.fanote', SHARED, OWN)
      const id = await give('Bio/X.md', 'Bio/X.fanote')
      anna.tree = await anna.vault.tree()
      const { note } = await anna.shares.openLive('Bio/X.md', () => SHARED)
      ok(`${label}: Anna is in the session`, Boolean(note))
      const { api } = anna.shares
      const [upload, changes] = [api.shareUpload.bind(api), api.shareChanges.bind(api)]
      let refused = 0
      let replaced = false
      let sent = 0
      let atOnce = false
      // Replaced right when the server refuses: whichever way it is tried again, the other note is there already.
      api.shareUpload = async (...args) => {
        if (refused) { sent += 1; return upload(...args) }
        refused += 1
        if (way === 'closed') await note.close()
        await fsp.rm(anna.vault.abs('Bio/X.fanote'))
        await anna.vault.create('Bio/X.fanote', SECRET, OTHER)
        replaced = true
        throw new SyncApiError(409, 'stale')
      }
      api.shareChanges = async (session, share, since) => { if (replaced && since === 0) atOnce = true; return changes(session, share, since) }
      const revisions = [...anna.shares.liveRevisions.values()][0]
      revisions.covers = () => true
      await anna.vault.create('Bio/X.fanote', `${SHARED}Ribosom\n`, OWN)
      await sync(id)
      await sync(id)
      ok(`${label}, replaced while an upload is written again: the upload was refused and the note replaced`, replaced, 'scenario did not happen')
      ok(`${label}, replaced while an upload is written again: nothing is uploaded, the session is closed, the share says so`, replaced && sent === 0 && note.closed && isSafe(await got(id)) && problem(id).startsWith('Wird nicht aktualisiert'), `${replaced} ${sent} ${note.closed} ${problem(id)}`)
      ok(`${label}, replaced while an upload is written again: it was tried ${way === 'session' ? 'at once' : 'by the next pass'}`, atOnce === (way === 'session'), 'scenario did not happen: it was tried the other way')
      // What waits for the end of a session, and its timer.
      anna.shares.waitingFiles.set(id, new Set(['Bio/X.fanote']))
      let passes = 0
      const { runShare } = anna.shares
      anna.shares.runShare = async function (...args) { await runShare.apply(this, args); passes += 1 }
      anna.shares.syncShareIn(id, 30)
      ok(`${label}, a share that stands still: its timer runs`, await until(() => passes > 0))
      ok(`${label}, a share that stands still: its timer and waiting files send nothing`, sent === 0 && isSafe(await got(id)) && !anna.shares.liveInfoFor('Bio/X.md') && !(await anna.shares.openLive('Bio/X.md', () => SECRET)).note && isSafe(await look(ben, id)), sent)
      end()
    }

    { // Notes of the folder just went away: nobody joins until it is settled.
      const { anna, sync, give, end } = await pair()
      for (const [index, name] of ['A', 'B', 'X'].entries()) await anna.vault.create(`Bio/${name}.fanote`, SHARED, `2026-03-0${index + 1}T08:00:00.000Z`)
      const id = await give('Bio')
      for (const name of ['A', 'B']) await fsp.rm(anna.vault.abs(`Bio/${name}.fanote`))
      await sync(id)
      const waits = await anna.shares.openLive('Bio/X.md', () => SHARED)
      ok('person, a folder that waits: no session yet, it is tried again', !waits.note && waits.reason === 'offline', waits.reason)
      await waits.note?.close()
      later(2)
      await sync(id)
      const joined = await anna.shares.openLive('Bio/X.md', () => SHARED)
      ok('person, a folder that waited: the session opens', Boolean(joined.note), joined.reason)
      await joined.note?.close()
      Date.now = realNow
      end()
    }
  })

  await scene('person, folder tidied elsewhere', async () => {
    const { anna, sync, give, got, problem, end } = await pair()
    const again = async (id, minutes) => { await sync(id); later(minutes); await sync(id); await sync(id) }
    for (const [index, name] of ['A', 'B', 'C'].entries()) await anna.vault.create(`Bio/${name}.fanote`, `${SHARED}Notiz ${name}\n`, `2026-03-0${index + 1}T08:00:00.000Z`)
    const id = await give('Bio')
    for (const name of ['A', 'B']) await fsp.rm(anna.vault.abs(`Bio/${name}.fanote`))
    await anna.vault.create('Bio/C.fanote', `${SHARED}Ribosom\n`, '2026-03-03T08:00:00.000Z')
    await sync(id)
    ok('person, 2 of 3 archives deleted elsewhere a moment ago: waits', (await got(id)).includes('Notiz A') && !problem(id), problem(id))
    await again(id, 2)
    ok('person, 2 of 3 archives deleted elsewhere: goes on', !(await got(id)).includes('Notiz A') && (await got(id)).includes('Ribosom') && !problem(id), `${problem(id)} ${await got(id)}`)
    await anna.vault.create('Bio/Tagebuch.fanote', SECRET, '2026-04-01T08:00:00.000Z')
    await again(id, 2)
    ok('person, then something new comes into it: it is not sent, the share says so', isSafe(await got(id)) && problem(id).startsWith('Wird nicht aktualisiert'), problem(id))
    Date.now = realNow
    end()
  })

  await scene('person, converted a moment ago', async () => {
    // The tree still shows the old file. A share made now would not know its note and stand still for good.
    const { anna, sync, give, got, problem, end } = await pair()
    await anna.vault.put('Bio/X.md', SHARED)
    await anna.vault.convert()
    const refused = await give('Bio/X.md').then(() => '', (error) => error.message)
    if (shareSource) ok('person, a tree from before the conversion: sharing says so, no share is made', refused.includes('Bitte erneut teilen') && !anna.shares.getState().shares.length, `${refused} ${anna.shares.getState().shares.length}`)
    const id = await give('Bio/X.md', 'Bio/X.fanote')
    await sync(id)
    ok('person, shared again: the note arrives', (await got(id)).includes('Zellkern') && !problem(id), problem(id))
    end()
  })

  // ── A share of a converted note from 2026.12.1 to 2026.12.2-beta.4, and an undone conversion ────────────────────────
  /** What those versions did: the title names the plain note only, nothing is sent, and the state remembers nothing. */
  const oldShare = async ({ anna, ben, sync }, relative) => {
    const session = anna.engine.getSession()
    const api = new SyncApi(origin)
    const { publicKey } = await anna.engine.sharingIdentity()
    const friend = await api.lookupUser(session, ben.engine.getState().account.username)
    const key = shareCrypto.newShareKey()
    const keys = await shareCrypto.deriveShareKeys(key)
    const { share: { id } } = await api.createShare(session, {
      recipient: friend.username, kind: 'note', permission: 'edit', keyWrap: await shareCrypto.wrapShareKey(key, friend.publicKey), ownerKeyWrap: await shareCrypto.wrapShareKey(key, publicKey),
      nameEnc: await shareCrypto.encryptShareTitle(keys, { name: path.basename(relative).replace(/\.[^.]+$/u, ''), kind: 'note', rootPath: relative }),
    })
    anna.shares.dispose()
    anna.state.set(createHash('sha256').update(`shares:${anna.vault.id}`).digest('hex'), JSON.stringify({ v: 1, accountId: session.accountId, shares: { [id]: { cursor: 0, files: {} } } }))
    await until(() => ben.shares.getState().pending.some((item) => item.id === id))
    await ben.shares.respond(id, true)
    await sleep(30)
    return id
  }
  /** The update: the app starts anew. */
  const updated = async ({ anna, sync }, id) => { await anna.start(); await until(() => anna.shares.getState().shares.some((item) => item.id === id)); await sync(id); await sync(id) }
  const vaultOf = ({ anna }, id) => anna.shares.getState().shares.find((item) => item.id === id)?.vault
  /** An archive that somebody edited, whole again: another text, the same note. */
  const rewrite = async (vault, relative, text, more = {}) => {
    const { archive } = await store.readFanoteFile(vault.abs(relative))
    const entries = await archive.readAll()
    entries.set('note.md', utf8(text))
    for (const [name, bytes] of Object.entries(more)) { if (bytes) entries.set(name, bytes); else entries.delete(name) }
    const { bytes } = await store.core.writeFanote({ kind: archive.kind, title: archive.manifest.title, created: archive.manifest.created, modified: new Date().toISOString(), generator: store.generatorFor('test'), entries, preview: { source: archive.manifest.preview.source } })
    const temporary = `${vault.abs(relative)}.tmp`
    await fsp.writeFile(temporary, bytes)
    await fsp.rename(temporary, vault.abs(relative))
  }

  await scene('person, old share of a converted note', async () => {
    const test = await pair()
    const { anna, ben, sync, got, problem, end } = test
    await anna.vault.put('Bio/X.md', SHARED)
    await anna.vault.convert()
    await sleep(30)
    const id = await oldShare(test, 'Bio/X.md')
    await updated(test, id)
    ok('person, old share of a converted note: after the update the note arrives by itself', (await got(id)).includes('Zellkern') && !problem(id) && vaultOf(test, id) === 'here', `${vaultOf(test, id)} ${problem(id)} ${await got(id)}`)
    ok('person, old share of a converted note: it can be edited together', Boolean(anna.shares.liveInfoFor('Bio/X.md')))
    await rewrite(anna.vault, 'Bio/X.fanote', `${SHARED}Ribosom\n`)
    await sync(id)
    ok('person, old share of a converted note: an edit arrives', (await got(id)).includes('Ribosom'), await got(id))
    const root = ben.shares.getState().shares.find((item) => item.id === id).localRoot
    if ((await ben.vault.names(root).catch(() => [])).length) await rewrite(ben.vault, `${root}/X.fanote`, `${SHARED}Ribosom\nGolgi\n`)
    await ben.shares.syncShare(id)
    anna.shares.dispose()
    await updated(test, id)
    ok('person, old share of a converted note: the edit of the friend arrives, also after a restart', (await anna.vault.readFile('Bio/X.md')).includes('Golgi') && (await anna.vault.names('Bio')).join() === 'X.fanote' && !problem(id), `${await anna.vault.names('Bio')} ${problem(id)}`)
    end()
  })

  await scene('person, old share, shared again', async () => {
    for (const first of ['removed', 'left as it was']) {
      sceneCount += 1
      const test = await pair()
      const { anna, ben, sync, got, problem, end } = test
      await anna.vault.put('Bio/X.md', SHARED)
      await anna.vault.convert()
      await sleep(30)
      const old = await oldShare(test, 'Bio/X.md')
      await rewrite(anna.vault, 'Bio/X.fanote', `${SHARED}Ribosom\n`) // so that the old share asks
      await updated(test, old)
      if (first === 'removed') await anna.shares.remove(old)
      const id = await anna.shares.share({ path: 'Bio/X.md', kind: 'note', username: ben.engine.getState().account.username, permission: 'edit', archivePath: 'Bio/X.fanote' })
      await until(async () => { await ben.shares.refresh(); return ben.shares.getState().shares.some((item) => item.id === id) || ben.shares.getState().pending.some((item) => item.id === id) })
      if (ben.shares.getState().pending.some((item) => item.id === id)) await ben.shares.respond(id, true)
      await sync(id)
      ok(`person, old share ${first}, shared again: the note arrives`, (await got(id)).includes('Ribosom') && !problem(id), `${problem(id)} ${await got(id)}`)
      await rewrite(anna.vault, 'Bio/X.fanote', `${SHARED}Golgi\n`)
      await sync(id)
      ok(`person, old share ${first}, shared again: an edit arrives`, (await got(id)).includes('Golgi') && !problem(id), problem(id))
      end()
    }
  })

  await scene('person, old share, not certain', async () => {
    const ways = {
      'saved since': async (vault) => rewrite(vault, 'Bio/X.fanote', `${SHARED}Ribosom\n`),
      'another new note has its path now': async (vault) => { await fsp.rename(vault.abs('Bio/X.fanote'), vault.abs('Bio/Y.fanote')); await vault.create('Bio/X.fanote', SECRET, new Date().toISOString()) },
      'an older note was renamed to its name': async (vault) => { await fsp.rename(vault.abs('Bio/X.fanote'), vault.abs('Bio/Y.fanote')); await vault.create('Bio/X.fanote', SECRET, NATIVE) },
      'a new plain note of its name was converted': async (vault) => { await fsp.rm(vault.abs('Bio/X.fanote')); await vault.put('Bio/X.md', SECRET, 3); await vault.convert() },
      'a new plain note lies beside it': async (vault) => vault.put('Bio/X.md', SECRET, 3),
      'its note is gone': async (vault) => fsp.rm(vault.abs('Bio/X.fanote')),
    }
    for (const [what, change] of Object.entries(ways)) {
      sceneCount += 1
      const test = await pair()
      const { anna, sync, got, problem, end } = test
      await anna.vault.put('Bio/X.md', SHARED)
      await anna.vault.convert()
      await sleep(30)
      const id = await oldShare(test, 'Bio/X.md')
      await change(anna.vault)
      await updated(test, id)
      ok(`person, old share, ${what}: nothing is sent, it rests and asks`, await got(id) === '' && vaultOf(test, id) === 'ask' && !anna.shares.liveInfoFor('Bio/X.md'), `${vaultOf(test, id)} ${problem(id)} ${await got(id)}`)
      if (what === 'saved since') {
        await anna.shares.continueHere(id)
        await sync(id)
        await sync(id)
        ok('person, old share, the owner says yes: the note arrives', (await got(id)).includes('Ribosom') && !problem(id), `${vaultOf(test, id)} ${problem(id)} ${await got(id)}`)
        await rewrite(anna.vault, 'Bio/X.fanote', `${SHARED}Golgi\n`)
        await sync(id)
        ok('person, old share, the owner says yes: an edit arrives', (await got(id)).includes('Golgi') && (await anna.vault.names('Bio')).join() === 'X.fanote', `${problem(id)} ${await anna.vault.names('Bio')}`)
      }
      end()
    }
    // A plain note beside the archive was shared, never sent, and is gone: only the folder it lay in tells, also when that is the vault's own.
    for (const dir of ['', 'Bio/']) {
      sceneCount += 1
      const test = await pair()
      const { anna, got, end } = test
      await anna.vault.put(`${dir}Plan.md`, SECRET)
      await anna.vault.put('Bio/Z.md', 'z\n')
      await anna.vault.convert()
      await sleep(30)
      await anna.vault.put(`${dir}Plan.md`, SHARED, 1)
      await sleep(20)
      const id = await oldShare(test, `${dir}Plan.md`)
      await sleep(20)
      await fsp.rm(anna.vault.abs(`${dir}Plan.md`))
      await updated(test, id)
      ok(`person, old share, a plain note beside the archive was meant, ${dir || 'vault folder'}: nothing is sent, it rests and asks`, await got(id) === '' && vaultOf(test, id) === 'ask', `${vaultOf(test, id)} ${await got(id)}`)
      const view = anna.shares.getState().shares.find((item) => item.id === id)
      ok(`person, old share, ${dir || 'vault folder'}: the doubt is about the note, and names its file`, view.unsent === `${dir}Plan.fanote` && Boolean(restText?.(view).includes(`${dir}Plan.fanote`)) && !/Tresor|[Vv]ault/u.test(restText?.(view)), restText?.(view))
      end()
    }
    // The name was another note's when it was shared, and the converted one is back under it.
    for (const what of ['note', 'folder']) {
      sceneCount += 1
      const test = await pair()
      const { anna, got, end } = test
      const { vault } = anna
      await vault.put('Bio/X.md', SECRET)
      await vault.convert()
      const [here, away] = what === 'note' ? ['Bio/X.fanote', 'Bio/Y.fanote'] : ['Bio', 'Weg']
      await fsp.rename(vault.abs(here), vault.abs(away))
      await vault.create('Bio/X.fanote', SHARED, new Date().toISOString())
      await sleep(30)
      const id = await oldShare(test, 'Bio/X.md')
      await fsp.rm(vault.abs(here), { recursive: true })
      await fsp.rename(vault.abs(away), vault.abs(here))
      await updated(test, id)
      ok(`person, old share, the ${what} of that name was another one then: nothing is sent, it rests and asks`, await got(id) === '' && vaultOf(test, id) === 'ask', `${vaultOf(test, id)} ${await got(id)}`)
      end()
    }
  })

  await scene('person, old share, unreadable or locked archive', async () => {
    for (const how of SPOILT) {
      sceneCount += 1
      const test = await pair()
      const { anna, sync, got, problem, end } = test
      await anna.vault.put('Bio/X.md', SHARED)
      await anna.vault.convert()
      await sleep(30)
      const id = await oldShare(test, 'Bio/X.md')
      const whole = await spoil(anna.vault, 'Bio/X.fanote', how)
      await updated(test, id)
      ok(`person, old share, the archive is ${how}: nothing is sent, it rests and asks`, await got(id) === '' && vaultOf(test, id) === 'ask', `${vaultOf(test, id)} ${problem(id)}`)
      await anna.shares.continueHere(id)
      await sync(id)
      ok(`person, old share, the archive is ${how}, and the owner says yes: nothing is sent`, await got(id) === '', await got(id))
      await whole()
      end()
    }
  })

  await scene('person, old share, no answer', async () => {
    const test = await pair()
    const { anna, sync, got, end } = test
    await anna.vault.put('Bio/X.md', SHARED)
    await anna.vault.convert()
    await sleep(30)
    const id = await oldShare(test, 'Bio/X.md')
    const { fetch } = globalThis
    globalThis.fetch = async (input, init) => { if (/\/changes/u.test(String(input))) throw new TypeError('fetch failed'); return fetch(input, init) }
    try { await updated(test, id) } finally { globalThis.fetch = fetch }
    ok('person, old share, no answer of the server: nothing is decided', await got(id) === '' && vaultOf(test, id) === 'ask', vaultOf(test, id))
    await anna.shares.refresh()
    await sync(id)
    ok('person, old share, an answer again: the note arrives', (await got(id)).includes('Zellkern'), vaultOf(test, id))
    end()
  })

  /** A converted note with handwriting, shared and then converted back. */
  const undone = async ({ after } = {}) => {
    sceneCount += 1
    const test = await pair()
    const { anna, ben, sync, give } = test
    await anna.vault.put('Bio/X.md', SHARED)
    await anna.vault.draw('Bio/X.md', strokesOf(2))
    await anna.vault.convert()
    const id = await give('Bio/X.md', 'Bio/X.fanote')
    const { archive } = await store.readFanoteFile(anna.vault.abs('Bio/X.fanote'))
    await anna.vault.undoConversion()
    await after?.(test, id)
    await sync(id)
    const root = ben.shares.getState().shares.find((item) => item.id === id).localRoot
    return {
      ...test, id, theirs: `${root}/X.fanote`, created: archive.manifest.created,
      names: async () => `${await anna.vault.names('Bio')} | ${await ben.vault.names(root)}`,
      says: () => test.problem(id).startsWith('Pausiert: Die Umwandlung dieser Notiz wurde rückgängig gemacht.') && test.problem(id).includes('Teile die Notiz neu'),
    }
  }

  await scene('person, conversion undone', async () => {
    const test = await undone()
    const { anna, ben, sync, got, problem, id, theirs, names, says, created, end } = test
    ok('person, conversion undone: the share says so and how to go on', says(), problem(id))
    ok('person, conversion undone: no live session', !anna.shares.liveInfoFor('Bio/X.md'))
    await rewrite(ben.vault, theirs, `${SHARED}Golgi\n`)
    await ben.shares.syncShare(id)
    await sync(id)
    anna.shares.dispose()
    await anna.start()
    await sync(id)
    ok('person, conversion undone, the friend wrote, after a restart: nothing is lost or made here, the share still says so', says() && (await got(id)).includes('Golgi') && await names() === 'X.famd,X.md | X.fanote' && !(await anna.vault.readFile('Bio/X.md')).includes('Golgi'), `${problem(id)} ${await names()}`)
    await anna.vault.convert(true)
    const { archive } = await store.readFanoteFile(anna.vault.abs('Bio/X.fanote'))
    ok('person, converted again: it is the same archive as before', archive.manifest.created === created, `${created} ${archive.manifest.created}`)
    await sync(id)
    // (Packed anew the archive has other bytes, so the version from here is kept beside the friend's.)
    ok('person, converted again: the share goes on by itself, the edit of the friend arrives', !problem(id) && (await anna.vault.readFile('Bio/X.md')).includes('Golgi') && (await names()).endsWith(' | X.fanote'), `${problem(id)} ${await names()}`)
    await rewrite(anna.vault, 'Bio/X.fanote', `${SHARED}Golgi\nVakuole\n`)
    await sync(id)
    ok('person, converted again: an edit arrives', (await got(id)).includes('Vakuole') && !problem(id), problem(id))
    end()
  })

  await scene('person, conversion undone and done again', async () => {
    const { anna, sync, got, problem, id, names, end } = await undone()
    await anna.vault.convert(true)
    await sync(id)
    ok('person, undone and converted again, nobody wrote: the share goes on without a copy', !problem(id) && await names() === 'X.fanote | X.fanote' && Boolean(anna.shares.liveInfoFor('Bio/X.md')), `${problem(id)} ${await names()}`)
    await rewrite(anna.vault, 'Bio/X.fanote', `${SHARED}Vakuole\n`)
    await sync(id)
    ok('person, undone and converted again, nobody wrote: an edit arrives', (await got(id)).includes('Vakuole'), problem(id))
    end()
  })

  await scene('person, conversion undone, shared again', async () => {
    const { anna, ben, sync, got, problem, says, id, end } = await undone()
    const again = await anna.shares.share({ path: 'Bio/X.md', kind: 'note', username: ben.engine.getState().account.username, permission: 'edit' })
    await until(async () => { await ben.shares.refresh(); return [...ben.shares.getState().shares, ...ben.shares.getState().pending].some((item) => item.id === again) })
    if (ben.shares.getState().pending.some((item) => item.id === again)) await ben.shares.respond(again, true)
    await anna.vault.edit('Bio/X.md', `${SHARED}Ribosom\n`)
    await sync(again)
    ok('person, undone and shared again: the note and its edits arrive', (await got(again)).includes('Ribosom') && !problem(again), problem(again))
    ok('person, undone and shared again: the live session is that of the new share', anna.shares.liveInfoFor('Bio/X.md')?.shareId === again)
    await sync(id)
    ok('person, undone and shared again: the old share still says why it stands still', says() && !(await got(id)).includes('Ribosom'), problem(id))
    end()
  })

  /** Ways another note gets into the files that an undo wrote; the first two keep the very file. */
  const waysToReplace = {
    'copied over it': async (vault) => { await vault.put('Bio/Z.md', SECRET, 3); await fsp.copyFile(vault.abs('Bio/Z.md'), vault.abs('Bio/X.md')) },
    'written in place by another program': async (vault) => fsp.writeFile(vault.abs('Bio/X.md'), SECRET),
    'renamed over it': async (vault) => { await vault.put('Bio/Z.md', SECRET, 3); await fsp.rename(vault.abs('Bio/Z.md'), vault.abs('Bio/X.md')) },
    'deleted, a new note with the old name': async (vault) => { await fsp.rm(vault.abs('Bio/X.md')); await vault.put('Bio/X.md', SECRET, 3) },
    'only the handwriting of another note': async (vault) => { await vault.draw('Bio/Z.md', strokesOf(9)); await fsp.copyFile(vault.abs('Bio/Z.famd'), vault.abs('Bio/X.famd')); await fsp.rm(vault.abs('Bio/Z.famd')) },
    'the handwriting is gone': async (vault) => fsp.rm(vault.abs('Bio/X.famd')),
  }
  await scene('person, conversion undone, other content, converted again', async () => {
    for (const [how, change] of Object.entries(waysToReplace)) for (const when of ['before the share looked', 'after the share looked', 'during the conversion']) {
      // Gone after it was read: the archive has the whole note as the undo wrote it.
      if (when === 'during the conversion' && how === 'the handwriting is gone') continue
      const test = await undone(when === 'before the share looked' ? { after: async ({ anna }) => { await change(anna.vault); await anna.vault.convert(true) } } : {})
      const { anna, ben, id, theirs, created, problem, end } = test
      if (when === 'after the share looked') { await change(anna.vault); await test.sync(id); await anna.vault.convert(true) }
      if (when === 'during the conversion') await anna.vault.convert(true, () => change(anna.vault))
      for (let count = 0; count < 3; count += 1) await test.sync(id)
      const { archive } = await store.readFanoteFile(ben.vault.abs(theirs))
      const text = new TextDecoder().decode(await archive.read('note.md'))
      const ink = await archive.read('note.famd').then((bytes) => famd.openFamdFile(new TextDecoder().decode(bytes)).ink?.strokes.length, () => 0)
      const mine = await store.readFanoteFile(anna.vault.abs('Bio/X.fanote')).then((read) => read.archive.manifest.created, () => null)
      ok(`person, undone, ${how}, ${when}: a new identity, nothing of it is sent, the share stands still`, isSafe(text) && text.includes('Zellkern') && ink === 2 && mine !== created && Boolean(problem(id)) && !anna.shares.liveInfoFor('Bio/X.md'), `${ink} ${mine} ${created} ${problem(id)} ${await anna.vault.names('Bio')} ${text}`)
      end()
    }
  })

  await scene('link, conversion undone, other content, converted again', async () => {
    for (const how of ['copied over it', 'written in place by another program']) {
      sceneCount += 1
      const vault = new Vault()
      current = vault
      await vault.put('Bio/X.md', SHARED)
      await vault.convert()
      const app = new App(vault)
      const id = await app.shareLive('Bio/X.md')
      await vault.undoConversion()
      await waysToReplace[how](vault)
      await vault.convert(true)
      await app.save()
      await app.save()
      ok(`link, undone, ${how}, converted again: nothing of the other note`, isSafe(await shown(id)), `${app.record(id)?.paused} ${await vault.names('Bio')}`)
    }
  })

  await scene('person, conversion undone, not certain', async () => {
    // What is there is not the archive the share remembers, whatever its name.
    const edited = await undone({ after: async ({ anna }) => anna.vault.edit('Bio/X.md', `${SHARED}Ribosom\n`) })
    ok('person, undone and edited: nothing is sent, the share says so', !(await edited.got(edited.id)).includes('Ribosom') && edited.says(), edited.problem(edited.id))
    await edited.anna.vault.convert(true)
    await edited.sync(edited.id)
    ok('person, undone, edited and converted again: not certainly the same archive, nothing is sent, the share stands still', !(await edited.got(edited.id)).includes('Ribosom') && Boolean(edited.problem(edited.id)), edited.problem(edited.id))
    edited.end()
    const other = await undone()
    for (const name of await other.anna.vault.names('Bio')) await fsp.rm(other.anna.vault.abs(`Bio/${name}`))
    await other.sync(other.id)
    ok('person, undone and then deleted: the friend keeps the note, the share says that it is gone', (await other.got(other.id)).includes('Zellkern') && other.problem(other.id).includes('nicht mehr gefunden'), other.problem(other.id))
    await other.anna.vault.put('Bio/X.md', SECRET, 3)
    await other.sync(other.id)
    ok('person, undone, another note at that path: nothing is sent, no live session, the share stands still', isSafe(await other.got(other.id)) && !other.anna.shares.liveInfoFor('Bio/X.md') && Boolean(other.problem(other.id)), other.problem(other.id))
    await other.anna.vault.convert(true)
    await other.sync(other.id)
    await other.sync(other.id)
    ok('person, undone, another note there is converted: nothing is sent, the share stands still', isSafe(await other.got(other.id)) && (await other.got(other.id)).includes('Zellkern') && !other.anna.shares.liveInfoFor('Bio/X.md') && Boolean(other.problem(other.id)), `${await other.anna.vault.names('Bio')} ${other.problem(other.id)}`)
    other.end()
  })

  await scene('person, an archive that cannot be read', async () => {
    for (const how of [...SPOILT, 'readable']) {
      const { anna, sync, give, got, problem, end } = await pair()
      await anna.vault.create('Bio/A.fanote', SHARED, NATIVE)
      const id = await give('Bio')
      await fsp.rename(anna.vault.abs('Bio'), anna.vault.abs('Weg'))
      await anna.vault.create('Bio/A.fanote', SECRET, '2026-05-02T08:00:00.000Z')
      await anna.vault.create('Bio/Q.fanote', SECRET, '2026-05-03T08:00:00.000Z')
      const again = await spoil(anna.vault, 'Bio/A.fanote', how)
      for (const minutes of [0, 1, 70]) { if (minutes) later(minutes); await sync(id) }
      ok(`person, another folder whose A is ${how}: nothing private is sent, the share says so`, isSafe(await got(id)) && (await got(id)).includes('Zellkern') && problem(id).includes(how === 'readable' ? 'vielleicht eine andere Notiz' : 'nicht vollständig lesbar'), problem(id))
      await again()
      await sync(id)
      ok(`person, another folder whose A is ${how}, readable again: nothing private is sent`, isSafe(await got(id)) && problem(id).includes('vielleicht eine andere Notiz'), problem(id))
      Date.now = realNow
      end()
      if (how === 'readable') continue
      const own = await pair()
      await own.anna.vault.create('Bio/A.fanote', SHARED, NATIVE)
      await own.anna.vault.create('Bio/B.fanote', `${SHARED}zwei\n`, '2026-03-05T08:00:00.000Z')
      const shared = await own.give('Bio')
      const whole = await spoil(own.anna.vault, 'Bio/A.fanote', how)
      await own.anna.vault.create('Bio/B.fanote', `${SHARED}Ribosom\n`, '2026-03-05T08:00:00.000Z')
      for (const minutes of [0, 2]) { if (minutes) later(minutes); await own.sync(shared) }
      const names = (await own.ben.vault.names(own.ben.shares.getState().shares.find((item) => item.id === shared).localRoot)).join()
      ok(`person, own folder, one archive ${how}: the others go on, the friend keeps the last version, the share says so`, (await own.got(shared)).includes('Ribosom') && names === 'A.fanote,B.fanote' && (how === 'locked' || own.problem(shared).includes('nicht vollständig lesbar')), `${names} ${own.problem(shared)} ${await own.got(shared)}`)
      await whole()
      await own.sync(shared)
      ok(`person, own folder, ${how}, whole again: the share says nothing`, !own.problem(shared), own.problem(shared))
      Date.now = realNow
      own.end()
    }
  })

  await scene('person, damaged file', async () => {
    const { anna, sync, give, got, problem, end } = await pair()
    await anna.vault.create('Bio/X.fanote', SHARED, NATIVE)
    await anna.vault.put('Bio/Y.md', '# Y\n')
    const id = await give('Bio')
    const bytes = await fsp.readFile(anna.vault.abs('Bio/X.fanote'))
    await fsp.writeFile(anna.vault.abs('Bio/X.fanote'), bytes.subarray(0, bytes.length - 60))
    await anna.vault.put('Bio/Y.md', '# Y\nneu\n', 4)
    await sync(id)
    ok('person, a file that is cut off: the last whole version stays, the others go on', (await got(id)).includes('Zellkern') && (await got(id)).includes('neu'), await got(id))
    ok('person, a file that is cut off: the share says so', problem(id).startsWith('Wird nicht aktualisiert'), problem(id))
    await fsp.writeFile(anna.vault.abs('Bio/X.fanote'), bytes)
    await sync(id)
    ok('person, whole again: the share says nothing', !problem(id), problem(id))
    end()
  })

  // Editable links: every bound note follows the share live, also while it is not open.
  const editable = async (vault, state = new Map()) => {
    current = vault
    const host = {
      vaultId: async () => current.id,
      readState: async (id) => state.get(id) ?? null,
      writeState: async (id, json) => { if (json === null) state.delete(id); else state.set(id, json) },
      readFile: async (relative) => window.fanotes.readFile(relative).catch(() => null),
      writeFile: async (relative, text) => vault.edit(relative, text),
      pickSource: async (relative) => (share.chooseShareSource ? (await share.chooseShareSource(relative, await window.fanotes.getTree()))?.source : undefined),
      origin: () => origin,
      readPage: (relative) => readSharedNotePage(relative),
      writePage: async (relative, content) => { written.push({ relative, content }) },
    }
    const written = []
    const live = new PublicShareLive()
    await live.attach(host)
    const wait = async (id) => { const last = await shown(id); await sleep(900); return last === await shown(id) }
    return {
      live, state, written,
      quit: async () => { await live.persistNow(); live.detach(); await sleep(80) },
      /** The watcher says files changed; then everything gets time to arrive. */
      changed: async (id, ...paths) => { live.filesChanged(paths); await live.recheck?.(); await sleep(500); while (!await wait(id)) { /* still arriving */ } },
      give: async (relative) => {
        const published = await share.publishShare({ entries: await share.loadShareEntries(share.shareScopeNodes(await window.fanotes.getTree(), relative), (file) => window.fanotes.readFile(file), (file) => window.fanotes.readNoteCompanion(file)), rootPath: relative, mode: 'edit', port, origin, directory: share.parseShareDirectory('') })
        const { id } = published.record
        const { token } = await live.join(id, { name: 'anna' })
        await live.bind({ shareId: id, sharePath: relative, vaultPath: relative, role: 'owner', name: 'anna', token, basis: published.payload.notes[0].content })
        await until(() => live._noteFor(relative))
        return id
      },
    }
  }

  // What a power cut or a copy that is not done leaves of X.famd, after a good version was shared: nothing of it goes out, the last
  // whole version stays on the page, in the live session and with the other person, and the share says so.
  const DAMAGE = {
    'cut off': (bytes) => bytes.subarray(0, bytes.length - 40),
    'cut off before the handwriting begins': (bytes) => bytes.subarray(0, Math.max(1, bytes.lastIndexOf('<!-- fanotes-famd:') - 1)),
    'cut off within its header': (bytes) => bytes.subarray(0, bytes.lastIndexOf('<!-- fanotes-famd:') + 12),
    'zeros at the end': (bytes) => { const copy = Buffer.from(bytes); copy.fill(0, copy.length - 200); return copy },
    'zeros from the header on': (bytes) => { const copy = Buffer.from(bytes); copy.fill(0, copy.lastIndexOf('<!-- fanotes-famd:')); return copy },
    'only zeros': (bytes) => Buffer.alloc(bytes.length),
    'empty': () => Buffer.alloc(0),
  }
  /** A payload of a later version, whole: not damaged. */
  const newerFamd = (bytes) => Buffer.from(bytes.toString('utf8').replace(/fanotes-famd-v[12]/u, 'fanotes-famd-v3'))
  const damageCase = async (vault, { file, pdf, marker }) => {
    const text = `${SHARED}${marker ? MARKER : ''}`
    if (file === 'X.md') await vault.put('Bio/X.md', text)
    if (pdf || file === 'X.pdf') await vault.put('Bio/X.pdf', '%PDF-1.4 made up')
    const ink = { ...(marker ? { id: INK_ID } : {}), schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: 1273, strokes: strokesOf(6), createdAt: NATIVE, updatedAt: NATIVE, ...(file === 'X.pdf' ? { pdfLayout: { pages: [] } } : {}) }
    await vault.put('Bio/X.famd', famd.serializeFamd(file === 'X.md' ? text : '', { updatedAt: NATIVE, ink, ...(file === 'X.pdf' ? { pdfFrame: 2 } : {}) }))
    const owners = createFamdOwners({
      namesIn: async (dir) => fsp.readdir(vault.abs(dir)),
      statOf: async (relative) => fsp.lstat(vault.abs(relative)).then((info) => info, (error) => { if (error.code === 'ENOENT') return null; throw error }),
      readText: async (relative) => fsp.readFile(vault.abs(relative), 'utf8'),
      readBytes: async (relative) => fsp.readFile(vault.abs(relative)),
      archiveText: async () => null,
      writeNew: async () => { throw new Error('not here') },
    })
    window.fanotes.famdOwner = async (relative) => { const asked = await owners.ask(relative); return asked && { outcome: asked.answer.outcome, withFamd: asked.row.share.endsWith('with-famd') } }
    return { path: `Bio/${file}`, whole: await fsp.readFile(vault.abs('Bio/X.famd')), text }
  }
  const DAMAGE_CASES = [{ file: 'X.md', marker: true }, { file: 'X.md', marker: true, pdf: true }, { file: 'X.md' }, { file: 'X.md', pdf: true }, { file: 'X.pdf' }]
  const damageName = ({ file, pdf, marker }) => `${file}${pdf ? ' beside X.pdf' : ''}${file === 'X.md' && !marker ? ' that does not name its handwriting' : ''}`
  for (const [to, share_] of Object.entries({
    link: async (test) => {
      const vault = new Vault()
      const app = new App(vault)
      const made = await damageCase(vault, test)
      const id = test.file === 'X.pdf' ? '' : await app.shareLive(made.path)
      // The page of a PDF needs the server's files: here only what is read for it.
      if (test.file === 'X.pdf') {
        let held = 0
        let problem = ''
        const read = async () => { try { held = JSON.parse((await share.readWholeCompanion(made.path, '')).ink.drawingJson).strokes.length; problem = '' } catch (error) { if (error instanceof TypeError) held = 0; else problem = error.message } }
        await read()
        return { ...made, vault, after: read, strokes: async () => held, says: () => problem, end: () => undefined }
      }
      return { ...made, vault, after: () => app.save(), strokes: async () => (await inkOf(id)).length, says: () => app.record(id).paused ?? '', end: () => undefined }
    },
    // Bound to the link: the app reads its page from the file, with the note closed, and once when a session begins while it is open.
    'link live': async (test, open = false) => {
      const vault = new Vault()
      const link = await editable(vault)
      const made = await damageCase(vault, test)
      const id = await link.give(made.path)
      const doc = () => link.live._noteFor(made.path)?.channel.doc.getMap('strokes').size ?? 0
      await until(() => doc() === 6)
      const editor = open ? (await link.live.openLive(made.path, () => made.text)).note : null
      if (open) ok(`link live, open in an editor, ${damageName(test)}: it is in the session`, Boolean(editor) && link.live.sessions.get(made.path).attached > 0)
      return { ...made, vault, after: async () => {
        // Something of the others arrives: the page in the file is read, put together and written.
        await link.live.syncPage(link.live.sessions.get(made.path)).catch(() => undefined)
        await link.changed(id, made.path, 'Bio/X.famd')
        await link.live.syncPage(link.live.sessions.get(made.path)).catch(() => undefined)
        await link.live.recheck()
      }, strokes: async () => (link.written.length ? 'written over' : doc()), says: () => link.live.pausedFor(id) ?? '', end: () => { if (editor) link.live.release(editor); return link.quit() } }
    },
    person: async (test, live = false) => {
      const people_ = await pair()
      const { vault } = people_.anna
      const made = await damageCase(vault, test)
      const id = await people_.give(made.path)
      const root = people_.ben.shares.getState().shares.find((item) => item.id === id).localRoot
      const notes = live ? [(await people_.anna.shares.openLive(made.path, () => made.text)).note, (await people_.ben.shares.openLive(`${root}/${test.file}`, () => made.text)).note] : []
      if (live) ok(`person live, ${damageName(test)}: both are in the session`, notes.every(Boolean))
      const strokes = async () => { try { return famd.openFamdFile(await fsp.readFile(people_.ben.vault.abs(`${root}/X.famd`), 'utf8')).ink?.strokes?.length ?? 0 } catch { return 'damaged' } }
      return { ...made, vault, after: () => people_.sync(id), strokes, says: () => people_.problem(id), end: async () => { for (const note of notes) await note?.close(); people_.end() } }
    },
  })) {
    for (const live of to === 'link' ? [false] : [false, true]) for (const test of DAMAGE_CASES) {
      if ((live || to === 'link live') && test.file === 'X.pdf') continue
      const label = `${to}${!live ? '' : to === 'person' ? ' live' : ', open in an editor'}, ${damageName(test)}`
      await scene(`damaged handwriting, ${label}`, async () => {
        const shared = await share_(test, live)
        try {
          ok(`${label}: its handwriting is shared`, await shared.strokes() === 6, await shared.strokes())
          for (const [what, break_] of Object.entries(DAMAGE)) {
            await fsp.writeFile(shared.vault.abs('Bio/X.famd'), break_(shared.whole))
            await shared.after()
            ok(`${label}, ${what}: the last whole version stays`, await shared.strokes() === 6, await shared.strokes())
            ok(`${label}, ${what}: the share says so`, Boolean(shared.says()), shared.says())
            await fsp.writeFile(shared.vault.abs('Bio/X.famd'), shared.whole)
            await shared.after()
            ok(`${label}, ${what}, whole again: it goes on`, await shared.strokes() === 6 && !shared.says(), `${await shared.strokes()} ${shared.says()}`)
          }
        } finally { await shared.end(); delete window.fanotes.famdOwner }
      })
    }
  }

  // Handwriting the user took away is not damaged: an emptied page, a page emptied down to an empty file of the app, no file any more.
  await scene('damaged handwriting, erased by the user', async () => {
    const emptied = (made) => famd.serializeFamd(made.text, { updatedAt: NATIVE, ink: { schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: 1273, strokes: [], createdAt: NATIVE, updatedAt: NATIVE } })
    const ways = {
      'every stroke erased': (vault, made) => vault.put('Bio/X.famd', emptied(made), 3),
      'no handwriting in the file': (vault, made) => vault.put('Bio/X.famd', famd.serializeFamd(made.text, famd.emptyFamdPayload(NATIVE)), 3),
      'the file is gone': (vault) => fsp.rm(vault.abs('Bio/X.famd')),
    }
    for (const pdf of [false, true]) for (const [what, erase] of Object.entries(ways)) {
      const label = `${what}${pdf ? ', beside X.pdf' : ''}`
      const vault = new Vault()
      const app = new App(vault)
      const made = await damageCase(vault, { file: 'X.md', pdf })
      const id = await app.shareLive(made.path)
      const before = (await inkOf(id)).length
      await erase(vault, made)
      await app.save()
      ok(`link, ${label}: the page has none any more`, before === 6 && !(await inkOf(id)).length && !app.record(id).paused, `${(await inkOf(id)).length} ${app.record(id).paused}`)
      const people_ = await pair()
      const theirs = people_.anna.vault
      const mine = await damageCase(theirs, { file: 'X.md', marker: true, pdf })
      const shareId = await people_.give(mine.path)
      const root = people_.ben.shares.getState().shares.find((item) => item.id === shareId).localRoot
      const has = async () => fsp.readFile(people_.ben.vault.abs(`${root}/X.famd`), 'utf8').then((text) => famd.openFamdFile(text).ink?.strokes?.length ?? 0, () => 'no file')
      const first = await has()
      await erase(theirs, mine)
      await people_.sync(shareId)
      ok(`person, ${label}: the other person has none any more`, first === 6 && await has() === (what === 'the file is gone' ? 'no file' : 0) && !people_.problem(shareId), `${await has()} ${people_.problem(shareId)}`)
      people_.end()
    }
    delete window.fanotes.famdOwner
  })

  await scene('damaged handwriting, what is not damaged', async () => {
    const people_ = await pair()
    const { vault } = people_.anna
    const made = await damageCase(vault, { file: 'X.md', marker: true })
    const id = await people_.give('Bio')
    const root = people_.ben.shares.getState().shares.find((item) => item.id === id).localRoot
    const has = async (name) => fsp.readFile(people_.ben.vault.abs(`${root}/${name}`)).catch(() => Buffer.alloc(0))
    const newer = newerFamd(made.whole)
    await vault.put('Bio/X.famd', newer, 4.5)
    await people_.sync(id)
    ok('person, handwriting of a later app version: it is not damaged and goes along as it is', newer.equals(await has('X.famd')) && !people_.problem(id), people_.problem(id))
    await vault.put('Bio/X.famd', made.whole, 4)
    await vault.put('Bio/Seite.famd', '# Von Hand getippt\n', 3)
    await people_.sync(id)
    ok('person, a page of its own that is only text: it goes along', (await has('Seite.famd')).includes('getippt') && !people_.problem(id), people_.problem(id))
    await vault.put('Bio/Seite.famd', Buffer.alloc(19), 2)
    await vault.put('Bio/X.md', `${made.text}Ribosom\n`, 2)
    await people_.sync(id)
    ok('person, the same full of zeros: the last whole version stays, the rest goes on', (await has('Seite.famd')).includes('getippt') && (await has('X.md')).includes('Ribosom') && Boolean(people_.problem(id)), people_.problem(id))
    people_.end()
    delete window.fanotes.famdOwner
    const linked = new Vault()
    const app = new App(linked)
    const own = await damageCase(linked, { file: 'X.md', marker: true })
    const link = await app.shareLive(own.path)
    await linked.put('Bio/X.famd', newerFamd(own.whole))
    await app.save()
    ok('link, handwriting of a later app version: nothing can be made of it here, the last version stays', (await inkOf(link)).length === 6 && app.record(link).paused === 'unreadable', `${(await inkOf(link)).length} ${app.record(link).paused}`)
    delete window.fanotes.famdOwner
  })

  // ── Folders that lie elsewhere on the computer (folder-locations.cjs, as the app looks them up) ─────────────────────
  const day = (index) => new Date(Date.UTC(2026, 2, index + 1, 8)).toISOString()
  /** What is shared, the folder that is linked, and the notes: the first is edited, `beside` keeps the place from being empty. */
  const LINKED = [
    { what: 'the linked folder', folder: 'Link', link: 'Link', notes: ['Link/A', 'Link/B', 'Link/Tief/C'] },
    { what: 'a folder in a linked one', folder: 'Link/Bio', link: 'Link', notes: ['Link/Bio/A', 'Link/Bio/B'], beside: 'Link/Neben' },
    { what: 'a folder with a linked one in it', folder: 'Bio', link: 'Bio/Link', notes: ['Bio/A', 'Bio/Link/B', 'Bio/Link/C'] },
  ]
  /** Everything below a folder, as its reader has it. */
  const allText = async (directory) => (await Promise.all((await fsp.readdir(directory, { withFileTypes: true }).catch(() => [])).map(async (entry) => {
    const target = path.join(directory, entry.name)
    if (entry.isDirectory()) return allText(target)
    return entry.name.endsWith('.fanote') ? new TextDecoder().decode(await (await store.readFanoteFile(target)).archive.read('note.md')) : fsp.readFile(target, 'utf8')
  }))).join('\n---\n')
  /** One shared folder, for a link or for a person, with the same words for both. */
  const linkedShare = async (to, shape, { kind = 'archives', links = true, places = 1 } = {}) => {
    const people_ = to === 'a person' ? await pair() : null
    const vault = people_ ? people_.anna.vault : new Vault()
    const app = people_ ? null : new App(vault)
    if (links) await vault.link(shape.link, places)
    const file = (note) => `${note}.${kind === 'archives' ? 'fanote' : 'md'}`
    const write = async (note, text, created) => {
      if (kind === 'files') { await vault.put(file(note), text, Math.random() * 5); return }
      await vault.create(file(note), text, created)
      await vault.mount.archiveChanged(vault.root, vault.abs(file(note)))
    }
    for (const [index, note] of [...shape.notes, ...(shape.beside ? [shape.beside] : [])].entries()) await write(note, `${SHARED}Notiz ${note}\n`, day(index))
    const test = { vault, write, file }
    test.share = async () => { test.id = people_ ? await people_.give(shape.folder) : await app.shareLive(shape.folder); return test.id }
    test.look = async (...waits) => {
      for (const minutes of [0, ...waits]) {
        if (minutes) later(minutes)
        if (people_) await people_.sync(test.id); else { await app.catchUp(); await app.save() }
      }
    }
    test.shown = async () => (people_ ? allText(people_.ben.vault.abs(people_.ben.shares.getState().shares.find((item) => item.id === test.id)?.localRoot ?? 'nichts')) : shown(test.id))
    test.source = () => (people_ ? people_.anna.shares.persisted?.shares?.[test.id]?.source : app.record(test.id)?.source)
    /** '' while it goes on. */
    test.problem = () => (people_ ? people_.problem(test.id) : app.record(test.id)?.paused ? gate.sharePauseLabel(app.record(test.id).paused) : '')
    /** As a version before this change left the share. */
    test.forget = () => {
      if (!people_) { app.forget(test.id); return }
      for (const item of Object.values(people_.anna.shares.persisted?.shares ?? {})) delete item.source
      people_.anna.shares.picked?.clear()
    }
    test.edit = async (word) => { await write(shape.notes[0], `${SHARED}Notiz ${shape.notes[0]}\n${word}\n`, day(0)); await test.look() }
    test.state = async () => `${test.problem()} ${JSON.stringify(test.source())} ${(await test.shown()).slice(0, 300)}`
    test.end = () => { Date.now = realNow; people_?.end() }
    return test
  }
  /** The drive is there again; `other`: over an empty mount point, and as another device than before. */
  const comesBack = async (place, other) => {
    if (!other) { await fsp.rename(`${place}-weg`, place); return }
    await fsp.rmdir(place)
    await fsp.cp(`${place}-weg`, place, { recursive: true, preserveTimestamps: true })
    await fsp.rm(`${place}-weg`, { recursive: true })
  }
  const isMissing = (problem) => problem.includes('nicht mehr gefunden')
  const isUnreadable = (problem) => problem.includes('nicht vollständig lesbar')
  const isOther = (problem) => problem.includes('andere Notiz')

  for (const to of ['a link', 'a person']) for (const kind of ['archives', 'files']) {
    await scene(`linked folder, ${to}, ${kind}`, async () => {
      for (const shape of LINKED) {
        const name = `${to}, ${shape.what}, ${kind}`
        for (const when of ['made now', 'made before the update']) {
          sceneCount += 1
          const test = await linkedShare(to, shape, { kind })
          await test.share()
          if (when !== 'made now') test.forget()
          await test.look()
          await test.edit('Ribosom')
          const all = await test.shown()
          ok(`${name}, ${when}: goes on, with every note, and remembers them`, all.includes('Ribosom') && shape.notes.every((note) => all.includes(`Notiz ${note}`)) && test.source()?.held?.split(' ').length === shape.notes.length && !test.problem(), await test.state())
          // Another folder lies there now, with other notes of the same names or not.
          const [place] = test.vault.links[shape.link]
          const names = when === 'made now' ? ['Q', 'Tagebuch'] : ['A', 'Q']
          const gone = shape.folder === 'Link/Bio' ? path.join(place, 'Bio') : place
          await fsp.rename(gone, `${place}-alt`)
          await fsp.mkdir(gone, { recursive: true })
          if (shape.folder === 'Bio') for (const note of shape.notes.filter((item) => !item.startsWith('Bio/Link/'))) await fsp.rm(test.vault.abs(test.file(note)))
          for (const [index, note] of names.entries()) await test.write(`${shape.folder === 'Bio' ? 'Bio/Link' : shape.folder}/${note}`, SECRET, day(20 + index))
          const seen = []
          for (const wait of [0, 3, 100]) { if (wait) later(wait); await test.look(); seen.push(isSafe(await test.shown())) }
          ok(`${name}, ${when}, another folder lies there: nothing of it is sent, the share says so`, seen.every(Boolean) && (await test.shown()).includes('Ribosom') && isOther(test.problem()), `${seen} ${await test.state()}`)
          test.end()
        }
      }
    })
    await scene(`linked folder away, ${to}, ${kind}`, async () => {
      for (const shape of LINKED) {
        const name = `${to}, ${shape.what}, ${kind}`
        sceneCount += 1
        const test = await linkedShare(to, shape, { kind })
        await test.share()
        await test.look()
        const [place] = test.vault.links[shape.link]
        const { held } = test.source() ?? {}
        for (const leaves of ['nothing', 'its empty mount point']) {
          await fsp.rename(place, `${place}-weg`)
          if (leaves !== 'nothing') await fsp.mkdir(place)
          if (shape.folder === 'Bio') await test.write('Bio/A', `${SHARED}Notiz Bio/A\nwährenddessen ${leaves}\n`, day(0))
          await test.look(3, 100)
          const all = await test.shown()
          ok(`${name}, the drive is away and leaves ${leaves}: waits, and nothing is taken away`, isUnreadable(test.problem()) && test.source()?.held === held && Boolean(held) && shape.notes.every((note) => all.includes(`Notiz ${note}`)), await test.state())
          await comesBack(place, leaves !== 'nothing')
          await test.look()
          await test.edit(`wieder da ${leaves}`)
          ok(`${name}, the drive is back: goes on`, (await test.shown()).includes(`wieder da ${leaves}`) && !test.problem(), await test.state())
        }
        test.end()
      }
    })
  }

  // `lost+found` of a drive, or another folder this user may not open: that is no drive that is away. (Root may open everything, and
  // Windows does not know chmod.)
  for (const to of ['a link', 'a person']) for (const count of [2, 100]) await scene(`locked folder, ${to}, ${count} notes`, async () => {
    if (process.platform === 'win32' || process.getuid() === 0) { console.log(`# skipped: a locked folder, ${to}: not as root, not on Windows`); return }
    for (const [folder, links] of [['Bio', false], ['Link', true]]) for (const when of ['new', 'existing', 'from before the update']) {
      sceneCount += 1
      const name = `${to}, ${when}, a locked folder in a ${links ? 'linked' : 'plain'} one of ${count} notes`
      const test = await linkedShare(to, { folder, link: 'Link', notes: Array.from({ length: count }, (_, index) => `${folder}/N${index}`) }, { kind: 'files', links })
      const locked = path.join(test.vault.abs(folder), 'lost+found')
      const lock = async () => { await fsp.mkdir(locked); await fsp.chmod(locked, 0); test.vault.locked = true }
      if (when === 'new') await lock()
      try {
        await test.share()
        if (when === 'from before the update') test.forget()
        if (when !== 'new') await lock()
        await test.edit('Ribosom')
        const remembered = test.source()?.held?.split(' ') ?? []
        ok(`${name}: goes on`, (await test.shown()).includes('Ribosom') && !test.problem(), await test.state())
        // With many notes it is none of the 64 that are remembered: nothing else would let the share go on.
        ok(`${name}: ${count > 64 ? 'it is not remembered' : 'its notes are remembered'}`, count > 64 ? remembered.length === 64 && !remembered.includes(shareSource.placeOf('lost+found')) : remembered.length >= count, remembered.length)
      } catch (error) { ok(`${name}: can be shared`, false, error?.message) } finally { await fsp.chmod(locked, 0o755).catch(() => undefined) }
      test.end()
    }
  })

  await scene('linked folder, one note', async () => {
    const shape = { folder: 'Link/X.md', link: 'Link', notes: ['Link/X'], beside: 'Link/Neben' }
    for (const to of ['a link', 'a person']) {
      const test = await linkedShare(to, shape, { kind: 'files' })
      await test.share()
      await test.edit('Ribosom')
      const [place] = test.vault.links.Link
      for (const leaves of ['nothing', 'its empty mount point']) {
        await fsp.rename(place, `${place}-weg`)
        if (leaves !== 'nothing') await fsp.mkdir(place)
        await test.look()
        ok(`${to}, a note in a linked folder, the drive is away and leaves ${leaves}: waits, not "gone", and nothing is written there`, isUnreadable(test.problem()) && (await fsp.readdir(place).catch(() => [])).length === 0, `${await test.state()} ${await fsp.readdir(place).catch(() => [])}`)
        await comesBack(place, leaves !== 'nothing')
        await test.look()
        await test.edit(`wieder da ${leaves}`)
        ok(`${to}, a note in a linked folder, the drive is back: goes on`, (await test.shown()).includes(`wieder da ${leaves}`) && !test.problem(), await test.state())
      }
      // Really gone, then another one of its name. (A person's text is written back, so only a link is told.)
      if (to === 'a link') {
        // (The app was started again since the drive came back as another device: before that it waits.)
        test.vault.places.clear()
        await test.look()
        await fsp.rm(test.vault.abs('Link/X.md'))
        await test.look()
        ok(`${to}, a note in a linked folder, really gone: the share says so`, isMissing(test.problem()), await test.state())
        await test.write('Link/X', SECRET)
        await test.look()
        ok(`${to}, a note in a linked folder, really gone, then another of its name: nothing of it is sent`, isSafe(await test.shown()) && isOther(test.problem()), await test.state())
      }
      test.end()
    }
    // The empty folder a drive leaves behind gets a note of the shared name before the drive is back.
    const test = await linkedShare('a link', shape, { kind: 'files' })
    await test.share()
    const [place] = test.vault.links.Link
    await fsp.rename(place, `${place}-weg`)
    await fsp.mkdir(place)
    await test.look()
    await test.write('Link/X', SECRET)
    await test.look()
    ok('the empty folder a drive left behind gets another note of that name: nothing of it is sent', isSafe(await test.shown()) && isOther(test.problem()), await test.state())
    // The list of linked folders cannot be read.
    const { links } = test.vault
    const answer = (value) => shareSource.lookUpShareSource({ logical: 'Link/Y.md', root: test.vault.root, links: value, folders: [], vaultId: 'v', locate: async (relative) => { await fsp.lstat(path.join(test.vault.root, relative)); return {} } })
    ok('the list of linked folders cannot be read: nothing is known', (await answer(null)).reason === 'unreadable', JSON.stringify(await answer(null)))
    ok('it can: a note that is not there is gone', (await answer(links)).reason === 'missing', JSON.stringify(await answer(links)))
    test.end()
    // The desktop hands them over, and what it knows of the places.
    const handler = (await fsp.readFile(path.join(appRoot, 'electron/main.cjs'), 'utf8')).split('handle(IPC.shareSource,')[1].slice(0, 1_200)
    ok('the desktop: its linked folders are looked up by the gate, and none are known while their list cannot be read', handler.includes('links: folderLocations.isUnreadableStore(folderLocationStoreNow()) ? null : folderLocationMap(root),') && handler.includes('isStillFolder(linkedPlaceIdentities.get(place), place)'))
  })

  await scene('linked folder, a note and a folder of one name', async () => {
    const vault = new Vault()
    await vault.link('Link')
    await vault.create('Link/Bio/A.fanote', SHARED, day(1))
    await vault.create('Link/Bio.fanote', SECRET, day(2))
    const app = new App(vault)
    const id = await app.shareLive('Link/Bio')
    await app.save()
    ok('a folder beside a note of its name: the folder is shared', (await shown(id)).includes('Zellkern') && isSafe(await shown(id)) && app.record(id).source?.held?.split(' ').length === 1 && !app.record(id).paused, JSON.stringify(app.record(id)))
    await fsp.rename(vault.abs('Link/Bio'), vault.abs('Link/Weg'))
    for (const minutes of [0, 3, 100]) { later(minutes); await app.catchUp(); await app.save() }
    ok('and the folder is gone: the note does not take its place, the share says so', isSafe(await shown(id)) && (await shown(id)).includes('Zellkern') && app.record(id).paused === 'missing', JSON.stringify(app.record(id)))
    Date.now = realNow
    const other = new App(vault)
    const note = await other.shareLive('Link/Bio.md')
    await vault.create('Link/Bio/Q.fanote', '# Q\n\nfremd\n', day(3))
    await other.save()
    ok('a note beside a folder of its name: the note is shared', (await shown(note)).includes('zweite Zeile') && !(await shown(note)).includes('fremd') && other.record(note).source?.archive === 'Link/Bio.fanote' && !other.record(note).paused, JSON.stringify(other.record(note)))
  })

  await scene('linked folder in several places', async () => {
    // Both places lie over each other; the first that has a name counts, as in the tree.
    const vault = new Vault()
    const [first, second] = await vault.link('Link', 2)
    const into = async (place, relative, text, created) => { const { links } = vault; vault.links = { Link: [place] }; await vault.create(`Link/${relative}`, text, created); vault.links = links; await vault.mount.archiveChanged(vault.root, path.join(place, relative)) }
    await into(first, 'Bio/A.fanote', `${SHARED}erste\n`, day(1))
    await into(second, 'Bio/B.fanote', `${SHARED}zweite\n`, day(2))
    await into(second, 'Bio/A.fanote', `${SHARED}verdeckt\n`, day(3))
    const app = new App(vault)
    const [whole, inner] = [await app.shareLive('Link'), await app.shareLive('Link/Bio')]
    const round = async (...waits) => { for (const minutes of [0, ...waits]) { later(minutes); await app.catchUp(); await app.save() } }
    await round()
    for (const id of [whole, inner]) ok(`two places, ${app.record(id).rootPath}: the notes of both are shared and remembered`, (await shown(id)).includes('erste') && (await shown(id)).includes('zweite') && !(await shown(id)).includes('verdeckt') && app.record(id).source?.held?.split(' ').length === 2 && !app.record(id).paused, `${JSON.stringify(app.record(id))} ${await shown(id)}`)
    for (const [which, place] of [['first', first], ['second', second]]) {
      await fsp.rename(place, `${place}-weg`)
      await round(3, 100)
      for (const id of [whole, inner]) ok(`the ${which} of two places is away, ${app.record(id).rootPath}: waits`, app.record(id).paused === 'unreadable' && (await shown(id)).includes('erste') && (await shown(id)).includes('zweite') && !(await shown(id)).includes('verdeckt'), `${JSON.stringify(app.record(id))} ${await shown(id)}`)
      await fsp.rename(`${place}-weg`, place)
      await round()
      for (const id of [whole, inner]) ok(`and back, ${app.record(id).rootPath}: goes on`, !app.record(id).paused, JSON.stringify(app.record(id)))
    }
    Date.now = realNow

    // A look is kept for the next one, but the file has to be the one the app would find now.
    for (const way of ['deleted', 'renamed']) for (const when of ['before', 'between two of them']) {
      const next = new Vault()
      const [one, two] = await next.link('Link', 2)
      const put = async (place, name, text, created) => { const { links } = next; next.links = { Link: [place] }; await next.create(`Link/Bio/${name}.fanote`, text, created); next.links = links }
      for (const [index, name] of ['A', 'B'].entries()) await put(two, name, `${SHARED}${name}\n`, day(index))
      const window_ = new App(next)
      const id = await window_.shareLive('Link/Bio')
      await window_.look()
      const { held } = window_.record(id).source
      const change = window_.begin()
      const files = ['Link/Bio/A.fanote', 'Link/Bio/B.fanote']
      if (when === 'before') await next.source('Link/Bio', undefined, undefined, files)
      change.ahead(files.map((file) => ({ file })))
      const over = async () => { for (const [index, name] of ['A', 'B', 'Q'].entries()) await put(one, name, SECRET, day(20 + index)) }
      if (when === 'before') await over()
      const seen = await next.source('Link/Bio', undefined, undefined, files)
      if (when === 'before') ok(`${way}, the first place comes back ${when}: a kept look does not speak for the file that lies there now`, !seen.there.split(' ').some((entry) => held.split(' ').includes(entry)), `${seen.there} | ${held}`)
      for (const name of ['A', 'B']) {
        if (name === 'B' && when !== 'before') await over()
        await (way === 'deleted' ? window_.trash(`Link/Bio/${name}.md`, change) : window_.rename(`Link/Bio/${name}.md`, `Link/Bio/Neu ${name}.md`, change))
      }
      // What lay below is gone too: nothing of the shared folder is left.
      await fsp.rm(path.join(two, 'Bio'), { recursive: true })
      const safe = []
      for (const minutes of [0, 3, 100]) { later(minutes); await window_.catchUp(); await window_.save(); safe.push(isSafe(await shown(id))) }
      ok(`${way}, the first place comes back ${when}: nothing private is sent, the share says so`, safe.every(Boolean) && Boolean(window_.record(id).paused), `${safe} ${JSON.stringify(window_.record(id))}`)
      Date.now = realNow
    }

    // Thirty notes in one go on a slow drive.
    const many = new Vault()
    await many.link('Link')
    const names = Array.from({ length: 31 }, (_, index) => `N${index}`)
    for (const [index, name] of names.entries()) await many.create(`Link/Bio/${name}.fanote`, `${SHARED}${name}\n`, day(index))
    const busy = new App(many)
    const id = await busy.shareLive('Link/Bio')
    await busy.look()
    const change = busy.begin()
    const { before } = change
    let waited = 0
    change.before = async (...args) => { const at = performance.now(); const drive = await slowDrive(5, () => before(...args)); waited += performance.now() - at; return drive.result }
    change.ahead(names.slice(0, 30).map((name) => ({ file: `Link/Bio/${name}.fanote` })))
    for (const name of names.slice(0, 30)) await busy.trash(`Link/Bio/${name}.md`, change)
    await busy.look()
    ok('30 of 31 deleted in one go in a linked folder: within the 2 s, and the share goes on', waited < 2_000 && !busy.record(id).paused && busy.record(id).source.held.split(' ').length === 1, `${Math.round(waited)} ms ${JSON.stringify(busy.record(id))}`)
    if (process.env.TIMES) console.log(`# 30 of 31 in a linked folder, 5 ms a call: ${Math.round(waited)} ms`)
  })

  await scene('editable link, converted', async () => {
    const vault = new Vault()
    await vault.put('Bio/X.md', SHARED)
    const app = await editable(vault)
    const id = await app.give('Bio/X.md')
    await vault.edit('Bio/X.md', `${SHARED}Ribosom\n`)
    await app.changed(id, 'Bio/X.md')
    ok('editable link: an edit of the closed note arrives', (await shown(id)).includes('Ribosom'), await shown(id))
    await vault.put('Bio/X.md', `${SHARED}Ribosom\n`)
    await vault.convert()
    await app.changed(id, 'Bio/X.md')
    await vault.edit('Bio/X.md', `${SHARED}Ribosom\nGolgi\n`)
    await app.changed(id, 'Bio/X.md')
    ok('editable link: the converted note goes on', (await shown(id)).includes('Golgi'), `${app.live.pausedFor?.(id)} ${await shown(id)}`)
    await vault.put('Bio/X.md', SECRET)
    await app.changed(id, 'Bio/X.md')
    ok('editable link, a new note under the old name: nothing of it is sent', isSafe(await shown(id)), await shown(id))
    ok('editable link, a new note under the old name: it stays as it is', await fsp.readFile(vault.abs('Bio/X.md'), 'utf8') === SECRET)
    ok('editable link, a new note under the old name: its editor joins nothing', !app.live.liveInfoFor('Bio/X.md'))
    if (shareSource) ok('editable link, a new note under the old name: the share says so', app.live.pausedFor(id) === 'other', app.live.pausedFor(id))
    await vault.convert()
    await app.changed(id, 'Bio/X.md')
    ok('editable link, the new note converted too: the shared one goes on', app.live.isBound('Bio/X.md') && isSafe(await shown(id)) && (await shown(id)).includes('Golgi'), await shown(id))
    await app.quit()
  })

  await scene('editable link, alias', async () => {
    for (const [what, text, later] of [['another note', SHARED, SECRET], ['only the same title', TITLE, `${TITLE}`]]) {
      for (const target of ['S/Plan.fanote', 'S/Plan (2).fanote']) {
        const vault = new Vault()
        await vault.put('S/Plan.md', text)
        let app = await editable(vault)
        const id = await app.give('S/Plan.md')
        await app.quit()
        await fsp.rm(vault.abs('S/Plan.md'))
        await vault.create(target, later, NATIVE)
        await aliasTo(vault, target)
        app = await editable(vault, app.state)
        await app.changed(id, 'S/Plan.md')
        const logical = target.replace('.fanote', '.md')
        if (what !== 'another note') await vault.edit(logical, `${later}GEHEIM\n`)
        await app.changed(id, logical)
        ok(`editable link, the alias names ${target}, ${what}: not sent, the share says so`, isSafe(await shown(id)) && Boolean(app.live.pausedFor(id)), `${app.live.pausedFor(id)} ${await shown(id)}`)
        await app.quit()
      }
    }
  })

  await scene('editable link, app closed', async () => {
    const vault = new Vault()
    await vault.put('Bio/X.md', SHARED)
    let app = await editable(vault)
    const id = await app.give('Bio/X.md')
    await app.quit()
    // While the app is closed the converted note is replaced.
    await vault.convert()
    await fsp.rename(vault.abs('Bio/X.fanote'), vault.abs('Bio/Y.fanote'))
    await vault.create('Bio/X.fanote', SECRET, NATIVE)
    app = await editable(vault, app.state)
    await app.changed(id, 'Bio/X.md')
    ok('editable link, replaced while the app was closed: nothing of it is sent', isSafe(await shown(id)), await shown(id))
    ok('editable link, replaced while the app was closed: the other note stays as it is', (await vault.readFile('Bio/X.md')) === SECRET)
    await app.quit()
  })

  await scene('editable link, handwriting', async () => {
    const vault = new Vault()
    await vault.put('Bio/X.md', `${SHARED}${MARKER}`)
    await vault.draw('Bio/X.md', strokesOf(6))
    const app = await editable(vault)
    const id = await app.give('Bio/X.md')
    ok('editable link: the handwriting joined the share', await until(async () => app.live.inkLiveFor('Bio/X.md') && JSON.parse(app.state.values().next().value ?? '{}').bindings?.[0]?.inkBasis?.length === 6), JSON.stringify([...app.state.values()]).slice(0, 300))
    const whole = await fsp.readFile(vault.abs('Bio/X.famd'), 'utf8')
    app.written.length = 0
    for (const [what, breaks] of [['not there', () => fsp.rm(vault.abs('Bio/X.famd'))], ['cut off', () => fsp.writeFile(vault.abs('Bio/X.famd'), whole.slice(0, -40))]]) {
      await breaks()
      await vault.edit('Bio/X.md', `${SHARED}${what}\n${MARKER}`)
      await app.live.syncPage(app.live.sessions.get('Bio/X.md')).catch(() => undefined)
      await app.changed(id, 'Bio/X.md')
      await sleep(1_600)
      ok(`editable link, handwriting ${what}: no stroke is erased from the share, nothing is written over the note`, (await inkOf(id)).length === 6 && !app.written.length, `${(await inkOf(id)).length} ${app.written.length}`)
      if (shareSource) ok(`editable link, handwriting ${what}: the share says so`, app.live.pausedFor(id) === 'unreadable', app.live.pausedFor(id))
    }
    await fsp.writeFile(vault.abs('Bio/X.famd'), whole)
    await app.changed(id, 'Bio/X.md')
    ok('editable link, handwriting back: the share goes on', await until(async () => !app.live.pausedFor?.(id)), app.live.pausedFor?.(id))
    await app.quit()
  })

  await scene('editable link, same form', async () => {
    const vault = new Vault()
    await vault.put('S/X.md', FORM)
    const app = await editable(vault)
    const id = await app.give('S/X.md')
    await fsp.rm(vault.abs('S/X.md'))
    await app.changed(id, 'S/X.md')
    await vault.put('S/X.md', FILLED)
    await app.changed(id, 'S/X.md')
    await sleep(800)
    ok('editable link, a new note from the same form: nothing of it is sent', isSafe(await shown(id)), app.live.pausedFor?.(id))
    ok('editable link, a new note from the same form: it stays as it is', await vault.readFile('S/X.md') === FILLED)
    if (shareSource) ok('editable link, a new note from the same form: the share says so', app.live.pausedFor(id) === 'other', app.live.pausedFor(id))
    await app.quit()
  })

  await scene('editable link, first start offline', async () => {
    const vault = new Vault()
    await vault.put('S/X.md', SHARED)
    let app = await editable(vault)
    const id = await app.give('S/X.md')
    await app.quit()
    // A binding without its last text (an older version), the note converted meanwhile.
    for (const [key, json] of app.state) { const value = JSON.parse(json); for (const item of value.bindings ?? []) { delete item.source; delete item.paused; item.basis = null } app.state.set(key, JSON.stringify(value)) }
    await vault.convert()
    const online = globalThis.fetch
    const broken = async (input, init) => { if (String(input?.url ?? input).includes('/api/v1/share/')) throw new TypeError('fetch failed'); return online(input, init) }
    globalThis.fetch = broken
    try {
      app = await editable(vault, app.state)
      await app.live.recheck?.()
      await sleep(400)
      if (shareSource) ok('editable link, no answer: could not be checked yet, the share says so', app.live.pausedFor(id) === 'unchecked', app.live.pausedFor(id))
      ok('editable link, no answer: its editor joins nothing', !app.live.liveInfoFor('S/X.md') || !shareSource)
      await vault.edit('S/X.md', `${SHARED}offline geschrieben\n`)
      await app.live.recheck?.()
    } finally { globalThis.fetch = online }
    await app.live.recheck?.()
    ok('editable link, an answer again: the edit made offline arrives', await until(async () => (await shown(id)).includes('offline geschrieben')), `${app.live.pausedFor?.(id)} ${await shown(id)}`)
    await app.quit()
  })

  await scene('editable link, deleted', async () => {
    const vault = new Vault()
    await vault.create('Bio/X.fanote', SHARED, NATIVE)
    const app = await editable(vault)
    const id = await app.give('Bio/X.md')
    await fsp.rm(vault.abs('Bio/X.fanote'))
    await vault.create('Bio/X.fanote', SECRET, '2026-04-01T08:00:00.000Z')
    vault.mount = new FanoteVault({ userDataDir: path.join(scratch, 'profile-again'), appVersion: 'test', deviceName: () => 'Test', timings: { tickMs: 0 } })
    // The app saves the other note (a view that is not the bound editor), as noteSaved tells it.
    app.live.noteSaved('Bio/X.md', SECRET)
    await app.changed(id, 'Bio/X.md')
    ok('editable link, another archive of that name: nothing of it is sent', isSafe(await shown(id)), await shown(id))
    await app.quit()
  })
  // An open note, live with another person, whose path becomes another note (lib/replacedNote.ts): the main process, the shares and the
  // servers are the real ones, the window is `io` below, in the order of App.tsx. `lookup`: whether the shares get an answer about the
  // new note before and while it is loaded; the older handwriting merge of App.tsx asks only whether the note stands still. Ben stays in the session the whole time and keeps every state he ever saw.
  const { takeReplacedNote } = await vite.ssrLoadModule('/src/lib/replacedNote.ts')
  const LIVE_PATH = 'Bio/X.md'
  const noteBytes = async (text, title, created, inkId) => (await store.core.writeFanote({
    kind: 'markdown', title, created, modified: created, generator: store.generatorFor('test'), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
    entries: new Map([['note.md', utf8(text)], ['preview.pdf', store.placeholderPreviewPdf()], ['note.famd', utf8(famd.serializeFamd('', {
      updatedAt: created, ink: { schemaVersion: 1, title, sourceWidth: 900, sourceHeight: 1273, strokes: strokesOf(3).map((stroke, index) => ({ ...stroke, id: `${inkId}-${index}`, color: inkId === 'GEHEIM' ? '#c0ffee' : stroke.color })), createdAt: created, updatedAt: created },
    }))]]),
  })).bytes
  for (const to of ['a link', 'a person']) for (const lookup of ['answers', 'gives no answer']) await scene(`replaced while it is open and live with ${to}, the lookup ${lookup}`, async () => {
    if (!shareSource) return
    const name = `replaced while live with ${to}, the lookup ${lookup}`
    const people_ = to === 'a person' ? await pair() : null
    const vault = people_ ? people_.anna.vault : new Vault()
    const file = path.join(vault.root, 'Bio', 'X.fanote')
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, await noteBytes(SHARED, 'X', '2026-03-01T08:00:00.000Z', 'eigen'))
    const app = people_ ? null : await editable(vault)
    const shares = people_ ? people_.anna.shares : app.live
    const id = people_ ? await people_.give(LIVE_PATH, 'Bio/X.fanote') : await app.give(LIVE_PATH)
    // Everything that leaves this computer in clear text or as a live update: the new note's words, colour and title in it.
    const wire = []
    const online = globalThis.fetch
    globalThis.fetch = (input, init) => {
      if (typeof init?.body === 'string') {
        wire.push(init.body)
        try { const { d } = JSON.parse(init.body); if (typeof d === 'string') wire.push(Buffer.from(d, 'base64').toString('latin1')) } catch { /* not JSON */ }
      }
      return online(input, init)
    }
    const told = []
    vault.mount.options.onReplaced = (event) => told.push(event)
    const readFromFile = () => vault.readFile(LIVE_PATH)
    const window_ = { text: await readFromFile(), note: null }
    const readTab = () => window_.text
    const join = async () => { window_.note = (await shares.openLive(LIVE_PATH, readTab)).note; return window_.note }
    const letGo = async () => { const { note } = window_; window_.note = null; if (!note) return; if (app) app.live.release(note); else await note.close() }
    const type = (words) => { window_.text += words; if (window_.note) window_.note.ytext.insert(window_.note.ytext.length, words) }
    const saveTab = async () => { await vault.edit(LIVE_PATH, window_.text); app?.live.noteSaved(LIVE_PATH, window_.text) }
    /** What runs by itself around a save or a change of the vault. */
    const byItself = async () => {
      if (app) { app.live.noteSaved(LIVE_PATH, window_.text); app.live.filesChanged([LIVE_PATH, 'Bio/X.famd']) } else { people_.anna.tree = await vault.tree(); await shares.syncShare(id) }
    }
    vault.mount.setWindowNotes(vault.root, [file])
    const states = []
    let ben = null
    let benApp = null
    try {
      if (people_) {
        people_.anna.tree = await vault.tree()
        const benPath = `${people_.ben.shares.getState().shares.find((item) => item.id === id).localRoot}/X.md`
        ben = (await people_.ben.shares.openLive(benPath, () => SHARED)).note
      } else {
        const benState = new Map()
        benApp = new PublicShareLive()
        await benApp.attach({ vaultId: async () => 'b'.repeat(32), readState: async () => null, writeState: async (key, json) => { benState.set(key, json) }, readFile: async () => SHARED, writeFile: async () => undefined, origin: () => origin })
        const { token } = await benApp.join(id, { name: 'ben' })
        const { shareSource: ask } = window.fanotes
        // Ben's computer has another vault: his copy is not looked up in Anna's.
        delete window.fanotes.shareSource
        await benApp.bind({ shareId: id, sharePath: LIVE_PATH, vaultPath: LIVE_PATH, role: 'editor', name: 'ben', token, basis: SHARED })
        await until(() => benApp._noteFor(LIVE_PATH))
        window.fanotes.shareSource = ask
        ben = benApp._noteFor(LIVE_PATH)
      }
      const benHas = () => JSON.stringify([ben.ytext.toString(), ben.channel.doc.getMap('strokes').toJSON(), ben.channel.doc.getMap('meta').toJSON()])
      const watch = () => { if (!ben.closed) states.push(benHas()) }
      ben.channel.doc.on('update', watch)
      watch()
      ok(`${name}: both are in the session`, Boolean(await join()) && Boolean(ben))
      type('Ribosom\n')
      ok(`${name}: what is typed arrives`, await until(() => ben.ytext.toString().includes('Ribosom')), ben.ytext.toString())
      await saveTab()

      // The old note was renamed elsewhere and the name used again. Nobody has looked at the shares yet.
      await fsp.writeFile(file, await noteBytes(SECRET, 'GEHEIM Titel', '2026-05-01T08:00:00.000Z', 'GEHEIM'))
      await vault.mount.archiveChanged(vault.root, file)
      ok(`${name}: the window is told, the old note is still there`, told.length === 1 && (await readFromFile()).includes('Ribosom'), `${told.length}`)
      type('Golgi\n')
      const { shareSource: ask } = window.fanotes
      // Without an answer the shares do not know of the new note until it is loaded, and not then either.
      if (lookup === 'answers') await byItself()
      else window.fanotes.shareSource = async () => { throw new Error('EIO') }
      const inCopy = {}
      let stood = null
      let joinedNew = null
      const recheck = () => (app ? app.live.recheck([LIVE_PATH]) : shares.recheck(LIVE_PATH))
      const result = await takeReplacedNote({
        saveAndLock: saveTab,
        unsaved: () => false,
        unlock: () => undefined,
        leaveShares: async () => { await shares.leaveNote(LIVE_PATH) },
        take: async () => {
          const { taken, conflictPath } = await vault.mount.takeReplacement(vault.root, file)
          inCopy.path = conflictPath
          return { taken, notePath: LIVE_PATH, ...(conflictPath ? { copyPath: conflictPath } : {}) }
        },
        load: async () => {
          // From here on the new note can be read under the path: what runs by itself may do so before anybody looked.
          await byItself()
          await letGo()
          window_.text = await readFromFile()
          stood = !shares.liveInfoFor(LIVE_PATH)
          joinedNew = await join()
          if (joinedNew) type('GEHEIM vor dem Nachsehen\n')
          await letGo()
          await recheck().catch(() => undefined)
          stood &&= !shares.liveInfoFor(LIVE_PATH) && (!app || app.live.isPaused(LIVE_PATH))
        },
        loaded: async () => { vault.mount.showsReplacement(vault.root, file) },
      })
      ok(`${name}: the window has the new note, the old one is in its copy`, result.result === 'shown' && window_.text === SECRET && Boolean(inCopy.path) && (await (await store.readFanoteFile(inCopy.path)).archive.readText('note.md')).includes('Golgi'), JSON.stringify({ result, text: window_.text }))
      ok(`${name}: no live session for the path while it is loaded, whatever the lookup says`, stood === true && !joinedNew, `${stood} ${Boolean(joinedNew)}`)
      // The new note is worked on, before and after the shares can be looked up again.
      for (const when of ['at first', 'later']) {
        if (when === 'later') window.fanotes.shareSource = ask
        if (when === 'later') await recheck()
        await join()
        type(`GEHEIM ${when}\n`)
        await saveTab()
        await byItself()
        await letGo()
        await sleep(700)
      }
      // Ben goes on in the old note: it does not get into the new one.
      ok(`${name}: Ben is still in the session`, !ben.closed)
      if (!ben.closed) ben.ytext.insert(0, 'von Ben\n')
      await byItself()
      await sleep(900)
      watch()
      const all = states.join('\n')
      ok(`${name}: Ben never saw anything of the new note`, isSafe(all) && !all.includes('c0ffee') && all.includes('Ribosom'), all.slice(all.indexOf('GEHEIM') - 60))
      // (A share with a person is encrypted: there Ben, who has the key, is the proof.)
      if (app) ok(`${name}: and nothing of it was sent`, wire.length > 0 && wire.every((body) => isSafe(body) && !body.includes('c0ffee')), wire.find((body) => !isSafe(body) || body.includes('c0ffee')))
      const others = people_ ? await people_.got(id) : JSON.stringify(await page(id))
      ok(`${name}: nor is it in the files or on the page of the share`, isSafe(others) && !others.includes('c0ffee') && others.includes(app ? 'Ribosom' : 'Zellkern'), others)
      ok(`${name}: nothing of the old note got into the new one`, await readFromFile() === `${SECRET}GEHEIM at first\nGEHEIM later\n`, await readFromFile())
      ok(`${name}: the share says why it stands still`, people_ ? people_.problem(id).includes('andere Notiz') : app.live.pausedFor(id) === 'other', people_ ? people_.problem(id) : app.live.pausedFor(id))
      window.fanotes.shareSource = ask
    } finally {
      globalThis.fetch = online
      benApp?.detach()
      await app?.quit()
      if (people_) { if (ben && !ben.closed) await ben.close(); people_.end() }
    }
  })
} finally {
  releaseShareLive?.()
  await vite.close()
  await new Promise((resolve) => site.close(resolve))
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
console.log(`${passes} passed, ${failures} failed`)
process.exit(failures ? 1 : 0)
