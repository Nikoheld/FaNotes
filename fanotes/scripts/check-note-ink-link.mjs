// The browser vault writes a note's link to its handwriting record together with the record (src/lib/noteInkLink.ts,
// browserApi saveDrawing). Before, the link came with the note's own debounced text save: a reload in between
// orphaned the record, the note opened without its ink and the next stroke started a new record. Logic and source
// contract only; the browser reproduction is check-pdf-ink-reload.mjs. Synthetic data.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { noteContentLinkedToInk, noteInkMarkerId } = await server.ssrLoadModule('/src/lib/noteInkLink.ts')
  const { parseFamd, serializeFamd, emptyFamdPayload } = await server.ssrLoadModule('/src/lib/famd.ts')

  // A PDF note without a companion yet, and a text note: the marker the app's attachNoteInk writes, byte for byte.
  assert.equal(noteContentLinkedToInk('', 'abc-1'), '<!-- fanotes-ink:abc-1 -->\n')
  assert.equal(noteContentLinkedToInk('# Titel\nText', 'abc-1'), '# Titel\nText\n<!-- fanotes-ink:abc-1 -->\n')
  assert.equal(noteContentLinkedToInk('# Titel\n', 'abc-1'), '# Titel\n<!-- fanotes-ink:abc-1 -->\n')
  // Already linked (to this record or another): untouched.
  assert.equal(noteContentLinkedToInk('Text\n<!-- fanotes-ink:abc-1 -->\n', 'abc-1'), null)
  assert.equal(noteContentLinkedToInk('Text\n<!-- fanotes-ink:other -->\n', 'abc-1'), null)
  // Not an id the marker can hold.
  assert.equal(noteContentLinkedToInk('Text', 'a b'), null)
  // A famd note keeps its payload; the marker goes into its text.
  const payload = { ...emptyFamdPayload(), pdfFrame: 2 }
  const famd = serializeFamd('Notiz\n', payload)
  const linked = noteContentLinkedToInk(famd, 'abc-1')
  const parsed = parseFamd(linked)
  assert.equal(noteInkMarkerId(parsed.markdown), 'abc-1')
  assert.equal(parsed.payload?.pdfFrame, 2, 'the payload survives')
  assert.equal(parsed.markdown.trimEnd(), 'Notiz\n<!-- fanotes-ink:abc-1 -->')

  // The browser vault writes the link in the record's transaction, for PDF notes into the companion.
  const api = readFileSync(join(root, 'src/lib/browserApi.ts'), 'utf8')
  const save = api.slice(api.indexOf('saveDrawing: async ('), api.indexOf('listDrawings: async'))
  assert.match(save, /noteRelativePath \}\) =>/, 'saveDrawing takes the note path')
  assert.match(save, /isPdfNotePath\(logical\) \? companionNotePath\(logical, '\.famd'\) : logical/, 'a PDF note links from its companion')
  assert.match(save, /if \(link\) storeNames\.push\('files'\)[\s\S]{0,400}stores\.get\('files'\)!\.put\(link\)/, 'one transaction for the record and the link')
  // The app still names the same marker format and placement (App.tsx attachNoteInk).
  const app = readFileSync(join(root, 'src/App.tsx'), 'utf8')
  assert.match(app, /const separator = content && !content\.endsWith\('\\n'\) \? '\\n' : ''\n\s*return `\$\{content\}\$\{separator\}<!-- fanotes-ink:\$\{id\} -->\\n`/, 'attachNoteInk places the marker the same way')
  assert.match(app, /await saveBoardInk\(unsavedInk, payload, notePath,/, 'the app passes the note path with every ink save')
  assert.match(readFileSync(join(root, 'src/lib/inkStore.ts'), 'utf8'), /window\.fanotes\.saveDrawing\(\{\s*\.\.\.drawing,[^\n]*noteRelativePath: path \?\? undefined/, 'and the save sends it')
} finally {
  await server.close()
}
console.log('note-ink-link: ok')
