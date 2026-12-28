import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { asksGithub, createGithubReleases, isOlderList, reduceReleases } from './github-release.mjs'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const START = Date.parse('2026-12-27T21:00:00Z')

const release = (version, names = ['SHA256SUMS']) => ({ tag_name: `v${version}`, draft: false, prerelease: /beta/u.test(version), published_at: '2026-12-27T20:00:00Z', body: '- One', assets: names.map((name) => ({ name, size: 5, digest: null })) })
const OLD = [release('2026.12.2-beta.5'), release('2026.12.1')]
const NEW = [release('2026.12.2-beta.6'), ...OLD]
const tags = (list) => list.map((item) => item.tag_name.slice(1))

/** A made-up GitHub, a clock and a folder. `restart()` gives a new service with the same folder. */
const world = (t, options = {}) => {
  const directory = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'github-release-'))
  const sites = []
  // load() answers while the list is still being written; the folder may only go after the last write of every service.
  t.after(async () => { for (const site of sites) await site.settled(); rmSync(directory, { recursive: true, force: true }) })
  const w = {
    directory,
    clock: START, list: OLD, etag: '"1"', answer: null, latest: release('2026.12.1'), calls: [], lines: [],
    file: join(directory, 'state.json'), handover: join(directory, 'release-list.json'),
  }
  const fetchImpl = async (url, { headers }) => {
    w.calls.push({ url, headers, at: w.clock })
    const custom = w.answer?.(url, headers)
    if (custom instanceof Error) throw custom
    if (custom) return custom
    if (url.endsWith('/latest')) return Response.json(w.latest)
    if (headers['If-None-Match'] === w.etag) return new Response(null, { status: 304 })
    return Response.json(w.list, { headers: { etag: w.etag } })
  }
  w.restart = (more = {}) => { w.site = createGithubReleases({ file: w.file, handover: w.handover, fetchImpl, now: () => w.clock, log: { warn: (line) => w.lines.push(line) }, waitMs: 5_000, ...options, ...more }); sites.push(w.site) }
  w.publish = (list, etag) => { w.list = list; w.etag = etag }
  w.handOver = (list, at = w.clock) => writeFileSync(w.handover, JSON.stringify({ v: 1, at, releases: list }))
  w.read = async () => tags(await w.site.load())
  /** Someone asks every 20 seconds. */
  w.pass = async (ms) => { let seen; for (const end = w.clock + ms; w.clock < end;) { w.clock += 20_000; seen = await w.read() } return seen }
  w.restart()
  return w
}
const limited = (resetAt) => () => new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(resetAt / 1000)) } })
const down = () => new Error('network down')

test('a long outage: the last good list is served for days, with one clear line in the log and the age for monitoring', async (t) => {
  const w = world(t)
  assert.deepEqual(await w.read(), tags(OLD))
  w.answer = down
  w.lines.length = 0
  for (let hour = 0; hour < 72; hour += 1) { w.clock += HOUR; assert.deepEqual(await w.read(), tags(OLD)) }
  assert.equal(w.site.status().ageSeconds, 72 * 3600)
  assert.equal(w.site.status().newest, '2026.12.2-beta.5')
  assert.ok(w.site.status().failingSince)
  assert.match(w.lines[0], /network down; serving the list of 2026-12-27T21:00:00Z \(60 min old\), next request at 2026-12-27T22:01:00Z/u)
  assert.ok(w.lines.length <= 72, 'at most one line an hour')
  w.answer = null
  w.publish(NEW, '"2"')
  w.clock += HOUR
  assert.deepEqual(await w.read(), tags(NEW), 'back at once when GitHub answers')
  assert.match(w.lines.at(-1), /readable again/u)
  assert.deepEqual([w.site.status().ageSeconds, w.site.status().failingSince], [0, null])
})

test('requests get rarer while GitHub fails', async (t) => {
  const w = world(t)
  await w.read()
  w.answer = down
  w.calls.length = 0
  await w.pass(6 * HOUR)
  assert.ok(w.calls.length >= 12 && w.calls.length <= 18, `${w.calls.length} requests in six hours`)
})

