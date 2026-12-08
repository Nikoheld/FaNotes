// An upload that cannot be written (the target name exists, the disk is full) ends in an error for that request, not
// in an uncaught stream error that ends the site process. Temp directories and synthetic data only.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'backup-upload-'))
process.env.FANOTES_BACKUP_DIR = join(scratch, 'backups')
const { streamRequestToFile } = await import('./backup-service.mjs')
test.after(() => rmSync(scratch, { recursive: true, force: true }))

const requestOf = (payload, declared = payload.length) => Object.assign(Readable.from([payload]), { headers: { 'content-length': String(declared) } })

test('a clean upload is stored and hashed', async () => {
  const payload = Buffer.from('hello backup')
  const target = join(scratch, 'ok.upload')
  const result = await streamRequestToFile(requestOf(payload), target, 1024)
  assert.deepEqual(result, { bytes: payload.length, digest: createHash('sha256').update(payload).digest('hex') })
  assert.deepEqual(readFileSync(target), payload)
})

test('an existing target name is an error of the request and the file is not touched', async () => {
  const target = join(scratch, 'taken.upload')
  writeFileSync(target, 'keep')
  await assert.rejects(streamRequestToFile(requestOf(Buffer.from('x')), target, 1024), (error) => error.code === 'EEXIST')
  assert.equal(readFileSync(target, 'utf8'), 'keep')
})

test('too large and incomplete uploads leave no file behind', async () => {
  const big = join(scratch, 'big.upload')
  await assert.rejects(streamRequestToFile(requestOf(Buffer.alloc(100), 100), big, 50), (error) => error.status === 413)
  const short = join(scratch, 'short.upload')
  await assert.rejects(streamRequestToFile(requestOf(Buffer.alloc(10), 20), short, 1024), (error) => error.status === 400)
  assert.deepEqual(readdirSync(scratch).filter((name) => name.endsWith('.upload')).sort(), ['ok.upload', 'taken.upload'])
})
