// Test bench of the folder sync: the real sync server on a local port, real desktop devices (engine and host), and the
// real service on temp folders, with faults that hit only the service: file calls that fail, hang or never return (a
// crash), a server that refuses. Synthetic data only.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createServer } from 'node:http'
import { createRequire, registerHooks } from 'node:module'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildFolderSync, bundle } from '../../folder-sync/build.mjs'

const fsp = createRequire(import.meta.url)('node:fs/promises')
export const real = { ...fsp }
export const PASSWORD = 'korrektes pferd batterie'
export const scratch = fs.mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanotes-folder-sync-'))
process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }))

// FOLDER_SYNC_FOLDERS=<directory>: the synced folders go there, for example to a throwaway folder on a real share;
// everything else stays in the local temp directory. There the time of a file still changes for seconds after it was
// written, so a look waits until the last write of the checks is FOLDER_SYNC_REST_MS (4500) ago.
const PLACE = process.env.FOLDER_SYNC_FOLDERS
export const onShare = Boolean(PLACE)
const folders = onShare ? fs.mkdtempSync(path.join(path.resolve(PLACE), 'fanotes-folder-sync-')) : scratch
export const placeFor = (name) => path.join(folders, name)
const REST_MS = Number(process.env.FOLDER_SYNC_REST_MS || 4500)
let lastWrite = -Infinity
if (onShare) {
  for (const op of ['writeFileSync', 'renameSync', 'rmSync', 'mkdirSync', 'utimesSync', 'symlinkSync']) {
    const original = fs[op]
    fs[op] = (...args) => {
      try { return original(...args) } finally { if (args.some((arg) => typeof arg === 'string' && arg.startsWith(`${folders}/`))) lastWrite = performance.now() }
    }
  }
  process.on('exit', () => fs.rmSync(folders, { recursive: true, force: true }))
}
/** Until the files the checks wrote to the share have come to rest. */
const rest = async () => { for (let left; (left = lastWrite + REST_MS - performance.now()) > 0;) await new Promise((resolve) => { setTimeout(resolve, left) }) }
export const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

// ── Faults in the service's file calls ─────────────────────────────────────────────────────────────────────────────
// `fault(call)` runs before a file call of the service: { op, target, to?, write }. It may throw, wait, or return a
// function that gets the result. Only code inside `world.run` is affected, never the devices or the checks.
export const world = new AsyncLocalStorage()
const never = new Promise(() => undefined)
const faulty = (op, write) => {
  const original = real[op]
  return async (target, ...args) => {
    const current = world.getStore()
    if (!current) return original(target, ...args)
    if (current.dead) return never
    const isWrite = op === 'open' ? typeof args[0] === 'string' ? args[0] !== 'r' : Boolean(args[0] & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) : write
    const after = await current.fault?.({ op, target: String(target), to: typeof args[0] === 'string' ? args[0] : null, write: isWrite })
    if (current.dead) return never
    const result = await original(target, ...args)
    if (op === 'open' && isWrite) {
      const writeFile = result.writeFile.bind(result)
      result.writeFile = async (data, ...rest) => {
        if (current.dead) return never
        const torn = await current.fault?.({ op: 'writeFile', target: String(target), to: null, write: true, data })
        if (current.dead) { if (torn) await writeFile(torn); return never }
        return writeFile(data, ...rest)
      }
    }
    return typeof after === 'function' ? after(result) : result
  }
}
for (const [op, write] of [['lstat', false], ['readdir', false], ['readFile', false], ['open', false], ['mkdir', true], ['rename', true], ['utimes', true], ['copyFile', true], ['rm', true], ['unlink', true], ['link', true]]) fsp[op] = faulty(op, write)

// ── Server and devices ─────────────────────────────────────────────────────────────────────────────────────────────

process.env.FANOTES_SYNC_DIR = path.join(scratch, 'server')
Object.assign(process.env, { FANOTES_SYNC_REGISTER_PER_HOUR: '100000', FANOTES_SYNC_REGISTER_ALL_PER_HOUR: '100000', FANOTES_SYNC_LOGIN_PER_15MIN: '100000', FANOTES_SYNC_PRELOGIN_PER_15MIN: '100000', FANOTES_FANOTE_MIGRATION: '1' })
const quiet = (original) => (...args) => { if (!(typeof args[0] === 'string' && (args[0].startsWith('{"time"') || args[0].startsWith('[sync]')))) original(...args) }
for (const level of ['log', 'warn', 'info', 'error']) console[level] = quiet(console[level])

