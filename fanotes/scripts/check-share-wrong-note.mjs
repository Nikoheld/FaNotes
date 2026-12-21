// An upload that happens by itself (a live link, a shared folder, a share with a person, a shared live note) sends only
// the note that was shared: the exact file, a valid alias of it, or the archive the share remembers. Never another
// note that has its name now, never an unreadable one as empty text. Unknown: nothing is sent, the server keeps the
// last version and the share says why.
//
// Nothing of the decision is faked: real vault folders in a temp directory, the app's converter (fanote-convert.cjs),
// the app's archive mount (fanote-mount.cjs) for reading and for the tree, main's lookup (share-source.cjs), the upload
// queue the app calls after every save (share.ts) and the real share server (fanotes-site/share-api.mjs) on 127.0.0.1.
// Runs on a checkout without share-source.cjs too (there the wrong uploads show). Synthetic notes only.
// Usage: node scripts/check-share-wrong-note.mjs
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { createServer as createHttpServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
const convert = require('../electron/fanote-convert.cjs')
const layout = require('../electron/fanote-layout.cjs')
const store = require('../electron/fanote-store.cjs')
const { FanoteVault, mapTreeEntries } = require('../electron/fanote-mount.cjs')
const shareSource = existsSync(path.join(appRoot, 'electron', 'share-source.cjs')) ? require('../electron/share-source.cjs') : null

const scratch = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'share-wrong-note-'))
const shareDir = path.join(scratch, 'shares')
mkdirSync(shareDir, { recursive: true })
Object.assign(process.env, { FANOTES_SHARE_DIR: shareDir, FANOTES_PROFILE_DIR: path.join(scratch, 'profiles'), FANOTES_SYNC_DIR: path.join(scratch, 'sync'), FANOTES_MCP_DIR: path.join(scratch, 'mcp'), FANOTES_SYNC_REGISTER_PER_HOUR: '1000' })
const deadline = setTimeout(() => { console.log('not ok - the whole check timed out'); process.exit(1) }, 240_000)
deadline.unref()

