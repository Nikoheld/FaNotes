import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const directory = mkdtempSync(join(tmpdir(), 'fanotes-homework-test-'))
process.env.FANOTES_HOMEWORK_DIR = directory
const { handleHomeworkRequest, sanitizeHomeworkApiTask } = await import('./homework-api.mjs')

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost')
  if (await handleHomeworkRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}/api/v1/homework`
test.after(() => { server.close(); rmSync(directory, { recursive: true, force: true }) })

const SECRET = 'a-long-enough-secret'
const channel = (index) => index.toString(16).padStart(32, '0')
const call = (path, method, body, secret = SECRET, headers = {}) => fetch(`${base}/${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}), ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
})
const publish = (id, tasks, secret = SECRET, extra = {}) => call(id, 'PUT', { enabled: true, secret, tasks, ...extra }, secret)
const list = async (id, secret = SECRET) => (await (await call(id, 'GET', undefined, secret)).json()).tasks

test('impossible dates and times are dropped, real ones kept (C6)', () => {
  const task = (dueDate, dueTime) => sanitizeHomeworkApiTask({ title: 'A', dueDate, dueTime })
  assert.equal(task('2026-02-31', null).dueDate, null)
  assert.equal(task('2026-13-01', null).dueDate, null)
  assert.equal(task('2026-00-10', null).dueDate, null)
  assert.equal(task('2026-04-31', null).dueDate, null)
  assert.equal(task('2026-02-29', null).dueDate, null, '2026 is not a leap year')
  assert.equal(task('2028-02-29', null).dueDate, '2028-02-29')
  assert.equal(task('2026-12-31', '23:59').dueTime, '23:59')
  assert.equal(task(null, '00:00').dueTime, '00:00')
  assert.equal(task(null, '24:00').dueTime, null)
  assert.equal(task(null, '24:99').dueTime, null)
  assert.equal(task(null, '12:60').dueTime, null)
  assert.equal(task(null, '7:30').dueTime, null)
})

test('overlapping writes to one channel are all kept (C3)', async () => {
  const id = channel(1)
  assert.equal((await publish(id, [])).status, 200)
  const results = await Promise.all(Array.from({ length: 12 }, (_, index) => call(`${id}/tasks`, 'POST', { id: `t${index}`, title: `Aufgabe ${index}` })))
  assert.deepEqual(results.map((response) => response.status), Array(12).fill(201))
  const tasks = await list(id)
  assert.equal(tasks.length, 12, 'no task was lost to a concurrent write')
  const patches = await Promise.all(Array.from({ length: 12 }, (_, index) => call(`${id}/tasks/t${index}`, 'PATCH', { done: true })))
  assert.deepEqual(patches.map((response) => response.status), Array(12).fill(200))
  assert.ok((await list(id)).every((task) => task.done), 'every concurrent patch landed')
})

test('a patch that races a secret rotation does not bring the old secret back (C3)', async () => {
  const id = channel(2)
  const next = 'another-long-secret-2'
  await publish(id, [{ id: 'x', title: 'X' }])
  const [rotation, patch] = await Promise.all([
    publish(id, [{ id: 'x', title: 'X' }], next, { previousSecret: SECRET }),
    call(`${id}/tasks/x`, 'PATCH', { done: true }),
  ])
  assert.equal(rotation.status, 200)
  assert.ok([200, 401].includes(patch.status))
  assert.equal((await call(id, 'GET', undefined, next)).status, 200, 'the new secret works')
  assert.equal((await call(id, 'GET', undefined, SECRET)).status, 404, 'the old secret stays revoked')
})

test('a failing request releases the channel lock', async () => {
  const id = channel(3)
  await publish(id, [])
  assert.equal((await call(`${id}/tasks`, 'POST', { id: 'a', title: 'A' }, 'wrong-secret-value')).status, 401)
  assert.equal((await call(`${id}/tasks`, 'POST', undefined, SECRET, { 'Content-Type': 'text/plain' })).status, 400)
  assert.equal((await call(`${id}/tasks`, 'POST', { id: 'b', title: 'B' })).status, 201)
  assert.equal((await list(id)).length, 1)
})

