'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const folderLocations = require('./folder-locations.cjs')
const { mapTreeEntries: mapFanoteTreeEntries } = require('./fanote-mount.cjs')
const { mergeTreeEntries } = require('./tree-scan.cjs')
const { isListedTreeFile, openFileOutside, opensOutside, treeExtension } = require('./tree-files.cjs')
const { compareEntries, createTreeReader, omitFamdCompanions } = require('./tree-reader.cjs')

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
  fs.writeFileSync(path.join(root, 'Mathe', 'readme.txt'), 'listed, though no note')
  fs.writeFileSync(path.join(root, 'Mathe', '.dot.md'), 'hidden')
  fs.writeFileSync(path.join(root, '.hidden', 'x.md'), 'hidden')
  fs.writeFileSync(path.join(root, 'Zebra.md'), 'z')
  fs.writeFileSync(path.join(root, 'Eingang', '10 Zehn.md'), '')
  fs.writeFileSync(path.join(root, 'Eingang', '2 Zwei.md'), '')
  fs.symlinkSync(path.join(root, 'Mathe'), path.join(root, 'link'))
  return root
}

test('the full walk lists folders first, sorts naturally, hides dot entries, symlinks and companions', async () => {
  const root = vault()
  try {
    const entries = await reader().readTreeDirectory(root, root)
    assert.deepEqual(shape(entries), [
      { Eingang: ['Eingang/2 Zwei.md', 'Eingang/10 Zehn.md'] },
      { Mathe: [{ 'Mathe/Algebra': ['Mathe/Algebra/b.md'] }, 'Mathe/a.md', 'Mathe/readme.txt'] },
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

test('a companion .famd is merged into its note and moves the note time forward', async () => {
  const entries = [
    { name: 'a.md', kind: 'file', extension: 'md', modifiedAt: '2024-01-01T00:00:00.000Z' },
    { name: 'a.famd', kind: 'file', extension: 'famd', modifiedAt: '2024-02-01T00:00:00.000Z' },
    { name: 'lone.famd', kind: 'file', extension: 'famd', modifiedAt: '2024-02-01T00:00:00.000Z' },
  ]
  const result = await omitFamdCompanions(entries)
  assert.deepEqual(result.map((entry) => entry.name), ['a.md', 'lone.famd'])
  assert.equal(result[0].modifiedAt, '2024-02-01T00:00:00.000Z')
})

test('handwriting that is not that of the note beside it stands in the list on its own', async () => {
  const time = '2024-01-01T00:00:00.000Z'
  const entries = () => [
    { name: 'a.md', relativePath: 'O/a.md', kind: 'file', extension: 'md', modifiedAt: time },
    { name: 'a.pdf', relativePath: 'O/a.pdf', archivePath: 'O/a.fanote', kind: 'file', extension: 'pdf', modifiedAt: time },
    { name: 'a.famd', relativePath: 'O/a.famd', kind: 'file', extension: 'famd', modifiedAt: '2024-02-01T00:00:00.000Z' },
    { name: 'b.md', relativePath: 'O/b.md', kind: 'file', extension: 'md', modifiedAt: time },
    { name: 'b.famd', relativePath: 'O/b.famd', kind: 'file', extension: 'famd', modifiedAt: time },
  ]
  const asked = []
  const result = await omitFamdCompanions(entries(), async (famd, note, archiveBeside) => { asked.push([famd, note.relativePath, archiveBeside]); return famd === 'O/a.famd' })
  assert.deepEqual(asked, [['O/a.famd', 'O/a.md', true], ['O/b.famd', 'O/b.md', false]], 'a loose note is asked before one in an archive')
  assert.deepEqual(result.map((entry) => entry.name), ['a.md', 'a.pdf', 'a.famd', 'b.md'])
  assert.equal(result[0].modifiedAt, time, 'its time is not the note\'s')
})

test('entries sort folders first and numbers naturally', () => {
  const entries = [{ kind: 'file', name: 'b 10' }, { kind: 'file', name: 'b 2' }, { kind: 'folder', name: 'z' }]
  assert.deepEqual(entries.sort(compareEntries).map((entry) => entry.name), ['z', 'b 2', 'b 10'])
})

test('every file a phone can upload stands in the tree, whatever its type; temporary and system files do not', async () => {
  const uploaded = ['Abgabe.zip', 'Aufsatz.docx', 'Foto.HEIC', 'Foto.jpg', 'LIESMICH', 'Messwerte.csv', 'Notizen.txt', 'Skript.pdf', 'Übung 🎓.txt']
  for (const name of uploaded) assert.equal(isListedTreeFile(name), true, name)
  for (const name of ['.versteckt', '.~lock.Aufsatz.odt#', '~$Aufsatz.docx', '~WRL0001.tmp', 'Film.mp4.part', 'Buch.pdf.crdownload', 'Notiz.md~', 'x.tmp', 'Thumbs.db', 'desktop.ini', '.DS_Store', '']) {
    assert.equal(isListedTreeFile(name), false, name)
  }
  assert.equal(treeExtension('Foto.HEIC'), 'heic')
  assert.equal(treeExtension('LIESMICH'), undefined)
  const root = scratch()
  try {
    fs.mkdirSync(path.join(root, 'Vom Handy'))
    for (const name of [...uploaded, 'x.tmp']) fs.writeFileSync(path.join(root, 'Vom Handy', name), 'x')
    for (const read of ['readTreeDirectory', 'readFastTreeDirectory']) {
      const [folder] = await reader()[read](root, root)
      assert.deepEqual(folder.children.map((entry) => entry.name).sort(), [...uploaded].sort(), read)
      assert.equal('extension' in folder.children.find((entry) => entry.name === 'LIESMICH'), false, read)
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('only types that hold nothing but content go to the default app; anything that could run is shown in its folder', async () => {
  for (const name of ['Notizen.txt', 'Abgabe.ZIP', 'Foto.heic', 'Messwerte.csv', 'Film.mp4']) assert.equal(opensOutside(name), true, name)
  for (const name of ['LIESMICH', 'setup.exe', 'run.bat', 'run.cmd', 'a.ps1', 'a.vbs', 'a.js', 'a.jar', 'a.lnk', 'a.url', 'a.desktop', 'a.sh', 'a.py', 'a.AppImage', 'a.run', 'a.msi', 'a.scr', 'a.hta', 'a.iso', 'a.app', 'a.command', 'a.docm', 'a.xlsm', 'a.svg', 'a.xyz', 'bild.txt.exe', 'a.txt.', 'a.txt ']) {
    assert.equal(opensOutside(name), false, name)
  }
  const calls = []
  const shell = (failure = '') => ({ openPath: async (target) => { calls.push(['open', target]); return failure }, showItemInFolder: (target) => { calls.push(['show', target]) } })
  const file = async () => ({ isFile: () => true })
  assert.equal(await openFileOutside('/v/a.zip', { shell: shell(), lstat: file }), 'opened')
  assert.equal(await openFileOutside('/v/a.exe', { shell: shell(), lstat: file }), 'revealed')
  assert.equal(await openFileOutside('/v/b.zip', { shell: shell('no app'), lstat: file }), 'revealed')
  assert.deepEqual(calls, [['open', '/v/a.zip'], ['show', '/v/a.exe'], ['open', '/v/b.zip'], ['show', '/v/b.zip']])
  // A link or a folder of that name is not followed.
  await assert.rejects(openFileOutside('/v/a.zip', { shell: shell(), lstat: async () => ({ isFile: () => false }) }))
  assert.equal(calls.length, 4)
})

test('an old file beside the archive of the same name: both are marked, nothing else is', async () => {
  const store = require('./fanote-store.cjs')
  const root = scratch()
  try {
    const { bytes } = await store.core.writeFanote({ kind: 'markdown', title: 'X', created: '2026-12-03T08:00:00.000Z', modified: '2026-12-03T08:00:00.000Z', generator: store.generatorFor('1'), entries: new Map([['note.md', new TextEncoder().encode('neu')], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
    for (const name of ['X.fanote', 'Y.fanote']) fs.writeFileSync(path.join(root, name), bytes)
    for (const name of ['X.md', 'Z.md']) fs.writeFileSync(path.join(root, name), '')
    const marks = (await reader().readTreeDirectory(root, root)).map((entry) => [entry.relativePath, entry.oldFile === true, entry.besideOldFile === true]).sort()
    assert.deepEqual(marks, [['X.fanote', false, true], ['X.md', true, false], ['Y.md', false, false], ['Z.md', false, false]])
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('the files of the importer are known to the watcher for a while, in their vault only', () => {
  const { KEEP_MS, createImporterFiles } = require('./importer-files.cjs')
  let now = 0
  const files = createImporterFiles({ now: () => now })
  files.add('/a', ['X.fanote', 'X.md'])
  assert.deepEqual(files.among('/a', ['X.md', 'Fremd.md']), ['X.md'])
  assert.deepEqual(files.among('/a', null), ['X.fanote', 'X.md'])
  assert.deepEqual(files.among('/b', ['X.md']), [])
  now = KEEP_MS
  assert.deepEqual(files.among('/a', ['X.md']), [])
  files.add('/b', ['Z.md'])
  assert.deepEqual(files.among('/b', null), ['Z.md'])
})

test('a note that got a numbered name in the conversion keeps its old path in the tree', async () => {
  const { applyFormerPaths, readFormerPaths } = require('./note-aliases.cjs')
  const store = require('./fanote-store.cjs')
  const root = scratch()
  try {
    const { bytes } = await store.core.writeFanote({ kind: 'markdown', title: 'X', created: '2026-12-03T08:00:00.000Z', modified: '2026-12-03T08:00:00.000Z', generator: store.generatorFor('1'), entries: new Map([['note.md', new TextEncoder().encode('neu')], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })
    fs.mkdirSync(path.join(root, '.fanotes'))
    fs.mkdirSync(path.join(root, 'Mathe'))
    for (const name of ['Mathe/X.fanote', 'Mathe/X (2).fanote', '.fanotes/geheim.fanote']) fs.writeFileSync(path.join(root, ...name.split('/')), bytes)
    const listed = async (aliases) => {
      fs.writeFileSync(path.join(root, '.fanotes', 'fanote-aliases.json'), typeof aliases === 'string' ? aliases : JSON.stringify({ v: 1, aliases }))
      const [folder] = applyFormerPaths(await reader().readTreeDirectory(root, root), await readFormerPaths(root))
      return Object.fromEntries(folder.children.map((entry) => [entry.relativePath, entry.formerPaths]))
    }
    assert.deepEqual(await listed({ 'Mathe/X.md': 'Mathe/X (2).fanote', 'Weg.md': 'Weg (2).fanote' }), { 'Mathe/X.md': undefined, 'Mathe/X (2).md': ['Mathe/X.md'] })
    // An old file has the archive's name: it cannot be opened yet. A tab learns what it waits for, a link leads nowhere.
    fs.writeFileSync(path.join(root, 'Mathe', 'X (2).md'), 'anders')
    assert.deepEqual(await listed({ 'Mathe/X.md': 'Mathe/X (2).fanote' }), { 'Mathe/X.md': undefined, 'Mathe/X (2).fanote': undefined, 'Mathe/X (2).md': undefined })
    const [folder] = applyFormerPaths(await reader().readTreeDirectory(root, root), await readFormerPaths(root))
    assert.deepEqual(folder.children.map((entry) => entry.waitingPaths).filter(Boolean), [['Mathe/X.md']])
    fs.rmSync(path.join(root, 'Mathe', 'X (2).md'))
    // A crafted or damaged file leads to nothing the tree does not show, and never to a note of another kind.
    for (const aliases of [{ 'Mathe/X.pdf': 'Mathe/X.fanote', 'A.md': '.fanotes/geheim.fanote', 'B.md': '../X.fanote', 'C.md': 7, 'D.exe': 'Mathe/X.fanote' }, 'kein JSON', '[]', '{"aliases":null}']) {
      assert.deepEqual(await listed(aliases), { 'Mathe/X.md': undefined, 'Mathe/X (2).md': undefined }, JSON.stringify(aliases))
    }
    fs.rmSync(path.join(root, '.fanotes', 'fanote-aliases.json'))
    assert.equal((await readFormerPaths(root)).size, 0)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
