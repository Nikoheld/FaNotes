// The web app's add-on store: what a visitor may get through this site, and what it costs at GitHub.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createAddonStore } from './addon-store.mjs'

const MINUTE = 60_000
const FILES = '/notes/addons-registry/Nikoheld/FaNotes-Addons/main/'
const LISTING = '/notes/addons-api/repos/Nikoheld/FaNotes-Addons/contents/addons?ref=main'
const sha = (text) => createHash('sha256').update(text).digest('hex')
const indexOf = (files) => JSON.stringify({ schema: 1, addons: [{ id: 'word-goal', path: 'addons/word-goal', files }, { id: 'odd', path: '../../other', files: {} }] })

const world = (options = {}) => {
  const w = {
    clock: 1_800_000_000_000, asked: [], lines: [], answer: null,
    files: { 'index.json': indexOf({ 'main.js': { sha256: sha('code') } }), 'addons/word-goal/main.js': 'code', 'addons/word-goal/manifest.json': '{}' },
  }
  const fetchImpl = async (url) => {
    w.asked.push(url)
    await new Promise((resolve) => setImmediate(resolve))
    const custom = w.answer?.(url)
    if (custom instanceof Error) throw custom
    if (custom) return custom
    if (url.startsWith('https://api.github.com/')) return Response.json([{ type: 'dir', name: 'word-goal', url: 'x' }, { type: 'file', name: 'x' }])
    const file = w.files[url.slice('https://raw.githubusercontent.com/Nikoheld/FaNotes-Addons/main/'.length)]
    return file === undefined ? new Response('', { status: 404 }) : new Response(file)
  }
  const handle = createAddonStore({ fetchImpl, now: () => w.clock, log: { warn: (line) => w.lines.push(line) }, ...options })
  w.get = async (path, method = 'GET') => {
    let out = null
    const response = { writeHead: (status, headers) => { out = { status, headers } }, end: (body) => { out.body = String(body) } }
    const handled = await handle({ method, headers: { cookie: 'session=x' } }, response, new URL(path, 'http://localhost'))
    return handled ? out : null
  }
  return w
}
const refuse = (headers = {}) => () => new Response('{}', { status: 403, headers })

test('only the files of our add-on repository that the store shows are answered, and nothing else reaches GitHub', async () => {
  const w = world()
  for (const path of [
    '/notes/addons-api/rate_limit',
    '/notes/addons-api/repos/torvalds/linux/contents/addons?ref=main',
    '/notes/addons-api/repos/Nikoheld/FaNotes/releases?per_page=100',
    '/notes/addons-api/repos/Nikoheld/FaNotes-Addons/contents/addons',
    '/notes/addons-api/repos/Nikoheld/FaNotes-Addons/contents/addons?ref=other',
    '/notes/addons-api/repos/Nikoheld/FaNotes-Addons/contents/addons?ref=main&x=1',
    '/notes/addons-api/repos/Nikoheld/FaNotes-Addons/contents/addons/word-goal?ref=main',
    '/notes/addons-registry/torvalds/linux/master/README',
    '/notes/addons-registry/Nikoheld/FaNotes-Addons/other/index.json',
    '/notes/addons-registry/Nikoheld/FaNotes-Addons/main/../../../torvalds/linux/master/README',
    `${FILES}README.md`, `${FILES}index.json?x=1`, `${FILES}addons/word-goal/evil.html`, `${FILES}addons/word-goal/%2e%2e/x`, `${FILES}addons/word-goal/a%2Fmain.js`,
  ]) assert.equal((await w.get(path))?.status, 403, path)
  for (const method of ['HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']) assert.equal((await w.get(`${FILES}index.json`, method)).status, 405, method)
  assert.deepEqual(w.asked, [])
  assert.equal(await w.get('/notes/index.html'), null, 'other pages are not its own')
  assert.equal(await w.get('/notes/addons-registryX/a'), null)
})

test('the store gets its files, as text that cannot run here', async () => {
  const w = world()
  const index = await w.get(`${FILES}index.json`)
  assert.equal(index.status, 200)
  assert.equal(index.body, w.files['index.json'])
  assert.equal(index.headers['Content-Type'], 'text/plain; charset=utf-8')
  assert.equal(index.headers['X-Content-Type-Options'], 'nosniff')
  assert.match(index.headers['Content-Security-Policy'], /sandbox/u)
  assert.equal((await w.get(`${FILES}addons/word-goal/main.js`)).body, 'code')
  assert.equal((await w.get(`${FILES}addons/word-goal/README.md`)).status, 404, 'an add-on without a README')
})

