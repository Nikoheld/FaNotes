// .fanote and linked folders ("Ordnerpfad", electron/folder-locations.cjs). A vault folder can live elsewhere on disk;
// the tree and sync read it from there and hide the vault folder of that name. Covers:
// 1. the conversion converts a linked folder where it lives (archives next to the legacy files, in the right one of
//    several locations), never the hidden vault folder, never an offline linked folder; the backup holds the linked
//    files; convert back restores them in the linked folder, byte-identical;
// 2. the repair of the 2026.12.1-beta.5 state (made here with a converter without the links, as beta.5 ran): the only
//    copy moves into the linked folder, an older twin of a linked note is set aside into the backup, nothing is
//    deleted or overwritten, and convert back still works afterwards;
// 3. two devices synced through the real sync server module (temp data, 127.0.0.1): a device with the link converts
//    through the renderer's controller; the other device gets the linked notes as archives, the moved archive as a
//    new note, never the set-aside twin, and loses nothing; an edit on the other device lands in the linked folder.
// Synthetic data only.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer as createHttpServer } from 'node:http'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const { createSyncHost } = require('../electron/sync.cjs')
const convert = require('../electron/fanote-convert.cjs')
const store = require('../electron/fanote-store.cjs')

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanotes-fanote-linked-'))
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const put = (base, relative, content) => {
  const target = path.join(base, ...relative.split('/'))
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, content)
  const when = new Date(Date.parse('2026-11-20T10:00:00.000Z'))
  fs.utimesSync(target, when, when)
}
const has = (base, relative) => fs.existsSync(path.join(base, ...relative.split('/')))
const text = (base, relative) => fs.readFileSync(path.join(base, ...relative.split('/')), 'utf8')
/** Every file below `base` (dot folders included only when `internal`). */
const files = (base, { internal = false } = {}, dir = '') => {
  const out = []
  let entries = []
  try { entries = fs.readdirSync(path.join(base, dir), { withFileTypes: true }) } catch { return out }
  for (const entry of entries) {
    const relative = dir ? `${dir}/${entry.name}` : entry.name
    if (!internal && entry.name.startsWith('.')) continue
    if (entry.isDirectory()) out.push(...files(base, { internal }, relative))
    else out.push(relative)
  }
  return out.sort()
}
const archiveText = async (file, entry = 'note.md') => (await store.readFanoteFile(file)).archive.readText(entry)
const leftover = async (file, title, body) => {
  const entries = new Map([['note.md', new TextEncoder().encode(body)], ['preview.pdf', store.placeholderPreviewPdf()]])
  const { bytes } = await store.core.writeFanote({ kind: 'markdown', title, created: '2026-12-03T08:00:00.000Z', modified: '2026-12-03T08:00:00.000Z', generator: store.generatorFor('2026.12.1-beta.5'), entries, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, bytes)
  return sha(file)
}
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(3000, 7), Buffer.from('\n%%EOF\n')])
const results = []
const check = async (name, run) => {
  const started = Date.now()
  try {
    await run()
    results.push(true)
    console.log(`PASS ${name} (${Date.now() - started} ms)`)
  } catch (error) {
    results.push(false)
    console.log(`FAIL ${name}\n${error?.stack ?? error}`)
  }
}

