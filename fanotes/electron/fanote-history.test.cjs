'use strict'

const assert = require('node:assert/strict')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const crypto = require('node:crypto')

const { FanoteVault, HISTORY_KEEP } = require('./fanote-mount.cjs')
const store = require('./fanote-store.cjs')
const zipPool = require('./fanote-zip-pool.cjs')

const { core } = store
const utf8 = (text) => new TextEncoder().encode(text)
const GENERATOR = { app: 'FaNotes', version: 'test', platform: 'linux' }

test.after(() => zipPool.close())

const pdfArchive = async (text, pdf) => {
  const { bytes } = await core.writeFanote({
    kind: 'pdf', title: 'P', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z', generator: GENERATOR,
    entries: new Map([['document.pdf', pdf], ['note.famd', utf8(text)]]), preview: null,
  })
  return { bytes, manifest: core.openFanote(bytes).manifest }
}

const readIndex = async (directory) => JSON.parse(await fsp.readFile(path.join(directory, 'fanote-index.json'), 'utf8'))

test('the thin history of a PDF note with an unchanged PDF is pruned to HISTORY_KEEP and keeps the PDF once', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'fanote-history-'))
  try {
    const vault = Object.create(FanoteVault.prototype)
    vault.options = {}
    vault.lastSnapshotAt = new Map()
    const archivePath = path.join(root, 'A', 'P.fanote')
    const pdf = utf8('%PDF-1.4 synthetic document body')
    for (let round = 0; round < HISTORY_KEEP + 25; round += 1) {
      const { bytes, manifest } = await pdfArchive(`version ${round}`, pdf)
      await vault.snapshotPrevious(root, archivePath, bytes, manifest, { force: true })
    }
    const directory = path.join(root, '.fanotes', 'history', crypto.createHash('sha1').update('A/P.fanote').digest('hex'))
    const index = await readIndex(directory)
    assert.equal(index.snapshots.length, HISTORY_KEEP, 'the index is capped')
    const files = (await fsp.readdir(directory)).filter((name) => name.endsWith('.fanote-snapshot'))
    assert.equal(files.length, HISTORY_KEEP, 'the snapshot files are capped')
    const holders = index.snapshots.filter((item) => item.documentIncluded)
    assert.equal(holders.length, 1, 'exactly one snapshot carries the PDF')
    const holderZip = await fsp.readFile(path.join(directory, `${holders[0].id}.fanote-snapshot`))
    const directoryListing = core.readZipDirectory(new Uint8Array(holderZip))
    const entry = directoryListing.byName.get('document.pdf')
    assert.ok(entry, 'the holder zip contains document.pdf')
    assert.deepEqual(Buffer.from(core.extractZipEntry(new Uint8Array(holderZip), entry)), Buffer.from(pdf), 'the PDF bytes survived the hand-on')
    for (const item of index.snapshots) {
      if (item.documentIncluded) continue
      const zip = core.readZipDirectory(new Uint8Array(await fsp.readFile(path.join(directory, `${item.id}.fanote-snapshot`))))
      assert.equal(zip.byName.has('document.pdf'), false, 'the other snapshots stay thin')
    }
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})
