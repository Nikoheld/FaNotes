'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const test = require('node:test')
const { scanHere, scanVault, stopScanWorker } = require('./sync-scan.cjs')
const { createSyncHost } = require('./sync.cjs')

const vault = (t, folders, files) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-scan-'))
  t.after(async () => { await stopScanWorker(); fs.rmSync(root, { recursive: true, force: true }) })
  for (let folder = 0; folder < folders; folder += 1) {
    fs.mkdirSync(path.join(root, `Fach ${folder}`))
    for (let file = 0; file < files; file += 1) fs.writeFileSync(path.join(root, `Fach ${folder}`, `Notiz ${file}.fanote`), 'x'.repeat(file))
  }
  return root
}

test('the scan in the worker finds the same files, also in linked folders, and leaves out what is local', async (t) => {
  const root = vault(t, 3, 4)
  const linked = vault(t, 1, 2)
  fs.mkdirSync(path.join(root, '.fanotes', 'history'), { recursive: true })
  fs.writeFileSync(path.join(root, '.fanotes', 'history', 'alt.md'), 'x')
  fs.writeFileSync(path.join(root, '.fanotes', 'colors.json'), '{}')
  fs.writeFileSync(path.join(root, '.versteckt'), 'x')
  fs.symlinkSync(linked, path.join(root, 'Verweis'))
  const links = { 'Fach 1': [linked] }
  const found = await scanVault(root, links)
  assert.deepEqual(found, await scanHere(root, links))
  assert.deepEqual(found.map((file) => file.path).sort(), [
    '.fanotes/colors.json', ...[0, 1, 2, 3].map((n) => `Fach 0/Notiz ${n}.fanote`), 'Fach 1/Fach 0/Notiz 0.fanote', 'Fach 1/Fach 0/Notiz 1.fanote', ...[0, 1, 2, 3].map((n) => `Fach 2/Notiz ${n}.fanote`),
  ].sort())
})

test('a vault that cannot be read is an error, never a shorter list', async (t) => {
  const root = vault(t, 1, 1)
  await assert.rejects(scanVault(path.join(root, 'weg')), { code: 'EINCOMPLETE' })
})

test('a worker that ends during a scan costs nothing but time', async (t) => {
  const root = vault(t, 4, 50)
  const scan = scanVault(root)
  await stopScanWorker()
  assert.equal((await scan).length, 200)
  assert.equal((await scanVault(root)).length, 200)
})

test('the scan of the sync host leaves the main thread free', async (t) => {
  const root = vault(t, 60, 50)
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-scan-state-'))
  t.after(() => fs.rmSync(state, { recursive: true, force: true }))
  const host = createSyncHost({ vaultRoot: async () => root, userDataDirectory: state, safeStorage: null, trashItem: async () => undefined })
  const busy = async (work) => {
    const before = performance.eventLoopUtilization()
    assert.equal((await work()).length, 3000)
    return performance.eventLoopUtilization(before).active
  }
  await host.scan()
  const here = await busy(() => scanHere(root, {}))
  const scanned = await busy(() => host.scan())
  console.log(`main thread busy: ${Math.round(here)} ms before, ${Math.round(scanned)} ms now`)
  assert.ok(scanned < here / 3, `${scanned} ms of ${here} ms`)
})
