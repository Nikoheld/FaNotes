// The public developer reference for the note file format (public/developers/fanote-format/): safe under the site
// CSP, links resolve, and the example note, the two sample readers and the blocks the page shows agree.
// The example itself is rebuilt with the app's writer by fanotes/scripts/check-fanote-dev-example.mjs.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const publicDir = join(root, 'public')
const pageDir = join(publicDir, 'developers', 'fanote-format')
const PAGE = 'developers/fanote-format/index.html'
const html = readFileSync(join(publicDir, PAGE), 'utf8')
const unescape = (text) => text.replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&quot;/gu, '"').replace(/&amp;/gu, '&')
const block = (id) => {
  const match = new RegExp(`<code id="${id}">([\\s\\S]*?)</code>`, 'u').exec(html)
  assert.ok(match, `<code id="${id}"> exists`)
  return unescape(match[1])
}
const example = new Uint8Array(readFileSync(join(pageDir, 'example.fanote')))
const hasPython = spawnSync('python3', ['--version']).status === 0

const runReaders = () => {
  const out = mkdtempSync(join(tmpdir(), 'fanote-readers-'))
  try {
    const node = spawnSync(process.execPath, [join(pageDir, 'read-fanote.mjs'), join(pageDir, 'example.fanote'), join(out, 'js')], { encoding: 'utf8' })
    assert.equal(node.status, 0, node.stderr)
    const result = { node: node.stdout, nodeSvg: readFileSync(join(out, 'js-1.svg'), 'utf8') }
    if (hasPython) {
      const python = spawnSync('python3', ['-I', join(pageDir, 'read_fanote.py'), join(pageDir, 'example.fanote'), join(out, 'py')], { encoding: 'utf8' })
      assert.equal(python.status, 0, python.stderr)
      Object.assign(result, { python: python.stdout, pythonSvg: readFileSync(join(out, 'py-1.svg'), 'utf8') })
    }
    return result
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

test('the page works under the site CSP: no inline script or style, nothing from other origins', () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>/gu)].map((match) => match[1])
  for (const attributes of scripts) assert.ok(/type="application\/ld\+json"/u.test(attributes) || /\bsrc="\/[^"]+"/u.test(attributes), attributes)
  assert.doesNotMatch(html, /<style\b/u)
  assert.doesNotMatch(html, /\sstyle=/u)
  assert.doesNotMatch(html, /\son[a-z]+=/u)
  for (const [, target] of html.matchAll(/\bsrc="([^"]+)"/gu)) assert.ok(target.startsWith('/'), `resource ${target}`)
  for (const [, target] of html.matchAll(/<link [^>]*href="([^"]+)"/gu)) assert.ok(target.startsWith('/') || target.startsWith('https://fanotes.fasrv.ch/'), `link ${target}`)
  for (const [, target] of html.matchAll(/<a [^>]*href="([^"]+)"/gu)) {
    assert.ok(target.startsWith('/') || target.startsWith('#') || target.startsWith('https://github.com/Nikoheld/FaNotes'), `anchor ${target}`)
  }
  assert.doesNotMatch(html, /<meta name="robots"/u, 'the reference is meant to be found')
})

test('internal links, downloads and anchors resolve', () => {
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/gu)].map((match) => match[1]))
  for (const [, target] of html.matchAll(/\b(?:href|src)="([^"]+)"/gu)) {
    if (target.startsWith('https://')) continue
    if (target.startsWith('#')) {
      assert.ok(ids.has(target.slice(1)), `anchor ${target}`)
      continue
    }
    const url = new URL(target, 'https://fanotes.fasrv.ch/developers/fanote-format/')
    const rel = url.pathname.endsWith('/') ? `${url.pathname.slice(1)}index.html` : url.pathname.slice(1)
    assert.ok(existsSync(join(publicDir, decodeURIComponent(rel))), `link ${target}`)
  }
})

