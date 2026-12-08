// The remote-support relay holds only bounded state: result ids are the ids it issued, results and commands have
// a size cap per item, per session and in total, sessions are capped, and every route is rate limited.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import { handleRemoteSupportRequest, remoteSupportRelayUsage, resetRemoteSupportRelayForTests } from './remote-support-api.mjs'

let server
let origin = ''
before(async () => {
  server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (!(await handleRemoteSupportRequest(request, response, url))) { response.writeHead(404); response.end() }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${server.address().port}`
})
after(async () => { await new Promise((resolve) => server.close(resolve)) })

let counter = 1
const nextAddress = () => `203.0.113.${counter++ % 250}`
const call = async (method, path, { token, body, address = '192.0.2.1' } = {}) => {
  const response = await fetch(`${origin}/api/v1/remote-support${path}`, {
    method,
    headers: { 'X-Real-IP': address, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: response.status, body: await response.json().catch(() => null) }
}
const newToken = () => randomBytes(12).toString('hex')

test('a result is stored only under an id the relay issued, and huge ids are refused without being kept', async () => {
  resetRemoteSupportRelayForTests()
  const token = newToken()
  assert.equal((await call('PUT', '/session', { token, body: { token } })).status, 200)
  const huge = 'x'.repeat(900 * 1024)
  for (let index = 0; index < 5; index += 1) assert.equal((await call('POST', '/result', { token, body: { id: `${huge}${index}`, result: {} } })).status, 400)
  assert.equal((await call('POST', '/result', { token, body: { id: 'rs1', result: {} } })).status, 400, 'not issued yet')
  assert.equal(remoteSupportRelayUsage().bytes, 0)
  const queued = await call('POST', '/command', { token, body: { command: { kind: 'inspect' } } })
  assert.equal(queued.status, 202)
  const polled = await call('GET', '/poll', { token })
  assert.equal(polled.body.commands[0].id, queued.body.id)
  assert.equal(polled.body.commands[0].bytes, undefined)
  assert.equal((await call('POST', '/result', { token, body: { id: queued.body.id, result: { ok: true } } })).status, 200)
  assert.equal((await call('GET', `/result/${queued.body.id}`, { token })).body.result.ok, true)
})

test('commands and results have size caps per item and per session', async () => {
  resetRemoteSupportRelayForTests()
  const token = newToken()
  assert.equal((await call('PUT', '/session', { token, body: { token }, address: nextAddress() })).status, 200)
  assert.equal((await call('POST', '/command', { token, body: { command: { kind: 'x', pad: 'y'.repeat(40 * 1024) } }, address: nextAddress() })).status, 413)
  const ids = []
  for (let index = 0; index < 70; index += 1) {
    const queued = await call('POST', '/command', { token, body: { command: { kind: 'inspect' } }, address: nextAddress() })
    assert.equal(queued.status, 202)
    ids.push(queued.body.id)
  }
  assert.ok(remoteSupportRelayUsage().bytes < 32 * 1024, 'only the newest 32 pending commands are kept')
  // Big results (2000-character strings are the most a string keeps): the session's budget refuses more.
  const result = { rows: Array.from({ length: 60 }, () => 'z'.repeat(1999)) }
  const statuses = []
  for (const id of ids) statuses.push((await call('POST', '/result', { token, body: { id, result }, address: nextAddress() })).status)
  assert.ok(statuses.includes(503), 'the session budget is enforced')
  assert.ok(remoteSupportRelayUsage().bytes <= 2 * 1024 * 1024)
})

test('the number of sessions is capped and the result route is rate limited', async () => {
  resetRemoteSupportRelayForTests()
  let refused = 0
  for (let index = 0; index < 205; index += 1) {
    const token = newToken()
    const answer = await call('PUT', '/session', { token, body: { token }, address: `198.18.${Math.floor(index / 15)}.${index % 15}` })
    if (answer.status === 503) refused += 1
    else assert.equal(answer.status, 200)
  }
  assert.equal(refused, 5)
  assert.equal(remoteSupportRelayUsage().sessions, 200)
  resetRemoteSupportRelayForTests()
  const token = newToken()
  assert.equal((await call('PUT', '/session', { token, body: { token } })).status, 200)
  const statuses = []
  for (let index = 0; index < 125; index += 1) statuses.push((await call('POST', '/result', { token, body: { id: 'rs1', result: {} }, address: '192.0.2.77' })).status)
  assert.ok(statuses.includes(429))
})

test('one client cannot fill the relay: it keeps a few sessions and its oldest goes first', async () => {
  resetRemoteSupportRelayForTests()
  const tokens = Array.from({ length: 12 }, newToken)
  for (const token of tokens) assert.equal((await call('PUT', '/session', { token, body: { token }, address: '198.51.100.7' })).status, 200)
  assert.equal(remoteSupportRelayUsage().sessions, 8)
  assert.equal((await call('GET', '/poll', { token: tokens[0], address: nextAddress() })).status, 401, 'oldest evicted')
  assert.equal((await call('GET', '/poll', { token: tokens[11], address: nextAddress() })).status, 200)
  // Another client is not affected.
  const other = newToken()
  assert.equal((await call('PUT', '/session', { token: other, body: { token: other }, address: '198.51.100.8' })).status, 200)
  assert.equal(remoteSupportRelayUsage().sessions, 9)
})
