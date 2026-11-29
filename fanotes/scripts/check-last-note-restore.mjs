import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

const { chooseRestoredNote, collectNotePaths, isOpenableNotePath, isTextNotePath } = await server.ssrLoadModule('/src/lib/lastOpenNote.ts')

const tree = [
  { kind: 'file', name: 'Willkommen.md', relativePath: 'Willkommen.md' },
  {
    kind: 'folder',
    name: 'Faecher',
    relativePath: 'Faecher',
    children: [
      { kind: 'file', name: 'Beispiel.md', relativePath: 'Faecher/Beispiel.md' },
      { kind: 'file', name: 'Physik.md', relativePath: 'Faecher/Physik.md' },
    ],
  },
]

try {
  const paths = collectNotePaths(tree)
  assert.deepEqual(paths, ['Willkommen.md', 'Faecher/Beispiel.md', 'Faecher/Physik.md'])

  assert.equal(
    chooseRestoredNote('Faecher/Beispiel.md', paths, 'Willkommen.md'),
    'Faecher/Beispiel.md',
    'saved path must win when it still exists',
  )
  assert.equal(
    chooseRestoredNote('Faecher/Geloescht.md', paths, 'Willkommen.md'),
    'Willkommen.md',
    'missing path falls back without throwing',
  )
  assert.equal(chooseRestoredNote('', paths, 'Willkommen.md'), 'Willkommen.md')
  assert.equal(chooseRestoredNote(null, [], 'Willkommen.md'), null)
  assert.equal(chooseRestoredNote('Faecher/Beispiel.md', null, 'Willkommen.md'), null)

  // Only real notes are restored: a picture, an Office file or a search file first in the tree used to be read as a
  // note, which the main process refuses ("Es dürfen nur Markdown-Dateien ...").
  const mixed = ['Bild.png', 'Aufgaben.docx', 'Suche.fnsearch', 'Folien.pptx', 'Scan.pdf', 'Notiz.md']
  assert.equal(chooseRestoredNote(null, mixed, null), 'Scan.pdf', 'the first note, not the first file')
  assert.equal(chooseRestoredNote('Bild.png', mixed, 'Notiz.md'), 'Notiz.md', 'a saved non-note path is not restored')
  assert.equal(chooseRestoredNote('Aufgaben.docx', ['Aufgaben.docx', 'Bild.png'], null), null, 'a vault without notes restores nothing')
  assert.deepEqual(mixed.filter(isOpenableNotePath), ['Scan.pdf', 'Notiz.md'])
  assert.deepEqual(['a.md', 'b.MARKDOWN', 'c.famd', 'd.pdf', 'e.docx', 'f.fnsearch'].filter(isTextNotePath), ['a.md', 'b.MARKDOWN', 'c.famd'])
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /if \(!isOpenableNotePath\(path\)\) throw new Error/u, 'readNoteTab refuses non-notes before any IPC call')
  assert.match(app, /if \(!isOpenableNotePath\(path\)\) \{\s*toast\('Diese Datei lässt sich nicht als Notiz öffnen\.', 'info'\)/u, 'openNote answers a non-note with a notice')

  console.log(JSON.stringify({
    saved: chooseRestoredNote('Faecher/Beispiel.md', paths, 'Willkommen.md'),
    missing: chooseRestoredNote('Faecher/Geloescht.md', paths, 'Willkommen.md'),
    paths: paths.length,
  }))
  console.log('last-note-restore ok')
} finally {
  await server.close()
}
