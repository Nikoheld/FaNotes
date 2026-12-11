// "Als Notiz übernehmen" for an opened .html file: the page converter (src/lib/htmlToMarkdown.ts htmlDocumentToMarkdown)
// and the picture handling around it (src/lib/htmlFile.ts htmlFileToMarkdown). Node only, no Electron.
// Run: node scripts/check-html-file-convert.mjs
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { createServer } from 'vite'
import { noFileWatcher } from './lib/vite-no-watch.mjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
const { DOMParser: XmlDomParser } = require('@xmldom/xmldom')
// The conversion only reads elements, attributes and text, which a lenient XML DOM covers for well-formed pages.
globalThis.DOMParser = class {
  parseFromString(html) {
    const source = /^\s*(?:<!DOCTYPE[^>]*>\s*)?<html[\s>]/iu.test(html) ? html.replace(/^\s*<!DOCTYPE[^>]*>/iu, '') : `<html><body>${html}</body></html>`
    const doc = new XmlDomParser({ onError() {} }).parseFromString(source, 'text/html')
    doc.body = doc.documentElement.getElementsByTagName('body')[0]
    return doc
  }
}
const proto = Object.getPrototypeOf(new XmlDomParser().parseFromString('<a/>', 'text/xml').documentElement)
proto.append ??= function append(...nodes) { for (const node of nodes) this.appendChild(node) }
proto.querySelectorAll ??= function querySelectorAll(tag) { return Array.from(this.getElementsByTagName(tag)) }
proto.querySelector ??= function querySelector(tag) { return this.querySelectorAll(tag)[0] ?? null }
const { XMLSerializer } = require('@xmldom/xmldom')
Object.defineProperty(proto, 'outerHTML', { configurable: true, get() { return new XMLSerializer().serializeToString(this) } })
Object.defineProperty(proto, 'children', { configurable: true, get() { return Array.from(this.childNodes).filter((node) => node.nodeType === 1) } })

const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false }, plugins: [noFileWatcher()] })
let failed = 0
const test = async (name, body) => {
  try { await body(); console.log(`PASS  ${name}`) } catch (error) { failed += 1; console.log(`FAIL  ${name}\n      ${String(error?.stack ?? error).split('\n').slice(0, 6).join('\n      ')}`) }
}

const PAGE = `<!DOCTYPE html><html><head><title>Kurs</title><style>p { color: red }</style><script>window.pwned = 1</script></head>
<body>
<h1>Photosynthese</h1>
<p>Pflanzen bilden <b>Zucker</b> und <i>Sauerstoff</i>, siehe <a href="https://example.org/a b">Quelle</a>.</p>
<h2>Ablauf</h2>
<ul><li>Licht</li><li>Wasser<ul><li>aus der Wurzel</li></ul></li></ul>
<ol><li>eins</li><li>zwei</li></ol>
<table><tr><th>Stoff</th><th>Menge</th></tr><tr><td>CO2</td><td>6</td></tr></table>
<pre>x = 1
y = 2</pre>
<p>Inline <code>code()</code> hier.</p>
<p><img src="bilder/blatt.png" alt="Blatt"/></p>
<p>Text vor <img src="https://cdn.example.org/remote.png" alt="Fern"/> und danach.</p>
<p><img src="data:image/png;base64,iVBORw0KGgo=" alt="Eingebettet"/></p>
<p><a href="javascript:alert(1)">kein Link</a> <img src="../../../etc/x.png" alt="draussen"/></p>
<script>document.write('nope')</script>
</body></html>`

