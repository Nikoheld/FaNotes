// Hardening of the small website services: file streaming, send-data retention, analytics input. Synthetic data only.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { createServer, get } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createAnalyticsService } from './analytics.mjs'
import { pipeFile } from './backup-service.mjs'
import { persistSendDataReport, pruneSendDataReports } from './send-data-api.mjs'

test('a file that vanishes before it is streamed ends the response instead of crashing the process', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fanotes-pipe-'))
  const server = createServer((request, response) => {
    response.writeHead(200, { 'Content-Length': 10 })
    pipeFile(join(dir, 'gone.bin'), response)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const crashes = []
  const onCrash = (error) => crashes.push(error)
  process.on('uncaughtException', onCrash)
  try {
    const outcome = await new Promise((resolve) => {
      get(`http://127.0.0.1:${server.address().port}/`, (response) => { response.resume(); response.on('error', () => resolve('aborted')); response.on('close', () => resolve('closed')) }).on('error', () => resolve('aborted'))
    })
    assert.ok(['aborted', 'closed'].includes(outcome))
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.deepEqual(crashes, [])
  } finally {
    process.off('uncaughtException', onCrash)
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('send-data reports are pruned by age and by total size, and nothing else is touched', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fanotes-send-'))
  try {
    const now = Date.UTC(2026, 10, 29)
    const day = 86_400_000
    const name = (at, tag) => `${at}-${tag.repeat(12)}.json`
    const files = [name(now - 100 * day, 'a'), name(now - 5 * day, 'b'), name(now - 4 * day, 'c'), name(now - 1 * day, 'd')]
    for (const file of files) await writeFile(join(dir, file), 'x'.repeat(100))
    await writeFile(join(dir, 'notes.txt'), 'keep')
    assert.equal(await pruneSendDataReports(dir, { now, maxBytes: 250, maxAgeMs: 90 * day }), 2)
    assert.deepEqual((await readdir(dir)).sort(), [files[2], files[3], 'notes.txt'].sort())
    const id = await persistSendDataReport({ kind: 'send-data' }, dir)
    assert.ok((await readdir(dir)).includes(`${id}.json`))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

const eventRequest = (body, headers = {}) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.9', ...headers },
  // As behind nginx: the peer is this machine, the client address comes in X-Real-IP.
  socket: { remoteAddress: '127.0.0.1' },
})

test('analytics ignores inherited type names and caps the distinct versions it stores', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fanotes-analytics-'))
  try {
    const analytics = await createAnalyticsService({ directory: dir })
    for (const type of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      await assert.rejects(analytics.recordPublicEvent(eventRequest({ type })), { statusCode: 400 })
    }
    const stored = JSON.parse(await readFile(join(dir, 'aggregates.json'), 'utf8').catch(() => '{"days":{}}'))
    assert.deepEqual(Object.keys(stored.days), [])
    for (let index = 0; index < 90; index += 1) {
      const ip = `203.0.113.${index + 10}`
      await analytics.recordPublicEvent(eventRequest({ type: 'desktop_app_open', platform: 'linux', version: `9.${index}.0` }, { 'x-real-ip': ip }))
    }
    const summary = await analytics.summary()
    const versions = Object.keys(summary.appOpensByVersion)
    assert.ok(versions.length <= 61, `${versions.length} version keys`)
    assert.equal(Object.values(summary.appOpensByVersion).reduce((sum, count) => sum + count, 0), 90)
    assert.ok(versions.includes('other'))
    // The bucket survives a restart: load keeps it.
    const reloaded = await createAnalyticsService({ directory: dir })
    assert.ok(Object.keys((await reloaded.summary()).appOpensByVersion).includes('other'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