test('a restart during an outage serves the kept list and keeps the pause GitHub asked for', async (t) => {
  const w = world(t)
  await w.read()
  w.clock += 10 * MINUTE
  w.answer = limited(w.clock + 40 * MINUTE)
  await w.read()
  w.calls.length = 0
  for (let start = 0; start < 5; start += 1) { w.restart(); assert.deepEqual(await w.read(), tags(OLD)); w.clock += MINUTE }
  assert.equal(w.calls.length, 0, 'no start asks before the limit is reset')
  assert.equal(w.site.status().ageSeconds, 14 * 60 + 60, 'the age counts from the last good answer')
  w.clock += 5 * DAY
  w.restart()
  assert.deepEqual(await w.read(), tags(OLD), 'also after days')
})

test('a used-up limit: no request until the reset, then the new list', async (t) => {
  for (const status of [403, 429]) {
    const w = world(t)
    await w.read()
    w.clock += 6 * MINUTE
    const reset = w.clock + 47 * MINUTE
    w.answer = () => new Response('{}', { status, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset / 1000) } })
    w.calls.length = 0
    await w.pass(46 * MINUTE)
    assert.equal(w.calls.length, 1)
    assert.match(w.lines.at(-1), /request limit is used up; serving the list/u)
    w.answer = null
    w.publish(NEW, '"2"')
    assert.deepEqual(await w.pass(2 * MINUTE), tags(NEW))
    assert.ok(w.calls[1].at >= reset, 'not before the reset')
  }
  // Without the reset time GitHub wants a minute at least; Retry-After counts when it is there. A wrong time never blocks for longer than GitHub's hour.
  const pause = async (headers) => {
    const w = world(t)
    w.answer = () => new Response('{}', { status: 429, headers })
    await assert.rejects(w.site.load(), /HTTP 429/u)
    return (Date.parse(w.site.status().nextRequestAt) - w.clock) / MINUTE
  }
  assert.equal(await pause({}), 1)
  assert.equal(await pause({ 'retry-after': '600' }), 10)
  assert.equal(await pause({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String((START + 30 * DAY) / 1000) }), 65)
})

test('a new release during an outage shows up within seconds when it is handed over, and stays', async (t) => {
  const w = world(t)
  await w.read()
  w.clock += 6 * MINUTE
  w.answer = limited(w.clock + 50 * MINUTE)
  await w.read()
  w.handOver(NEW)
  assert.deepEqual(await w.pass(20_000), tags(NEW))
  assert.match(w.lines.at(-1), /took over the list handed over .*newest v2026\.12\.2-beta\.6/u)
  // Also after a restart, and when GitHub answers again with an old copy, also as "unchanged".
  w.restart()
  assert.deepEqual(await w.read(), tags(NEW))
  w.answer = null
  w.clock += 55 * MINUTE
  w.calls.length = 0
  assert.deepEqual(await w.read(), tags(NEW), "GitHub's old copy does not count")
  assert.equal(w.calls[0].headers['If-None-Match'], undefined, 'the ETag of the list before it is not used any more')
  w.publish(NEW, '"2"')
  assert.deepEqual(await w.pass(6 * MINUTE), tags(NEW))
})

test('a release list that was handed over before the first start is enough', async (t) => {
  const w = world(t)
  w.answer = down
  await assert.rejects(w.site.load(), /network down/u)
  w.handOver(NEW)
  assert.deepEqual(await w.pass(20_000), tags(NEW))
})

test('a handed-over list that is old, half written or from the future changes nothing', async (t) => {
  const w = world(t)
  w.publish(NEW, '"2"')
  await w.read()
  for (const write of [
    () => w.handOver(OLD, w.clock - DAY),
    () => w.handOver(OLD, w.clock - MINUTE),
    () => w.handOver([release('2099.1.1')], w.clock + DAY),
    () => writeFileSync(w.handover, '{"v":1,"at":'),
    () => w.handOver([]),
  ]) { write(); w.clock += 15_000; assert.deepEqual(await w.read(), tags(NEW)) }
  assert.equal(w.lines.filter((line) => /cannot be read/u.test(line)).length, 2)
  // Written completely a moment later: it counts.
  w.handOver([release('2026.12.2-beta.7'), ...NEW])
  w.clock += 15_000
  assert.equal((await w.read())[0], '2026.12.2-beta.7')
})

