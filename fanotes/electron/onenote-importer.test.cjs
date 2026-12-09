'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const importer = require('./onenote-importer.cjs')

const scratch = () => fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'onenote-importer-'))
const cleanup = (directory) => fs.rmSync(directory, { recursive: true, force: true })

test('page and folder names never start with a dot (the tree hides such names)', () => {
  assert.equal(importer.safeSegment('.NET Notizen'), 'NET Notizen')
  assert.equal(importer.safeSegment('...'), 'Unbenannt')
  assert.equal(importer.safeSegment('  .hidden'), 'hidden')
})

test('names fit the file system limits in bytes, not characters', () => {
  const emoji = importer.safeSegment('😀'.repeat(120))
  assert.ok(Buffer.byteLength(emoji, 'utf8') <= 200, `${Buffer.byteLength(emoji, 'utf8')} bytes`)
  assert.ok(!/[\ud800-\udfff]/u.test(emoji.replace(/[\ud800-\udbff][\udc00-\udfff]/gu, '')), 'no split surrogate pair')
  assert.equal(importer.safeSegment(`${'a'.repeat(118)} .b`).endsWith(' '), false)
})

test('Windows device names are refused with and without extension, superscript digits included', () => {
  assert.equal(importer.safeSegment('NUL'), 'Unbenannt')
  assert.equal(importer.safeSegment('com¹.txt'), 'Unbenannt')
  assert.equal(importer.safeSegment('CONIN$'), 'Unbenannt')
})

test('runTool can keep a long listing whole instead of only its tail', async () => {
  const script = "process.stdout.write('A'.repeat(300000)); process.stdout.write('Z')"
  const tail = await importer.runTool(process.execPath, ['-e', script])
  assert.equal(tail.stdout.length, 256 * 1024)
  const whole = await importer.runTool(process.execPath, ['-e', script], { captureBytes: 1024 * 1024 })
  assert.equal(whole.stdout.length, 300001)
  await assert.rejects(importer.runTool(process.execPath, ['-e', script], { captureBytes: 1000 }), /Grenzen|Ausgabe/u)
})

test('an unsafe path early in a long archive listing is still found', async (t) => {
  const sevenZip = path.join(__dirname, '..', 'resources', 'onenote', 'linux', '7za')
  if (process.platform !== 'linux' || process.arch !== 'x64' || !fs.existsSync(sevenZip)) return t.skip('needs the bundled linux 7za')
  let JSZip
  try { JSZip = require('jszip') } catch { return t.skip('jszip missing') }
  const directory = scratch()
  try {
    const zip = new JSZip()
    zip.file('../escape.html', 'x')
    for (let index = 0; index < 4000; index += 1) zip.file(`Section/page-${String(index).padStart(5, '0')}-with-a-rather-long-name.html`, 'x')
    const archive = path.join(directory, 'export.zip')
    fs.writeFileSync(archive, await zip.generateAsync({ type: 'nodebuffer' }))
    await assert.rejects(importer.prepareInput(archive, directory, sevenZip), /unsicheren Pfad/u)
  } finally {
    cleanup(directory)
  }
})

test('atomicWrite flushes before it renames and leaves no temporary file behind', async () => {
  const directory = scratch()
  const fsp = require('node:fs/promises')
  const realOpen = fsp.open
  let syncs = 0
  fsp.open = async (...args) => {
    const handle = await realOpen.apply(fsp, args)
    const realSync = handle.sync.bind(handle)
    handle.sync = () => { syncs += 1; return realSync() }
    return handle
  }
  try {
    await importer.atomicWrite(path.join(directory, 'a.json'), '{}')
    assert.equal(syncs, 1)
    assert.deepEqual(fs.readdirSync(directory), ['a.json'])
    // A target that cannot be replaced (a non-empty directory) must not leave the temporary file either.
    fs.mkdirSync(path.join(directory, 'busy'))
    fs.writeFileSync(path.join(directory, 'busy', 'x'), '1')
    await assert.rejects(importer.atomicWrite(path.join(directory, 'busy'), '{}'))
    assert.deepEqual(fs.readdirSync(directory).sort(), ['a.json', 'busy'])
  } finally {
    fsp.open = realOpen
    cleanup(directory)
  }
})

