// QA round 2026-12-02 (server, batch "rest"): the real server process. E-4 starts without its backup prerequisites,
// E-10 hides operator details from public callers, E-3 exits on SIGTERM. Temp directories only; no network use.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('.', import.meta.url))
const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'qa-rest-process-'))
const PORT = 18_600 + Math.floor(Math.random() * 300)
const ORIGIN = `http://127.0.0.1:${PORT}`
const dir = (name) => join(scratch, name)

const child = spawn(process.execPath, [join(ROOT, 'server.mjs')], {
  cwd: ROOT,
  env: {
    ...process.env,
    FANOTES_HOST: '127.0.0.1',
    FANOTES_PORT: String(PORT),
    FANOTES_PUBLIC_ORIGIN: ORIGIN,
    FANOTES_BACKUP_DIR: dir('backups'),
    // The enrollment token file does not exist: the backup feature must switch off, the site must start.
    FANOTES_BACKUP_ENROLLMENT_TOKEN_PATH: dir('missing-token'),
    FANOTES_ANALYTICS_DIR: dir('analytics'),
    FANOTES_SYNC_DIR: dir('sync'),
    FANOTES_SYNC_BACKUP_DIR: dir('sync-backups'),
    FANOTES_SHARE_DIR: dir('shares'),
    FANOTES_PROFILE_DIR: dir('profiles'),
    FANOTES_HOMEWORK_DIR: dir('homework'),
    FANOTES_BUG_REPORT_DIR: dir('bug'),
    FANOTES_SEND_DATA_DIR: dir('send'),
    FANOTES_DIAGNOSTICS_DIR: dir('diag'),
    FANOTES_REQUESTS_DIR: dir('requests'),
    FANOTES_SCHULNETZ_DIR: dir('schulnetz'),
    FANOTES_RELEASE_DIR: dir('releases'),
    FANOTES_RELEASE_STATE_DIR: dir('release-state'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })
const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
test.after(() => {
  if (child.exitCode === null) child.kill('SIGKILL')
  rmSync(scratch, { recursive: true, force: true })
})

const waitForServer = async () => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`The test server ended:\n${output}`)
    try { if ((await fetch(`${ORIGIN}/api/health`)).ok) return } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`The test server did not become ready:\n${output}`)
}

test('E-4: the site starts without the backup enrollment token; only /api/v1/backups is off', async () => {
  await waitForServer()
  assert.match(output, /Backup service disabled/u)
  assert.equal((await fetch(`${ORIGIN}/privacy`)).status, 200)
  assert.equal((await fetch(`${ORIGIN}/delete-account`)).status, 200)
  assert.equal((await fetch(`${ORIGIN}/api/v1/backups/status`)).status, 503)
  assert.equal((await fetch(`${ORIGIN}/api/v1/sync/prelogin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'nobody' }) })).status, 200)
})

test('E-10: /api/health shows status and version publicly, details only on the loopback port', async () => {
  const local = await (await fetch(`${ORIGIN}/api/health`)).json()
  assert.equal(local.status, 'ok')
  assert.ok('backup' in local, 'the operator who asks the loopback port directly sees the backup status')
  const viaProxy = await (await fetch(`${ORIGIN}/api/health`, { headers: { 'X-Real-IP': '203.0.113.5', 'X-Forwarded-For': '203.0.113.5' } })).json()
  assert.equal(viaProxy.status, 'ok')
  assert.ok('version' in viaProxy)
  assert.ok(!('backup' in viaProxy) && !('schulnetz' in viaProxy), JSON.stringify(viaProxy))
})

test('E-3: SIGTERM ends the process within a few seconds even with an open connection', async () => {
  // A keep-alive connection that stays open and idle.
  const open = await fetch(`${ORIGIN}/api/health`, { headers: { Connection: 'keep-alive' } })
  await open.text()
  const started = Date.now()
  child.kill('SIGTERM')
  const result = await exited
  assert.equal(result.code, 0, `${result.signal ?? ''} ${output.slice(-500)}`)
  assert.ok(Date.now() - started < 8_000)
})