try {
  const { htmlDocumentToMarkdown } = await vite.ssrLoadModule('/src/lib/htmlToMarkdown.ts')
  const { htmlFileToMarkdown, htmlLocalTarget, isHtmlFilePath } = await vite.ssrLoadModule('/src/lib/htmlFile.ts')

  await test('a page converts headings, lists, tables, links, bold, italic and code; head and scripts never reach the note', () => {
    const markdown = htmlDocumentToMarkdown(PAGE)
    assert.match(markdown, /^# Photosynthese$/mu)
    assert.match(markdown, /^## Ablauf$/mu)
    assert.ok(markdown.includes('Pflanzen bilden **Zucker** und *Sauerstoff*, siehe [Quelle](https://example.org/a%20b).'), markdown)
    assert.match(markdown, /^- Licht\n- Wasser\n {2}- aus der Wurzel$/mu)
    assert.match(markdown, /^1\. eins\n2\. zwei$/mu)
    assert.match(markdown, /^\| Stoff \| Menge \|$/mu)
    assert.match(markdown, /^\| CO2 \| 6 \|$/mu)
    assert.ok(markdown.includes('```\nx = 1\ny = 2\n```'), markdown)
    assert.ok(markdown.includes('Inline `code()` hier.'))
    assert.ok(!/pwned|document\.write|color: red|Kurs/u.test(markdown), 'no head, style or script text')
    assert.ok(markdown.includes('kein Link') && !markdown.includes('javascript:'), 'a javascript: link stays text')
  })

  await test('plain text pages convert too (unlike rich paste, which needs formatting)', () => {
    assert.equal(htmlDocumentToMarkdown('<p>nur Text</p><p>zweiter Absatz</p>'), 'nur Text\n\nzweiter Absatz')
  })

  await test('pictures: next to the page and embedded ones are stored, remote ones stay links, nothing leaves the vault', async () => {
    const stored = []
    const api = { storeImage: async (source) => { stored.push(source); return { relativePath: `.fanotes/assets/html/${stored.length}.png` } } }
    const markdown = await htmlFileToMarkdown(PAGE, 'Bio/Kurs.html', api, null)
    assert.deepEqual(stored, [{ path: 'Bio/bilder/blatt.png' }, { dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }])
    assert.match(markdown, /^!\[Blatt\]\(\/\.fanotes\/assets\/html\/1\.png\)$/mu, 'a stored picture stands on its own line')
    assert.match(markdown, /^!\[Eingebettet\]\(\/\.fanotes\/assets\/html\/2\.png\)$/mu)
    assert.match(markdown, /^Text vor \[Fern\]\(https:\/\/cdn\.example\.org\/remote\.png\) und danach\.$/mu, 'a remote picture that was not loaded is a link, not an image')
    assert.ok(markdown.includes('draussen') && !markdown.includes('etc/x.png'), 'a path above the vault root is dropped')
  })

  await test('a remote picture that was loaded once is stored like a local one', async () => {
    const stored = []
    const api = { storeImage: async (source) => { stored.push(source); return { relativePath: '.fanotes/assets/html/r.png' } } }
    const remote = new Map([['https://cdn.example.org/remote.png', { url: 'https://cdn.example.org/remote.png', ok: true, dataUrl: 'data:image/png;base64,AAAA' }]])
    const markdown = await htmlFileToMarkdown('<p>Text vor <img src="https://cdn.example.org/remote.png" alt="Fern"/> und danach.</p>', 'Kurs.html', api, remote)
    assert.deepEqual(stored, [{ dataUrl: 'data:image/png;base64,AAAA' }])
    assert.equal(markdown, 'Text vor\n\n![Fern](/.fanotes/assets/html/r.png)\n\nund danach.')
  })

  await test('a picture that cannot be stored keeps its alt text', async () => {
    const api = { storeImage: async () => { throw new Error('gone') } }
    assert.equal(await htmlFileToMarkdown('<p><img src="a.png" alt="Alt"/></p>', 'x.html', api, null), 'Alt')
  })

  await test('relative references resolve beside the page and never into .fanotes or above the root', () => {
    assert.equal(htmlLocalTarget('img/a%20b.png?x=1#y', 'A/B/page.html'), 'A/B/img/a b.png')
    assert.equal(htmlLocalTarget('../c.css', 'A/B/page.html'), 'A/c.css')
    assert.equal(htmlLocalTarget('/root.png', 'A/page.html'), 'root.png')
    assert.equal(htmlLocalTarget('../../x.png', 'A/page.html'), null)
    assert.equal(htmlLocalTarget('/.fanotes/config.json', 'page.html'), null)
    assert.equal(htmlLocalTarget('file:///etc/passwd', 'page.html'), null)
    assert.equal(htmlLocalTarget('//host/x.png', 'page.html'), null)
    assert.equal(isHtmlFilePath('A/x.HTM'), true)
    assert.equal(isHtmlFilePath('A/x.md'), false)
  })
  await test('launch arguments: .html/.htm paths (plain, file://, relative), options and other files ignored', () => {
    const open = require('../electron/fanote-open.cjs')
    assert.deepEqual(open.parseHtmlLaunchArguments(['/opt/fanotes', '--ozone-platform=x11', 'a b.html', 'file:///tmp/x%20y.HTM', 'n.fanote', 'x.md', '/t/.html'], { cwd: '/home/u' }), ['/home/u/a b.html', '/tmp/x y.HTM'])
    assert.deepEqual(open.parseHtmlLaunchArguments(['https://x/a.html', 'http://x/b.htm', 'ftp://x/c.html', '/t/ok.html'], { cwd: '/home/u' }), ['/t/ok.html'], 'URLs are not files')
    assert.deepEqual(open.parseLaunchArguments(['a.html']).open, [], 'a page is never taken for a .fanote note')
  })

  await test('pictures inside a link or emphasis are never cut apart; a linked picture moves as one unit', async () => {
    const api = { storeImage: async () => ({ relativePath: 'a.png' }) }
    const convert = (html) => htmlFileToMarkdown(html, 'Kurs.html', api, null)
    assert.equal(await convert('<p><a href="https://x/"><img src="a.png" alt="Logo"/></a></p>'), '[![Logo](/a.png)](https://x/)')
    assert.equal(await convert('<p>Vor <a href="https://x/"><img src="a.png" alt="Logo"/></a> nach</p>'), 'Vor\n\n[![Logo](/a.png)](https://x/)\n\nnach')
    assert.equal(await convert('<p>Hello <b><img src="a.png" alt="x"/></b> world</p>'), 'Hello **![x](/a.png)** world')
    assert.equal(await convert('<p><a href="https://x/">Text <img src="a.png" alt="x"/> mehr</a></p>'), '[Text ![x](/a.png) mehr](https://x/)')
    assert.equal(await convert('<p>Vor <img src="a.png" alt="x"/> nach</p>'), 'Vor\n\n![x](/a.png)\n\nnach')
  })

  await test('page bytes: the declared charset is honoured, UTF-8 and BOMs as for text files', () => {
    const { decodeHtmlBytes } = require('../electron/text-decode.cjs')
    assert.equal(decodeHtmlBytes(Buffer.from('<meta charset="iso-8859-1"><p>\xe4</p>', 'latin1')), '<meta charset="iso-8859-1"><p>ä</p>')
    assert.equal(decodeHtmlBytes(Buffer.from('<p>ä</p>')), '<p>ä</p>')
    assert.equal(decodeHtmlBytes(Buffer.from('<meta charset="nonsense-x"><p>ok</p>')), '<meta charset="nonsense-x"><p>ok</p>')
  })
} finally {
  await vite.close()
}
if (failed) {
  console.log(`${failed} failed`)
  process.exit(1)
}
console.log('html file convert: all passed')
