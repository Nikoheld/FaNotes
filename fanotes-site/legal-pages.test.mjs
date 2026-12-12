// The public FaNotes privacy policy and account-deletion pages: served at the bare path, bilingual, safe under the site CSP.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createServer, get } from 'node:http'
import { dirname, join, normalize, resolve, sep } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { CLEAN_PAGES, cleanPageFile, isLimitedPublicPath } from './public-http.mjs'

const root = dirname(fileURLToPath(import.meta.url))
const publicDir = join(root, 'public')
const read = (rel) => readFileSync(join(publicDir, rel), 'utf8')
const PAGES = [
  { path: '/privacy', file: 'privacy/index.html', canonical: 'https://fanotes.fasrv.ch/privacy/', de: '12. Dezember 2026', en: '12 December 2026' },
  { path: '/delete-account', file: 'delete-account/index.html', canonical: 'https://fanotes.fasrv.ch/delete-account/', de: '1. Dezember 2026', en: '1 December 2026' },
]

// Serves public/ the way server.mjs does for these paths: the same helper maps the bare path to its index.html.
const serve = async () => {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://localhost')
    const requested = cleanPageFile(pathname) ?? (pathname.endsWith('/') ? `${pathname.slice(1)}index.html` : pathname.slice(1))
    const candidate = resolve(publicDir, normalize(requested))
    if (!candidate.startsWith(`${publicDir}${sep}`) || !existsSync(candidate) || !statSync(candidate).isFile()) {
      response.writeHead(404)
      response.end()
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(readFileSync(candidate))
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  return server
}
const fetchPage = (port, path) => new Promise((resolveFetch, reject) => {
  get({ host: '127.0.0.1', port, path }, (response) => {
    const chunks = []
    response.on('data', (chunk) => chunks.push(chunk))
    response.on('end', () => resolveFetch({ status: response.statusCode, type: response.headers['content-type'], body: Buffer.concat(chunks).toString('utf8') }))
  }).on('error', reject)
})

test('/privacy and /delete-account answer 200 with and without the trailing slash', async () => {
  assert.deepEqual([...CLEAN_PAGES], PAGES.map((page) => page.path))
  const server = await serve()
  try {
    for (const { path, file } of PAGES) {
      for (const variant of [path, `${path}/`]) {
        const answer = await fetchPage(server.address().port, variant)
        assert.equal(answer.status, 200, variant)
        assert.match(answer.type, /^text\/html/u)
        assert.equal(answer.body, read(file), variant)
      }
    }
    assert.equal((await fetchPage(server.address().port, '/privacy-x')).status, 404)
  } finally {
    server.close()
  }
})

test('server.mjs maps the clean paths with the shared helper and the limiter covers them', () => {
  assert.match(readFileSync(join(root, 'server.mjs'), 'utf8'), /cleanPageFile\(decoded\)/u)
  assert.equal(cleanPageFile('/privacy'), 'privacy/index.html')
  assert.equal(cleanPageFile('/delete-account'), 'delete-account/index.html')
  assert.equal(cleanPageFile('/privacy/../x'), null)
  assert.equal(cleanPageFile('/'), null)
  for (const { path } of PAGES) {
    assert.equal(isLimitedPublicPath(path), true)
    assert.equal(isLimitedPublicPath(`${path}/`), true)
  }
})

test('both pages are bilingual, dated and carry the SEO basics', () => {
  const titles = new Set()
  for (const { file, canonical, de, en } of PAGES) {
    const html = read(file)
    assert.match(html, /<html lang="de"/u)
    assert.match(html, /<section id="english" lang="en">/u)
    assert.ok(html.includes(`Stand: ${de}`), `${file} German date`)
    assert.ok(html.includes(`As of: ${en}`), `${file} English date`)
    assert.ok(html.includes('href="#english"') && html.includes('Deutsche Version'), `${file} language switch`)
    const title = /<title>([^<]+)<\/title>/u.exec(html)?.[1]
    assert.ok(title && !titles.has(title), `${file} unique title`)
    titles.add(title)
    const description = /<meta name="description" content="([^"]*)"/u.exec(html)?.[1]
    assert.ok(description && description.length <= 160, `${file} description length ${description?.length}`)
    assert.equal(/<link rel="canonical" href="([^"]+)"/u.exec(html)?.[1], canonical)
    assert.match(html, /<meta property="og:url" content="[^"]+"/u)
    assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1"/u)
    assert.ok(existsSync(join(publicDir, 'assets/og/fanotes-og.png')))
    const ld = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/u.exec(html)?.[1]
    assert.equal(JSON.parse(ld)['@type'], 'WebPage')
    assert.equal(JSON.parse(ld).url, canonical)
  }
})

