'use strict'

// What the profile folder says: settings, sync state, updates, linked folders, add-ons. Only the files named here are
// opened. Never: sync/account.*, sync/device-keys.*, mcp-local.json, the browser's own stores. From every file only the
// fields listed here go on, so a new field (a key, a nonce) stays inside until somebody adds it.

const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { mapFor } = require('../../folder-locations.cjs')
const { isObject, listDir, readJson, readText, sizeOf, statOf } = require('../readonly.cjs')

const MB = 1024 * 1024
const VERSION = /^[0-9][0-9A-Za-z.+-]{0,39}$/u
const WORD = /^[A-Za-z][A-Za-z0-9_-]{0,59}$/u
const REMOTE_ID = /^[A-Za-z0-9_-]{8,80}$/u

const text = (value) => (typeof value === 'string' && value ? value : null)
const number = (value) => (Number.isFinite(value) ? value : null)
const version = (value) => (typeof value === 'string' && VERSION.test(value) ? value : null)
const word = (value) => (typeof value === 'string' && WORD.test(value) ? value : null)
const time = (value) => { const at = typeof value === 'number' ? value : Date.parse(value); return Number.isFinite(at) && Math.abs(at) < 8.64e15 ? new Date(at).toISOString() : null }

function readConfig(userData) {
  const { value, missing, error } = readJson(path.join(userData, 'config.json'), 2 * MB)
  const settings = isObject(value?.settings) ? value.settings : {}
  const chosen = typeof value?.vaultPath === 'string' && path.isAbsolute(value.vaultPath) ? path.resolve(value.vaultPath) : ''
  let root = ''
  // As the app does it. It decides the sync state's name, and it is the folder links are kept under.
  try { root = chosen && fs.statSync(chosen).isDirectory() ? fs.realpathSync.native(chosen) : '' } catch { /* not there now */ }
  return { settings, chosen, root, missing: Boolean(missing), error: error ?? (value !== undefined && !isObject(value) ? 'damaged' : null) }
}

/** The folders linked to other places, without the repair of folder-locations.cjs. */
function readLinkedFolders(userData, root) {
  const { value, error } = readJson(path.join(userData, 'folder-locations.json'), 512 * 1024)
  if (value === undefined) return { map: {}, error: error ?? null }
  if (value?.version !== 1 || !isObject(value.vaults)) return { map: {}, error: 'damaged' }
  return { map: mapFor(value, root), error: null }
}

const vaultIdOf = (root) => crypto.createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 32)

function readSyncState(userData, root) {
  const id = vaultIdOf(root)
  const { value, missing, error } = readJson(path.join(userData, 'sync', `state-${id}.json`), 64 * MB)
  const removed = path.join(userData, 'sync', 'removed', id)
  const kept = listDir(removed).filter((item) => item.isDirectory()).length
  if (missing || error || !isObject(value)) return { found: !missing, error: missing ? null : error ?? 'damaged', removedRounds: kept }
  const list = (items) => (Array.isArray(items) ? items : [])
  const files = new Map()
  for (const [name, base] of Object.entries(isObject(value.files) ? value.files : {})) {
    if (isObject(base)) files.set(name, { revision: number(base.revision), size: number(base.size), mtimeMs: number(base.mtimeMs), sha256: /^[0-9a-f]{64}$/u.test(base.sha256) ? base.sha256 : null, blank: base.blank === true, id: REMOTE_ID.test(base.id) ? base.id : null })
  }
  return {
    found: true, error: null, removedRounds: kept,
    account: text(value.accountId), lastSyncAt: time(value.lastSyncAt), files,
    ctimes: isObject(value.ctimes) ? value.ctimes : {},
    conflicts: list(value.conflicts).filter((item) => text(item?.path) && text(item?.copyPath)).map((item) => ({ path: item.path, copyPath: item.copyPath, at: time(item.at) })),
    pendingDeletes: list(value.pendingDeletes).filter(text),
    // The names in entries from the server are encrypted: only ids, matched to a file where one is known.
    skipped: list(value.skipped).filter(isObject).map((item) => ({ id: REMOTE_ID.test(item.id) ? item.id : null, held: item.held === true, revision: number(item.revision), deleted: item.deleted === true })),
    pendingRenames: list(value.pendingRenames).filter((item) => text(item?.from) && text(item?.to)).map((item) => ({ from: item.from, to: item.to, sent: item.sent === true })),
    excluded: list(value.excluded).filter(text),
    withoutAttachments: value.withoutAttachments === true,
    otherVault: Boolean(value.foreignVault), signedOut: isObject(value.signedOutFrom),
    uploads: Object.entries(isObject(value.uploads) ? value.uploads : {}).filter(([, item]) => isObject(item)).map(([name, item]) => ({ path: text(item.path) ?? name, size: number(item.size), createdAt: time(item.createdAt) })),
  }
}

