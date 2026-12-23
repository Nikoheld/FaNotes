'use strict'

// Protected settings (API keys, tokens, passwords) in config.json.
//
// Stored form per key:
//   fanotes-secret-v1:<base64>        Electron safeStorage (system keyring / DPAPI)
//   fanotes-secret-file-v1:<base64>   fallback when no keyring is available (Linux without a secret service, or the
//                                     "basic_text" backend): encoded, NOT encrypted. config.json is written 0600 in the
//                                     user's private profile folder; the settings page says so.
// A key is never dropped silently:
//   - without a keyring the fallback keeps it across restarts and updates;
//   - a stored value that cannot be decrypted right now (keyring locked, profile moved) stays on disk untouched until
//     the user types a new one;
//   - a save made before the secrets were read keeps the stored value.
// A list setting (`lists`, the share list) is added to rather than typed again, so while a stored value cannot be read
// a new one does not replace it: both are stored, separated by a space, and merged as soon as the old one can be read.
// The fallback is upgraded to safeStorage on the next write once a keyring exists.

const { Buffer } = require('node:buffer')

const ENCRYPTED_PREFIX = 'fanotes-secret-v1:'
const FILE_PREFIX = 'fanotes-secret-file-v1:'

/**
 * `blocked`: the keyring is known not to answer, so it must not be asked now (the call would freeze the app).
 * `lists`: { key: { merge(stored, incoming), isSecret(value) } } for the list settings among `keys`.
 */
function createSecretSettings({ safeStorage, keys, lists = {}, warn = () => {}, blocked = () => false }) {
  /** key -> stored text read from disk this session. */
  const onDisk = new Map()
  /** keys whose stored value was read (or replaced) this session: an empty value now means "cleared". */
  const settled = new Set()
  /** keys whose stored value could not be decrypted: kept as they are, never overwritten with an empty value. */
  const locked = new Set()
  /** list key -> what was last written while its stored value could not be read (`onDisk` stays as it was read). */
  const added = new Map()
  let plaintextFound = false

  const available = () => { if (blocked()) return false; try { return safeStorage.isEncryptionAvailable() } catch { return false } }
  const toFile = (value) => `${FILE_PREFIX}${Buffer.from(value, 'utf8').toString('base64')}`
  const encode = (value) => {
    if (available()) {
      try { return `${ENCRYPTED_PREFIX}${safeStorage.encryptString(value).toString('base64')}` } catch { /* fall back below */ }
    }
    return toFile(value)
  }
  /** One stored value in clear, or null when it cannot be read now. */
  const open = (stored) => {
    if (stored.startsWith(FILE_PREFIX)) return Buffer.from(stored.slice(FILE_PREFIX.length), 'base64').toString('utf8')
    if (!available()) return null
    try { return safeStorage.decryptString(Buffer.from(stored.slice(ENCRYPTED_PREFIX.length), 'base64')) } catch { return null }
  }
  /** What can be read of a list's stored parts, with `value` merged on top; `unread` keeps the other parts. */
  const openList = (key, stored, value) => {
    let merged = ''
    const unread = []
    for (const part of stored.split(' ')) {
      const clear = open(part)
      if (clear === null) unread.push(part)
      else merged = lists[key].merge(merged, clear)
    }
    return { unread, value: lists[key].merge(merged, value) }
  }

  return {
    ENCRYPTED_PREFIX,
    FILE_PREFIX,
    /** True when values are encrypted by the system; false when the file fallback is used. */
    encrypted: available,
    /** One value in its stored form. */
    seal: encode,
    /** True while a stored value of this key has not been read this session. */
    sealed: (key) => onDisk.has(key) && !settled.has(key),

    /** True while a list's stored value is not, or not completely, readable: what is handed out is only a part of it. */
    partial: (key) => onDisk.has(key) && (!settled.has(key) || locked.has(key)),

    /** Settings as written to config.json. `preserve: false` writes exactly what is given. */
    forDisk(settings, { preserve = true } = {}) {
      const encoded = { ...settings }
      for (const key of keys) {
        const value = encoded[key]
        const list = lists[key]
        if (list && preserve && onDisk.has(key) && (!settled.has(key) || locked.has(key))) {
          if (typeof value === 'string' && value) {
            const { unread, value: merged } = openList(key, onDisk.get(key), value)
            added.set(key, [...unread, encode(merged)].join(' '))
          }
          encoded[key] = added.get(key) ?? onDisk.get(key)
        } else if (typeof value === 'string' && value) {
          encoded[key] = list && !list.isSecret(value) ? value : encode(value)
          settled.add(key)
          locked.delete(key)
        } else if (preserve && onDisk.has(key) && (!settled.has(key) || locked.has(key))) {
          encoded[key] = onDisk.get(key)
        } else if (typeof value === 'string' && !value) {
          encoded[key] = ''
        }
      }
      return encoded
    },

    /** Settings as read from config.json: stored secrets are set aside (decoded lazily), legacy plaintext is kept. */
    fromDisk(candidate) {
      const decoded = { ...candidate }
      for (const key of keys) {
        const value = decoded[key]
        if (typeof value !== 'string' || !value) continue
        if (value.startsWith(ENCRYPTED_PREFIX) || value.startsWith(FILE_PREFIX)) {
          onDisk.set(key, value)
          settled.delete(key)
          decoded[key] = ''
        } else if (!lists[key] || lists[key].isSecret(value)) {
          plaintextFound = true
        }
      }
      return decoded
    },

    /** True once after legacy plaintext was read: the next write encodes it. */
    takeNeedsRewrite() {
      const result = plaintextFound
      plaintextFound = false
      return result
    },

    /** Whether `load()` would ask the system keyring. */
    needsKeyring: () => [...onDisk].some(([key, stored]) => !settled.has(key) && stored.split(' ').some((part) => part.startsWith(ENCRYPTED_PREFIX))),

    /** Decodes the stored secrets. Returns { secrets, pending }: `pending` is true while a keyring is still missing. */
    load() {
      const secrets = {}
      let pending = false
      for (const [key, stored] of onDisk) {
        if (settled.has(key)) continue
        if (lists[key]) {
          const { unread, value } = openList(key, stored, '')
          if (value) secrets[key] = value
          if (unread.length) {
            if (!available()) { pending = true; continue }
            locked.add(key)
            warn(`FaNotes: Die geschützte Liste „${key}“ konnte nicht vollständig entschlüsselt werden. Sie bleibt gespeichert und wird nicht überschrieben.`)
          }
          settled.add(key)
          continue
        }
        if (stored.startsWith(FILE_PREFIX)) {
          secrets[key] = Buffer.from(stored.slice(FILE_PREFIX.length), 'base64').toString('utf8')
          settled.add(key)
          continue
        }
        if (!available()) { pending = true; continue }
        try {
          secrets[key] = safeStorage.decryptString(Buffer.from(stored.slice(ENCRYPTED_PREFIX.length), 'base64'))
        } catch {
          secrets[key] = ''
          locked.add(key)
          warn(`FaNotes: Der geschützte Schlüssel „${key}“ konnte nicht entschlüsselt werden. Er bleibt gespeichert und wird nicht überschrieben.`)
        }
        settled.add(key)
      }
      return { secrets, pending }
    },

    /** Forgets stored secrets (reset). `keep` lists keys that stay as they are. */
    clear(keep = []) {
      for (const key of keys) {
        if (keep.includes(key)) continue
        onDisk.delete(key)
        locked.delete(key)
        settled.add(key)
      }
    },
  }
}

module.exports = { ENCRYPTED_PREFIX, FILE_PREFIX, createSecretSettings }
