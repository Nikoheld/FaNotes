'use strict'

// Folder exclusion lists hold vault-relative paths, so they belong to one vault. The settings object keeps
// exposing the two flat fields (they always describe the CURRENT vault); config.json additionally stores a
// map keyed by the vault id so that switching vaults swaps the lists instead of carrying them over.
const crypto = require('node:crypto')
const path = require('node:path')

const EXCLUSION_KEYS = ['syncExcludedFolders', 'mcpExcludedFolders']
const MAX_VAULTS = 200

const hashOf = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32)

/**
 * The vault id. Windows paths are case-insensitive (`C:\\Notes` and `c:\\notes` are one folder), so there the path is
 * lower-cased before hashing; other platforms hash the resolved path as is.
 */
const vaultKey = (root, platform = process.platform) => (
  platform === 'win32' ? hashOf(path.win32.resolve(root).toLowerCase()) : hashOf(path.resolve(root))
)

/** The current id first, then the id older versions derived from the unfolded path (Windows only): both name this vault. */
const vaultKeys = (root, platform = process.platform) => {
  const keys = [vaultKey(root, platform)]
  if (platform === 'win32') keys.push(hashOf(path.win32.resolve(root)))
  return [...new Set(keys)]
}

const clean = (value) => (typeof value === 'string' ? value.slice(0, 4000) : '')

/** Validates a map read from config.json: { <vaultKey>: { syncExcludedFolders, mcpExcludedFolders } }. */
function sanitizeMap(value) {
  const out = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  for (const [key, entry] of Object.entries(value).slice(0, MAX_VAULTS)) {
    if (!/^[0-9a-f]{32}$/u.test(key) || !entry || typeof entry !== 'object') continue
    const next = {}
    for (const name of EXCLUSION_KEYS) { const text = clean(entry[name]); if (text) next[name] = text }
    if (Object.keys(next).length) out[key] = next
  }
  return out
}

/** Returns a copy of the map in which `root` holds the lists of `settings`. */
function recordFor(map, root, settings, platform = process.platform) {
  const out = { ...(map ?? {}) }
  if (!root) return out
  const [key, ...legacy] = vaultKeys(root, platform)
  for (const old of legacy) delete out[old]
  const next = {}
  for (const name of EXCLUSION_KEYS) { const text = clean(settings?.[name]); if (text) next[name] = text }
  if (Object.keys(next).length) out[key] = next
  else delete out[key]
  return out
}

/** Returns `settings` with the lists of `root` (empty for a vault without any). */
function applyFor(map, root, settings, platform = process.platform) {
  const entry = root ? vaultKeys(root, platform).map((key) => (map ?? {})[key]).find(Boolean) : null
  const next = { ...settings }
  for (const name of EXCLUSION_KEYS) next[name] = entry?.[name] ?? ''
  return next
}

module.exports = { EXCLUSION_KEYS, applyFor, recordFor, sanitizeMap, vaultKey, vaultKeys }
