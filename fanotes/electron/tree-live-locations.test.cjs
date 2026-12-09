'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const folderLocations = require('./folder-locations.cjs')
const { mapTreeEntries: mapFanoteTreeEntries } = require('./fanote-mount.cjs')
const { mergeTreeEntries, createTreeScanCache } = require('./tree-scan.cjs')
const { createTreeReader } = require('./tree-reader.cjs')

const isInsideRoot = (root, candidate) => {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

test('a targeted folder pass keeps the linked locations of a subfolder in the live tree', async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-live-')))
  try {
    const root = path.join(base, 'vault')
    const external = path.join(base, 'external')
    fs.mkdirSync(path.join(root, 'Linked'), { recursive: true })
    fs.mkdirSync(external)
    fs.writeFileSync(path.join(external, 'n.md'), '# n')
    fs.writeFileSync(path.join(root, 'top.md'), '# top')
    const map = { Linked: [external] }
    const reader = createTreeReader({
      folderLocations,
      folderLocationMap: () => map,
      withTreeIoSlot: (operation) => operation(),
      isListedTreeFile: (_name, extension) => extension === '.md',
      isInsideRoot,
      mergeTreeEntries,
      mapFanoteTreeEntries,
      maxDepth: 80,
    })
    const cache = createTreeScanCache()
    const generation = cache.begin()
    const full = await reader.readTreeDirectory(root, root)
    assert.deepEqual(full.find((entry) => entry.name === 'Linked').locations, [external])
    cache.setLive(generation, root, full)
    // The watcher re-reads only the vault root after "top.md" was saved.
    const shallow = await reader.readTreeDirectory(root, root, 0, new Map(), '', root, true)
    assert.equal(cache.patchLive(root, new Map([['', shallow]])), true)
    const live = cache.liveTree(root)
    assert.deepEqual(live.find((entry) => entry.name === 'Linked').locations, [external])
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})