/** A vault with a linked folder `Physik`, a folder `Chemie` with two locations and an offline linked folder `Bio`. */
const makeVault = (name) => {
  const base = path.join(temporary, name)
  const vault = path.join(base, 'FaNotes')
  const physik = path.join(base, 'extern', 'Physik')
  const chemieA = path.join(base, 'extern', 'ChemieA')
  const chemieB = path.join(base, 'extern', 'ChemieB')
  put(vault, 'Allgemein/Notiz.md', '# Notiz\n\nim Vault\n')
  // The vault folders of the linked folders: hidden by the link. A leftover copy from before the link stays there.
  put(vault, 'Physik/Versteckt.md', '# Versteckt\n\nalte Kopie im Vault-Ordner\n')
  put(vault, 'Physik/Kraft.md', '# Kraft\n\nALT im Vault-Ordner\n')
  fs.mkdirSync(path.join(vault, 'Chemie'), { recursive: true })
  put(vault, 'Bio/Zelle.md', '# Zelle\n\nim Vault-Ordner eines Ordners, dessen Laufwerk fehlt\n')
  put(physik, 'Kraft.md', '# Kraft\n\nF = m a\n')
  put(physik, 'Kraft.famd', '---\nfanotes: 1\n---\n# Kraft\n\nF = m a\n')
  put(physik, 'Skript.pdf', PDF)
  put(physik, 'Unter/Energie.md', '# Energie\n\nE = mc2\n')
  put(physik, 'Roman.story/story.json', '{"title":"Roman","binder":[]}\n')
  fs.mkdirSync(chemieA, { recursive: true })
  put(chemieB, 'Salz.md', '# Salz\n\nNaCl\n')
  const map = { Physik: [physik], Chemie: [chemieA, chemieB], Bio: [path.join(base, 'extern', 'USB-Stick', 'Bio')] }
  return { base, vault, physik, chemieA, chemieB, map }
}
const linkedHashes = (v) => Object.fromEntries([
  ...files(v.physik).map((relative) => [`P:${relative}`, sha(path.join(v.physik, ...relative.split('/')))]),
  ...files(v.chemieB).map((relative) => [`C:${relative}`, sha(path.join(v.chemieB, ...relative.split('/')))]),
])

