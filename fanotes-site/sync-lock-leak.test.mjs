// The per-account lock map must not keep an entry for every account that ever synced. Temp directories only.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'sync-lock-'))
process.env.FANOTES_SYNC_DIR = join(scratch, 'sync')
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
const { handleSyncRequest, accountLockCountForTests } = await import('./sync-api.mjs')
const server = createServer(async (request, response) => {
  if (!(await handleSyncRequest(request, response, new URL(request.url, 'http://127.0.0.1')))) { response.writeHead(404); response.end() }
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
test.after(async () => { server.closeAllConnections?.(); await new Promise((resolve) => server.close(resolve)); rmSync(scratch, { recursive: true, force: true }) })

const b64 = (size) => randomBytes(size).toString('base64')
const post = async (path, body) => {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/sync${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: response.status, body: await response.json().catch(() => null) }
}

test('after logins the lock map is empty again', async () => {
  const authKey = b64(32)
  const registered = await post('/register', {
    username: 'lockuser', authKey, device: { name: 'T', platform: 'linux' }, credential: 'device-key',
    kdf: { algorithm: 'pbkdf2-sha256', iterations: 300_000, salt: b64(16) },
    vaultKeyWrap: { iv: b64(12), data: b64(48) }, publicKey: b64(65), userKeyWrap: { iv: b64(12), data: b64(48) },
  })
  assert.equal(registered.status, 201, JSON.stringify(registered.body))
  for (let index = 0; index < 3; index += 1) assert.equal((await post('/login', { username: 'lockuser', authKey, device: { name: `D${index}`, platform: 'linux' } })).status, 200)
  assert.equal(accountLockCountForTests(), 0)
})
