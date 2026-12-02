'use strict'

// Keeps the vault path from ever being lost (QA D-1). Builds up to 2026.12.1 could write `"vaultPath": null` into
// config.json while the vault was open (a migration persisted the config before the vault path had been read);
// an unclean exit in that session made the next start create a new empty vault. This module:
// - reads the vault path from a parsed config (`vaultPathFromConfig`),
// - remembers the last vault that was in use in its own small file (`last-vault.json`, written only when it changes),
// - finds the previous vault again when config.json has none (`recoveryCandidates`): the remembered path first,
//   then vault paths named by folder-locations.json and damaged-config backups, then folders that carry the
//   FaNotes vault marker in a few usual places. Only the remembered path is reopened without asking; the others
//   are offered to the user, never picked silently.

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const LAST_VAULT_FILE = 'last-vault.json'
const VAULT_MARKERS = ['.fanotes', '.lernwerk']
const MAX_PATH_LENGTH = 4096

/** The vault path a parsed config names, resolved, or null when it names none (missing, null, relative, too long). */
function vaultPathFromConfig(parsed) {
  const value = parsed && typeof parsed === 'object' ? parsed.vaultPath : null
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH || !path.isAbsolute(value)) return null
  return path.resolve(value)
}

/** The path to write into config.json: the given one, or the last known one when the caller has none (never null over a known vault). */
function vaultPathForDisk(vaultPath, lastKnownVaultPath) {
  return vaultPath || lastKnownVaultPath || null
}

async function readLastVault(userData) {
  try {
    const file = path.join(userData, LAST_VAULT_FILE)
    const info = await fsp.lstat(file)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 16 * 1024) return null
    return vaultPathFromConfig(JSON.parse(await fsp.readFile(file, 'utf8')))
  } catch {
    return null
  }
}

/** Remembers `vaultPath` as the last vault in use. `write(file, text)` must replace the file atomically. */
async function rememberLastVault(userData, vaultPath, write) {
  if (!vaultPath || !path.isAbsolute(vaultPath)) return
  const resolved = path.resolve(vaultPath)
  if ((await readLastVault(userData)) === resolved) return
  await write(path.join(userData, LAST_VAULT_FILE), `${JSON.stringify({ version: 1, vaultPath: resolved, at: new Date().toISOString() }, null, 2)}\n`)
}

/** True when `directory` is a real folder (not a link) that holds the FaNotes vault marker folder. */
async function looksLikeVault(directory) {
  try {
    const info = await fsp.lstat(directory)
    if (!info.isDirectory() || info.isSymbolicLink()) return false
    for (const marker of VAULT_MARKERS) {
      const inner = await fsp.lstat(path.join(directory, marker)).catch(() => null)
      if (inner?.isDirectory() && !inner.isSymbolicLink()) return true
    }
  } catch {
    // Missing or unreadable: not a vault we can offer.
  }
  return false
}

function vaultsFromFolderLocations(userData) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(userData, 'folder-locations.json'), 'utf8'))
    return Object.keys(parsed?.vaults ?? {}).filter((key) => path.isAbsolute(key))
  } catch {
    return []
  }
}

function vaultsFromConfigBackups(userData) {
  const found = []
  let names = []
  try { names = fs.readdirSync(userData) } catch { return found }
  for (const name of names.filter((entry) => /^config\.json\.(corrupt-|bak)/u.test(entry)).sort().reverse()) {
    try {
      const file = path.join(userData, name)
      if (fs.statSync(file).size > 2 * 1024 * 1024) continue
      const vault = vaultPathFromConfig(JSON.parse(fs.readFileSync(file, 'utf8')))
      if (vault) found.push(vault)
    } catch {
      // A damaged backup names no vault.
    }
  }
  return found
}

/** Folders up to two levels below the usual places that carry the vault marker, newest marker first. */
async function markedVaultsNear(places) {
  const found = []
  const visit = async (directory, depth) => {
    if (await looksLikeVault(directory)) {
      let at = 0
      for (const marker of VAULT_MARKERS) {
        const info = await fsp.stat(path.join(directory, marker)).catch(() => null)
        if (info) at = Math.max(at, info.mtimeMs)
      }
      found.push({ vaultPath: directory, at })
      return
    }
    if (depth === 0) return
    let entries = []
    try { entries = await fsp.readdir(directory, { withFileTypes: true }) } catch { return }
    for (const entry of entries.slice(0, 400)) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue
      await visit(path.join(directory, entry.name), depth - 1)
    }
  }
  for (const place of places) if (place) await visit(path.resolve(place), 2)
  return found.sort((a, b) => b.at - a.at).map((entry) => entry.vaultPath)
}

/**
 * Where the previous vault may be, best first: [{ vaultPath, certain }]. `certain` is true only for the path this
 * app remembered itself in last-vault.json; every other entry needs the user's confirmation.
 * `searchPlaces` are folders to look into for marked vaults (home, Documents, Desktop).
 */
async function recoveryCandidates({ userData, searchPlaces = [], platform = process.platform }) {
  const out = []
  const seen = new Set()
  const add = async (vaultPath, certain) => {
    if (!vaultPath) return
    const key = platform === 'win32' ? path.resolve(vaultPath).toLowerCase() : path.resolve(vaultPath)
    if (seen.has(key)) return
    seen.add(key)
    if (await looksLikeVault(vaultPath)) out.push({ vaultPath: path.resolve(vaultPath), certain })
  }
  await add(await readLastVault(userData), true)
  for (const vault of vaultsFromConfigBackups(userData)) await add(vault, false)
  for (const vault of vaultsFromFolderLocations(userData)) await add(vault, false)
  for (const vault of await markedVaultsNear(searchPlaces)) await add(vault, false)
  return out
}

module.exports = {
  LAST_VAULT_FILE,
  looksLikeVault,
  readLastVault,
  recoveryCandidates,
  rememberLastVault,
  vaultPathForDisk,
  vaultPathFromConfig,
}
