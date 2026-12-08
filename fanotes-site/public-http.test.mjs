import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { FAVICON_TARGET, PUBLIC_LIMIT, clientAddress, countsAsDownload, createPublicLimiter, isLimitedPublicPath, publicCacheControl } from './public-http.mjs'

test('only content-hashed assets are immutable', () => {
  for (const name of ['/assets/screens/note-pen.17a30351.800.webp', '/assets/index-Ab12_x-9.js', '/assets/fonts/newsreader-latin-wght.v5-3-0.woff2']) assert.equal(publicCacheControl(name), 'public, max-age=2592000, immutable', name)
  for (const name of ['/assets/fanotes.svg', '/assets/hero-desk.webp', '/assets/app-overview.webp', '/assets/og/fanotes-og.png']) assert.equal(publicCacheControl(name), 'public, max-age=3600', name)
  // Sizes, dimensions and dates look like an 8-character hash but are plain names that can change in place.
  for (const name of ['/assets/fanotes-logo-512.png', '/assets/icon-512x512.png', '/assets/icon-1024x768.png', '/assets/banner-20261128.png', '/assets/kantiplus/assets/hero-1200.webp']) assert.equal(publicCacheControl(name), 'public, max-age=3600', name)
  for (const name of ['/assets/index-BxQ3k-9a.js', '/assets/vendor-D5a8wd9C.js', '/kantiplus/assets/index-abc12x9z.css']) assert.equal(publicCacheControl(name), 'public, max-age=2592000, immutable', name)
})

test('sitemap and robots can be cached and pages stay fresh', () => {
  assert.equal(publicCacheControl('/sitemap.xml'), 'public, max-age=3600')
  assert.equal(publicCacheControl('/robots.txt'), 'public, max-age=3600')
  assert.equal(publicCacheControl('/'), 'no-cache')
  assert.equal(publicCacheControl('/kantiplus/datenschutz/'), 'no-cache')
  assert.equal(publicCacheControl('/assets/fanotes.svg'), 'public, max-age=3600')
})

test('a 256 MiB sync upload on a slow link is allowed 30 minutes', () => {
  const server = readFileSync(new URL('./server.mjs', import.meta.url), 'utf8')
  assert.match(server, /server\.requestTimeout = [^\n]*: 1_800_000/)
  assert.match(server, /server\.headersTimeout = 70_000/)
})

test('the automatic favicon request is not a JSON 404', () => {
  const server = readFileSync(new URL('./server.mjs', import.meta.url), 'utf8')
  assert.equal(FAVICON_TARGET, '/assets/favicon.ico')
  assert.match(server, /pathname === '\/favicon\.ico'/u)
  assert.match(server, /FAVICON_TARGET/u)
})

test('a flood of the public pages is limited and the API is not', () => {
  let clock = 1_000
  const limit = createPublicLimiter({ now: () => clock })
  const hit = (pathname, method = 'GET', ip = '203.0.113.8') => limit({ ip, pathname, method })
  assert.equal(isLimitedPublicPath('/api/v1/sync'), false)
  assert.equal(isLimitedPublicPath('/notes/'), false)
  assert.equal(hit('/api/health'), false)
  assert.equal(hit('/notes/', 'GET'), false)
  assert.equal(hit('/', 'POST'), false)
  assert.equal(hit('/', 'GET', ''), false)
  for (let i = 0; i < PUBLIC_LIMIT; i += 1) assert.equal(hit('/'), false)
  assert.equal(hit('/'), true)
  clock += 10_000
  assert.equal(hit('/'), false)
  assert.equal(clientAddress('203.0.113.8, 10.0.0.1'), '203.0.113.8')
  assert.equal(clientAddress('not an address'), '')
})

test('a malformed percent sequence in a path is a 400, not a release outage', () => {
  const server = readFileSync(new URL('./server.mjs', import.meta.url), 'utf8')
  assert.match(server, /try \{ decoded = decodeURIComponent\(pathname\) \} catch \{ return BAD_PATH \}/u)
  assert.match(server, /filePath === BAD_PATH[\s\S]{0,80}json\(response, 400/u)
})

test('a HEAD request is not counted as a download', () => {
  assert.equal(countsAsDownload('GET'), true)
  assert.equal(countsAsDownload(undefined), true)
  assert.equal(countsAsDownload('HEAD'), false)
})