test('many visitors cost one request, made-up names cost none', async () => {
  const w = world()
  await Promise.all(Array.from({ length: 200 }, () => w.get(`${FILES}index.json`)))
  assert.equal(w.asked.length, 1)
  for (let number = 0; number < 50; number += 1) assert.equal((await w.get(`${FILES}addons/made-up-${number}/main.js`)).status, 404)
  assert.equal((await w.get(`${FILES}addons/odd/main.js`)).status, 404, 'an entry that points elsewhere')
  assert.equal(w.asked.length, 1)
  // An hour of visitors: the index every five minutes, a file whose hash the index still names not at all.
  for (let minute = 0; minute < 60; minute += 1) { w.clock += MINUTE; await w.get(`${FILES}index.json`); await w.get(`${FILES}addons/word-goal/main.js`); await w.get(LISTING) }
  assert.ok(w.asked.length <= 14, `${w.asked.length} requests`)
  assert.equal(w.asked.filter((url) => url.endsWith('main.js')).length, 1)
  assert.equal(w.asked.filter((url) => url.includes('api.github.com')).length, 0, 'the listing comes from the index')
})

test('a new version of an add-on is there within five minutes', async () => {
  const w = world()
  await w.get(`${FILES}addons/word-goal/main.js`)
  w.files['addons/word-goal/main.js'] = 'code 2'
  w.files['index.json'] = indexOf({ 'main.js': { sha256: sha('code 2') } })
  w.clock += 5 * MINUTE
  assert.equal((await w.get(`${FILES}index.json`)).body, w.files['index.json'])
  assert.equal((await w.get(`${FILES}addons/word-goal/main.js`)).body, 'code 2')
})

test('when GitHub refuses: the last copy, else a clear 503, and no request before the time it gives', async () => {
  const w = world()
  await w.get(`${FILES}index.json`)
  w.clock += 6 * MINUTE
  w.answer = refuse({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(w.clock / 1000 + 40 * 60) })
  assert.equal((await w.get(`${FILES}index.json`)).status, 200)
  const missing = await w.get(`${FILES}addons/word-goal/main.js`)
  assert.equal(missing.status, 503)
  assert.match(missing.body, /GitHub is not answering/u)
  assert.ok(Number(missing.headers['Retry-After']) > 0)
  assert.equal(w.asked.length, 2)
  for (let minute = 0; minute < 39; minute += 1) { w.clock += MINUTE; await w.get(`${FILES}index.json`) }
  assert.equal(w.asked.length, 2)
  w.answer = null
  w.clock += 2 * MINUTE
  assert.equal((await w.get(`${FILES}addons/word-goal/main.js`)).body, 'code')
  assert.match(w.lines[0], /raw\.githubusercontent\.com failed \(HTTP 403\); the last copy is served/u)
})

test('while the index is unusable the listing is asked twice an hour at most', async () => {
  const w = world()
  w.files['index.json'] = '{broken'
  assert.equal((await w.get(`${FILES}index.json`)).status, 503)
  assert.deepEqual(JSON.parse((await w.get(LISTING)).body), [{ type: 'dir', name: 'word-goal' }])
  assert.equal((await w.get(`${FILES}addons/word-goal/manifest.json`)).body, '{}')
  for (let minute = 0; minute < 59; minute += 1) { w.clock += MINUTE; await w.get(LISTING) }
  assert.equal(w.asked.filter((url) => url.includes('api.github.com')).length, 2)
})

test('a broken or empty index never replaces a good one, a huge file is not taken', async () => {
  const w = world()
  const good = (await w.get(`${FILES}index.json`)).body
  for (const bad of ['{', '{"addons":[]}', 'x'.repeat(2_000_001)]) { w.files['index.json'] = bad; w.clock += 6 * MINUTE; assert.equal((await w.get(`${FILES}index.json`)).body, good) }
  w.files['addons/word-goal/manifest.json'] = 'x'.repeat(2_000_001)
  assert.equal((await w.get(`${FILES}addons/word-goal/manifest.json`)).status, 503)
})

test('a server that is not the live one never asks GitHub', async () => {
  const w = world({ ask: false })
  assert.equal((await w.get(`${FILES}index.json`)).status, 503)
  assert.equal((await w.get(LISTING)).status, 503)
  assert.deepEqual(w.asked, [])
  assert.match(readFileSync(new URL('./server.mjs', import.meta.url), 'utf8'), /createAddonStore\(\{ ask: process\.env\.NODE_ENV === 'production' && process\.env\.FANOTES_TEST_RUN !== '1' \}\)/u)
})

test('the nginx config passes requests to our own server only', () => {
  const conf = readFileSync(new URL('./deploy/fanotes-fasrv.conf', import.meta.url), 'utf8').replace(/^\s*#.*$/gmu, '')
  const targets = [...conf.matchAll(/proxy_pass\s+([^;]+);/gu)].map((match) => match[1])
  assert.ok(targets.length > 10)
  assert.deepEqual([...new Set(targets)], ['http://127.0.0.1:18185'])
  assert.doesNotMatch(conf, /github/u)
})