test('a list handed over just after our own look still counts when that look got the old copy', async (t) => {
  const w = world(t)
  await w.read()
  w.clock += 30_000
  w.handOver(NEW, START - 5_000)
  assert.deepEqual(await w.read(), tags(NEW))
})

test('never an older list than the served one; a release that was really taken back goes after ten minutes', async (t) => {
  const w = world(t)
  w.publish(NEW, '"2"')
  await w.read()
  w.clock += 6 * MINUTE
  w.publish(OLD, '"1"')
  assert.deepEqual(await w.read(), tags(NEW))
  w.clock += 6 * MINUTE
  w.publish(NEW, '"2"')
  assert.deepEqual(await w.read(), tags(NEW))
  w.publish(OLD, '"1"')
  assert.deepEqual(await w.pass(9 * MINUTE), tags(NEW))
  assert.deepEqual(await w.pass(8 * MINUTE), tags(OLD))
  w.clock += HOUR
  w.answer = () => Response.json([])
  assert.deepEqual(await w.read(), tags(OLD), 'an empty answer is a failure, not a list')
})

test('what counts as an older list', () => {
  assert.equal(isOlderList(NEW, OLD), false)
  assert.equal(isOlderList(OLD, NEW), true)
  assert.equal(isOlderList([release('2026.12.2-beta.6')], NEW), true, 'the newest stable is gone')
  assert.equal(isOlderList([release('2026.12.2-beta.6'), release('2026.12.1')], NEW), false, 'older betas may go')
  assert.equal(isOlderList([release('2026.12.2-beta.6', []), ...OLD], NEW), true, 'its files are gone')
})

test('in normal use at most 13 requests an hour, unchanged lists by ETag, and a new release within five minutes', async (t) => {
  const w = world(t)
  await w.read()
  w.calls.length = 0
  await w.pass(HOUR)
  assert.ok(w.calls.length <= 13, `${w.calls.length} requests`)
  assert.ok(w.calls.every(({ url, headers }) => url.endsWith('?per_page=100') && headers['If-None-Match'] === '"1"' && !headers.Authorization))
  w.publish(NEW, '"2"')
  assert.deepEqual(await w.pass(5 * MINUTE + 20_000), tags(NEW))
})

test('/latest is asked only when no stable is on the first page, and the known stable stays when that fails', async (t) => {
  const w = world(t)
  w.publish([release('2026.12.2-beta.6')], '"2"')
  assert.deepEqual(await w.read(), ['2026.12.2-beta.6', '2026.12.1'])
  assert.equal(w.calls.length, 2)
  w.answer = (url) => (url.endsWith('/latest') ? down() : null)
  w.publish([release('2026.12.2-beta.7')], '"3"')
  w.clock += 6 * MINUTE
  assert.deepEqual(await w.read(), ['2026.12.2-beta.7', '2026.12.1'])
})

test('an optional token is used, and a bad one is dropped without appearing in the log', async (t) => {
  const w = world(t, { token: 'made_up_token_1234' })
  await w.read()
  assert.equal(w.calls[0].headers.Authorization, 'Bearer made_up_token_1234')
  w.answer = (url, headers) => (headers.Authorization ? new Response('{}', { status: 401 }) : null)
  w.publish(NEW, '"2"')
  assert.deepEqual(await w.pass(6 * MINUTE), tags(NEW))
  assert.doesNotMatch(w.lines.join('\n') + readFileSync(w.file, 'utf8'), /made_up/u)
})

test('many requests at once share one look at GitHub, and nobody waits long for a slow one', async (t) => {
  const w = world(t, { waitMs: 30 })
  const lists = await Promise.all(Array.from({ length: 8 }, () => w.read()))
  assert.equal(w.calls.length, 1)
  assert.ok(lists.every((list) => list.length === 2))
  let go
  const slow = new Promise((resolve) => { go = resolve })
  w.restart({ fetchImpl: async () => { await slow; return Response.json(NEW) } })
  w.clock += 6 * MINUTE
  assert.deepEqual(await w.read(), tags(OLD))
  go()
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.deepEqual(await w.read(), tags(NEW))
})

