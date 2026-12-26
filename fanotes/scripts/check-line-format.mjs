// The block buttons of the formatting bar (headings, lists, quote): the caret stays at its letter (it selected the whole line, and
// the next key replaced it), a second press takes the format off, lists keep their levels, tables, code and ink anchors stay.
// Run: node scripts/check-line-format.mjs
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { noFileWatcher } from './lib/vite-no-watch.mjs'

const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false }, plugins: [noFileWatcher()] })
let failed = 0
const test = (name, body) => { try { body(); console.log(`PASS  ${name}`) } catch (error) { failed += 1; console.log(`FAIL  ${name}\n      ${String(error?.message ?? error).split('\n').slice(0, 12).join('\n      ')}`) } }
try {
  const { formatTextFieldText } = await vite.ssrLoadModule('/src/lib/noteTextFieldFormat.ts')
  // `|` marks the caret, `[` and `]` a selection.
  const run = (marked, action) => {
    const start = marked.search(/[¦«]/u)
    const plain = marked.replace(/[¦«»]/gu, '')
    const end = marked.includes('»') ? marked.indexOf('»') - 1 : start
    const out = formatTextFieldText(plain, start, end, action)
    return out.start === out.end ? `${out.text.slice(0, out.start)}¦${out.text.slice(out.start)}` : `${out.text.slice(0, out.start)}«${out.text.slice(out.start, out.end)}»${out.text.slice(out.end)}`
  }
  const is = (from, action, to) => assert.equal(run(from, action), to)
  test('the caret stays where it was', () => {
    is('Titel¦', 'heading1', '# Titel¦')
    is('Ti¦tel', 'bulletList', '- Ti¦tel')
    is('¦Titel', 'quote', '> ¦Titel')
    is('¦', 'checklist', '- [ ] ¦')
    is('a\nTi¦tel\nb', 'numberedList', 'a\n1. Ti¦tel\nb')
  })
  test('a selection stays on the same words', () => {
    is('ein «Wort» hier', 'bulletList', '- ein «Wort» hier')
    is('«a\n»b', 'bulletList', '- «a\n»b')
  })
  test('pressing it again takes it off, another one replaces it', () => {
    is('## Titel¦', 'heading2', 'Titel¦')
    is('## Titel¦', 'heading3', '### Titel¦')
    is('- a¦', 'bulletList', 'a¦')
    is('- [x] a¦', 'checklist', 'a¦')
    is('«- a\n- b»', 'bulletList', '«a\nb»')
    is('«- a\nb»', 'bulletList', '- «a\n- b»')
    is('> a¦', 'quote', 'a¦')
    is('- a¦', 'checklist', '- [ ] a¦')
  })
  test('a list keeps its levels', () => {
    is('«- a\n  - b\n  - c\n    - d\n- e»', 'numberedList', '1. «a\n   1. b\n   2. c\n      1. d\n2. e»')
    is('«1. a\n   1. b\n2. c»', 'bulletList', '- «a\n  - b\n- c»')
    is('- a\n  - b¦', 'checklist', '- a\n  - [ ] b¦')
  })
  test('empty lines, tables, code and ink anchors stay as they are', () => {
    is('«a\n\nb»', 'numberedList', '1. «a\n\n2. b»')
    is('«a\n| x | y |\n| --- | --- |\n| 1 | 2 |\nb»', 'bulletList', '- «a\n| x | y |\n| --- | --- |\n| 1 | 2 |\n- b»')
    is('«a\n```\ncode\n```\nb»', 'quote', '> «a\n```\ncode\n```\n> b»')
    is('«a\n<!-- fanotes-ink:abc -->\nb»', 'heading1', '# «a\n<!-- fanotes-ink:abc -->\n# b»')
  })
} finally { await vite.close() }
if (failed) process.exit(1)