try {
  // ── 1. Conversion and convert back with linked folders ──
  await check('a linked folder converts where it lives; the hidden vault folder and an offline folder are left alone', async () => {
    const v = makeVault('one')
    const hiddenBefore = Object.fromEntries(['Physik/Versteckt.md', 'Physik/Kraft.md', 'Bio/Zelle.md'].map((relative) => [relative, sha(path.join(v.vault, ...relative.split('/')))]))
    const linkedBefore = linkedHashes(v)
    const converter = convert.createConverter({ folderLocations: () => v.map, deviceName: 'Test' })
    const run = await converter.convertVault(v.vault)
    assert.equal(run.failed, 0, JSON.stringify(run))
    assert.deepEqual(files(v.physik), ['Kraft.fanote', 'Roman.fanote', 'Skript.fanote', 'Unter/Energie.fanote'], 'the archives are in the linked folder')
    assert.deepEqual(files(v.chemieB), ['Salz.fanote'], 'next to the legacy file, in the second location')
    assert.deepEqual(files(v.chemieA), [], 'not in the first location')
    assert.deepEqual(files(v.vault), ['Allgemein/Notiz.fanote', 'Bio/Zelle.md', 'Physik/Kraft.md', 'Physik/Versteckt.md'], 'nothing new in the vault folders of linked folders')
    for (const [relative, hash] of Object.entries(hiddenBefore)) assert.equal(sha(path.join(v.vault, ...relative.split('/'))), hash, `${relative} untouched`)
    assert.equal(await archiveText(path.join(v.physik, 'Kraft.fanote')), '# Kraft\n\nF = m a\n', 'the linked note, not the hidden copy')
    assert.ok((await archiveText(path.join(v.physik, 'Kraft.fanote'), 'note.famd')).includes('fanotes: 1'), 'with its companion')
    assert.ok(run.removedPaths.includes('Physik/Kraft.md') && run.removedPaths.includes('Chemie/Salz.md'), 'sync hears of the replaced legacy files under their vault paths')
    const backup = path.join(v.vault, '.fanotes', 'legacy-backup', run.migrationId)
    assert.equal(sha(path.join(backup, 'Physik', 'Kraft.md')), linkedBefore['P:Kraft.md'], 'the backup holds the linked file')
    assert.equal(sha(path.join(backup, 'Chemie', 'Salz.md')), linkedBefore['C:Salz.md'])
    assert.equal(sha(path.join(backup, 'Physik', 'Roman.story', 'story.json')), linkedBefore['P:Roman.story/story.json'])
    assert.ok(!fs.existsSync(path.join(backup, 'Physik', 'Versteckt.md')) && !fs.existsSync(path.join(backup, 'Bio')), 'and nothing of the hidden or offline folders')
    assert.deepEqual((await converter.listArchives(v.vault)).paths, ['Allgemein/Notiz.fanote', 'Chemie/Salz.fanote', 'Physik/Kraft.fanote', 'Physik/Roman.fanote', 'Physik/Skript.fanote', 'Physik/Unter/Energie.fanote'])
    assert.equal(await converter.physicalPath(v.vault, 'Chemie/Salz.fanote'), path.join(v.chemieB, 'Salz.fanote'))
    // A second run changes nothing.
    const again = await converter.convertStragglers(v.vault)
    assert.equal(again.converted, 0)
    // Convert back: the legacy files return in the linked folders, byte-identical.
    const reverted = await converter.revertVault(v.vault, null)
    assert.deepEqual(reverted.failed, [], JSON.stringify(reverted.failed))
    assert.deepEqual(linkedHashes(v), linkedBefore, 'every linked file is back, byte-identical, and no archive is left there')
    assert.deepEqual(files(v.vault), ['Allgemein/Notiz.md', 'Bio/Zelle.md', 'Physik/Kraft.md', 'Physik/Versteckt.md'])
    for (const [relative, hash] of Object.entries(hiddenBefore)) assert.equal(sha(path.join(v.vault, ...relative.split('/'))), hash, `${relative} still untouched`)
  })

  await check('links that cannot be read stop the conversion instead of converting the hidden folders', async () => {
    const v = makeVault('unreadable')
    const converter = convert.createConverter({ folderLocations: () => { throw new Error('Die Ordnerzuordnungen konnten nicht gelesen werden.') } })
    await assert.rejects(() => converter.runBatch(v.vault), /Ordnerzuordnungen/u)
    assert.ok(has(v.vault, 'Physik/Kraft.md') && !has(v.vault, 'Physik/Kraft.fanote') && !has(v.vault, 'Allgemein/Notiz.fanote'))
  })

  // ── 2. The repair of the beta.5 state ──
  await check('the beta.5 state is repaired: the only copy moves in, an older twin is set aside, nothing is lost', async () => {
    const v = makeVault('repair')
    const linkedBefore = linkedHashes(v)
    // What beta.5 did: the conversion without the links converts the hidden vault folders.
    const beta5 = convert.createConverter({ deviceName: 'beta5' })
    const broken = await beta5.convertVault(v.vault)
    assert.equal(broken.failed, 0)
    assert.deepEqual(files(v.vault), ['Allgemein/Notiz.fanote', 'Bio/Zelle.fanote', 'Physik/Kraft.fanote', 'Physik/Versteckt.fanote'], 'the beta.5 bug: archives in the hidden vault folders')
    assert.deepEqual(linkedHashes(v), linkedBefore, 'beta.5 left the linked files alone')
    const hidden = { kraft: sha(path.join(v.vault, 'Physik', 'Kraft.fanote')), versteckt: sha(path.join(v.vault, 'Physik', 'Versteckt.fanote')), zelle: sha(path.join(v.vault, 'Bio', 'Zelle.fanote')) }
    const notices = []
    const fixed = convert.createConverter({ folderLocations: () => v.map, deviceName: 'Test', onLinkedRepair: (root, result) => notices.push(result) })
    const repaired = await fixed.repairLinkedLeftovers(v.vault)
    assert.deepEqual(repaired.moved.map((item) => item.path), ['Physik/Versteckt.fanote'])
    assert.deepEqual(repaired.setAside.map((item) => item.path), ['Physik/Kraft.fanote'])
    assert.equal(notices.length, 1, 'one notice')
    assert.equal(sha(path.join(v.physik, 'Versteckt.fanote')), hidden.versteckt, 'the only copy is in the linked folder, unchanged')
    const setAside = path.join(v.vault, ...repaired.setAside[0].backup.split('/'))
    assert.match(repaired.setAside[0].backup, /^\.fanotes\/legacy-backup\/[0-9a-f]+\/linked-leftovers\/Physik\/Kraft\.fanote$/u)
    assert.equal(sha(setAside), hidden.kraft, 'the twin is kept in the backup')
    assert.deepEqual(linkedHashes(v), { ...linkedBefore, 'P:Versteckt.fanote': hidden.versteckt }, 'the linked files are untouched')
    assert.equal(sha(path.join(v.vault, 'Bio', 'Zelle.fanote')), hidden.zelle, 'an offline linked folder waits (its drive may hold a newer note)')
    assert.ok(!has(v.vault, 'Physik/Kraft.fanote') && !has(v.vault, 'Physik/Versteckt.fanote'))
    const journal = JSON.parse(fs.readFileSync(path.join(v.vault, '.fanotes', 'fanote-migration.json'), 'utf8'))
    const kraftItem = journal.items.find((item) => item.target === 'Physik/Kraft.fanote')
    assert.equal(kraftItem.state, 'superseded', 'convert back will not restore the twin over the linked note')
    assert.equal(kraftItem.linkedLeftover, repaired.setAside[0].backup)
    // Again: nothing to do.
    const second = await fixed.repairLinkedLeftovers(v.vault)
    assert.equal(second.moved.length + second.setAside.length, 0)
    // Now the linked notes convert in place (the repair also runs before every batch).
    const run = await fixed.convertVault(v.vault)
    assert.equal(run.failed, 0, JSON.stringify(run))
    assert.deepEqual(files(v.physik), ['Kraft.fanote', 'Roman.fanote', 'Skript.fanote', 'Unter/Energie.fanote', 'Versteckt.fanote'])
    assert.equal(await archiveText(path.join(v.physik, 'Kraft.fanote')), '# Kraft\n\nF = m a\n')
    // Convert back everything: linked notes come back in place, the moved one as its legacy file in the linked folder,
    // and the set-aside twin stays in the backup.
    const reverted = await fixed.revertVault(v.vault, null)
    // Only the note of the offline folder waits (its archive stays where beta.5 put it until the drive is back).
    assert.deepEqual(reverted.failed.map((item) => item.path), ['Bio/Zelle.md'], JSON.stringify(reverted.failed))
    assert.equal(sha(path.join(v.vault, 'Bio', 'Zelle.fanote')), hidden.zelle)
    assert.deepEqual(linkedHashes(v), { ...linkedBefore, 'P:Versteckt.md': sha(path.join(v.physik, 'Versteckt.md')) })
    assert.equal(text(v.physik, 'Versteckt.md'), '# Versteckt\n\nalte Kopie im Vault-Ordner\n', 'the moved note comes back in the linked folder')
    assert.equal(sha(setAside), hidden.kraft)
    assert.ok(!has(v.vault, 'Physik/Kraft.md') && !has(v.vault, 'Physik/Versteckt.md'), 'nothing is restored into the hidden folder')
  })

  await check('the repair never overwrites: a file that appears at the target keeps the archive in the backup', async () => {
    const v = makeVault('race')
    const archive = path.join(v.vault, 'Physik', 'Neu.fanote')
    const hash = await leftover(archive, 'Neu', '# Neu\n\nim Vault-Ordner\n')
    // The linked folder has `Neu.md` (another note of that name): the archive is a twin and is set aside.
    put(v.physik, 'Neu.md', '# Neu\n\nim verknüpften Ordner\n')
    const fixed = convert.createConverter({ folderLocations: () => v.map })
    const repaired = await fixed.repairLinkedLeftovers(v.vault)
    assert.deepEqual(repaired.setAside.map((item) => item.path), ['Physik/Neu.fanote'])
    assert.equal(text(v.physik, 'Neu.md'), '# Neu\n\nim verknüpften Ordner\n')
    assert.ok(!has(v.physik, 'Neu.fanote'))
    assert.equal(sha(path.join(v.vault, ...repaired.setAside[0].backup.split('/'))), hash)
  })

  // ── 3. Two devices ──
  await check('two devices: the linked device converts and repairs; the other gets the right notes and loses nothing', async () => {
    globalThis.window = Object.assign(Object.create(null), {
      setTimeout: (...args) => setTimeout(...args),
      clearTimeout: (...args) => clearTimeout(...args),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      fanotes: { platform: 'test' },
      location: { origin: 'http://127.0.0.1' },
    })
    process.env.FANOTES_SYNC_DIR = path.join(temporary, 'server')
    process.env.FANOTES_FANOTE_MIGRATION = '1'
    const PORT = 20_200 + Math.floor(Math.random() * 300)
    const ORIGIN = `http://127.0.0.1:${PORT}`
    process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
    const nodeFetch = globalThis.fetch
    globalThis.fetch = async (input, init = {}) => {
      const headers = new Headers(init.headers)
      if (!headers.has('accept-language')) headers.set('Accept-Language', 'de-CH,de;q=0.9')
      return nodeFetch(input, { ...init, headers })
    }
    const originalLog = console.log
    console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; originalLog(...args) }
    const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
    const httpServer = createHttpServer(async (request, response) => {
      if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
      response.writeHead(404)
      response.end()
    })
    await new Promise((resolve) => httpServer.listen(PORT, '127.0.0.1', resolve))
    const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
    try {
      const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
      const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
      const { FanoteMigrationController } = await vite.ssrLoadModule('/src/lib/fanote/migrationClient.ts')
      const createDevice = (name, root, map = {}) => {
        const userData = path.join(temporary, `userdata-${name}`)
        fs.mkdirSync(root, { recursive: true })
        fs.mkdirSync(userData, { recursive: true })
        const host = createSyncHost({ vaultRoot: async () => root, userDataDirectory: userData, safeStorage: { isEncryptionAvailable: () => false }, trashItem: async (target) => { fs.rmSync(target, { recursive: true, force: true }) }, folderLocations: () => map })
        const engine = new SyncEngine(new SyncApi(ORIGIN))
        const settings = { vaultSync: true }
        engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, vaultSync: () => settings.vaultSync, setVaultSync: (value) => { settings.vaultSync = value }, mergeBases: true, appVersion: () => '2026.12.1' })
        const handlers = new Map()
        const notices = []
        convert.registerFanoteConversionIpc({
          handle: (channel, handler) => handlers.set(channel, handler),
          host: { vaultRoot: async () => root, isEnabled: () => true, chooseDirectory: async () => null, appVersion: 'test', deviceName: name, folderLocations: () => map, onLinkedRepair: (_root, result) => notices.push(result) },
        })
        const C = convert.CONVERT_CHANNELS
        const call = (channel, ...args) => handlers.get(channel)(null, ...args)
        const ipc = {
          status: () => call(C.status), batch: (options) => call(C.batch, options), stragglers: (options) => call(C.stragglers, options),
          preflight: (options) => call(C.preflight, options), removed: (paths) => call(C.removed, paths), revert: (id, options) => call(C.revert, id, options),
          archives: () => call(C.archives), setNewNotePolicy: (policy) => call(C.policy, policy), backups: () => call(C.backups),
          deleteBackup: (id) => call(C.deleteBackup, id), exportLegacy: async () => ({ canceled: true }),
        }
        const controller = new FanoteMigrationController()
        controller.attach(ipc, engine, true, { sharedRoots: async () => [], busyWaitMs: 10, recheckMs: 60_000 })
        return { name, root, host, engine, settings, controller, notices }
      }
      const syncOk = async (device, label) => {
        await device.engine.syncNow('manual')
        const state = device.engine.getState()
        assert.equal(state.status, 'idle', `${label}: ${state.error}`)
        assert.deepEqual(state.failed, [], `${label}: nothing failed`)
        return state
      }
      // Device A: `Physik` linked; its hidden vault folder in the beta.5 state (archives written there, the leftover
      // legacy copies removed). Device B: no link, everything in its vault.
      const base = path.join(temporary, 'sync')
      const physik = path.join(base, 'extern', 'Physik')
      const rootA = path.join(base, 'A')
      put(rootA, 'Allgemein/Notiz.md', '# Notiz\n\nim Vault\n')
      put(physik, 'Kraft.md', '# Kraft\n\nF = m a\n')
      put(physik, 'Unter/Energie.md', '# Energie\n\nE = mc2\n')
      fs.mkdirSync(path.join(rootA, 'Physik'), { recursive: true })
      const A = createDevice('Laptop', rootA, { Physik: [physik] })
      const B = createDevice('Tablet', path.join(base, 'B'))
      await A.engine.start()
      await A.engine.register('fanote-linked@example.com', 'korrektes pferd batterie')
      A.settings.vaultSync = true
      A.engine.vaultSyncChanged()
      await B.engine.start()
      await B.engine.login('fanote-linked@example.com', 'korrektes pferd batterie')
      B.settings.vaultSync = true
      B.engine.vaultSyncChanged()
      await syncOk(A, 'A uploads')
      await syncOk(B, 'B pulls')
      assert.deepEqual(files(B.root), ['Allgemein/Notiz.md', 'Physik/Kraft.md', 'Physik/Unter/Energie.md'])
      const twin = await leftover(path.join(rootA, 'Physik', 'Kraft.fanote'), 'Kraft', '# Kraft\n\nALT\n')
      const only = await leftover(path.join(rootA, 'Physik', 'Allein.fanote'), 'Allein', '# Allein\n\nnur hier\n')
      await syncOk(A, 'A: the hidden archives are not seen')
      await syncOk(B, 'B pulls')
      assert.deepEqual(files(B.root), ['Allgemein/Notiz.md', 'Physik/Kraft.md', 'Physik/Unter/Energie.md'], 'beta.5 archives in the hidden folder never reached the server')

      // A converts (claim, batches with the repair first, done), then both devices sync.
      await A.controller.start()
      assert.equal(A.controller.getState().phase, 'finished', A.controller.getState().message)
      assert.deepEqual(files(physik), ['Allein.fanote', 'Kraft.fanote', 'Unter/Energie.fanote'], 'A: converted in the linked folder, the only copy moved in')
      assert.equal(sha(path.join(physik, 'Allein.fanote')), only)
      assert.deepEqual(files(rootA), ['Allgemein/Notiz.fanote'], 'A: nothing in the hidden vault folder')
      const backups = path.join(rootA, '.fanotes', 'legacy-backup')
      const setAside = files(backups).find((relative) => relative.endsWith('linked-leftovers/Physik/Kraft.fanote'))
      assert.ok(setAside && sha(path.join(backups, ...setAside.split('/'))) === twin, 'A: the twin is in the backup')
      assert.equal(A.notices.length, 1)
      await syncOk(A, 'A uploads the conversion')
      await syncOk(B, 'B pulls the conversion')
      await syncOk(A, 'A again')
      await syncOk(B, 'B again')
      assert.deepEqual(files(B.root), ['Allgemein/Notiz.fanote', 'Physik/Allein.fanote', 'Physik/Kraft.fanote', 'Physik/Unter/Energie.fanote'], 'B: archives for the linked notes and the moved note, no legacy duplicate, no conflict copy')
      assert.equal(await archiveText(path.join(B.root, 'Physik', 'Kraft.fanote')), '# Kraft\n\nF = m a\n', 'B: the linked note, never the twin')
      assert.equal(sha(path.join(B.root, 'Physik', 'Allein.fanote')), only, 'B: the moved note arrives as it was')
      assert.deepEqual(files(physik), ['Allein.fanote', 'Kraft.fanote', 'Unter/Energie.fanote'], 'A: sync deleted nothing in the linked folder')

      // An edit on B reaches A in the linked folder, not in the vault folder.
      const edited = await store.core.writeFanote({ kind: 'markdown', title: 'Kraft', created: '2026-12-03T08:00:00.000Z', modified: '2026-12-04T09:00:00.000Z', generator: store.generatorFor('test'), entries: new Map([['note.md', new TextEncoder().encode('# Kraft\n\nF = m a, auf B ergänzt\n')], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
      fs.writeFileSync(path.join(B.root, 'Physik', 'Kraft.fanote'), edited.bytes)
      await syncOk(B, 'B uploads an edit')
      await syncOk(A, 'A pulls it')
      assert.equal(await archiveText(path.join(physik, 'Kraft.fanote')), '# Kraft\n\nF = m a, auf B ergänzt\n', 'A: the edit is in the linked folder')
      assert.deepEqual(files(path.join(rootA, 'Physik')), [], 'A: still nothing in the hidden vault folder')
      A.engine.dispose()
      B.engine.dispose()
    } finally {
      await vite.close()
      httpServer.close()
      console.log = originalLog
    }
  })
} finally {
  fs.rmSync(temporary, { recursive: true, force: true })
}

const failed = results.filter((value) => !value).length
console.log(`\n${results.length - failed}/${results.length} passed`)
if (failed) process.exit(1)
console.log('check-fanote-linked: ok')