// The app waits 1.5 s after a save before it sends; here that wait is short.
const realTimeout = globalThis.setTimeout
globalThis.setTimeout = (run, ms, ...rest) => realTimeout(run, ms === 1_500 ? 60 : ms, ...rest)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const utf8 = (text) => new TextEncoder().encode(text)
const exists = (target) => fsp.lstat(target).then(() => true, () => false)
const T0 = Date.parse('2026-03-01T10:00:00.000Z')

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
  }
  abs(relative) { return path.join(this.root, ...relative.split('/')) }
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
    await fsp.writeFile(this.abs(relative), bytes)
  }
  /** The app's own conversion, as it runs in the background. */
  async convert() {
    this.minutes += 1
    const converter = convert.createConverter({ appVersion: 'test', deviceName: 'Test', now: () => T0 + 86_400_000 + this.minutes * 60_000 })
    for (let run = 0; run < 4; run += 1) if ((await converter.runBatch(this.root, { limit: 50 })).finished !== false) break
  }
  async names(dir = '') { return (await fsp.readdir(this.abs(dir || '.'))).filter((name) => !name.startsWith('.')).sort() }
  async tree(dir = '') {
    const entries = []
    for (const item of await fsp.readdir(dir ? this.abs(dir) : this.root, { withFileTypes: true })) {
      if (item.name.startsWith('.')) continue
      const relativePath = dir ? `${dir}/${item.name}` : item.name
      if (item.isDirectory()) entries.push({ name: item.name, relativePath, kind: 'folder', children: await this.tree(relativePath) })
      else entries.push({ name: item.name, relativePath, kind: 'file', extension: path.extname(item.name).slice(1).toLowerCase() })
    }
    return mapTreeEntries(entries, async (entry) => this.abs(entry.relativePath))
  }
  async physical(relative) {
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
  /** The user types into the note the tree shows at `logical`; an archive note is packed afterwards. */
  async edit(logical, text) {
    await fsp.writeFile(await this.locate(logical), text)
  }
  source(logical, archive) {
    return shareSource.lookUpShareSource({
      logical, archive, root: this.root, vaultId: this.id,
      locate: async (relative, expected) => {
        const info = await fsp.lstat(this.abs(relative))
        if (expected === 'file' ? !info.isFile() : !info.isDirectory()) throw new Error('Falsche Art von Pfad.')
        return { target: this.abs(relative) }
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
    readNoteCompanion: async () => null,
    ...(shareSource ? { shareSource: async (relative, archive) => current.source(relative, archive) } : {}),
  },
})

// ── The share server ─────────────────────────────────────────────────────────────────────────────────────────────────
const { handleShareRequest, releaseShareLive } = await import('../../fanotes-site/share-api.mjs')
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
// The servers log one JSON line per request; keep the output readable.
const log = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"')) return; log(...args) }
const site = createHttpServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (await handleSyncRequest(request, response, url)) return
  if (!(await handleShareRequest(request, response, url))) { response.writeHead(404); response.end() }
})
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${site.address().port}`
process.env.FANOTES_PUBLIC_ORIGIN = origin
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const share = await vite.ssrLoadModule('/src/lib/sync/share.ts')
const { PublicShareLive } = await vite.ssrLoadModule('/src/lib/collab/publicShareLive.ts')
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { UserShareManager } = await vite.ssrLoadModule('/src/lib/sync/userShares.ts')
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
  load(nodes) { return share.loadShareEntries(nodes, (relative) => window.fanotes.readFile(relative), async () => null) }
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
  async save(during) {
    const tree = await window.fanotes.getTree()
    share.queueLiveShareRefresh({
      settingsRecent: () => this.shareRecent,
      loadEntries: (nodes) => this.load(nodes ?? tree),
      onSources: (changes) => this.apply(changes),
      port, origin,
    })
    if (during) await during()
    await sleep(1_500)
    let last = -1
    for (let quiet = 0; quiet < 4; quiet = last === reads ? quiet + 1 : 0) { last = reads; await sleep(80) }
  }
  apply(changes) { this.shareRecent = share.serializeShareDirectory(share.applyShareSources(share.parseShareDirectory(this.shareRecent), changes)) }
  /** The app's look at its shares when the tree changed (no upload). */
  async look() {
    if (!share.settleShareSources) return
    await share.settleShareSources({ directory: share.parseShareDirectory(this.shareRecent), loadEntries: (nodes) => this.load(nodes), port, origin, onSources: (changes) => this.apply(changes) })
  }
  record(id) { return share.parseShareDirectory(this.shareRecent).shares.find((item) => item.id === id) }
  /** A record as a version before this change wrote it. */
  forget(id) {
    const directory = JSON.parse(this.shareRecent)
    for (const item of directory.shares) if (item.id === id) { delete item.source; delete item.paused }
    this.shareRecent = JSON.stringify(directory)
  }
  /** Rename or move inside the app. */
  async rename(from, to) {
    const tree = await window.fanotes.getTree()
    const file = archiveOf(tree, from) ?? from
    const target = archiveOf(tree, from) ? `${to.replace(/\.[^.]+$/u, '')}.fanote` : to
    await fsp.rename(current.abs(file), current.abs(target))
    if (share.moveShareSources) this.shareRecent = share.serializeShareDirectory(share.moveShareSources(share.parseShareDirectory(this.shareRecent), { from, file, to, vaultId: current.id }))
  }
  /** "Löschen" inside the app; returns Undo. */
  async trash(target) {
    const tree = await window.fanotes.getTree()
    const file = archiveOf(tree, target) ?? target
    const away = path.join(scratch, `trash-${Math.random().toString(36).slice(2)}`)
    await fsp.rename(current.abs(file), away)
    const lost = share.loseShareSources?.(share.parseShareDirectory(this.shareRecent), { path: target, file, vaultId: current.id })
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
for (const key of ['readFile', 'shareSource']) {
  const original = window.fanotes[key]
  if (original) window.fanotes[key] = async (...args) => { reads += 1; return original(...args) }
}

// ── The cases ────────────────────────────────────────────────────────────────────────────────────────────────────────
let failures = 0
let passes = 0
const ok = (label, condition, detail = '') => {
  if (condition) { passes += 1; console.log(`ok - ${label}`) } else { failures += 1; console.log(`not ok - ${label}${detail ? `: ${String(detail).replace(/\s+/gu, ' ').slice(0, 260)}` : ''}`) }
}
const only = process.env.ONLY
const scene = async (name, body) => {
  if (only && !name.includes(only)) return
  try { await body() } catch (error) { ok(`${name} (ran to the end)`, false, error?.stack ?? error) }
}
const SHARED = '# Bio\n\nMembran\nZellkern\nMitochondrium\n'
const SECRET = '# Tagebuch\n\nGEHEIM: das geht niemanden etwas an\nzweite Zeile\n'
const NATIVE = '2026-03-02T08:00:00.000Z'
const isSafe = (text) => !text.includes('GEHEIM')

try {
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
    for (const [what, later] of [['the converted note', null], ['a later note of that name', SECRET]]) {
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
      } else await vault.edit('Bio/X.md', `${SHARED}Ribosom\n`)
      await app.save()
      if (later) ok('plain alias, a later note of that name: it is not sent', isSafe(await shown(id)) && Boolean(app.record(id).paused), await shown(id))
      else ok('plain alias, the converted note: goes on', (await shown(id)).includes('Ribosom') && !app.record(id).paused, await shown(id))
    }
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
    await vault.put('Bio/X.famd', 'GEHEIM')
    await vault.edit('Bio/X.md', `${SHARED}Zellwand\n`)
    await app.save()
    if (shareSource) ok('foreign handwriting under the same name: the link waits', app.record(id).paused === 'other' && !(await shown(id)).includes('Zellwand'), app.record(id).paused)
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
    const files = async (dir = '') => (await Promise.all((await fsp.readdir(dir ? vault.abs(dir) : vault.root, { withFileTypes: true })).filter((item) => !item.name.startsWith('.')).map(async (item) => {
      const relative = dir ? `${dir}/${item.name}` : item.name
      if (item.isDirectory()) return files(relative)
      const info = await fsp.stat(vault.abs(relative))
      return [{ path: relative, size: info.size, mtimeMs: info.mtimeMs }]
    }))).flat()
    const host = {
      vaultId: async () => vault.id,
      scan: async () => files(),
      read: async (relative) => new Uint8Array(await fsp.readFile(vault.abs(relative))),
      write: async (relative, bytes, mtimeMs) => {
        await fsp.mkdir(path.dirname(vault.abs(relative)), { recursive: true })
        await fsp.writeFile(vault.abs(relative), bytes)
        await fsp.utimes(vault.abs(relative), new Date(mtimeMs), new Date(mtimeMs))
        return { path: relative, size: bytes.length, mtimeMs: (await fsp.stat(vault.abs(relative))).mtimeMs }
      },
      remove: async (relative) => fsp.rm(vault.abs(relative)),
      readState: async (id) => state.get(id) ?? null,
      writeState: async (id, json) => { if (json === null) state.delete(id); else state.set(id, json) },
      readSecrets: async (slot = 'account') => state.get(`secret-${slot}`) ?? null,
      writeSecrets: async (json, slot = 'account') => { if (json === null) state.delete(`secret-${slot}`); else state.set(`secret-${slot}`, json) },
      secretsProtected: true,
    }
    const engine = new SyncEngine(new SyncApi(origin))
    engine.attach(host, { platform: 'linux', deviceName: () => username, automatic: () => false, vaultSync: () => false, setVaultSync: () => undefined, onApplied: () => undefined })
    const device = { vault, state, engine, tree: [], shares: null }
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
    return { anna, ben, sync, give, got, problem, end: () => { anna.shares.dispose(); ben.shares.dispose() } }
  }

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
    }
    const live = new PublicShareLive()
    await live.attach(host)
    const wait = async (id) => { const last = await shown(id); await sleep(900); return last === await shown(id) }
    return {
      live, state,
      quit: async () => { await live.persistNow(); live.detach(); await sleep(80) },
      /** The watcher says files changed; then everything gets time to arrive. */
      changed: async (id, ...paths) => { live.filesChanged(paths); await live.recheck?.(); await sleep(500); while (!await wait(id)) { /* still arriving */ } },
      give: async (relative) => {
        const published = await share.publishShare({ entries: await share.loadShareEntries(share.shareScopeNodes(await window.fanotes.getTree(), relative), (file) => window.fanotes.readFile(file)), rootPath: relative, mode: 'edit', port, origin, directory: share.parseShareDirectory('') })
        const { id } = published.record
        const { token } = await live.join(id, { name: 'anna' })
        await live.bind({ shareId: id, sharePath: relative, vaultPath: relative, role: 'owner', name: 'anna', token, basis: published.payload.notes[0].content })
        await until(() => live._noteFor(relative))
        return id
      },
    }
  }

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
} finally {
  releaseShareLive?.()
  await vite.close()
  await new Promise((resolve) => site.close(resolve))
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
console.log(`${passes} passed, ${failures} failed`)
process.exit(failures ? 1 : 0)
