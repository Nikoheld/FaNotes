const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { guardRoot, makeFolders } = require('./folder-guard.cjs')
const { recordNoteHistorySnapshot } = require('./note-history.cjs')

const place = (context) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-guard-'))
  context.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const root = path.join(base, 'Tresor')
  fs.mkdirSync(root)
  fs.writeFileSync(path.join(root, 'Notiz.md'), 'x')
  return { base, root }
}

test('folders are made below a vault that is there, and anywhere outside of one', async (context) => {
  const { base, root } = place(context)
  guardRoot(root)
  await makeFolders(path.join(root, 'a/b'))
  await makeFolders(path.join(root, 'a/b/c'), { mode: 0o700 })
  await makeFolders(root)
  await makeFolders(path.join(base, 'Tresor 2/x/y'))
  for (const made of ['Tresor/a/b/c', 'Tresor 2/x/y']) assert.ok(fs.statSync(path.join(base, made)).isDirectory(), made)
})

// A history entry made an almost empty vault at the old place. The rescue copy of the unsaved text was then written into
// that one, and FaNotes closed without a question.
test('a vault that is away is not made again, not by a history entry either', async (context) => {
  const { base, root } = place(context)
  guardRoot(root)
  fs.renameSync(root, `${root}-weg`)
  await assert.rejects(makeFolders(path.join(root, 'a')), { code: 'ENOENT' })
  await assert.rejects(makeFolders(root), { code: 'ENOENT' })
  await assert.rejects(recordNoteHistorySnapshot(root, 'Notiz.md', 'Text'), { code: 'ENOENT' })
  assert.deepEqual(fs.readdirSync(base), ['Tresor-weg'])
})
