'use strict'

// Writes, updates and deletes the `.fnsearch` sidecars of one vault in one folder, and keeps the small
// per-profile state file (`<userData>/os-search/state.json`) that the headless search and the D-Bus
// service read. Sidecars live outside the vault, so they are never synced and never shown in the tree.

const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')
const core = require('./os-search-core.cjs')

const MANIFEST = '.fanotes-sidecars.json'
const STATE_DIR = 'os-search'
const STATE_FILE = 'state.json'
const FOLDER_NAME = 'FaNotes Search'

const writeAtomic = async (target, text) => {
  const temporary = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  await fsp.writeFile(temporary, text, { encoding: 'utf8', mode: 0o600 })
  await fsp.rename(temporary, target)
}

const hashText = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 24)

/** `<root>/<vault name> (<id8>)`: readable and unique per vault. */
const vaultFolder = (root, vaultName, vaultId) => path.join(root, FOLDER_NAME, `${core.readableName(vaultName)} (${vaultId.slice(0, 8)})`)

/**
 * @param {{ dir: string, vaultId: string, vaultName: string, excluded?: string[] }} options
 *   `excluded` (from core.parseExcluded) lists folders whose notes never get a sidecar.
 */
function createSidecarStore({ dir, vaultId, vaultName, excluded = [] }) {
  let manifest = null
  let queue = Promise.resolve()

  const load = async () => {
    if (manifest) return manifest
    manifest = {}
    try {
      const parsed = JSON.parse(await fsp.readFile(path.join(dir, MANIFEST), 'utf8'))
      if (parsed && typeof parsed === 'object' && parsed.docs && typeof parsed.docs === 'object') {
        for (const [notePath, entry] of Object.entries(parsed.docs)) {
          if (entry && typeof entry.file === 'string' && /^[^/\\]+\.fnsearch$/u.test(entry.file)) manifest[notePath] = { file: entry.file, hash: String(entry.hash ?? '') }
        }
      }
    } catch { /* first run, or a damaged manifest: the next full sync rebuilds it */ }
    return manifest
  }
  const save = async () => {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    await writeAtomic(path.join(dir, MANIFEST), `${JSON.stringify({ version: 1, vaultId, docs: manifest })}\n`)
  }
  const remove = async (file) => { await fsp.rm(path.join(dir, file), { force: true }).catch(() => undefined) }

  const upsertOne = async (doc) => {
    const notePath = doc.path
    if (!core.validNotePath(notePath) || core.isExcludedPath(notePath, excluded)) return remove1(notePath)
    const units = (doc.units ?? []).filter((unit) => unit && typeof unit.text === 'string' && unit.text.trim())
    if (!units.length) return remove1(notePath)
    const text = core.renderSidecar({ title: doc.title || notePath, notePath, vaultId, vaultName, units })
    const file = core.sidecarFileName(doc.title || notePath, notePath)
    const hash = hashText(text)
    const previous = manifest[notePath]
    if (previous && previous.hash === hash && previous.file === file) return false
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    await writeAtomic(path.join(dir, file), text)
    if (previous && previous.file !== file) await remove(previous.file)
    manifest[notePath] = { file, hash }
    return true
  }
  const remove1 = async (notePath) => {
    const previous = manifest[notePath]
    if (!previous) return false
    await remove(previous.file)
    delete manifest[notePath]
    return true
  }

  /**
   * `upserts`: [{ path, title, units: [{ kind, page?, source, text }] }], `removes`: [path].
   * With `full`, every sidecar not named in `upserts` is deleted (also strays from a crash); with `keep`
   * (a list of paths) every sidecar not in that list is.
   */
  const apply = ({ upserts = [], removes = [], full = false, keep = null } = {}) => {
    const run = async () => {
      await load()
      let changed = 0
      // One document that cannot be written (file system limits, a full disk) must not stop the others or the prune below.
      const failed = []
      for (const notePath of removes) {
        try { if (await remove1(notePath)) changed += 1 } catch { failed.push(notePath) }
      }
      const seen = new Set()
      for (const doc of upserts) {
        seen.add(doc.path)
        try { if (await upsertOne(doc)) changed += 1 } catch { failed.push(doc.path) }
      }
      if (full || keep) {
        const wanted = keep ? new Set(keep) : seen
        for (const notePath of Object.keys(manifest)) {
          if (!wanted.has(notePath) && await remove1(notePath)) changed += 1
        }
        const known = new Set(Object.values(manifest).map((entry) => entry.file))
        for (const name of await fsp.readdir(dir).catch(() => [])) {
          if (name.endsWith(core.SIDECAR_EXTENSION) && !known.has(name)) { await remove(name); changed += 1 }
        }
      }
      if (changed || full || keep) await save()
      return { changed, total: Object.keys(manifest).length, ...(failed.length ? { failed } : {}) }
    }
    const result = queue.then(run, run)
    queue = result.catch(() => undefined)
    return result
  }

  /** Changes the excluded folders and deletes the sidecars that fall into them. */
  const setExcluded = (next) => {
    excluded = next
    const run = async () => {
      await load()
      let changed = 0
      for (const notePath of Object.keys(manifest)) if (core.isExcludedPath(notePath, excluded) && await remove1(notePath)) changed += 1
      if (changed) await save()
      return changed
    }
    const result = queue.then(run, run)
    queue = result.catch(() => undefined)
    return result
  }

  /** Deletes every sidecar of this vault and its folder. */
  const clear = () => {
    const run = async () => {
      await load()
      for (const entry of Object.values(manifest)) await remove(entry.file)
      for (const name of await fsp.readdir(dir).catch(() => [])) if (name.endsWith(core.SIDECAR_EXTENSION)) await remove(name)
      manifest = {}
      await fsp.rm(path.join(dir, MANIFEST), { force: true }).catch(() => undefined)
      await fsp.rmdir(dir).catch(() => undefined)
      await fsp.rmdir(path.dirname(dir)).catch(() => undefined)
    }
    const result = queue.then(run, run)
    queue = result.catch(() => undefined)
    return result
  }

  return { apply, clear, setExcluded, dir, count: async () => Object.keys(await load()).length }
}

// ── profile state (read by the CLI and the D-Bus service) ───────────────────

const statePath = (userData) => path.join(userData, STATE_DIR, STATE_FILE)

/** { enabled, current: vaultId, vaults: { <id>: { name, dir } } }; never throws. */
function readState(userData) {
  try {
    const parsed = JSON.parse(require('node:fs').readFileSync(statePath(userData), 'utf8'))
    const vaults = {}
    for (const [id, vault] of Object.entries(parsed?.vaults ?? {})) {
      if (core.VAULT_ID.test(id) && vault && typeof vault.dir === 'string' && path.isAbsolute(vault.dir)) {
        vaults[id] = { name: String(vault.name ?? ''), dir: vault.dir, ...(typeof vault.path === 'string' ? { path: vault.path } : {}) }
      }
    }
    return { enabled: parsed?.enabled === true, current: core.VAULT_ID.test(parsed?.current ?? '') ? parsed.current : '', vaults }
  } catch {
    return { enabled: false, current: '', vaults: {} }
  }
}

async function writeState(userData, state) {
  await fsp.mkdir(path.join(userData, STATE_DIR), { recursive: true, mode: 0o700 })
  await writeAtomic(statePath(userData), `${JSON.stringify({ version: 1, ...state })}\n`)
}

module.exports = { FOLDER_NAME, createSidecarStore, readState, statePath, vaultFolder, writeState }
