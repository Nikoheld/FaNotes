'use strict'

// Notes and other names appear in the journal and in tool answers as short keyed hashes, never as text. The key is
// random per profile and stays in it, so the same note has the same pseudonym here and nowhere else. Whoever can read
// the vault can turn them back by hashing the paths it holds (lookup), which is what the audit tools do on request.

const fs = require('node:fs')
const path = require('node:path')
const { createHmac, randomBytes } = require('node:crypto')

const NOTE_ID = /^n-[0-9a-f]{12}$/u
const TEXT_ID = /^x-[0-9a-f]{12}$/u
const KEY_HEX = /^[0-9a-f]{64}$/u
const CACHE = 1000

/**
 * Everything of the journal is in this folder of the profile. The dot matters: a vault can hold the profile (the home
 * folder on Windows), and tree, sync, shares, search and backups pass by every name that begins with one.
 */
const auditFolder = (userData) => path.join(userData, '.audit')
const keyFile = (userData) => path.join(auditFolder(userData), 'key')
/** A key whose writing was cut off. */
const KEY_REST = /^key\.[0-9a-f]{8}\.tmp$/u

/** Removes the key and what is left of unfinished ones. True when none is there any more. */
function removeKey(userData) {
  const folder = auditFolder(userData)
  let names = []
  try { names = fs.readdirSync(folder).filter((name) => name === 'key' || KEY_REST.test(name)) } catch (error) { return error?.code === 'ENOENT' }
  for (const name of names) { try { fs.unlinkSync(path.join(folder, name)); names = names.filter((item) => item !== name) } catch { /* counts below */ } }
  return !names.length
}

/** One spelling per note: forward slashes, no slash at the start, composed letters. */
const normalizeNotePath = (value) => String(value ?? '').replace(/\\/gu, '/').replace(/^(?:\.?\/)+/u, '').normalize('NFC')

/**
 * The profile's key, or null when there is none and `create` is not set. A file that is there but damaged is replaced
 * only with `create`: old pseudonyms cannot be resolved without their key anyway. `read`: how a reader that must leave no
 * trace opens it (readonly.cjs).
 */
function loadKey(userData, { create = false, read = (file) => fs.readFileSync(file, 'utf8') } = {}) {
  const file = keyFile(userData)
  try {
    const saved = read(file).trim()
    if (KEY_HEX.test(saved)) return Buffer.from(saved, 'hex')
  } catch (error) {
    // Locked or not allowed is not "missing": a new key would make every older line unreadable.
    if (error?.code !== 'ENOENT') { if (!create) return null; throw error }
  }
  if (!create) return null
  const key = randomBytes(32)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${randomBytes(4).toString('hex')}.tmp`
  try {
    fs.writeFileSync(temporary, `${key.toString('hex')}\n`, { mode: 0o600, flag: 'wx' })
    fs.renameSync(temporary, file)
  } catch (error) {
    try { fs.unlinkSync(temporary) } catch { /* never written */ }
    throw error
  }
  return key
}

function createPseudonyms(key) {
  if (!Buffer.isBuffer(key) || key.length < 16) throw new TypeError('A pseudonym key needs at least 16 bytes.')
  const cache = new Map()
  const hash = (prefix, value) => {
    const slot = `${prefix}${value}`
    const known = cache.get(slot)
    if (known) return known
    const id = `${prefix}-${createHmac('sha256', key).update(`${prefix}\0${value}`).digest('hex').slice(0, 12)}`
    if (cache.size >= CACHE) cache.delete(cache.keys().next().value)
    cache.set(slot, id)
    return id
  }
  /** `n-…` for a path relative to the vault. */
  const note = (notePath) => hash('n', normalizeNotePath(notePath))
  /** `x-…` for any other name: a title, a folder, an account, a device. */
  const text = (value) => hash('x', String(value ?? '').normalize('NFC'))
  return {
    note,
    text,
    /** Map from pseudonym to path for the given paths (the current vault, for example). */
    lookup: (paths) => new Map(Array.from(paths, (item) => [note(item), item])),
  }
}

module.exports = { KEY_HEX, NOTE_ID, TEXT_ID, auditFolder, createPseudonyms, keyFile, loadKey, normalizeNotePath, removeKey }
