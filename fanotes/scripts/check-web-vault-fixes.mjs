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
  assert.match(split, /splitInkBoardFor\(loaded, noteName\)/u)
  assert.match(split, /<DrawingBoard\s+key=\{noteName\}/u, 'the board is keyed by its note')
  assert.match(split, /onSaveDrawing\(payload, payload\.notePath \?\? path\)/u, 'the save is bound to the note the board says it is of, not the current prop')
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

  // The text of a PDF note is saved with its page statistics only (also when nobody typed, as the page is hidden): what
  // else the note holds must stay. Before, that save dropped every text box, link and annotation.
  const famd = await server.ssrLoadModule('/src/lib/famd.ts')
  const { famdWithText } = await server.ssrLoadModule('/src/lib/webNoteRecord.ts')
  const box = { id: 'tf-1', page: 1, x: 0.1, y: 0.1, width: 0.3, fontSize: 16, text: 'im Feld', updatedAt: 5 }
  const strokes = { version: 1, strokes: [{ points: [{ x: 0, y: 0 }, { x: 0.1, y: 0.1 }] }] }
  const stored = famd.serializeFamd('Text', { ...famd.emptyFamdPayload('2026-01-01T00:00:00.000Z'), textFields: [box], textFieldTombstones: [{ id: 'tf-0', deletedAt: 3 }], pdfFrame: 2, ink: strokes }, 'v1')
  const stats = { ...famd.readPageStatsFromNote(stored), modifiedAt: '2026-02-02T00:00:00.000Z' }
  const ticked = famd.parseFamd(famdWithText(stored, famd.writePageStatsIntoNote('Text', stats), '2026-03-03T00:00:00.000Z'))
  assert.equal(ticked.payload.textFields[0].text, 'im Feld', 'a statistics save keeps the boxes')
  assert.equal(ticked.payload.textFieldTombstones.length, 1)
  assert.equal(ticked.payload.pdfFrame, 2)
  assert.ok(famd.inkHasMarks(ticked.payload.ink), 'and the ink')
  assert.equal(ticked.payload.updatedAt, '2026-01-01T00:00:00.000Z', 'statistics alone do not make the note newer')
  const typed = famd.parseFamd(famdWithText(stored, 'Neuer Text', '2026-03-03T00:00:00.000Z'))
  assert.equal(typed.markdown.trim(), 'Neuer Text')
  assert.equal(typed.payload.textFields.length, 1)
  assert.equal(typed.payload.updatedAt, '2026-03-03T00:00:00.000Z')
  assert.equal(famd.parseFamd(famdWithText('', famd.writePageStatsIntoNote('Neu', stats))).markdown.trim(), 'Neu', 'a note without a record yet')
  assert.throws(() => famdWithText('Text\n\n<!-- fanotes-famd:v1 chars=9 -->\n{"defekt"', 'Neu'), /nicht überschrieben/u, 'a record that cannot be read is not replaced')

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
