'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const folderLocations = require('./folder-locations.cjs')
const officeEngines = require('./office-engines.cjs')
const fanoteLayout = require('./fanote-layout.cjs')
const { mapTreeEntries: mapFanoteTreeEntries } = require('./fanote-mount.cjs')
const { mergeTreeEntries } = require('./tree-scan.cjs')
const { compareEntries, createTreeReader, omitFamdCompanions } = require('./tree-reader.cjs')

const EXTENSIONS = new Set(['.md', '.markdown', '.famd', '.pdf', '.png', '.docx'])
const isListedTreeFile = (name, extension) => (EXTENSIONS.has(extension) || extension === fanoteLayout.FANOTE_EXTENSION)
  && !(officeEngines.OFFICE_KINDS[extension] && officeEngines.isOfficeTempName(name))
const isInsideRoot = (root, candidate) => {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

const reader = () => createTreeReader({
  folderLocations,
  folderLocationMap: () => ({}),
  withTreeIoSlot: (operation) => operation(),
  isListedTreeFile,
  isInsideRoot,
  mergeTreeEntries,
  mapFanoteTreeEntries,
  maxDepth: 80,
})

const scratch = () => fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-tree-')))
const shape = (entries) => entries.map((entry) => entry.kind === 'folder' ? { [entry.relativePath]: shape(entry.children) } : entry.relativePath)

function vault() {
  const root = scratch()
  fs.mkdirSync(path.join(root, 'Mathe', 'Algebra'), { recursive: true })
  fs.mkdirSync(path.join(root, '.hidden'))
  fs.mkdirSync(path.join(root, 'Eingang'))
  fs.writeFileSync(path.join(root, 'Mathe', 'a.md'), '# a')
  fs.writeFileSync(path.join(root, 'Mathe', 'a.famd'), '')
  fs.writeFileSync(path.join(root, 'Mathe', 'Algebra', 'b.md'), '# b')
  fs.writeFileSync(path.join(root, 'Mathe', 'readme.txt'), 'not listed')
  fs.writeFileSync(path.join(root, 'Mathe', '.dot.md'), 'hidden')
  fs.writeFileSync(path.join(root, '.hidden', 'x.md'), 'hidden')
  fs.writeFileSync(path.join(root, 'Zebra.md'), 'z')
  fs.writeFileSync(path.join(root, 'Eingang', '10 Zehn.md'), '')
  fs.writeFileSync(path.join(root, 'Eingang', '2 Zwei.md'), '')
  fs.symlinkSync(path.join(root, 'Mathe'), path.join(root, 'link'))
  return root
}

test('the full walk lists folders first, sorts naturally, hides dot entries, symlinks, unknown files and companions', async () => {
  const root = vault()
  try {
    const entries = await reader().readTreeDirectory(root, root)
    assert.deepEqual(shape(entries), [
      { Eingang: ['Eingang/2 Zwei.md', 'Eingang/10 Zehn.md'] },
      { Mathe: [{ 'Mathe/Algebra': ['Mathe/Algebra/b.md'] }, 'Mathe/a.md'] },
      'Zebra.md',
    ])
    const note = entries[1].children.find((entry) => entry.name === 'a.md')
    assert.equal(note.extension, 'md')
    assert.equal(typeof note.modifiedAt, 'string')
    assert.equal(note.size, 3)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('the fast walk lists the same entries without sizes and times', async () => {
  const root = vault()
  try {
    const entries = await reader().readFastTreeDirectory(root, root)
    assert.deepEqual(shape(entries), shape(await reader().readTreeDirectory(root, root)))
    const note = entries[1].children.find((entry) => entry.name === 'a.md')
    assert.equal(note.size, undefined)
    assert.equal(note.modifiedAt, undefined)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('folder colours are attached to the folders', async () => {
  const root = vault()
  try {
    const colors = new Map([['Mathe', '#aabbcc']])
    for (const walk of ['readTreeDirectory', 'readFastTreeDirectory']) {
      const entries = await reader()[walk](root, root, 0, colors)
      assert.equal(entries.find((entry) => entry.name === 'Mathe').color, '#aabbcc', walk)
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('a subfolder that cannot be read does not break the whole tree', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const root = vault()
  const locked = path.join(root, 'Mathe', 'Algebra')
  try {
    fs.chmodSync(locked, 0o000)
    for (const walk of ['readTreeDirectory', 'readFastTreeDirectory']) {
      const entries = await reader()[walk](root, root)
      assert.deepEqual(shape(entries).map((entry) => (typeof entry === 'string' ? entry : Object.keys(entry)[0])), ['Eingang', 'Mathe', 'Zebra.md'], walk)
    }
  } finally {
    fs.chmodSync(locked, 0o700)
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an unreadable root is still an error', async () => {
  await assert.rejects(reader().readTreeDirectory('/nonexistent-fanotes-root', '/nonexistent-fanotes-root'), { code: 'ENOENT' })
})

test('a companion .famd is merged into its note and moves the note time forward', () => {
  const entries = [
    { name: 'a.md', kind: 'file', extension: 'md', modifiedAt: '2024-01-01T00:00:00.000Z' },
    { name: 'a.famd', kind: 'file', extension: 'famd', modifiedAt: '2024-02-01T00:00:00.000Z' },
    { name: 'lone.famd', kind: 'file', extension: 'famd', modifiedAt: '2024-02-01T00:00:00.000Z' },
  ]
  const result = omitFamdCompanions(entries)
  assert.deepEqual(result.map((entry) => entry.name), ['a.md', 'lone.famd'])
  assert.equal(result[0].modifiedAt, '2024-02-01T00:00:00.000Z')
})

test('entries sort folders first and numbers naturally', () => {
  const entries = [{ kind: 'file', name: 'b 10' }, { kind: 'file', name: 'b 2' }, { kind: 'folder', name: 'z' }]
  assert.deepEqual(entries.sort(compareEntries).map((entry) => entry.name), ['z', 'b 2', 'b 10'])
})
