// Rich-paste HTML to Markdown: hard breaks survive and pasted text never turns into block syntax.
// Run: node scripts/check-html-paste.mjs
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { createServer } from 'vite'
import { noFileWatcher } from './lib/vite-no-watch.mjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
const { DOMParser: XmlDomParser } = require('@xmldom/xmldom')
// The conversion only reads elements, attributes and text, which a lenient XML DOM covers for well-formed snippets.
globalThis.DOMParser = class {
  parseFromString(html) {
    const doc = new XmlDomParser({ onError() {} }).parseFromString(`<html><body>${html}</body></html>`, 'text/html')
    doc.body = doc.documentElement.getElementsByTagName('body')[0]
    return doc
  }
}
const proto = Object.getPrototypeOf(new XmlDomParser().parseFromString('<a/>', 'text/xml').documentElement)
const elementProto = Object.getPrototypeOf(proto) && proto
elementProto.append ??= function append(...nodes) { for (const node of nodes) this.appendChild(node) }
// Tag-name selectors only, which is all the table conversion uses.
elementProto.querySelectorAll ??= function querySelectorAll(tag) { return Array.from(this.getElementsByTagName(tag)) }
elementProto.querySelector ??= function querySelector(tag) { return this.querySelectorAll(tag)[0] ?? null }
Object.defineProperty(elementProto, 'children', { configurable: true, get() { return Array.from(this.childNodes).filter((node) => node.nodeType === 1) } })

const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false }, plugins: [noFileWatcher()] })
let failed = 0
const test = async (name, body) => {
  try { await body(); console.log(`PASS  ${name}`) } catch (error) { failed += 1; console.log(`FAIL  ${name}\n      ${String(error?.stack ?? error).split('\n').slice(0, 6).join('\n      ')}`) }
}
try {
  const { htmlToMarkdown } = await vite.ssrLoadModule('/src/lib/htmlToMarkdown.ts')
  const tableDom = await vite.ssrLoadModule('/src/lib/markdownTableDom.ts')
  await test('a <br> becomes a Markdown hard break', () => {
    assert.equal(htmlToMarkdown('<p><b>Titel</b><br/>Zeile eins<br/>Zeile zwei</p>'), '**Titel**  \nZeile eins  \nZeile zwei')
    assert.equal(htmlToMarkdown('<p><i>a</i><br/><br/>b</p>'), '*a*\n\nb')
  })
  await test('a copied checklist keeps its ticks', () => {
    assert.equal(htmlToMarkdown('<ul><li><input type="checkbox" checked="checked"/> fertig</li><li><input type="checkbox"/> offen<ul><li><input type="checkbox" checked="checked"/> innen</li></ul></li><li>ohne<ul><li><input type="checkbox"/> x</li></ul></li></ul>'), '- [x] fertig\n- [ ] offen\n  - [x] innen\n- ohne\n  - [ ] x')
    assert.equal(htmlToMarkdown('<ul><li role="checkbox" aria-checked="true"><p>Docs</p></li></ul>'), '- [x] Docs')
  })
  await test('line starts that look like Markdown blocks are escaped', () => {
    assert.equal(htmlToMarkdown('<p><b>x</b></p><p>1. Januar 2026</p><p># 5 Tipps</p><p>- kein Punkt</p><p>---</p><p>2026</p>'), '**x**\n\n1\\. Januar 2026\n\n\\# 5 Tipps\n\n\\- kein Punkt\n\n\\---\n\n2026')
    assert.equal(htmlToMarkdown('<p><b>x</b><br/>3) drei</p>'), '**x**  \n3\\) drei')
  })
  await test('a pasted <pre> with backtick runs gets a longer fence', () => {
    assert.equal(htmlToMarkdown('<pre>a\n```\nb</pre>'), '````\na\n```\nb\n````')
    assert.equal(htmlToMarkdown('<pre>x ````` y</pre>'), '``````\nx ````` y\n``````')
    assert.equal(htmlToMarkdown('<pre>plain `tick`</pre>'), '```\nplain `tick`\n```')
  })
  await test('an HTML table keeps every column past 20', () => {
    const { htmlTableToMarkdown } = tableDom
    const cells = (tag) => Array.from({ length: 30 }, (_, i) => `<${tag}>c${i}</${tag}>`).join('')
    const md = htmlTableToMarkdown(`<table><tr>${cells('th')}</tr><tr>${cells('td')}</tr></table>`)
    assert.ok(md, 'table converts')
    assert.equal(md.split('\n')[0].split('|').length - 2, 30)
    assert.ok(md.includes('c29'))
  })
  await test('adjacent runs of one format are joined (Word and web pages split a bold stretch into elements)', () => {
    assert.equal(htmlToMarkdown('<p><b>a</b><b>b</b> c</p>'), '**ab** c')
    assert.equal(htmlToMarkdown('<p><b><span>Fett</span></b><b><span>er</span></b></p>'), '**Fetter**')
    assert.equal(htmlToMarkdown('<p><b><i>a</i></b><b><i>b</i></b></p>'), '***ab***')
    assert.equal(htmlToMarkdown('<p><i>a</i><i>b</i> <s>c</s><s>d</s></p>'), '*ab* ~~cd~~')
    assert.equal(htmlToMarkdown('<p><b>a</b> <b>b</b></p>'), '**a** **b**')
    assert.equal(htmlToMarkdown('<p><b>a</b><i>b</i></p>'), '**a***b*')
    assert.equal(htmlToMarkdown('<p>*<b>a</b>*<b>b</b></p>'), '\\***a**\\***b**')
  })
  await test('one copied spreadsheet cell is not turned into a table', () => {
    assert.equal(tableDom.htmlTableToMarkdown('<table><tr><td>42</td></tr></table>'), null)
    assert.equal(htmlToMarkdown('<table><tr><td>42</td></tr></table>'), null)
    assert.ok(tableDom.htmlTableToMarkdown('<table><tr><td>a</td><td>b</td></tr></table>'), 'a row of two cells stays a table')
  })
  await test('a rowspan keeps the cells of the rows below in their own columns', () => {
    assert.equal(
      tableDom.htmlTableToMarkdown('<table><tr><td rowspan="2">a</td><td>b</td></tr><tr><td>c</td></tr></table>'),
      '| a | b |\n| --- | --- |\n|  | c |',
    )
    assert.equal(
      tableDom.htmlTableToMarkdown('<table><tr><td>h1</td><td>h2</td><td>h3</td></tr><tr><td>x</td><td rowspan="2">y</td><td>z</td></tr><tr><td>p</td><td>q</td></tr></table>'),
      '| h1 | h2 | h3 |\n| --- | --- | --- |\n| x | y | z |\n| p |  | q |',
    )
  })
  await test('adjacent bold runs in a table cell are joined', () => {
    assert.equal(tableDom.htmlTableToMarkdown('<table><tr><td><b>a</b><b>b</b></td><td>x</td></tr><tr><td>1</td><td>2</td></tr></table>'), '| **ab** | x |\n| --- | --- |\n| 1 | 2 |')
  })
  await test('real headings and lists are still produced', () => {
    assert.equal(htmlToMarkdown('<h2># Eins</h2>'), '## \\# Eins')
    assert.equal(htmlToMarkdown('<ul><li><b>a</b></li><li>b</li></ul>'), '- **a**\n- b')
  })
} finally {
  await vite.close()
}
if (failed) process.exit(1)