test('the page is accessible and lists every section in its contents', () => {
  assert.equal((html.match(/<h1\b/gu) ?? []).length, 1)
  assert.match(html, /<a class="skip-link" href="#main">/u)
  assert.match(html, /<main id="main"/u)
  for (const img of html.match(/<img\b[^>]*>/gu)) {
    assert.match(img, /\balt="/u, img)
    assert.match(img, /\bwidth="\d+"/u, img)
    assert.match(img, /\bheight="\d+"/u, img)
  }
  for (const table of html.match(/<table>[\s\S]*?<\/table>/gu)) {
    assert.match(table, /<caption>/u)
    assert.match(table, /<th scope="col">/u)
  }
  const toc = /<nav class="devdoc-toc"[\s\S]*?<\/nav>/u.exec(html)[0]
  const sections = [...html.matchAll(/<section id="([^"]+)" aria-labelledby="([^"]+)">/gu)]
  assert.ok(sections.length >= 12)
  for (const [, id, label] of sections) {
    assert.ok(toc.includes(`href="#${id}"`), `contents link to #${id}`)
    assert.ok(html.includes(`id="${label}"`), `heading #${label}`)
  }
  for (const pre of html.match(/<pre\b[^>]*>/gu)) assert.match(pre, /tabindex="0" aria-label="[^"]+"/u, 'scrollable code blocks can be focused and are named')
})

test('the home page footer and the sitemap link the page', () => {
  assert.ok(readFileSync(join(publicDir, 'index.html'), 'utf8').includes('<a href="/developers/fanote-format/">'))
  assert.ok(readFileSync(join(publicDir, 'sitemap.xml'), 'utf8').includes('<loc>https://fanotes.fasrv.ch/developers/fanote-format/</loc>'))
})

test('the example is a small .fanote that starts like every FaNotes archive', () => {
  assert.ok(example.length < 100 * 1024, `${example.length} bytes`)
  assert.deepEqual([...example.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04])
  assert.equal(new TextDecoder().decode(example.subarray(30, 30 + 40)), 'mimetypeapplication/vnd.fasrv.fanote+zip')
})

test('the code on the page is the code of the downloadable readers', () => {
  assert.equal(block('source-js'), readFileSync(join(pageDir, 'read-fanote.mjs'), 'utf8').trimEnd())
  assert.equal(block('source-py'), readFileSync(join(pageDir, 'read_fanote.py'), 'utf8').trimEnd())
})

test('the manifest and picture record on the page are the example archive\'s own', async () => {
  const reader = await import(pathToFileURL(join(pageDir, 'read-fanote.mjs')).href)
  const files = await reader.unzip(example)
  const manifest = new TextDecoder().decode(files.get('manifest.json'))
  assert.equal(block('example-manifest'), manifest.trimEnd())
  const record = JSON.parse(block('example-picture'))
  assert.equal(new TextDecoder().decode(files.get(`pictures/${record.id}.json`)).trimEnd(), block('example-picture'))
  const parsed = JSON.parse(manifest)
  assert.equal(parsed.kind, 'famd')
  assert.equal(parsed.preview.stale, false)
  for (const name of Object.keys(parsed.entries)) assert.ok(files.has(name), name)
})

test('the JavaScript reader runs against the example and prints what the page shows', () => {
  const result = runReaders()
  assert.match(result.node, /^kind famd, "Example page", 1 sheet\(s\)\nnote\.famd: 900 x \d+ sheet px, 4 strokes, 4 folded in collapsed sections\n$/u)
  assert.ok(block('reader-output-text').startsWith(`$ node read-fanote.mjs example.fanote\n${result.node}`))
  assert.equal(result.nodeSvg, readFileSync(join(pageDir, 'example-sheet-1.svg'), 'utf8'))
  const height = /viewBox="0 0 900 (\d+)"/u.exec(result.nodeSvg)[1]
  assert.ok(html.includes(`example-sheet-1.svg" width="900" height="${height}"`))
})

test('the Python reader runs against the example and gives the same output', { skip: !hasPython && 'python3 is not installed' }, () => {
  const result = runReaders()
  assert.equal(result.python, result.node)
  assert.equal(result.pythonSvg, result.nodeSvg)
  assert.ok(block('reader-output-text').endsWith(`$ python3 read_fanote.py example.fanote\n${result.python}`.trimEnd()))
})
