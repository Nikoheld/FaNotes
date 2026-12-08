// A Schulnetz maintenance page must not sign the account out. Synthetic server only.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { createSchulnetzRuntime } from './schulnetz-api.mjs'

test('a maintenance page during a web poll keeps the sign-in and sends no sign-in-again push', async () => {
  const root = await mkdtemp(join(tmpdir(), 'schulnetz-maint-'))
  let down = false
  const sent = []
  const page = '<html><body><a href="index.php?pageid=21311&amp;id=abc123&amp;transid=a1b2c3">Noten</a></body></html>'
  const fetch = async (url, options = {}) => {
    const target = String(url)
    const response = (status, body, { location = '', cookies = [] } = {}) => ({ status, headers: { get: (name) => (name.toLowerCase() === 'location' ? location : null) }, setCookies: cookies, text: async () => body })
    if (down) return response(200, '<html><body>Wartungsarbeiten, bitte später wieder versuchen.</body></html>')
    const cookie = options.headers?.Cookie || ''
    if (target.endsWith('/index.php?pageid=1') && !cookie.includes('PHPSESSID=server-session')) return response(302, '', { location: 'https://www.schulnetz-ag.ch/aksa/?code=abc' })
    if (target.includes('/aksa/?code=')) return response(200, page, { cookies: ['PHPSESSID=server-session; Path=/; HttpOnly'] })
    if (target.includes('scheduler_processor')) return response(200, '<data></data>')
    return response(200, page)
  }
  const runtime = createSchulnetzRuntime({ root, key: randomBytes(32), autostart: false, spacingMs: 0, fetch, fcmSend: async (message) => { sent.push(message.message.data.event); return { status: 200 } } })
  try {
    const guest = await runtime.createGuest('203.0.113.71')
    await runtime.linkAccount(guest.accountId, { mode: 'web', baseUrl: 'https://www.schulnetz-ag.ch/aksa', deviceId: '0123456789abcdef01234567', userAgent: 'KantiTest', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic' } })
    await runtime.pollAccount(guest.accountId)
    down = true
    await runtime.pollAccount(guest.accountId)
    const link = JSON.parse(await readFile(join(root, 'accounts', guest.accountId, 'link.json'), 'utf8'))
    assert.notEqual(link.needsReauth, true)
    assert.equal(sent.includes('reauth'), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a poller lock that names this very process (pid reused after a reboot) is stale', async () => {
  const root = await mkdtemp(join(tmpdir(), 'schulnetz-lock-'))
  const runtime = createSchulnetzRuntime({ root, key: randomBytes(32), autostart: false, fetch: async () => { throw new Error('school') } })
  try {
    await writeFile(join(root, 'poller.lock'), String(process.pid), { mode: 0o600 })
    assert.equal(await runtime.claimPoller(), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a poller lock naming another live process is stale only when that process started after the lock', async () => {
  const root = await mkdtemp(join(tmpdir(), 'schulnetz-lock-'))
  const runtime = createSchulnetzRuntime({ root, key: randomBytes(32), autostart: false, fetch: async () => { throw new Error('school') } })
  const lock = join(root, 'poller.lock')
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
  try {
    await new Promise((done) => setTimeout(done, 200))
    // The lock was written by a holder that is still running (lock newer than the process): no second poller.
    await writeFile(lock, String(other.pid), { mode: 0o600 })
    await utimes(lock, new Date(Date.now() + 5000), new Date(Date.now() + 5000))
    assert.equal(await runtime.claimPoller(), false)
    assert.equal(await readFile(lock, 'utf8'), String(other.pid))
    // The lock is older than that process (written before a reboot): the pid was reused, so the lock is stale.
    await utimes(lock, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000))
    assert.equal(await runtime.claimPoller(), true)
    assert.equal(await readFile(lock, 'utf8'), String(process.pid))
    // Once taken, a second claim in the same runtime must not also succeed.
    assert.equal(await runtime.claimPoller(), false)
  } finally {
    other.kill()
    await rm(root, { recursive: true, force: true })
  }
})

test('idle accounts leave the per-account queue and a user agent with control characters is cleaned', async () => {
  const root = await mkdtemp(join(tmpdir(), 'schulnetz-queue-'))
  const runtime = createSchulnetzRuntime({ root, key: randomBytes(32), autostart: false, fetch: async () => { throw new Error('school') } })
  try {
    for (let index = 0; index < 5; index += 1) {
      const guest = await runtime.createGuest(`203.0.113.${80 + index}`)
      await runtime.linkAccount(guest.accountId, { mode: 'web', baseUrl: 'https://www.schulnetz-ag.ch/aksa', deviceId: '0123456789abcdef01234567', userAgent: 'Kanti\r\nX-Evil: 1', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic' } })
      const link = JSON.parse(await readFile(join(root, 'accounts', guest.accountId, 'link.json'), 'utf8'))
      assert.equal(link.userAgent, 'KantiX-Evil: 1')
    }
    await new Promise((done) => setImmediate(done))
    assert.equal(runtime.queuedAccounts(), 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
