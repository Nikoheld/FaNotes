'use strict'

// external-md.cjs: a file first opened through a link that is gone later stays readable under its real path.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createRegistry } = require('./external-md.cjs')

test('opening the same file again through another path refreshes the stored path, keeps id and name', () => {
  const registry = createRegistry()
  const real = path.resolve('/srv/notes/real.md')
  const alias = path.resolve('/home/u/link-gone.md')
  const first = registry.add(alias, real)
  const second = registry.add(real, real)
  assert.equal(second.id, first.id)
  assert.equal(second.path, real)
  assert.equal(second.name, 'link-gone.md')
})
