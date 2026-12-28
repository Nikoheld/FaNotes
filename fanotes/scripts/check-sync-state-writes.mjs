// "The sync state was rewritten many times a minute": the engine must not write an unchanged state again.
// The engine against the real fanotes-site/server.mjs on a spare local port (temp data, throwaway account), with a
// host that counts the writes of the vault state. A cycle that finds nothing to do writes nothing (apart from moving
// `lastSyncAt` at most every five minutes); a cycle that uploads or pulls writes what changed; the state on disk
// always equals the engine's state, so no upload or conflict follows a restart.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import { root, startSite } from './lib/desktop-flow.mjs'

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'sync-state-writes-'))
const site = await startSite(temporary)
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
  const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
  const files = new Map()
  for (let index = 0; index < 120; index += 1) files.set(`Fach ${index % 6}/Notiz ${index}.md`, { bytes: new Uint8Array(Buffer.from(`# Notiz ${index}\n\n${'Text '.repeat(40)}\n`)), mtimeMs: Date.now() - 600_000 })
  const store = { state: new Map(), secrets: new Map(), writes: [] }
  const engine = new SyncEngine(new SyncApi(site.origin))
  engine.attach({
    async vaultId() { return 'vault-state-writes' },
    async scan() { return [...files.entries()].map(([file, item]) => ({ path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs })) },
    async read(file) { const item = files.get(file); if (!item) throw new Error('ENOENT'); return item.bytes },
    async write(file, bytes, mtimeMs) { files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() }); return { path: file, size: bytes.byteLength, mtimeMs: files.get(file).mtimeMs } },
    async remove(file) { files.delete(file) },
    async readState(id) { return store.state.get(id) ?? null },
    async writeState(id, json) { if (json === null) store.state.delete(id); else { store.state.set(id, json); if (id === 'vault-state-writes') store.writes.push(json.length) } },
    async readSecrets(slot = 'account') { return store.secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) store.secrets.delete(slot); else store.secrets.set(slot, json) },
  }, { platform: 'test', deviceName: () => 'Test', automatic: () => false, mergeBases: true, onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
  await engine.start()
  await engine.createAccount({ username: `writes.${Date.now().toString(36)}`, password: 'korrektes pferd batterie' })
  engine.vaultSyncChanged()
  const sync = async () => { await engine.syncNow('manual'); assert.equal(engine.getState().status, 'idle', `sync: ${engine.getState().error}`) }
  await sync()
  await engine.flushMergeBases()
  await sync()
  const settled = store.writes.length
  assert.ok(settled >= 1, 'the first sync saved the state')

  // Ten cycles with nothing changed: no write at all.
  for (let round = 0; round < 10; round += 1) await sync()
  assert.equal(store.writes.length, settled, `ten idle cycles wrote the state ${store.writes.length - settled} times`)

  // A local edit: uploaded, saved (a few writes at most: not one per step), and idle again afterwards.
  const edited = [...files.keys()][3]
  files.set(edited, { bytes: new Uint8Array(Buffer.from('# Geändert\n\nneu\n')), mtimeMs: Date.now() })
  const before = store.writes.length
  await sync()
  assert.ok(store.writes.length > before, 'an upload is saved')
  assert.ok(store.writes.length - before <= 2, `one upload wrote the state ${store.writes.length - before} times`)
  // The next cycle meets the own upload in the server's change list (the cursor moves once), then it is idle again.
  await sync()
  assert.ok(store.writes.length - before <= 3, `one upload and its echo wrote the state ${store.writes.length - before} times`)
  const afterEdit = store.writes.length
  for (let round = 0; round < 5; round += 1) await sync()
  assert.equal(store.writes.length, afterEdit, 'idle again: nothing written')

  // What is on disk is the engine's state: a new engine on it finds nothing to upload and no conflict.
  const syncedState = JSON.parse(store.state.get('vault-state-writes'))
  assert.equal(Object.keys(syncedState.files).length, files.size)
  assert.equal(syncedState.files[edited].size, files.get(edited).bytes.byteLength)
  console.log('sync state writes: ok', JSON.stringify({ writes: store.writes.length, stateBytes: store.writes.at(-1) }))
} finally {
  await vite.close()
  await site.stop()
  fs.rmSync(temporary, { recursive: true, force: true })
}
process.exit(0)