const PHASES = /^(?:manifest|download|delta|verify|install|check|prepare|[a-z][a-z-]{2,30})$/u
/** The lines of a log whose format is known; free text and addresses in them are left out. */
const lastLines = (file, parse, max = 400) => {
  let lines = []
  try { lines = readText(file, 4 * MB).split('\n').filter(Boolean) } catch { return [] }
  return lines.slice(-max).flatMap((line) => { const item = parse(line); return item ? [item] : [] })
}
const pairs = (line) => Object.fromEntries([...line.matchAll(/(?:^|\s)([a-z]{2,10})=([^\s"]{1,60})/gu)].map((match) => [match[1], match[2]]))
const logLine = (line) => {
  const at = time(line.split(' ', 1)[0])
  if (!at) return null
  const found = pairs(line)
  const [, phase, kind] = line.split(' ')
  return {
    at,
    ...(word(found.result) ? { result: found.result } : { phase: PHASES.test(phase) ? phase : 'unknown', kind: word(kind) ?? 'unknown' }),
    ...(version(found.version) ? { version: found.version } : {}), ...(version(found.latest) ? { latest: found.latest } : {}),
    ...(/^\d{3}$/u.test(found.status) ? { status: Number(found.status) } : {}), ...(word(found.code) ? { code: found.code } : {}),
    ...(/^\d{1,9}$/u.test(found.failures) ? { failures: Number(found.failures) } : {}), ...(/^\d{1,9}$/u.test(found.ms) ? { ms: Number(found.ms) } : {}),
  }
}

function readUpdates(userData) {
  const folder = path.join(userData, 'updates')
  const read = (name) => readJson(path.join(folder, name), 64 * 1024)
  const attempt = (value) => (isObject(value) && version(value.version) ? {
    version: value.version, ...(word(value.reason) ? { reason: value.reason } : {}), ...(typeof value.ok === 'boolean' ? { ok: value.ok } : {}), ...(version(value.fromVersion) ? { from: value.fromVersion } : {}), at: time(value.at ?? value.updatedAt),
  } : null)
  const { value: state, error } = read('state.json')
  const { value: status } = read('background-status.json')
  const seen = isObject(state?.highestSeenVersions) ? Object.entries(state.highestSeenVersions).filter(([channel, item]) => word(channel) && version(item)) : []
  return {
    ...(error ? { error } : {}),
    highestSeen: Object.fromEntries(seen), pending: attempt(state?.pendingInstall), failed: attempt(state?.failedInstall),
    lastInstall: attempt(read('install-result.json').value), unfinishedAttempt: attempt(read('install-attempt.json').value),
    background: isObject(status) ? { at: time(status.lastRunAt), result: word(status.result), latest: version(status.latestVersion), failures: number(status.failures), nextAllowedAt: time(status.nextAllowedAt) } : null,
    runs: lastLines(path.join(folder, 'background.log'), logLine), downloadFailures: lastLines(path.join(folder, 'download-failures.log'), logLine),
    installLog: (() => { const info = statOf(path.join(folder, 'install.log')); return info ? { bytes: info.size, at: time(info.mtimeMs) } : null })(),
  }
}

/** Work the app could not save at a close, and copies of damaged files it put aside. */
function readLeftBehind(userData) {
  const batches = listDir(path.join(userData, 'unsaved')).filter((item) => item.isDirectory()).map((item) => {
    const { value, missing, error } = readJson(path.join(userData, 'unsaved', item.name, 'batch.json'), 4 * MB)
    return { at: time(value?.at) ?? time(statOf(path.join(userData, 'unsaved', item.name))?.mtimeMs), items: Array.isArray(value?.items) ? value.items.length : null, ...(missing ? { unfinished: true } : {}), ...(error ? { error } : {}) }
  })
  const aside = listDir(userData).filter((item) => item.isFile() && /\.(?:corrupt|damaged|broken|unreadable)[-.]/u.test(item.name)).map((item) => ({ file: /^[a-z-]+\.json/u.exec(item.name)?.[0] ?? 'other', at: time(statOf(path.join(userData, item.name))?.mtimeMs) }))
  return { unsaved: batches, aside }
}

const FILE_SYSTEMS = { 0xef53: 'ext4', 0x9123683e: 'btrfs', 0x58465342: 'xfs', 0x01021994: 'tmpfs', 0x6969: 'nfs', 0xff534d42: 'smb', 0xfe534d42: 'smb', 0x517b: 'smb', 0x65735546: 'fuse', 0x4d44: 'fat', 0x2011bab0: 'exfat', 0x5346544e: 'ntfs', 0x7366746e: 'ntfs', 0x2fc12fc1: 'zfs', 0xf2f52010: 'f2fs', 0x794c7630: 'overlay' }
const diskOf = (folder) => {
  try {
    const found = fs.statfsSync(folder)
    return { fileSystem: process.platform === 'linux' ? FILE_SYSTEMS[found.type] ?? `0x${Number(found.type).toString(16)}` : 'unknown', freeBytes: found.bavail * found.bsize, totalBytes: found.blocks * found.bsize }
  } catch { return null }
}

function readEnvironment(userData, root) {
  const cpus = os.cpus()
  return {
    system: { platform: process.platform, release: os.release(), arch: process.arch, processors: cpus.length, processor: cpus[0]?.model ?? null, memoryBytes: os.totalmem(), freeMemoryBytes: os.freemem(), upSeconds: Math.round(os.uptime()) },
    reader: { node: process.versions.node, electron: process.versions.electron ?? null },
    disks: { profile: diskOf(userData), vault: root ? diskOf(root) : null },
    addons: listDir(path.join(userData, 'addons')).filter((item) => item.isDirectory() && !item.name.startsWith('.')).map((item) => item.name).slice(0, 100),
    profile: Object.fromEntries(['.audit', 'sync', 'updates', 'unsaved', 'undo-trash', 'search-index', 'page-stats', 'addons'].map((name) => [name === '.audit' ? 'journal' : name, sizeOf(path.join(userData, name))])),
  }
}

module.exports = { readConfig, readEnvironment, readLeftBehind, readLinkedFolders, readSyncState, readUpdates, time, vaultIdOf, version, word }
