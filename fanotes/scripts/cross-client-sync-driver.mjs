// Cross-client sync driver: the real sync server (fanotes-site/sync-api.mjs) on a random local port plus any number
// of desktop devices (the real desktop engine, src/lib/sync/engine.ts, over the real Electron host, electron/sync.cjs,
// each on its own temp vault). It is driven over stdin/stdout, one JSON object per line, so a second client (the
// Kotlin engine of the Android tablet app and Kanti+, android/core CrossClientSyncTest) can sync against the same
// account in the same run. Synthetic data and temp dirs only; nothing is sent anywhere but 127.0.0.1.
//
//   -> {"id":1,"op":"device","name":"Laptop","platform":"linux"}
//   <- {"id":1,"ok":true,"result":{...}}
//
// The first line written is {"ready":true,"origin":"http://127.0.0.1:<port>"}.
import { createServer as createHttpServer } from 'node:http'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const { createSyncHost } = require('../electron/sync.cjs')

// The engine talks to window.setTimeout / addEventListener; Node gets a minimal stand-in.
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const nodeFetch = globalThis.fetch
globalThis.fetch = (input, init = {}) => {
  const headers = new Headers(init.headers)
  if (!headers.has('accept-language')) headers.set('Accept-Language', 'de-CH,de;q=0.9')
  return nodeFetch(input, { ...init, headers })
}

// stdout carries the protocol only; anything else the modules print goes to stderr.
const protocolOut = process.stdout.write.bind(process.stdout)
console.log = (...args) => console.error(...args)
console.info = (...args) => console.error(...args)
console.warn = (...args) => console.error(...args)
const send = (value) => protocolOut(`${JSON.stringify(value)}\n`)

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanotes-cross-sync-'))
process.env.FANOTES_SYNC_DIR = path.join(temporary, 'server')
let httpServer = null
let vite = null
const cleanup = async () => {
  for (const device of devices.values()) { device.engine.dispose(); device.stats?.setVault(null) }
  await vite?.close().catch(() => undefined)
  httpServer?.close()
  fs.rmSync(temporary, { recursive: true, force: true })
}

const devices = new Map()

const listen = async () => {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const port = 20_000 + Math.floor(Math.random() * 20_000)
    process.env.FANOTES_PUBLIC_ORIGIN = `http://127.0.0.1:${port}`
    try {
      await new Promise((resolve, reject) => {
        httpServer.once('error', reject)
        httpServer.listen(port, '127.0.0.1', () => { httpServer.off('error', reject); resolve() })
      })
      return port
    } catch { /* taken: try another */ }
  }
  throw new Error('no free port')
}

const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
httpServer = createHttpServer(async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
const PORT = await listen()
const ORIGIN = `http://127.0.0.1:${PORT}`
vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
const fanote = await vite.ssrLoadModule('/src/lib/fanote/index.ts')
const homeworkStore = await vite.ssrLoadModule('/src/lib/homeworkStore.ts')
const accountStats = await vite.ssrLoadModule('/src/lib/accountStats.ts')
const { createAccountStatsStore } = await vite.ssrLoadModule('/src/lib/accountStatsStore.ts')

/** One desktop: a vault folder, a user-data folder (sync state, secrets) and the app's settings that sync reads. */
const createDevice = ({ name, platform = 'linux', attachments = true, excluded = [], mergeBases = false }) => {
  if (devices.has(name)) throw new Error(`device ${name} exists`)
  const root = path.join(temporary, `device-${devices.size}`)
  const vault = path.join(root, 'vault')
  const userData = path.join(root, 'userData')
  const trash = path.join(root, 'os-trash')
  fs.mkdirSync(vault, { recursive: true })
  fs.mkdirSync(userData, { recursive: true })
  const settings = { vaultSync: true, attachments, excluded, fanote: true }
  const host = createSyncHost({
    vaultRoot: async () => vault,
    userDataDirectory: userData,
    safeStorage: { isEncryptionAvailable: () => false },
    trashItem: async (target) => {
      const destination = path.join(trash, `${Date.now()}-${Math.random().toString(16).slice(2)}-${path.basename(target)}`)
      fs.mkdirSync(trash, { recursive: true })
      fs.renameSync(target, destination)
    },
    folderLocations: () => ({}),
    platform,
  })
  const engine = new SyncEngine(new SyncApi(ORIGIN))
  const applied = []
  engine.attach(host, {
    platform: platform === 'win32' ? 'win32' : 'linux',
    deviceName: () => name,
    automatic: () => false,
    // As App.tsx: the setting, which a new account or another account's notes turn off until the user agrees.
    vaultSync: () => settings.vaultSync,
    setVaultSync: (enabled) => { settings.vaultSync = enabled },
    includeAttachments: () => settings.attachments,
    excludedPrefixes: () => settings.excluded,
    // A build that reads .fanote sends `X-FaNotes-Client: desktop/<version> (<platform>); formats=fanote1` whatever the
    // flag; `setFanote(false)` plays an old build without the capability.
    fanoteCapable: () => settings.fanote,
    appVersion: () => '2026.12.1',
    onApplied: (change) => applied.push(change),
    // As the desktop app (App.tsx) when asked: keep the version last synced so a clash merges three-way.
    mergeBases,
  })
  const device = { name, vault, engine, settings, applied, platform, trash }
  devices.set(name, device)
  return device
}

const deviceOf = (name) => {
  const device = devices.get(name)
  if (!device) throw new Error(`unknown device ${name}`)
  return device
}

/** A vault-relative path inside the device's vault (refuses anything that leaves it). */
const inVault = (device, relative) => {
  const target = path.resolve(device.vault, ...relative.split('/'))
  if (target !== device.vault && !target.startsWith(device.vault + path.sep)) throw new Error(`outside the vault: ${relative}`)
  return target
}

const listFiles = (device) => {
  const out = []
  const walk = (directory, prefix) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(path.join(directory, entry.name), relative)
      else if (entry.isFile()) out.push(relative)
    }
  }
  walk(device.vault, '')
  return out.sort()
}

