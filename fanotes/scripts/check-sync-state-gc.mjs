// The housekeeping of `sync/` (electron/sync-state-gc.cjs) on a realistic, bloated state folder: the sync engine
// against the real fanotes-site/server.mjs (temp data, throwaway account) with a host that stores its state in real
// files like the desktop does; 60 .famd notes of ~60 KB (every one has a merge base), plus what piled up in the field:
// merge bases of notes that are gone, of replaced revisions and of a vault that does not exist any more, temp files.
// After the compaction (run on a copy, like the app does in a worker thread): the bases that can still be used are
// byte-identical, a new engine on the same folder syncs with 0 uploads and 0 conflicts, and a real concurrent edit of
// the same note on two devices still merges three-way from the kept base (no conflict copy).
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import { root, startSite } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const { compactSyncStates, slotName } = require('../electron/sync-state-gc.cjs')
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'sync-state-gc-'))
const site = await startSite(temporary)
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const DAY = 24 * 60 * 60 * 1000
try {
  const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
  const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
  const syncDirectory = path.join(temporary, 'sync')
  fs.mkdirSync(syncDirectory)
  const vaultId = crypto.createHash('sha256').update('/vault/a').digest('hex').slice(0, 32)
  const hostFor = (files, extra = {}) => ({
    async vaultId() { return vaultId },
    async scan() { return [...files.entries()].map(([file, item]) => ({ path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs })) },
    async read(file) { const item = files.get(file); if (!item) throw new Error('ENOENT'); return item.bytes },
    async write(file, bytes, mtimeMs) { files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() }); return { path: file, size: bytes.byteLength, mtimeMs: files.get(file).mtimeMs } },
    async remove(file) { files.delete(file) },
    async readState(id) { try { return fs.readFileSync(path.join(syncDirectory, `state-${id}.json`), 'utf8') } catch { return null } },
    async writeState(id, json) { const file = path.join(syncDirectory, `state-${id}.json`); if (json === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, json) },
    secrets: new Map(),
    async readSecrets(slot = 'account') { return extra.secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) extra.secrets.delete(slot); else extra.secrets.set(slot, json) },
  })
  const options = { platform: 'test', deviceName: () => 'Test', automatic: () => false, mergeBases: true, onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined }
  const famdLib = await vite.ssrLoadModule('/src/lib/famd.ts')
  const STAMP = '2026-01-01T00:00:00.000Z'
  const stroke = (label, x = 0) => ({ label, color: '#111', width: 2, points: [{ x, y: 0 }, { x: x + 1, y: 1 }, { x: x + 2, y: 2 }] })
  const famd = (prose, strokes) => famdLib.serializeFamd(prose, { schema: 'fanotes-famd-v1', updatedAt: STAMP, ink: { strokes, updatedAt: STAMP }, worksheets: [] }, 'v1')
  // About 60 KB of ink per note, like a page of handwriting.
  const note = (index) => famd(`# Notiz ${index}\n\nText\n`, Array.from({ length: 150 }, (_, stroke_) => ({ ...stroke(`n${index}s${stroke_}`, stroke_), points: Array.from({ length: 12 }, (__, point) => ({ x: stroke_ + point * 0.37, y: point * 1.13 })) })))
  const desktopFiles = new Map()
  for (let index = 0; index < 60; index += 1) desktopFiles.set(`Heft/Notiz ${index}.famd`, { bytes: new Uint8Array(Buffer.from(note(index))), mtimeMs: Date.now() - 600_000 })
  const secrets = new Map()
  const desktop = new SyncEngine(new SyncApi(site.origin))
  desktop.attach(hostFor(desktopFiles, { secrets }), options)
  await desktop.start()
  await desktop.createAccount({ username: `gc.${Date.now().toString(36)}`, password: 'korrektes pferd batterie' })
  desktop.vaultSyncChanged()
  for (let round = 0; round < 30 && desktop.getState().status !== 'idle'; round += 1) { await desktop.syncNow('manual'); if (desktop.getState().status === 'paused') await new Promise((resolve) => setTimeout(resolve, 2000)) }
  assert.equal(desktop.getState().status, 'idle', `desktop: ${desktop.getState().error}`)
  await desktop.syncNow('manual')
  await desktop.flushMergeBases()
  const stateFile = path.join(syncDirectory, `state-${vaultId}.json`)
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  assert.equal(Object.keys(state.files).length, 60)
  const baseFiles = () => fs.readdirSync(syncDirectory).filter((name) => /^state-[0-9a-f]{64}\.json$/u.test(name))
  assert.ok(baseFiles().length >= 60, `60 merge bases written (${baseFiles().length})`)

  // What piled up in the field: bases of deleted notes and older revisions, a vault that is gone, temp files.
  const old = (file) => { const when = new Date(Date.now() - 20 * DAY); fs.utimesSync(file, when, when) }
  const goneVault = crypto.createHash('sha256').update('/vault/gone').digest('hex').slice(0, 32)
  const fatBlob = 'A'.repeat(2_000_000)
  let planted = 0
  for (let index = 0; index < 40; index += 1) {
    const file = path.join(syncDirectory, `state-${slotName(state.accountId, vaultId, `deleted-${index}`)}.json`)
    fs.writeFileSync(file, JSON.stringify({ v: 1, kind: 'merge-base', id: `deleted-${index}`, revision: 3, sha256: 'ab'.repeat(32), blob: fatBlob })); old(file); planted += 1
  }
  const entry = Object.values(state.files)[0]
  const replaced = path.join(syncDirectory, `state-${slotName(state.accountId, vaultId, entry.id)}.json`)
  const kept = JSON.parse(fs.readFileSync(replaced, 'utf8'))
  fs.writeFileSync(replaced, JSON.stringify({ ...kept, revision: kept.revision + 7 })); old(replaced)
  const goneState = path.join(syncDirectory, `state-${goneVault}.json`)
  fs.writeFileSync(goneState, JSON.stringify({ ...state, files: { 'X.famd': { id: 'gone-1', revision: 1, sha256: 'cd'.repeat(32), size: 1, mtimeMs: 1 } } })); const ancient = new Date(Date.now() - 400 * DAY); fs.utimesSync(goneState, ancient, ancient)
  const goneSlot = path.join(syncDirectory, `state-${slotName(state.accountId, goneVault, 'gone-1')}.json`)
  fs.writeFileSync(goneSlot, JSON.stringify({ v: 1, kind: 'merge-base', id: 'gone-1', revision: 1, sha256: 'cd'.repeat(32), blob: fatBlob })); fs.utimesSync(goneSlot, ancient, ancient)
  fs.writeFileSync(path.join(syncDirectory, '.fanotes-1.abcd.tmp'), 'x'); fs.utimesSync(path.join(syncDirectory, '.fanotes-1.abcd.tmp'), ancient, ancient)
  const folderBytes = () => fs.readdirSync(syncDirectory).reduce((sum, name) => sum + fs.statSync(path.join(syncDirectory, name)).size, 0)
  const beforeBytes = folderBytes()
  const usableBefore = new Map(baseFiles().filter((name) => name !== path.basename(replaced) && !name.includes(slotName(state.accountId, goneVault, 'gone-1')) && fs.statSync(path.join(syncDirectory, name)).mtimeMs > Date.now() - DAY).map((name) => [name, fs.readFileSync(path.join(syncDirectory, name), 'utf8')]))
  assert.ok(usableBefore.size >= 59)

  const started = Date.now()
  const report = await compactSyncStates({ directory: syncDirectory, configuredVaultIds: new Set([vaultId]), limits: { staleVaultMs: 180 * DAY } })
  const tookMs = Date.now() - started
  assert.equal(report.skipped, null)
  assert.ok(report.removedSlots >= 42, `orphans removed (${report.removedSlots})`)
  assert.equal(report.removedVaultStates, 1)
  assert.equal(report.removedTemp, 1)
  assert.ok(!fs.existsSync(goneState) && !fs.existsSync(goneSlot) && !fs.existsSync(replaced))
  for (const [name, text] of usableBefore) assert.equal(fs.readFileSync(path.join(syncDirectory, name), 'utf8'), text, `${name} is untouched`)
  const afterBytes = folderBytes()
  assert.ok(afterBytes < beforeBytes / 2, `the folder shrank (${beforeBytes} -> ${afterBytes} bytes)`)

  // A new engine on the compacted folder: nothing to upload, no conflict.
  const second = new SyncEngine(new SyncApi(site.origin))
  second.attach(hostFor(desktopFiles, { secrets }), options)
  await second.start()
  let uploads = 0
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => { if (init?.method && init.method !== 'GET' && /\/files\b/u.test(String(input)) && !/\/changes/u.test(String(input))) uploads += 1; return realFetch(input, init) }
  await second.syncNow('manual')
  globalThis.fetch = realFetch
  assert.equal(second.getState().status, 'idle', `second: ${second.getState().error}`)
  assert.equal(second.getState().conflicts.length, 0, 'no conflict after the compaction')
  assert.equal(uploads, 0, `no upload after the compaction (${uploads})`)

  // Both devices edit the same note (a different stroke each): the kept base merges them, no conflict copy.
  const addStroke = (text, label) => {
    const parsed = famdLib.parseFamd(text)
    return famdLib.serializeFamd(parsed.prose ?? parsed.markdown ?? '', { ...parsed.payload, ink: { ...parsed.payload.ink, strokes: [...parsed.payload.ink.strokes, stroke(label, 500)] } }, 'v1')
  }
  const tabletFiles = new Map()
  const tabletSecrets = new Map([['account', secrets.get('account')]])
  const tabletStore = new Map()
  const tablet = new SyncEngine(new SyncApi(site.origin))
  tablet.attach({ ...hostFor(tabletFiles, { secrets: tabletSecrets }), async vaultId() { return 'f'.repeat(32) }, async readState(id) { return tabletStore.get(id) ?? null }, async writeState(id, json) { if (json === null) tabletStore.delete(id); else tabletStore.set(id, json) } }, options)
  await tablet.start()
  for (let round = 0; round < 30; round += 1) { await tablet.syncNow('manual'); if (tablet.getState().status === 'idle') break; await new Promise((resolve) => setTimeout(resolve, 2000)) }
  await tablet.flushMergeBases()
  assert.equal(tablet.getState().status, 'idle', `tablet: ${tablet.getState().error}`)
  assert.equal(tabletFiles.size, 60, 'the tablet downloaded the notes')
  const target = 'Heft/Notiz 5.famd'
  tabletFiles.set(target, { bytes: new Uint8Array(Buffer.from(addStroke(Buffer.from(tabletFiles.get(target).bytes).toString(), 'tablet-new'))), mtimeMs: Date.now() })
  await tablet.syncNow('manual')
  assert.equal(tablet.getState().status, 'idle', `tablet: ${tablet.getState().error}`)
  desktopFiles.set(target, { bytes: new Uint8Array(Buffer.from(addStroke(Buffer.from(desktopFiles.get(target).bytes).toString(), 'desktop-new'))), mtimeMs: Date.now() })
  await second.syncNow('manual')
  await second.syncNow('manual')
  await second.flushMergeBases()
  assert.equal(second.getState().status, 'idle', `second: ${second.getState().error}`)
  assert.equal([...desktopFiles.keys()].filter((name) => name.includes('Konflikt')).length, 0, 'no conflict copy: the kept merge base was used')
  const labels = famdLib.parseFamd(Buffer.from(desktopFiles.get(target).bytes).toString()).payload.ink.strokes.map((item) => item.label)
  assert.ok(labels.includes('tablet-new') && labels.includes('desktop-new'), `both new strokes are in the merged note (${labels.length} strokes)`)
  console.log('sync state gc: ok', JSON.stringify({ ...report, tookMs, beforeBytes, afterBytes }))
} finally {
  await vite.close()
  await site.stop()
  fs.rmSync(temporary, { recursive: true, force: true })
}
process.exit(0)
