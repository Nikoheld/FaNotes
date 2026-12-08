// A new homework channel is refused while the disk is inside its reserve; an existing channel can still be updated.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'homework-disk-'))
process.env.FANOTES_HOMEWORK_DIR = join(scratch, 'homework')
process.env.FANOTES_MIN_FREE_BYTES = '0'
const { handleHomeworkRequest } = await import('./homework-api.mjs')
const { resetDiskGuardForTests } = await import('./disk-guard.mjs')

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (!(await handleHomeworkRequest(request, response, url))) { response.writeHead(404); response.end() }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
test.after(async () => {
  server.closeAllConnections?.()
  await new Promise((resolve) => server.close(resolve))
  rmSync(scratch, { recursive: true, force: true })
})

const put = (channel, secret) => fetch(`http://127.0.0.1:${server.address().port}/api/v1/homework/${channel}`, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
  body: JSON.stringify({ enabled: true, secret, tasks: [] }),
})

test('a new channel needs disk room, an existing one keeps working', async () => {
  const secret = 'a-long-enough-secret'
  const first = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
  assert.equal((await put(first, secret)).status, 200)
  process.env.FANOTES_MIN_FREE_BYTES = String(Number.MAX_SAFE_INTEGER)
  resetDiskGuardForTests()
  try {
    assert.equal((await put('b1b2c3d4e5f60718293a4b5c6d7e8f90', secret)).status, 507)
    assert.equal((await put(first, secret)).status, 200)
  } finally {
    process.env.FANOTES_MIN_FREE_BYTES = '0'
    resetDiskGuardForTests()
  }
})
