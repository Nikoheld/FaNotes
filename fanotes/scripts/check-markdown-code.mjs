import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

try {
  const { maskMarkdownCode } = await server.ssrLoadModule('/src/lib/markdownCode.ts')
  const { backlinksFor, wikilinkTargets, wikiTargetMatchesNote } = await server.ssrLoadModule('/src/lib/backlinks.ts')
  const { parseHashtags } = await server.ssrLoadModule('/src/lib/noteTags.ts')

  const note = [
    'Siehe [[Algebra]] und `[[Physik]]`.',
    '```',
    '[[Chemie]]',
    '```',
    '#Übung und `#geheim`',
    '```css',
    'color: #ff0000',
    '```',
  ].join('\n')
  assert.equal(maskMarkdownCode(note).length, note.length)
  assert.deepEqual(wikilinkTargets(note), ['Algebra'])
  assert.deepEqual(parseHashtags(note), ['übung'])
  const filler = 'Wort '.repeat(20)
  const links = backlinksFor('Mathe/Algebra.md', [
    { path: 'Deutsch/Text.md', content: `\`[[Algebra]]\` ${filler}wirklich [[Algebra]] im Heft.` },
    { path: 'Mathe/Physik.md', content: 'Nur `[[Algebra]]`.' },
  ])
  assert.equal(links.length, 1)
  assert.equal(links[0].path, 'Deutsch/Text.md')
  assert.match(links[0].excerpt, /wirklich \[\[Algebra\]\]/)
  assert.equal(links[0].excerpt.includes('`[[Algebra]]`'), false)
  const pathLinks = backlinksFor('Mathe/Algebra.md', [
    { path: 'Index.md', content: 'Siehe [[Mathe/Algebra]] und [[Mathe/Algebra.md]].' },
    { path: 'Deutsch/Text.md', content: '[[Deutsch/Algebra]] ist ein anderes Fach.' },
    { path: 'Extra.md', content: '[[Algebra.md]]' },
  ])
  assert.deepEqual(pathLinks.map((link) => link.path).sort(), ['Extra.md', 'Index.md'])
  const dotted = `${'İ'.repeat(50)}[[Algebra]] Ende`
  const dottedLinks = backlinksFor('Mathe/Algebra.md', [{ path: 'Deutsch/Text.md', content: dotted }])
  assert.equal(dottedLinks.length, 1)
  assert.match(dottedLinks[0].excerpt, /\[\[Algebra\]\]/)
  // The tablet reads the same file (BacklinksTest.kt): a link names the same note on both.
  const { matches } = JSON.parse(readFileSync(new URL('./fixtures/wiki-link-vectors.json', import.meta.url), 'utf8'))
  for (const { target, path, expected } of matches) assert.equal(wikiTargetMatchesNote(target, path), expected, `${target} -> ${path}`)
  console.log('markdown-code ok')
} finally {
  await server.close()
}