test('invalid dates and times get 400 and a patch never clears a stored date (N1-T7)', async () => {
  const id = channel(40)
  assert.equal((await publish(id, [{ id: 'd1', title: 'Datum', dueDate: '2026-12-01', dueTime: '08:30' }])).status, 200)
  for (const bad of ['2026-02-31', '2026-13-01', 'morgen', '01.12.2026', 20261201, {}]) {
    assert.equal((await call(`${id}/tasks`, 'POST', { title: 'Neu', dueDate: bad })).status, 400, `create with ${JSON.stringify(bad)}`)
    assert.equal((await call(`${id}/tasks/d1`, 'PATCH', { dueDate: bad })).status, 400, `patch with ${JSON.stringify(bad)}`)
  }
  assert.equal((await call(`${id}/tasks`, 'POST', { title: 'Neu', dueTime: '25:00' })).status, 400)
  assert.equal((await call(`${id}/tasks/d1`, 'PATCH', { dueTime: '8:30' })).status, 400)
  const kept = (await list(id)).find((task) => task.id === 'd1')
  assert.equal(kept.dueDate, '2026-12-01', 'invalid patches left the date alone')
  assert.equal(kept.dueTime, '08:30')
  assert.equal((await list(id)).length, 1, 'no task was created by an invalid request')
  // Valid values and explicit clears still work.
  assert.equal((await call(`${id}/tasks/d1`, 'PATCH', { dueDate: '2026-12-24' })).status, 200)
  assert.equal((await call(`${id}/tasks/d1`, 'PATCH', { done: true })).status, 200)
  assert.equal((await list(id))[0].dueDate, '2026-12-24', 'a patch without a date keeps it')
  assert.equal((await call(`${id}/tasks/d1`, 'PATCH', { dueDate: null })).status, 200)
  assert.equal((await list(id))[0].dueDate, null, 'null clears on purpose')
  assert.equal((await call(`${id}/tasks`, 'POST', { title: 'Ohne Datum' })).status, 201)
})

test('lesson and unknown task fields survive publish, patch and read; malformed ones are dropped (synthetic)', async () => {
  const id = channel(901)
  const lesson = { subject: 'Mathematik', start: '2026-12-14T08:00', key: 'opaque-1' }
  const task = { id: 'l1', title: 'Aufgaben', lesson, futureField: { a: [1, 'x'] } }
  assert.equal((await publish(id, [task, { id: 'l2', title: 'Alt' }, { id: 'l3', title: 'Kaputt', lesson: { subject: 5, start: 'x' } }])).status, 200)
  let tasks = await list(id)
  assert.deepEqual(tasks.find((entry) => entry.id === 'l1').lesson, lesson)
  assert.deepEqual(tasks.find((entry) => entry.id === 'l1').futureField, { a: [1, 'x'] })
  assert.equal('lesson' in tasks.find((entry) => entry.id === 'l2'), false)
  assert.equal('lesson' in tasks.find((entry) => entry.id === 'l3'), false)
  assert.equal((await call(`${id}/tasks/l1`, 'PATCH', { done: true, title: 'Neu' })).status, 200)
  assert.equal((await call(`${id}/tasks/l1`, 'PATCH', { lesson: 'kaputt' })).status, 200)
  tasks = await list(id)
  const kept = tasks.find((entry) => entry.id === 'l1')
  assert.equal(kept.done, true)
  assert.deepEqual(kept.lesson, lesson)
  assert.deepEqual(kept.futureField, { a: [1, 'x'] })
  assert.equal((await call(`${id}/tasks/l1`, 'PATCH', { lesson: null })).status, 200)
  assert.equal('lesson' in (await list(id)).find((entry) => entry.id === 'l1'), false)
})
