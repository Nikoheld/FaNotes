const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const trashUndo = require('./trash-undo.cjs')

function note(context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-undo-'))
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const vault = path.join(directory, 'vault')
  fs.mkdirSync(vault)
  const at = (name) => path.join(vault, name)
  fs.writeFileSync(at('N.md'), 'text')
  fs.writeFileSync(at('N.famd'), 'ink')
  const items = ['N.md', 'N.famd'].map((name) => ({ relativePath: name, absolutePath: at(name) }))
  return { base: path.join(directory, 'undo'), at, items, locate: async (name) => at(name) }
}

test('undo puts the note back beside a handwriting file the trash refused to take', async (context) => {
  const { base, at, items, locate } = note(context)
  const token = await trashUndo.snapshot(base, items)
  fs.rmSync(at('N.md'))
  assert.deepEqual(await trashUndo.restore(base, token, locate), ['N.md'])
  assert.equal(fs.readFileSync(at('N.md'), 'utf8'), 'text')
  assert.equal(fs.readFileSync(at('N.famd'), 'utf8'), 'ink')
})

test('undo never joins the old note to another handwriting file, and never replaces a note', async (context) => {
  const { base, at, items, locate } = note(context)
  const token = await trashUndo.snapshot(base, items)
  fs.rmSync(at('N.md'))
  fs.writeFileSync(at('N.famd'), 'new ink')
  await assert.rejects(trashUndo.restore(base, token, locate))
  assert.equal(fs.existsSync(at('N.md')), false)
  fs.writeFileSync(at('N.famd'), 'ink')
  fs.writeFileSync(at('N.md'), 'text')
  await assert.rejects(trashUndo.restore(base, token, locate))
})
