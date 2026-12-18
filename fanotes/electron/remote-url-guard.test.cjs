'use strict'

// remote-url-guard.cjs: renderer-supplied URLs are fetched only when they are public http(s) addresses, redirects included.
const test = require('node:test')
const assert = require('node:assert/strict')
const { assertPublicUrl, guardedFetch, isBlockedAddress } = require('./remote-url-guard.cjs')
const { fetchHtmlRemote } = require('./html-file.cjs')

const PUBLIC = async () => [{ address: '93.184.216.34', family: 4 }]

test('non-public addresses are blocked, public ones pass', () => {
  for (const blocked of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '224.0.0.1', '255.255.255.255',
    '::', '::1', 'fc00::1', 'fd12::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:169.254.169.254', '64:ff9b::a00:1', 'not-an-ip']) assert.equal(isBlockedAddress(blocked), true, blocked)
  for (const open of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) assert.equal(isBlockedAddress(open), false, open)
})

test('assertPublicUrl: protocol, IP literals, localhost and resolved names', async () => {
  await assert.rejects(assertPublicUrl('file:///etc/passwd'))
  await assert.rejects(assertPublicUrl('ftp://example.com/x'))
  await assert.rejects(assertPublicUrl('http://127.0.0.1:8080/x'))
  await assert.rejects(assertPublicUrl('http://[::1]/x'))
  await assert.rejects(assertPublicUrl('http://169.254.169.254/latest/meta-data'))
  await assert.rejects(assertPublicUrl('http://localhost/x'))
  await assert.rejects(assertPublicUrl('http://printer.localhost/x'))
  await assert.rejects(assertPublicUrl('http://intranet.example/x', { lookup: async () => [{ address: '10.0.0.5', family: 4 }] }))
  await assert.rejects(assertPublicUrl('http://mixed.example/x', { lookup: async () => [{ address: '93.184.216.34', family: 4 }, { address: '192.168.0.2', family: 4 }] }))
  await assert.rejects(assertPublicUrl('http://gone.example/x', { lookup: async () => { throw new Error('ENOTFOUND') } }))
  await assertPublicUrl('https://example.com/a.png', { lookup: PUBLIC })
  await assertPublicUrl('http://93.184.216.34/a.png')
})

test('guardedFetch checks every redirect hop and limits the hops', async () => {
  const calls = []
  const redirecting = (map) => async (url, options) => {
    calls.push([url, options.redirect])
    const next = map[url]
    return next ? { status: 302, headers: new Headers({ location: next }), body: null } : { status: 200, headers: new Headers(), body: null }
  }
  const check = (url) => assertPublicUrl(url, { lookup: PUBLIC })
  const ok = await guardedFetch('https://a.example/x', redirecting({ 'https://a.example/x': '/y' }), {}, { check })
  assert.equal(ok.status, 200)
  assert.deepEqual(calls, [['https://a.example/x', 'manual'], ['https://a.example/y', 'manual']])
  calls.length = 0
  await assert.rejects(guardedFetch('https://a.example/x', redirecting({ 'https://a.example/x': 'http://169.254.169.254/latest' }), {}, { check }), /blocked/)
  assert.equal(calls.length, 1, 'the metadata address was never requested')
  const loop = { 'https://a.example/x': 'https://a.example/y', 'https://a.example/y': 'https://a.example/x' }
  await assert.rejects(guardedFetch('https://a.example/x', redirecting(loop), {}, { check }), /too many/)
})

test('fetchHtmlRemote refuses loopback, metadata and redirects into them without fetching', async () => {
  const requested = []
  const fetch = async (url) => {
    requested.push(url)
    if (url === 'https://cdn.example/redir.png') return { status: 302, headers: new Headers({ location: 'http://127.0.0.1:9/secret.png' }), body: null }
    return { ok: true, status: 200, headers: new Headers({ 'content-type': 'image/png' }), body: { getReader: () => ({ read: async () => ({ done: true }) }) } }
  }
  const checkUrl = (url) => assertPublicUrl(url, { lookup: PUBLIC })
  const results = await fetchHtmlRemote([
    { url: 'http://127.0.0.1:9/a.png', kind: 'image' },
    { url: 'http://169.254.169.254/latest/meta-data', kind: 'css' },
    { url: 'https://cdn.example/redir.png', kind: 'image' },
    { url: 'https://cdn.example/ok.png', kind: 'image' },
  ], { fetch, checkUrl })
  assert.deepEqual(results.map((item) => item.ok), [false, false, false, true])
  assert.deepEqual(requested, ['https://cdn.example/redir.png', 'https://cdn.example/ok.png'])
  // The default check also refuses without any injected lookup.
  const direct = await fetchHtmlRemote([{ url: 'http://127.0.0.1:9/a.png', kind: 'image' }], { fetch })
  assert.equal(direct[0].ok, false)
  assert.equal(requested.length, 2)
})

test('allowLoopback (test harness) lets only loopback through', async () => {
  await assertPublicUrl('http://127.0.0.1:8080/x', { allowLoopback: true })
  await assertPublicUrl('http://localhost:8080/x', { allowLoopback: true })
  await assert.rejects(assertPublicUrl('http://169.254.169.254/x', { allowLoopback: true }))
  await assert.rejects(assertPublicUrl('http://10.0.0.1/x', { allowLoopback: true }))
})
