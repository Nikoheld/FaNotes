'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { writeFileAtomic, writeFileAtomicSync } = require('./atomic-file.cjs')

test('atomic small-file writes replace the file and leave no temporary files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-atomic-'))
  const target = path.join(dir, 'state.json')
  fs.writeFileSync(target, 'old')
  writeFileAtomicSync(target, 'new-sync')
  assert.equal(fs.readFileSync(target, 'utf8'), 'new-sync')
  await writeFileAtomic(target, 'new-async')
  assert.equal(fs.readFileSync(target, 'utf8'), 'new-async')
  assert.deepEqual(fs.readdirSync(dir), ['state.json'])
  // A target that cannot be replaced (a directory) keeps its content and leaves no temporary file behind.
  const blocked = path.join(dir, 'dir.json')
  fs.mkdirSync(blocked)
  fs.writeFileSync(path.join(blocked, 'keep'), 'x')
  assert.throws(() => writeFileAtomicSync(blocked, 'data'))
  await assert.rejects(writeFileAtomic(blocked, 'data'))
  assert.deepEqual(fs.readdirSync(dir).sort(), ['dir.json', 'state.json'])
  fs.rmSync(dir, { recursive: true, force: true })
})