test('a damaged kept list or a folder that cannot be written does not stop the site', async (t) => {
  const w = world(t)
  writeFileSync(w.file, '{"v":1,')
  assert.deepEqual(await w.read(), tags(OLD))
  assert.match(w.lines[0], /kept list cannot be read/u)
  const other = world(t, { file: '/nonexistent/folder/state.json' })
  assert.deepEqual(await other.read(), tags(OLD))
  assert.equal(other.lines.filter((line) => /cannot be kept on disk/u.test(line)).length, 1)
})

test('the last write is waited for, however slow the disk is', async (t) => {
  let open = 0
  const slowly = {
    rm,
    writeFile: async (path, text, options) => { open += 1; await new Promise((resolve) => setTimeout(resolve, 60)); await writeFile(path, text, options) },
    rename: async (from, to) => { await rename(from, to); open -= 1 },
  }
  const w = world(t, { files: slowly })
  // Runs after the clean-up of world(), which removes the folder: no write may be under way then.
  t.after(() => assert.equal(open, 0, 'the folder went while a list was being written'))
  await w.read()
  w.handOver(NEW, w.clock + 1_000)
  w.clock += 15_000
  assert.deepEqual(await w.read(), tags(NEW))
  assert.deepEqual(tags(JSON.parse(readFileSync(w.file, 'utf8')).releases), tags(OLD), 'the answer does not wait for the disk')
  await w.site.settled()
  assert.deepEqual(tags(JSON.parse(readFileSync(w.file, 'utf8')).releases), tags(NEW))
  assert.deepEqual(readdirSync(w.directory).sort(), ['release-list.json', 'state.json'])
  // Ends on purpose in the middle of a write: the clean-up of world() has to wait.
  w.handOver([release('2026.12.2-beta.7'), ...NEW], w.clock + 1_000)
  w.clock += 15_000
  await w.read()
  assert.equal(open, 1)
})

test('a service that is killed while it writes leaves the old list whole, and the left-over file does no harm', async (t) => {
  const w = world(t)
  await w.read()
  const before = readFileSync(w.file, 'utf8')
  w.handOver(NEW, w.clock + 1_000)
  // Writes half of the new list, says so and never goes on.
  const code = `import { createGithubReleases } from ${JSON.stringify(new URL('./github-release.mjs', import.meta.url).href)}
import { writeFileSync } from 'node:fs'
const files = { rename() {}, rm() {}, writeFile: (path, text) => { writeFileSync(path, text.slice(0, text.length / 2)); console.log('half'); return new Promise(() => {}) } }
await createGithubReleases({ file: ${JSON.stringify(w.file)}, handover: ${JSON.stringify(w.handover)}, ask: false, now: () => ${w.clock + 15_000}, files }).load()
setInterval(() => {}, 1000)`
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'ignore'] })
  const gone = new Promise((resolve) => child.once('exit', (...how) => resolve(how)))
  await Promise.race([new Promise((resolve) => child.stdout.once('data', resolve)), gone])
  child.kill('SIGKILL')
  assert.deepEqual(await gone, [null, 'SIGKILL'])
  const leftOver = `${w.file}.${child.pid}.tmp`
  assert.ok(existsSync(leftOver))
  assert.throws(() => JSON.parse(readFileSync(leftOver, 'utf8')), SyntaxError)
  assert.equal(readFileSync(w.file, 'utf8'), before)
  rmSync(w.handover)
  w.answer = down
  w.restart()
  assert.deepEqual(await w.read(), tags(OLD), 'the next start serves the old list')
  w.answer = null
  w.publish(NEW, '"2"')
  w.clock += 6 * MINUTE
  assert.deepEqual(await w.read(), tags(NEW), 'and goes on as usual')
  await w.site.settled()
  assert.deepEqual(tags(JSON.parse(readFileSync(w.file, 'utf8')).releases), tags(NEW))
})

test('what is kept has no drafts and only the fields the site reads', () => {
  const [item, ...rest] = reduceReleases([{ ...release('2026.12.2'), author: { login: 'x' } }, { ...release('2026.12.3'), draft: true }, { tag_name: 'weekly', assets: [] }, null])
  assert.deepEqual(rest, [])
  assert.deepEqual(Object.keys(item), ['tag_name', 'draft', 'prerelease', 'published_at', 'body', 'assets'])
})

