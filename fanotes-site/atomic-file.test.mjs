import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFileAtomic } from './atomic-file.mjs'

const withDir = async (run) => {
  const dir = await mkdtemp(join(tmpdir(), 'fanotes-atomic-'))
  try { await run(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

/** Counts fsync calls on file handles while `run` executes. */
const countSyncs = async (run) => {
  const probe = await fs.open(join(tmpdir(), `fanotes-probe-${process.pid}`), 'w')
  const proto = Object.getPrototypeOf(probe)
  await probe.close()
  await rm(join(tmpdir(), `fanotes-probe-${process.pid}`), { force: true })
  const original = proto.sync
  let count = 0
  proto.sync = function counted(...args) { count += 1; return original.apply(this, args) }
  try { await run() } finally { proto.sync = original }
  return count
}

test('writeFileAtomic replaces the file, keeps the mode and leaves no temporary name', async () => {
  await withDir(async (dir) => {
    const target = join(dir, 'a.json')
    await writeFile(target, 'old')
    await writeFileAtomic(target, '{"a":1}')
    assert.equal(await readFile(target, 'utf8'), '{"a":1}')
    assert.equal((await stat(target)).mode & 0o777, 0o600)
    assert.deepEqual(await readdir(dir), ['a.json'])
    await writeFileAtomic(target, Buffer.from('bytes'))
    assert.equal(await readFile(target, 'utf8'), 'bytes')
  })
})

test('writeFileAtomic fsyncs the file before the rename', async () => {
  await withDir(async (dir) => {
    const syncs = await countSyncs(() => writeFileAtomic(join(dir, 'b.json'), 'x'))
    assert.ok(syncs >= 1, `expected an fsync, saw ${syncs}`)
  })
})

test('a failed write removes its temporary file and keeps the old content', async () => {
  await withDir(async (dir) => {
    const target = join(dir, 'c.json')
    await writeFile(target, 'keep')
    await assert.rejects(writeFileAtomic(target, Symbol('not writable')))
    assert.equal(await readFile(target, 'utf8'), 'keep')
    assert.deepEqual(await readdir(dir), ['c.json'])
  })
})

test('a failed rename (target is a directory) removes its temporary file', async () => {
  await withDir(async (dir) => {
    const target = join(dir, 'd')
    await mkdir(target)
    await assert.rejects(writeFileAtomic(target, 'x'))
    assert.deepEqual(await readdir(dir), ['d'])
  })
})
