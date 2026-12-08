'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { writeJsonAtomic } = require('./atomic-json.cjs')

const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-atomic-json-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** The pattern the handwriting worker used before: one fixed temporary name per target. */
async function fixedTemporaryWrite(file, data) {
  const handle = await fsp.open(`${file}.tmp`, 'w', 0o600)
  try { await handle.writeFile(JSON.stringify(data)); await handle.sync() } finally { await handle.close() }
  await fsp.rename(`${file}.tmp`, file)
}

test('overlapping writes of one file all succeed and leave valid JSON and no temporary file', async (t) => {
  const dir = tempDir(t)
  const file = path.join(dir, 'cache', 'settings.json')
  const writes = Array.from({ length: 24 }, (_, index) => writeJsonAtomic(file, { enabled: index % 2 === 0, index }))
  await Promise.all(writes)
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.ok(Number.isInteger(stored.index))
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['settings.json'])
})

test('the old fixed-temporary-name pattern loses overlapping writes (documents the bug)', async (t) => {
  const dir = tempDir(t)
  const file = path.join(dir, 'settings.json')
  const results = await Promise.allSettled(Array.from({ length: 24 }, (_, index) => fixedTemporaryWrite(file, { index })))
  assert.ok(results.some((result) => result.status === 'rejected'))
})

test('a failed write removes its temporary file and keeps the previous content', async (t) => {
  const dir = tempDir(t)
  const file = path.join(dir, 'data.json')
  await writeJsonAtomic(file, { ok: true })
  const circular = {}
  circular.self = circular
  await assert.rejects(() => writeJsonAtomic(file, circular))
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ok: true })
  assert.deepEqual(fs.readdirSync(dir), ['data.json'])
})
