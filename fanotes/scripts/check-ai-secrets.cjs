'use strict'

// Regression check: AI keys must survive restarts, updates, a missing keyring, a settings reset and early saves.
// Simulates config.json on disk (temp dir, synthetic keys) and several app sessions with fake safeStorage backends.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createSecretSettings, ENCRYPTED_PREFIX, FILE_PREFIX } = require('../electron/secret-settings.cjs')

const KEYS = ['openAiApiKey', 'geminiApiKey', 'homeworkApiSecret']
const AI_KEYS = ['openAiApiKey', 'geminiApiKey']
const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ai-secrets-'))
const configPath = path.join(dir, 'config.json')

/** A keyring: "encrypts" by reversing and tagging, and can be made unavailable or locked (decrypt throws). */
const makeKeyring = ({ available = true, locked = false } = {}) => ({
  isEncryptionAvailable: () => available,
  encryptString: (text) => Buffer.from(`kr:${[...text].reverse().join('')}`),
  decryptString: (buffer) => {
    if (locked) throw new Error('keyring locked')
    return [...buffer.toString().slice(3)].reverse().join('')
  },
})

/** One app session: reads config.json like readConfig(), exposes load/save like the IPC handlers. */
const startSession = (keyring) => {
  const secrets = createSecretSettings({ safeStorage: keyring, keys: KEYS })
  const raw = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : { settings: {} }
  let current = secrets.fromDisk(raw.settings)
  const write = (settings, preserve = true) => fs.writeFileSync(configPath, JSON.stringify({ version: 3, settings: secrets.forDisk(settings, { preserve }) }), { mode: 0o600 })
  if (secrets.takeNeedsRewrite()) write(current)
  return {
    secrets,
    get settings() { return current },
    /** loadSecureSettings(): what the renderer receives. */
    load() { const { secrets: loaded } = secrets.load(); current = { ...current, ...Object.fromEntries(Object.entries(loaded).filter(([key]) => !current[key])) }; return Object.fromEntries(KEYS.map((key) => [key, current[key] ?? ''])) },
    /** saveSettings() from a renderer that holds `copy`; secretsLoaded mirrors the preload flag. */
    save(copy, { secretsLoaded = true, reset = false } = {}) {
      let next = { ...current, ...copy }
      if (reset) { next = { ...next, ...Object.fromEntries(AI_KEYS.map((key) => [key, current[key]])) }; secrets.clear(AI_KEYS) }
      else if (!secretsLoaded) for (const key of KEYS) if (next[key] === '' && current[key]) next[key] = current[key]
      write(next)
      current = next
    },
  }
}
const stored = () => JSON.parse(fs.readFileSync(configPath, 'utf8')).settings
const reset = () => fs.rmSync(configPath, { force: true })
let count = 0
const test = (name, run) => { reset(); run(); count += 1 }

// 1. Keyring available: typed key, restart, key is back, never plaintext on disk.
test('keyring: persists across restarts', () => {
  const first = startSession(makeKeyring())
  first.save({ openAiApiKey: 'sk-test-1234567890' })
  assert.match(stored().openAiApiKey, new RegExp(`^${ENCRYPTED_PREFIX}`))
  assert.ok(!fs.readFileSync(configPath, 'utf8').includes('sk-test-1234567890'))
  const second = startSession(makeKeyring())
  assert.equal(second.settings.openAiApiKey, '', 'secrets are not in the startup settings')
  assert.equal(second.load().openAiApiKey, 'sk-test-1234567890')
  const third = startSession(makeKeyring())
  third.save({ theme: 'dark' }, { secretsLoaded: false })
  assert.equal(startSession(makeKeyring()).load().openAiApiKey, 'sk-test-1234567890', 'an unrelated save before loading keeps the key')
})

// 2. No keyring (Linux without a secret service / basic_text): the old code dropped the key at the first save.
test('no keyring: the file fallback persists across restarts', () => {
  const first = startSession(makeKeyring({ available: false }))
  first.save({ geminiApiKey: 'gem-test-abcdef' })
  assert.match(stored().geminiApiKey, new RegExp(`^${FILE_PREFIX}`))
  assert.equal(startSession(makeKeyring({ available: false })).load().geminiApiKey, 'gem-test-abcdef')
  // A keyring appears later (e.g. the secret service starts at login): the key is read and then re-encrypted.
  const upgraded = startSession(makeKeyring())
  assert.equal(upgraded.load().geminiApiKey, 'gem-test-abcdef')
  upgraded.save({ theme: 'light' })
  assert.match(stored().geminiApiKey, new RegExp(`^${ENCRYPTED_PREFIX}`))
  assert.equal(startSession(makeKeyring()).load().geminiApiKey, 'gem-test-abcdef')
  // ... and goes back to the fallback when the keyring disappears again, instead of being lost.
  const back = startSession(makeKeyring({ available: false }))
  const loaded = back.load()
  assert.equal(loaded.geminiApiKey, '', 'an encrypted key cannot be read without the keyring')
  back.save({ theme: 'dark' })
  assert.match(stored().geminiApiKey, new RegExp(`^${ENCRYPTED_PREFIX}`), 'the unreadable key stays on disk')
  assert.equal(startSession(makeKeyring()).load().geminiApiKey, 'gem-test-abcdef')
})

