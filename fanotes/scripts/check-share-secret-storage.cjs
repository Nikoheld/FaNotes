'use strict'

// The desktop's share list (setting `shareRecent`: links and owner keys) in config.json. It is stored like the API keys,
// an existing plain value moves once, and no open share may ever be lost: not with a missing or locked keyring, not by a
// window that does not hold the list yet, not by a reset. Synthetic data, temp dirs, fake keyrings.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createSecretSettings, ENCRYPTED_PREFIX, FILE_PREFIX } = require('../electron/secret-settings.cjs')
const { SHARE_LIST_SETTING, mergeShareLists, shareListForSave } = require('../electron/share-list.cjs')
const { scrubConfigLeftovers } = require('../electron/config-leftovers.cjs')

const KEYS = ['openAiApiKey', 'shareRecent']
const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'share-secrets-'))
const configPath = path.join(root, 'config.json')

const share = (letter, more = {}) => ({ id: letter.repeat(32), link: `https://fanotes.fasrv.ch/share/?id=${letter.repeat(32)}`, title: `Note ${letter}`, rootPath: `${letter}.md`, mode: 'live', kind: 'note', createdAt: '2026-12-01T10:00:00.000Z', stopped: false, ownerKey: `OwnerKey-${letter}-0123456789abcdefghij`, ...more })
const list = (...shares) => JSON.stringify({ shares })
const ids = (value) => JSON.parse(value || '{"shares":[]}').shares.map((entry) => entry.id[0]).sort().join('')

/** "Encrypts" by reversing; can be missing (no keyring) or have another key (`locked`: earlier values fail to decrypt). */
const makeKeyring = ({ available = true, locked = false } = {}) => ({
  isEncryptionAvailable: () => available,
  encryptString: (text) => Buffer.from(`${locked ? 'k2' : 'kr'}:${[...text].reverse().join('')}`),
  decryptString: (buffer) => {
    if (locked && !buffer.toString().startsWith('k2:')) throw new Error('keyring locked')
    return [...buffer.toString().slice(3)].reverse().join('')
  },
})

/** One app session, doing what main.cjs does in readConfig, loadSecureSettings and saveSettings. */
const startSession = (keyring = makeKeyring()) => {
  const secrets = createSecretSettings({ safeStorage: keyring, keys: KEYS, lists: { shareRecent: SHARE_LIST_SETTING }, warn: () => {} })
  const raw = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : { settings: {} }
  let current = secrets.fromDisk(raw.settings)
  const write = (settings) => fs.writeFileSync(configPath, JSON.stringify({ version: 3, settings: secrets.forDisk(settings) }), { mode: 0o600 })
  if (secrets.takeNeedsRewrite()) write(current)
  return {
    secrets,
    get settings() { return current },
    load() {
      const { secrets: loaded } = secrets.load()
      for (const [key, value] of Object.entries(loaded)) {
        if (key === 'shareRecent') current = { ...current, [key]: mergeShareLists(value, current[key] ?? '') }
        else if (!current[key]) current = { ...current, [key]: value }
      }
      return { shareRecent: current.shareRecent ?? '' }
    },
    save(copy, { secretsLoaded = true, reset = false } = {}) {
      let next = { ...current, ...copy }
      next.shareRecent = shareListForSave(current.shareRecent ?? '', next.shareRecent ?? '', secretsLoaded)
      if (reset) secrets.clear(['shareRecent'])
      write(next)
      current = next
    },
  }
}
const stored = () => JSON.parse(fs.readFileSync(configPath, 'utf8')).settings.shareRecent
const text = () => fs.readFileSync(configPath, 'utf8')
const seed = (value) => fs.writeFileSync(configPath, JSON.stringify({ version: 3, settings: { shareRecent: value } }))
const noPlain = (label) => { for (const needle of ['OwnerKey-', 'share/?id=', 'aaaaaaaaaaaaaaaa']) assert.ok(!text().includes(needle), `${label}: "${needle}" is readable in config.json`) }

let count = 0
const test = async (name, run) => {
  fs.rmSync(configPath, { force: true })
  try { await run() } catch (error) { error.message = `${name}: ${error.message}`; throw error }
  count += 1
}