test('only the live service asks GitHub', () => {
  assert.equal(asksGithub({ NODE_ENV: 'production' }), true)
  assert.equal(asksGithub({}), false)
  assert.equal(asksGithub({ NODE_ENV: 'production', FANOTES_TEST_RUN: '1' }), false)
  const unit = readFileSync(new URL('./deploy/fanotes-site.service', import.meta.url), 'utf8')
  assert.match(unit, /^Environment=NODE_ENV=production$/mu)
  assert.match(unit, /^ReadWritePaths=\/var\/lib\/fanotes-analytics$/mu, 'the folder the list is kept in')
})

test('the real server: a kept list survives a restart, and a server outside the live service never asks GitHub', async (t) => {
  const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'feed-server-'))
  const dir = (name) => join(scratch, name)
  const port = 19_400 + Math.floor(Math.random() * 300)
  // Loaded before the server: notes every request to another host and refuses it.
  writeFileSync(dir('no-network.mjs'), `import { appendFileSync } from 'node:fs'\nglobalThis.fetch = async (url) => { appendFileSync(${JSON.stringify(dir('asked.txt'))}, String(url) + '\\n'); throw new Error('no network') }\n`)
  writeFileSync(dir('asked.txt'), '')
  let child = null
  const stop = async () => { if (child?.exitCode === null) { const gone = new Promise((resolve) => child.once('exit', resolve)); child.kill('SIGKILL'); await gone } }
  t.after(async () => { await stop(); rmSync(scratch, { recursive: true, force: true }) })
  const start = async (env) => {
    await stop()
    const stores = Object.fromEntries(['BACKUP', 'SYNC', 'SYNC_BACKUP', 'SHARE', 'PROFILE', 'HOMEWORK', 'BUG_REPORT', 'SEND_DATA', 'DIAGNOSTICS', 'REQUESTS', 'SCHULNETZ', 'RELEASE', 'ANALYTICS'].map((name) => [`FANOTES_${name}_DIR`, dir(name.toLowerCase())]))
    child = spawn(process.execPath, ['--import', dir('no-network.mjs'), fileURLToPath(new URL('./server.mjs', import.meta.url))], {
      env: { ...process.env, NODE_ENV: 'test', ...stores, FANOTES_RELEASE_STATE_DIR: scratch, FANOTES_RELEASE_HANDOVER_FILE: dir('release-list.json'), FANOTES_HOST: '127.0.0.1', FANOTES_PORT: String(port), FANOTES_PUBLIC_ORIGIN: `http://127.0.0.1:${port}`, FANOTES_BACKUP_ENROLLMENT_TOKEN_PATH: dir('missing'), ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk })
    for (let attempt = 0; !output.includes('listening'); attempt += 1) {
      assert.ok(attempt < 200 && child.exitCode === null, output)
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  const get = async (path) => { const response = await new Promise((resolve, reject) => { import('node:http').then(({ get: ask }) => ask(`http://127.0.0.1:${port}${path}`, resolve).on('error', reject)) }); let body = ''; for await (const chunk of response) body += chunk; return { status: response.statusCode, body: JSON.parse(body) } }
  const feed = async () => { const { status, body } = await get('/api/v1/updates/releases'); return status === 200 ? body.releases.map((item) => item.tag) : status }
  const asked = () => readFileSync(dir('asked.txt'), 'utf8').split('\n').filter((line) => line.includes('api.github.com')).length

  await start({})
  assert.equal(await feed(), 503)
  assert.equal(asked(), 0, 'a test server does not use the 60 requests of this address')

  const listed = [release('2026.12.2-beta.6', ['FaNotes-update-linux-x64-beta.json'])]
  writeFileSync(dir('release-list.json'), JSON.stringify({ v: 1, at: Date.now() - HOUR, releases: listed }))
  await start({ NODE_ENV: 'production' })
  assert.deepEqual(await feed(), ['v2026.12.2-beta.6'])
  assert.ok(asked() >= 1, 'the live service does ask')
  const health = (await get('/api/health')).body.releaseList
  assert.ok(health.ageSeconds >= 3600 && health.failingSince && health.newest === '2026.12.2-beta.6', JSON.stringify(health))

  rmSync(dir('release-list.json'))
  await start({ NODE_ENV: 'production' })
  assert.deepEqual(await feed(), ['v2026.12.2-beta.6'], 'restarted while GitHub is away')
})
