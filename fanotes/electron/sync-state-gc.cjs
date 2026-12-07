'use strict'

// Housekeeping of the `sync/` folder in the user-data directory. It holds, next to each other:
//   state-<32 hex>.json   the sync state of one vault (`{"version":1,"accountId":...}`),
//   state-<64 hex>.json   merge-base slots (`{"v":1,"kind":"merge-base","id":...}`), one per tracked note, written by
//                         the sync engine so a later clash can be merged three-way,
//   state-<64 hex>.json   other stores of the engine (live share rooms, share lists, public-share bindings).
// Merge bases are only ever read for the exact version a vault state tracks (engine.ts `loadBase`), so a slot nobody
// tracks any more, or one whose version differs from the tracked one, can never be used. They piled up (384 files,
// 182 MB) because slots of deleted notes, replaced revisions and vaults that are gone were never removed.
//
// Safety rules: other stores are never touched; the slots are only collected when every vault state could be read;
// a slot must be unused for `orphanMinAgeMs` (a base is written behind the cycle, before its state is saved); a vault
// state is only removed when its vault is not configured any more and it was not written for `staleVaultMs`. Running
// it never deletes a base that the next merge could use. It runs in a worker thread (sync-state-gc-worker.cjs), so
// the parsing of multi-MB states never blocks the main process.

const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')

const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULTS = Object.freeze({
  orphanMinAgeMs: DAY_MS,
  staleVaultMs: 90 * DAY_MS,
  maxBaseBytes: 768 * 1024 * 1024,
  tempMaxAgeMs: DAY_MS,
})
const STATE_FILE = /^state-([a-f0-9]{16,64})\.json$/u
const MERGE_BASE_HEAD = /^\{"v":1,"kind":"merge-base","id":"((?:[^"\\]|\\.){1,400})","revision":(\d+),"sha256":"([0-9a-f]{0,64})"/u
const VAULT_STATE_HEAD = /^\{"version":1,/u
const HEAD_BYTES = 640

const slotName = (accountId, vaultId, id) =>
  crypto.createHash('sha256').update(`fanotes-sync-merge-base\n${accountId}\n${vaultId}\n${id}`).digest('hex')

async function readHead(file) {
  const handle = await fsp.open(file, 'r')
  try {
    const buffer = Buffer.alloc(HEAD_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0)
    return buffer.toString('utf8', 0, bytesRead)
  } finally {
    await handle.close()
  }
}

/**
 * @param {object} options
 * @param {string} options.directory  the `sync/` folder
 * @param {Set<string>|null} [options.configuredVaultIds]  vault ids (32 hex) of every vault the app knows; null skips the stale-vault pass
 * @param {number} [options.now]
 * @param {boolean} [options.dryRun]
 */
async function compactSyncStates(options) {
  const { directory, configuredVaultIds = null, now = Date.now(), dryRun = false } = options
  const limits = { ...DEFAULTS, ...(options.limits || {}) }
  const report = { scanned: 0, mergeBases: 0, vaultStates: 0, removedSlots: 0, removedSlotBytes: 0, removedVaultStates: 0, removedVaultBytes: 0, removedTemp: 0, keptSlotBytes: 0, skipped: null }
  let names
  try {
    names = await fsp.readdir(directory)
  } catch (error) {
    if (error?.code === 'ENOENT') return report
    throw error
  }

  const remove = async (file, info) => {
    if (dryRun) return true
    // Look again right before removing: a file written meanwhile (a base the engine just stored) stays.
    const fresh = await fsp.lstat(file).catch(() => null)
    if (!fresh || fresh.mtimeMs !== info.mtimeMs || fresh.size !== info.size) return false
    await fsp.rm(file, { force: true })
    return true
  }

  const vaults = []
  const slots = []
  for (const name of names) {
    const file = path.join(directory, name)
    if (/^\.fanotes-.*\.tmp$/u.test(name)) {
      const info = await fsp.lstat(file).catch(() => null)
      if (info?.isFile() && now - info.mtimeMs > limits.tempMaxAgeMs && await remove(file, info)) report.removedTemp += 1
      continue
    }
    const match = STATE_FILE.exec(name)
    if (!match) continue
    const info = await fsp.lstat(file).catch(() => null)
    if (!info || !info.isFile()) continue
    report.scanned += 1
    let head = ''
    try { head = await readHead(file) } catch { continue }
    const base = MERGE_BASE_HEAD.exec(head)
    if (base) {
      slots.push({ file, name: match[1], info, id: base[1], revision: Number(base[2]), sha256: base[3] })
    } else if (VAULT_STATE_HEAD.test(head) && match[1].length === 32) {
      vaults.push({ file, vaultId: match[1], info })
    }
  }
  report.mergeBases = slots.length
  report.vaultStates = vaults.length

  // Vault states of vaults the app does not know any more and that no cycle wrote for a long time.
  let liveVaults = vaults
  if (configuredVaultIds && configuredVaultIds.size > 0) {
    liveVaults = []
    for (const vault of vaults) {
      if (!configuredVaultIds.has(vault.vaultId) && now - vault.info.mtimeMs > limits.staleVaultMs) {
        if (await remove(vault.file, vault.info)) {
          report.removedVaultStates += 1
          report.removedVaultBytes += vault.info.size
          continue
        }
      }
      liveVaults.push(vault)
    }
  }

  // Which slot each remaining vault state tracks (and at which version).
  const wanted = new Map()
  for (const vault of liveVaults) {
    let parsed
    try {
      parsed = JSON.parse(await fsp.readFile(vault.file, 'utf8'))
    } catch {
      report.skipped = `vault state ${vault.vaultId} unreadable`
      return report
    }
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1 || typeof parsed.accountId !== 'string' || typeof parsed.files !== 'object') {
      // Not a state this version knows (a sign-out marker, a newer layout): keep every slot to be safe.
      if (parsed?.signedOutFrom) continue
      report.skipped = `vault state ${vault.vaultId} has an unknown layout`
      return report
    }
    for (const entry of Object.values(parsed.files || {})) {
      if (!entry || typeof entry.id !== 'string') continue
      wanted.set(slotName(parsed.accountId, vault.vaultId, entry.id), { revision: Number(entry.revision) || 0, sha256: String(entry.sha256 || '') })
    }
  }

  const keep = []
  for (const slot of slots) {
    const tracked = wanted.get(slot.name)
    const usable = tracked && tracked.revision === slot.revision && tracked.sha256 === slot.sha256
    if (usable) {
      keep.push(slot)
      continue
    }
    if (now - slot.info.mtimeMs < limits.orphanMinAgeMs) {
      keep.push(slot)
      continue
    }
    if (await remove(slot.file, slot.info)) {
      report.removedSlots += 1
      report.removedSlotBytes += slot.info.size
    } else {
      keep.push(slot)
    }
  }

  // Hard cap: the least recently written bases go first (a missing base only means a clash keeps both files).
  let total = keep.reduce((sum, slot) => sum + slot.info.size, 0)
  keep.sort((a, b) => a.info.mtimeMs - b.info.mtimeMs)
  for (const slot of keep) {
    if (total <= limits.maxBaseBytes) break
    if (await remove(slot.file, slot.info)) {
      total -= slot.info.size
      report.removedSlots += 1
      report.removedSlotBytes += slot.info.size
    }
  }
  report.keptSlotBytes = total
  return report
}

module.exports = { compactSyncStates, slotName, DEFAULTS }
