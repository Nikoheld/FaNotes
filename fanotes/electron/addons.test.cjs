'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { createAddonStore } = require('./addons.cjs')

test('a damaged add-on list is moved aside before the next save replaces it', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-addons-'))
  fs.writeFileSync(path.join(root, 'addons.json'), '[{"id":"alpha","name":"A"},')
  const store = createAddonStore(root)
  assert.deepEqual(await store.list(), [])
  await store.save({ id: 'beta' })
  const copies = fs.readdirSync(root).filter((name) => name.startsWith('addons.json.corrupt-'))
  assert.equal(copies.length, 1)
  assert.match(fs.readFileSync(path.join(root, copies[0]), 'utf8'), /alpha/u)
  assert.deepEqual((await store.list()).map((item) => item.id), ['beta'])
  fs.rmSync(root, { recursive: true, force: true })
})