const summary = (device) => {
  const state = device.engine.getState()
  return {
    status: state.status,
    error: state.error,
    vaultSync: state.vaultSync,
    foreignVault: state.foreignVault ?? null,
    account: state.account ? { accountId: state.account.accountId, email: state.account.email, username: state.account.username } : null,
    lastSyncAt: state.lastSyncAt,
    trackedFiles: state.trackedFiles,
    conflicts: state.conflicts.map((conflict) => ({ path: conflict.path, copyPath: conflict.copyPath })),
    failed: state.failed.map((item) => ({ path: item.path, reason: item.reason ?? item.message ?? '' })),
    heldRemote: state.heldRemote,
    openConflicts: state.openConflicts,
    log: state.log.slice(-12).map((entry) => `${entry.level}: ${entry.text}`),
  }
}

/** The desktop's account statistics for a device: the real store over the same files electron/main.cjs serves. */
const statsOf = (device) => {
  if (device.stats) return device.stats
  const dir = path.join(device.vault, '.fanotes', 'stats')
  const host = {
    readAccountStats: async () => {
      if (!fs.existsSync(dir)) return []
      return fs.readdirSync(dir).filter((name) => /^[0-9a-z]{6,40}\.json$/u.test(name))
        .map((name) => ({ device: name.slice(0, -5), text: fs.readFileSync(path.join(dir, name), 'utf8') }))
    },
    writeAccountStats: async (id, text) => {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, `${id}.json`), text)
      return true
    },
  }
  const id = `d${Math.random().toString(36).slice(2, 11).padEnd(9, '0')}`
  device.stats = createAccountStatsStore({ host: () => host, device: id, onWritten: () => device.engine.notifyLocalChange?.() })
  device.stats.setVault(device.vault)
  device.statsSyncAtStart = device.engine.getState().lastSyncAt ?? null
  return device.stats
}

/** As the gate in App.tsx: a device creates its stats file when its notes stay local or after a finished cycle. */
const statsGate = (device) => {
  const state = device.engine.getState()
  const local = !state.account || !state.vaultSync || Boolean(state.foreignVault)
  device.stats.setCanCreate(local || (Boolean(state.lastSyncAt) && state.lastSyncAt !== device.statsSyncAtStart))
}

