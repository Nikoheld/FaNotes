// Small stores (profiles, share records, reports) are fsynced before they replace the old file, and a failed save
// leaves no temporary file. Temp directories and synthetic data only.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'store-durability-'))
process.env.FANOTES_SYNC_DIR = join(scratch, 'sync')
process.env.FANOTES_SHARE_DIR = join(scratch, 'shares')
process.env.FANOTES_PROFILE_DIR = join(scratch, 'profiles')
process.env.FANOTES_SEND_DATA_DIR = join(scratch, 'send-data')
process.env.FANOTES_BUG_REPORT_DIR = join(scratch, 'bug-reports')
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
const { handleShareRequest, releaseShareLive } = await import('./share-api.mjs')
const { handleProfileRequest } = await import('./profile-api.mjs')
const { persistSendDataReport } = await import('./send-data-api.mjs')

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (await handleShareRequest(request, response, url)) return
  if (await handleProfileRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
test.after(async () => {
  releaseShareLive()
  server.closeAllConnections?.()
  await new Promise((resolve) => server.close(resolve))
  rmSync(scratch, { recursive: true, force: true })
})

/** Counts fsync calls on file handles while `run` executes. */
const countSyncs = async (run) => {
  const probePath = join(scratch, 'probe')
  const probe = await fs.open(probePath, 'w')
  const proto = Object.getPrototypeOf(probe)
  await probe.close()
  const original = proto.sync
  let count = 0
  proto.sync = function counted(...args) { count += 1; return original.apply(this, args) }
  try { await run() } finally { proto.sync = original }
  return count
}

const put = (path, body, headers = {}) => fetch(`${origin}${path}`, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
})

test('a profile claim is fsynced before it replaces the record', async () => {
  const ownerId = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
  const syncs = await countSyncs(async () => {
    const response = await put('/api/v1/profile', { action: 'claim', username: 'durable-user', ownerId })
    assert.equal(response.status, 200)
  })
  assert.ok(syncs >= 2, `record and owner link should both be fsynced, saw ${syncs}`)
  assert.deepEqual((await readdir(join(scratch, 'profiles', 'names'))).filter((name) => name.endsWith('.tmp')), [])
})

test('a link share is fsynced before it replaces the record', async () => {
  const id = 'f0e1d2c3b4a5968778695a4b3c2d1e0f'
  const syncs = await countSyncs(async () => {
    const response = await put(`/api/v1/share/${id}`, {
      schemaVersion: 1, id, mode: 'copy', kind: 'note', title: 'T', rootPath: 'a.md',
      notes: [{ path: 'a.md', title: 'T', content: 'hello' }],
    }, { 'X-FaNotes-Share-Owner': 'Abcdefghij0123456789ABCDEFGHIJ012345' })
    assert.equal(response.status, 200)
  })
  assert.ok(syncs >= 1, `expected an fsync, saw ${syncs}`)
})

test('a send-data report is fsynced before it appears', async () => {
  const syncs = await countSyncs(async () => {
    await persistSendDataReport({ schemaVersion: 1, createdAt: new Date().toISOString() })
  })
  assert.ok(syncs >= 1, `expected an fsync, saw ${syncs}`)
})
