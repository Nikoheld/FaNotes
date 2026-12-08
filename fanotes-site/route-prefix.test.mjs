// A handler answers its own routes only. `/api/v1/backups-x` and `/api/v1/remote-supportX` are not theirs (they used
// to match by bare prefix and answer 401/404 in the handler's voice, hiding the next handler and the real 404).
import assert from 'node:assert/strict'
import test from 'node:test'
import { handleBackupRequest } from './backup-service.mjs'
import { handleRemoteSupportRequest } from './remote-support-api.mjs'

const response = () => ({ writeHead() { this.touched = true }, end() { this.touched = true }, touched: false })
const call = (handler, path, method = 'GET') => {
  const res = response()
  return handler({ method, headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res, new URL(path, 'http://x')).then((handled) => ({ handled, touched: res.touched }))
}

test('backup handler ignores names that merely start like its prefix', async () => {
  assert.deepEqual(await call(handleBackupRequest, '/api/v1/backups-x'), { handled: false, touched: false })
  assert.deepEqual(await call(handleBackupRequest, '/api/v1/backupsX/status'), { handled: false, touched: false })
  assert.equal((await call(handleBackupRequest, '/api/v1/backups/status')).handled, true)
  assert.equal((await call(handleBackupRequest, '/api/v1/backups', 'DELETE')).handled, true)
})

test('remote-support handler ignores names that merely start like its prefix', async () => {
  assert.deepEqual(await call(handleRemoteSupportRequest, '/api/v1/remote-supportX'), { handled: false, touched: false })
  assert.equal((await call(handleRemoteSupportRequest, '/api/v1/remote-support/poll')).handled, true)
})