test('the only contact is the one already published on the Kanti+ privacy page', () => {
  const published = [...new Set(read('kantiplus/datenschutz/index.html').match(/[\w.+-]+@[\w-]+\.[\w.]+/gu))]
  assert.equal(published.length, 1)
  for (const { file } of PAGES) {
    const found = [...new Set(read(file).match(/[\w.+-]+@[\w-]+\.[\w.]+/gu))]
    assert.deepEqual(found, published, file)
    assert.ok(read(file).includes('Konto und Daten löschen') || read(file).includes('Datenschutzerklärung'))
  }
})

test('the pages work under the site CSP: no inline script or style, no third-party resources', () => {
  for (const { file } of PAGES) {
    const html = read(file)
    const scripts = [...html.matchAll(/<script\b([^>]*)>/gu)].map((match) => match[1])
    for (const attributes of scripts) assert.ok(/type="application\/ld\+json"/u.test(attributes) || /\bsrc="\/[^"]+"/u.test(attributes), `${file}: ${attributes}`)
    assert.doesNotMatch(html, /<style\b/u)
    assert.doesNotMatch(html, /\sstyle=/u)
    assert.doesNotMatch(html, /\son[a-z]+=/u)
    for (const [, target] of html.matchAll(/\b(?:src|href)="([^"]+)"/gu)) {
      assert.ok(target.startsWith('/') || target.startsWith('#') || target.startsWith('mailto:') || target.startsWith('https://fanotes.fasrv.ch/'), `${file} external reference ${target}`)
    }
  }
})

test('internal links and anchors on both pages resolve', () => {
  for (const { file } of PAGES) {
    const html = read(file)
    const ids = new Set([...html.matchAll(/\sid="([^"]+)"/gu)].map((match) => match[1]))
    for (const [, target] of html.matchAll(/\bhref="([^"]+)"/gu)) {
      if (target.startsWith('#')) {
        assert.ok(ids.has(target.slice(1)), `${file} anchor ${target}`)
        continue
      }
      if (target.startsWith('mailto:') || target.startsWith('https://') || target.startsWith('/notes/')) continue
      const url = new URL(target, 'https://fanotes.fasrv.ch')
      const rel = url.pathname.endsWith('/') ? `${url.pathname.slice(1)}index.html` : url.pathname.slice(1)
      assert.ok(existsSync(join(publicDir, rel)) || cleanPageFile(url.pathname) !== null, `${file} link ${target}`)
      if (url.hash) {
        const targetHtml = readFileSync(join(publicDir, existsSync(join(publicDir, rel)) ? rel : cleanPageFile(url.pathname)), 'utf8')
        assert.ok(targetHtml.includes(`id="${url.hash.slice(1)}"`), `${file} fragment ${target}`)
      }
    }
  }
})

test('the home page footer and the sitemap list both pages', () => {
  const home = read('index.html')
  const sitemap = read('sitemap.xml')
  for (const { canonical, path } of PAGES) {
    assert.ok(home.includes(`<a href="${path}/">`), `footer ${path}`)
    assert.ok(sitemap.includes(`<loc>${canonical}</loc>`), `sitemap ${path}`)
  }
})