// 3. Update: configs written by older versions are read and kept.
test('update: legacy plaintext and older formats survive', () => {
  fs.writeFileSync(configPath, JSON.stringify({ version: 2, settings: { openAiApiKey: 'sk-legacy-plain', theme: 'dark' } }))
  const session = startSession(makeKeyring())
  assert.equal(session.settings.openAiApiKey, 'sk-legacy-plain')
  assert.match(stored().openAiApiKey, new RegExp(`^${ENCRYPTED_PREFIX}`), 'rewritten encrypted at startup')
  assert.equal(startSession(makeKeyring()).load().openAiApiKey, 'sk-legacy-plain')
  reset()
  fs.writeFileSync(configPath, JSON.stringify({ version: 2, settings: { openAiApiKey: 'sk-legacy-plain' } }))
  startSession(makeKeyring({ available: false }))
  assert.equal(startSession(makeKeyring({ available: false })).load().openAiApiKey, 'sk-legacy-plain', 'plaintext without keyring is kept, not discarded')
})

// 4. A key that cannot be decrypted now (locked keyring) is never overwritten by saves.
test('locked keyring: the stored key is kept until the user types a new one', () => {
  startSession(makeKeyring()).save({ openAiApiKey: 'sk-locked-key' })
  const before = stored().openAiApiKey
  const session = startSession(makeKeyring({ locked: true }))
  assert.equal(session.load().openAiApiKey, '')
  session.save({ theme: 'dark' })
  assert.equal(stored().openAiApiKey, before)
  session.save({ openAiApiKey: 'sk-new-key' })
  assert.equal(startSession(makeKeyring()).load().openAiApiKey, 'sk-new-key')
})

// 5. Races: a save from a renderer that has not read the secrets yet, and a user who really clears a field.
test('early save does not wipe; an explicit clear does', () => {
  startSession(makeKeyring()).save({ openAiApiKey: 'sk-race-key' })
  const session = startSession(makeKeyring())
  session.load()
  session.save({ openAiApiKey: '' }, { secretsLoaded: false })
  assert.equal(startSession(makeKeyring()).load().openAiApiKey, 'sk-race-key', 'stale blank copy')
  const cleared = startSession(makeKeyring())
  cleared.load()
  cleared.save({ openAiApiKey: '' }, { secretsLoaded: true })
  assert.equal(startSession(makeKeyring()).load().openAiApiKey, '', 'the user removed the key')
})

// 6. "Standard wiederherstellen": AI keys stay (also when never read in this session), other secrets are wiped.
test('settings reset keeps the AI keys', () => {
  startSession(makeKeyring()).save({ openAiApiKey: 'sk-reset-key', geminiApiKey: 'gem-reset-key', homeworkApiSecret: 'homework-secret' })
  const unread = startSession(makeKeyring())
  unread.save({ theme: 'dark', openAiApiKey: '', geminiApiKey: '', homeworkApiSecret: '' }, { reset: true, secretsLoaded: false })
  const after = startSession(makeKeyring())
  const loaded = after.load()
  assert.equal(loaded.openAiApiKey, 'sk-reset-key')
  assert.equal(loaded.geminiApiKey, 'gem-reset-key')
  assert.equal(loaded.homeworkApiSecret, '', 'other secrets are wiped by the reset')
  const read = startSession(makeKeyring())
  read.load()
  read.save({ openAiApiKey: '', geminiApiKey: '' }, { reset: true })
  assert.equal(startSession(makeKeyring()).load().openAiApiKey, 'sk-reset-key')
})

fs.rmSync(dir, { recursive: true, force: true })
console.log(`AI-Schlüssel-Prüfung erfolgreich: ${count} Szenarien (Neustart, Update, kein Schlüsselbund, gesperrter Schlüsselbund, frühes Speichern, Zurücksetzen).`)