let handleSyncRequest
export const requests = []
const httpServer = createServer(async (request, response) => {
  const entry = { method: request.method, url: request.url, client: request.headers['x-fanotes-client'] ?? null, status: 0 }
  requests.push(entry)
  // Some limits count per client address, and here hundreds of devices share one.
  request.headers['x-real-ip'] = `10.0.${requests.length >> 8 & 255}.${requests.length & 255}`
  response.on('finish', () => { entry.status = response.statusCode })
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => { httpServer.listen(0, '127.0.0.1', resolve) })
httpServer.unref()
export const ORIGIN = `http://127.0.0.1:${httpServer.address().port}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
if (process.argv.includes('--large')) {
  // A new account has 1 GiB.
  process.env.FANOTES_SYNC_NEW_ACCOUNT_DAYS = '0'
  // 20000 uploads would wait a quarter of an hour for the limit of 1200 requests in a minute.
  registerHooks({ load: (url, context, next) => {
    const result = next(url, context)
    return url.endsWith('/fanotes-site/sync-api.mjs') ? { ...result, source: String(result.source).replace(', 1200, 60 * 1000)', ', 1e9, 60 * 1000)') } : result
  } })
}
;({ handleSyncRequest } = await import('../../../fanotes-site/sync-api.mjs'))

const bundled = path.join(scratch, 'folder-sync-test.mjs')
await bundle({ entry: fileURLToPath(new URL('./folder-sync-entry.mjs', import.meta.url)), outfile: bundled, ...(process.env.FOLDER_SYNC_IMPORTER ? { importer: process.env.FOLDER_SYNC_IMPORTER } : {}) })
export const sync = await import(pathToFileURL(bundled).href)

/** The real build, as it is installed. */
export const buildCommand = async () => path.join(await buildFolderSync(path.join(scratch, 'build')), 'fanotes-folder-sync.mjs')

// ── What a share cannot do ─────────────────────────────────────────────────────────────────────────────────────────
// Found out on the share itself, and only there: a local run never skips. Whatever is skipped is printed.
export const skipped = (what) => console.log(`       skipped on this share: ${what}`)
/** The names the share keeps as they are. Others it refuses, or lists under a short name it made up. */
export const possible = (names) => {
  if (!onShare) return names
  const impossible = names.filter((name, index) => {
    const place = files(placeFor(`names-${process.pid}-${counter += 1}-${index}`))
    try { place.write(name, 'x'); return !place.list({ all: true }).includes(name) } catch { return true } finally { fs.rmSync(place.at('.'), { recursive: true, force: true }) }
  })
  if (impossible.length) skipped(`names it cannot hold: ${impossible.map((name) => JSON.stringify(name)).join(', ')}`)
  return names.filter((name) => !impossible.includes(name))
}
export const canLink = () => {
  if (!onShare) return true
  const link = placeFor(`link-${process.pid}`)
  try { fs.symlinkSync(folders, link); fs.unlinkSync(link); return true } catch (error) { if (['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS', 'EACCES'].includes(error.code)) return false; throw error }
}
/** Whether a file written anew with its old size and date gets another change time. */
let separate = null
export const hasChangeTime = async () => {
  if (!onShare) return true
  return separate ??= (async () => {
    const place = files(placeFor(`times-${process.pid}`))
    const date = Math.round(Date.now()) - 60_000
    const look = async (text) => { place.write('file', text, date); await rest(); return Math.round(fs.statSync(place.at('file')).ctimeMs) }
    return await look('one') !== await look('two')
  })()
}

let counter = 0
const files = (root) => ({
  at: (relative) => path.join(root, ...relative.split('/')),
  write(relative, data, mtimeMs) {
    const target = this.at(relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, data)
    if (mtimeMs) fs.utimesSync(target, new Date(mtimeMs), new Date(mtimeMs))
  },
  read(relative) { try { return fs.readFileSync(this.at(relative), 'utf8') } catch { return null } },
  has(relative) { return fs.existsSync(this.at(relative)) },
  remove(relative) { fs.rmSync(this.at(relative), { recursive: true, force: true }) },
  /** Every file but `.fanotes/`, sorted; with `all` everything. */
  list({ all = false } = {}) {
    const out = []
    const walk = (directory, prefix) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name
        if (!all && relative === '.fanotes') continue
        if (entry.isDirectory()) walk(path.join(directory, entry.name), relative)
        else out.push(relative)
      }
    }
    walk(root, '')
    return out.sort()
  },
})

/** A desktop as the app builds it: what the user deletes is marked, what only vanished is put back. */
export const makeDesktop = async (name = 'Laptop') => {
  const root = path.join(scratch, `desktop-${counter += 1}`)
  const vault = path.join(root, 'vault')
  fs.mkdirSync(vault, { recursive: true })
  const host = sync.createSyncHost({ vaultRoot: async () => vault, userDataDirectory: path.join(root, 'data'), safeStorage: { isEncryptionAvailable: () => false }, trashItem: async (target) => { fs.rmSync(target) } })
  const engine = new sync.SyncEngine(new sync.SyncApi(ORIGIN))
  let vaultSync = true
  engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, vaultSync: () => vaultSync, setVaultSync: (on) => { vaultSync = on }, appVersion: () => '2026.12.1' })
  await engine.start()
  return {
    ...files(vault), engine,
    async sync() {
      await engine.syncNow('manual')
      const state = engine.getState()
      if (state.status !== 'idle') throw new Error(`desktop: ${state.status} ${state.error}`)
      return state
    },
    async removeNote(relative) { fs.rmSync(path.join(vault, ...relative.split('/')), { recursive: true }); engine.markDeleted(relative) },
    allow() { vaultSync = true; engine.vaultSyncChanged() },
  }
}

/** Moves the account to the .fanote format, as the desktop does after it converted its notes. */
export const convertAccount = async ({ desktop: { engine } }) => {
  if ((await engine.fanoteFormatState()).state === 'converted') return
  for (const step of [['request'], ['claim'], ['progress', { done: 0, total: 1 }], ['done']]) await engine.fanoteFormatStep(...step)
}

/** A new account with one desktop on it. The keys are derived once per account, so most checks share one. */
export const makeAccount = async () => {
  const username = `person${counter += 1}x${Date.now().toString(36)}`
  const desktop = await makeDesktop()
  await desktop.engine.createAccount({ username, password: PASSWORD })
  desktop.allow()
  await desktop.sync()
  return { username, desktop }
}

/** What the `login` command does, without the terminal. */
export const signIn = async (folder, stateDir, username) => {
  const host = sync.createSyncHost({ vaultRoot: async () => folder, userDataDirectory: stateDir, safeStorage: { isEncryptionAvailable: () => false } })
  const engine = new sync.SyncEngine(new sync.SyncApi(ORIGIN))
  engine.attach(host, { platform: 'linux', deviceName: () => 'Network folder', automatic: () => false, vaultSync: () => false, appVersion: () => '2026.12.1' })
  await engine.login(username, PASSWORD)
  await engine.kdfUpgradeSettled()
  engine.dispose()
}

/**
 * The service on a folder of its own. `mounted` plays the mount table. `restart()` is a new process on the same folder
 * and state. Its `turns(n)` are looks far enough apart for a file to count as settled.
 */
export const makeFolder = async (account, { config: extra = {}, importer = null, signIn: withSignIn = true, unprotected = null, folder: givenFolder = null, adopt = false, longWaitMs = 100, pdfWaitMs } = {}) => {
  const name = `nas-${counter += 1}`
  const root = path.join(scratch, name)
  const folder = givenFolder ?? path.join(placeFor(name), 'notes')
  fs.mkdirSync(folder, { recursive: true })
  const mounts = { type: 'cifs', mounted: true }
  const readMounts = async () => `1 0 8:1 / / rw - ext4 /dev/root rw\n${mounts.mounted ? `2 1 0:50 / ${folder} rw shared:1 - ${mounts.type} //server/share rw\n` : ''}`
  const config = {
    ...sync.checkConfig({ folder, stateDir: path.join(root, 'state'), deviceName: 'Network folder', server: ORIGIN, mount: { required: true, types: ['cifs'] }, ...extra }),
    settleSeconds: 0.03, pollSeconds: 0.05, remoteSeconds: 0.001,
    ...(['limit', 'all'].includes(unprotected) ? { maxDeletes: Infinity, maxDeletePercent: Infinity } : {}),
  }
  sync.makeStateDir(config.stateDir)
  await sync.setUpFolder({ config, adopt, readMounts, writeState: (name, value) => sync.writeJson(config.stateDir, name, value) })
  if (withSignIn) await signIn(folder, config.stateDir, account.username)
  const logs = []
  const bench = {
    ...files(folder), root, folder,
    /** Beside the folder, on the same file system. */
    beside: (other) => path.join(path.dirname(folder), other),
    config, mounts, logs,
    current: null, context: null,
    /** What was there when a share could only be taken away on paper. */
    left: null,
    /** How far the service's clock is ahead. */
    clockAhead: 0,
    async restart({ fault, fetchImpl, folderIo } = {}) {
      if (bench.context) bench.context.dead = true
      const context = { dead: false, fault: fault ?? null, fetch: fetchImpl ?? null }
      bench.context = context
      const service = sync.createService({
        config, anchor: sync.readAnchor(config.stateDir), appVersion: '2026.12.1', safeStorage: { isEncryptionAvailable: () => false },
        importer, importerSettleMs: 30, readMounts, folderIo, longWaitMs, pdfWaitMs, wallClock: () => Date.now() + bench.clockAhead,
        log: (level, event, details) => logs.push(JSON.stringify({ level, event, ...details })),
        ...(['guard', 'all'].includes(unprotected) ? { guard: { check: async () => undefined } } : {}),
        fetchImpl: async (...args) => {
          if (context.dead) return never
          if (context.fetch) return context.fetch(...args)
          return fetch(...args)
        },
      })
      bench.current = service
      await world.run(context, () => service.begin())
      return service
    },
    async turn(force = true) {
      if (onShare) await rest()
      return world.run(bench.context, () => bench.current.turn(force))
    },
    async turns(count = 2) { for (let index = 0; index < count; index += 1) { await bench.turn(); await sleep(35) } return bench.state() },
    state: () => { const { state, reason } = bench.current.status; return reason ? `${state}:${reason}` : state },
    statusFile: () => JSON.parse(fs.readFileSync(path.join(config.stateDir, 'status.json'), 'utf8')),
    trashed: (kind) => { try { return files(path.join(folder, sync.TRASH_PATH)).list({ all: true }).filter((name) => name.split('/')[1] === kind).map((name) => name.split('/').slice(2).join('/')) } catch { return [] } },
    /** The folder is gone: an empty directory where the share was, as after an unmount. */
    unplug({ keep = null } = {}) {
      try { fs.renameSync(folder, `${folder}.away`) } catch (error) {
        if (!onShare || keep || !['EACCES', 'EBUSY', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error
        // An SMB server does not rename a folder while a file in it is open: only the mount table says that it is away.
        skipped('an empty folder in its place, since a file in it is open')
        bench.left = new Set(files(folder).list({ all: true }))
        mounts.mounted = false
        return
      }
      fs.mkdirSync(folder)
      if (keep) fs.mkdirSync(path.join(folder, keep))
      else mounts.mounted = false
    },
    plug() {
      if (bench.left) {
        const before = bench.left
        bench.left = null
        mounts.mounted = true
        return files(folder).list({ all: true }).filter((name) => !before.has(name))
      }
      const strays = files(folder).list({ all: true })
      fs.rmSync(folder, { recursive: true })
      fs.renameSync(`${folder}.away`, folder)
      mounts.mounted = true
      return strays
    },
    device: () => JSON.parse(fs.readFileSync(path.join(config.stateDir, 'status.json'), 'utf8')),
  }
  await bench.restart()
  return bench
}
