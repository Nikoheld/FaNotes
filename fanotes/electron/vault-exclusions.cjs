'use strict'

// Folder exclusion lists hold vault-relative paths, so they belong to one vault. The settings object keeps
// exposing the two flat fields (they always describe the CURRENT vault); config.json additionally stores a
// map keyed by the vault id so that switching vaults swaps the lists instead of carrying them over.
const crypto = require('node:crypto')
const path = require('node:path')

const EXCLUSION_KEYS = ['syncExcludedFolders', 'mcpExcludedFolders']
const MAX_VAULTS = 200

const vaultKey = (root) => crypto.createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 32)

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
function recordFor(map, root, settings) {
  const out = { ...(map ?? {}) }
  if (!root) return out
  const key = vaultKey(root)
  const next = {}
  for (const name of EXCLUSION_KEYS) { const text = clean(settings?.[name]); if (text) next[name] = text }
  if (Object.keys(next).length) out[key] = next
  else delete out[key]
  return out
}

/** Returns `settings` with the lists of `root` (empty for a vault without any). */
function applyFor(map, root, settings) {
  const entry = root ? (map ?? {})[vaultKey(root)] : null
  const next = { ...settings }
  for (const name of EXCLUSION_KEYS) next[name] = entry?.[name] ?? ''
  return next
}

module.exports = { EXCLUSION_KEYS, applyFor, recordFor, sanitizeMap, vaultKey }
