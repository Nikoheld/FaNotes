'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { relocatePath } = require('./relocate-path.cjs')

const exdev = () => Object.assign(new Error('cross-device'), { code: 'EXDEV' })
const scratch = () => fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-relocate-'))

test('a plain rename moves the entry', async () => {
  const dir = scratch()
  try {
    fs.writeFileSync(path.join(dir, 'a.md'), 'x')
    await relocatePath(path.join(dir, 'a.md'), path.join(dir, 'b.md'))
    assert.equal(fs.readFileSync(path.join(dir, 'b.md'), 'utf8'), 'x')
    assert.equal(fs.existsSync(path.join(dir, 'a.md')), false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('other rename errors are passed on and leave the source alone', async () => {
  const dir = scratch()
  try {
    fs.writeFileSync(path.join(dir, 'a.md'), 'x')
    await assert.rejects(relocatePath(path.join(dir, 'a.md'), path.join(dir, 'b.md'), { rename: async () => { throw Object.assign(new Error('no'), { code: 'EACCES' }) } }), { code: 'EACCES' })
    assert.equal(fs.existsSync(path.join(dir, 'a.md')), true)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('across devices the copy keeps the modification times of files and folders', async () => {
  const dir = scratch()
  try {
    const source = path.join(dir, 'folder')
    fs.mkdirSync(path.join(source, 'sub'), { recursive: true })
    fs.writeFileSync(path.join(source, 'sub', 'note.md'), 'hello')
    const old = new Date('2024-03-05T10:00:00Z')
    fs.utimesSync(path.join(source, 'sub', 'note.md'), old, old)
    const destination = path.join(dir, 'moved')
    await relocatePath(source, destination, { rename: async () => { throw exdev() } })
    assert.equal(fs.readFileSync(path.join(destination, 'sub', 'note.md'), 'utf8'), 'hello')
    assert.equal(fs.statSync(path.join(destination, 'sub', 'note.md')).mtimeMs, old.getTime())
    assert.equal(fs.existsSync(source), false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('across devices an existing destination is not overwritten and the source stays', async () => {
  const dir = scratch()
  try {
    fs.writeFileSync(path.join(dir, 'a.md'), 'new')
    fs.writeFileSync(path.join(dir, 'b.md'), 'old')
    await assert.rejects(relocatePath(path.join(dir, 'a.md'), path.join(dir, 'b.md'), { rename: async () => { throw exdev() } }))
    assert.equal(fs.readFileSync(path.join(dir, 'b.md'), 'utf8'), 'old')
    assert.equal(fs.readFileSync(path.join(dir, 'a.md'), 'utf8'), 'new')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