test('an unreadable import index is an error, not an empty index that would be overwritten', async () => {
  const vault = scratch()
  try {
    assert.deepEqual(await importer.readImportIndex(vault), { version: 1, pages: {} })
    const target = path.join(vault, '.fanotes', 'onenote')
    fs.mkdirSync(target, { recursive: true })
    fs.writeFileSync(path.join(target, 'imports.json'), '{broken')
    assert.deepEqual(await importer.readImportIndex(vault), { version: 1, pages: {} }, 'a corrupt file starts empty')
    fs.rmSync(path.join(target, 'imports.json'))
    fs.mkdirSync(path.join(target, 'imports.json'))
    await assert.rejects(importer.readImportIndex(vault))
  } finally {
    cleanup(vault)
  }
})

test('the page tree ignores navigation files above the HTML size limit', async () => {
  const root = scratch()
  try {
    const nav = '<nav><a class="l1" href="a.html" title="A">A</a><a class="l2" href="b.html" title="B">B</a></nav>'
    const small = path.join(root, 'small.html')
    const big = path.join(root, 'big.html')
    fs.writeFileSync(small, nav)
    fs.writeFileSync(big, '<nav><a class="l1" href="c.html" title="C">C</a></nav>')
    fs.truncateSync(big, 129 * 1024 * 1024)
    const parents = await importer.buildPageParentMap([
      { path: small, size: fs.statSync(small).size },
      { path: big, size: fs.statSync(big).size },
    ], root)
    assert.deepEqual([...parents.get(path.join(root, 'b.html'))], ['A'])
    assert.equal(parents.has(path.join(root, 'c.html')), false)
  } finally {
    cleanup(root)
  }
})

// writeNoteFiles must never delete a file it did not create itself, whatever error the create hits.
const fsp = require('node:fs/promises')
const failingOpen = (code, matcher) => {
  const original = fsp.open
  fsp.open = async (target, ...rest) => {
    if (matcher(String(target))) throw Object.assign(new Error(`${code} injected`), { code })
    return original.call(fsp, target, ...rest)
  }
  return () => { fsp.open = original }
}

for (const code of ['EACCES', 'ENOSPC', 'EIO']) {
  test(`a ${code} while creating the .famd keeps the user's same-named .md`, async () => {
    const dir = scratch()
    const restore = failingOpen(code, (target) => target.endsWith('.famd'))
    try {
      fs.writeFileSync(path.join(dir, 'Page.md'), 'my own note')
      await assert.rejects(importer.writeNoteFiles(dir, 'Page', '# imported', '{"ink":1}', null), { code })
      assert.equal(fs.readFileSync(path.join(dir, 'Page.md'), 'utf8'), 'my own note')
      assert.deepEqual(fs.readdirSync(dir).sort(), ['Page.md'])
    } finally {
      restore()
      cleanup(dir)
    }
  })
}

test('an error while creating the .md keeps the user files and removes only the .famd this call created', async () => {
  const dir = scratch()
  const restore = failingOpen('ENOSPC', (target) => target.endsWith('.md'))
  try {
    fs.writeFileSync(path.join(dir, 'Page.md'), 'my own note')
    await assert.rejects(importer.writeNoteFiles(dir, 'Page', '# imported', '{"ink":1}', null), { code: 'ENOSPC' })
    assert.equal(fs.readFileSync(path.join(dir, 'Page.md'), 'utf8'), 'my own note')
    assert.deepEqual(fs.readdirSync(dir).sort(), ['Page.md'])
  } finally {
    restore()
    cleanup(dir)
  }
})

test('a failed write after both files were created removes exactly those two files', async () => {
  const dir = scratch()
  try {
    fs.writeFileSync(path.join(dir, 'Other.md'), 'keep')
    fs.writeFileSync(path.join(dir, 'Page.md'), 'my own note')
    const original = fsp.utimes
    fsp.utimes = async () => { throw new Error('ignored') }
    const handleProto = Object.getPrototypeOf(await fsp.open(path.join(dir, 'Other.md'), 'r'))
    const writeFile = handleProto.writeFile
    handleProto.writeFile = async function failing(data) {
      if (String(data) === '# imported') throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      return writeFile.call(this, data)
    }
    try {
      await assert.rejects(importer.writeNoteFiles(dir, 'Page 2', '# imported', '{"ink":1}', null), { code: 'ENOSPC' })
    } finally {
      handleProto.writeFile = writeFile
      fsp.utimes = original
    }
    assert.deepEqual(fs.readdirSync(dir).sort(), ['Other.md', 'Page.md'])
    assert.equal(fs.readFileSync(path.join(dir, 'Page.md'), 'utf8'), 'my own note')
  } finally {
    cleanup(dir)
  }
})
