// The per-address limits of the Kanti+ APIs (guest creation, code walking) key a client the way every other API does
// (rate-limit.mjs): an IPv6 client is its /64, and a forwarded address counts only from the proxy on this machine.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import test from 'node:test'

const syncDir = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'kanti-address-sync-'))
process.env.FANOTES_SYNC_DIR = syncDir

const { createSchulnetzRuntime } = await import('./schulnetz-api.mjs')
const { createKantiWebApi, createKantiWebAppRoutes, createKantiWebStore } = await import('./kanti-web-api.mjs')

const WEB = 'schulnetz.fasrv.ch'
const ORIGIN = `https://${WEB}`

const start = async () => {
  const root = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'kanti-address-'))
  const now = () => new Date('2026-11-10T12:00:00.000Z')
  const store = createKantiWebStore({ root, now })
  const schulnetz = createSchulnetzRuntime({
    root, key: randomBytes(32), autostart: false, now, log: () => {},
    fetch: async () => { throw new Error('no network in tests') },
    fcmSend: async () => ({ status: 200 }),
    web: createKantiWebAppRoutes(store, { now }),
  })
  const web = createKantiWebApi({ store, access: schulnetz.webAccess, now, hosts: [WEB], log: () => {} })
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    if (await schulnetz.handle(request, response, url)) return
    if (await web.handle(request, response, url)) return
    response.writeHead(404).end('{}')
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: async () => { await new Promise((done) => server.close(done)); await rm(root, { recursive: true, force: true }); await rm(syncDir, { recursive: true, force: true }) },
  }
}

// The nginx in front sets both headers to the client address (deploy/schulnetz-fasrv.conf). One person on IPv6
// owns a whole /64 and can show a new address on every request.
const v6 = (n) => `2001:db8:1:2:${n.toString(16)}::${(n * 7 + 1).toString(16)}`

test('guest identities are limited per /64, not per IPv6 address', async () => {
  const env = await start()
  try {
    let refused = 0
    for (let n = 1; n <= 45; n += 1) {
      const response = await fetch(`${env.base}/api/v1/schulnetz/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': v6(n), 'X-Real-IP': v6(n) },
        body: '{}',
      })
      if (response.status === 429) refused += 1
    }
    assert.ok(refused > 0, 'one /64 made 45 guest identities in a minute with no refusal')
  } finally { await env.close() }
})

test('wrong pairing codes are limited per /64 in the browser API', async () => {
  const env = await start()
  try {
    let refused = 0
    for (let n = 1; n <= 45; n += 1) {
      const response = await fetch(`${env.base}/api/v1/kanti-web/pair/claim`, {
        method: 'POST',
        headers: { 'X-Forwarded-Host': WEB, Origin: ORIGIN, 'Content-Type': 'application/json', 'X-Real-IP': v6(n) },
        body: JSON.stringify({ code: `ABCD-${String(1000 + n).slice(0, 4).replace(/[ILOU]/gu, '2')}` }),
      })
      if (response.status === 429) refused += 1
    }
    assert.ok(refused > 0, 'one /64 tried 45 wrong codes with no refusal')
  } finally { await env.close() }
})

test('a forwarded address from a peer that is not this machine is ignored', async () => {
  const root = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'kanti-address-peer-'))
  const schulnetz = createSchulnetzRuntime({ root, key: randomBytes(32), autostart: false, log: () => {}, fetch: async () => { throw new Error('offline') } })
  try {
    let refused = 0
    for (let n = 1; n <= 45; n += 1) {
      const headers = { 'x-forwarded-for': `198.51.100.${n}` }
      const request = { method: 'POST', headers, socket: { remoteAddress: '203.0.113.9' }, async *[Symbol.asyncIterator]() {} }
      let status = 0
      const response = { writeHead(code) { status = code }, end() {} }
      await schulnetz.handle(request, response, new URL('http://127.0.0.1/api/v1/schulnetz/guest'))
      if (status === 429) refused += 1
    }
    assert.ok(refused > 0, 'a direct client chose its own limit key with X-Forwarded-For')
  } finally { await rm(root, { recursive: true, force: true }) }
})
