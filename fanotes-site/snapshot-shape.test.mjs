// An upload the server cannot read back must be refused. The reader (readSnapshotFile) rejects a stored snapshot whose
// lists or week maps are not the known shape, so one stored upload like that left the account with a 500 on every
// later PUT and GET /snapshot until the school link was removed.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { randomBytes } from 'node:crypto'
import test from 'node:test'

process.env.FANOTES_SYNC_DIR = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'snapshot-shape-sync-'))
const { createSchulnetzRuntime } = await import('./schulnetz-api.mjs')

const linkBody = {
  mode: 'web', baseUrl: 'https://www.schulnetz-ag.ch/aksa', deviceId: '0123456789abcdef01234567',
  ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic-cookie-value' },
}
const valid = {
  fetchedAt: '2026-11-10T08:00:00.000Z', gradesReadComplete: true,
  grades: [{ id: 'g1', course: 'Mathematik', courseId: 'M-2a', title: 'Algebra', date: '2026-10-01', mark: 5, weight: 1 }],
  events: [], exams: [], absences: [], homework: [], messages: [], vacations: [], konto: [], startMessages: [],
}

test('a malformed snapshot upload is refused and never makes the account unreadable', async () => {
  const root = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'snapshot-shape-'))
  const runtime = createSchulnetzRuntime({ root, key: randomBytes(32), autostart: false, log: () => {}, fetch: async () => { throw new Error('offline') }, fcmSend: async () => ({ status: 200 }) })
  const quiet = console.error
  console.error = () => {}
  try {
    const guest = await runtime.createGuest('198.51.100.1')
    const call = async (method, path, body) => {
      const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
      request.method = method
      request.headers = { 'x-kanti-guest': guest.accountId, authorization: `Bearer ${guest.token}` }
      request.socket = { remoteAddress: '198.51.100.2' }
      let status = 0
      const response = { writeHead(code) { status = code }, end() {} }
      await runtime.handle(request, response, new URL(`http://127.0.0.1/api/v1/schulnetz${path}`))
      return status
    }
    assert.equal(await call('PUT', '/link', linkBody), 200)
    const malformed = [
      { messages: [1] }, { messages: 'x' }, { homework: [null] }, { absences: 'x' }, { events: [{}] }, { events: [null] },
      { weekFetched: 'x' }, { weekRead: [1] }, { fetchedAt: 'not a time' }, { grades: [null] }, { konto: [null] },
    ]
    for (const body of malformed) {
      const status = await call('PUT', '/snapshot', { ...valid, ...body })
      assert.equal(status, 400, `${JSON.stringify(body)} was answered ${status}`)
      assert.equal(await call('PUT', '/snapshot', valid), 200, `after ${JSON.stringify(body)} the account cannot upload`)
      assert.equal(await call('GET', '/snapshot'), 200, `after ${JSON.stringify(body)} the account cannot read`)
    }
  } finally {
    console.error = quiet
    await rm(root, { recursive: true, force: true })
  }
})