const ops = {
  /** The desktop counts time in a note (as App.tsx does when a note is open) and writes its stats file. */
  async statsRecord({ device, path: relative, dwellMs = 0, typingMs = 0, wordsTyped = 0, opened = false }) {
    const target = deviceOf(device)
    const store = statsOf(target)
    statsGate(target)
    store.record({ path: relative, dwellMs, typingMs, wordsTyped, opened })
    await store.flush()
    return { device: store.device }
  },
  /** What the desktop's Statistik page shows: the sum of every device file (or this device's only). */
  async statsTotals({ device, scope = 'all' }) {
    const target = deviceOf(device)
    const store = statsOf(target)
    statsGate(target)
    const snapshot = await store.snapshot()
    const docs = (snapshot?.docs ?? []).filter((doc) => scope === 'all' || doc.device === store.device)
    const totals = accountStats.mergeAccountStats(docs)
    return { device: store.device, dwellMs: totals.dwellMs, typingMs: totals.typingMs, devices: totals.devices, deviceIds: totals.deviceIds }
  },

  async device(request) {
    const device = createDevice(request)
    // As in App.tsx, the statistics store exists from the start of the app.
    statsOf(device)
    await device.engine.start()
    return summary(device)
  },
  async createAccount({ device, username, email, password }) {
    const { engine } = deviceOf(device)
    await engine.createAccount({ username, email, password })
    return summary(deviceOf(device))
  },
  async register({ device, email, password }) {
    await deviceOf(device).engine.register(email, password)
    return summary(deviceOf(device))
  },
  async login({ device, who, password }) {
    await deviceOf(device).engine.login(who, password)
    return summary(deviceOf(device))
  },
  async logout({ device }) {
    await deviceOf(device).engine.logout()
    return summary(deviceOf(device))
  },
  /** The user turns "Notizen in der Cloud synchronisieren" on or off (Settings → Konto & Sync). */
  async setVaultSync({ device, enabled }) {
    const target = deviceOf(device)
    target.settings.vaultSync = enabled
    target.engine.vaultSyncChanged()
    // vaultSyncChanged starts a cycle of its own; this one joins it (overlapping calls collapse into one follow-up).
    if (enabled) await target.engine.syncNow('manual')
    return summary(target)
  },
  async sync({ device }) {
    const target = deviceOf(device)
    await target.engine.syncNow('manual')
    await target.engine.flushMergeBases()
    return summary(target)
  },
  async state({ device }) {
    return summary(deviceOf(device))
  },
  /** The app saves a file (bytes as base64). */
  async write({ device, path: relative, base64, mtimeMs }) {
    const target = deviceOf(device)
    const file = inVault(target, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, Buffer.from(base64, 'base64'))
    if (mtimeMs) fs.utimesSync(file, new Date(mtimeMs), new Date(mtimeMs))
    target.engine.notifyLocalChange?.()
    return { size: fs.statSync(file).size }
  },
  /** The desktop saves a handwriting note: `strokes` pen strokes over `markdown`, in the desktop's own famd writer. */
  async famd({ device, path: relative, markdown, strokes, encoding = 'v1' }) {
    const target = deviceOf(device)
    const ink = { strokes: Array.from({ length: strokes }, (_, index) => ({ tool: 'pen', color: '#1d4ed8', width: 2, points: Array.from({ length: 12 }, (__, step) => ({ x: 10 + step * 3 + index, y: 20 + index * 4, pressure: 0.5 })) })) }
    const payload = { ...famd.emptyFamdPayload('2026-12-01T10:00:00.000Z'), ink }
    const file = inVault(target, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, famd.serializeFamd(markdown, payload, encoding))
    target.engine.notifyLocalChange?.()
    return {}
  },
  /** What the desktop reads from a handwriting note: its text and the number of strokes. */
  async famdInfo({ device, path: relative }) {
    const file = inVault(deviceOf(device), relative)
    const parsed = famd.parseFamd(fs.readFileSync(file, 'utf8'))
    const strokes = parsed.payload?.ink && Array.isArray(parsed.payload.ink.strokes) ? parsed.payload.ink.strokes.length : -1
    return { markdown: parsed.markdown, strokes }
  },
  /** The device reads `.fanote` (capability header) or plays an old build without it. */
  async setFanote({ device, enabled }) {
    deviceOf(device).settings.fanote = enabled === true
    return {}
  },
  /**
   * The desktop saves a markdown `.fanote` (its own core library): `markdown` as note.md, `entries` (name -> base64)
   * as further entries, `preview` ({ base64, source? }: `source` = the contentHash it was rendered from, else current).
   */
  async fanote({ device, path: relative, markdown, title = 'Notiz', created = '2026-12-01T08:00:00.000Z', modified = created, entries = {}, preview = null }) {
    const target = deviceOf(device)
    const all = { 'note.md': new TextEncoder().encode(markdown) }
    for (const [name, base64] of Object.entries(entries)) all[name] = Buffer.from(base64, 'base64')
    if (preview) all['preview.pdf'] = Buffer.from(preview.base64, 'base64')
    const written = await fanote.writeFanote({
      kind: 'markdown', title, created, modified, generator: { app: 'FaNotes', version: '2026.12.1', platform: target.platform === 'win32' ? 'windows' : 'linux' }, entries: all,
      ...(preview ? { preview: preview.source ? { source: preview.source } : 'current' } : {}),
    })
    const file = inVault(target, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, written.bytes)
    target.engine.notifyLocalChange?.()
    return { contentHash: written.manifest.contentHash, size: written.bytes.byteLength }
  },
  /** What the desktop reads from a `.fanote`: kind, title, hashes, entry names and the text of note.md. */
  async fanoteInfo({ device, path: relative }) {
    const bytes = new Uint8Array(fs.readFileSync(inVault(deviceOf(device), relative)))
    const archive = fanote.openFanote(bytes)
    return {
      kind: archive.kind,
      title: archive.manifest.title,
      contentHash: archive.manifest.contentHash,
      entries: archive.names,
      warnings: archive.warnings.map((warning) => warning.code),
      previewStale: archive.manifest.preview ? archive.manifest.preview.stale : null,
      markdown: archive.has('note.md') ? await archive.readText('note.md') : null,
      syncKind: famd.noteSyncKind(relative, bytes),
    }
  },
  /** The desktop's homework view deletes a task (homeworkStore.removeHomeworkTask: with a tombstone). */
  async homeworkDelete({ device, taskId: id }) {
    const target = deviceOf(device)
    const file = inVault(target, homeworkStore.HOMEWORK_NOTE_PATH)
    const document = homeworkStore.parseHomeworkMarkdown(fs.readFileSync(file, 'utf8'))
    const next = homeworkStore.removeHomeworkTask(document, id)
    if (!next) throw new Error(`no homework task ${id}`)
    fs.writeFileSync(file, homeworkStore.serializeHomeworkMarkdown(next))
    target.engine.notifyLocalChange?.()
    return {}
  },
  /** The task ids the desktop's homework view shows. */
  async homeworkIds({ device }) {
    const file = inVault(deviceOf(device), homeworkStore.HOMEWORK_NOTE_PATH)
    const document = homeworkStore.parseHomeworkMarkdown(fs.readFileSync(file, 'utf8'))
    return { ids: document.tasks.map((task) => task.id), deleted: (document.deletedTasks ?? []).map((entry) => entry.id) }
  },
  async read({ device, path: relative }) {
    const file = inVault(deviceOf(device), relative)
    return fs.existsSync(file) && fs.statSync(file).isFile() ? { base64: fs.readFileSync(file).toString('base64') } : { base64: null }
  },
  async list({ device }) {
    return { files: listFiles(deviceOf(device)) }
  },
  async folders({ device }) {
    const target = deviceOf(device)
    const out = []
    const walk = (directory, prefix) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name
        out.push(relative)
        walk(path.join(directory, entry.name), relative)
      }
    }
    walk(target.vault, '')
    return { folders: out.sort() }
  },
  /** The app deletes a note or folder: to the trash, and the engine is told (App.tsx calls markDeleted). */
  async remove({ device, path: relative }) {
    const target = deviceOf(device)
    fs.rmSync(inVault(target, relative), { recursive: true, force: true })
    target.engine.markDeleted(relative)
    return {}
  },
  /** The app renames or moves a note or folder (the engine is told the old path is gone, as App.tsx does). */
  async rename({ device, from, to }) {
    const target = deviceOf(device)
    const destination = inVault(target, to)
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.renameSync(inVault(target, from), destination)
    target.engine.markDeleted(from)
    return {}
  },
  async exit() {
    setTimeout(async () => { await cleanup(); process.exit(0) }, 10)
    return {}
  },
}

send({ ready: true, origin: ORIGIN })

const lines = readline.createInterface({ input: process.stdin })
let queue = Promise.resolve()
lines.on('line', (line) => {
  if (!line.trim()) return
  queue = queue.then(async () => {
    let request
    try {
      request = JSON.parse(line)
      const handler = ops[request.op]
      if (!handler) throw new Error(`unknown op ${request.op}`)
      const result = await handler(request)
      send({ id: request.id, ok: true, result })
    } catch (error) {
      send({ id: request?.id ?? null, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  })
})
lines.on('close', () => { void queue.then(async () => { await cleanup(); process.exit(0) }) })