const run = async () => {
  await test('a plain list from an earlier version moves on the first start', () => {
    seed(list(share('a'), share('b', { stopped: true })))
    const first = startSession()
    assert.ok(stored().startsWith(ENCRYPTED_PREFIX))
    noPlain('after the move')
    assert.equal(ids(first.settings.shareRecent), 'ab', 'the running session keeps the list')
    const second = startSession()
    assert.equal(second.settings.shareRecent, '', 'not in the startup settings, like the API keys')
    assert.equal(second.secrets.sealed('shareRecent'), true, 'the app is told that there is a list to load')
    assert.deepEqual(JSON.parse(second.load().shareRecent), { shares: [share('a'), share('b', { stopped: true })] }, 'every field survives')
    assert.equal(second.secrets.sealed('shareRecent'), false)
  })

  await test('no keyring: the file fallback, later upgraded', () => {
    seed(list(share('a')))
    startSession(makeKeyring({ available: false }))
    assert.ok(stored().startsWith(FILE_PREFIX))
    noPlain('fallback')
    const upgraded = startSession()
    assert.equal(ids(upgraded.load().shareRecent), 'a')
    upgraded.save({ theme: 'light' })
    assert.ok(stored().startsWith(ENCRYPTED_PREFIX))
  })

  await test('a save before the list was loaded keeps it', () => {
    seed(list(share('a')))
    startSession()
    startSession().save({ theme: 'dark' }, { secretsLoaded: false })
    assert.equal(ids(startSession().load().shareRecent), 'a')
  })

  await test('a share published before the list was loaded does not replace it', () => {
    seed(list(share('a'), share('s', { stopped: true })))
    startSession()
    startSession().save({ shareRecent: list(share('b')) }, { secretsLoaded: false })
    noPlain('new share')
    assert.equal(ids(startSession().load().shareRecent), 'abs')
  })

  for (const [label, keyring] of [['missing', { available: false }], ['locked', { locked: true }]]) {
    await test(`keyring ${label}: a new share is added, the stored ones stay`, () => {
      seed(list(share('a'), share('c')))
      startSession()
      const without = startSession(makeKeyring(keyring))
      assert.equal(without.load().shareRecent, '')
      // The window holds only what it published itself, and says it has the protected settings.
      without.save({ shareRecent: list(share('b')) })
      without.save({ theme: 'dark' })
      without.save({ shareRecent: list(share('d'), share('b')) })
      noPlain(label)
      assert.ok(stored().split(' ').length <= 2, 'the stored value does not grow with every save')
      const again = startSession(makeKeyring(keyring))
      assert.equal(ids(again.load().shareRecent), 'bd', 'what was published meanwhile is usable')
      again.save({ shareRecent: again.settings.shareRecent })
      const back = startSession()
      assert.equal(ids(back.load().shareRecent), 'abcd')
      back.save({ theme: 'light' })
      assert.equal(stored().split(' ').length, 1, 'one value again once everything was readable')
      assert.equal(ids(startSession().load().shareRecent), 'abcd')
    })
  }

  await test('keyring back in the same session: nothing is dropped', () => {
    seed(list(share('a')))
    startSession()
    let available = false
    const session = startSession({ ...makeKeyring(), isEncryptionAvailable: () => available })
    session.load()
    session.save({ shareRecent: list(share('b')) })
    available = true
    assert.equal(ids(session.load().shareRecent), 'ab')
    session.save({ shareRecent: session.settings.shareRecent })
    assert.equal(ids(startSession().load().shareRecent), 'ab')
  })

  await test('a reset keeps the list', () => {
    seed(list(share('a')))
    startSession()
    startSession().save({ shareRecent: '' }, { reset: true })
    assert.equal(ids(startSession().load().shareRecent), 'a')
  })

  await test('an empty list is not a secret: no keyring is asked for it', () => {
    seed(list())
    const session = startSession()
    assert.equal(stored(), '{"shares":[]}')
    assert.equal(session.secrets.sealed('shareRecent'), false)
    assert.equal(session.secrets.needsKeyring(), false)
  })

  await test('merge rules', () => {
    const before = list(share('a'), share('b', { stopped: true }))
    // The page removed a stopped link: it stays removed. A missing open link comes back.
    assert.equal(ids(shareListForSave(before, list(share('a')), true)), 'a')
    assert.equal(ids(shareListForSave(before, list(), true)), 'a')
    assert.equal(ids(shareListForSave(before, '', true)), 'ab', 'a blank value never deletes')
    assert.equal(ids(shareListForSave(before, 'not json', true)), 'ab')
    // A stale copy cannot reopen a stopped link or lose or change an owner key.
    const stale = JSON.parse(shareListForSave(list(share('a'), share('b', { stopped: true })), list(share('a', { ownerKey: undefined }), share('b')), false)).shares
    assert.equal(stale[0].ownerKey, share('a').ownerKey)
    assert.equal(stale[1].stopped, true)
    const unchanged = list(share('a', { mode: 'edit', editors: ['x'] }))
    assert.equal(shareListForSave(list(share('a')), unchanged, true), unchanged, 'an ordinary change passes as it is')
    assert.equal(mergeShareLists('', unchanged), unchanged)
    assert.equal(mergeShareLists('garbled', ''), 'garbled')
  })

  // Which note a link means (rootPath, source, with paused and unsent). Each change leaves its id in noteLog (share.ts). Losing or
  // reverting it would send another note that has the old name now.
  await test('the note a link means is not lost by a save', () => {
    const only = (value) => JSON.parse(value).shares[0]
    const note = (more) => list(share('a', more))
    const archive = (name) => ({ archive: name, created: '2026-12-01T10:00:00.000Z' })
    const file = { source: { file: true }, noteLog: ['l-1'] }
    const converted = { source: archive('a.fanote'), noteLog: ['l-1', 'l-2'] }
    const renamed = { rootPath: 'New.md', source: archive('New.fanote'), noteLog: ['l-1', 'l-2', 'm-3'] }
    const back = { source: { archive: 'New.fanote', created: '2026-12-01T10:00:00.000Z' }, rootPath: 'New.md', noteLog: ['l-1', 'l-2', 'm-3', 'l-4'] }
    for (const complete of [true, false]) {
      // A copy without the fields, or with older ones, keeps the stored note; what else it changed counts.
      for (const older of [{}, file, converted]) {
        const kept = only(shareListForSave(note({ ...renamed, unsent: true }), note({ ...older, title: 'Changed' }), complete))
        assert.deepEqual(kept, share('a', { ...renamed, unsent: true, title: 'Changed' }))
      }
      // The note was converted, renamed, stands still, goes on: each change passes as it is.
      const steps = [{}, file, converted, renamed, { ...renamed, paused: 'missing', unsent: true }, renamed, back].map(note)
      for (let at = 1; at < steps.length; at += 1) assert.equal(shareListForSave(steps[at - 1], steps[at], complete), steps[at])
    }
    // A window with an old copy, however many changes it made: what it found counts less than a rename it has not heard of.
    const save = (stored, incoming) => only(shareListForSave(note(stored), note(incoming), true))
    const busy = { source: { file: true, gone: true }, paused: 'missing', noteLog: ['l-1', 'l-7', 'l-8', 'l-9'] }
    const loose = { rootPath: 'New.md', source: { file: true }, noteLog: ['l-1', 'm-3'] }
    for (const kept of [renamed, loose]) {
      const log = ['l-7', 'l-8', 'l-9', ...kept.noteLog]
      assert.deepEqual(save(kept, busy), share('a', { ...kept, noteLog: log }))
      assert.deepEqual(save(busy, kept), share('a', { ...kept, noteLog: log }), 'in either order')
      assert.deepEqual(save({ ...kept, noteLog: log }, busy), share('a', { ...kept, noteLog: log }), 'and when it saves again')
    }
    // Two windows found something: the archive that is known by its identity.
    assert.deepEqual(save(busy, converted), share('a', { ...converted, noteLog: ['l-7', 'l-8', 'l-9', 'l-1', 'l-2'] }))
    // Two renames of a loose file: neither name is certain, so whatever is there has to prove itself, also after another save of either.
    const [one, two] = [{ rootPath: 'B.md', source: { file: true }, noteLog: ['l-1', 'm-2'] }, { rootPath: 'C.md', source: { file: true }, noteLog: ['l-1', 'm-3'] }]
    const doubtful = { rootPath: 'B.md', source: { file: true, gone: true }, paused: 'other', noteLog: ['m-2', 'l-1', 'm-3', 'x-m-2-m-3'] }
    assert.deepEqual(save(one, two), share('a', doubtful))
    for (const again of [one, two]) assert.deepEqual(save(doubtful, again), share('a', doubtful))
    // A later start: the stored part and a part added while the keyring was locked.
    assert.deepEqual(only(mergeShareLists(note(renamed), note({ title: 'Changed' }))), share('a', { ...renamed, title: 'Changed' }))
  })

  await test('the app is told that only a part of the list can be read', () => {
    seed(list(share('a')))
    startSession()
    for (const keyring of [{ available: false }, { locked: true }]) {
      const session = startSession(makeKeyring(keyring))
      assert.equal(session.secrets.partial('shareRecent'), true)
      session.save({ shareRecent: list(share('b')) }, { secretsLoaded: false })
      assert.equal(ids(session.load().shareRecent), 'b')
      assert.equal(session.secrets.partial('shareRecent'), true)
    }
    const back = startSession()
    assert.equal(back.secrets.partial('shareRecent'), true, 'not read yet')
    assert.equal(ids(back.load().shareRecent), 'ab')
    assert.equal(back.secrets.partial('shareRecent'), false)
  })

  await test('damaged copies and interrupted writes keep no readable key', async () => {
    const value = list(share('a'))
    const whole = JSON.stringify({ version: 3, settings: { shareRecent: value, openAiApiKey: 'sk-test-plain-123', theme: 'dark' } }, null, 2)
    const damaged = path.join(root, 'config.json.corrupt-2026-12-01T10-00-00-000Z')
    const truncated = path.join(root, 'config.json.corrupt-2026-12-02T10-00-00-000Z')
    const interrupted = path.join(root, `.fanotes-4242.${'ab'.repeat(10)}.tmp`)
    const fresh = path.join(root, `.fanotes-4243.${'cd'.repeat(10)}.tmp`)
    const harmless = path.join(root, `.fanotes-4244.${'ef'.repeat(10)}.tmp`)
    const unrelated = path.join(root, 'subjects.json')
    fs.writeFileSync(damaged, `${whole.slice(0, -1)},,,`)
    fs.writeFileSync(truncated, whole.slice(0, whole.indexOf('OwnerKey-') + 20))
    fs.writeFileSync(interrupted, whole)
    fs.writeFileSync(harmless, '{"other":1}')
    fs.writeFileSync(unrelated, whole)
    const past = new Date(Date.now() - 60_000)
    for (const file of [interrupted, harmless]) fs.utimesSync(file, past, past)
    fs.writeFileSync(fresh, whole)
    const secrets = createSecretSettings({ safeStorage: makeKeyring(), keys: KEYS, lists: { shareRecent: SHARE_LIST_SETTING } })
    let asked = 0
    const options = { directory: root, keys: KEYS, seal: async (plain) => { asked += 1; return secrets.seal(plain) }, isSecret: (key, plain) => key !== 'shareRecent' || SHARE_LIST_SETTING.isSecret(plain), before: Date.now() - 30_000 }
    await scrubConfigLeftovers(options)
    for (const file of [damaged, truncated]) {
      const now = fs.readFileSync(file, 'utf8')
      for (const needle of ['OwnerKey-', 'share/?id=', 'sk-test-plain-123']) assert.ok(!now.includes(needle), `${path.basename(file)} still shows ${needle}`)
      assert.ok(now.includes(ENCRYPTED_PREFIX), 'kept, sealed: nothing of the copy is thrown away')
      assert.equal(fs.statSync(file).mode & 0o777, 0o600)
    }
    const kept = /"shareRecent": "fanotes-secret-v1:([^"]+)"/u.exec(fs.readFileSync(damaged, 'utf8'))[1]
    assert.equal(makeKeyring().decryptString(Buffer.from(kept, 'base64')), value)
    assert.equal(fs.existsSync(interrupted), false, 'an interrupted write of an earlier run goes')
    assert.equal(fs.existsSync(fresh), true, 'a write of this run stays')
    assert.equal(fs.existsSync(harmless), true)
    assert.equal(fs.readFileSync(unrelated, 'utf8'), whole, 'other files are not touched')
    const before = asked
    await scrubConfigLeftovers(options)
    assert.equal(asked, before, 'nothing left to seal: the keyring is not asked again')
  })

  await test('main.cjs uses all of it', () => {
    const main = fs.readFileSync(path.join(__dirname, '../electron/main.cjs'), 'utf8')
    assert.match(main, /const SECRET_LIST_SETTING_KEYS = Object\.freeze\(\['shareRecent'\]\)/u)
    assert.match(main, /\.\.\.SECRET_LIST_SETTING_KEYS,?\s*\]\)/u)
    assert.match(main, /lists: \{ shareRecent: shareList\.SHARE_LIST_SETTING \}/u)
    assert.match(main, /shareList\.shareListForSave\(/u)
    assert.match(main, /scrubConfigLeftovers\(/u)
    // The load takes its turn with the saves: a running save cannot blank what was just read.
    assert.match(main, /async function loadSecureSettings\(\) \{[\s\S]{0,400}?queueConfigMutation\(/u)
  })

  console.log(`share secret storage ok (${count} cases)`)
}

run().then(() => fs.rmSync(root, { recursive: true, force: true }), (error) => {
  fs.rmSync(root, { recursive: true, force: true })
  console.error(error)
  process.exit(1)
})
