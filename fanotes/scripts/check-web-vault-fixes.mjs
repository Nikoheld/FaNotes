// Beta8 fixes in the web vault and split pane (pure parts plus wiring checks):
//   - split pane: a board is only shown for the note whose ink was loaded, so A's ink is never saved to B's path
//   - web vault: a free PDF name also respects the `.famd` of a same-stem note; folder rename/move carries PDFs
//   - website viewer: story paragraphs sort by code point like the editor
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })

try {
  // Split pane: path A's document must never be handed to a board that saves for path B.
  const { splitInkBoardFor } = await server.ssrLoadModule('/src/lib/splitInk.ts')
  const loadedA = { path: 'A.md', document: { id: 'ink-a' } }
  assert.equal(splitInkBoardFor(loadedA, 'A.md'), loadedA)
  assert.equal(splitInkBoardFor(loadedA, 'B.md'), null, 'while B loads there is no board holding A strokes')
  assert.equal(splitInkBoardFor(null, 'B.md'), null)
  assert.deepEqual(splitInkBoardFor({ path: 'B.md', document: null }, 'B.md'), { path: 'B.md', document: null }, 'a note without ink still gets a (blank) board')
  const split = read('src/components/SplitInkEditor.tsx')
  assert.match(split, /splitInkBoardFor\(loaded, path\)/u)
  assert.match(split, /<DrawingBoard\s+key=\{boardPath\}/u, 'the board is keyed by its note')
  assert.match(split, /onSaveDrawing\(payload, boardPath\)/u, 'the save is bound to the loaded note, not the current prop')
  assert.doesNotMatch(split, /onSaveDrawing\(payload, path\)/u)

  // Web vault paths.
  const { uniqueVaultPath, entriesBelowFolder } = await server.ssrLoadModule('/src/lib/webVaultPaths.ts')
  const names = await server.ssrLoadModule('/src/lib/webNoteNames.ts')
  const files = new Set(['Mathe/Algebra.md', 'Mathe/Algebra.famd'])
  const taken = (candidate) => files.has(candidate) || files.has(names.companionFamdPath(candidate))
  assert.equal(uniqueVaultPath('Mathe/Algebra.pdf', 'pdf', taken), 'Mathe/Algebra 2.pdf', 'a book PDF does not take the .famd of the note Algebra')
  assert.equal(uniqueVaultPath('Mathe/Geo.pdf', 'pdf', taken), 'Mathe/Geo.pdf')
  assert.deepEqual(
    entriesBelowFolder([['X/doc.pdf', 1], ['X/sub/b.pdf', 2], ['XY/c.pdf', 3], ['other.pdf', 4]], 'X', 'Y'),
    [{ from: 'X/doc.pdf', to: 'Y/doc.pdf', value: 1 }, { from: 'X/sub/b.pdf', to: 'Y/sub/b.pdf', value: 2 }],
    'only assets below the folder move with it',
  )
  const api = read('src/lib/browserApi.ts')
  assert.match(api, /uniqueVaultPath\(preferred, kind, nameTaken\)/u, 'uniquePath checks the companion')
  assert.equal((api.match(/entriesBelowFolder\(assets\.entries\(\), path, next\)/gu) ?? []).length, 2, 'rename and move carry assets')
  assert.equal((api.match(/writeMany\(\['folders', 'files', 'assets'\]/gu) ?? []).length, 2, 'both folder branches write the assets store')

  // Website viewer.
  const story = await server.ssrLoadModule('/src/siteViewer/story.ts')
  const sorted = ['a0l', 'a0', 'a0V'].map((key) => ({ key })).sort(story.compareParagraphs).map((p) => p.key)
  assert.deepEqual(sorted, ['a0', 'a0V', 'a0l'], 'code-point order, as in the editor')
  assert.equal(story.compareParagraphs({ key: 'a', id: 'x' }, { key: 'a', id: 'y' }), -1)
  assert.doesNotMatch(read('src/siteViewer/story.ts'), /localeCompare\(String\(b\.key/u)

  // Add-on ink bridge: a failed read must not start a new drawing.
  const app = read('src/App.tsx')
  const writeInk = app.slice(app.indexOf('writeInk: async'), app.indexOf('runRecognition: async'))
  assert.ok(writeInk.includes('readFamdInk(path)'), 'writeInk reads the current ink')
  assert.doesNotMatch(writeInk, /\.catch\(/u, 'a read error is not treated as an empty note')

  console.log('check-web-vault-fixes ok')
} finally {
  await server.close()
}
